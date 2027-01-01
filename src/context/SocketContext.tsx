import { saveAdvanced } from '../services/advancedSecurity';
import { wsUrl } from '../services/apiBase';
import { api, SESSION_REVOKED_EVENT, deviceId, type DirectMessage } from '../services/api';
import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { Message, Post, Story, LiveStream, LiveComment, Notification as AppNotification, User } from '../types';
import { auth, firestore } from '../services/firebase';
import { registerActivitySocket } from '../services/chatActivity';
import { playSound } from '../utils/sounds';
import { alertNewMessage } from '../services/messageAlerts';
import { messagePreview } from '../../server/messagePreview';
import { CHAT_SETTINGS_EVENT, getChatSettings, isChatMuted } from '../services/chatSettings';

let lastNotificationChime = 0;
import {
  collection,
  addDoc,
  doc,
  updateDoc,
  onSnapshot,
  query,
  where,
  arrayUnion,
  getDoc,
  setDoc
} from 'firebase/firestore';
import {
  CALL_ANSWER_TIMEOUT_MS,
  CALL_DELIVERY_TIMEOUT_MS,
  CALL_RING_MAX_AGE_MS,
  type CallDoc,
  callMediaErrorMessage,
  callOutputVolume,
  getCallMedia,
  listCallCameras,
  openCallCamera,
  routeCallAudio,
  remoteCandidates,
  unavailableMessage
} from '../services/calls';
import { callDiagnostics, describeIceServers, explainIceError, testTurnRelay } from '../services/callDiagnostics';
import { createWsAudioRelay, TYPE_ECHO, type WsAudioRelay } from '../services/wsAudioRelay';
import { GroupMesh, type GroupSignal } from '../services/groupCall';
import { CALL_HISTORY_EVENT, recordCall, startCallHistorySync } from '../services/callHistory';
import { screenIncomingCall } from '../services/callPrivacy';
import { EffectPipeline, rememberEffect, type CameraEffect } from '../services/cameraEffects';
import { saveIncomingMedia } from '../services/mediaSave';
import { createVideoReceiver, startVideoSender, TYPE_VIDEO, type VideoReceiver } from '../services/wsVideoRelay';

export interface GroupMemberState { id: string; name: string; avatar: string; muted: boolean; video: boolean; away?: boolean }
export interface GroupRoomState { roomId: string; hostId: string; linked: [string, string] | null; members: GroupMemberState[]; pending: { id: string; name: string; avatar: string }[] }
export interface GroupPeerView { id: string; stream: MediaStream; state: RTCPeerConnectionState }
export interface GroupInvite { roomId: string; fromId: string; fromName: string; fromAvatar: string; hostName: string; members: { id: string; name: string; avatar: string }[] }

/** The 1-to-1 connection's video slot (one is always negotiated, so the camera can start mid-call). */
function directVideoSlot(pc: RTCPeerConnection): RTCRtpTransceiver | undefined {
  const video = pc.getTransceivers().filter(item => item.receiver.track.kind === 'video' && item.currentDirection !== 'stopped');
  return video.find(item => item.mid !== null) || video[0];
}
/** Answering: let my side send video on the caller's video slot too (otherwise it is receive-only). */
function openVideoSlot(pc: RTCPeerConnection) {
  for (const item of pc.getTransceivers()) if (item.receiver.track.kind === 'video' && item.direction === 'recvonly') item.direction = 'sendrecv';
}
function wsSend(ws: WebSocket | null, payload: Record<string, unknown>): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(payload));
  return true;
}
export interface IncomingCall {
  id: string; // Firestore document ID
  callerId: string;
  callerName: string;
  callerAvatar: string;
  callType: 'audio' | 'video';
  offer: any;
}

export interface ActiveCall {
  id?: string; // Firestore document ID
  startedAt?: number;
  partnerId: string;
  partnerName: string;
  partnerAvatar: string;
  callType: 'audio' | 'video';
  isCaller: boolean;
  status: 'calling' | 'ringing' | 'connecting' | 'connected' | 'ended' | 'offline';
  /** Joined from a group-call invite (no 1-to-1 connection). */
  group?: boolean;
}

interface SocketContextType {
  isConnected: boolean;
  onlineUserIds: string[];
  typingUsers: Record<string, boolean>;
  activeCall: ActiveCall | null;
  incomingCall: IncomingCall | null;
  startCall: (targetUserId: string, targetName: string, targetAvatar: string, callType: 'audio' | 'video') => Promise<void>;
  acceptCall: () => Promise<void>;
  rejectCall: () => Promise<void>;
  endCall: () => Promise<void>;
  sendTyping: (receiverId: string, isTyping: boolean) => void;
  markSeen: (senderId: string) => void;
  peerConnectionRef: React.MutableRefObject<RTCPeerConnection | null>;
  localStreamRef: React.MutableRefObject<MediaStream | null>;
  remoteStream: MediaStream | null;
  speakerEnabled: boolean;
  setSpeakerEnabled: (enabled: boolean) => void;
  registerCallAudioElement: (element: HTMLAudioElement | null) => void;
  socket: any;
  onNewMessage: (cb: (msg: Message) => void) => () => void;
  onDirectMessage: (cb: (event: { message: DirectMessage; partner: User }) => void) => () => void;
  onDirectMessagesRead: (cb: (event: { readerId: string; senderId: string; readAt: number }) => void) => () => void;
  onMessageUpdated: (cb: (msg: Message) => void) => () => void;
  onMessageDeleted: (cb: (messageId: string) => void) => () => void;
  onPostUpdated: (cb: (post: Post) => void) => () => void;
  onPostDeleted: (cb: (postId: string) => void) => () => void;
  onNotification: (cb: (notification: AppNotification) => void) => () => void;
  /** Short message about the call (person offline, not allowed...). */
  callNotice: string | null;
  clearCallNotice: () => void;
  onNewPost: (cb: (post: Post) => void) => () => void;
  onStoryCreated: (cb: (story: Story) => void) => () => void;
  onLiveStarted: (cb: (stream: LiveStream) => void) => () => void;
  onLiveStopped: (cb: (streamId: string) => void) => () => void;
  onLiveStreamUpdated: (cb: (stream: LiveStream) => void) => () => void;
  onLiveComment: (cb: (comment: LiveComment) => void) => () => void;
  onLiveReaction: (cb: (data: { emoji: string; userName?: string; userId?: string }) => void) => () => void;
  onLiveViewersUpdated: (cb: (count: number) => void) => () => void;
  onLiveSignal: (cb: (data: { streamId: string; fromUserId: string; signal: Record<string, any> }) => void) => () => void;
  onLiveCaption: (cb: (data: { streamId: string; text: string; createdAt: number }) => void) => () => void;
  sendLiveCaption: (streamId: string, text: string) => void;
  switchCallType: (callType: 'audio' | 'video') => void;
  // In-call controls (work the same in 1-to-1 and group calls)
  micMuted: boolean;
  setMicMuted: (muted: boolean) => void;
  cameraOn: boolean;
  setCamera: (on: boolean) => Promise<void>;
  facingMode: 'user' | 'environment';
  /** Flip front <-> back camera. Returns the camera now in use. */
  flipCamera: (deviceId?: string) => Promise<'user' | 'environment'>;
  /** Camera effect on my video (Privacy > Allow camera effects): none, background blur, touch-up, low light, filters. */
  cameraEffect: CameraEffect;
  setCameraEffect: (effect: CameraEffect) => Promise<void>;
  /** Changes whenever my camera track changes (re-attach the preview). */
  localVersion: number;
  partnerMedia: { muted: boolean; video: boolean };
  /** The 1-to-1 partner left but the group call goes on. */
  directGone: boolean;
  sendDtmf: (digit: string) => void;
  /** The call goes through the Echat server relay (no direct connection): voice + small-picture video. */
  relayOn: boolean;
  /** WhatsApp-style "switch to video": out = I asked and wait; in = they ask me. */
  videoRequest: { direction: 'out' | 'in' } | null;
  /** Video button in a 1-to-1 call: asks the other person (or joins their video), or turns video off for both. */
  toggleCallVideo: () => Promise<void>;
  answerVideoRequest: (accept: boolean) => Promise<void>;
  cancelVideoRequest: () => void;
  // Group calls
  group: GroupRoomState | null;
  groupPeers: GroupPeerView[];
  groupInvite: GroupInvite | null;
  inviteToCall: (people: { id: string; name: string }[]) => void;
  acceptGroupInvite: () => Promise<void>;
  declineGroupInvite: () => void;
  groupKick: (userId: string) => void;
  groupMute: (userId: string) => void;
}

const SocketContext = createContext<SocketContextType | undefined>(undefined);

/**
 * Echat Android app: Answer / Decline on the full-screen incoming call opens Echat with ?answer=<id> or
 * ?decline=<id> (Echat Chat cleans its address at once, so it is kept here first). When that call shows, it
 * is answered / declined at once.
 */
const ANSWER_KEY = 'echat_answer_call';
const DECLINE_KEY = 'echat_decline_call';
if (typeof window !== 'undefined') {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('answer')) sessionStorage.setItem(ANSWER_KEY, params.get('answer')!.slice(0, 64));
    if (params.get('decline')) sessionStorage.setItem(DECLINE_KEY, params.get('decline')!.slice(0, 64));
  } catch { /* private mode */ }
}
const takeCallChoice = (key: string, callId: string) => {
  try { if (sessionStorage.getItem(key) !== callId) return false; sessionStorage.removeItem(key); return true; } catch { return false; }
};

const TURN_URL: string = import.meta.env.VITE_TURN_URL ?? '';
const TURN_USERNAME = import.meta.env.VITE_TURN_USERNAME?.trim() ?? '';
const TURN_CREDENTIAL = import.meta.env.VITE_TURN_CREDENTIAL ?? '';
/** Shared WebRTC settings: try every route (direct, STUN, TURN relay) and bundle media on one port. */
const PEER_SETTINGS: RTCConfiguration = {
  iceTransportPolicy: 'all',
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
  iceCandidatePoolSize: 10
};
const ICE_CONFIG: RTCConfiguration = {
  ...PEER_SETTINGS,
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    ...(TURN_URL && TURN_USERNAME && TURN_CREDENTIAL
      ? [{
          urls: TURN_URL,
          username: TURN_USERNAME,
          credential: TURN_CREDENTIAL
        }]
      : [])
  ]
};

function logCallSetupError(stage: string, error: unknown): void {
  const details = error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: typeof error, message: String(error) };
  console.error(`[Call] ${stage} failed`, details);
}

const hasTurn = (servers: RTCIceServer[] = []) => servers.some(server => (Array.isArray(server.urls) ? server.urls : [server.urls]).some(url => /^turns?:/i.test(url)));
let iceConfigCache: { config: RTCConfiguration; expiresAt: number; userId: string } | null = null;
let iceConfigInFlight: Promise<RTCConfiguration> | null = null;

async function fetchIceConfigOnce(userId: string, timeoutMs: number): Promise<RTCConfiguration & { provider?: string; hasTurn?: boolean; ttlSeconds?: number }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await api.getCallIceConfig(controller.signal, userId);
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * STUN + TURN relay servers. The TURN credentials live in the server env (Render) and reach the
 * browser through GET /api/calls/ice-config. Fetched at sign-in and cached, retried once (slow mobile
 * data), and the signed-in user is sent explicitly so the request is never refused for a missing id.
 */
async function getCallIceConfig(userId = ''): Promise<RTCConfiguration> {
  if (iceConfigCache && iceConfigCache.expiresAt > Date.now() && (!userId || iceConfigCache.userId === userId)) return iceConfigCache.config;
  if (iceConfigInFlight) return iceConfigInFlight;
  iceConfigInFlight = (async () => {
    let lastError: unknown = null;
    for (const timeoutMs of [10000, 15000]) {
      try {
        const remote = await fetchIceConfigOnce(userId, timeoutMs);
        if (!Array.isArray(remote.iceServers) || remote.iceServers.length === 0) throw new Error('The call network configuration did not include any ICE servers');
        const config: RTCConfiguration = { ...PEER_SETTINGS, iceServers: remote.iceServers };
        const turn = hasTurn(remote.iceServers);
        callDiagnostics.set({ iceSource: `server (${remote.provider || 'unknown'})`, iceServers: describeIceServers(remote.iceServers), hasTurn: turn });
        console.info(`[Call] iceServers from server (${remote.provider || 'unknown'}), TURN ${turn ? 'YES' : 'NO'}:`, describeIceServers(remote.iceServers));
        if (turn) {
          iceConfigCache = { config, userId, expiresAt: Date.now() + Math.max(60, Math.min(remote.ttlSeconds || 3600, 6 * 3600)) * 1000 };
          return config;
        }
        console.error('[Call] The server returned NO TURN relay. Calls between different networks will fail. Check the TURN env vars on Render.');
        return hasTurn(ICE_CONFIG.iceServers) ? { ...config, iceServers: [...remote.iceServers, ...(ICE_CONFIG.iceServers || []).filter(server => hasTurn([server]))] } : config;
      } catch (error) {
        lastError = error;
        logCallSetupError(`Loading ICE configuration (${timeoutMs / 1000}s)`, error);
      }
    }
    callDiagnostics.set({ iceSource: `FALLBACK (server unreachable: ${lastError instanceof Error ? lastError.message : 'error'})`, iceServers: describeIceServers(ICE_CONFIG.iceServers), hasTurn: hasTurn(ICE_CONFIG.iceServers) });
    console.error('[Call] Could not load TURN servers from the server; using STUN only. Calls between different networks will likely fail.', describeIceServers(ICE_CONFIG.iceServers));
    return ICE_CONFIG;
  })();
  try {
    return await iceConfigInFlight;
  } finally {
    iceConfigInFlight = null;
  }
}

/** Console helper (also the "Test TURN" button in ?calldebug=1): can this device get a relay candidate? */
if (typeof window !== 'undefined') {
  (window as Window & { echatTestTurn?: () => Promise<unknown> }).echatTestTurn = async () => {
    iceConfigCache = null;
    const config = await getCallIceConfig(localStorage.getItem('echat_user_id') || '');
    const result = await testTurnRelay(config);
    callDiagnostics.note(result.detail);
    return result;
  };
}

