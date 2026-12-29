import { shareableAvatar } from '../services/myPrivacy';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { LiveSetup, setupPayload, type LiveSetupData } from './live/LiveSetup';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { liveRtcConfig } from '../utils/liveRtc';
import { api } from '../services/api';
import { auth } from '../services/firebase';
import { LiveStream, LiveComment, LiveCategory, LiveLocation } from '../types';
import { addLiveComment, blockLiveViewer, deleteLiveComment, listenLiveComments, onLiveStreamNews, LIVE_LOCATIONS, timeoutLiveUser } from '../services/liveDiscovery';
import { collection, query, where } from 'firebase/firestore';
import { doc, onSnapshot } from 'firebase/firestore';
import { liveDb } from '../services/firebase';
import { LiveConfirm, LiveToast } from './live/LiveConfirm';
import { LiveHostTools, useLiveRoomDoc } from './live/LiveHostTools';
import { LiveStudio, type StreamHealth } from './live/LiveStudio';
import { BlurFill } from './live/BlurFill';
import { cameraSize, fitCameraShape, fitFor, isUprightDevice, shapeOf, useUpright, useVideoAspect, useWindowSize, type CameraReport } from './live/videoShape';
import { noteIssue } from '../services/diag';
import { LiveEndSummary, type ReplayProgress } from './live/LiveReplay';
import { LiveReplayRecorder, canRecordReplay } from '../services/liveRecorder';
import { cloudinaryVideoPoster } from '../services/upload';
import { ChatLine, GiftLayer, GuestTiles, QuestionOverlay, isPaid, type GuestTile } from './live/LiveViewerExtras';
import { LiveFloatingComments } from './live/LiveFloatingComments';
import { VerifiedBadge } from './VerifiedBadge';
import { SoftwareLivePreview } from './SoftwareLivePreview';
import { avatarSrc } from './UserAvatar';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Radio,
  Users,
  Copy,
  Eye,
  EyeOff,
  Heart,
  Send,
  X,
  Lock,
  ShieldCheck,
  AlertCircle,
  Clock,
  Flame,
  ThumbsUp,
  Smile,
  Check,
  Trash2,
  Ban,
  MoreVertical,
  Captions,
  RotateCcw,
  SwitchCamera
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { useBackButton } from '../hooks/useBackButton';
import { getGoLiveEligibility } from '../config/featureFlags';
import { AudioPresets, ConnectionQuality, DisconnectReason, ParticipantEvent, Room, RoomEvent, Track, VideoPresets, type LocalTrackPublication, type LocalVideoTrack } from 'livekit-client';
import { friendlyError } from '../services/friendlyError';

type VideoQuality = 'auto' | '1080p' | '720p' | '480p' | 'saver';
/**
 * Camera capture + top-layer encoding per quality. Every quality publishes simulcast (low 360p and
 * 720p layers under the top one), so each viewer automatically gets what their internet can carry.
 * Auto = 1080p top layer when the camera supports it.
 */
const QUALITY_DIMENSIONS: Record<VideoQuality, { width: number; height: number; fps: number; maxBitrate: number; label: string }> = {
  auto: { width: 1920, height: 1080, fps: 30, maxBitrate: 3_000_000, label: 'Auto (best)' },
  '1080p': { width: 1920, height: 1080, fps: 30, maxBitrate: 3_000_000, label: '1080p HD' },
  '720p': { width: 1280, height: 720, fps: 30, maxBitrate: 1_700_000, label: '720p' },
  '480p': { width: 854, height: 480, fps: 30, maxBitrate: 900_000, label: '480p' },
  saver: { width: 640, height: 360, fps: 15, maxBitrate: 350_000, label: 'Data Saver' }
};

/** Microphone: clean voice by default; Music Mode keeps music intact (no noise suppression / AGC). */
const micConstraints = (musicMode: boolean, deviceId?: string): MediaTrackConstraints => ({
  ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  echoCancellation: !musicMode,
  noiseSuppression: !musicMode,
  autoGainControl: !musicMode,
  channelCount: { ideal: 2 },
  sampleRate: { ideal: 48000 }
});

/** What went wrong with the camera / microphone, in words the host can act on. */
function cameraProblem(error: unknown): string {
  const name = (error as { name?: string } | null)?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Camera and microphone are blocked. Allow them for Echat in your browser or phone settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera or microphone was found on this device.';
  if (name === 'NotReadableError' || name === 'AbortError') return 'Your camera or microphone is being used by another app (a call or the camera app). Close it, then try again.';
  return 'Camera or microphone access is unavailable.';
}

interface GoLiveModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLiveStarted?: (session: LiveStream) => void;
  onStreamStarted?: (session: LiveStream) => void;
  onLiveEnded?: () => void;
  onStreamEnded?: () => void;
}