/** "relay" when media goes through the TURN server, else "direct" (host / STUN-mapped). */
async function logCallRoute(pc: RTCPeerConnection): Promise<void> {
  try {
    const stats = await pc.getStats();
    let pair: (RTCStats & { localCandidateId?: string; remoteCandidateId?: string; nominated?: boolean; state?: string; selected?: boolean }) | undefined;
    stats.forEach(report => {
      if (report.type === 'transport' && (report as RTCStats & { selectedCandidatePairId?: string }).selectedCandidatePairId) {
        pair = stats.get((report as RTCStats & { selectedCandidatePairId?: string }).selectedCandidatePairId!) as typeof pair;
      }
    });
    if (!pair) stats.forEach(report => {
      const candidate = report as typeof pair;
      if (!pair && report.type === 'candidate-pair' && candidate && (candidate.selected || (candidate.nominated && candidate.state === 'succeeded'))) pair = candidate;
    });
    if (!pair) return;
    const local = stats.get(pair.localCandidateId || '') as { candidateType?: string; protocol?: string; relayProtocol?: string } | undefined;
    const remote = stats.get(pair.remoteCandidateId || '') as { candidateType?: string } | undefined;
    const relayed = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
    callDiagnostics.set({ route: relayed ? `relay (TURN${local?.relayProtocol ? `/${local.relayProtocol}` : ''})` : `direct (${local?.candidateType || '?'} → ${remote?.candidateType || '?'})` });
    console.info(relayed
      ? `[Call] connected via relay (TURN${local?.relayProtocol ? `/${local.relayProtocol}` : ''})`
      : `[Call] connected direct (${local?.candidateType || '?'} → ${remote?.candidateType || '?'}, ${local?.protocol || 'udp'})`);
  } catch { /* stats are diagnostics only */ }
}

let callAudioContext: AudioContext | null = null;

function getCallAudioContext(): AudioContext | null {
  try {
    const AudioCtx = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!callAudioContext || callAudioContext.state === 'closed') callAudioContext = new AudioCtx();
    return callAudioContext;
  } catch {
    return null;
  }
}

function unlockCallAudio(): void {
  const context = getCallAudioContext();
  if (context?.state === 'suspended') void context.resume().catch(() => {});
}

function startSynthRingtone(ringtoneId = 'classic', kind: 'incoming' | 'outgoing' = 'incoming'): () => void {
  const ctx = getCallAudioContext();
  if (!ctx) return () => {};
  try {
    let isStopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const oscillators = new Set<OscillatorNode>();
    const patterns: Record<string, number[]> = {
      classic: [440, 480],
      chime: [523, 659],
      digital: [660, 880],
      gentle: [392, 494]
    };
    const notes = kind === 'outgoing' ? [440, 480] : patterns[ringtoneId] || patterns.classic;
    const toneDuration = kind === 'outgoing' ? 2 : 1.8;
    const cycleDuration = kind === 'outgoing' ? 6000 : 3500;

    const playBeep = () => {
      if (isStopped || ctx.state !== 'running') return;
      try {
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.06, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + toneDuration);
        gain.connect(ctx.destination);
        notes.forEach(frequency => {
          const oscillator = ctx.createOscillator();
          oscillator.frequency.value = frequency;
          oscillator.connect(gain);
          oscillators.add(oscillator);
          oscillator.onended = () => oscillators.delete(oscillator);
          oscillator.start();
          oscillator.stop(ctx.currentTime + toneDuration);
        });
      } catch {
        return;
      }
    };
    const playCycle = () => {
      if (isStopped) return;
      playBeep();
      timer = setTimeout(playCycle, cycleDuration);
    };
    const onStateChange = () => {
      if (ctx.state !== 'running' || isStopped) return;
      if (timer) clearTimeout(timer);
      playCycle();
    };
    ctx.addEventListener('statechange', onStateChange);
    playCycle();
    return () => {
      isStopped = true;
      if (timer) clearTimeout(timer);
      ctx.removeEventListener('statechange', onStateChange);
      oscillators.forEach(oscillator => {
        try { oscillator.stop(); } catch { /* ignore */ }
      });
      oscillators.clear();
    };
  } catch {
    return () => {};
  }
}

/** Incoming call: the phone vibrates with the ringtone until answered, declined or missed. */
function startCallVibration(): () => void {
  if (typeof navigator === 'undefined' || !navigator.vibrate) return () => {};
  const buzz = () => { try { navigator.vibrate([800, 400, 800]); } catch { /* not allowed before the first tap */ } };
  buzz();
  const timer = window.setInterval(buzz, 3500);
  return () => { window.clearInterval(timer); try { navigator.vibrate(0); } catch { /* ignore */ } };
}

/** Ringtone + vibration (also used by Echat Conference group calls). Returns stop. */
export function startCallTone(kind: 'incoming' | 'outgoing'): () => void {
  const stopVibration = kind === 'incoming' ? startCallVibration() : () => {};
  if (localStorage.getItem('echat_sound') === 'false') return stopVibration;
  const stopTone = startSynthRingtone(localStorage.getItem('echat_ringtone') || 'classic', kind);
  return () => { stopTone(); stopVibration(); };
}

export const SocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const socketRef = useRef<WebSocket | null>(null);
  /** Answer / decline from outside the call screen (the Android app's full-screen call). */
  const acceptCallRef = useRef<() => Promise<void>>(async () => {});
  /** The signed-in person as now (their privacy choices and contacts), for screening incoming calls. */
  const meRef = useRef(user);
  meRef.current = user;
  const [isConnected, setIsConnected] = useState(false);
  const [onlineUserIds, setOnlineUserIds] = useState<string[]>([]);
  const [typingUsers, setTypingUsers] = useState<Record<string, boolean>>({});

  // Call States
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [speakerEnabled, setSpeakerEnabledState] = useState(true);
  const remoteTracksRef = useRef<Map<string, MediaStreamTrack>>(new Map());
  const [micMuted, setMicMutedState] = useState(false);
  const [cameraOn, setCameraOnState] = useState(false);
  const [cameraEffect, setCameraEffectState] = useState<CameraEffect>('none');
  const cameraEffectRef = useRef<CameraEffect>('none');
  /**
   * Camera effects: one pipeline per call (made the first time an effect is chosen, closed when the call ends).
   * Switching effects only changes its setting; taps are debounced and applied one at a time.
   */
  const effectPipelineRef = useRef<EffectPipeline | null>(null);
  const effectQueueRef = useRef<{ timer: number; chain: Promise<void> }>({ timer: 0, chain: Promise.resolve() });
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [localVersion, setLocalVersion] = useState(0);
  const [partnerMedia, setPartnerMediaState] = useState({ muted: false, video: false });
  const [directGone, setDirectGone] = useState(false);
  const [relayOn, setRelayOn] = useState(false);
  const [videoRequest, setVideoRequestState] = useState<{ direction: 'out' | 'in' } | null>(null);
  const videoRequestRef = useRef<{ direction: 'out' | 'in' } | null>(null);
  const videoRequestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopVideoToneRef = useRef<(() => void) | null>(null);
  const videoRxRef = useRef<VideoReceiver | null>(null);
  const [group, setGroup] = useState<GroupRoomState | null>(null);
  const [groupPeers, setGroupPeers] = useState<GroupPeerView[]>([]);
  const [groupInvite, setGroupInviteState] = useState<GroupInvite | null>(null);
  const micMutedRef = useRef(false);
  const cameraOnRef = useRef(false);
  const facingRef = useRef<'user' | 'environment'>('user');
  const partnerMediaRef = useRef({ muted: false, video: false });
  const lastCurrentTypeRef = useRef('');
  const directGoneRef = useRef(false);
  const meshRef = useRef<GroupMesh | null>(null);
  const meshStartRef = useRef<Promise<GroupMesh> | null>(null);
  const meshQueueRef = useRef<{ roomId: string; from: string; signal: GroupSignal }[]>([]);
  const groupRef = useRef<GroupRoomState | null>(null);
  const groupInviteRef = useRef<GroupInvite | null>(null);
  const inviteNamesRef = useRef(new Map<string, string>());
  const groupEventRef = useRef<(data: Record<string, unknown>) => void>(() => {});
  /** Ask the server to check my login again (set per connection). */
  const retryAuthRef = useRef<() => void>(() => {});
  const dropDirectPeerRef = useRef<() => void>(() => {});
  const setPartnerMedia = useCallback((next: { muted: boolean; video: boolean }) => {
    partnerMediaRef.current = next;
    setPartnerMediaState(next);
  }, []);
  const setGroupInvite = useCallback((invite: GroupInvite | null) => {
    groupInviteRef.current = invite;
    setGroupInviteState(invite);
  }, []);
  const callAudioElementRef = useRef<HTMLAudioElement | null>(null);
  const registerCallAudioElement = useCallback((element: HTMLAudioElement | null) => {
    callAudioElementRef.current = element;
    if (element && remoteStream) {
      element.srcObject = remoteStream;
      element.muted = false;
      element.volume = callOutputVolume(speakerEnabled);
      void element.play().catch(() => {});
    }
  }, [remoteStream, speakerEnabled]);
  const setSpeakerEnabled = useCallback((enabled:boolean) => {
    setSpeakerEnabledState(enabled);
    const element=callAudioElementRef.current;
    const elements = [element, ...document.querySelectorAll<HTMLAudioElement>('audio[data-group-call-audio]')].filter(Boolean) as HTMLMediaElement[];
    void routeCallAudio(elements, enabled);
    if (element) void element.play().catch(() => {});
  },[]);

  const peerConnectionRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  const loggedMissedCallIdsRef = useRef<Set<string>>(new Set());
  const currentCallDocIdRef = useRef<string | null>(null);
  const callUnsubscribeRef = useRef<(() => void) | null>(null);
  const stopRingtoneRef = useRef<(() => void) | null>(null);
  const isSettingUpCallRef = useRef<boolean>(false);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const incomingCallRef = useRef<IncomingCall | null>(null);
  const appliedRemoteCandidatesRef = useRef(0);
  /** Receiver: the caller's last offer we answered (a new one = ICE restart). */
  const appliedOfferSdpRef = useRef('');
  /** Voice relay over the Render WebSocket (when P2P + TURN can't connect), and the track it plays. */
  const relayRef = useRef<{ leave: () => void } | null>(null);
  const wsRelayRef = useRef<WsAudioRelay | null>(null);
  const relayJoinRef = useRef<{ callId: string; partnerId: string } | null>(null);
  /** Socket-level relay events (binary audio, join/peer/error/pong) handled next to startRelay. */
  const relayEventRef = useRef<(event: { binary?: ArrayBuffer; json?: { type: string; [key: string]: unknown } }) => void>(() => {});
  const relayStartingRef = useRef(false);
  const relayActiveRef = useRef(false);
  const relayTracksRef = useRef(new Map<string, MediaStreamTrack>());
  const startRelayRef = useRef<(callId: string, reason: string) => void>(() => {});
  const connectedAtRef = useRef<number | null>(null);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showIncomingCall = useCallback((call: IncomingCall | null) => {
    incomingCallRef.current = call;
    setIncomingCall(call);
  }, []);
  const updateActiveCall = useCallback((patch: Partial<ActiveCall>) => {
    const current = activeCallRef.current;
    if (!current) return;
    const updated = { ...current, ...patch };
    activeCallRef.current = updated;
    setActiveCall(updated);
  }, []);

  useEffect(() => {
    const unlock = () => {
      unlockCallAudio();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
      window.removeEventListener('keydown', unlock);
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('touchstart', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const publishRemoteTracks = useCallback((extraTrack?: MediaStreamTrack) => {
    // Relay mode: play only what LiveKit delivers (the silent P2P receivers would add a black video).
    if (relayActiveRef.current) {
      for (const [id, track] of relayTracksRef.current) if (track.readyState === 'ended') relayTracksRef.current.delete(id);
      const relayStream = new MediaStream([...relayTracksRef.current.values()]);
      setRemoteStream(relayStream);
      const relayAudio = callAudioElementRef.current;
      if (relayAudio && relayStream.getAudioTracks().length) {
        relayAudio.srcObject = relayStream;
        relayAudio.muted = false;
        relayAudio.volume = callOutputVolume(speakerEnabled);
        void relayAudio.play().catch(() => {});
      }
      return;
    }
    const pc = peerConnectionRef.current;
    for (const receiver of pc?.getReceivers() || []) {
      const track = receiver.track;
      if (track && track.readyState !== 'ended') remoteTracksRef.current.set(track.id, track);
    }
    if (extraTrack && extraTrack.readyState !== 'ended') remoteTracksRef.current.set(extraTrack.id, extraTrack);
    for (const [id, track] of remoteTracksRef.current) if (track.readyState === 'ended') remoteTracksRef.current.delete(id);
    const stream = new MediaStream([...remoteTracksRef.current.values()]);
    setRemoteStream(stream);
    const audio = callAudioElementRef.current;
    if (audio && stream.getAudioTracks().length) {
      audio.srcObject = stream;
      audio.muted = false;
      audio.volume = callOutputVolume(speakerEnabled);
      void audio.play().catch(() => {});
    }
  }, [speakerEnabled]);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  // Subscriptions
  const messageListeners = useRef<Set<(msg: Message) => void>>(new Set());
  const directMessageListeners = useRef<Set<(event: { message: DirectMessage; partner: User }) => void>>(new Set());
  const directMessagesReadListeners = useRef<Set<(event: { readerId: string; senderId: string; readAt: number }) => void>>(new Set());
  const messageUpdatedListeners = useRef<Set<(msg: Message) => void>>(new Set());
  const messageDeletedListeners = useRef<Set<(messageId: string) => void>>(new Set());
  const postUpdateListeners = useRef<Set<(post: Post) => void>>(new Set());
  const postDeleteListeners = useRef<Set<(postId: string) => void>>(new Set());
  const notificationListeners = useRef<Set<(n: AppNotification) => void>>(new Set());
  const [callNotice, setCallNotice] = useState<string | null>(null);
  // Load the STUN/TURN list at sign-in so a call never starts without the relay (slow mobile data).
  useEffect(() => { if (user?.id) void getCallIceConfig(user.id); }, [user?.id]);
  const logMissedCall = useCallback((call: ActiveCall) => {
    if (!user || !call.isCaller) return;
    const key = call.id || `${call.partnerId}:${call.callType}:${call.startedAt ?? 'unknown'}`;
    if (loggedMissedCallIdsRef.current.has(key)) return;
    loggedMissedCallIdsRef.current.add(key);
    void api.sendMessage({ receiverId: call.partnerId, text: `__echat_missed_call__:${call.callType}` })
      .catch(error => console.warn('Could not save missed-call chat item:', error));
  }, [user?.id]);
  const newPostListeners = useRef<Set<(post: Post) => void>>(new Set());
  const storyListeners = useRef<Set<(story: Story) => void>>(new Set());
  const liveStartedListeners = useRef<Set<(stream: LiveStream) => void>>(new Set());
  const liveStoppedListeners = useRef<Set<(streamId: string) => void>>(new Set());
  const liveStreamUpdatedListeners = useRef<Set<(stream: LiveStream) => void>>(new Set());
  const liveCommentListeners = useRef<Set<(comment: LiveComment) => void>>(new Set());
  const liveReactionListeners = useRef<Set<(data: { emoji: string; userName?: string; userId?: string }) => void>>(new Set());
  const liveViewersUpdatedListeners = useRef<Set<(count: number) => void>>(new Set());
  const liveSignalListeners = useRef<Set<(data: { streamId: string; fromUserId: string; signal: Record<string, any> }) => void>>(new Set());
  const liveCaptionListeners = useRef<Set<(data: { streamId: string; text: string; createdAt: number }) => void>>(new Set());

  // WebRTC teardown helper
  const cleanUpCallMedia = useCallback(() => {
    isSettingUpCallRef.current = false;
    // Camera effect: close its pipeline and its camera (below with the other tracks). Every call starts without one.
    const pipeline = effectPipelineRef.current;
    effectPipelineRef.current = null;
    window.clearTimeout(effectQueueRef.current.timer);
    if (pipeline) { try { pipeline.source.stop(); } catch { /* ignore */ } pipeline.dispose(); }
    cameraEffectRef.current = 'none';
    setCameraEffectState('none');
    meshRef.current?.close();
    meshRef.current = null;
    meshStartRef.current = null;
    meshQueueRef.current = [];
    groupRef.current = null;
    setGroup(null);
    setGroupPeers([]);
    micMutedRef.current = false;
    setMicMutedState(false);
    cameraOnRef.current = false;
    setCameraOnState(false);
    facingRef.current = 'user';
    setFacingMode('user');
    partnerMediaRef.current = { muted: false, video: false };
    setPartnerMediaState({ muted: false, video: false });
    lastCurrentTypeRef.current = '';
    directGoneRef.current = false;
    setDirectGone(false);
    setRelayOn(false);
    videoRequestRef.current = null;
    setVideoRequestState(null);
    if (videoRequestTimerRef.current) { clearTimeout(videoRequestTimerRef.current); videoRequestTimerRef.current = null; }
    stopVideoToneRef.current?.();
    stopVideoToneRef.current = null;
    videoRxRef.current?.stop();
    videoRxRef.current = null;
    if (stopRingtoneRef.current) {
      stopRingtoneRef.current();
      stopRingtoneRef.current = null;
    }
    if (callUnsubscribeRef.current) {
      callUnsubscribeRef.current();
      callUnsubscribeRef.current = null;
    }
    if (localStreamRef.current) {
      try {
        localStreamRef.current.getTracks().forEach(track => track.stop());
      } catch { /* ignore */ }
      localStreamRef.current = null;
    }
    if (disconnectTimerRef.current) {
      clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
    connectedAtRef.current = null;
    appliedRemoteCandidatesRef.current = 0;
    appliedOfferSdpRef.current = '';
    relayRef.current?.leave();
    relayRef.current = null;
    relayStartingRef.current = false;
    relayActiveRef.current = false;
    relayTracksRef.current.clear();
    incomingCallRef.current = null;
    remoteTracksRef.current.clear();
    if (peerConnectionRef.current) {
      const pc = peerConnectionRef.current;
      try {
        pc.getReceivers().forEach(r => r.track?.stop());
        pc.ontrack = null;
        pc.onicecandidate = null;
        pc.onconnectionstatechange = null;
        pc.close();
      } catch { /* ignore */ }
      peerConnectionRef.current = null;
    }
    currentCallDocIdRef.current = null;
    pendingCandidatesRef.current = [];
    setRemoteStream(null);
    activeCallRef.current = null;
    setActiveCall(null);
    setIncomingCall(null);
  }, []);

  /**
   * Incoming calls. Signaling runs entirely through the Firestore `calls` collection, so calls work
   * on Vercel and Render without a WebSocket server. A call doc that is still "ringing" for me shows
   * the incoming popup; when it stops ringing (caller hung up, answered on another device) the popup
   * closes. If I'm already in a call, new callers are told I'm busy.
   */
  useEffect(() => {
    if (!user?.id) return;
    startCallHistorySync();
    const callsQuery = query(collection(firestore, 'calls'), where('receiverId', '==', user.id), where('status', '==', 'ringing'));
    // A call that arrives while this listener is live always rings, whatever the two phones' clocks
    // say (a phone set a few minutes fast made every call look "too old" and it never rang).
    // Calls already waiting when the app opens are checked by age instead (stale ones never ring).
    let synced = false;
    const live = new Set<string>();
    // Privacy > Calls: every new call is checked once before it may ring. 'checking' while asking,
    // 'ring' = allowed, 'privacy' = turned away (it never rings; the caller is told).
    const screened = new Map<string, 'checking' | 'ring' | 'silence' | 'privacy'>();
    let latest: (CallDoc & { id: string })[] = [];
    let handle: () => void = () => {};
    const unsubscribe = onSnapshot(callsQuery, { includeMetadataChanges: true }, snapshot => {
      if (synced) snapshot.docChanges().forEach(change => { if (change.type === 'added') live.add(change.doc.id); });
      const fresh = (item: CallDoc & { id: string }) => live.has(item.id) || Math.abs(Date.now() - (item.createdAt || 0)) < CALL_RING_MAX_AGE_MS;
      const ringing = snapshot.docs
        .map(item => ({ ...(item.data() as CallDoc), id: item.id }))
        .filter(item => item.callerId !== user.id && !item.endedAt && fresh(item))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      if (!snapshot.metadata.fromCache) synced = true;

      const shown = incomingCallRef.current;
      if (shown && !ringing.some(item => item.id === shown.id)) {
        // The caller gave up (or another of my devices answered).
        stopRingtoneRef.current?.();
        stopRingtoneRef.current = null;
        showIncomingCall(null);
      }

      latest = ringing;
      handle();
    }, error => {
      console.warn('Incoming call listener failed:', error);
    });
    handle = () => {
      for (const item of latest) {
        if (item.id === incomingCallRef.current?.id || item.id === activeCallRef.current?.id) continue;
        const verdict = screened.get(item.id);
        if (verdict === 'checking' || verdict === 'privacy' || verdict === 'silence') continue;
        if (!verdict) {
          screened.set(item.id, 'checking');
          const me = meRef.current;
          void (me ? screenIncomingCall(me, item.callerId) : Promise.resolve('ring' as const)).then(answer => {
            screened.set(item.id, answer);
            if (answer === 'privacy') {
              updateDoc(doc(firestore, 'calls', item.id), { status: 'declined', reason: 'privacy', endedAt: Date.now(), endedBy: user.id }).then(() => recordCall(item.id)).catch(() => {});
              return;
            }
            if (answer === 'silence') {
              // Silence unknown callers: no ringtone and no call screen. The caller hears it ringing as usual;
              // it shows in Calls as a silenced call, with a quiet notice here.
              recordCall(item.id);
              updateDoc(doc(firestore, 'calls', item.id), { ringingAt: Date.now() }).catch(() => {});
              setCallNotice(`Silenced a call from ${item.callerName || 'someone'}. They aren't in your contacts. See Calls.`);
              return;
            }
            handle(); // allowed: ring it now, if it is still ringing
          });
          continue;
        }
        const busy = Boolean(activeCallRef.current || incomingCallRef.current);
        if (busy) {
          updateDoc(doc(firestore, 'calls', item.id), { status: 'missed', reason: 'busy', endedAt: Date.now() }).then(() => recordCall(item.id)).catch(() => {});
          continue;
        }
        recordCall(item.id); // the receiver's phone saves it too (in case the caller's phone goes away)
        showIncomingCall({
          id: item.id,
          callerId: item.callerId,
          callerName: item.callerName || 'User',
          callerAvatar: item.callerAvatar || '',
          callType: item.type === 'video' ? 'video' : 'audio',
          offer: item.offer
        });
        // Tell the caller this device is ringing (otherwise they see "User is unavailable").
        updateDoc(doc(firestore, 'calls', item.id), { ringingAt: Date.now() }).catch(() => {});
        // Answered / declined on the Android app's full-screen call: do it now (no second ring).
        if (takeCallChoice(ANSWER_KEY, item.id)) { void acceptCallRef.current(); continue; }
        if (takeCallChoice(DECLINE_KEY, item.id)) { void rejectCallRef.current(); continue; }
        if (!stopRingtoneRef.current) stopRingtoneRef.current = startCallTone('incoming');
      }
    };
    return () => { handle = () => {}; unsubscribe(); };
  }, [user?.id, showIncomingCall]);

  // WebSocket for chat & feed real-time events
  useEffect(() => {
    if (!user) {
      if (socketRef.current) socketRef.current.close();
      return;
    }

    // Auto-reconnecting socket: free hosts and mobile networks drop idle connections, and without
    // a reconnect every user would show as "Offline" until the page was refreshed.
    let disposed = false;
    let retry = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;

    const connect = () => {
    const ws = new WebSocket(wsUrl());
    ws.binaryType = 'arraybuffer';
    socketRef.current = ws;
    // The server checks this Firebase ID token, so only this account receives its private messages.
    // Right after the app opens, Firebase may still be restoring the login: wait for it, and if the
    // server still says no (token not ready or expired), try again with a fresh token. Without this the
    // connection stayed open but signed out, and nothing arrived live until the next reconnect.
    let authTries = 0;
    const sendAuth = async (fresh: boolean) => {
      await auth.authStateReady().catch(() => {});
      const idToken = await (auth.currentUser?.getIdToken(fresh).catch(() => '') ?? Promise.resolve(''));
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'auth', userId: user.id, idToken, deviceId: deviceId() }));
    };
    retryAuthRef.current = () => {
      if (authTries >= 4 || ws.readyState !== WebSocket.OPEN) return;
      authTries += 1;
      setTimeout(() => { void sendAuth(true); }, 1500 * authTries);
    };

    // Mobile networks can leave a connection that looks open but is dead (nothing arrives, no "closed").
    // The server answers every ping with a pong: once it has, 60 seconds of silence means the connection is
    // gone, so it is closed and a new one opens (which also loads anything missed).
    let lastHeard = Date.now();
    let serverAnswersPings = false;
    ws.onopen = () => {
      retry = 0;
      lastHeard = Date.now();
      setIsConnected(true);
      registerActivitySocket(payload => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload)); });
      void sendAuth(false);
      heartbeat = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (serverAnswersPings && Date.now() - lastHeard > 60000) { console.warn('[Socket] no answer for 60 s: reconnecting'); try { ws.close(); } catch { /* closing anyway */ } return; }
        ws.send(JSON.stringify({ type: 'ping' }));
      }, 25000);
    };

    ws.onclose = () => {
      if (socketRef.current === ws) socketRef.current = null;
      if (heartbeat) clearInterval(heartbeat);
      setIsConnected(false);
      setOnlineUserIds([]);
      setTypingUsers({});
      if (!disposed) {
        const delay = Math.min(30000, 1000 * 2 ** retry);
        retry += 1;
        reconnectTimer = setTimeout(connect, delay);
      }
    };

    ws.onmessage = async (event) => {
      lastHeard = Date.now();
      if (typeof event.data !== 'string') {
        if (event.data instanceof ArrayBuffer) relayEventRef.current({ binary: event.data });
        return;
      }
      try {
        const data = JSON.parse(event.data);
        if (data?.type === 'pong') { serverAnswersPings = true; return; }
        if (typeof data?.type === 'string' && data.type.startsWith('call_relay_')) { relayEventRef.current({ json: data }); return; }
        if (typeof data?.type === 'string' && (data.type.startsWith('conf_') || data.type === 'call_peer_state' || data.type === 'call-switch-type' || data.type === 'call_video_signal')) { groupEventRef.current(data); return; }
        // Signed in again after a reconnect: take my seat in the group call back.
        if (data?.type === 'online_users_list' && groupRef.current && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'conf_join', roomId: groupRef.current.roomId, muted: micMutedRef.current, video: cameraOnRef.current }));
        }
        // Signed in again after a reconnect: rejoin the voice relay of the call in progress.
        if (data?.type === 'online_users_list' && relayJoinRef.current && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'call_relay_join', ...relayJoinRef.current }));
        }

        switch (data.type) {
          case 'online_users_list':
            setOnlineUserIds(data.userIds || []);
            break;

          case 'user_status':
            setOnlineUserIds(prev => {
              if (data.isOnline) {
                return Array.from(new Set([...prev, data.userId]));
              } else {
                return prev.filter(id => id !== data.userId);
              }
            });
            break;

          case 'direct_message_updated':
          case 'direct_message_hidden':
          case 'dm_chat_cleared':
            // Edit / delete for everyone / delete for me / clear chat: MessagesPage listens to this.
            window.dispatchEvent(new CustomEvent('echat:dm-change', { detail: data }));
            break;
          case 'chat_group_message':
            // New group message: sound unless it is mine, the group is open, or the group is muted.
            if (data.message?.senderId !== user?.id && !data.message?.system && localStorage.getItem('echat_active_chat') !== data.groupId && !isChatMuted(getChatSettings(user?.id), String(data.groupId || ''))) {
              alertNewMessage(user?.id, 'group', { chatId: String(data.groupId || ''), group: true, title: String(data.groupName || 'Group'), sender: String(data.message?.senderName || ''), text: messagePreview(data.message) });
            }
            window.dispatchEvent(new CustomEvent('echat:chat-group', { detail: data }));
            saveIncomingMedia(user?.id, data.message); // Settings > Chats > Save to Photos (Android app)
            break;
          // Echat Chat events: changed, cancelled, a reminder, or (for the creator) someone answered.
          // The card itself updates live; this is the small pop-up (muted chats stay quiet).
          case 'chat_event_notice':
            if (data.chatId && localStorage.getItem('echat_active_chat') !== data.chatId && !isChatMuted(getChatSettings(user?.id), String(data.chatId))) {
              alertNewMessage(user?.id, data.chatKind === 'group' ? 'group' : 'chat', { chatId: String(data.chatId), group: data.chatKind === 'group', title: 'Event', sender: '', text: String(data.text || '').slice(0, 160) });
            }
            break;
          // Echat Conference (Echat Chat group calls): started / changed / ended. Echat Chat listens to this.
          case 'conference_started':
          case 'conference_updated':
          case 'conference_ended':
            window.dispatchEvent(new CustomEvent('echat:conference', { detail: data }));
            break;
          // Echat Live Connect (Echat Chat): a live I may watch started / changed / ended, and while
          // watching: comments, deleted comments, pins, reactions.
          case 'live_connect_started':
          case 'live_connect_updated':
          case 'live_connect_ended':
          case 'live_connect_comment':
          case 'live_connect_comment_deleted':
          case 'live_connect_pinned':
          case 'live_connect_reactions':
          case 'live_connect_guest':
            window.dispatchEvent(new CustomEvent('echat:live-connect', { detail: data }));
            break;
          // Marketplace listings changed (new / edited / sold / deleted): the Marketplace list reloads from the server.
          case 'market_listings_changed':
            window.dispatchEvent(new CustomEvent('echat:market-changed', { detail: data }));
            break;
          case 'chat_group_message_updated':
          case 'chat_group_message_hidden':
          case 'chat_group_updated':
          case 'chat_group_removed':
          case 'chat_group_read':
            window.dispatchEvent(new CustomEvent('echat:chat-group', { detail: data }));
            break;
          case 'chat_activity':
            window.dispatchEvent(new CustomEvent('echat:chat-activity', { detail: { chatId: data.chatId, userId: data.fromUserId, name: data.name, state: data.state || null } }));
            break;
          case 'user_typing':
            setTypingUsers(prev => ({
              ...prev,
              [data.senderId]: data.isTyping
            }));
            break;

          case 'new_message':
          case 'message_sent':
            if (data.type === 'new_message' && data.message?.senderId !== user?.id && localStorage.getItem('echat_active_chat') !== data.message?.senderId) playSound('message_in');
            messageListeners.current.forEach(cb => cb(data.message));
            break;

          case 'direct_message':
            // Muted chat: no sound (the message still arrives).
            if (data.message?.senderId !== user?.id && localStorage.getItem('echat_active_chat') !== data.message?.senderId && !isChatMuted(getChatSettings(user?.id), String(data.message?.senderId || ''))) {
              alertNewMessage(user?.id, 'chat', { chatId: String(data.message?.senderId || ''), group: false, title: String(data.partner?.name || 'New message'), sender: '', text: messagePreview(data.message), avatar: String(data.partner?.avatar || '') });
            }
            directMessageListeners.current.forEach(cb => cb({ message: data.message, partner: data.partner }));
            saveIncomingMedia(user?.id, data.message); // Settings > Chats > Save to Photos (Android app)
            break;

          case 'auth_failed':
            // Signed-in check failed (login still loading, or an old token): try again with a fresh one.
            retryAuthRef.current();
            break;

          case 'session_revoked':
            // This phone / browser was logged out from Settings > Security on another device.
            if (data.deviceId === deviceId()) window.dispatchEvent(new Event(SESSION_REVOKED_EVENT));
            break;

          case 'advanced_security':
            // Advanced Security changed on another phone / tab.
            if (data.advanced && typeof data.advanced === 'object') { try { saveAdvanced(localStorage.getItem('echat_user_id') || '', data.advanced); } catch { /* ignore */ } }
            break;

          case 'chat_settings':
            if (data.settings && typeof data.settings === 'object') window.dispatchEvent(new CustomEvent(CHAT_SETTINGS_EVENT, { detail: data.settings }));
            break;

          case 'direct_messages_expired':
            if (Array.isArray(data.ids)) window.dispatchEvent(new CustomEvent('echat:messages-expired', { detail: data.ids }));
            break;

          case 'chat_deleted':
            if (typeof data.partnerId === 'string') window.dispatchEvent(new CustomEvent('echat:chat-deleted', { detail: data.partnerId }));
            break;
          case 'chat_group_cleared':
            // Settings > Chats > Clear / Delete all chats (groups are cleared): the open group reloads.
            window.dispatchEvent(new CustomEvent('echat:chats-changed', { detail: data }));
            break;

          case 'direct_messages_read':
            directMessagesReadListeners.current.forEach(cb => cb({
              readerId: data.readerId,
              senderId: data.senderId,
              readAt: data.readAt
            }));
            break;

          case 'message_updated':
            messageUpdatedListeners.current.forEach(cb => cb(data.message));
            break;

          case 'message_deleted':
            if (data.userId === user?.id && typeof data.messageId === 'string') messageDeletedListeners.current.forEach(cb => cb(data.messageId));
            break;

          case 'user_updated':
          case 'developer_profile_updated':
            if (data.user?.id) window.dispatchEvent(new CustomEvent('echat:profile-updated', { detail: data.user }));
            break;

          case 'unread_counts':
            window.dispatchEvent(new CustomEvent('echat:unread', { detail: { messages: Number(data.messages) || 0, notifications: Number(data.notifications) || 0 } }));
            break;
          // Chats ⋮ > Read all (on this or another of my devices): chat lists clear their unread numbers.
          case 'chats_read_all':
            window.dispatchEvent(new Event('echat:chats-read-all'));
            break;
          case 'channel_post':
          case 'channel_post_updated':
          case 'channel_post_deleted':
          case 'channel_post_reactions':
          case 'channel_updated':
          case 'channel_deleted':
          case 'channel_report_new':
          case 'channel_status':
            // Echat Channels (Echat Chat > Updates): open channel screens update themselves.
            window.dispatchEvent(new CustomEvent('echat:channel-event', { detail: data }));
            break;
          case 'quick_replies_changed':
            // Echat Chat: my quick replies changed on another phone or computer: reload them.
            window.dispatchEvent(new CustomEvent('echat:quick-replies-changed'));
            break;
          case 'live_location_stopped':
            // Echat Chat: someone in an open chat stopped sharing their live location (their card updates by itself).
            window.dispatchEvent(new CustomEvent('echat:live-location-stopped', { detail: data }));
            break;
          case 'call_history_changed':
            // A call of mine was saved (from any of my phones, or the other person's): Calls refreshes.
            window.dispatchEvent(new CustomEvent(CALL_HISTORY_EVENT, { detail: { callId: data.callId } }));
            break;
          case 'new_notification':
            if (data.notification) {
              notificationListeners.current.forEach(cb => cb(data.notification));
              // Soft Echat chime (messages already chime on their own; at most one chime every 2 s).
              if (data.notification.type !== 'message' && Date.now() - lastNotificationChime > 2000) { lastNotificationChime = Date.now(); playSound('notification'); }
            }
            break;

          case 'post_deleted':
            if (typeof data.postId === 'string') postDeleteListeners.current.forEach(cb => cb(data.postId));
            break;

          case 'post_updated':
            postUpdateListeners.current.forEach(cb => cb(data.post));
            break;

          case 'new_post':
            newPostListeners.current.forEach(cb => cb(data.post));
            break;

          case 'story_created':
            storyListeners.current.forEach(cb => cb(data.story));
            break;

          case 'live_started':
            liveStartedListeners.current.forEach(cb => cb(data.stream));
            break;

          case 'live_ended':
          case 'live_stopped':
            liveStoppedListeners.current.forEach(cb => cb(data.streamId));
            break;

          case 'live_stream_updated':
            liveStreamUpdatedListeners.current.forEach(cb => cb(data.stream));
            break;

          case 'live_comment_deleted':
            window.dispatchEvent(new CustomEvent('echat:live-chat', { detail: data }));
            break;
          case 'live_comment':
            // Live chat (shared list in services/liveDiscovery): instant for host and viewers.
            if (data.streamId) window.dispatchEvent(new CustomEvent('echat:live-chat', { detail: data }));
            liveCommentListeners.current.forEach(cb => cb(data.comment));
            break;

          case 'live_reaction':
            liveReactionListeners.current.forEach(cb => cb(data));
            break;
          // Echat Live (LiveKit lives): hearts gathered by the server and sent straight to screens (no database read
          // per viewer), and "you were timed out" for a viewer's screen.
          case 'live_stream_reaction':
          case 'live_timeout':
            if (data.streamId) window.dispatchEvent(new CustomEvent('echat:live-chat', { detail: data }));
            break;

          case 'live_viewers_updated':
            liveViewersUpdatedListeners.current.forEach(cb => cb(data.viewersCount));
            break;

          case 'live:signal':
            liveSignalListeners.current.forEach(cb => cb(data));
            break;

          case 'live_caption':
            liveCaptionListeners.current.forEach(cb => cb(data));
            break;

          default:
            break;
        }
      } catch (err) {
        console.error('WebSocket dispatch error:', err);
      }
    };
    };
    // Reconnect immediately when the phone/tab wakes up or the network returns.
    const reconnectNow = () => {
      const cur = socketRef.current;
      if (disposed || (cur && cur.readyState <= WebSocket.OPEN)) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      retry = 0;
      connect();
    };
    const onVisible = () => { if (document.visibilityState === 'visible') reconnectNow(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', reconnectNow);

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (heartbeat) clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', reconnectNow);
      const cur = socketRef.current;
      socketRef.current = null;
      cur?.close();
      setIsConnected(false);
      cleanUpCallMedia();
    };
  }, [user?.id, cleanUpCallMedia]);

  /** One peer connection for either side. ICE candidates go into the call doc as they appear. */
  const createPeer = useCallback(async (callId: string, role: 'caller' | 'receiver', stream: MediaStream, callType: 'audio' | 'video', docReady: Promise<void> = Promise.resolve()) => {
    const config = await getCallIceConfig(user?.id || '');
    callDiagnostics.reset(true);
    callDiagnostics.set({ policy: config.iceTransportPolicy || 'all' });
    console.info(`[Call] ${role} starting. iceTransportPolicy=${config.iceTransportPolicy || 'all'}, TURN ${hasTurn(config.iceServers) ? 'YES' : 'NO'}, iceServers:`, describeIceServers(config.iceServers));
    const pc = new RTCPeerConnection(config);
    peerConnectionRef.current = pc;
    localStreamRef.current = stream;
    const field = role === 'caller' ? 'callerCandidates' : 'receiverCandidates';
    pc.onicegatheringstatechange = () => {
      callDiagnostics.set({ gathering: pc.iceGatheringState });
      if (pc.iceGatheringState !== 'complete') return;
      const { candidates, hasTurn: turnConfigured } = callDiagnostics.get();
      console.info('[Call] Candidate gathering complete:', candidates);
      if (turnConfigured && candidates.relay === 0) {
        console.error('[Call] NO relay candidate gathered: this device could not reach the TURN server (blocked port/protocol or bad credentials).');
        callDiagnostics.note('No relay candidate — TURN unreachable from this network');
      }
    };
    pc.onicecandidate = event => {
      if (!event.candidate) return;
      callDiagnostics.candidate(event.candidate.type);
      if (event.candidate.type === 'relay' && callDiagnostics.get().candidates.relay === 1) {
        const relayProtocol = (event.candidate as RTCIceCandidate & { relayProtocol?: string }).relayProtocol;
        console.info(`[Call] First relay candidate gathered (${event.candidate.protocol}${relayProtocol ? ` via ${relayProtocol}` : ''})`);
      }
      const candidate = event.candidate.toJSON();
      // Candidates found before the call doc exists wait for it.
      docReady
        .then(() => updateDoc(doc(firestore, 'calls', callId), { [field]: arrayUnion(candidate) }))
        .catch(error => logCallSetupError('Publishing ICE candidate', error));
    };
    stream.getTracks().forEach(track => { track.enabled = true; pc.addTrack(track, stream); });
    // Audio calls keep a video slot so the camera can start mid-call without renegotiating. Only the
    // caller adds it: the receiver uses the slot from the caller's offer (openVideoSlot), because an
    // extra one added before the offer would never be connected (that was the "no video" bug).
    if (role === 'caller' && (callType === 'audio' || !stream.getVideoTracks().length)) pc.addTransceiver('video', { direction: 'sendrecv' });
    pc.ontrack = event => {
      event.track.enabled = true;
      event.track.onunmute = () => publishRemoteTracks(event.track);
      event.track.onmute = () => publishRemoteTracks(event.track);
      event.track.onended = () => publishRemoteTracks();
      publishRemoteTracks(event.track);
    };
    const markConnected = () => {
      if (disconnectTimerRef.current) { clearTimeout(disconnectTimerRef.current); disconnectTimerRef.current = null; }
      if (activeCallRef.current?.status === 'connected') return;
      connectedAtRef.current = connectedAtRef.current || Date.now();
      stopRingtoneRef.current?.();
      stopRingtoneRef.current = null;
      updateActiveCall({ status: 'connected', startedAt: connectedAtRef.current });
    };
    /*
     * Network changes (Wi-Fi ↔ mobile data, carrier NAT rebinding) drop the route. Instead of hanging
     * up, the caller does an ICE restart: a new offer goes through the call doc, the receiver answers,
     * and fresh candidates (including TURN relay ones) are gathered. Up to 3 tries per drop.
     */
    let restartAttempts = 0;
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let lastRoute = '';
    const isUp = () => relayActiveRef.current || pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed';
    const closed = () => peerConnectionRef.current !== pc || pc.signalingState === 'closed';
    /** Only the caller restarts (no glare). From the 2nd try, or when asked, gather TURN relay candidates only. */
    const restartIce = async (reason: string, forceRelay = false) => {
      if (role !== 'caller' || closed() || pc.signalingState !== 'stable') return;
      if (restartAttempts >= 3) {
        setCallNotice('The call could not reconnect. Check your internet connection and try again.');
        void hangUpRef.current();
        return;
      }
      restartAttempts += 1;
      const relayOnly = forceRelay || restartAttempts >= 2;
      if (relayOnly && pc.getConfiguration().iceTransportPolicy !== 'relay') {
        try {
          pc.setConfiguration({ ...pc.getConfiguration(), iceTransportPolicy: 'relay' });
          callDiagnostics.set({ policy: 'relay' });
        } catch (error) { logCallSetupError('Switching to relay-only', error); }
      }
      console.info(`[Call] ICE restart ${restartAttempts}/3 (${reason})${relayOnly ? ' — forcing TURN relay' : ''}`);
      callDiagnostics.note(`ICE restart ${restartAttempts}/3: ${reason}${relayOnly ? ' (relay only)' : ''}`);
      try {
        const offer = await pc.createOffer({ iceRestart: true });
        if (closed()) return;
        await pc.setLocalDescription(offer);
        // Clearing the old answer makes sure only the receiver's fresh answer is applied.
        await updateDoc(doc(firestore, 'calls', callId), { offer: { type: offer.type, sdp: offer.sdp }, answer: null });
      } catch (error) {
        logCallSetupError('ICE restart', error);
      }
    };
    const scheduleRestart = (reason: string, delayMs: number, forceRelay = false) => {
      if (restartTimer || role !== 'caller') return;
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (!closed() && !isUp()) void restartIce(reason, forceRelay);
      }, delayMs);
    };
    const scheduleHangUp = (message: string, delayMs: number) => {
      if (disconnectTimerRef.current) return;
      disconnectTimerRef.current = setTimeout(() => {
        disconnectTimerRef.current = null;
        if (!closed() && !isUp()) {
          console.error(`[Call] Giving up: ${message}`, callDiagnostics.get());
          setCallNotice(message);
          void hangUpRef.current();
        }
      }, delayMs);
    };
    /*
     * Once offer + answer are exchanged, ICE has 10s to connect. If it hasn't, the caller restarts
     * with TURN relay only (works through carrier NAT / firewalls); if that doesn't connect either,
     * the call ends with an error instead of sitting on "Connecting…" forever.
     */
    pc.onsignalingstatechange = () => {
      if (pc.signalingState !== 'stable' || connectTimer || isUp() || closed()) return;
      connectTimer = setTimeout(() => {
        if (closed() || isUp()) return;
        console.warn('[Call] Not connected after 10s', callDiagnostics.get());
        callDiagnostics.note('Not connected after 10s');
        setCallNotice('Still connecting… trying another way.');
        // Both sides do this on their own: TURN relay restart AND the Echat server voice relay; first one to carry audio wins.
        void restartIce('not connected after 10s', true);
        startRelayRef.current(callId, 'not connected after 10s');
        scheduleHangUp('Could not connect the call. The network may be blocking calls — try again or switch networks.', 20000);
      }, 10000);
    };
    const onState = () => {
      const state = pc.connectionState || pc.iceConnectionState;
      callDiagnostics.set({ ice: pc.iceConnectionState, connection: pc.connectionState });
      if (state !== lastRoute) { lastRoute = state; console.info(`[Call] connectionState: ${pc.connectionState} / ice: ${pc.iceConnectionState}`); }
      if (isUp()) {
        if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        restartAttempts = 0;
        setCallNotice(notice => notice?.startsWith('Still connecting') ? null : notice);
        markConnected();
        void logCallRoute(pc);
      } else if (state === 'failed') {
        // All candidate pairs failed: restart ICE right away (relay only) and start the Echat server voice relay.
        scheduleRestart('ice failed', 0, true);
        startRelayRef.current(callId, 'ice failed');
        scheduleHangUp('Could not connect the call. The network may be blocking calls — try again or switch networks.', 20000);
      } else if (state === 'disconnected') {
        // Brief drops (switching Wi-Fi / mobile data) often recover by themselves; restart if not.
        scheduleRestart('disconnected', 2500);
        scheduleHangUp('Call dropped: the connection was lost.', 30000);
      }
    };
    pc.onicecandidateerror = event => {
      const error = event as RTCPeerConnectionIceErrorEvent;
      // Log every error with its URL (701 = unreachable/blocked, 401 = bad credentials) for diagnosis.
      const line = `ICE error ${explainIceError(error.errorCode)} @ ${error.url || '?'}${error.errorText ? ` "${error.errorText}"` : ''}`;
      console.warn(`[Call] ${line}`);
      if (/^turns?:/i.test(error.url || '')) callDiagnostics.note(line);
    };
    pc.onconnectionstatechange = onState;
    pc.oniceconnectionstatechange = onState;
    return pc;
  }, [publishRemoteTracks, updateActiveCall, user?.id]);

  const applyRemoteCandidates = useCallback(async (pc: RTCPeerConnection, list: RTCIceCandidateInit[]) => {
    if (!pc.remoteDescription) return;
    const start = appliedRemoteCandidatesRef.current;
    appliedRemoteCandidatesRef.current = list.length;
    for (const candidate of list.slice(start)) await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
  }, []);

  /** Follow the call doc: answer, the other side's network candidates, decline / hang-up, video switch. */
  const watchCallDoc = useCallback((callId: string, role: 'caller' | 'receiver') => {
    callUnsubscribeRef.current?.();
    let chain = Promise.resolve();
    callUnsubscribeRef.current = onSnapshot(doc(firestore, 'calls', callId), snapshot => {
      chain = chain.then(async () => {
        const data = snapshot.data() as CallDoc | undefined;
        const current = activeCallRef.current;
        const pc = peerConnectionRef.current;
        if (!data || !current || current.id !== callId || !pc || pc.signalingState === 'closed') return;

        if (data.endedAt || data.status === 'declined' || data.status === 'missed') {
          const byMe = data.endedBy === user?.id;
          if (!byMe) recordCall(callId);
          // Group call: the 1-to-1 partner left, but other people are still in the call.
          if (!byMe && groupRef.current?.members.some(member => member.id !== user?.id && member.id !== current.partnerId)) {
            setCallNotice(`${current.partnerName} left the call.`);
            dropDirectPeerRef.current();
            return;
          }
          if (!byMe) {
            if (data.status === 'declined') setCallNotice(data.reason === 'no_permission' ? `${current.partnerName} could not use their microphone/camera.` : data.reason === 'privacy' ? `${current.partnerName} isn't taking calls from you. Their privacy settings don't allow it.` : `${current.partnerName} declined the call.`);
            else if (data.status === 'missed' && role === 'caller') {
              setCallNotice(unavailableMessage(current.partnerName, data.reason));
              logMissedCall(current);
            } else setCallNotice('Call ended.');
          }
          cleanUpCallMedia();
          return;
        }
        if (role === 'caller') {
          if (data.ringingAt && current.status === 'calling') updateActiveCall({ status: 'ringing' });
          if (data.answer && pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
            stopRingtoneRef.current?.();
            stopRingtoneRef.current = null;
            if (activeCallRef.current?.status !== 'connected') updateActiveCall({ status: 'connecting' });
          }
        }
        if (role === 'receiver' && data.offer?.sdp && appliedOfferSdpRef.current && data.offer.sdp !== appliedOfferSdpRef.current && pc.signalingState === 'stable') {
          appliedOfferSdpRef.current = data.offer.sdp;
          console.info('[Call] Answering ICE restart from the caller');
          await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          await updateDoc(doc(firestore, 'calls', callId), { answer: { type: answer.type, sdp: answer.sdp } });
        }
        await applyRemoteCandidates(pc, remoteCandidates(data, role));
        // The other person turned their camera on / off (also sent over the WebSocket; whichever comes first).
        const theirType = data.currentType && data.currentTypeBy !== user?.id ? `${data.currentType}:${data.currentTypeBy}` : '';
        if (theirType && theirType !== lastCurrentTypeRef.current) {
          lastCurrentTypeRef.current = theirType;
          const video = data.currentType === 'video';
          if (partnerMediaRef.current.video !== video) setPartnerMedia({ ...partnerMediaRef.current, video });
          if (video && activeCallRef.current?.callType !== 'video') updateActiveCall({ callType: 'video' });
        }
      }).catch(error => console.warn('Call update failed:', error));
    }, error => console.warn('Call listener failed:', error));
  }, [user?.id, applyRemoteCandidates, cleanUpCallMedia, logMissedCall, updateActiveCall, setPartnerMedia]);

  /** Hang up / cancel and write the final call-history fields. */
  const hangUp = useCallback(async (missedReason?: string) => {
    stopRingtoneRef.current?.();
    stopRingtoneRef.current = null;
    const call = activeCallRef.current;
    const callId = call?.id;
    const now = Date.now();
    const room = groupRef.current;
    // Host ends the group call for everyone; anyone else just leaves it.
    if (room) wsSend(socketRef.current, { type: room.hostId === user?.id ? 'conf_end' : 'conf_leave', roomId: room.roomId });
    const directAlreadyEnded = directGoneRef.current;
    cleanUpCallMedia();
    if (!call || !callId || !user || call.group || directAlreadyEnded) return;
    const connectedAt = call.startedAt && call.status === 'connected' ? call.startedAt : null;
    const update = connectedAt
      ? { endedAt: now, endedBy: user.id, duration: Math.max(0, Math.round((now - connectedAt) / 1000)) }
      : call.isCaller && call.status !== 'connecting'
        ? { status: 'missed', reason: missedReason || 'cancelled', endedAt: now, endedBy: user.id, duration: 0 }
        : { endedAt: now, endedBy: user.id, duration: 0 };
    await updateDoc(doc(firestore, 'calls', callId), update).catch(error => console.warn('Could not save call end:', error));
    recordCall(callId);
    if (call.isCaller && !connectedAt && call.status !== 'connecting') logMissedCall(call);
  }, [user?.id, cleanUpCallMedia, logMissedCall]);
  const hangUpRef = useRef(hangUp);
  hangUpRef.current = hangUp;

  // ---------------- In-call controls: mic, camera, flip, speaker, keypad ----------------
  const initMediaState = (stream: MediaStream, callType: 'audio' | 'video') => {
    const video = stream.getVideoTracks().some(track => track.readyState === 'live');
    cameraOnRef.current = video;
    setCameraOnState(video);
    micMutedRef.current = false;
    setMicMutedState(false);
    facingRef.current = 'user';
    setFacingMode('user');
    setPartnerMedia({ muted: false, video: callType === 'video' });
    setLocalVersion(version => version + 1);
  };

  /** Tell the other side(s) my mic / camera state at once. */
  const broadcastMediaState = useCallback((videoChanged: boolean) => {
    const call = activeCallRef.current;
    if (!call) return;
    const muted = micMutedRef.current;
    const video = cameraOnRef.current;
    if (!call.group && !directGoneRef.current) {
      wsSend(socketRef.current, { type: 'call_peer_state', targetUserId: call.partnerId, callId: call.id || '', muted, video });
      if (videoChanged && call.id && user?.id) updateDoc(doc(firestore, 'calls', call.id), { currentType: video ? 'video' : 'audio', currentTypeBy: user.id }).catch(() => {});
    }
    const room = groupRef.current;
    if (room) wsSend(socketRef.current, { type: 'conf_state', roomId: room.roomId, muted, video });
  }, [user?.id]);

  /** Put my camera track (or nothing) on the 1-to-1 connection and every group connection. */
  const sendVideoEverywhere = async (track: MediaStreamTrack | null) => {
    const pc = peerConnectionRef.current;
    const slot = pc && pc.signalingState !== 'closed' ? directVideoSlot(pc) : undefined;
    if (slot) await slot.sender.replaceTrack(track).catch(error => console.warn('[Call] video replaceTrack failed', error));
    meshRef.current?.updateLocalTracks();
  };

  /** The effect's picture is what I send now. */
  const effectOnAir = () => { const pipeline = effectPipelineRef.current; return Boolean(pipeline && localStreamRef.current?.getTrackById(pipeline.track.id)); };
  /** Take the effect off the air: my camera itself goes back into my stream (the pipeline pauses, it isn't closed). */
  const detachEffect = () => {
    const pipeline = effectPipelineRef.current;
    const stream = localStreamRef.current;
    if (!pipeline) return;
    pipeline.pause();
    if (!stream) return;
    stream.getVideoTracks().forEach(track => { if (track === pipeline.track) stream.removeTrack(track); });
    if (pipeline.source.readyState === 'live' && !stream.getTrackById(pipeline.source.id)) stream.addTrack(pipeline.source);
  };
  /** Something went wrong with the effect: back to the normal camera, the call goes on, a small note. */
  const effectProblem = (message: string) => {
    console.warn('[Effects] falling back to the normal camera:', message);
    cameraEffectRef.current = 'none';
    setCameraEffectState('none');
    const wasOn = effectOnAir();
    detachEffect();
    const raw = localStreamRef.current?.getVideoTracks().find(track => track.readyState === 'live');
    if (wasOn && raw) void sendVideoEverywhere(raw).then(() => setLocalVersion(version => version + 1));
    setCallNotice(message);
  };
  /** Put the chosen effect on the air (camera on): reuse the call's pipeline, only its camera / effect change. */
  const attachEffect = async () => {
    const effect = cameraEffectRef.current;
    const stream = localStreamRef.current;
    if (effect === 'none' || !stream || !cameraOnRef.current || !activeCallRef.current) return;
    const existing = effectPipelineRef.current;
    const raw = stream.getVideoTracks().find(track => track.readyState === 'live' && track !== existing?.track);
    if (!raw) return;
    try {
      let pipeline = existing;
      if (!pipeline) { pipeline = new EffectPipeline(raw, message => effectProblem(message)); effectPipelineRef.current = pipeline; }
      else pipeline.setSource(raw);
      pipeline.setEffect(effect);
      pipeline.resume();
      stream.removeTrack(raw);
      stream.addTrack(pipeline.track);
      await sendVideoEverywhere(pipeline.track);
      setLocalVersion(version => version + 1);
    } catch (error) {
      console.warn('[Effects] could not start', error);
      if (effectPipelineRef.current && effectPipelineRef.current !== existing) { effectPipelineRef.current.dispose(); effectPipelineRef.current = null; }
      effectProblem('This effect can\'t be used on this phone. Your normal camera is shown.');
    }
  };
  /** Apply the newest chosen effect (one at a time). */
  const applyChosenEffect = async () => {
    const effect = cameraEffectRef.current;
    const started = performance.now();
    const pipeline = effectPipelineRef.current;
    if (effect === 'none') {
      if (effectOnAir()) {
        detachEffect();
        const raw = localStreamRef.current?.getVideoTracks().find(track => track.readyState === 'live');
        if (raw) { await sendVideoEverywhere(raw); setLocalVersion(version => version + 1); }
      }
    } else if (pipeline && effectOnAir()) pipeline.setEffect(effect); // already on the air: only the effect changes
    else await attachEffect();
    console.info('[Effects] switched', { effect, ms: Math.round(performance.now() - started) });
  };

  const setMicMuted = useCallback((muted: boolean) => {
    localStreamRef.current?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    micMutedRef.current = muted;
    setMicMutedState(muted);
    broadcastMediaState(false);
  }, [broadcastMediaState]);

  /** Video button: audio -> video and back, during the call (no hang-up, no new offer). */
  const setCamera = useCallback(async (on: boolean) => {
    const stream = localStreamRef.current;
    if (!stream || !activeCallRef.current) return;
    detachEffect();
    if (on) {
      let track = stream.getVideoTracks().find(item => item.readyState === 'live');
      if (!track) {
        track = await openCallCamera(facingRef.current);
        stream.getVideoTracks().forEach(old => { stream.removeTrack(old); old.stop(); });
        stream.addTrack(track);
      }
      track.enabled = true;
      cameraOnRef.current = true;
      await sendVideoEverywhere(track);
      const facing = track.getSettings().facingMode;
      if (facing === 'user' || facing === 'environment') { facingRef.current = facing; setFacingMode(facing); }
      await attachEffect();
    } else {
      cameraOnRef.current = false;
      await sendVideoEverywhere(null);
      // Turn the camera off for real (light off, saves battery).
      stream.getVideoTracks().forEach(track => { stream.removeTrack(track); track.stop(); });
    }
    setCameraOnState(cameraOnRef.current);
    setLocalVersion(version => version + 1);
    const nextType = cameraOnRef.current || partnerMediaRef.current.video ? 'video' : 'audio';
    if (activeCallRef.current?.callType !== nextType) updateActiveCall({ callType: nextType });
    broadcastMediaState(true);
  }, [broadcastMediaState, updateActiveCall]);

  /** Front <-> back camera during the call (the effect stays on: it moves to the other camera). */
  const flipCamera = useCallback(async (deviceId?: string): Promise<'user' | 'environment'> => {
    detachEffect();
    try { return await flipCameraNow(deviceId); }
    finally { await attachEffect(); }
  }, []);

  /**
   * Choose a camera effect during a video call ('none' = off). The choice shows at once; it is applied 250 ms
   * after the last tap, one change at a time (fast taps never pile up work).
   */
  const setCameraEffect = useCallback(async (effect: CameraEffect) => {
    cameraEffectRef.current = effect;
    setCameraEffectState(effect);
    if (effect !== 'none') rememberEffect(effect);
    const queue = effectQueueRef.current;
    window.clearTimeout(queue.timer);
    queue.timer = window.setTimeout(() => {
      queue.chain = queue.chain.then(() => applyChosenEffect()).catch(error => effectProblem(`The effect could not change. Your normal camera is shown. ${error instanceof Error ? '' : ''}`.trim()));
    }, 250);
  }, []);

  /** Front <-> back camera during the call. With a deviceId: use that exact camera. */
  const flipCameraNow = async (deviceId?: string): Promise<'user' | 'environment'> => {
    const stream = localStreamRef.current;
    if (!stream || !cameraOnRef.current) throw Object.assign(new Error('Turn on video first'), { name: 'CameraOff' });
    const old = stream.getVideoTracks().find(track => track.readyState === 'live');
    const oldDevice = old?.getSettings().deviceId;
    const next: 'user' | 'environment' = facingRef.current === 'user' ? 'environment' : 'user';
    let track: MediaStreamTrack;
    try {
      track = await openCallCamera(next, deviceId);
    } catch (error) {
      if ((error as DOMException)?.name === 'NotAllowedError') throw error;
      // Many phones can't open two cameras at once: free the current one, then open the other.
      old?.stop();
      try {
        track = await openCallCamera(next, deviceId);
      } catch (second) {
        const back = await openCallCamera(facingRef.current).catch(() => null);
        if (back) { stream.getVideoTracks().forEach(item => { stream.removeTrack(item); item.stop(); }); stream.addTrack(back); await sendVideoEverywhere(back); setLocalVersion(version => version + 1); }
        throw second;
      }
    }
    // Same camera again (only one, or the browser ignored the request): try the next camera in the list.
    if (!deviceId && oldDevice && track.getSettings().deviceId === oldDevice) {
      const cameras = await listCallCameras();
      const other = cameras.find(camera => camera.deviceId && camera.deviceId !== oldDevice);
      if (!other) {
        if (track !== old) track.stop();
        throw Object.assign(new Error('Only one camera on this device'), { name: 'OneCamera' });
      }
      track.stop();
      old?.stop();
      track = await openCallCamera(next, other.deviceId);
    }
    stream.getVideoTracks().forEach(item => { if (item !== track) { stream.removeTrack(item); item.stop(); } });
    if (!stream.getTrackById(track.id)) stream.addTrack(track);
    await sendVideoEverywhere(track);
    const actual = track.getSettings().facingMode;
    const label = track.label || '';
    const facing: 'user' | 'environment' = actual === 'user' || actual === 'environment' ? actual : /back|rear|environment/i.test(label) ? 'environment' : /front|user|facetime/i.test(label) ? 'user' : next;
    facingRef.current = facing;
    setFacingMode(facing);
    setLocalVersion(version => version + 1);
    return facing;
  };

  const sendDtmf = useCallback((digit: string) => {
    const pc = peerConnectionRef.current;
    const sender = pc?.getSenders().find(item => item.track?.kind === 'audio');
    try { sender?.dtmf?.insertDTMF(digit, 120, 60); } catch { /* the other side does not take tones */ }
  }, []);

  /* ---------- WhatsApp-style switch to video (1-to-1) ---------- */
  const sendVideoSignal = (action: 'request' | 'accept' | 'decline' | 'cancel' | 'off') => {
    const call = activeCallRef.current;
    if (!call || call.group) return;
    wsSend(socketRef.current, { type: 'call_video_signal', targetUserId: call.partnerId, callId: call.id || '', action });
  };
  const setVideoRequest = (next: { direction: 'out' | 'in' } | null) => {
    videoRequestRef.current = next;
    setVideoRequestState(next);
    if (videoRequestTimerRef.current) { clearTimeout(videoRequestTimerRef.current); videoRequestTimerRef.current = null; }
    if (next?.direction !== 'in') { stopVideoToneRef.current?.(); stopVideoToneRef.current = null; }
  };
  const firstName = (name: string) => (name || '').trim().split(/\s+/)[0] || 'They';

  const toggleCallVideo = async () => {
    const call = activeCallRef.current;
    if (!call) return;
    if (cameraOnRef.current) {
      // Video OFF: back to a voice call for both.
      if (videoRequestRef.current?.direction === 'out') { sendVideoSignal('cancel'); setVideoRequest(null); }
      await setCamera(false);
      if (!call.group && partnerMediaRef.current.video) sendVideoSignal('off');
      return;
    }
    await setCamera(true);
    if (call.group || directGoneRef.current) return;
    // They are already on video: just join. Otherwise ask them (my video already shows to them).
    if (partnerMediaRef.current.video) return;
    setVideoRequest({ direction: 'out' });
    sendVideoSignal('request');
    videoRequestTimerRef.current = setTimeout(() => {
      if (videoRequestRef.current?.direction !== 'out') return;
      sendVideoSignal('cancel');
      setVideoRequest(null);
      setCallNotice('No answer, stayed on voice call.');
      void setCamera(false).catch(() => {});
    }, 20_000);
  };

  const cancelVideoRequest = () => {
    if (videoRequestRef.current?.direction !== 'out') return;
    sendVideoSignal('cancel');
    setVideoRequest(null);
    void setCamera(false).catch(() => {});
  };

  const answerVideoRequest = async (accept: boolean) => {
    if (videoRequestRef.current?.direction !== 'in') return;
    setVideoRequest(null);
    stopVideoToneRef.current?.();
    stopVideoToneRef.current = null;
    if (!accept) { sendVideoSignal('decline'); return; }
    try {
      await setCamera(true);
      sendVideoSignal('accept');
    } catch (error) {
      sendVideoSignal('decline');
      setCallNotice((error as DOMException)?.name === 'NotAllowedError' ? 'Allow camera access in your browser to turn on video.' : 'Could not turn on the camera.');
    }
  };

  const handleVideoSignal = (data: Record<string, unknown>) => {
    const call = activeCallRef.current;
    if (!call || call.group || call.partnerId !== data.fromUserId) return;
    const who = firstName(call.partnerName);
    switch (data.action) {
      case 'request':
        // Both tapped Video at the same time: that's a yes from both.
        if (videoRequestRef.current?.direction === 'out') { setVideoRequest(null); sendVideoSignal('accept'); return; }
        if (cameraOnRef.current) { sendVideoSignal('accept'); return; }
        setVideoRequest({ direction: 'in' });
        try { navigator.vibrate?.([200, 100, 200]); } catch { /* no vibration */ }
        stopVideoToneRef.current?.();
        stopVideoToneRef.current = startCallTone('incoming');
        // Their side gives up after 20s; close mine too if the cancel never arrives.
        videoRequestTimerRef.current = setTimeout(() => { if (videoRequestRef.current?.direction === 'in') setVideoRequest(null); }, 22_000);
        break;
      case 'accept':
        if (videoRequestRef.current?.direction === 'out') setVideoRequest(null);
        break;
      case 'decline':
        if (videoRequestRef.current?.direction === 'out') { setVideoRequest(null); setCallNotice(`${who} stayed on audio.`); }
        break;
      case 'cancel':
        if (videoRequestRef.current?.direction === 'in') setVideoRequest(null);
        break;
      case 'off':
        if (videoRequestRef.current) setVideoRequest(null);
        if (cameraOnRef.current) void setCamera(false).catch(() => {});
        break;
    }
  };

  // Relay calls: my camera goes to the other person as small pictures through the Echat server.
  useEffect(() => {
    if (!relayOn || !cameraOn || activeCall?.group) return;
    const track = localStreamRef.current?.getVideoTracks().find(item => item.readyState === 'live');
    if (!track) return;
    return startVideoSender(track, frame => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 96 * 1024) return false;
      socket.send(frame);
      return true;
    });
  }, [relayOn, cameraOn, localVersion, activeCall?.group]);

  // Tell the other side my real mic / camera state once connected (e.g. no camera found).
  useEffect(() => {
    if (activeCall?.status === 'connected') broadcastMediaState(false);
  }, [activeCall?.status, activeCall?.id, broadcastMediaState]);

  /** The 1-to-1 partner left a group call: close only that connection, keep everyone else. */
  dropDirectPeerRef.current = () => {
    callUnsubscribeRef.current?.();
    callUnsubscribeRef.current = null;
    if (disconnectTimerRef.current) { clearTimeout(disconnectTimerRef.current); disconnectTimerRef.current = null; }
    relayRef.current?.leave();
    relayRef.current = null;
    relayActiveRef.current = false;
    setRelayOn(false);
    relayTracksRef.current.clear();
    videoRxRef.current?.stop();
    videoRxRef.current = null;
    const pc = peerConnectionRef.current;
    peerConnectionRef.current = null;
    if (pc) {
      pc.ontrack = null;
      pc.onicecandidate = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try { pc.close(); } catch { /* ignore */ }
    }
    remoteTracksRef.current.clear();
    setRemoteStream(null);
    directGoneRef.current = true;
    setDirectGone(true);
  };

  // ---------------- Group calls (max 8 people) ----------------
  const applyRoom = (data: Record<string, unknown>) => {
    const room: GroupRoomState = {
      roomId: String(data.roomId),
      hostId: String(data.hostId || ''),
      linked: Array.isArray(data.linked) ? [String(data.linked[0]), String(data.linked[1])] : null,
      members: Array.isArray(data.members) ? data.members as GroupMemberState[] : [],
      pending: Array.isArray(data.pending) ? data.pending as GroupRoomState['pending'] : []
    };
    groupRef.current = room;
    setGroup(room);
    for (const peer of meshRef.current?.list() || []) if (!room.members.some(member => member.id === peer.id)) meshRef.current?.drop(peer.id);
    return room;
  };

  const startMesh = (roomId: string): Promise<GroupMesh> => {
    if (meshRef.current?.roomId === roomId) return Promise.resolve(meshRef.current);
    if (meshStartRef.current) return meshStartRef.current;
    meshStartRef.current = getCallIceConfig(user?.id || '').then(async config => {
      meshRef.current?.close();
      const mesh: GroupMesh = new GroupMesh({
        roomId,
        config,
        send: (to, signal) => { wsSend(socketRef.current, { type: 'conf_signal', roomId, to, signal }); },
        getLocal: () => {
          const stream = localStreamRef.current;
          return { stream, audio: stream?.getAudioTracks()[0] || null, video: cameraOnRef.current ? stream?.getVideoTracks().find(track => track.readyState === 'live') || null : null };
        },
        onChange: () => { if (meshRef.current === mesh) setGroupPeers(mesh.list().map(peer => ({ id: peer.id, stream: peer.stream, state: peer.state }))); }
      });
      meshRef.current = mesh;
      meshStartRef.current = null;
      const queued = meshQueueRef.current.filter(item => item.roomId === roomId);
      meshQueueRef.current = [];
      for (const item of queued) await mesh.handle(item.from, item.signal).catch(error => console.warn('[Group call] signal failed', error));
      return mesh;
    });
    return meshStartRef.current;
  };

  /** The other person of my 1-to-1 call already has a connection with me: no second one. */
  const isLinkedPartner = (memberId: string) => {
    const call = activeCallRef.current;
    const linked = groupRef.current?.linked;
    return Boolean(call && !call.group && !directGoneRef.current && peerConnectionRef.current && call.partnerId === memberId && linked?.includes(memberId) && linked.includes(user?.id || ''));
  };

  const groupNotice = (event: string, name: string) => {
    const who = name || 'Someone';
    const text = event === 'joined' ? `${who} joined the call.` : event === 'left' ? `${who} left the call.` : event === 'removed' ? `${who} was removed from the call.`
      : event === 'declined' ? `${who} declined.` : event === 'no_answer' ? `${who} didn't answer.` : event === 'busy' ? `${who} is on another call.` : '';
    if (text) setCallNotice(text);
  };

  groupEventRef.current = data => {
    const type = String(data.type);
    const call = activeCallRef.current;
    if (type === 'call_video_signal') { handleVideoSignal(data); return; }
    if (type === 'call_peer_state' || type === 'call-switch-type') {
      if (!call || call.partnerId !== data.fromUserId || call.group) return;
      const video = type === 'call-switch-type' ? data.callType === 'video' : data.video === true;
      setPartnerMedia({ muted: type === 'call_peer_state' ? data.muted === true : partnerMediaRef.current.muted, video });
      if (video && call.callType !== 'video') updateActiveCall({ callType: 'video' });
      return;
    }
    const roomId = String(data.roomId || '');
    switch (type) {
      case 'conf_started':
        // My 1-to-1 partner started a group call: I'm in it too (no ringing).
        if (call && !call.group && call.partnerId === data.hostId && !groupRef.current) {
          groupRef.current = { roomId, hostId: String(data.hostId), linked: [String(data.hostId), user?.id || ''], members: [], pending: [] };
          wsSend(socketRef.current, { type: 'conf_join', roomId, muted: micMutedRef.current, video: cameraOnRef.current });
        }
        break;
      case 'conf_joined': {
        if (!call || (groupRef.current && groupRef.current.roomId !== roomId)) { wsSend(socketRef.current, { type: 'conf_leave', roomId }); return; }
        const room = applyRoom(data);
        // I'm the one who joined: I call everyone already here.
        void startMesh(roomId).then(mesh => {
          for (const member of room.members) {
            if (member.id === user?.id || mesh.has(member.id) || isLinkedPartner(member.id)) continue;
            void mesh.offer(member.id).catch(error => console.warn('[Group call] offer failed', error));
          }
        });
        break;
      }
      case 'conf_room':
        if (groupRef.current?.roomId !== roomId) return;
        applyRoom(data);
        if (data.event) groupNotice(String(data.event), String(data.name || ''));
        break;
      case 'conf_signal': {
        if (groupRef.current?.roomId !== roomId) return;
        const signal = data.signal as GroupSignal;
        const from = String(data.from);
        if (meshRef.current?.roomId === roomId) void meshRef.current.handle(from, signal).catch(error => console.warn('[Group call] signal failed', error));
        else { meshQueueRef.current.push({ roomId, from, signal }); void startMesh(roomId); }
        break;
      }
      case 'conf_invite': {
        if (activeCallRef.current || incomingCallRef.current || groupInviteRef.current || isSettingUpCallRef.current) {
          wsSend(socketRef.current, { type: 'conf_decline', roomId, busy: true });
          return;
        }
        setGroupInvite({ roomId, fromId: String(data.fromId), fromName: String(data.fromName || ''), fromAvatar: String(data.fromAvatar || ''), hostName: String(data.hostName || data.fromName || ''), members: Array.isArray(data.members) ? data.members as GroupInvite['members'] : [] });
        if (!stopRingtoneRef.current) stopRingtoneRef.current = startCallTone('incoming');
        break;
      }
      case 'conf_invite_cancelled':
        if (groupInviteRef.current?.roomId !== roomId) return;
        setGroupInvite(null);
        if (!activeCallRef.current) { stopRingtoneRef.current?.(); stopRingtoneRef.current = null; }
        setCallNotice('Missed group call.');
        break;
      case 'conf_invite_failed': {
        const name = inviteNamesRef.current.get(String(data.userId)) || 'This person';
        const reason = String(data.reason);
        setCallNotice(reason === 'offline' ? `${name} is not online right now.` : reason === 'busy' ? `${name} is on another call.` : reason === 'full' ? 'The call is full (8 people max).' : `${name} can't be added to calls.`);
        break;
      }
      case 'conf_force_mute':
        if (groupRef.current?.roomId !== roomId) return;
        setMicMuted(true);
        setCallNotice(`${String(data.byName || 'The host')} muted you. Tap Mute to talk again.`);
        break;
      case 'conf_removed':
        if (groupRef.current?.roomId !== roomId) return;
        groupRef.current = null;
        setCallNotice('You were removed from the call.');
        void hangUpRef.current();
        break;
      case 'conf_ended': {
        if (groupRef.current?.roomId !== roomId) return;
        groupRef.current = null;
        setGroup(null);
        meshRef.current?.close();
        meshRef.current = null;
        setGroupPeers([]);
        const directAlive = Boolean(call && !call.group && !directGoneRef.current && peerConnectionRef.current);
        if (data.reason === 'host_ended') { setCallNotice('The host ended the call.'); void hangUpRef.current(); }
        else if (!directAlive) { setCallNotice('Everyone left the call.'); void hangUpRef.current(); }
        break;
      }
      case 'conf_error':
        setCallNotice(String(data.error || 'Could not start the group call.'));
        break;
    }
  };

  /** [+ Add person]: turn this call into a group call (I'm the host) and invite people. */
  const inviteToCall = useCallback((people: { id: string; name: string }[]) => {
    const call = activeCallRef.current;
    if (!call || !user || people.length === 0) return;
    people.forEach(person => inviteNamesRef.current.set(person.id, person.name));
    let room = groupRef.current;
    if (!room) {
      const roomId = `gc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      const partnerId = call.group || directGoneRef.current ? '' : call.partnerId;
      if (!wsSend(socketRef.current, { type: 'conf_create', roomId, partnerId, muted: micMutedRef.current, video: cameraOnRef.current })) {
        setCallNotice('No connection. Check your internet and try again.');
        return;
      }
      room = { roomId, hostId: user.id, linked: partnerId ? [user.id, partnerId] : null, members: [], pending: [] };
      groupRef.current = room;
    }
    if (!wsSend(socketRef.current, { type: 'conf_invite', roomId: room.roomId, userIds: people.map(person => person.id) })) {
      setCallNotice('No connection. Check your internet and try again.');
      return;
    }
    setCallNotice(people.length === 1 ? `Calling ${people[0].name}…` : `Calling ${people.length} people…`);
  }, [user]);

  const acceptGroupInvite = async () => {
    const invite = groupInviteRef.current;
    if (!invite || !user) return;
    stopRingtoneRef.current?.();
    stopRingtoneRef.current = null;
    setGroupInvite(null);
    unlockCallAudio();
    callAudioElementRef.current?.play().catch(() => {});
    let media: Awaited<ReturnType<typeof getCallMedia>>;
    try {
      media = await getCallMedia('audio');
    } catch (error) {
      setCallNotice(callMediaErrorMessage(error, 'audio', 'accept'));
      wsSend(socketRef.current, { type: 'conf_decline', roomId: invite.roomId });
      return;
    }
    cleanUpCallMedia();
    localStreamRef.current = media.stream;
    connectedAtRef.current = Date.now();
    const joined: ActiveCall = { id: `conf:${invite.roomId}`, partnerId: invite.fromId, partnerName: invite.hostName || invite.fromName, partnerAvatar: invite.fromAvatar, callType: 'audio', isCaller: false, status: 'connected', startedAt: connectedAtRef.current, group: true };
    activeCallRef.current = joined;
    setActiveCall(joined);
    initMediaState(media.stream, 'audio');
    setPartnerMedia({ muted: false, video: false });
    groupRef.current = { roomId: invite.roomId, hostId: '', linked: null, members: [], pending: [] };
    if (!wsSend(socketRef.current, { type: 'conf_join', roomId: invite.roomId, muted: false, video: false })) {
      setCallNotice('No connection. Check your internet and try again.');
      cleanUpCallMedia();
    }
  };

  const declineGroupInvite = () => {
    const invite = groupInviteRef.current;
    if (!invite) return;
    stopRingtoneRef.current?.();
    stopRingtoneRef.current = null;
    setGroupInvite(null);
    wsSend(socketRef.current, { type: 'conf_decline', roomId: invite.roomId });
  };

  const groupKick = (userId: string) => { const room = groupRef.current; if (room) wsSend(socketRef.current, { type: 'conf_kick', roomId: room.roomId, userId }); };
  const groupMute = (userId: string) => { const room = groupRef.current; if (room) wsSend(socketRef.current, { type: 'conf_mute', roomId: room.roomId, userId }); };

  /** Mark the call connected through the voice relay (first audio from the partner arrived). */
  const activateRelay = (track: MediaStreamTrack) => {
    relayTracksRef.current.clear();
    relayTracksRef.current.set(track.id, track);
    const relayVideo = videoRxRef.current?.track;
    if (relayVideo) relayTracksRef.current.set(relayVideo.id, relayVideo);
    if (relayActiveRef.current) return;
    relayActiveRef.current = true;
    setRelayOn(true);
    console.info('[Call] connected via Echat server voice relay (Render WebSocket)');
    callDiagnostics.set({ route: 'Echat server relay (voice)' });
    callDiagnostics.note('relay: receiving audio from partner');
    if (disconnectTimerRef.current) { clearTimeout(disconnectTimerRef.current); disconnectTimerRef.current = null; }
    stopRingtoneRef.current?.();
    stopRingtoneRef.current = null;
    connectedAtRef.current = connectedAtRef.current || Date.now();
    setCallNotice(notice => notice?.startsWith('Still connecting') ? null : notice);
    if (activeCallRef.current?.status !== 'connected') updateActiveCall({ status: 'connected', startedAt: connectedAtRef.current });
    publishRemoteTracks();
  };

  const pendingTestsRef = useRef(new Map<string, (value: number) => void>());
  relayEventRef.current = ({ binary, json }) => {
    if (binary) {
      const bytes = new Uint8Array(binary);
      if (bytes[0] === TYPE_ECHO) { pendingTestsRef.current.get('echo')?.(Date.now()); return; }
      // The partner's camera through the relay: a picture → our remote video track.
      if (bytes[0] === TYPE_VIDEO) {
        if (!relayJoinRef.current) return;
        if (!videoRxRef.current) {
          videoRxRef.current = createVideoReceiver();
          const videoTrack = videoRxRef.current?.track;
          if (videoTrack) { relayTracksRef.current.set(videoTrack.id, videoTrack); if (relayActiveRef.current) publishRemoteTracks(); }
        }
        videoRxRef.current?.receive(binary);
        return;
      }
      const relay = wsRelayRef.current;
      if (!relay || !relayJoinRef.current) return;
      relay.receive(binary);
      if (!relayActiveRef.current) activateRelay(relay.outputTrack);
      return;
    }
    if (!json) return;
    if (json.type === 'call_relay_pong') { pendingTestsRef.current.get('pong')?.(json.signedIn ? 1 : 0); return; }
    if (json.callId && json.callId !== relayJoinRef.current?.callId) return;
    if (json.type === 'call_relay_joined') callDiagnostics.note(`relay: joined on server (partner ${json.partnerPresent ? 'already there' : 'not there yet'})`);
    else if (json.type === 'call_relay_peer') {
      callDiagnostics.note(`relay: partner ${json.present ? 'joined' : 'left'} the relay`);
      if (!json.present && relayActiveRef.current) {
        const pc = peerConnectionRef.current;
        const p2pUp = pc && (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
        if (!p2pUp) { setCallNotice('Call dropped: the connection was lost.'); void hangUpRef.current(); }
      }
    } else if (json.type === 'call_relay_error') {
      console.error('[Call] relay error from server:', json.error);
      callDiagnostics.note(`relay ERROR from server: ${String(json.error)}`);
    }
  };

  /**
   * Start the voice relay through the Echat server (Render). Both sides do this on their own after
   * 10s without a WebRTC connection; audio flows as soon as both have joined.
   */
  startRelayRef.current = (callId: string, reason: string) => {
    const stream = localStreamRef.current;
    const call = activeCallRef.current;
    if (relayRef.current || relayStartingRef.current || !stream || call?.id !== callId) return;
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      const line = `relay FAILED: socket to the Echat server is not connected (state ${ws ? ws.readyState : 'none'})`;
      console.error(`[Call] ${line}`);
      callDiagnostics.note(line);
      return;
    }
    const context = getCallAudioContext();
    if (!context) { callDiagnostics.note('relay FAILED: this browser has no Web Audio'); return; }
    relayStartingRef.current = true;
    console.info(`[Call] Starting Echat server voice relay (${reason})`);
    callDiagnostics.note(`relay: starting (${reason})`);
    const send = (frame: ArrayBuffer) => {
      const socket = socketRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256 * 1024) return false;
      socket.send(frame);
      return true;
    };
    createWsAudioRelay(context, stream, send).then(relay => {
      if (activeCallRef.current?.id !== callId) { relay.stop(); return; }
      wsRelayRef.current = relay;
      relayJoinRef.current = { callId, partnerId: call.partnerId };
      socketRef.current?.send(JSON.stringify({ type: 'call_relay_join', callId, partnerId: call.partnerId }));
      const watchdog = window.setInterval(() => {
        if (activeCallRef.current?.id !== callId || !wsRelayRef.current) { window.clearInterval(watchdog); return; }
        const { sent, received, dropped } = wsRelayRef.current.stats();
        callDiagnostics.set({ route: relayActiveRef.current ? `Echat server relay (voice) · sent ${sent} recv ${received} drop ${dropped}` : callDiagnostics.get().route });
        if (!relayActiveRef.current) callDiagnostics.note(`relay: waiting for partner audio (sent ${sent}, received ${received})`);
      }, 5000);
      relayRef.current = {
        leave: () => {
          window.clearInterval(watchdog);
          const socket = socketRef.current;
          if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'call_relay_leave', callId }));
          relay.stop();
          wsRelayRef.current = null;
          relayJoinRef.current = null;
        }
      };
    }).catch(error => {
      const line = `relay FAILED: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
      logCallSetupError('Voice relay', error);
      callDiagnostics.note(line);
    }).finally(() => { relayStartingRef.current = false; });
  };

  /** Console / debug-panel test of the relay path: JSON ping and a binary echo through the Echat server. */
  useEffect(() => {
    (window as Window & { echatTestRelay?: () => Promise<string> }).echatTestRelay = async () => {
      const ws = socketRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        const line = `RELAY TEST FAILED: socket to the Echat server is not open (state ${ws ? ws.readyState : 'none'})`;
        callDiagnostics.note(line); console.error(`[Call] ${line}`); return line;
      }
      const wait = (key: string, ms: number) => new Promise<number>((resolve, reject) => {
        const timer = window.setTimeout(() => { pendingTestsRef.current.delete(key); reject(new Error(`no ${key} in ${ms / 1000}s`)); }, ms);
        pendingTestsRef.current.set(key, value => { window.clearTimeout(timer); pendingTestsRef.current.delete(key); resolve(value); });
      });
      try {
        let started = Date.now();
        const pong = wait('pong', 5000);
        ws.send(JSON.stringify({ type: 'call_relay_ping', t: started }));
        const signedIn = await pong;
        const pingMs = Date.now() - started;
        started = Date.now();
        const echo = wait('echo', 5000);
        const frame = new Uint8Array(643); frame[0] = TYPE_ECHO;
        ws.send(frame.buffer);
        await echo;
        const line = `RELAY TEST OK: server reachable (ping ${pingMs}ms, audio-size echo ${Date.now() - started}ms), socket ${signedIn ? 'signed in' : 'NOT signed in — relay will refuse to join'}`;
        callDiagnostics.note(line); console.info(`[Call] ${line}`); return line;
      } catch (error) {
        const line = `RELAY TEST FAILED: ${error instanceof Error ? error.message : String(error)}`;
        callDiagnostics.note(line); console.error(`[Call] ${line}`); return line;
      }
    };
  }, []);

  // Start outgoing call
  const startCall = async (targetUserId: string, targetName: string, targetAvatar: string, callType: 'audio' | 'video') => {
    if (!user || !targetUserId || targetUserId === user.id) return;
    if (isSettingUpCallRef.current || activeCallRef.current || incomingCallRef.current) {
      setCallNotice('Finish your current call first.');
      return;
    }
    isSettingUpCallRef.current = true;
    cleanUpCallMedia();
    isSettingUpCallRef.current = true;
    unlockCallAudio();

    const callRef = doc(collection(firestore, 'calls'));
    const newCall: ActiveCall = { id: callRef.id, startedAt: undefined, partnerId: targetUserId, partnerName: targetName, partnerAvatar: targetAvatar, callType, isCaller: true, status: 'calling' };
    activeCallRef.current = newCall;
    setActiveCall(newCall);

    let stage = 'getUserMedia';
    try {
      // Ask for microphone (and camera) permission.
      const { stream, videoFallback } = await getCallMedia(callType);
      if (activeCallRef.current?.id !== callRef.id) { stream.getTracks().forEach(track => track.stop()); return; }
      if (videoFallback) setCallNotice('No camera found, so this call is starting with audio only.');
      initMediaState(stream, callType);
      stopRingtoneRef.current = startCallTone('outgoing');

      stage = 'creating the call';
      let markDocReady: () => void = () => {};
      let markDocFailed: (error: unknown) => void = () => {};
      const docReady = new Promise<void>((resolve, reject) => { markDocReady = resolve; markDocFailed = reject; });
      docReady.catch(() => {});
      const pc = await createPeer(callRef.id, 'caller', stream, callType, docReady);
      if (activeCallRef.current?.id !== callRef.id) { pc.close(); return; }
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const createdAt = Date.now();
      const base: CallDoc = {
        callerId: user.id, callerName: user.name || 'User', callerAvatar: user.avatar || '',
        receiverId: targetUserId, receiverName: targetName || 'User', receiverAvatar: targetAvatar || '',
        type: callType, callType, status: 'ringing', offer: { type: offer.type, sdp: offer.sdp }, answer: null,
        callerCandidates: [], receiverCandidates: [], duration: 0, createdAt
      };
      try {
        await setDoc(callRef, base);
        markDocReady();
        recordCall(callRef.id);
      } catch (error) {
        markDocFailed(error);
        throw error;
      }
      if (activeCallRef.current?.id !== callRef.id) {
        // Cancelled while the call was being created.
        updateDoc(callRef, { status: 'missed', reason: 'cancelled', endedAt: Date.now(), endedBy: user.id }).then(() => recordCall(callRef.id)).catch(() => {});
        return;
      }
      watchCallDoc(callRef.id, 'caller');
    } catch (err) {
      logCallSetupError(stage, err);
      const refused = stage === 'creating the call' && (err as { code?: string })?.code === 'permission-denied';
      setCallNotice(stage === 'getUserMedia' ? callMediaErrorMessage(err, callType, 'start')
        : refused ? `${targetName || 'This person'} isn't taking calls from you. Their privacy settings don't allow it, or one of you blocked the other.`
        : 'Could not start the call. Check your internet connection and try again.');
      if (stage !== 'getUserMedia') updateDoc(callRef, { status: 'missed', reason: 'failed', endedAt: Date.now(), endedBy: user.id }).then(() => recordCall(callRef.id)).catch(() => {});
      cleanUpCallMedia();
    } finally {
      isSettingUpCallRef.current = false;
    }
  };

  // Accept incoming call (runs from the Answer tap, so the permission prompt and audio playback are allowed)
  const acceptCall = async () => {
    const call = incomingCallRef.current;
    if (!call || !user) return;
    callAudioElementRef.current?.play().catch(() => {});
    unlockCallAudio();
    stopRingtoneRef.current?.();
    stopRingtoneRef.current = null;
    const callRef = doc(firestore, 'calls', call.id);
    const accepted: ActiveCall = { id: call.id, partnerId: call.callerId, partnerName: call.callerName, partnerAvatar: call.callerAvatar, callType: call.callType, isCaller: false, status: 'connecting' };
    showIncomingCall(null);
    activeCallRef.current = accepted;
    setActiveCall(accepted);
    currentCallDocIdRef.current = call.id;

    let media: Awaited<ReturnType<typeof getCallMedia>>;
    try {
      media = await getCallMedia(call.callType);
    } catch (err) {
      setCallNotice(callMediaErrorMessage(err, call.callType, 'accept'));
      updateDoc(callRef, { status: 'declined', reason: 'no_permission', endedAt: Date.now(), endedBy: user.id }).then(() => recordCall(call.id)).catch(() => {});
      cleanUpCallMedia();
      return;
    }
    try {
      const snapshot = await getDoc(callRef);
      const data = snapshot.data() as CallDoc | undefined;
      if (!data || data.status !== 'ringing' || data.endedAt || !data.offer) {
        media.stream.getTracks().forEach(track => track.stop());
        setCallNotice('This call has already ended.');
        cleanUpCallMedia();
        return;
      }
      if (activeCallRef.current?.id !== call.id) { media.stream.getTracks().forEach(track => track.stop()); return; }
      if (media.videoFallback) setCallNotice('No camera found, so you joined with audio only.');
      initMediaState(media.stream, call.callType);
      const pc = await createPeer(call.id, 'receiver', media.stream, call.callType);
      appliedOfferSdpRef.current = data.offer.sdp || '';
      await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
      openVideoSlot(pc);
      await applyRemoteCandidates(pc, remoteCandidates(data, 'receiver'));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      watchCallDoc(call.id, 'receiver');
      await updateDoc(callRef, { status: 'answered', answer: { type: answer.type, sdp: answer.sdp }, answeredAt: Date.now() });
      recordCall(call.id);
    } catch (err) {
      console.error('Failed to answer call:', err);
      setCallNotice('Could not connect the call. Check your internet connection and try again.');
      updateDoc(callRef, { endedAt: Date.now(), endedBy: user.id }).then(() => recordCall(call.id)).catch(() => {});
      cleanUpCallMedia();
    }
  };

  acceptCallRef.current = acceptCall;
  const rejectCall = async () => {
    stopRingtoneRef.current?.();
    stopRingtoneRef.current = null;
    const call = incomingCallRef.current;
    showIncomingCall(null);
    if (call && user) {
      await updateDoc(doc(firestore, 'calls', call.id), { status: 'declined', reason: 'declined', endedAt: Date.now(), endedBy: user.id }).catch(() => {});
      recordCall(call.id);
    }
  };

  const endCall = () => hangUp();

  // Caller side: nobody's device rang -> unavailable; rang but no answer -> missed.
  useEffect(() => {
    if (!activeCall?.isCaller || !activeCall.id || (activeCall.status !== 'calling' && activeCall.status !== 'ringing')) return;
    const callId = activeCall.id;
    const status = activeCall.status;
    const timer = window.setTimeout(() => {
      const current = activeCallRef.current;
      if (!current || current.id !== callId || current.status !== status) return;
      setCallNotice(status === 'calling' ? unavailableMessage(current.partnerName, 'unavailable') : `${current.partnerName} didn't answer. A missed call was added to your chat.`);
      void hangUp(status === 'calling' ? 'unavailable' : 'no_answer');
    }, status === 'calling' ? CALL_DELIVERY_TIMEOUT_MS : CALL_ANSWER_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [activeCall?.id, activeCall?.status, activeCall?.isCaller, hangUp]);

  // Closing the tab mid-call: tell the other side (best effort).
  useEffect(() => {
    const onUnload = () => { if (activeCallRef.current) void hangUpRef.current(); else if (incomingCallRef.current) void rejectCallRef.current(); };
    window.addEventListener('pagehide', onUnload);
    return () => window.removeEventListener('pagehide', onUnload);
  }, []);
  const rejectCallRef = useRef(rejectCall);
  rejectCallRef.current = rejectCall;

  const sendTyping = (receiverId: string, isTyping: boolean) => {
    if (!socketRef.current || !user || socketRef.current.readyState !== WebSocket.OPEN) return;
    socketRef.current.send(JSON.stringify({
      type: isTyping ? 'typing_start' : 'typing_stop',
      senderId: user.id,
      receiverId
    }));
  };

  const markSeen = (senderId: string) => {
    if (!socketRef.current || !user || socketRef.current.readyState !== WebSocket.OPEN) return;
    socketRef.current.send(JSON.stringify({
      type: 'message_seen',
      viewerId: user.id,
      senderId
    }));
  };

  // Mock socket object with emit() for components expecting socket.emit
  const mockSocket = {
    emit: (event: string, payload: any) => {
      if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
        socketRef.current.send(JSON.stringify({ type: event, ...payload }));
      }
    }
  };

  const onNewMessage = (cb: (msg: Message) => void) => {
    messageListeners.current.add(cb);
    return () => { messageListeners.current.delete(cb); };
  };

  const onDirectMessage = (cb: (event: { message: DirectMessage; partner: User }) => void) => {
    directMessageListeners.current.add(cb);
    return () => { directMessageListeners.current.delete(cb); };
  };

  const onDirectMessagesRead = (cb: (event: { readerId: string; senderId: string; readAt: number }) => void) => {
    directMessagesReadListeners.current.add(cb);
    return () => { directMessagesReadListeners.current.delete(cb); };
  };

  const onMessageUpdated = (cb: (msg: Message) => void) => {
    messageUpdatedListeners.current.add(cb);
    return () => { messageUpdatedListeners.current.delete(cb); };
  };

  const onMessageDeleted = (cb: (messageId: string) => void) => {
    messageDeletedListeners.current.add(cb);
    return () => { messageDeletedListeners.current.delete(cb); };
  };

  const onNotification = (cb: (n: AppNotification) => void) => {
    notificationListeners.current.add(cb);
    return () => { notificationListeners.current.delete(cb); };
  };

  const onPostDeleted = (cb: (postId: string) => void) => {
    postDeleteListeners.current.add(cb);
    return () => { postDeleteListeners.current.delete(cb); };
  };

  const onPostUpdated = (cb: (post: Post) => void) => {
    postUpdateListeners.current.add(cb);
    return () => { postUpdateListeners.current.delete(cb); };
  };

  const onNewPost = (cb: (post: Post) => void) => {
    newPostListeners.current.add(cb);
    return () => { newPostListeners.current.delete(cb); };
  };

  const onStoryCreated = (cb: (story: Story) => void) => {
    storyListeners.current.add(cb);
    return () => { storyListeners.current.delete(cb); };
  };

  const onLiveStarted = (cb: (stream: LiveStream) => void) => {
    liveStartedListeners.current.add(cb);
    return () => { liveStartedListeners.current.delete(cb); };
  };

  const onLiveStopped = (cb: (streamId: string) => void) => {
    liveStoppedListeners.current.add(cb);
    return () => { liveStoppedListeners.current.delete(cb); };
  };

  const onLiveStreamUpdated = (cb: (stream: LiveStream) => void) => {
    liveStreamUpdatedListeners.current.add(cb);
    return () => { liveStreamUpdatedListeners.current.delete(cb); };
  };

  const onLiveComment = (cb: (comment: LiveComment) => void) => {
    liveCommentListeners.current.add(cb);
    return () => { liveCommentListeners.current.delete(cb); };
  };

  const onLiveReaction = (cb: (data: { emoji: string; userName?: string; userId?: string }) => void) => {
    liveReactionListeners.current.add(cb);
    return () => { liveReactionListeners.current.delete(cb); };
  };

  const onLiveViewersUpdated = (cb: (count: number) => void) => {
    liveViewersUpdatedListeners.current.add(cb);
    return () => { liveViewersUpdatedListeners.current.delete(cb); };
  };

  const onLiveSignal = (cb: (data: { streamId: string; fromUserId: string; signal: Record<string, any> }) => void) => {
    liveSignalListeners.current.add(cb);
    return () => { liveSignalListeners.current.delete(cb); };
  };

  const onLiveCaption = useCallback((cb: (data: { streamId: string; text: string; createdAt: number }) => void) => {
    liveCaptionListeners.current.add(cb);
    return () => { liveCaptionListeners.current.delete(cb); };
  }, []);
  const sendLiveCaption = useCallback((streamId: string, text: string) => {
    if (socketRef.current?.readyState === WebSocket.OPEN) socketRef.current.send(JSON.stringify({ type: 'live-caption', streamId, text }));
  }, []);
  const switchCallType = useCallback((callType: 'audio' | 'video') => {
    const call = activeCallRef.current;
    if (!call) return;
    updateActiveCall({ callType });
    if (call.id && user?.id) updateDoc(doc(firestore, 'calls', call.id), { currentType: callType, currentTypeBy: user.id }).catch(() => {});
  }, [updateActiveCall, user?.id]);

  return (
    <SocketContext.Provider
      value={{
        isConnected,
        onlineUserIds,
        typingUsers,
        activeCall,
        incomingCall,
        startCall,
        acceptCall,
        rejectCall,
        endCall,
        sendTyping,
        markSeen,
        peerConnectionRef,
        localStreamRef,
        remoteStream,
        speakerEnabled,
        setSpeakerEnabled,
        registerCallAudioElement,
        socket: mockSocket,
        onNewMessage,
        onDirectMessage,
        onDirectMessagesRead,
        onMessageUpdated,
        onMessageDeleted,
        onPostUpdated,
        onPostDeleted,
        onNotification,
        callNotice,
        clearCallNotice: () => setCallNotice(null),
        onNewPost,
        onStoryCreated,
        onLiveStarted,
        onLiveStopped,
        onLiveStreamUpdated,
        onLiveComment,
        onLiveReaction,
        onLiveViewersUpdated,
        onLiveSignal,
        onLiveCaption,
        sendLiveCaption,
        switchCallType,
        micMuted,
        setMicMuted,
        cameraOn,
        setCamera,
        facingMode,
        flipCamera,
        cameraEffect,
        setCameraEffect,
        localVersion,
        partnerMedia,
        directGone,
        sendDtmf,
        relayOn,
        videoRequest,
        toggleCallVideo,
        answerVideoRequest,
        cancelVideoRequest,
        group,
        groupPeers,
        groupInvite,
        inviteToCall,
        acceptGroupInvite,
        declineGroupInvite,
        groupKick,
        groupMute
      }}
    >
      {children}
    </SocketContext.Provider>
  );
};

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (!context) throw new Error('useSocket must be used within a SocketProvider');
  return context;
};