export const GoLiveModal: React.FC<GoLiveModalProps> = ({
  isOpen,
  onClose,
  onLiveStarted,
  onStreamStarted,
  onLiveEnded,
  onStreamEnded
}) => {
  const { user, isDeveloper, isLoading: authLoading, logout } = useAuth();
  const { onLiveComment, onLiveReaction, onLiveViewersUpdated, onLiveSignal, sendLiveCaption, socket } = useSocket();

  const [streamTitle, setStreamTitle] = useState(`${user?.name || 'User'} is live on Echat`);
  const [streamCategory, setStreamCategory] = useState<LiveCategory>('Just Chatting');
  const [streamLocation, setStreamLocation] = useState<LiveLocation | ''>(() => {
    const profileCity = (user?.location || '').toLowerCase();
    return LIVE_LOCATIONS.find(city => city !== 'Other' && profileCity.includes(city.toLowerCase())) || '';
  });
  const [streamUnderReview, setStreamUnderReview] = useState(false);
  // YouTube-style setup (details, stream, engagement) comes first; the studio opens after "Go Live now".
  const [setupDone, setSetupDone] = useState(false);
  const [liveSetup, setLiveSetup] = useState<LiveSetupData | null>(null);
  const [scheduledInfo, setScheduledInfo] = useState<{ title: string; when: number } | null>(null);
  const [commentMenuId, setCommentMenuId] = useState<string | null>(null);
  const [isBroadcasting, setIsBroadcasting] = useState(false);
  const [currentSession, setCurrentSession] = useState<LiveStream | null>(null);
  const sessionRef = useRef<LiveStream | null>(null); sessionRef.current = currentSession;
  const [streamDuration, setStreamDuration] = useState(0);
  const [, setPeakViewers] = useState(0);
  const [endConfirmationOpen, setEndConfirmationOpen] = useState(false);
  const [endingLive, setEndingLive] = useState(false);
  const [endSummary, setEndSummary] = useState<{ streamId: string; durationSec: number; comments: number; newFollowers: number; obs: boolean } | null>(null);
  const [replayProgress, setReplayProgress] = useState<ReplayProgress>({ phase: 'idle', percent: 0 });
  const [replayNote, setReplayNote] = useState('');
  const recorderRef = useRef<LiveReplayRecorder | null>(null);
  const uploadRecorderRef = useRef<{ recorder: LiveReplayRecorder; streamId: string } | null>(null);
  const newFollowersRef = useRef(0);
  const [studioMode, setStudioMode] = useState<'camera' | 'software'>('camera');
  const [streamKey, setStreamKey] = useState('');
  const [streamKeyServerUrl, setStreamKeyServerUrl] = useState('');
  const [streamKeyIngestConfigured, setStreamKeyIngestConfigured] = useState(false);
  /** This person has no stream key yet: one is made only when they tap "Create my stream key". */
  const [streamKeyMissing, setStreamKeyMissing] = useState(false);
  const createStreamKeyRef = useRef(false);
  const [streamKeyLoading, setStreamKeyLoading] = useState(false);
  const [streamKeyVisible, setStreamKeyVisible] = useState(false);
  const [streamKeyError, setStreamKeyError] = useState('');
  const [streamKeyNotice, setStreamKeyNotice] = useState('');
  const [commentInput, setCommentInput] = useState('');
  const [comments, setComments] = useState<LiveComment[]>([]);
  const [hostReplyTo, setHostReplyTo] = useState<LiveComment | null>(null);
  const hostCommentsRef = useRef<HTMLDivElement | null>(null);
  // Newest comment in view (unless the host scrolled up to read older ones).
  useEffect(() => {
    const box = hostCommentsRef.current;
    if (box && box.scrollHeight - box.clientHeight - box.scrollTop < 160) box.scrollTop = box.scrollHeight;
  }, [comments.length]);
  const [floatingReactions, setFloatingReactions] = useState<{ id: string; emoji: string; left: number }[]>([]);

  // Camera & Mic hardware controls
  const [isVideoMuted, setIsVideoMuted] = useState(false);
  const [isAudioMuted, setIsAudioMuted] = useState(false);
  const [hasCameraPermission, setHasCameraPermission] = useState<boolean | null>(null);
  const [videoQuality, setVideoQuality] = useState<VideoQuality>('auto');
  const videoQualityRef = useRef<VideoQuality>('auto');
  // Music Mode (church, concerts): no noise suppression / echo cancellation / auto gain, stereo HQ audio.
  const [musicMode, setMusicMode] = useState(false);
  const musicModeRef = useRef(false);
  // Host network health while live: LiveKit connection quality + the bitrate actually being sent.
  const [hostNetwork, setHostNetwork] = useState<StreamHealth | null>(null);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const facingModeRef = useRef<'user' | 'environment'>('user');
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [liveConfig, setLiveConfig] = useState<{ ready: boolean; missing: string[]; liveKitUrlLooksValid: boolean; webhookUrl: string; liveKitAuthOk?: boolean | null; liveKitError?: string } | null>(null);
  const [streamKeyRetry, setStreamKeyRetry] = useState(0);
  const [rtmpDetails, setRtmpDetails] = useState<{ title: string; category: string; location: string }>({ title: '', category: 'Just Chatting', location: '' });
  const [resetKeyConfirmOpen, setResetKeyConfirmOpen] = useState(false);
  const [endSoftwareConfirmOpen, setEndSoftwareConfirmOpen] = useState(false);
  const [endingSoftware, setEndingSoftware] = useState(false);
  const [liveToast, setLiveToast] = useState('');
  const [hostGuestTiles, setHostGuestTiles] = useState<GuestTile[]>([]);
  const guestAudioRef = useRef<HTMLAudioElement[]>([]);
  const [softwareLive, setSoftwareLive] = useState<LiveStream | null>(null);
  // Part 2: the live's interactive room (polls, Q&A, guests, Super Chat…) for whichever live is on.
  const [softwareComments, setSoftwareComments] = useState<LiveComment[]>([]);
  useEffect(() => {
    if (!softwareLive?.id) { setSoftwareComments([]); return; }
    return listenLiveComments(softwareLive.id, setSoftwareComments, () => {});
  }, [softwareLive?.id]);
  const hostRoomDoc = useLiveRoomDoc(isBroadcasting ? currentSession?.id || '' : softwareLive?.id || '');
  const reportNewFollowers = useRef((count: number) => { newFollowersRef.current = count; }).current;
  // OBS live ended (End Live in the studio, or OBS stopped): show the summary for it.
  const lastSoftwareLiveRef = useRef<LiveStream | null>(null);
  const softwareCountRef = useRef(0); softwareCountRef.current = softwareComments.length;
  useEffect(() => {
    const previous = lastSoftwareLiveRef.current;
    lastSoftwareLiveRef.current = softwareLive;
    if (previous && !softwareLive && !isBroadcasting) {
      setEndSummary({ streamId: previous.id, durationSec: Math.max(0, Math.round((Date.now() - (previous.startedAt || Date.now())) / 1000)), comments: softwareCountRef.current, newFollowers: newFollowersRef.current, obs: true });
      void api.liveRoomAction(previous.id, 'summary-save', { durationSec: Math.round((Date.now() - (previous.startedAt || Date.now())) / 1000), comments: softwareCountRef.current, newFollowers: newFollowersRef.current }).catch(() => {});
    }
  }, [softwareLive, isBroadcasting]);
  // The studio shows the camera in a new <video>: give it the live camera stream.
  useEffect(() => {
    if (!isBroadcasting) return;
    const el = videoPreviewRef.current;
    if (el && mediaStreamRef.current && el.srcObject !== mediaStreamRef.current) { el.srcObject = mediaStreamRef.current; void el.play().catch(() => {}); }
  }, [isBroadcasting]);
  type RtmpInput = { videoKbps: number; width: number; height: number; framerate: number; audioKbps: number; channels: number; sampleRate: number };
  const [rtmpPoll, setRtmpPoll] = useState<{ publishing: boolean; ingressStatus: number; held: boolean; input: RtmpInput | null } | null>(null);
  const [softwareNow, setSoftwareNow] = useState(() => Date.now());
  const lastReactionCountRef = useRef<number | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [selectedMicrophoneId, setSelectedMicrophoneId] = useState('');
  const [availablePages, setAvailablePages] = useState<{ id: string; name: string }[]>([]);
  const [taggedPageIds, setTaggedPageIds] = useState<string[]>([]);
  const [pageSearch, setPageSearch] = useState('');
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [captionLanguage, setCaptionLanguage] = useState('en-US');
  const [liveCaption, setLiveCaption] = useState('');
  const [sourceError, setSourceError] = useState('');
  const [liveStartError, setLiveStartError] = useState('');
  const [cameraRetry, setCameraRetry] = useState(0);
  const [accessInfo, setAccessInfo] = useState<Awaited<ReturnType<typeof api.getLiveAccess>> | null>(null);
  const [accessLoading, setAccessLoading] = useState(true);
  const [accessReason, setAccessReason] = useState('');
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessError, setAccessError] = useState('');
  const [accessNotice, setAccessNotice] = useState('');
  const [accessErrorCode, setAccessErrorCode] = useState('');
  const [accessCheckAttempts, setAccessCheckAttempts] = useState(0);
  const [authWaitExpired, setAuthWaitExpired] = useState(false);

  const firebaseUser = auth.currentUser;
  const developerUid = String(import.meta.env.VITE_SUPER_ADMIN_UID || '').trim();
  const configuredDeveloper = Boolean(firebaseUser && developerUid && firebaseUser.uid === developerUid);
  const developerIdentity = Boolean(isDeveloper || configuredDeveloper);
  const signedIn = Boolean(user || firebaseUser);

  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);
  /** The live screen's <video>: whenever it is (re)created (phone turned, studio opened), it gets the camera at once. */
  /** Measure the camera's real frames and make them match how the phone is held (see fitCameraShape). */
  // One check at a time (each changes the camera's settings): a second one waits for the first.
  const cameraCheckRef = useRef<Promise<unknown>>(Promise.resolve());
  const checkCameraShape = useCallback((track: MediaStreamTrack | undefined, upright?: boolean) => {
    if (!track || track.kind !== 'video') return;
    // `upright` left out: decided when the check runs (the phone may have finished turning by then).
    cameraCheckRef.current = cameraCheckRef.current.then(() => fitCameraShape(track, QUALITY_DIMENSIONS[videoQualityRef.current], upright ?? isUprightDevice())).then((report: CameraReport | null) => {
      if (!report) return;
      // Numbers only (no names, no ids): to the Echat developer log, so real-phone results can be read there too.
      noteIssue({ feature: 'live-camera', op: 'shape', outcome: report.ok ? 'recovered' : 'failed', detail: `${report.upright ? 'upright' : 'sideways'} ${report.orientation}; frames ${report.frames}; settings ${report.settings}; ${report.steps.join(' | ')}` });
    }).catch(() => {});
  }, []);
  const attachLivePreview = useCallback((el: HTMLVideoElement | null) => {
    videoPreviewRef.current = el;
    const stream = mediaStreamRef.current;
    if (el && stream && el.srcObject !== stream) { el.srcObject = stream; void el.play().catch(() => {}); }
  }, []);
  // The camera's real shape (upright phone 9:16, sideways 16:9): the host's preview box takes it.
  const previewAspect = useVideoAspect(videoPreviewRef);
  const upright = useUpright();
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const livePeersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const livePendingCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const endSummaryTimerRef = useRef<number | null>(null);
  const endingLiveRef = useRef(false);
  const recognitionRef = useRef<any>(null);
  const lastCaptionSentRef = useRef(0);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const liveKitRoomRef = useRef<Room | null>(null);
  const streamKeyOwnerRef = useRef(firebaseUser?.uid || user?.id || '');
  streamKeyOwnerRef.current = firebaseUser?.uid || user?.id || '';
  const streamKeyLoadedForRef = useRef('');

  useBackButton(isOpen, () => {
    if (endingLive || replayProgress.phase === 'saving') return;
    if (isBroadcasting) setEndConfirmationOpen(true);
    else onClose();
  }, 'go-live-studio');

  useEffect(() => () => {
    if (endSummaryTimerRef.current) clearTimeout(endSummaryTimerRef.current);
  }, []);

  useEffect(() => {
    if (!isOpen && endSummaryTimerRef.current) {
      clearTimeout(endSummaryTimerRef.current);
      endSummaryTimerRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isBroadcasting || !currentSession || !captionsEnabled) { recognitionRef.current?.stop?.(); recognitionRef.current = null; return; }
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) return;
    const recognition = new SpeechRecognition(); recognitionRef.current = recognition;
    recognition.continuous = true; recognition.interimResults = true; recognition.lang = captionLanguage === 'auto' ? navigator.language || 'en-US' : captionLanguage;
    recognition.onresult = (event: any) => {
      const text = String(event.results[event.results.length - 1]?.[0]?.transcript || '').trim();
      if (!text) return;
      setLiveCaption(text);
      const now = Date.now();
      if (now - lastCaptionSentRef.current >= 1000 && event.results[event.results.length - 1]?.isFinal) { lastCaptionSentRef.current = now; sendLiveCaption(currentSession.id, text); }
    };
    recognition.onend = () => { if (recognitionRef.current === recognition && captionsEnabled) { try { recognition.start(); } catch { /* ignore */ } } };
    try { recognition.start(); } catch { /* ignore */ }
    return () => { recognitionRef.current = null; try { recognition.stop(); } catch { /* ignore */ } };
  }, [isBroadcasting, currentSession?.id, captionsEnabled, captionLanguage, sendLiveCaption]);

  const startScreenShare = async () => {
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const screenVideo = screen.getVideoTracks()[0];
      if (!screenVideo) throw new Error('No screen video source was selected');
      const current = mediaStreamRef.current;
      if (current) {
        current.getVideoTracks().forEach(track => { current.removeTrack(track); track.stop(); });
        for (const peer of livePeersRef.current.values()) {
          const sender = peer.getSenders().find(item => item.track?.kind === 'video');
          if (sender) await sender.replaceTrack(screenVideo);
        }
        current.addTrack(screenVideo);
        const screenAudio = screen.getAudioTracks()[0];
        if (screenAudio) current.addTrack(screenAudio);
        if (videoPreviewRef.current) { videoPreviewRef.current.srcObject = current; videoPreviewRef.current.play().catch(() => {}); }
      } else mediaStreamRef.current = screen;
      screenStreamRef.current = screen;
      setHasCameraPermission(true);
      screenVideo.onended = async () => {
        screenStreamRef.current = null;
        try {
          const camera = await navigator.mediaDevices.getUserMedia({ video: selectedCameraId ? { deviceId: { exact: selectedCameraId } } : true, audio: false });
          const track = camera.getVideoTracks()[0]; const active = mediaStreamRef.current;
          if (active && track) { for (const peer of livePeersRef.current.values()) { const sender = peer.getSenders().find(item => item.track?.kind === 'video'); if (sender) await sender.replaceTrack(track).catch(() => {}); } active.getVideoTracks().forEach(old => { active.removeTrack(old); old.stop(); }); active.addTrack(track); if (videoPreviewRef.current) { videoPreviewRef.current.srcObject = active; videoPreviewRef.current.play().catch(() => {}); } }
        } catch { setSourceError('Capture card not found - check USB / OBS Virtual Camera is running.'); }
      };
    } catch (error) {
      const e = error as DOMException;
      if (e.name !== 'NotAllowedError') console.warn('Screen share source unavailable; choose a camera or capture card instead.', error);
    }
  };

  // Go Live rule: admins always; anyone else as soon as an admin approves them. Account age never blocks.
  // The server's answer (accessInfo) wins over the cached profile, so an approval or revoke counts at once.
  const goLiveEligibility = getGoLiveEligibility({ role: user?.role, isAdmin: user?.isAdmin, isDeveloper: developerIdentity, liveAccess: accessInfo?.liveAccess ?? user?.liveAccess, isBlocked: user?.isBlocked });
  const isLiveBlocked = goLiveEligibility.blocked && !goLiveEligibility.developer;
  const hasLivePermission = Boolean(goLiveEligibility.developer || (!isLiveBlocked && (goLiveEligibility.approved || accessInfo?.canGoLive)));

  const checkLiveAccess = async () => {
    if (authLoading || !signedIn) return;
    setAccessLoading(true);
    setAccessError('');
    setAccessErrorCode('');
    try {
      if (developerIdentity) {
        const info = { liveAccess: 'approved' as const, mode: 'approved_only' as const, canGoLive: true, request: null, accountAgeDays: 0, daysUntilEligible: 0, autoApproved: false };
        setAccessInfo(info);
        console.info('[Go Live] Access check', { uid: firebaseUser?.uid || user?.id, liveAccess: info.liveAccess, role: user?.role || 'super_admin', accountAgeDays: info.accountAgeDays });
        return;
      }
      const info = await api.getLiveAccess(true);
      setAccessInfo(info);
      setAccessCheckAttempts(0);
      if (info.autoApproved) setAccessNotice('You are now eligible! Your account has been approved for Go Live.');
      console.info('[Go Live] Access check', { uid: firebaseUser?.uid || user?.id, liveAccess: info.liveAccess, role: user?.role || 'user', accountAgeDays: info.accountAgeDays });
    } catch (error) {
      const liveError = error as Error & { code?: string };
      setAccessError(friendlyError(error, 'Could not check Go Live access.'));
      setAccessErrorCode(liveError.code || 'unknown');
      setAccessCheckAttempts(count => count + 1);
      console.error('[Go Live] Access check failed', { uid: firebaseUser?.uid || user?.id, code: liveError.code || 'unknown', error });
    } finally {
      setAccessLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !authLoading) { setAuthWaitExpired(false); return; }
    const timeout = window.setTimeout(() => setAuthWaitExpired(true), 3000);
    return () => window.clearTimeout(timeout);
  }, [isOpen, authLoading]);

  // Ask the server every time Go Live opens: an admin's Approve works immediately, no reload needed.
  useEffect(() => {
    if (!isOpen) return;
    setAccessError('');
    setAccessNotice('');
    if (authLoading) { setAccessLoading(true); return; }
    if (!signedIn) { setAccessInfo(null); setAccessLoading(false); return; }
    if (developerIdentity) {
      setAccessInfo({ liveAccess: 'approved', mode: 'approved_only', canGoLive: true, request: null, accountAgeDays: 0, daysUntilEligible: 0, autoApproved: false });
      setAccessLoading(false);
      return;
    }
    let active = true;
    setAccessLoading(true);
    api.getLiveAccess(true).then(info => {
      if (active) setAccessInfo(info);
    }).catch(error => {
      if (active) setAccessError(friendlyError(error, 'Could not check Go Live access.'));
    }).finally(() => {
      if (active) setAccessLoading(false);
    });
    return () => { active = false; };
  }, [isOpen, authLoading, signedIn, developerIdentity, user?.id]);

  const sendAccessRequest = async () => {
    setAccessBusy(true); setAccessError('');
    try {
      await api.requestLiveAccess(accessReason);
      setAccessReason('');
      setAccessNotice('Request sent to Admin');
      const updated = await api.getLiveAccess();
      setAccessInfo(updated);
    } catch (error) { setAccessError(friendlyError(error, 'Could not send your request.')); }
    finally { setAccessBusy(false); }
  };

  const cancelAccessRequest = async () => {
    setAccessBusy(true); setAccessError('');
    try { await api.cancelLiveAccessRequest(); setAccessInfo(await api.getLiveAccess()); }
    catch (error) { setAccessError(friendlyError(error, 'Could not cancel your request.')); }
    finally { setAccessBusy(false); }
  };

  // Initialize camera preview if eligible and open
  useEffect(() => {
    if (!isOpen || !hasLivePermission || studioMode !== 'camera') return;

    let isMounted = true;
    async function startCamera() {
      if (screenStreamRef.current && !selectedCameraId) return;
      try {
        setSourceError('');
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            ...(selectedCameraId ? { deviceId: { exact: selectedCameraId } } : { facingMode: { ideal: facingModeRef.current } }),
            // Upright phone: an upright (9:16) picture. Asking a phone held upright for a wide one made it crop
            // the camera (the face zoomed in and cut off). Capture cards keep their own shape.
            width: { ideal: (selectedCameraId ? QUALITY_DIMENSIONS[videoQualityRef.current] : cameraSize(QUALITY_DIMENSIONS[videoQualityRef.current])).width },
            height: { ideal: (selectedCameraId ? QUALITY_DIMENSIONS[videoQualityRef.current] : cameraSize(QUALITY_DIMENSIONS[videoQualityRef.current])).height },
            ...(selectedCameraId ? {} : { aspectRatio: { ideal: shapeOf(cameraSize(QUALITY_DIMENSIONS[videoQualityRef.current])) } }),
            frameRate: { ideal: QUALITY_DIMENSIONS[videoQualityRef.current].fps }
          },
          audio: micConstraints(musicModeRef.current, selectedMicrophoneId || undefined)
        });
        if (isMounted) {
          mediaStreamRef.current = stream;
          const liveTrack = stream.getVideoTracks()[0];
          for (const peer of livePeersRef.current.values()) {
            const sender = peer.getSenders().find(item => item.track?.kind === 'video');
            if (sender && liveTrack) await sender.replaceTrack(liveTrack).catch(() => {});
          }
          setDevices(await navigator.mediaDevices.enumerateDevices());
          if (videoPreviewRef.current) {
            videoPreviewRef.current.srcObject = stream;
            videoPreviewRef.current.play().catch(() => {});
          }
          setHasCameraPermission(true);
          if (!selectedCameraId) checkCameraShape(liveTrack);
        }
      } catch (err) {
        console.warn('Camera or microphone access is unavailable:', err);
        if (selectedCameraId) {
          setSourceError('Capture card not found - check USB / OBS Virtual Camera is running. Switching to your phone camera.');
          try {
            const fallback = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
            if (isMounted) { mediaStreamRef.current?.getTracks().forEach(track => track.stop()); mediaStreamRef.current = fallback; if (videoPreviewRef.current) videoPreviewRef.current.srcObject = fallback; setHasCameraPermission(true); setSelectedCameraId(''); }
            return;
          } catch { /* ignore */ }
        }
        if (isMounted) {
          setHasCameraPermission(false);
          setSourceError(cameraProblem(err));
        }
      }
    }

    startCamera();

    return () => {
      isMounted = false;
      const streams = new Set([mediaStreamRef.current, screenStreamRef.current].filter((stream): stream is MediaStream => Boolean(stream)));
      for (const stream of streams) {
        stream.getTracks().forEach(track => {
          track.onended = null;
          track.stop();
        });
      }
      mediaStreamRef.current = null;
      screenStreamRef.current = null;
      if (videoPreviewRef.current) videoPreviewRef.current.srcObject = null;
    };
    // Quality changes resize the running track (changeVideoQuality) instead of restarting the camera,
    // so switching quality while live no longer drops the published LiveKit track.
  }, [isOpen, hasLivePermission, studioMode, selectedCameraId, selectedMicrophoneId, cameraRetry]);

  useEffect(() => {
    if (!isOpen || studioMode !== 'software') return;
    if (!signedIn) {
      setStreamKey('');
      setStreamKeyError('');
      return;
    }
    const ownerId = firebaseUser?.uid || user?.id || '';
    let active = true;
    setStreamKeyLoading(true);
    // Same person → keep showing the saved key while it refreshes (never an empty "—").
    if (streamKeyLoadedForRef.current !== ownerId) { setStreamKey(''); setStreamKeyServerUrl(''); }
    setStreamKeyError('');
    setStreamKeyNotice('');
    // Opening the laptop page only shows a key the person already has: each key is a LiveKit ingress, and the
    // free plan allows only 2 in the whole project. "Create my stream key" makes one.
    const create = createStreamKeyRef.current;
    createStreamKeyRef.current = false;
    void api.getLiveStreamKey(create).then(result => {
      if (!active || streamKeyOwnerRef.current !== ownerId) return;
      streamKeyLoadedForRef.current = ownerId;
      setStreamKeyMissing(!result.streamKey);
      setStreamKey(result.streamKey);
      setStreamKeyServerUrl(result.serverUrl);
      setStreamKeyIngestConfigured(result.ingestConfigured);
      setStreamKeyVisible(false);
    }).catch(error => {
      if (active && streamKeyOwnerRef.current === ownerId) setStreamKeyError(friendlyError(error, 'Could not load your stream key.'));
    }).finally(() => {
      if (active) setStreamKeyLoading(false);
    });
    return () => { active = false; };
  }, [isOpen, studioMode, signedIn, firebaseUser?.uid, user?.id, streamKeyRetry]);

  useEffect(() => {
    if (!isOpen) return;
    api.getPages().then(pages => setAvailablePages(pages.map(page => ({ id: page.id, name: page.name })))).catch(() => setAvailablePages([]));
  }, [isOpen]);

  useEffect(() => {
    if (!isBroadcasting || !currentSession) return;
    if (currentSession.liveKitRoom) return;
    const stopSignalListener = onLiveSignal(async message => {
      if (message.streamId !== currentSession.id) return;
      const signal = message.signal;
      try {
        if (signal.type === 'watch') {
          const stream = mediaStreamRef.current;
          if (!stream) return;
          livePeersRef.current.get(message.fromUserId)?.close();
          const iceConfig = await api.getCallIceConfig().catch(() => liveRtcConfig);
          const peer = new RTCPeerConnection(iceConfig);
          livePeersRef.current.set(message.fromUserId, peer);
          stream.getTracks().forEach(track => peer.addTrack(track, stream));
          peer.onicecandidate = event => {
            if (event.candidate) socket.emit('live:signal', { targetUserId: message.fromUserId, streamId: currentSession.id, signal: { type: 'candidate', candidate: event.candidate } });
          };
          peer.onconnectionstatechange = () => {
            if (peer.connectionState === 'closed' || peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
              peer.close();
              if (livePeersRef.current.get(message.fromUserId) === peer) livePeersRef.current.delete(message.fromUserId);
            }
          };
          const offer = await peer.createOffer();
          await peer.setLocalDescription(offer);
          socket.emit('live:signal', { targetUserId: message.fromUserId, streamId: currentSession.id, signal: { type: 'offer', description: peer.localDescription } });
        } else {
          const peer = livePeersRef.current.get(message.fromUserId);
          if (!peer) return;
          if (signal.type === 'answer' && signal.description) {
            await peer.setRemoteDescription(new RTCSessionDescription(signal.description));
            const pending = livePendingCandidatesRef.current.get(message.fromUserId) || [];
            livePendingCandidatesRef.current.delete(message.fromUserId);
            for (const candidate of pending) await peer.addIceCandidate(new RTCIceCandidate(candidate));
          }
          if (signal.type === 'candidate' && signal.candidate) {
            if (peer.remoteDescription) await peer.addIceCandidate(new RTCIceCandidate(signal.candidate));
            else livePendingCandidatesRef.current.set(message.fromUserId, [...(livePendingCandidatesRef.current.get(message.fromUserId) || []), signal.candidate]);
          }
        }
      } catch (error) {
        console.warn('Could not establish the live video connection:', error);
      }
    });
    return () => {
      stopSignalListener();
      livePeersRef.current.forEach(peer => peer.close());
      livePeersRef.current.clear();
      livePendingCandidatesRef.current.clear();
    };
  }, [isBroadcasting, currentSession?.id, onLiveSignal, socket]);

  // Listen for socket events while live
  useEffect(() => {
    if (!isBroadcasting) return;

    const unsubComment = onLiveComment((comment) => {
      // LiveKit lives use the shared chat list (socket + 2 s refresh); this is only for older lives.
      if (sessionRef.current?.liveKitRoom) return;
      setComments(prev => prev.some(item => item.id === comment.id) ? prev : [...prev.slice(-40), comment]);
    });

    const unsubReaction = onLiveReaction((data) => {
      const emoji = data?.emoji || '❤️';
      const id = 'react_' + Math.random();
      setFloatingReactions(prev => [
        ...prev.slice(-15),
        { id, emoji, left: Math.floor(Math.random() * 70) + 15 }
      ]);
      setTimeout(() => {
        setFloatingReactions(prev => prev.filter(r => r.id !== id));
      }, 2500);
    });

    const unsubViewers = onLiveViewersUpdated((count) => {
      // Older socket lives only: a LiveKit live's count comes from its record (the server's presence count).
      if (sessionRef.current?.liveKitRoom) return;
      setCurrentSession(prev => prev ? { ...prev, viewersCount: count } : null);
      setPeakViewers(prev => Math.max(prev, count));
    });

    return () => {
      unsubComment();
      unsubReaction();
      unsubViewers();
    };
  }, [isBroadcasting, onLiveComment, onLiveReaction, onLiveViewersUpdated]);

  // The host turns the phone: the same camera is asked for the new shape (upright 9:16, sideways 16:9). Same track,
  // so the live keeps going and viewers simply get the new shape. Not for screen sharing or a capture card.
  const firstShapeRef = useRef(true);
  useEffect(() => {
    if (firstShapeRef.current) { firstShapeRef.current = false; return; }
    if (studioMode !== 'camera' || screenStreamRef.current || selectedCameraId) return;
    const track = mediaStreamRef.current?.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') return;
    // Measured: the frames must really turn (phones differ in which request they follow). Again once the turn has
    // settled: phones turn their camera picture a moment after the screen, and a check that ran too early (it saw
    // the old upright frames) left a narrow upright picture on a sideways screen.
    checkCameraShape(track, upright);
    const settled = window.setTimeout(() => { if (track.readyState === 'live') checkCameraShape(track); }, 1500);
    return () => window.clearTimeout(settled);
  }, [upright, studioMode, selectedCameraId, checkCameraShape]);

  // Stream duration timer
  useEffect(() => {
    if (isBroadcasting) {
      timerRef.current = setInterval(() => {
        setStreamDuration(d => d + 1);
      }, 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      setStreamDuration(0);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isBroadcasting]);

  /** Turn camera or mic on/off. While live, the LiveKit publication is muted too so viewers see/hear the change. */
  const setTrackMuted = async (kind: 'video' | 'audio', muted: boolean) => {
    const track = kind === 'video' ? mediaStreamRef.current?.getVideoTracks()[0] : mediaStreamRef.current?.getAudioTracks()[0];
    const publication = liveKitRoomRef.current?.localParticipant.getTrackPublication(kind === 'video' ? Track.Source.Camera : Track.Source.Microphone);
    try {
      if (publication?.track) await (muted ? publication.track.mute() : publication.track.unmute());
    } catch (error) {
      console.warn('[Go Live] Could not update the LiveKit track mute state', error);
    }
    if (track) track.enabled = !muted;
    if (kind === 'video') setIsVideoMuted(muted); else setIsAudioMuted(muted);
  };

  const toggleVideo = () => { void setTrackMuted('video', !isVideoMuted); };
  const toggleAudio = () => { void setTrackMuted('audio', !isAudioMuted); };

  /** Front/back camera. Works before and during a live: the new track replaces the published one. */
  const switchCamera = async () => {
    if (switchingCamera) return;
    const stream = mediaStreamRef.current;
    const oldTrack = stream?.getVideoTracks()[0];
    const next = facingModeRef.current === 'user' ? 'environment' : 'user';
    setSwitchingCamera(true);
    setSourceError('');
    const dims = QUALITY_DIMENSIONS[videoQualityRef.current];
    const size = cameraSize(dims); // the shape the phone is held in
    const getCamera = (facing: 'user' | 'environment') => navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing }, width: { ideal: size.width }, height: { ideal: size.height }, aspectRatio: { ideal: shapeOf(size) }, frameRate: { ideal: dims.fps } },
      audio: false
    });
    try {
      // Many phones can only open one camera at a time, so release the current one first.
      oldTrack?.stop();
      let camera: MediaStream;
      try {
        camera = await getCamera(next);
      } catch (error) {
        // Restore the previous camera so the preview/broadcast keeps going, then report the failure.
        const restored = await getCamera(facingModeRef.current).catch(() => null);
        if (restored) await applyNewVideoTrack(restored.getVideoTracks()[0], oldTrack);
        throw error;
      }
      const newTrack = camera.getVideoTracks()[0];
      await applyNewVideoTrack(newTrack, oldTrack);
      checkCameraShape(newTrack);
      facingModeRef.current = next;
      setFacingMode(next);
      setSelectedCameraId('');
    } catch (error) {
      console.warn('[Go Live] Could not switch camera', error);
      setSourceError('Could not switch camera. This device may have only one camera.');
    } finally {
      setSwitchingCamera(false);
    }
  };

  const applyNewVideoTrack = async (newTrack: MediaStreamTrack | undefined, oldTrack: MediaStreamTrack | undefined) => {
    const stream = mediaStreamRef.current;
    if (!newTrack || !stream) return;
    newTrack.enabled = !isVideoMuted;
    window.setTimeout(() => recorderRef.current?.refresh(), 300); // replay continues on the new camera
    if (oldTrack) stream.removeTrack(oldTrack);
    stream.addTrack(newTrack);
    const publication = liveKitRoomRef.current?.localParticipant.getTrackPublication(Track.Source.Camera);
    if (publication?.track) await publication.track.replaceTrack(newTrack, { userProvidedTrack: true });
    for (const peer of livePeersRef.current.values()) {
      const sender = peer.getSenders().find(item => item.track?.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack).catch(() => {});
    }
    if (videoPreviewRef.current) {
      videoPreviewRef.current.srcObject = stream;
      videoPreviewRef.current.play().catch(() => {});
    }
  };

  /** H.264 (hardware-encoded on most phones) with 3 simulcast layers: 360p, 720p and the chosen top quality. */
  const videoPublishOptions = () => {
    const quality = QUALITY_DIMENSIONS[videoQualityRef.current];
    return {
      source: Track.Source.Camera,
      videoCodec: 'h264' as const,
      simulcast: true,
      videoSimulcastLayers: videoQualityRef.current === 'saver' ? [VideoPresets.h180] : [VideoPresets.h360, VideoPresets.h720],
      videoEncoding: { maxBitrate: quality.maxBitrate, maxFramerate: quality.fps },
      // Under congestion keep motion smooth and lower resolution first; audio is never sacrificed.
      degradationPreference: 'maintain-framerate' as const
    };
  };

  /** Opus at music quality, RED redundancy (survives packet loss), DTX off so music/silence never cuts out. */
  const audioPublishOptions = () => ({
    source: Track.Source.Microphone,
    audioPreset: musicModeRef.current ? AudioPresets.musicHighQualityStereo : AudioPresets.musicHighQuality,
    red: true,
    dtx: false,
    forceStereo: musicModeRef.current
  });

  const watchHostNetwork = (room: Room) => {
    const quality = () => {
      const value = room.localParticipant.connectionQuality;
      return value === ConnectionQuality.Excellent ? 'Excellent' : value === ConnectionQuality.Good ? 'Good' : value === ConnectionQuality.Poor || value === ConnectionQuality.Lost ? 'Poor' : 'Checking';
    };
    const update = () => {
      const camera = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as { currentBitrate?: number; sender?: RTCRtpSender } | undefined;
      const base = { quality: quality(), kbps: Math.round((camera?.currentBitrate || 0) / 1000) };
      setHostNetwork(previous => ({ ...previous, ...base }));
      // Frames per second, resolution and frames the encoder had to drop (weak phone / network).
      void camera?.sender?.getStats().then(report => {
        let captured = 0, encoded = 0, fps = 0, height = 0;
        report.forEach((stat: Record<string, unknown>) => {
          if (stat.type === 'media-source' && stat.kind === 'video') captured = Number(stat.frames || 0);
          if (stat.type === 'outbound-rtp' && Number(stat.frameHeight || 0) >= height) { height = Number(stat.frameHeight || 0); fps = Math.round(Number(stat.framesPerSecond || 0)); encoded = Number(stat.framesEncoded || 0); }
        });
        setHostNetwork(previous => previous ? { ...previous, fps, resolution: height ? `${height}p` : undefined, dropped: captured && encoded ? Math.max(0, captured - encoded) : 0 } : previous);
      }).catch(() => {});
    };
    room.localParticipant.on(ParticipantEvent.ConnectionQualityChanged, update);
    const timer = window.setInterval(update, 2000);
    room.once('disconnected', () => { window.clearInterval(timer); setHostNetwork(null); });
    update();
  };

  // ---- While live: the video connection, the internet, and the camera / microphone ----
  // 'reconnecting': LiveKit is resuming by itself. 'rejoining': the connection was lost, a fresh ticket brings the
  // host back into the SAME room (viewers see "Reconnecting", the live does not end). 'lost': not back after 3 min.
  const [hostConn, setHostConn] = useState<'ok' | 'reconnecting' | 'rejoining' | 'lost'>('ok');
  const [hostOffline, setHostOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const [deviceLost, setDeviceLost] = useState<{ video: boolean; audio: boolean }>({ video: false, audio: false });
  const [deviceBusy, setDeviceBusy] = useState(false);
  const liveIdRef = useRef('');
  const rejoiningRef = useRef(false);
  useEffect(() => () => { liveIdRef.current = ''; }, []);
  useEffect(() => {
    const update = () => setHostOffline(navigator.onLine === false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);

  /** The camera or microphone stopped by itself (another app took it, a phone call, unplugged, permission removed). */
  const watchDevices = () => {
    for (const track of mediaStreamRef.current?.getTracks() || []) {
      if (track.onended) continue; // screen share has its own "stopped sharing" handling
      const kind = track.kind === 'video' ? 'video' : 'audio';
      track.onended = () => { if (liveIdRef.current) setDeviceLost(lost => ({ ...lost, [kind]: true })); };
    }
  };

  /** Open the lost camera / microphone again and send it in place of the dead one (viewers stay connected). */
  const restoreDevices = async () => {
    const stream = mediaStreamRef.current;
    if (!stream || deviceBusy) return;
    const lost = { video: deviceLost.video || stream.getVideoTracks().some(track => track.readyState === 'ended'), audio: deviceLost.audio || stream.getAudioTracks().some(track => track.readyState === 'ended') };
    if (!lost.video && !lost.audio) { setDeviceLost({ video: false, audio: false }); return; }
    setDeviceBusy(true);
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({
        video: lost.video ? (selectedCameraId ? { deviceId: { exact: selectedCameraId } } : { facingMode: { ideal: facingModeRef.current } }) : false,
        audio: lost.audio ? micConstraints(musicModeRef.current, selectedMicrophoneId || undefined) : false
      });
      for (const track of fresh.getTracks()) {
        const kind = track.kind === 'video' ? 'video' : 'audio';
        const old = kind === 'video' ? stream.getVideoTracks()[0] : stream.getAudioTracks()[0];
        const wanted = kind === 'video' ? !isVideoMuted : !isAudioMuted; // what the host chose (camera / mic on or off)
        track.enabled = wanted;
        const publication = liveKitRoomRef.current?.localParticipant.getTrackPublication(kind === 'video' ? Track.Source.Camera : Track.Source.Microphone) as LocalTrackPublication | undefined;
        if (publication?.track) {
          await publication.track.replaceTrack(track, { userProvidedTrack: true });
          // LiveKit muted the publication when the old camera ended (and keeps the new one off while muted):
          // send again, unless the host had turned it off themselves.
          if (wanted) await publication.track.unmute().catch(() => {});
          track.enabled = wanted;
        }
        if (old) { old.onended = null; stream.removeTrack(old); old.stop(); }
        stream.addTrack(track);
      }
      if (videoPreviewRef.current && lost.video) { videoPreviewRef.current.srcObject = stream; void videoPreviewRef.current.play().catch(() => {}); }
      watchDevices();
      setDeviceLost({ video: false, audio: false });
      setLiveToast(lost.video ? 'Camera is back' : 'Microphone is back');
    } catch (error) {
      console.warn('[Go Live] Could not get the camera / microphone back', error);
      setLiveToast(cameraProblem(error));
    } finally {
      setDeviceBusy(false);
    }
  };
  // Back from a phone call or another app: try to get the camera back by itself.
  const restoreDevicesRef = useRef(restoreDevices); restoreDevicesRef.current = restoreDevices;
  useEffect(() => {
    if (!deviceLost.video && !deviceLost.audio) return;
    const onVisible = () => { if (document.visibilityState === 'visible') void restoreDevicesRef.current(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [deviceLost.video, deviceLost.audio]);

  /** Guests' video / sound, LiveKit's own reconnecting, and a lost connection → rejoin the same room. */
  const wireHostRoom = (room: Room) => {
    // Multi-guest: see and hear the guests the host invited (they publish as guest-<uid>).
    room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      if (!participant.identity.startsWith('guest-')) return;
      if (track.kind === Track.Kind.Video) setHostGuestTiles(tiles => [...tiles.filter(tile => tile.identity !== participant.identity), { identity: participant.identity, name: participant.name || 'Guest', track }]);
      else { const audio = track.attach() as HTMLAudioElement; document.body.appendChild(audio); guestAudioRef.current.push(audio); void audio.play().catch(() => {}); }
    });
    room.on(RoomEvent.TrackUnsubscribed, (track, _publication, participant) => {
      if (!participant.identity.startsWith('guest-')) return;
      if (track.kind === Track.Kind.Video) setHostGuestTiles(tiles => tiles.filter(tile => tile.identity !== participant.identity));
      else track.detach().forEach(element => element.remove());
    });
    room.on(RoomEvent.Reconnecting, () => { if (liveKitRoomRef.current === room) setHostConn('reconnecting'); });
    room.on(RoomEvent.Reconnected, () => { if (liveKitRoomRef.current === room) setHostConn('ok'); });
    room.on(RoomEvent.Disconnected, reason => {
      // Ended by me (End Live) or replaced by a newer connection: nothing to do.
      if (liveKitRoomRef.current !== room || reason === DisconnectReason.CLIENT_INITIATED || !liveIdRef.current) return;
      setHostGuestTiles([]);
      void rejoinHost(liveIdRef.current);
    });
  };

  const publishMine = async (room: Room) => {
    for (const track of mediaStreamRef.current?.getTracks() || []) {
      if (track.readyState === 'ended') continue;
      const publication = await room.localParticipant.publishTrack(track, track.kind === 'audio' ? audioPublishOptions() : videoPublishOptions());
      if (!track.enabled) await publication.mute().catch(() => {});
    }
  };

  /** Keep trying for 3 minutes (the server ends a silent live after that); an ended live shows the summary. */
  const rejoinHost = async (streamId: string) => {
    if (rejoiningRef.current) return;
    rejoiningRef.current = true;
    setHostConn('rejoining');
    const started = Date.now();
    try {
      while (liveIdRef.current === streamId && Date.now() - started < 175_000) {
        if (navigator.onLine === false) { await new Promise(resolve => window.setTimeout(resolve, 2000)); continue; }
        let room: Room | null = null;
        try {
          const ticket = await api.rejoinLive(streamId);
          if (liveIdRef.current !== streamId) return;
          room = new Room({ adaptiveStream: true, dynacast: true });
          wireHostRoom(room);
          liveKitRoomRef.current = room;
          await room.connect(ticket.liveKitUrl, ticket.liveKitToken);
          await publishMine(room);
          watchHostNetwork(room);
          setHostConn('ok');
          console.info('[Go Live] Back on air after a lost connection', { streamId });
          return;
        } catch (error) {
          if (liveKitRoomRef.current === room) liveKitRoomRef.current = null;
          room?.disconnect();
          if ((error as { code?: string })?.code === 'live-ended') { endBroadcastRef.current(); return; }
          console.warn('[Go Live] Rejoin failed, trying again', error);
          await new Promise(resolve => window.setTimeout(resolve, 3000));
        }
      }
      if (liveIdRef.current === streamId) setHostConn('lost');
    } finally {
      rejoiningRef.current = false;
    }
  };

  /** Music Mode on/off: re-open the microphone with music-friendly processing (also while live). */
  const toggleMusicMode = async () => {
    const next = !musicModeRef.current;
    musicModeRef.current = next;
    setMusicMode(next);
    const stream = mediaStreamRef.current;
    const oldTrack = stream?.getAudioTracks()[0];
    if (!stream) return;
    try {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(next, selectedMicrophoneId || undefined), video: false });
      const newTrack = fresh.getAudioTracks()[0];
      if (!newTrack) return;
      newTrack.enabled = !isAudioMuted;
      const publication = liveKitRoomRef.current?.localParticipant.getTrackPublication(Track.Source.Microphone) as LocalTrackPublication | undefined;
      if (publication?.track) await publication.track.replaceTrack(newTrack, { userProvidedTrack: true });
      if (oldTrack) { stream.removeTrack(oldTrack); oldTrack.stop(); }
      stream.addTrack(newTrack);
    } catch (error) {
      console.warn('[Go Live] Could not switch Music Mode', error);
      musicModeRef.current = !next;
      setMusicMode(!next);
      setSourceError('Could not change the microphone mode on this device.');
    }
  };

  const handleStartBroadcast = async (setup?: LiveSetupData): Promise<string> => {
    const details = setup || liveSetup;
    const title = details?.title.trim() || streamTitle;
    const category = (details?.category || streamCategory) as LiveCategory;
    const location = (details?.location || streamLocation) as LiveLocation | '';
    setLiveStartError('');
    setEndSummary(null);
    let createdLiveId = '';
    let newRoom: Room | null = null;
    try {
      if (!mediaStreamRef.current?.getVideoTracks().length) {
        const message = 'Allow camera access before starting a live video.';
        setLiveStartError(message);
        return message;
      }
      if (!location) {
        const message = 'Choose a location before starting your live broadcast.';
        setLiveStartError(message);
        return message;
      }
      const res = await api.startLive(title, taggedPageIds, { category, location, ...(details ? setupPayload(details) : {}) });
      if (res.success && res.live) {
        const liveKitInfo = res as typeof res & { liveKitUrl?: string; liveKitToken?: string };
        if (!liveKitInfo.liveKitUrl || !liveKitInfo.liveKitToken) throw new Error('Could not start your live. Please try again.');
        createdLiveId = res.live.id;
        // Dynacast pauses layers nobody watches; simulcast lets every viewer get the layer their internet allows.
        newRoom = new Room({ adaptiveStream: true, dynacast: true });
        wireHostRoom(newRoom);
        await newRoom.connect(liveKitInfo.liveKitUrl, liveKitInfo.liveKitToken);
        await publishMine(newRoom);
        watchHostNetwork(newRoom);

        liveKitRoomRef.current = newRoom;
        liveIdRef.current = res.live.id;
        setHostConn('ok');
        setDeviceLost({ video: false, audio: false });
        watchDevices();
        setCurrentSession(res.live);
        setComments([]);
        setPeakViewers(0);
        setIsBroadcasting(true);
        // Replay: record on this phone (camera lives only; screen share and OBS are not recorded yet).
        const isScreen = details?.streamType === 'screen' || Boolean(screenStreamRef.current);
        if (isScreen) {
          setReplayNote('Replay not available for screen share lives yet.');
          void api.liveRoomAction(res.live.id, 'replay-status', { status: 'unavailable', reason: 'Replay not available for screen share lives yet.' }).catch(() => {});
        } else if (canRecordReplay() && mediaStreamRef.current) {
          const recorder = new LiveReplayRecorder(res.live.id, mediaStreamRef.current);
          if (recorder.start()) {
            recorderRef.current = recorder;
            setReplayNote('● Recording replay on this phone');
            void api.liveRoomAction(res.live.id, 'replay-status', { status: 'recording' }).catch(() => {});
          } else setReplayNote('This browser cannot record a replay.');
        } else setReplayNote('This browser cannot record a replay.');
        onLiveStarted?.(res.live);
        onStreamStarted?.(res.live);
        confetti({ particleCount: 50, spread: 70 });
      }
      return '';
    } catch (err: unknown) {
      // Show the server's real reason. Only a network failure gets the connection hint.
      const message = friendlyError(err, 'Failed to start live stream.');
      const isNetwork = err instanceof TypeError && /fetch|network/i.test(err.message);
      setLiveStartError(isNetwork ? 'Could not connect. Check your internet and try Go Live again.' : /[.!?]$/.test(message) ? message : `${message}.`);
      if (!isNetwork) void api.getLiveConfigStatus().then(setLiveConfig).catch(() => {});
      liveIdRef.current = '';
      newRoom?.disconnect();
      liveKitRoomRef.current?.disconnect();
      liveKitRoomRef.current = null;
      if (createdLiveId) await api.stopLive(createdLiveId).catch(() => {});
      console.error('[Go Live] Could not start broadcast', err);
      return isNetwork ? 'Could not connect. Check your internet and try Go Live again.' : message;
    }
  };

  /** Setup finished → start the chosen source with those details. Throws with a message when it can't. */
  const goLiveFromSetup = async (data: LiveSetupData) => {
    setLiveSetup(data);
    setStreamTitle(data.title.trim());
    setStreamCategory(data.category as LiveCategory);
    setStreamLocation(data.location as LiveLocation);
    if (data.streamType === 'software') {
      setStudioMode('software');
      const saved = await api.saveRtmpStreamDetails({ title: data.title.trim(), category: data.category, location: data.location, ...setupPayload(data) });
      setRtmpDetails({ title: saved.title, category: saved.category, location: saved.location });
      setSetupDone(true);
      return;
    }
    setStudioMode('camera');
    if (data.streamType === 'screen') {
      // Called straight from the Go Live tap, so the browser allows the screen picker.
      await startScreenShare();
      if (!screenStreamRef.current) throw new Error('Screen sharing was cancelled. Choose a screen or window to share.');
    }
    const problem = await handleStartBroadcast(data);
    if (problem) throw new Error(problem);
    setSetupDone(true);
  };

  const handleEndBroadcast = () => {
    if (!endingLiveRef.current) setEndConfirmationOpen(true);
  };

  const confirmEndBroadcast = async () => {
    if (endingLiveRef.current || !currentSession) return;
    endingLiveRef.current = true;
    setEndingLive(true);
    setEndConfirmationOpen(false);
    const endedId = currentSession.id;
    liveIdRef.current = ''; // stops any reconnect attempt; the room's "disconnected" below is expected
    setHostConn('ok');
    setDeviceLost({ video: false, audio: false });
    const summary = { streamId: endedId, durationSec: streamDuration, comments: comments.length, newFollowers: newFollowersRef.current, obs: false };
    // Finish the replay recording BEFORE the camera stops.
    const recorder = recorderRef.current;
    recorderRef.current = null;
    if (recorder) await recorder.stop().catch(() => {});

    const streams = new Set([mediaStreamRef.current, screenStreamRef.current].filter((stream): stream is MediaStream => Boolean(stream)));
    for (const stream of streams) {
      for (const track of stream.getTracks()) {
        track.onended = null;
        track.stop();
      }
    }
    mediaStreamRef.current = null;
    screenStreamRef.current = null;
    livePeersRef.current.forEach(peer => peer.close());
    livePeersRef.current.clear();
    livePendingCandidatesRef.current.clear();
    liveKitRoomRef.current?.disconnect();
    liveKitRoomRef.current = null;
    guestAudioRef.current.forEach(audio => { audio.pause(); audio.remove(); });
    guestAudioRef.current = [];
    setHostGuestTiles([]);
    recognitionRef.current?.stop?.();
    recognitionRef.current = null;
    if (videoPreviewRef.current) videoPreviewRef.current.srcObject = null;
    setIsBroadcasting(false);
    setCurrentSession(null);

    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      try {
        await api.stopLive(endedId, controller.signal);
      } finally {
        window.clearTimeout(timeout);
      }
    } catch (err: unknown) {
      console.error('Failed to end live stream:', err);
    }
    onLiveEnded?.();
    onStreamEnded?.();
    setEndSummary(summary);
    setEndingLive(false);
    endingLiveRef.current = false;
    void api.liveRoomAction(endedId, 'summary-save', { durationSec: summary.durationSec, comments: summary.comments, newFollowers: summary.newFollowers }).catch(() => {});
    if (recorder?.pieces.length) void uploadReplay(recorder, endedId);
    else setReplayProgress({ phase: 'unavailable', percent: 0, message: replayNote && !replayNote.startsWith('●') ? replayNote : 'No replay was recorded for this live.' });
  };

  /** Upload the recorded pieces (3 minutes each), then save them as one replay on the live. */
  const uploadReplay = async (recorder: LiveReplayRecorder, streamId: string) => {
    uploadRecorderRef.current = { recorder, streamId };
    const parts = recorder.pieces.length;
    setReplayProgress({ phase: 'saving', percent: 0, message: `${parts} ${parts === 1 ? 'part' : 'parts'} · ${Math.round(recorder.pieces.reduce((sum, piece) => sum + piece.size, 0) / 1_048_576)} MB` });
    void api.liveRoomAction(streamId, 'replay-status', { status: 'uploading' }).catch(() => {});
    try {
      const pieces = await recorder.upload(percent => setReplayProgress(current => ({ ...current, phase: 'saving', percent })));
      if (!pieces.length) throw new Error('Nothing was recorded.');
      await api.liveRoomAction(streamId, 'replay-save', { pieces, thumbnailUrl: cloudinaryVideoPoster(pieces[0].url) });
      setReplayProgress({ phase: 'done', percent: 100 });
      uploadRecorderRef.current = null;
    } catch (error) {
      const message = friendlyError(error, 'Upload failed.');
      setReplayProgress({ phase: 'failed', percent: 0, message: `Replay upload stopped: ${message}` });
      void api.liveRoomAction(streamId, 'replay-status', { status: 'failed', reason: 'Upload did not finish.' }).catch(() => {});
    }
  };

  const copyStreamValue = async (value: string, label: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable in this browser.');
      await navigator.clipboard.writeText(value);
      setStreamKeyError('');
      setStreamKeyNotice(`${label} copied.`);
      if (label === 'Stream key') setStreamKeyVisible(false);
    } catch (error) {
      setStreamKeyError(friendlyError(error, `Could not copy ${label.toLowerCase()}.`));
    }
  };

  /** Reset Key: Echat's own confirm box first (never the browser popup). */
  const handleResetStreamKey = () => {
    if (!streamKeyLoading) setResetKeyConfirmOpen(true);
  };

  const confirmResetStreamKey = async () => {
    const ownerId = firebaseUser?.uid || user?.id || '';
    setStreamKeyLoading(true);
    setStreamKeyError('');
    setStreamKeyNotice('');
    try {
      const result = await api.resetLiveStreamKey();
      if (streamKeyOwnerRef.current !== ownerId) return;
      streamKeyLoadedForRef.current = ownerId;
      setStreamKey(result.streamKey);
      setStreamKeyServerUrl(result.serverUrl);
      setStreamKeyIngestConfigured(result.ingestConfigured);
      setStreamKeyVisible(true);
      setLiveToast('New stream key created');
    } catch (error) {
      setStreamKeyError(friendlyError(error, 'Could not reset your stream key.'));
    } finally {
      setStreamKeyLoading(false);
      setResetKeyConfirmOpen(false);
    }
  };

  useEffect(() => {
    if (!isBroadcasting || !currentSession?.id) { setStreamUnderReview(false); return; }
    lastReactionCountRef.current = null;
    const stopDoc = onSnapshot(doc(liveDb, 'liveStreams', currentSession.id), snapshot => {
      const data = snapshot.data();
      setStreamUnderReview(data?.underReview === true);
      const viewers = Number(data?.viewersCount || 0);
      setCurrentSession(prev => prev ? { ...prev, viewersCount: viewers } : prev);
      setPeakViewers(prev => Math.max(prev, viewers));
      const reactions = Number(data?.reactionsCount || 0);
      const previous = lastReactionCountRef.current;
      lastReactionCountRef.current = reactions;
      // Only hearts from a phone still on the older app (they write the record themselves, with lastReaction.at).
      const fresh = Boolean(data?.lastReaction?.at && Date.now() - Number(data.lastReaction.at) < 5000);
      if (previous !== null && reactions > previous && fresh) burstReactions(String(data?.lastReaction?.emoji || '❤️'), Math.min(reactions - previous, 20));
    }, error => console.warn('[Go Live] Could not update live status:', error.code));
    const stopComments = listenLiveComments(currentSession.id, items => setComments(items), error => console.warn('[Go Live] Could not load live comments:', error.message));
    // Hearts from viewers, straight from the Echat server.
    const stopHearts = onLiveStreamNews(currentSession.id, { reactions: items => { for (const item of items) burstReactions(item.emoji, item.count); } });
    return () => { stopDoc(); stopComments(); stopHearts(); };
  }, [isBroadcasting, currentSession?.id]);

  // Facebook-style presence: tell the server every 10 s that this live is still on air (the server saves it to
  // lives/{hostId} at most every 15 s). Viewers drop a live whose heartbeat is 90 s old (sooner when LiveKit says
  // the host's phone left), and the server ends it after 3 minutes, so a closed app never leaves a ghost live.
  const endBroadcastRef = useRef<() => void>(() => {});
  endBroadcastRef.current = () => { void confirmEndBroadcast(); };
  useEffect(() => {
    if (!isBroadcasting || !currentSession?.id || !currentSession.liveKitRoom) return;
    const streamId = currentSession.id;
    let stopped = false;
    const beat = () => api.sendLiveHeartbeat(streamId).catch(error => {
      // Ended somewhere else (admin, another device started a new live, timed out): stop here too.
      if (!stopped && (error as { code?: string })?.code === 'live-ended') endBroadcastRef.current();
    });
    void beat();
    const timer = window.setInterval(beat, 10_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void beat(); };
    // Closing / reloading the page ends the live right away for every viewer.
    const onPageHide = () => { void api.endLiveOnPageClose(streamId); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [isBroadcasting, currentSession?.id, currentSession?.liveKitRoom]);

  // Streaming-software tab: show when this user's RTMP broadcast is live (created by the LiveKit webhook).
  useEffect(() => {
    const hostId = firebaseUser?.uid || '';
    if (!isOpen || studioMode !== 'software' || !hostId) { setSoftwareLive(null); return; }
    return onSnapshot(query(collection(liveDb, 'liveStreams'), where('hostId', '==', hostId), where('isActive', '==', true)), snapshot => {
      const live = snapshot.docs.map(item => ({ ...item.data(), id: item.id } as LiveStream & { source?: string })).find(item => item.source === 'rtmp');
      setSoftwareLive(live || null);
    }, () => setSoftwareLive(null));
  }, [isOpen, studioMode, firebaseUser?.uid]);

  // Like Facebook / YouTube Live: OBS starting IS going live. Every 3 s ask the server, which asks
  // LiveKit whether this user's ingress is receiving the stream, and starts / ends the live to match.
  useEffect(() => {
    if (!isOpen || studioMode !== 'software' || !signedIn) { setRtmpPoll(null); return; }
    let active = true;
    const check = () => api.getRtmpStatus().then(result => {
      if (!active) return;
      setRtmpPoll({ publishing: result.publishing, ingressStatus: result.ingressStatus, held: result.held, input: (result as { input?: RtmpInput | null }).input || null });
      setSoftwareLive(previous => result.live ? { ...(previous?.id === result.live.id ? previous : {}), ...result.live } : null);
    }).catch(() => {});
    void check();
    const timer = window.setInterval(check, 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [isOpen, studioMode, signedIn]);

  useEffect(() => {
    if (!softwareLive) return;
    const timer = window.setInterval(() => setSoftwareNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [softwareLive?.id]);

  useEffect(() => {
    if (!isOpen || studioMode !== 'software' || !signedIn) return;
    let active = true;
    void api.getLiveConfigStatus().then(status => { if (active) setLiveConfig(status); }).catch(() => {});
    void api.getRtmpStreamDetails().then(details => {
      if (!active) return;
      const profileCity = (user?.location || '').toLowerCase();
      setRtmpDetails({
        title: details.title || `${user?.name || 'User'} is live on Echat`,
        category: details.category || 'Just Chatting',
        location: details.location || LIVE_LOCATIONS.find(city => city !== 'Other' && profileCity.includes(city.toLowerCase())) || ''
      });
    }).catch(() => {});
    return () => { active = false; };
  }, [isOpen, studioMode, signedIn, user?.name, user?.location]);

  const burstReactions = (emoji: string, amount: number) => {
    const bursts = Math.min(amount, 8);
    for (let index = 0; index < bursts; index += 1) {
      const id = `react_${Date.now()}_${index}_${Math.random()}`;
      setFloatingReactions(prev => [...prev.slice(-15), { id, emoji, left: Math.floor(Math.random() * 70) + 15 }]);
      setTimeout(() => setFloatingReactions(prev => prev.filter(r => r.id !== id)), 2500);
    }
  };

  const endSoftwareLive = async () => {
    if (!softwareLive) return;
    setEndingSoftware(true);
    try { await api.stopLive(softwareLive.id); setLiveToast('Live ended. Stop streaming in your app too.'); }
    catch (error) { setLiveToast(friendlyError(error, 'Could not end the live.')); }
    finally { setEndingSoftware(false); setEndSoftwareConfirmOpen(false); }
  };

  const formatDuration = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const s = sec % 60;
    return `${mins.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // Keep every hook above this visibility check. GoLiveModal stays mounted on /home
  // while closed, so returning before the effects below used to change its hook count
  // as soon as a user opened the studio (React error #310).
  if (!isOpen) return null;
  if (endingLive) {
    return (
      <div className="fixed inset-0 z-[10000] grid place-items-center bg-black/85 p-4 text-white">
        <div role="status" className="flex items-center gap-3 rounded-lg border border-slate-700 bg-slate-900 px-6 py-5 font-bold">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-rose-500 border-t-transparent"/>Ending live stream…
        </div>
      </div>
    );
  }
  if (endSummary) {
    return (
      <>
        <LiveEndSummary streamId={endSummary.streamId} host={{ id: user?.id || '', name: user?.name || '', avatar: user?.avatar || '', friends: user?.friends || [] }}
          progress={endSummary.obs ? { phase: 'unavailable', percent: 0, message: 'Replay not available for OBS lives yet.' } : replayProgress}
          fallback={{ durationSec: endSummary.durationSec, comments: endSummary.comments, newFollowers: endSummary.newFollowers }}
          onRetryUpload={uploadRecorderRef.current ? () => { const job = uploadRecorderRef.current; if (job) void uploadReplay(job.recorder, job.streamId); } : undefined}
          onClose={onClose} onMessage={setLiveToast} />
        <LiveToast message={liveToast} onDone={() => setLiveToast('')} />
      </>
    );
  }

  // ===== Live: the 3-column Host Studio (phone camera / screen share, or OBS) =====
  if ((isBroadcasting && currentSession) || softwareLive) {
    const obs = !isBroadcasting && Boolean(softwareLive);
    const session = (obs ? softwareLive : currentSession)!;
    const input = rtmpPoll?.input;
    const health: StreamHealth | null = obs
      ? input ? { quality: input.videoKbps >= 2500 && input.framerate >= 25 ? 'Excellent' : input.videoKbps >= 1000 && input.framerate >= 20 ? 'Good' : 'Poor', kbps: input.videoKbps, fps: input.framerate, resolution: input.height ? `${input.height}p` : undefined } : null
      : hostNetwork;
    return (
      <>
        <LiveStudio
          previewAspect={obs ? undefined : previewAspect}
          streamId={session.id}
          host={{ id: user?.id || firebaseUser?.uid || '', name: user?.name || 'You', avatar: user?.avatar || '' }}
          startedAt={session.startedAt || Date.now()}
          title={session.title || streamTitle}
          isObs={obs}
          preview={obs
            ? (firebaseUser?.uid ? <SoftwareLivePreview streamId={session.id} hostId={firebaseUser.uid} fill /> : null)
            : <>
                {/* Upright picture on a phone turned sideways (or 16:9 on a longer phone): blurred fill, not black bars */}
                <BlurFill source={videoPreviewRef} active={!isVideoMuted} className="hidden group-data-[fit=contain]:block" />
                <video ref={attachLivePreview} autoPlay playsInline muted data-testid="live-host-video" className={`absolute inset-0 h-full w-full object-contain group-data-[fit=cover]:object-cover ${facingMode === 'user' && !screenStreamRef.current ? '-scale-x-100' : ''}`} />
                {isVideoMuted && <div className="absolute inset-0 grid place-items-center bg-[#1A1A1A] text-sm text-white/70">Camera is off</div>}
                <GuestTiles tiles={hostGuestTiles} />
                {(hostOffline || hostConn !== 'ok') && <div data-testid="live-host-conn" data-state={hostOffline ? 'offline' : hostConn} role="status" className="absolute inset-x-2 top-2 z-20 flex items-center justify-center gap-2 rounded-md bg-black/80 px-3 py-2 text-center text-xs font-semibold text-white">
                  {hostConn !== 'lost' && <span aria-hidden="true" className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-[#E41E3F] border-t-transparent" />}
                  <span>{hostOffline ? 'No internet. Your live stays on for 3 minutes and continues when you are back online.'
                    : hostConn === 'reconnecting' ? 'Weak connection. Reconnecting… viewers see “Reconnecting”.'
                    : hostConn === 'rejoining' ? 'Connection lost. Getting your live back…'
                    : 'Your live could not reconnect.'}</span>
                  {hostConn === 'lost' && !hostOffline && <button type="button" onClick={() => void rejoinHost(liveIdRef.current)} className="shrink-0 rounded-md bg-[#E41E3F] px-2 py-1 font-bold">Try again</button>}
                </div>}
                {(deviceLost.video || deviceLost.audio) && <div data-testid="live-device-lost" role="alert" className="absolute inset-x-2 bottom-2 z-20 flex flex-wrap items-center justify-center gap-2 rounded-md bg-black/85 px-3 py-2 text-center text-xs font-semibold text-white">
                  <span>{deviceLost.video ? 'Your camera stopped' : 'Your microphone stopped'} — another app may be using it.</span>
                  <button type="button" data-testid="live-device-restore" disabled={deviceBusy} onClick={() => void restoreDevices()} className="rounded-md bg-[#0B5C3F] px-2 py-1 font-bold disabled:opacity-60">{deviceBusy ? 'Turning on…' : deviceLost.video ? 'Turn camera back on' : 'Turn microphone back on'}</button>
                </div>}
              </>}
          comments={obs ? softwareComments : comments}
          controls={obs ? undefined : { micOn: !isAudioMuted, camOn: !isVideoMuted, onToggleMic: () => void setTrackMuted('audio', !isAudioMuted), onToggleCam: () => void setTrackMuted('video', !isVideoMuted), onFlip: () => void switchCamera() }}
          health={health}
          replayNote={obs ? 'Replay not available for OBS lives yet.' : replayNote}
          onEnd={() => { if (obs) void endSoftwareLive(); else void confirmEndBroadcast(); }}
          getCameraTrack={obs ? undefined : () => liveKitRoomRef.current?.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined}
          previewEl={() => videoPreviewRef.current}
          onMessage={setLiveToast}
          onNewFollowers={reportNewFollowers}
        />
        {endConfirmationOpen && <LiveConfirm open title="End Live?" text="Are you sure you want to end live? Viewers will see Live Ended." confirmLabel="End Live" busy={endingLive} onCancel={() => setEndConfirmationOpen(false)} onConfirm={() => void confirmEndBroadcast()} />}
        <LiveToast message={liveToast} onDone={() => setLiveToast('')} />
      </>
    );
  }

  /** Resizes the camera track in place. The same track is published to LiveKit, so viewers get the new quality. */
  const changeVideoQuality = async (quality: VideoQuality) => {
    const previous = videoQualityRef.current;
    videoQualityRef.current = quality;
    setVideoQuality(quality);
    const track = mediaStreamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const dimensions = QUALITY_DIMENSIONS[quality];
    const size = selectedCameraId || screenStreamRef.current ? dimensions : cameraSize(dimensions);
    try {
      await track.applyConstraints({ width: { ideal: size.width }, height: { ideal: size.height }, aspectRatio: { ideal: shapeOf(size) }, frameRate: { ideal: dimensions.fps } });
      if (!selectedCameraId && !screenStreamRef.current) checkCameraShape(track);
      // While live, cap the published bitrate to the new quality too (Data Saver really saves data).
      const publication = liveKitRoomRef.current?.localParticipant.getTrackPublication(Track.Source.Camera);
      const sender = (publication?.track as { sender?: RTCRtpSender } | undefined)?.sender;
      if (sender) {
        const parameters = sender.getParameters();
        const top = parameters.encodings?.[parameters.encodings.length - 1];
        if (top) { top.maxBitrate = dimensions.maxBitrate; top.maxFramerate = dimensions.fps; await sender.setParameters(parameters).catch(() => {}); }
      }
    } catch {
      videoQualityRef.current = previous;
      setVideoQuality(previous);
      setSourceError('This camera cannot provide that quality. Choose another option.');
    }
  };

  const handleSendComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentInput.trim() || !currentSession?.id || !user) return;
    try {
      await addLiveComment(currentSession.id, {
        userId: user.id, userName: user.name, userAvatar: shareableAvatar(user.avatar), text: commentInput.trim().slice(0, 500), createdAt: Date.now(), isHost: true,
        ...(hostReplyTo ? { replyTo: { id: hostReplyTo.id, userName: hostReplyTo.userName, text: hostReplyTo.text.slice(0, 80) } } : {})
      });
      setCommentInput('');
      setHostReplyTo(null);
    } catch (err) {
      // Text stays in the box so the host can try again.
      setLiveToast(friendlyError(err, 'Could not send your comment. Please try again.'));
    }
  };

  const hostRoomAction = async (action: string, data: Record<string, unknown>, done: string) => {
    const id = isBroadcasting ? currentSession?.id : softwareLive?.id;
    setCommentMenuId(null);
    if (!id) return;
    try { await api.liveRoomAction(id, action, data); setLiveToast(done); }
    catch (error) { setLiveToast(friendlyError(error, 'Could not update the live')); }
  };

  const moderateLiveComment = async (comment: LiveComment, action: 'delete' | 'timeout' | 'block') => {
    const liveId = currentSession?.id || softwareLive?.id; // phone-camera live or OBS live
    if (!liveId) return;
    try {
      if (action === 'delete') await deleteLiveComment(liveId, comment.id);
      if (action === 'timeout') await timeoutLiveUser(liveId, user?.id || '', comment.userId, 10);
      if (action === 'block') { await blockLiveViewer(liveId, comment.userId); setLiveToast(`${comment.userName} is blocked`); }
      setCommentMenuId(null);
    } catch (error) { setLiveToast(friendlyError(error, 'Could not moderate this comment.')); }
  };

  const hostChatItem = (c: LiveComment) => (
                    <div key={c.id} className="relative text-xs">
                      <ChatLine comment={c} paid={isPaid(c, hostRoomDoc.room)} hostId={user?.id} onReply={!c.kind && c.userId !== user?.id ? () => setHostReplyTo(c) : undefined} actions={<>
                        <button type="button" aria-label={`Moderate ${c.userName}'s message`} onClick={() => setCommentMenuId(id => id === c.id ? null : c.id)} className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"><MoreVertical size={15}/></button>
                        {commentMenuId === c.id && <div className="absolute right-2 top-9 z-20 w-52 rounded-md border border-slate-700 bg-slate-950 p-1.5">
                          {!c.kind && c.userId !== user?.id && <button type="button" onClick={() => { setCommentMenuId(null); setHostReplyTo(c); }} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10">Reply</button>}
                          {!c.kind && <button type="button" onClick={() => void hostRoomAction('pin', { commentId: c.id }, 'Message pinned')} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10">Pin message</button>}
                          {c.kind === 'question' && <button type="button" onClick={() => void hostRoomAction('show-question', { commentId: c.id }, 'Question on screen')} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10">Show question on screen</button>}
                          {c.userId !== user?.id && <button type="button" onClick={() => void hostRoomAction('invite', { userId: c.userId, name: c.userName, avatar: c.userAvatar }, `Invited ${c.userName} to join`)} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10">Invite to join on camera</button>}
                          {c.userId !== user?.id && (hostRoomDoc.room?.cohosts || []).includes(c.userId)
                            ? <button type="button" onClick={() => void hostRoomAction('cohost-remove', { userId: c.userId }, 'Co-host removed')} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10">Remove co-host</button>
                            : c.userId !== user?.id && <button type="button" onClick={() => void hostRoomAction('cohost-add', { userId: c.userId }, `${c.userName} is now a co-host`)} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10">Make co-host</button>}
                          <button type="button" onClick={() => void moderateLiveComment(c, 'delete')} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10"><Trash2 size={14}/>Delete message</button>
                          <button type="button" onClick={() => void moderateLiveComment(c, 'timeout')} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10"><Clock size={14}/>Timeout 10 minutes</button>
                          <button type="button" onClick={() => void moderateLiveComment(c, 'block')} className="flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-rose-300 hover:bg-white/10"><Ban size={14}/>Block user</button>
                        </div>}
                      </>} />
                    </div>
  );

  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center bg-black/80 animate-in fade-in duration-200 ${hasLivePermission && !scheduledInfo && !setupDone && !isBroadcasting && !softwareLive && !endSummary ? 'p-0 sm:p-6' : 'p-3 sm:p-6'}`}>
      
      {!hasLivePermission ? (
        <div className="relative w-full max-w-md rounded-lg border border-[#DADDE1] bg-white p-6 text-center sm:p-8">
          <button onClick={onClose} aria-label="Close Go Live access" className="absolute right-3 top-3 grid h-10 w-10 place-items-center rounded-full text-slate-500 hover:bg-slate-100"><X size={19}/></button>
          <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-full bg-rose-50 text-[#E41E3F]"><Radio size={30}/></div>
          <h2 className="text-xl font-bold text-[#1A1A1A]">Go Live on Echat</h2>
          {accessNotice && <p role="status" className="mt-3 rounded-md bg-[#E7F1EC] p-3 text-sm font-semibold text-[#0B5C3F]">{accessNotice}</p>}
          {authLoading ? (authWaitExpired ? <>
            <p role="status" className="mt-5 rounded-xl bg-amber-50 p-3 text-sm font-semibold text-amber-800">Sign-in is taking longer than expected. Please reopen Go Live after your account finishes loading.</p>
            <button onClick={onClose} className="mt-4 min-h-12 w-full rounded-md bg-[#0B5C3F] px-4 font-semibold text-white hover:bg-[#094A33]">Back to Echat</button>
          </> : <div className="mt-5 flex items-center justify-center gap-3 text-sm font-semibold text-slate-600"><span className="h-5 w-5 animate-spin rounded-full border-2 border-rose-600 border-t-transparent"/>Checking login…</div>) : !signedIn ? <>
            <p className="mt-3 text-sm leading-6 text-slate-600">Log in to check your Go Live eligibility.</p>
            <button onClick={onClose} className="mt-5 min-h-12 w-full rounded-md bg-[#0B5C3F] px-4 font-semibold text-white hover:bg-[#094A33]">Log in to go live</button>
          </> : accessLoading && !accessInfo ? <div className="mt-5 flex items-center justify-center gap-3 text-sm font-semibold text-slate-600"><span className="h-5 w-5 animate-spin rounded-full border-2 border-rose-600 border-t-transparent"/>Checking Go Live access…</div> : isLiveBlocked ? <>
            <p className="mt-3 text-sm leading-6 text-rose-700">Your Go Live access has been blocked. Contact an administrator if you think this is a mistake.</p>
          </> : accessInfo?.liveAccess === 'pending' || accessInfo?.request ? <>
            <p className="mt-3 text-sm leading-6 text-[#65676B]">Your request was sent. An admin will review it. You can go live as soon as you are approved.</p>
            <button type="button" onClick={() => void cancelAccessRequest()} disabled={accessBusy} className="mt-5 h-11 w-full rounded-lg bg-[#E4E6EB] text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60">{accessBusy ? 'Please wait…' : 'Cancel request'}</button>
          </> : <>
            <h3 className="mt-3 text-base font-bold text-[#1A1A1A]">Request Live Access</h3>
            <p className="mt-1 text-sm leading-6 text-[#65676B]">An Echat admin approves who can go live. Tell them what you want to stream.</p>
            <textarea value={accessReason} onChange={event => setAccessReason(event.target.value.slice(0, 500))} rows={3} aria-label="What do you want to stream?" placeholder="Example: Music shows and Sunday church service from Bo" className="mt-3 w-full resize-none rounded-lg border border-[#DADDE1] bg-[#F0F2F5] px-3 py-2 text-left text-sm text-[#1A1A1A] outline-none focus:border-[#0B5C3F]" />
            <button type="button" onClick={() => void sendAccessRequest()} disabled={accessBusy || accessReason.trim().length < 3} className="mt-3 h-11 w-full rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-50">{accessBusy ? 'Sending…' : 'Request Access'}</button>
          </>}
          {accessError && <p role="alert" className="mt-3 rounded-lg bg-[#FFF4E5] p-3 text-left text-sm text-[#1A1A1A]">{accessError}</p>}
        </div>
      ) : scheduledInfo ? (
        <div className="ec-human w-full max-w-sm rounded-lg bg-white p-6 text-center text-[#1A1A1A]" role="dialog" aria-label="Live scheduled">
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><Radio size={26} /></span>
          <h2 className="mt-4 text-lg font-bold">Live scheduled</h2>
          <p className="mt-1 break-words text-sm font-semibold">{scheduledInfo.title}</p>
          <p className="mt-1 text-sm text-[#65676B]">{new Date(scheduledInfo.when).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</p>
          <p className="mt-3 text-sm text-[#65676B]">Your profile shows a countdown. Come back to Go Live when it's time.</p>
          <button type="button" onClick={onClose} className="mt-5 h-11 w-full rounded-lg bg-[#0B5C3F] font-semibold text-white hover:bg-[#094A33]">Done</button>
        </div>
      ) : !setupDone && !isBroadcasting && !softwareLive && !endSummary ? (
        <LiveSetup
          userId={firebaseUser?.uid || user?.id || ''}
          userName={user?.name || ''}
          defaultLocation={streamLocation}
          stream={mediaStreamRef.current}
          streamVersion={(hasCameraPermission ? 1 : 0) + (facingMode === 'user' ? 0 : 2) + (switchingCamera ? 4 : 0)}
          facingMode={facingMode}
          micOn={!isAudioMuted}
          onFlip={switchCamera}
          onToggleMic={() => void setTrackMuted('audio', !isAudioMuted)}
          onQuality={quality => void changeVideoQuality(quality === '360p' ? 'saver' : quality)}
          onStreamType={type => setStudioMode(type === 'software' ? 'software' : 'camera')}
          streamKey={{
            key: streamKey, serverUrl: streamKeyServerUrl, loading: streamKeyLoading, error: streamKeyError, notice: streamKeyNotice,
            visible: streamKeyVisible, onToggleVisible: () => setStreamKeyVisible(value => !value),
            onCopy: (value, label) => void copyStreamValue(value, label), onRegenerate: handleResetStreamKey, onRetry: () => setStreamKeyRetry(value => value + 1),
            missing: streamKeyMissing, onCreate: () => { createStreamKeyRef.current = true; setStreamKeyRetry(value => value + 1); }
          }}
          onClose={onClose}
          onGoLive={goLiveFromSetup}
          onScheduled={(data, when) => setScheduledInfo({ title: data.title.trim(), when })}
        />
      ) : (
        <div className="bg-slate-950 w-full max-w-4xl h-[90dvh] max-h-[90vh] rounded-lg border border-slate-800 overflow-hidden flex flex-col">
          
          {/* Top Bar */}
          <div className="p-3 sm:p-4 border-b border-slate-800 flex flex-wrap items-center gap-2 sm:gap-3 bg-slate-900 text-white">
            <div className="order-1 flex min-w-0 basis-[calc(100%-48px)] items-center gap-3 sm:order-none sm:basis-auto sm:flex-1">
              <div className="relative">
                <img
                  src={avatarSrc(user?.avatar, user?.name || 'You')}
                  alt={user?.name}
                  className="w-10 h-10 rounded-full object-cover border-2 border-rose-500"
                />
                <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 bg-rose-500 rounded-full ring-2 ring-slate-900" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-bold">{user?.name}</span>
                  {(user?.isVerified || isDeveloper) && <VerifiedBadge size={14} />}
                  {goLiveEligibility.developer && (
                    <span className="max-w-40 truncate rounded bg-[#0B5C3F] px-1.5 py-0.5 text-[8px] font-bold uppercase text-white">
                      Admin
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  {isBroadcasting ? (
                    <span className="flex items-center gap-1 text-rose-500 font-bold animate-pulse">
                      <Radio size={12} /> LIVE • {formatDuration(streamDuration)}
                    </span>
                  ) : (
                    <span>{studioMode === 'software' ? (softwareLive ? 'Live from your streaming app' : 'Waiting for your stream') : 'Starting your live…'}</span>
                  )}
                </div>
              </div>
            </div>

            {studioMode !== 'software' && <label className="order-3 flex items-center gap-2 text-xs text-slate-300 sm:order-none">
              <span className="hidden sm:inline">Quality</span>
              <select aria-label="Video quality" value={videoQuality} onChange={e => void changeVideoQuality(e.target.value as typeof videoQuality)} className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-white">
                {(Object.keys(QUALITY_DIMENSIONS) as VideoQuality[]).map(key => <option key={key} value={key}>{QUALITY_DIMENSIONS[key].label}</option>)}
              </select>
            </label>}
            {studioMode !== 'software' && <button type="button" onClick={() => void toggleMusicMode()} aria-pressed={musicMode} title="Music Mode keeps music and singing clear (no noise suppression)" className={`order-3 whitespace-nowrap rounded-md border sm:order-none px-2 py-1.5 text-xs font-semibold ${musicMode ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-slate-700 bg-slate-800 text-slate-300'}`}>Music mode {musicMode ? 'On' : 'Off'}</button>}
            {isBroadcasting && hostNetwork && <span role="status" title={`Sending ${hostNetwork.kbps} kbps`} className={`rounded-full px-2 py-1 text-[11px] font-bold ${hostNetwork.quality === 'Excellent' ? 'bg-emerald-600/30 text-emerald-200' : hostNetwork.quality === 'Good' ? 'bg-amber-500/30 text-amber-100' : hostNetwork.quality === 'Poor' ? 'bg-rose-600/40 text-rose-100' : 'bg-slate-700 text-slate-200'}`}>● Network: {hostNetwork.quality}{hostNetwork.kbps ? ` · ${(hostNetwork.kbps / 1000).toFixed(1)} Mbps` : ''}</span>}
            {isBroadcasting && hostNetwork?.quality === 'Poor' && <span role="alert" className="text-[11px] font-semibold text-rose-200">Weak connection — viewers get a lower quality automatically. Try Wi-Fi or Data Saver.</span>}

            <div className="order-2 ml-auto flex items-center gap-3 sm:order-none">
              {isBroadcasting && (
                <div className="flex items-center gap-1 bg-slate-800/80 px-2.5 py-1 rounded-full text-xs font-semibold text-slate-300">
                  <Users size={12} className="text-rose-400" />
                  <span>{currentSession?.viewersCount ?? 0} watching</span>
                </div>
              )}
              {!isBroadcasting && (
                <button
                  onClick={onClose}
                  aria-label="Close"
                  className="p-1.5 text-slate-400 hover:text-white rounded-full hover:bg-slate-800 transition"
                >
                  <X size={20} />
                </button>
              )}
            </div>
          </div>
          {accessNotice && <p role="status" className="bg-emerald-950 px-4 py-2 text-center text-sm font-bold text-emerald-200">{accessNotice}</p>}


          {/* Main Broadcast Stage */}
          <div className={`flex-1 min-h-0 relative bg-black flex flex-col md:flex-row overflow-hidden ${!isBroadcasting && studioMode === 'software' ? 'hidden' : ''}`}>
            
            {/* Video Viewport */}
            <div className="flex-1 relative w-full h-[38%] md:h-full min-h-[240px] md:min-h-0 min-w-0 flex items-center justify-center bg-black overflow-hidden">
              
              {/* Video Element (Live Camera) */}
              <video
                ref={videoPreviewRef}
                autoPlay
                playsInline
                muted
                className={`absolute inset-0 w-full h-full object-contain object-center ${isVideoMuted ? 'hidden' : 'block'}`}
              />
              {isBroadcasting && <>
                <LiveFloatingComments comments={comments} hostId={user?.id} className="bottom-20" />
                <GuestTiles tiles={hostGuestTiles} />
                <GiftLayer comments={comments} room={hostRoomDoc.room} />
                <QuestionOverlay room={hostRoomDoc.room} />
              </>}

              {/* Fallback Camera Simulation if no camera attached / permission denied */}
              {(isVideoMuted || hasCameraPermission === false || hasCameraPermission === null) && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-start bg-slate-950 px-4 pb-16 pt-5 text-center text-slate-300 sm:justify-center sm:p-8">
                  <div className="relative mb-2 sm:mb-4">
                    <img
                      src={avatarSrc(user?.avatar, user?.name || 'You')}
                      alt="Host"
                      className="w-16 h-16 sm:w-24 sm:h-24 rounded-full object-cover ring-4 ring-rose-500/80"
                    />
                  </div>
                  <h3 className="text-lg font-bold text-white">{user?.name}</h3>
                  <p className="text-xs text-slate-400 max-w-xs mt-1">
                    {isVideoMuted ? 'Camera video is temporarily paused' : hasCameraPermission === false ? 'Camera access is blocked. Allow camera access and try again.' : 'Starting camera preview…'}
                  </p>
                  {hasCameraPermission === false && <button type="button" onClick={() => { setSourceError(''); setHasCameraPermission(null); setCameraRetry(value => value + 1); }} className="mt-3 rounded-md bg-[#E41E3F] px-3 py-2 text-xs font-semibold text-white">Try camera again</button>}
                </div>
              )}

              {/* Floating Live Badge Over Video */}
              {liveCaption && captionsEnabled && <div className="absolute bottom-20 left-1/2 z-30 max-w-[85%] -translate-x-1/2 rounded bg-black/80 px-3 py-1.5 text-center text-sm font-semibold text-white">{liveCaption}</div>}
              <div className="pointer-events-none absolute right-3 top-3 z-20 flex items-center gap-1 rounded bg-black/50 px-2 py-1 text-[10px] font-bold text-white"><img src="/logo-192.png" alt="" className="h-5 w-5 rounded-full" />Echat</div>
              {isBroadcasting && (
                <div className="absolute top-4 left-4 z-20 flex items-center gap-2">
                  <span className="bg-rose-600 text-white text-xs font-bold uppercase px-2.5 py-1 rounded-md tracking-wider flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                    LIVE
                  </span>
                  <span className="bg-black/60 text-white text-xs px-2.5 py-1 rounded-md font-mono">
                    {formatDuration(streamDuration)}
                  </span>
                </div>
              )}

              {/* Floating Emojis Burst */}
              <div className="absolute inset-0 pointer-events-none z-30 overflow-hidden">
                {floatingReactions.map(r => (
                  <span
                    key={r.id}
                    className="absolute bottom-16 text-3xl animate-bounce transition-all duration-1000"
                    style={{ left: `${r.left}%` }}
                  >
                    {r.emoji}
                  </span>
                ))}
              </div>

              {/* Hardware Control Buttons Overlay */}
              <div className="absolute bottom-4 left-4 right-4 z-20 flex items-center justify-start pointer-events-auto">
                <div className="flex items-center gap-2 bg-black/60 p-1.5 rounded-lg border border-white/10">
                  <button
                    onClick={toggleVideo}
                    className={`p-2 rounded-xl transition cursor-pointer ${
                      isVideoMuted ? 'bg-rose-600 text-white' : 'bg-white/15 text-white hover:bg-white/25'
                    }`}
                    title={isVideoMuted ? 'Turn on Camera' : 'Turn off Camera'}
                  >
                    {isVideoMuted ? <VideoOff size={18} /> : <Video size={18} />}
                  </button>

                  <button
                    onClick={toggleAudio}
                    className={`p-2 rounded-xl transition cursor-pointer ${
                      isAudioMuted ? 'bg-rose-600 text-white' : 'bg-white/15 text-white hover:bg-white/25'
                    }`}
                    title={isAudioMuted ? 'Unmute Mic' : 'Mute Mic'}
                  >
                    {isAudioMuted ? <MicOff size={18} /> : <Mic size={18} />}
                  </button>

                  <button
                    onClick={() => void switchCamera()}
                    disabled={switchingCamera || !hasCameraPermission}
                    className="p-2 rounded-xl transition cursor-pointer bg-white/15 text-white hover:bg-white/25 disabled:opacity-50"
                    title={facingMode === 'user' ? 'Switch to back camera' : 'Switch to front camera'}
                    aria-label="Switch camera"
                  >
                    <SwitchCamera size={18} />
                  </button>
                </div>

              </div>
            </div>

            {/* Right Side: Live Comments & Stream Info */}
            <div className="w-full md:w-80 bg-slate-900 border-t md:border-t-0 md:border-l border-slate-800 flex flex-col h-[45%] min-h-0 md:h-auto">
              {/* Title Header */}
              <div className="p-3 border-b border-slate-800">
                {!isBroadcasting ? (
                  <div>
                    <h4 className="truncate text-xs font-bold text-white">{streamTitle}</h4>
                    <p className="text-[11px] text-slate-400">{streamCategory} · {streamLocation || 'Location not set'}</p>
                  </div>
                ) : (
                  <div>
                    <h4 className="text-xs font-bold text-white truncate">{streamTitle}</h4>
                    <p className="text-[11px] text-slate-400">{currentSession?.category || streamCategory} · {currentSession?.location || streamLocation || 'Location not set'} · Live audience interaction feed</p>
                    {streamUnderReview && <p role="status" className="mt-2 rounded-lg bg-amber-500/15 px-2.5 py-2 text-xs font-bold text-amber-300">Your live is under review after reports from viewers.</p>}
                  </div>
                )}
              </div>

              {!isBroadcasting && (
                <div className="max-h-[25vh] shrink-0 space-y-2 overflow-y-auto border-b border-slate-800 p-3">
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Camera
                    <select value={selectedCameraId} onChange={event => setSelectedCameraId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs normal-case text-white">
                      <option value="">Default camera</option>{devices.filter(device => device.kind === 'videoinput').map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || 'Camera'}</option>)}
                    </select>
                  </label>
                  <button type="button" onClick={() => void startScreenShare()} className="w-full rounded-md border border-slate-600 bg-slate-800 px-3 py-2 text-left text-xs font-semibold text-slate-100 hover:bg-slate-700">Share screen or capture card</button>
                  <p className="text-[10px] text-slate-500">External webcams, Elgato and OBS Virtual Camera appear in the Camera list.</p>
                  {sourceError && <p role="alert" className="rounded-lg bg-rose-950/70 p-2 text-[10px] text-rose-200">{sourceError}</p>}
                  <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={captionsEnabled} onChange={event => setCaptionsEnabled(event.target.checked)} />Auto-captions</label>
                  {captionsEnabled && <select value={captionLanguage} onChange={event => setCaptionLanguage(event.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white"><option value="en-US">English</option><option value="auto">Auto (browser default)</option><option value="es-ES">Spanish</option><option value="fr-FR">French</option></select>}
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Microphone
                    <select value={selectedMicrophoneId} onChange={event => setSelectedMicrophoneId(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs normal-case text-white">
                      <option value="">Default microphone</option>{devices.filter(device => device.kind === 'audioinput').map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || 'Microphone'}</option>)}
                    </select>
                  </label>
                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Tag Pages ({taggedPageIds.length}/22)</label>
                    <input value={pageSearch} onChange={event => setPageSearch(event.target.value)} placeholder="Search pages" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-white placeholder:text-slate-500" />
                    <div className="mt-1 max-h-24 overflow-y-auto">{availablePages.filter(page => page.name.toLowerCase().includes(pageSearch.toLowerCase())).map(page => {
                      const checked = taggedPageIds.includes(page.id);
                      return <label key={page.id} className="flex cursor-pointer items-center gap-2 py-1 text-xs text-slate-300"><input type="checkbox" checked={checked} disabled={!checked && taggedPageIds.length >= 22} onChange={() => setTaggedPageIds(current => checked ? current.filter(id => id !== page.id) : [...current, page.id].slice(0, 22))} />{page.name}</label>;
                    })}</div>
                  </div>
                </div>
              )}

              {isBroadcasting && currentSession?.id && <div className="border-b border-slate-800 p-2">
                <LiveHostTools streamId={currentSession.id} comments={comments} room={hostRoomDoc.room} features={hostRoomDoc.features} productIds={hostRoomDoc.productIds}
                  getCameraTrack={() => liveKitRoomRef.current?.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined}
                  previewEl={() => videoPreviewRef.current} onMessage={setLiveToast} />
              </div>}
              {/* Comments Feed: every comment in order, newest at the bottom, scrolls to the newest */}
              {isBroadcasting && <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2"><h3 className="text-sm font-bold text-white">Comments <span className="font-normal text-slate-400">{comments.length}</span></h3></div>}
              <div ref={hostCommentsRef} data-testid="host-comments" className="flex-1 overflow-y-auto p-3 space-y-3">
                {comments.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    No comments yet. Comments from your viewers will appear here at once.
                  </div>
                ) : (
                  comments.map(c => hostChatItem(c))
                )}
              </div>

              {/* Host Comment Input */}
              {isBroadcasting && hostReplyTo && <div className="flex items-center gap-2 border-t border-slate-800 px-3 pt-2 text-xs text-slate-300"><span className="min-w-0 flex-1 truncate">Replying to <b>{hostReplyTo.userName}</b>: {hostReplyTo.text}</span><button type="button" onClick={() => setHostReplyTo(null)} aria-label="Cancel reply" className="grid h-6 w-6 place-items-center rounded-full hover:bg-white/10"><X size={13}/></button></div>}
              {isBroadcasting && (
                <form onSubmit={handleSendComment} className="p-2 border-t border-slate-800 flex gap-2">
                  <input
                    type="text"
                    value={commentInput}
                    onChange={e => setCommentInput(e.target.value)}
                    placeholder={hostReplyTo ? `Reply to ${hostReplyTo.userName}...` : 'Add a comment...'}
                    aria-label="Add a comment"
                    className="flex-1 px-3 py-1.5 bg-slate-800 text-xs text-white rounded-xl border border-slate-700 focus:outline-hidden focus:border-rose-500"
                  />
                  <button
                    type="submit"
                    className="p-2 bg-rose-600 hover:bg-rose-500 text-white rounded-xl transition cursor-pointer"
                  >
                    <Send size={14} />
                  </button>
                </form>
              )}
            </div>

          </div>

          {!isBroadcasting && studioMode === 'software' && <section aria-label="Streaming app studio" className="flex-1 min-h-0 overflow-y-auto bg-slate-950 p-4 text-white">
            <div className="mx-auto max-w-2xl space-y-4">
              <div>
                <h2 className="break-words text-lg font-extrabold">{softwareLive?.title || rtmpDetails.title || streamTitle}</h2>
                <p className="mt-1 text-sm text-slate-400">{softwareLive?.category || rtmpDetails.category || streamCategory} · {softwareLive?.location || rtmpDetails.location || streamLocation || 'Location not set'}</p>
              </div>

              {softwareLive ? (
                <div role="status" aria-label="You are live" className="space-y-3 rounded-xl border border-rose-700 bg-rose-950/60 p-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="flex items-center gap-1.5 rounded-md bg-rose-600 px-2 py-1 text-xs font-bold uppercase"><span className="h-2 w-2 animate-ping rounded-full bg-white"/>Live</span>
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="font-extrabold">YOU ARE LIVE <span className="ml-1 font-mono text-rose-200">{formatDuration(Math.max(0, Math.floor((softwareNow - (softwareLive.startedAt || softwareNow)) / 1000)))}</span></p>
                      <p className="truncate text-xs text-rose-200">{softwareLive.title} · {softwareLive.viewersCount ?? 0} watching</p>
                    </div>
                    <button type="button" onClick={() => setEndSoftwareConfirmOpen(true)} className="min-h-10 rounded-xl bg-white px-3 text-sm font-extrabold text-rose-700">End Live</button>
                  </div>
                  {rtmpPoll?.input && (() => {
                    const input = rtmpPoll.input;
                    // Health of what OBS is sending (LiveKit ingress input stats).
                    const health = input.videoKbps >= 2500 && input.framerate >= 25 ? 'Excellent' : input.videoKbps >= 1000 && input.framerate >= 20 ? 'Good' : 'Poor';
                    return <div role="status" aria-label="Stream health" className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
                      <span className={`rounded-full px-2 py-0.5 ${health === 'Excellent' ? 'bg-emerald-600/30 text-emerald-200' : health === 'Good' ? 'bg-amber-500/30 text-amber-100' : 'bg-rose-600/50 text-white'}`}>● {health}</span>
                      <span className="text-rose-100">{(input.videoKbps / 1000).toFixed(1)} Mbps · {input.width && input.height ? `${input.height}p` : '—'} · {input.framerate || '—'} fps · audio {input.audioKbps} kbps {input.channels === 2 ? 'stereo' : input.channels === 1 ? 'mono' : ''}</span>
                      {health === 'Poor' && <span className="w-full text-rose-200">Low bitrate or dropped frames from your app. Check your upload speed, lower the bitrate (e.g. 2500 kbps) or use 720p in OBS.</span>}
                    </div>;
                  })()}
                  {firebaseUser?.uid && <SoftwareLivePreview streamId={softwareLive.id} hostId={firebaseUser.uid} />}
                  <LiveHostTools streamId={softwareLive.id} comments={softwareComments} room={hostRoomDoc.room} features={hostRoomDoc.features} productIds={hostRoomDoc.productIds} onMessage={setLiveToast} />
                  <div aria-label="Live chat" className="max-h-80 space-y-2 overflow-y-auto rounded-lg bg-slate-900 p-2 text-xs">
                    {softwareComments.length === 0 ? <p className="py-4 text-center text-slate-500">Live chat from your viewers shows here.</p> : softwareComments.map(c => hostChatItem(c))}
                  </div>
                </div>
              ) : rtmpPoll?.held ? (
                <p role="status" className="rounded-xl border border-amber-700/70 bg-amber-950/60 p-3 text-xs leading-5 text-amber-200">You ended your live, but your streaming app is still sending video. <strong>Stop streaming in your app</strong>, then start again to go live.</p>
              ) : rtmpPoll?.publishing || rtmpPoll?.ingressStatus === 1 ? (
                <p role="status" className="rounded-xl border border-rose-800 bg-rose-950/40 p-3 text-xs leading-5 text-rose-100"><span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-rose-500"/>Status: <strong>Receiving your stream…</strong> Going live now.</p>
              ) : (
                <div role="status" className="rounded-xl border border-slate-800 bg-slate-900 p-4">
                  <p className="flex items-center gap-2 text-sm font-bold text-white"><span className="h-2.5 w-2.5 animate-pulse rounded-full bg-amber-400"/>Waiting for your stream…</p>
                  <p className="mt-1 text-xs leading-5 text-slate-400">Press <strong className="text-slate-200">Start Streaming</strong> in OBS. You go live by yourself within a few seconds. When OBS stops, viewers see Live Ended.</p>
                  <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-slate-300"><Users size={13}/>0 watching</p>
                </div>
              )}

              <details className="rounded-xl border border-slate-800 bg-slate-900 p-3 text-sm text-slate-300">
                <summary className="cursor-pointer font-bold text-white">Server URL and stream key</summary>
                <div className="mt-3 space-y-3">
                  <div>
                    <p className="text-xs font-bold text-slate-400">Server URL</p>
                    <div className="mt-1 flex gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-lg bg-slate-800 px-3 py-2.5 font-mono text-sm text-white">{streamKeyServerUrl || (streamKeyLoading ? 'Loading…' : 'Not loaded')}</code>
                      <button type="button" disabled={!streamKeyServerUrl} onClick={() => void copyStreamValue(streamKeyServerUrl, 'Server URL')} className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40"><Copy size={14}/>Copy URL</button>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-400">Stream key</p>
                    <div className="mt-1 flex gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-lg bg-slate-800 px-3 py-2.5 font-mono text-sm text-white">{streamKey ? (streamKeyVisible ? streamKey : '•'.repeat(Math.min(24, streamKey.length))) : (streamKeyLoading ? 'Loading…' : streamKeyMissing ? 'No key yet' : 'Not loaded')}</code>
                      <button type="button" disabled={!streamKey} onClick={() => setStreamKeyVisible(value => !value)} aria-label={streamKeyVisible ? 'Hide stream key' : 'Show stream key'} className="grid min-h-10 w-10 shrink-0 place-items-center rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-40">{streamKeyVisible ? <EyeOff size={15}/> : <Eye size={15}/>}</button>
                      <button type="button" disabled={!streamKey} onClick={() => void copyStreamValue(streamKey, 'Stream key')} className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 px-3 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-40"><Copy size={14}/>Copy Key</button>
                    </div>
                    {streamKeyMissing && !streamKey
                      ? <button type="button" onClick={() => { createStreamKeyRef.current = true; setStreamKeyRetry(value => value + 1); }} disabled={streamKeyLoading} className="mt-2 inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#0B5C3F] px-3 text-xs font-bold text-white disabled:opacity-50">Create my stream key</button>
                      : <button type="button" onClick={handleResetStreamKey} disabled={streamKeyLoading} className="mt-2 inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-700 px-3 text-xs font-bold text-slate-200 hover:bg-slate-800 disabled:opacity-50"><RotateCcw size={14}/>Reset Key</button>}
                  </div>
                  {streamKeyError && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-800 p-3 text-xs text-amber-200">
                    <span className="min-w-0 flex-1">{streamKeyError}</span>
                    <button type="button" disabled={streamKeyLoading} onClick={() => setStreamKeyRetry(value => value + 1)} className="min-h-9 shrink-0 rounded-lg border border-slate-600 px-3 font-bold text-white disabled:opacity-50">Try again</button>
                  </div>}
                  {streamKeyNotice && <p role="status" className="text-xs text-emerald-200">{streamKeyNotice}</p>}
                  <p className="text-xs text-slate-500">Never share your stream key. Anyone who has it can stream as you.</p>
                </div>
              </details>

              <details className="rounded-xl border border-slate-800 bg-slate-900 p-3 text-xs leading-5 text-slate-300">
                <summary className="cursor-pointer text-sm font-bold text-white">Recommended OBS settings (best quality)</summary>
                <p className="mt-2 text-slate-400">Echat turns your stream into 1080p, 720p and low-quality layers automatically, so viewers on slow internet still get smooth video.</p>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                  <dt className="font-bold text-slate-200">Output → Encoder</dt><dd>Hardware (NVENC / Apple VT / QuickSync) if available, otherwise x264</dd>
                  <dt className="font-bold text-slate-200">Rate control</dt><dd>CBR · Bitrate <strong>4500–6000 kbps</strong> (2500 kbps if your upload is under 8 Mbps)</dd>
                  <dt className="font-bold text-slate-200">Keyframe interval</dt><dd><strong>2 s</strong></dd>
                  <dt className="font-bold text-slate-200">x264 preset / profile</dt><dd>veryfast · high</dd>
                  <dt className="font-bold text-slate-200">Video</dt><dd>Output 1920×1080 (or 1280×720) · <strong>30 fps</strong></dd>
                  <dt className="font-bold text-slate-200">Audio</dt><dd>AAC · <strong>48 kHz</strong> · <strong>Stereo</strong> · 160–192 kbps</dd>
                </dl>
              </details>

              {liveConfig && !liveConfig.ready && <div role="alert" className="rounded-xl border border-amber-700/70 bg-amber-950/60 p-3 text-sm leading-5 text-amber-200">
                <p className="font-bold">Live is not available right now.</p>
                <p className="mt-1">Please try again later.</p>
              </div>}
              {liveConfig?.ready && liveConfig.liveKitAuthOk === false && <div role="alert" className="rounded-xl border border-amber-700/70 bg-amber-950/60 p-3 text-sm leading-5 text-amber-200">
                <p className="font-bold">Live is not available right now.</p>
                <p className="mt-1">Please try again later.</p>
              </div>}
              {liveConfig?.ready && !liveConfig.liveKitUrlLooksValid && <p role="alert" className="rounded-xl border border-amber-700/70 bg-amber-950/60 p-3 text-sm text-amber-200">Live is not available right now. Please try again later.</p>}
            </div>
          </section>}

          {!isBroadcasting && studioMode === 'camera' && <div className="sticky bottom-0 z-40 shrink-0 border-t border-slate-800 bg-slate-950 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {liveStartError && <p role="alert" className="mb-2 rounded-lg border border-rose-800 bg-rose-950/70 p-2 text-xs leading-5 text-rose-200">{liveStartError}</p>}
            {liveStartError && liveConfig && !liveConfig.ready && <p className="mb-2 rounded-lg border border-amber-700/70 bg-amber-950/60 p-2 text-xs leading-5 text-amber-200">Live is not available right now. Please try again later.</p>}
            <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-xl border border-slate-700 px-5 py-3 font-bold text-slate-200">Cancel</button>
            <button type="button" onClick={() => void handleStartBroadcast()} disabled={!mediaStreamRef.current?.getVideoTracks().length || hasCameraPermission === false} className="flex-1 rounded-md bg-[#E41E3F] hover:bg-[#C8102E] px-5 py-3 text-base font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"><Radio size={18} className="mr-2 inline" />Go Live</button>
            </div>
          </div>}

        </div>
      )}

      {isBroadcasting && (
        <button
          type="button"
          onClick={handleEndBroadcast}
          aria-label="End live stream"
          className="fixed left-1/2 z-[9999] flex min-h-12 min-w-[140px] -translate-x-1/2 items-center justify-center gap-2 rounded-full bg-[#E41E3F] px-6 text-base font-bold text-white ring-2 ring-white/80 hover:bg-rose-700 focus:outline-none focus:ring-4 focus:ring-rose-300"
          style={{ bottom: 'calc(env(safe-area-inset-bottom) + 5.25rem)' }}
        >
          <X size={20}/> End Live
        </button>
      )}

      {endConfirmationOpen && (
        <div className="fixed inset-0 z-[10000] grid place-items-center bg-black/75 p-4" role="presentation">
          <section role="alertdialog" aria-modal="true" aria-labelledby="end-live-title" aria-describedby="end-live-description" className="w-full max-w-sm rounded-lg border border-slate-700 bg-slate-900 p-5 text-white">
            <h2 id="end-live-title" className="text-lg font-extrabold">End Live?</h2>
            <p id="end-live-description" className="mt-2 text-sm leading-6 text-slate-300">Your viewers will see Live Ended.</p>
            <div className="mt-5 flex gap-3">
              <button type="button" onClick={() => setEndConfirmationOpen(false)} disabled={endingLive} className="min-h-12 flex-1 rounded-xl border border-slate-600 px-4 font-bold text-slate-200 disabled:opacity-60">Cancel</button>
              <button type="button" onClick={() => void confirmEndBroadcast()} disabled={endingLive} className="min-h-12 flex-1 rounded-xl bg-rose-600 px-4 font-extrabold text-white disabled:opacity-60">{endingLive ? 'Ending…' : 'End Live'}</button>
            </div>
          </section>
        </div>
      )}

      <LiveConfirm
        open={resetKeyConfirmOpen}
        title="Reset Stream Key?"
        text="Your old key will stop working in OBS. Are you sure?"
        confirmLabel="Reset Key"
        busy={streamKeyLoading}
        onConfirm={() => void confirmResetStreamKey()}
        onCancel={() => setResetKeyConfirmOpen(false)}
      />
      <LiveConfirm
        open={endSoftwareConfirmOpen}
        title="End Live?"
        text="Viewers will see Live Ended. Also stop streaming in your app."
        confirmLabel="End Live"
        busy={endingSoftware}
        onConfirm={() => void endSoftwareLive()}
        onCancel={() => setEndSoftwareConfirmOpen(false)}
      />
      <LiveToast message={liveToast} onDone={() => setLiveToast('')} />
    </div>
  );
};
