import { shareableAvatar } from '../services/myPrivacy';
import React, { useState, useEffect, useRef } from 'react';
import { LiveToast } from './live/LiveConfirm';
import { ChatLine, GiftLayer, GuestInvitePrompt, GuestTiles, PaySheet, PinnedBar, PollCard, ProductPopup, QaSheet, QuestionOverlay, ShopSheet, SuperChatTicker, isPaid, useLiveProducts, type GuestTile } from './live/LiveViewerExtras';
import { LiveCommentOverlay, LiveFloatingComments } from './live/LiveFloatingComments';
import { MarketChatBox } from './v2/chat/MarketChatBox';
import { getV2Listing, type V2MarketListing } from '../services/v2Market';
import { openWhatsAppOrder } from '../utils/whatsappOrder';
import { UserAvatar } from './UserAvatar';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { liveRtcConfig } from '../utils/liveRtc';
import { api } from '../services/api';
import { LiveStream, LiveComment, type LiveFeatures, type LiveRoomState, type User } from '../types';
import { VerifiedBadge } from './VerifiedBadge';
import { useBackButton } from '../hooks/useBackButton';
import { liveModCan, type LiveModPerm } from '../config/liveModeration';
import { onLiveStreamNews, addLiveComment, blockLiveViewer, deleteLiveComment, followCreator, listenFollowerCount, listenFollowingState, listenHostLive, listenLiveComments, timeoutLiveUser, unfollowCreator, type HostLiveState } from '../services/liveDiscovery';
import { useLiveProfile, withLive } from '../services/liveProfiles';
import { doc, onSnapshot } from 'firebase/firestore';
import { liveDb } from '../services/firebase';
import { LiveUserActions } from './LiveUserActions';
import { isLowDataMode } from '../services/lowData';
import { Ban, Bookmark, Clock, Flag, ChevronDown, CircleDollarSign, Gift, HelpCircle, Maximize, MessageCircle, MessageSquareOff, Minimize, MoreHorizontal, MoreVertical, Pause, Pin, Play, RotateCw, Settings2, ShoppingBag, ThumbsDown, Trash2, Video as VideoIcon } from 'lucide-react';
import { ConnectionQuality, ParticipantEvent, Room, RoomEvent, Track, VideoQuality } from 'livekit-client';
import { fitFor, isUprightDevice, useBoxSize, videoBoxStyle } from './live/videoShape';
import { BlurFill } from './live/BlurFill';
import {
  X,
  Users,
  Radio,
  Send,
  Heart,
  Flame,
  ThumbsUp,
  Smile,
  Volume2,
  VolumeX,
  Share2,
  PictureInPicture2,
  WifiOff
} from 'lucide-react';
import { friendlyError } from '../services/friendlyError';

interface LiveViewerModalProps {
  session?: LiveStream;
  stream?: LiveStream;
  onClose: () => void;
}

export const LiveViewerModal: React.FC<LiveViewerModalProps> = ({ session, stream, onClose }) => {
  const currentStream = stream || session || null;
  useBackButton(Boolean(currentStream), onClose, 'live-viewer');

  const { user } = useAuth();
  const { onLiveComment, onLiveReaction, onLiveViewersUpdated, onLiveStopped, onLiveSignal, onLiveCaption, socket } = useSocket();

  const [liveDataState, setLiveData] = useState<LiveStream | null>(currentStream);
  // ONE id everywhere: the player follows lives/{hostId} (the same document the feed card and the
  // notification come from) and joins the room it names. Only status 'ended' there ends the player.
  const [hostLive, setHostLive] = useState<HostLiveState>({ loaded: false, stream: null, ended: false, stale: false, source: 'firestore' });
  useEffect(() => {
    if (!currentStream?.liveKitRoom) return;
    console.info('[Live] Opening player', { liveId: currentStream.hostId, streamId: currentStream.id, roomName: currentStream.liveKitRoom });
    setHostLive({ loaded: false, stream: null, ended: false, stale: false, source: 'firestore' });
    return listenHostLive(currentStream.hostId, currentStream.id, setHostLive);
  }, [currentStream?.hostId, currentStream?.id, currentStream?.liveKitRoom]);
  // LiveKit lives wait for the host document, so nothing ever joins an old stream id from a card.
  // Streaming-app live: ask the server to re-check OBS with LiveKit, so "Live Ended" shows soon after it stops.
  const isSoftwareLive = (hostLive.stream?.source || currentStream?.source) === 'rtmp';
  useEffect(() => {
    if (!isSoftwareLive) return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void api.syncLives(); }, 10_000);
    return () => window.clearInterval(timer);
  }, [isSoftwareLive]);
  const streamId = currentStream?.liveKitRoom ? (hostLive.loaded ? hostLive.stream?.id || currentStream.id : '') : currentStream?.id || '';
  // Comments need the live's id at once: the host's status (a Firestore listener) can take long or fail when the
  // free daily reads are used up, and then comments were sent to no live at all.
  const chatStreamId = streamId || (currentStream?.liveKitRoom && currentStream.liveKitRoom !== 'ended' ? currentStream.id : '');
  const hostProfile = useLiveProfile(currentStream?.hostId);
  const liveData = liveDataState ? withLive({ ...liveDataState, ...(hostLive.stream ? { title: hostLive.stream.title || liveDataState.title, category: hostLive.stream.category || liveDataState.category, id: hostLive.stream.id } : {}) }, hostProfile ? { id: hostProfile.id, name: hostProfile.name, avatar: hostProfile.avatar, isVerified: hostProfile.isVerified } : undefined) : null;
  const hostName = liveData ? ((liveData as { name?: string }).name || liveData.hostName) : '';
  const hostAvatar = liveData ? ((liveData as { avatar?: string }).avatar || liveData.hostAvatar) : '';
  const [commentInput, setCommentInput] = useState('');
  const [comments, setComments] = useState<LiveComment[]>(currentStream?.comments || []);
  const [floatingReactions, setFloatingReactions] = useState<{ id: string; emoji: string; left: number }[]>([]);
  const [isMuted, setIsMuted] = useState(false);
  const [remoteVideo, setRemoteVideo] = useState<MediaStream | null>(null);
  const [showCaptions, setShowCaptions] = useState(true);
  const [captionSize, setCaptionSize] = useState<'sm' | 'base' | 'lg'>('base');
  const [liveCaption, setLiveCaption] = useState('');
  const [commentMenuId, setCommentMenuId] = useState<string | null>(null);
  const [moderationProblem, setModerationProblem] = useState('');
  const [reportComment, setReportComment] = useState<LiveComment | null>(null);
  const [reporting, setReporting] = useState(false);
  // ---- Part 2: room (pinned, slow mode, poll, Q&A, shop, guests), paid chat, sheets ----
  const [room, setRoom] = useState<LiveRoomState | null>(null);
  const [liveMeta, setLiveMeta] = useState<{ features?: Partial<LiveFeatures>; productIds?: string[] }>({});
  const [sheet, setSheet] = useState<'pay' | 'qa' | 'shop' | null>(null);
  const [payTab, setPayTab] = useState<'superchat' | 'sticker' | 'gift'>('superchat');
  const [replyTo, setReplyTo] = useState<LiveComment | null>(null);
  const [nextSendAt, setNextSendAt] = useState(0);
  const [chatHidden, setChatHidden] = useState(false);
  const [guestTiles, setGuestTiles] = useState<GuestTile[]>([]);
  const [isGuest, setIsGuest] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);
  const [declinedInviteAt, setDeclinedInviteAt] = useState(0);
  const guestRoomRef = useRef<Room | null>(null);
  const userIdRef = useRef(user?.id); userIdRef.current = user?.id;
  const guestMediaRef = useRef<MediaStream | null>(null);
  const [marketChat, setMarketChat] = useState<{ listing: V2MarketListing; seller: User; minimized: boolean } | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const queuedCandidatesRef = useRef<RTCIceCandidateInit[]>([]);

  const commentsEndRef = useRef<HTMLDivElement | null>(null);
  // LiveKit lives end ONLY when lives/{hostId} says status 'ended' (host tapped End Live, OBS stopped,
  // or the server timed the host out). Slow video, an empty room or a token error never end it.
  // Old socket-only lives keep their socket "live stopped" event.
  const [legacyEnded, setLegacyEnded] = useState(false);
  const liveEnded = currentStream?.liveKitRoom ? hostLive.ended : legacyEnded;
  const roomName = hostLive.stream?.liveKitRoom || '';
  // Video connection: 'connecting' → 'connected'; failures retry automatically 3 times, then "Tap to Retry".
  const [connectState, setConnectState] = useState<'connecting' | 'retrying' | 'connected' | 'waiting-video' | 'failed'>('connecting');
  const [connectAttempt, setConnectAttempt] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const retryNow = () => { setConnectAttempt(0); setConnectState('connecting'); setRetryNonce(value => value + 1); };
  // No internet / weak internet / video buffering, and picture-in-picture.
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const [weakNetwork, setWeakNetwork] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [inPip, setInPip] = useState(false);
  const connectStateRef = useRef(connectState); connectStateRef.current = connectState;
  useEffect(() => {
    const onOffline = () => setOffline(true);
    // Back online: join again at once instead of waiting for the next try.
    const onOnline = () => { setOffline(false); if (connectStateRef.current === 'failed' || connectStateRef.current === 'retrying') retryNow(); };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => { window.removeEventListener('offline', onOffline); window.removeEventListener('online', onOnline); };
  }, []);
  // After the 3 quick tries, keep trying every 15 s while the screen is open (a live can come back), not only on a tap.
  useEffect(() => {
    if (connectState !== 'failed') return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine !== false) retryNow(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [connectState]);

  // ---- Premium playback: quality menu, stats, reconnecting, portrait / landscape / fullscreen ----
  type QualityPref = 'auto' | '1080' | '720' | '480' | '360' | 'audio';
  const QUALITY_OPTIONS: Array<{ id: QualityPref; label: string }> = [
    { id: 'auto', label: 'Auto (recommended)' }, { id: '1080', label: '1080p HD' }, { id: '720', label: '720p' },
    { id: '480', label: '480p' }, { id: '360', label: '360p' }, { id: 'audio', label: 'Audio only' }
  ];
  const [qualityPref, setQualityPref] = useState<QualityPref>(() => {
    try { return (localStorage.getItem('echat:liveQuality') as QualityPref) || 'auto'; } catch { return 'auto'; }
  });
  const qualityPrefRef = useRef<QualityPref>(qualityPref);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [stats, setStats] = useState<{ height: number; kbps: number }>({ height: 0, kbps: 0 });
  const [reconnecting, setReconnecting] = useState(false);
  const videoPubRef = useRef<any>(null);
  const videoTrackRef = useRef<any>(null);
  const playerRef = useRef<HTMLDivElement | null>(null);
  const [videoAspect, setVideoAspect] = useState(16 / 9);
  /** The size of the video really received (shown under More, to compare with the host's Camera check). */
  const [videoSize, setVideoSize] = useState('');
  const paneRef = useRef<HTMLDivElement | null>(null);
  const paneSize = useBoxSize(paneRef);
  const [layout, setLayout] = useState<'portrait' | 'landscape' | 'desktop'>('portrait');
  const [chatOpen, setChatOpen] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const autoFullscreenRef = useRef(false);
  const layoutRef = useRef<'portrait' | 'landscape' | 'desktop' | ''>('');

  /** Apply the viewer's choice. Auto = LiveKit adaptive stream (screen size + internet) up to 1080p. */
  const applyQuality = (pref: QualityPref) => {
    const publication = videoPubRef.current;
    if (!publication) return;
    try {
      publication.setEnabled(pref !== 'audio'); // Audio only: the server stops sending video (saves data)
      if (pref === 'auto' || pref === 'audio') publication.setVideoQuality(VideoQuality.HIGH);
      else {
        const height = Number(pref);
        publication.setVideoQuality(height >= 1080 ? VideoQuality.HIGH : height >= 720 ? VideoQuality.MEDIUM : VideoQuality.LOW);
        publication.setVideoDimensions({ width: Math.round(height * 16 / 9), height });
      }
    } catch (error) { console.warn('[Live] Could not change quality', error); }
  };
  const chooseQuality = (pref: QualityPref) => {
    qualityPrefRef.current = pref;
    setQualityPref(pref);
    setQualityMenuOpen(false);
    try { localStorage.setItem('echat:liveQuality', pref); } catch { /* private mode */ }
    applyQuality(pref);
  };

  // What the viewer is actually getting: resolution + incoming video bitrate (updated every 2 s).
  useEffect(() => {
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const height = video?.videoHeight || 0;
      if (video?.videoWidth && video.videoHeight) { setVideoAspect(video.videoWidth / video.videoHeight); setVideoSize(`${video.videoWidth}x${video.videoHeight}`); }
      if (video && !video.dataset.shapeWatched) { video.dataset.shapeWatched = '1'; video.addEventListener('resize', () => { if (video.videoWidth && video.videoHeight) { setVideoAspect(video.videoWidth / video.videoHeight); setVideoSize(`${video.videoWidth}x${video.videoHeight}`); } }); }
      setStats({ height, kbps: Math.round((videoTrackRef.current?.currentBitrate || 0) / 1000) });
    }, 2000);
    return () => window.clearInterval(timer);
  }, []);

  // Buffering (the video waits for data) and picture-in-picture, from the video element itself.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !remoteVideo) { setBuffering(false); return; }
    let timer: number | null = null;
    const waiting = () => { if (timer === null) timer = window.setTimeout(() => setBuffering(true), 800); };
    const playing = () => { if (timer !== null) window.clearTimeout(timer); timer = null; setBuffering(false); };
    const enterPip = () => setInPip(true);
    const leavePip = () => setInPip(false);
    video.addEventListener('waiting', waiting);
    video.addEventListener('stalled', waiting);
    video.addEventListener('playing', playing);
    video.addEventListener('timeupdate', playing);
    video.addEventListener('enterpictureinpicture', enterPip);
    video.addEventListener('leavepictureinpicture', leavePip);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      video.removeEventListener('waiting', waiting);
      video.removeEventListener('stalled', waiting);
      video.removeEventListener('playing', playing);
      video.removeEventListener('timeupdate', playing);
      video.removeEventListener('enterpictureinpicture', enterPip);
      video.removeEventListener('leavepictureinpicture', leavePip);
    };
  }, [remoteVideo]);
  const pipVideo = videoRef.current as (HTMLVideoElement & { webkitSupportsPresentationMode?: (mode: string) => boolean; webkitSetPresentationMode?: (mode: string) => void; webkitPresentationMode?: string }) | null;
  const canPip = typeof document !== 'undefined' && (Boolean(document.pictureInPictureEnabled) || Boolean(pipVideo?.webkitSupportsPresentationMode?.('picture-in-picture')));
  /** Keep watching in a small window over other apps (Android / computer: Picture-in-Picture, iPhone: Safari's own). */
  const togglePip = async () => {
    const video = pipVideo;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return; }
      if (video.requestPictureInPicture && document.pictureInPictureEnabled) { await video.requestPictureInPicture(); return; }
      if (video.webkitSetPresentationMode) video.webkitSetPresentationMode(video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
    } catch (error) {
      console.warn('[Live] Picture-in-picture unavailable', error);
      setToast('This browser cannot show the live in a small window.');
    }
  };

  // Portrait (phone): video full width, chat below. Landscape (phone): full-screen video, chat overlay.
  // Computer: 16:9 video with chat at the side.
  useEffect(() => {
    const landscapeQuery = window.matchMedia('(orientation: landscape) and (max-height: 540px)');
    const wideQuery = window.matchMedia('(min-width: 768px)');
    const update = () => {
      // A phone held upright stays upright even when the keyboard (typing a comment) makes the page wide and short.
      const sideways = landscapeQuery.matches && !(window.matchMedia('(pointer: coarse)').matches && isUprightDevice());
      const next = sideways ? 'landscape' : wideQuery.matches ? 'desktop' : 'portrait';
      const previous = layoutRef.current;
      if (next === previous) return;
      layoutRef.current = next;
      setLayout(next);
      if (next === 'landscape') {
        setChatOpen(false);
        // Like YouTube: rotating the phone sideways goes full screen (when the browser allows it).
        const element = playerRef.current as (HTMLElement & { webkitRequestFullscreen?: () => void }) | null;
        if (element && !document.fullscreenElement && element.requestFullscreen) {
          element.requestFullscreen({ navigationUI: 'hide' }).then(() => { autoFullscreenRef.current = true; }).catch(() => {});
        }
      } else {
        setChatOpen(true);
        if (previous === 'landscape' && autoFullscreenRef.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        autoFullscreenRef.current = false;
      }
    };
    update();
    landscapeQuery.addEventListener('change', update);
    wideQuery.addEventListener('change', update);
    window.addEventListener('orientationchange', update);
    screen.orientation?.addEventListener?.('change', update);
    // Some browsers skip media-query change events during quick rotations; resize always fires.
    window.addEventListener('resize', update);
    const onFullscreen = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      landscapeQuery.removeEventListener('change', update);
      wideQuery.removeEventListener('change', update);
      window.removeEventListener('orientationchange', update);
      screen.orientation?.removeEventListener?.('change', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) { await document.exitFullscreen(); return; }
      const element = playerRef.current;
      if (element?.requestFullscreen) await element.requestFullscreen({ navigationUI: 'hide' });
      else (videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.(); // iPhone
    } catch (error) { console.warn('[Live] Fullscreen unavailable', error); }
  };

  /** Rotate button: go full screen and lock landscape (Android); back to portrait on second tap. */
  const toggleRotate = async () => {
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    try {
      if (layout === 'landscape' || (document.fullscreenElement && orientation?.type?.startsWith('landscape'))) {
        orientation?.unlock?.();
        if (document.fullscreenElement) await document.exitFullscreen();
        return;
      }
      if (!document.fullscreenElement) await playerRef.current?.requestFullscreen?.({ navigationUI: 'hide' });
      await orientation?.lock?.('landscape');
    } catch {
      await toggleFullscreen(); // iPhone / desktop: no orientation lock → plain full screen
    }
  };
  // Socket helpers can change identity on every provider render; keep them in refs so the video
  // connection is NOT torn down and rebuilt each time (that caused reconnect loops / black video).
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const onLiveSignalRef = useRef(onLiveSignal);
  onLiveSignalRef.current = onLiveSignal;
  const [connectError, setConnectError] = useState('');
  // Low Data Mode: don't start the live video until the viewer taps "Tap to Join Live".
  const [videoJoined, setVideoJoined] = useState(() => !isLowDataMode());
  const pendingReactionsRef = useRef<{ emoji: string; count: number } | null>(null);
  const reactionTimerRef = useRef<number | null>(null);
  const lastReactionCountRef = useRef<number | null>(null);
  const isLiveKitStream = Boolean(currentStream?.liveKitRoom);

  // Count this viewer. LiveKit lives use per-stream presence on the live server; older socket lives use the legacy counter.
  useEffect(() => {
    if (!currentStream) return;
    if (!isLiveKitStream) {
      api.joinLive();
      return () => { api.leaveLive(); };
    }
    if (!streamId || liveEnded) return;
    const joinedId = streamId;
    // A failed join only means this view isn't counted yet; it never ends the player.
    void api.joinLiveStream(joinedId).then(result => setLiveData(prev => prev ? { ...prev, viewersCount: result.viewersCount } : prev)).catch(error => console.warn('[Live] Viewer count join failed:', (error as Error)?.message));
    const leave = () => { void api.leaveLiveStream(joinedId); };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [streamId, isLiveKitStream, liveEnded]);

  // Realtime live document: viewer count, hearts from everyone, and Live Ended.
  useEffect(() => {
    if (!currentStream || !isLiveKitStream || !streamId) return;
    lastReactionCountRef.current = null;
    const watchedId = streamId;
    return onSnapshot(doc(liveDb, 'liveStreams', watchedId), snapshot => {
      const data = snapshot.data();
      if (!snapshot.exists() || !data) return; // "ended" is decided by lives/{hostId} only
      setVotes(previous => ({ ...previous, likesCount: Number(data.likesCount || 0), dislikesCount: Number(data.dislikesCount || 0) }));
      setLiveData(prev => prev ? { ...prev, viewersCount: Number(data.viewersCount || 0), title: String(data.title || prev.title) } : prev);
      setRoom((data.room as LiveRoomState) || null);
      setLiveMeta({ features: data.features as Partial<LiveFeatures> | undefined, productIds: Array.isArray(data.productIds) ? data.productIds as string[] : [] });
      // Hearts from a phone still on the older app (it writes them into this record). Newer phones send them
      // through the Echat server: they arrive below, and saved totals (every 30 s) carry no lastReaction.
      const reactions = Number(data.reactionsCount || 0);
      const previous = lastReactionCountRef.current;
      lastReactionCountRef.current = reactions;
      const last = data.lastReaction as { emoji?: string; userId?: string; at?: number } | undefined;
      const fresh = Boolean(last?.at && Date.now() - Number(last.at) < 5000);
      if (previous !== null && reactions > previous && fresh && last?.userId !== user?.id) burstReactions(String(last?.emoji || '❤️'), Math.min(reactions - previous, 20));
    }, error => console.warn('[Live] Could not follow live status:', error.message));
  }, [streamId, isLiveKitStream, user?.id]);
  // Hearts from everyone else, straight from the Echat server (my own taps already burst on my screen).
  useEffect(() => {
    if (!chatStreamId) return;
    return onLiveStreamNews(chatStreamId, {
      reactions: items => { for (const item of items) if (item.userId !== user?.id) burstReactions(item.emoji, item.count); },
      timedOut: expiresAt => setToast(`You can comment again in ${Math.max(1, Math.ceil((expiresAt - Date.now()) / 60000))} min.`)
    });
  }, [chatStreamId, user?.id]);

  // Realtime comments (Firestore) for LiveKit lives.
  useEffect(() => {
    if (!currentStream || !isLiveKitStream || liveEnded || !chatStreamId) return;
    setComments([]);
    return listenLiveComments(chatStreamId, items => setComments(items), error => console.warn('[Live] Could not load comments:', error.message));
  }, [chatStreamId, isLiveKitStream, liveEnded]);

  useEffect(() => () => {
    if (reactionTimerRef.current) window.clearTimeout(reactionTimerRef.current);
  }, []);

  const burstReactions = (emoji: string, amount: number) => {
    for (let index = 0; index < Math.min(amount, 8); index += 1) {
      const id = `react_${Date.now()}_${index}_${Math.random()}`;
      setFloatingReactions(prev => [...prev.slice(-20), { id, emoji, left: Math.floor(Math.random() * 70) + 15 }]);
      setTimeout(() => setFloatingReactions(prev => prev.filter(r => r.id !== id)), 2500);
    }
  };

  useEffect(() => {
    if (!currentStream || !videoJoined) return;
    let cancelled = false;
    let liveKitRoom: Room | null = null;
    const liveKitAudio: HTMLAudioElement[] = [];
    let peer: RTCPeerConnection | null = null;
    if (currentStream.liveKitRoom) {
      if (liveEnded || !hostLive.loaded || !streamId || !hostLive.stream) return;
      const connectingId = streamId;
      let videoTimer: number | null = null;
      const fail = (error: unknown) => {
        if (cancelled) return;
        console.warn('[Live] Could not connect to the live video:', error);
        setConnectError(friendlyError(error, 'Could not connect to the live video.'));
        if (connectAttempt < 3) {
          setConnectState('retrying');
          window.setTimeout(() => { if (!cancelled) { setConnectAttempt(value => value + 1); setRetryNonce(value => value + 1); } }, 2000 * (connectAttempt + 1));
        } else setConnectState('failed');
      };
      const connectLiveKit = async () => {
        try {
          setConnectState(connectAttempt ? 'retrying' : 'connecting');
          console.info(`[Live] Joining room: ${roomName}, liveId: ${currentStream.hostId}, streamId: ${connectingId}, status: ${hostLive.stream?.status || 'live'}, attempt: ${connectAttempt + 1}`);
          // A FRESH viewer token (canSubscribe) for the host's CURRENT room, looked up by host on the server.
          const credentials = await api.getLiveKitViewerToken(connectingId, currentStream.hostId);
          if (cancelled) return;
          // Adaptive stream: LiveKit picks the simulcast layer for this screen (pixel density aware) and
          // the server drops to a lower layer the moment the network slows — no freezing.
          liveKitRoom = new Room({ adaptiveStream: { pixelDensity: 'screen', pauseVideoInBackground: true }, dynacast: true });
          liveKitRoom.on(RoomEvent.Reconnecting, () => setReconnecting(true));
          liveKitRoom.on(RoomEvent.Reconnected, () => setReconnecting(false));
          // LiveKit rates this phone's connection; on a weak one the adaptive stream already sends a lower quality.
          liveKitRoom.localParticipant.on(ParticipantEvent.ConnectionQualityChanged, (quality: ConnectionQuality) => setWeakNetwork(quality === ConnectionQuality.Poor));
          liveKitRoom.on(RoomEvent.TrackSubscribed, (track: any, publication: any, participant?: { identity?: string; name?: string }) => {
            // Small jitter buffer (100 ms) smooths network bumps without noticeable delay.
            try { track.setPlayoutDelay?.(0.1); } catch { /* older browsers */ }
            const identity = String(participant?.identity || '');
            if (identity.startsWith('guest-')) {
              // Multi-guest: guests share the right side of the video (split screen).
              if (track.kind === Track.Kind.Video) setGuestTiles(tiles => [...tiles.filter(tile => tile.identity !== identity), { identity, name: String(participant?.name || 'Guest'), track }]);
              else if (track.kind === Track.Kind.Audio && identity !== `guest-${userIdRef.current}`) { // never play our own voice back
                const audio = track.attach() as HTMLAudioElement;
                audio.muted = mutedRef.current; audio.volume = volumeRef.current;
                document.body.appendChild(audio); liveKitAudio.push(audio); audioElsRef.current.push(audio);
                if (!pausedRef.current) void audio.play().catch(() => {});
              }
              return;
            }
            if (track.kind === Track.Kind.Video && videoRef.current) {
              videoPubRef.current = publication;
              videoTrackRef.current = track;
              track.attach(videoRef.current);
              applyQuality(qualityPrefRef.current);
              if (videoTimer) window.clearTimeout(videoTimer);
              setConnectState('connected');
              setConnectError('');
              setRemoteVideo(new MediaStream());
            } else if (track.kind === Track.Kind.Audio) {
              const audio = track.attach() as HTMLAudioElement;
              audio.autoplay = true;
              audio.setAttribute('playsinline', '');
              audio.muted = mutedRef.current;
              audio.volume = volumeRef.current;
              document.body.appendChild(audio);
              liveKitAudio.push(audio);
              audioElsRef.current.push(audio);
              if (!pausedRef.current) void audio.play().catch(() => {});
            }
          });
          liveKitRoom.on(RoomEvent.TrackUnsubscribed, (track: any, _publication: unknown, participant?: { identity?: string }) => {
            const identity = String(participant?.identity || '');
            if (identity.startsWith('guest-')) {
              if (track.kind === Track.Kind.Video) setGuestTiles(tiles => tiles.filter(tile => tile.identity !== identity));
              else track.detach().forEach((element: HTMLElement) => element.remove());
              return;
            }
            track.detach().forEach((element: HTMLElement) => element.remove());
            if (track.kind === Track.Kind.Video) setRemoteVideo(null);
          });
          // Dropped (network, room restart): reconnect instead of ending.
          liveKitRoom.on(RoomEvent.Disconnected, () => { setReconnecting(false); setRemoteVideo(null); if (!cancelled) fail(new Error('The live video connection dropped.')); });
          await liveKitRoom.connect(credentials.url, credentials.token);
          if (cancelled) return;
          // Connected: the host's tracks may take a few seconds (OBS keyframe / transcoding). Never "ended".
          videoTimer = window.setTimeout(() => { if (!cancelled) setConnectState(state => state === 'connected' ? state : 'waiting-video'); }, 15_000);
        } catch (error) {
          fail(error);
        }
      };
      void connectLiveKit();
      return () => {
        cancelled = true;
        if (videoTimer) window.clearTimeout(videoTimer);
        liveKitRoom?.disconnect();
        liveKitAudio.forEach(audio => { audio.pause(); audio.remove(); });
        audioElsRef.current = audioElsRef.current.filter(audio => !liveKitAudio.includes(audio));
        setRemoteVideo(null);
        setGuestTiles([]);
        setWeakNetwork(false);
      };
    }
    void api.getCallIceConfig().catch(() => liveRtcConfig).then(iceConfig => {
      if (cancelled) return;
      peer = new RTCPeerConnection(iceConfig);
      peerRef.current = peer;
      peer.ontrack = event => {
        const incoming = event.streams[0] || new MediaStream([event.track]);
        setRemoteVideo(incoming);
        if (videoRef.current) videoRef.current.srcObject = incoming;
      };
      peer.onicecandidate = event => {
        if (event.candidate) socketRef.current.emit('live:signal', {
          targetUserId: currentStream.hostId,
          streamId: currentStream.id,
          signal: { type: 'candidate', candidate: event.candidate }
        });
      };
      socketRef.current.emit('live:signal', { targetUserId: currentStream.hostId, streamId: currentStream.id, signal: { type: 'watch' } });
    });
    const unsubscribeSignal = onLiveSignalRef.current(async message => {
      if (message.streamId !== currentStream.id || message.fromUserId !== currentStream.hostId) return;
      const activePeer = peer;
      if (!activePeer) return;
      try {
        const signal = message.signal;
        if (signal.type === 'offer' && signal.description) {
          await activePeer.setRemoteDescription(new RTCSessionDescription(signal.description));
          while (queuedCandidatesRef.current.length) {
            const candidate = queuedCandidatesRef.current.shift();
            if (candidate) await activePeer.addIceCandidate(new RTCIceCandidate(candidate));
          }
          const answer = await activePeer.createAnswer();
          await activePeer.setLocalDescription(answer);
          socketRef.current.emit('live:signal', { targetUserId: currentStream.hostId, streamId: currentStream.id, signal: { type: 'answer', description: activePeer.localDescription } });
        } else if (signal.type === 'candidate' && signal.candidate) {
          if (activePeer.remoteDescription) await activePeer.addIceCandidate(new RTCIceCandidate(signal.candidate));
          else queuedCandidatesRef.current.push(signal.candidate);
        }
      } catch (error) {
        console.warn('Could not connect to live video:', error);
      }
    });
    return () => {
      unsubscribeSignal();
      cancelled = true;
      peer?.close();
      peerRef.current = null;
      queuedCandidatesRef.current = [];
      setRemoteVideo(null);
    };
  }, [currentStream?.id, currentStream?.hostId, streamId, roomName, hostLive.loaded, Boolean(hostLive.stream), liveEnded, videoJoined, retryNonce]);

  // Socket listeners for real-time live events
  useEffect(() => {
    if (!currentStream) return;
    const unsubComment = onLiveComment((comment) => {
      if (currentStream.liveKitRoom) return; // LiveKit lives: shared chat list (socket + 2 s refresh)
      setComments(prev => prev.some(item => item.id === comment.id) ? prev : [...prev.slice(-50), comment]);
    });

    const unsubReaction = onLiveReaction((data) => {
      const emoji = data?.emoji || '❤️';
      const id = 'react_' + Math.random();
      setFloatingReactions(prev => [
        ...prev.slice(-20),
        { id, emoji, left: Math.floor(Math.random() * 70) + 15 }
      ]);
      setTimeout(() => {
        setFloatingReactions(prev => prev.filter(r => r.id !== id));
      }, 2500);
    });

    const unsubViewers = onLiveViewersUpdated((count) => {
      // Older socket lives only: a LiveKit live's count comes from its record (the server's presence count).
      if (currentStream.liveKitRoom) return;
      setLiveData(prev => ({ ...prev, viewersCount: count }));
    });

    // Legacy socket lives end via the socket event; LiveKit lives end via their Firestore document.
    const unsubEnded = onLiveStopped(() => {
      if (!currentStream.liveKitRoom) setLegacyEnded(true);
    });

    return () => {
      unsubComment();
      unsubReaction();
      unsubViewers();
      unsubEnded();
    };
  }, [currentStream?.id, onLiveComment, onLiveReaction, onLiveViewersUpdated, onLiveStopped]);

  useEffect(() => currentStream ? onLiveCaption(data => { if (data.streamId === streamId || data.streamId === currentStream.id) setLiveCaption(data.text); }) : undefined, [onLiveCaption, currentStream?.id, streamId]);

  // ---- YouTube-style player chrome: volume / pause (LiveKit plays audio in its own elements),
  // auto-hiding controls, comments sheet, description, likes, subscribe, save. ----
  const audioElsRef = useRef<HTMLAudioElement[]>([]);
  const [volume, setVolume] = useState(1);
  const [paused, setPaused] = useState(false);
  const mutedRef = useRef(isMuted); mutedRef.current = isMuted;
  const volumeRef = useRef(volume); volumeRef.current = volume;
  const pausedRef = useRef(paused); pausedRef.current = paused;
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsTimerRef = useRef<number | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  /** Phones: title, channel, like / dislike, save, Q&A, shop, poll (the video stays full screen behind). */
  const [infoOpen, setInfoOpen] = useState(false);
  const [votes, setVotes] = useState({ myVote: 0, likesCount: 0, dislikesCount: 0 });
  const [following, setFollowing] = useState(false);
  const [followerCount, setFollowerCount] = useState(0);
  const [saved, setSaved] = useState(false);
  const [toast, setToast] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const lastTapRef = useRef(0);

  useEffect(() => {
    for (const audio of audioElsRef.current) {
      audio.muted = isMuted;
      audio.volume = volume;
      if (paused) audio.pause(); else void audio.play().catch(() => {});
    }
    const video = videoRef.current;
    if (video) {
      video.volume = volume; // older socket lives carry their sound in the video element
      if (paused) video.pause(); else void video.play().catch(() => {});
    }
  }, [isMuted, volume, paused]);

  /** Show the controls; they hide again after 3 s (not while paused or a menu is open). */
  const showControls = () => {
    setControlsVisible(true);
    if (controlsTimerRef.current) window.clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = window.setTimeout(() => setControlsVisible(false), 3000);
  };
  useEffect(() => { showControls(); return () => { if (controlsTimerRef.current) window.clearTimeout(controlsTimerRef.current); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const controlsShown = controlsVisible || paused || qualityMenuOpen || !remoteVideo;

  useEffect(() => {
    const hostId = currentStream?.hostId;
    if (!hostId) return;
    const stopCount = listenFollowerCount(hostId, setFollowerCount);
    const stopFollowing = user?.id && user.id !== hostId ? listenFollowingState(user.id, hostId, setFollowing) : () => {};
    try { setSaved((JSON.parse(localStorage.getItem('echat:savedLives') || '[]') as string[]).includes(hostId)); } catch { /* private mode */ }
    return () => { stopCount(); stopFollowing(); };
  }, [currentStream?.hostId, user?.id]);

  useEffect(() => {
    if (!streamId || !currentStream?.liveKitRoom || !user) return;
    void api.voteLive(streamId).then(setVotes).catch(() => {});
  }, [streamId, currentStream?.liveKitRoom, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 2200); return () => window.clearTimeout(timer); }, [toast]);

  // Scroll to latest comment
  useEffect(() => {
    commentsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [comments, commentsOpen]);

  // ---- Multi-guest: stop our camera when we leave, the host removes us, or the player closes ----
  const stopGuestMedia = () => {
    guestRoomRef.current?.disconnect();
    guestRoomRef.current = null;
    guestMediaRef.current?.getTracks().forEach(track => track.stop());
    guestMediaRef.current = null;
    setIsGuest(false);
  };
  const products = useLiveProducts(liveMeta.features?.shopping ? liveMeta.productIds : []);
  const removedAsGuest = isGuest && Boolean(room) && !(room?.guests || []).some(guest => guest.uid === user?.id);
  useEffect(() => { if (removedAsGuest) { stopGuestMedia(); setToast('You left the live stage'); } }, [removedAsGuest]);
  const streamIdRef = useRef(streamId); streamIdRef.current = streamId;
  useEffect(() => () => {
    if (guestRoomRef.current) void api.liveRoomAction(streamIdRef.current, 'guest-leave').catch(() => {});
    stopGuestMedia();
  }, []);

  if (!currentStream) return null;

  const isModerator = user?.id === currentStream.hostId || Boolean(user?.id && room?.cohosts?.includes(user.id));
  const features = { superChat: liveMeta.features?.superChat !== false, superStickers: liveMeta.features?.superStickers !== false, gifts: liveMeta.features?.gifts !== false, pollsQa: liveMeta.features?.pollsQa !== false, shopping: Boolean(liveMeta.features?.shopping && liveMeta.productIds?.length) };
  const chatLocked = Boolean(room?.subscribersOnly) && !isModerator && !following;
  const blockedWords = room?.blockedWords || [];
  // The host's blocked words hide a message for everyone except the person who wrote it.
  // The server already keeps filtered comments from everyone else; moderators see them (marked), others never do.
  const visibleComments = blockedWords.length && !isModerator ? comments.filter(c => c.userId === user?.id || !blockedWords.some(word => c.text.toLowerCase().includes(word))) : comments;
  /** What I may do here as host / moderator (the server checks it again). */
  const can = (perm: LiveModPerm) => Boolean(user?.id) && liveModCan({ userIds: [user!.id], hostId: currentStream.hostId, cohosts: room?.cohosts, modPerms: room?.modPerms }, perm);
  const slowWait = isModerator || nextSendAt <= now ? 0 : Math.max(0, Math.ceil((nextSendAt - Date.now()) / 1000));

  const handleSendComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentInput.trim() || !user) return;
    if (!chatStreamId) { setToast('Still connecting to the live. Try again in a moment.'); return; } // text stays in the box
    if (slowWait > 0) { setToast(`Slow mode: wait ${slowWait}s`); return; }
    if (chatLocked) { setToast('Only subscribers can chat in this live'); return; }
    if (room?.emojiOnly && !isModerator && /[\p{L}\p{N}]/u.test(commentInput)) { setToast('Emoji-only chat: send emojis only'); return; }
    try {
      await addLiveComment(chatStreamId, {
        userId: user.id, userName: user.name, userAvatar: shareableAvatar(user.avatar), text: commentInput.trim().slice(0, 500), createdAt: Date.now(),
        ...(replyTo ? { replyTo: { id: replyTo.id, userName: replyTo.userName, text: replyTo.text.slice(0, 80) } } : {})
      });
      setCommentInput('');
      setReplyTo(null);
      if (room?.slowMode) setNextSendAt(Date.now() + room.slowMode * 1000);
    } catch (err) {
      // Text stays in the box so they can try again.
      setToast(friendlyError(err, 'Could not send your comment. Please try again.'));
    }
  };
  const askQuestion = async (text: string) => {
    if (!user) throw new Error('Sign in to ask a question');
    await addLiveComment(chatStreamId, { userId: user.id, userName: user.name, userAvatar: shareableAvatar(user.avatar), text: text.slice(0, 200), createdAt: Date.now(), kind: 'question' });
  };
  const roomAction = (action: string, data: Record<string, unknown> = {}, done = '') =>
    void api.liveRoomAction(streamId, action, data).then(() => { if (done) setToast(done); }).catch(error => setToast(friendlyError(error, 'Could not update the live')));
  const openPay = (tab: 'superchat' | 'sticker' | 'gift') => { if (!user) { setToast('Sign in to send'); return; } setPayTab(tab); setSheet('pay'); };
  const goTopUp = () => {
    window.history.pushState({ echatApp: true, tab: 'wallet' }, '', '/wallet');
    window.dispatchEvent(new Event('echat:navigate'));
    onClose();
  };
  const buyProduct = async (productId: string) => {
    if (!user) { setToast('Sign in to buy'); return; }
    try {
      const listing = await getV2Listing(productId);
      if (!listing) { setToast('This item was removed'); return; }
      if (listing.sellerId === user.id) { setToast('This is your own item'); return; }
      setSheet(null);
      setMarketChat({ listing, seller: { id: listing.sellerId, name: listing.sellerName, avatar: listing.sellerAvatar, isVerified: listing.sellerVerified } as User, minimized: false });
    } catch { setToast('Could not open this item'); }
  };
  const joinAsGuest = async () => {
    setGuestBusy(true);
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: { echoCancellation: true, noiseSuppression: true } });
      guestMediaRef.current = media;
      const credentials = await api.liveRoomAction<{ url: string; token: string }>(streamId, 'guest-join');
      const stage = new Room({ dynacast: true });
      stage.on(RoomEvent.Disconnected, () => { if (guestRoomRef.current === stage) { stopGuestMedia(); } });
      await stage.connect(credentials.url, credentials.token, { autoSubscribe: false });
      for (const track of media.getTracks()) {
        await stage.localParticipant.publishTrack(track, { source: track.kind === 'audio' ? Track.Source.Microphone : Track.Source.Camera, simulcast: track.kind === 'video' });
      }
      guestRoomRef.current = stage;
      setIsGuest(true);
      setToast('You are on the live');
    } catch (error) {
      guestMediaRef.current?.getTracks().forEach(track => track.stop());
      guestMediaRef.current = null;
      const message = error instanceof DOMException ? 'Allow camera and microphone to join the live.' : friendlyError(error, 'Could not join the live');
      setToast(message);
      void api.liveRoomAction(streamId, 'guest-leave').catch(() => {});
    } finally { setGuestBusy(false); }
  };
  const leaveStage = () => { stopGuestMedia(); void api.liveRoomAction(streamId, 'guest-leave').catch(() => {}); setToast('You left the live stage'); };
  const myInvite = user && !isGuest ? room?.invites?.find(invite => invite.uid === user.id && invite.at > declinedInviteAt && now - invite.at < 5 * 60_000) : undefined;
  // @mention suggestions: people who chatted recently.
  const mentionQuery = /(?:^|\s)@([\p{L}\p{N}_.]{0,20})$/u.exec(commentInput)?.[1];
  const mentionPeople = mentionQuery === undefined ? [] : [...new Map(comments.slice(-60).filter(c => c.userId !== user?.id).map(c => [c.userId, c.userName])).values()].filter(name => name.toLowerCase().startsWith(mentionQuery.toLowerCase())).slice(0, 4);
  const insertMention = (name: string) => setCommentInput(value => value.replace(/@([\p{L}\p{N}_.]{0,20})$/u, `@${name} `));

  const moderateComment = async (comment: LiveComment, action: 'delete' | 'timeout' | 'block') => {
    try {
      if (action === 'delete') await deleteLiveComment(chatStreamId, comment.id);
      if (action === 'timeout' && user) await timeoutLiveUser(chatStreamId, user.id, comment.userId, 10);
      if (action === 'block' && user) { await blockLiveViewer(chatStreamId, comment.userId); setToast(`${comment.userName} is blocked`); }
      setCommentMenuId(null);
    } catch (error) { setModerationProblem(friendlyError(error, 'Could not moderate this comment.')); }
  };

  const handleSendReaction = (emoji: string) => {
    // Show immediate client-side burst
    const id = 'react_' + Math.random();
    setFloatingReactions(prev => [
      ...prev.slice(-20),
      { id, emoji, left: Math.floor(Math.random() * 70) + 15 }
    ]);
    setTimeout(() => {
      setFloatingReactions(prev => prev.filter(r => r.id !== id));
    }, 2500);

    if (!currentStream.liveKitRoom) { api.sendLiveReaction(emoji); return; }
    // Batch rapid taps into one request (max 20 per batch).
    const pending = pendingReactionsRef.current;
    pendingReactionsRef.current = pending && pending.emoji === emoji ? { emoji, count: Math.min(pending.count + 1, 20) } : { emoji, count: 1 };
    if (pending && pending.emoji !== emoji) void api.sendLiveStreamReaction(streamId, pending.emoji, pending.count).catch(() => {});
    if (reactionTimerRef.current) return;
    reactionTimerRef.current = window.setTimeout(() => {
      reactionTimerRef.current = null;
      const batch = pendingReactionsRef.current;
      pendingReactionsRef.current = null;
      if (batch) void api.sendLiveStreamReaction(streamId, batch.emoji, batch.count).catch(() => {});
    }, 1200);
  };

  const startedAt = hostLive.stream?.startedAt || liveData?.startedAt || 0;
  const liveFor = (() => {
    if (!startedAt) return '';
    const minutes = Math.max(0, Math.floor((now - startedAt) / 60000));
    return minutes < 1 ? 'Started just now' : minutes < 60 ? `Started ${minutes} min ago` : `Started ${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
  })();
  const compact = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(n);
  const viewers = liveData?.viewersCount ?? 0;
  const handle = `@${(hostName || 'echat').toLowerCase().replace(/[^a-z0-9]+/g, '')}`;
  const isHost = user?.id === currentStream.hostId;
  const latestComment = visibleComments[visibleComments.length - 1];

  const vote = async (value: 1 | -1) => {
    if (!user) { setToast('Sign in to like this live'); return; }
    if (!currentStream.liveKitRoom) { handleSendReaction('👍'); return; }
    const next = votes.myVote === value ? 0 : value;
    // Optimistic: counts move at once; the server's real-time count follows.
    setVotes(previous => ({
      myVote: next,
      likesCount: Math.max(0, previous.likesCount + (next === 1 ? 1 : 0) - (previous.myVote === 1 ? 1 : 0)),
      dislikesCount: Math.max(0, previous.dislikesCount + (next === -1 ? 1 : 0) - (previous.myVote === -1 ? 1 : 0))
    }));
    try { setVotes(await api.voteLive(streamId, next)); } catch (error) { setToast(friendlyError(error, 'Could not update your like')); }
  };
  const toggleFollow = async () => {
    if (!user) { setToast('Sign in to subscribe'); return; }
    try {
      if (following) { await unfollowCreator(user.id, currentStream.hostId); setFollowing(false); setToast(`Unsubscribed from ${hostName}`); }
      else { await followCreator(user.id, currentStream.hostId); setFollowing(true); setToast(`Subscribed to ${hostName}`); }
    } catch (error) { setToast(friendlyError(error, 'Could not update your subscription')); }
  };
  const share = async () => {
    const url = `${window.location.origin}/live/${encodeURIComponent(currentStream.hostId)}`;
    try {
      if (navigator.share) await navigator.share({ title: liveData?.title || `${hostName} is live on Echat`, url });
      else { await navigator.clipboard.writeText(url); setToast('Link copied'); }
      if (streamId) void api.liveRoomAction(streamId, 'share').catch(() => {});
    } catch { /* share sheet closed */ }
  };
  const toggleSave = () => {
    try {
      const list = new Set(JSON.parse(localStorage.getItem('echat:savedLives') || '[]') as string[]);
      if (list.has(currentStream.hostId)) list.delete(currentStream.hostId); else list.add(currentStream.hostId);
      localStorage.setItem('echat:savedLives', JSON.stringify([...list]));
      setSaved(list.has(currentStream.hostId));
      setToast(list.has(currentStream.hostId) ? 'Saved' : 'Removed from saved');
    } catch { setToast('Could not save on this device'); }
  };
  /** Tap = show/hide controls; double tap = ❤️ (like Instagram / YouTube Shorts). */
  const onVideoTap = () => {
    const nowTap = Date.now();
    if (nowTap - lastTapRef.current < 300) handleSendReaction('❤️');
    lastTapRef.current = nowTap;
    if (controlsVisible && remoteVideo) { setControlsVisible(false); if (controlsTimerRef.current) window.clearTimeout(controlsTimerRef.current); }
    else showControls();
  };

  const menuItem = 'flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold text-white hover:bg-white/10';
  // The host and moderators see only what they may do; the host and other moderators can't be timed out or blocked by a moderator.
  const moderatorMenu = (c: LiveComment) => {
    const mine = c.userId === user?.id;
    const protectedPerson = c.userId === currentStream.hostId || (!isHost && Boolean(room?.cohosts?.includes(c.userId)));
    const items = [
      c.kind !== 'question' && !isPaid(c, room) && !c.held && can('pin') && <button key="pin" type="button" data-testid="live-mod-pin" onClick={() => { setCommentMenuId(null); roomAction('pin', { commentId: c.id }, 'Message pinned'); }} className={menuItem}><Pin size={14}/>Pin message</button>,
      (mine || can('delete')) && <button key="delete" type="button" data-testid="live-mod-delete" onClick={() => { setCommentMenuId(null); void moderateComment(c, 'delete'); }} className={menuItem}><Trash2 size={14}/>Delete message</button>,
      !mine && !protectedPerson && can('timeout') && <button key="timeout" type="button" data-testid="live-mod-timeout" onClick={() => void moderateComment(c, 'timeout')} className={menuItem}><Clock size={14}/>Time out 10 minutes</button>,
      !mine && !protectedPerson && can('block') && <button key="block" type="button" data-testid="live-mod-block" onClick={() => void moderateComment(c, 'block')} className={`${menuItem} text-rose-300`}><Ban size={14}/>Block user</button>,
      !mine && <button key="report" type="button" data-testid="live-comment-report" onClick={() => { setCommentMenuId(null); setReportComment(c); }} className={menuItem}><Flag size={14}/>Report comment</button>
    ].filter(Boolean);
    return (
      <>
        <button type="button" aria-label="Moderate chat message" data-testid="live-mod-menu" onClick={() => setCommentMenuId(id => id === c.id ? null : c.id)} className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10"><MoreVertical size={15}/></button>
        {commentMenuId === c.id && <div className="absolute right-2 top-8 z-20 w-52 rounded-lg border border-neutral-700 bg-neutral-900 p-1.5 shadow-xl">{items}</div>}
      </>
    );
  };
  const reportButton = (c: LiveComment) => <button type="button" onClick={() => setReportComment(c)} aria-label={`Report ${c.userName}'s comment`} data-testid="live-comment-report" className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10"><Flag size={14}/></button>;
  const chatList = (
    <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
      {visibleComments.length === 0 && <p className="py-6 text-center text-sm text-neutral-400">No comments yet. Say hi 👋</p>}
      {visibleComments.map(c => (
        <div key={c.id} className="relative animate-in fade-in slide-in-from-bottom-1 duration-200">
          <ChatLine comment={c} paid={isPaid(c, room)}
            onReply={user && !isPaid(c, room) ? () => setReplyTo(c) : undefined}
            hostId={currentStream.hostId}
            modIds={room?.cohosts}
            actions={isModerator ? moderatorMenu(c) : c.userId === user?.id ? (c.pending ? null : <button type="button" onClick={() => void moderateComment(c, 'delete')} aria-label="Delete my comment" className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-neutral-400 hover:bg-white/10"><Trash2 size={14}/></button>) : <>{user && reportButton(c)}<LiveUserActions targetUserId={c.userId} targetName={c.userName} streamId={streamId} compact actionsOnly onBlocked={() => setComments(items => items.filter(item => item.userId !== c.userId))}/></>} />
        </div>
      ))}
      <div ref={commentsEndRef} />
    </div>
  );
  const chatTop = (
    <>
      <SuperChatTicker comments={comments} room={room} now={now} />
      <PinnedBar room={room} canModerate={isModerator} onUnpin={() => roomAction('unpin')} />
      {room?.poll && layout !== 'portrait' && <div className="border-b border-white/10 p-3"><PollCard room={room} streamId={streamId} canModerate={isModerator} signedIn={Boolean(user)} onMessage={setToast} /></div>}
    </>
  );
  const chatInput = (
    <div className="border-t border-white/10">
      {replyTo && <div className="flex items-center gap-2 px-3 pt-2 text-xs text-neutral-300"><span className="min-w-0 flex-1 truncate">Replying to <b>{replyTo.userName}</b>: {replyTo.text}</span><button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply" className="grid h-6 w-6 place-items-center rounded-full hover:bg-white/10"><X size={13}/></button></div>}
      {mentionPeople.length > 0 && <div className="flex gap-1.5 overflow-x-auto px-3 pt-2">{mentionPeople.map(name => <button key={name} type="button" onClick={() => insertMention(name)} className="h-7 shrink-0 rounded-full bg-white/10 px-3 text-xs font-semibold text-white hover:bg-white/20">@{name}</button>)}</div>}
      <div className="flex gap-1 overflow-x-auto px-3 pt-2 [scrollbar-width:none]" aria-label="Emojis">
        {['😂', '🔥', '👏', '💚', '🙏', '😍', '🇸🇱', '👍'].map(emoji => <button key={emoji} type="button" onClick={() => setCommentInput(value => (value + emoji).slice(0, 500))} aria-label={`Add ${emoji}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-lg hover:bg-white/10">{emoji}</button>)}
      </div>
      <form onSubmit={handleSendComment} className="flex items-center gap-2 p-3">
        <UserAvatar src={user?.avatar} name={user?.name || 'You'} size={32} />
        <input type="text" value={commentInput} onChange={e => setCommentInput(e.target.value)} placeholder={chatLocked ? 'Only subscribers can chat · Subscribe to chat' : room?.emojiOnly ? 'Emoji-only chat' : slowWait ? `Slow mode · wait ${slowWait}s` : room?.slowMode ? `Slow mode on (${room.slowMode}s) · Chat…` : 'Add a comment...'}
          disabled={chatLocked} aria-label="Add a comment" maxLength={500}
          className="min-w-0 flex-1 rounded-full bg-white/10 px-4 py-2.5 text-sm text-white placeholder:text-neutral-400 outline-none focus:bg-white/15" />
        {features.superChat && !isHost && <button type="button" onClick={() => openPay('superchat')} aria-label="Super Chat" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/10 text-white hover:bg-white/20"><CircleDollarSign size={18} /></button>}
        <button type="submit" aria-label="Send comment" disabled={!commentInput.trim() || slowWait > 0} className="ec-btn-blue grid h-10 w-10 shrink-0 place-items-center rounded-full disabled:opacity-40"><Send size={16} /></button>
      </form>
    </div>
  );
  const clock = (() => {
    if (!startedAt) return '';
    const total = Math.max(0, Math.floor((now - startedAt) / 1000));
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  })();
  const hostVerified = Boolean((liveData as { isVerified?: boolean } | null)?.isVerified || liveData?.isHostVerified);

  // Phones: an upright video on an upright phone fills the screen (only the sides trimmed, at most 25%: the
  // head and feet stay); a sideways video, or a computer, shows the whole picture.
  const viewerFit = layout === 'desktop' || guestTiles.length ? 'contain' : fitFor(videoAspect, paneSize.width, paneSize.height);
  const railItem = (ariaLabel: string, icon: React.ReactNode, onClick: () => void, options: { label: string; pressed?: boolean }) => (
    <button type="button" onClick={onClick} aria-label={ariaLabel} aria-pressed={options.pressed} className="flex w-14 flex-col items-center gap-1 text-[11px] font-semibold text-white">
      <span className="grid h-11 w-11 place-items-center rounded-full bg-black/45">{icon}</span>
      <span className="drop-shadow">{options.label}</span>
    </button>
  );

  return (
    <div ref={playerRef} data-layout={layout} data-live-id={chatStreamId} className="fixed inset-0 z-50 bg-[#0f0f0f] text-white animate-in fade-in duration-200">
      {liveEnded && (
        <div role="status" className="absolute inset-0 z-[70] grid place-items-center bg-black/90 p-6 text-center text-white">
          <div className="max-w-sm">
            <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-full bg-neutral-800"><Radio size={28} className="text-rose-500"/></div>
            <h2 className="text-2xl font-black">Live Ended</h2>
            <p className="mt-2 text-sm text-neutral-300">{hostName || 'The host'} has ended this live video. Thanks for watching!</p>
            <button type="button" onClick={onClose} className="mt-5 min-h-12 w-full rounded-xl bg-rose-600 px-4 font-extrabold text-white">Close</button>
          </div>
        </div>
      )}
      {toast && <div role="status" className="absolute bottom-6 left-1/2 z-[80] -translate-x-1/2 rounded-md bg-white px-4 py-2 text-sm font-semibold text-neutral-900">{toast}</div>}

      <div className={layout === 'desktop' ? 'flex h-full w-full' : 'relative h-full w-full'}>
        {/* Phones: the video fills the screen (upright or sideways). Computers: video + title + channel row, chat at the side */}
        <div className={layout === 'desktop' ? 'min-w-0 flex-1 overflow-y-auto p-6' : 'h-full w-full'}>

          {/* ===== VIDEO ===== */}
          <div ref={paneRef} data-testid="live-video-pane" data-fit={viewerFit} onClick={onVideoTap} onMouseMove={layout === 'desktop' ? showControls : undefined}
            className={`@container relative select-none overflow-hidden bg-black ${layout === 'desktop' ? 'w-full rounded-lg' : 'h-full w-full'}`}
            style={layout === 'desktop' ? (guestTiles.length ? { aspectRatio: '16 / 9' } : videoBoxStyle(videoAspect, '75vh')) : undefined}>
            {/* The box takes the host's video shape (upright phone 9:16, sideways 16:9): the whole picture fills it,
                never cropped (the face stays whole), never stretched. Phone turned sideways: as big as the screen allows. */}
            {/* A picture that doesn't fill the phone (upright live, phone sideways; 16:9 on a longer phone): the same
                video blurred behind it instead of black bars. The real picture stays whole and centred. */}
            <BlurFill source={videoRef} active={Boolean(remoteVideo) && viewerFit === 'contain' && layout !== 'desktop' && !guestTiles.length && qualityPref !== 'audio'} />
            <video ref={videoRef} autoPlay playsInline muted={currentStream.liveKitRoom ? true : isMuted} data-testid="live-viewer-video" className={`absolute h-full ${guestTiles.length ? 'inset-y-0 left-0 w-1/2 object-cover' : `inset-0 w-full ${viewerFit === 'cover' ? 'object-cover' : 'object-contain'}`} ${remoteVideo ? 'block' : 'hidden'}`} />
            {remoteVideo && <GuestTiles tiles={guestTiles} />}
            {remoteVideo && qualityPref === 'audio' && <div className="absolute inset-0 grid place-items-center bg-neutral-950 text-center"><div><UserAvatar src={hostAvatar} name={hostName} size={64} className="mx-auto block ring-4 ring-rose-500/70" /><p className="mt-2 text-sm font-bold">🎧 Audio only</p></div></div>}
            {showCaptions && liveCaption && <div className={`absolute bottom-16 left-1/2 z-30 line-clamp-2 max-w-[85%] -translate-x-1/2 rounded bg-black/80 px-3 py-1.5 text-center font-semibold ${captionSize === 'sm' ? 'text-sm' : captionSize === 'lg' ? 'text-xl' : 'text-base'}`}>{liveCaption}</div>}

            {!remoteVideo && <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center">
              <UserAvatar src={hostAvatar} name={hostName} size={56} className="ring-4 ring-rose-500/80" />
              <p className="mt-2 text-xs font-bold uppercase tracking-wider text-rose-400">
                {!videoJoined ? 'Low Data Mode is ON'
                  : offline ? 'No internet connection'
                  : hostLive.stale ? 'Reconnecting to the host…'
                  : connectState === 'retrying' ? `Retrying… (${Math.min(connectAttempt + 1, 3)}/3)`
                  : connectState === 'failed' ? 'Could not load the live video'
                  : connectState === 'waiting-video' ? "Waiting for the host's video…"
                  : 'Connecting to live video…'}
              </p>
              {videoJoined && connectState !== 'failed' && <span aria-hidden="true" className="mt-2 h-5 w-5 animate-spin rounded-full border-2 border-rose-500 border-t-transparent" />}
              {videoJoined && (connectState === 'failed' || connectState === 'waiting-video') && <button type="button" onClick={event => { event.stopPropagation(); retryNow(); }} className="mt-3 min-h-10 rounded-full bg-rose-600 px-5 text-sm font-extrabold">Tap to Retry</button>}
              {!videoJoined && <button type="button" onClick={event => { event.stopPropagation(); setVideoJoined(true); }} className="mt-3 min-h-11 rounded-full bg-rose-600 px-5 text-sm font-extrabold">Tap to Join Live</button>}
              {connectError && connectState === 'failed' && <p role="alert" className="mt-1 max-w-sm text-xs text-rose-200">{connectError}</p>}
              {videoJoined && connectState === 'failed' && <p className="mt-1 text-[11px] text-neutral-400">{offline ? 'It joins again as soon as you are back online.' : 'Trying again automatically…'}</p>}
            </div>}
            {remoteVideo && (hostLive.stale || reconnecting) && <div role="status" className="absolute left-1/2 top-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-xs font-bold"><span className="h-3 w-3 animate-spin rounded-full border-2 border-rose-500 border-t-transparent" />Reconnecting to the host…</div>}
            {remoteVideo && buffering && !hostLive.stale && !reconnecting && !paused && <div data-testid="live-buffering" role="status" className="absolute left-1/2 top-1/2 z-30 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-xs font-bold"><span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" />Buffering…</div>}
            {(offline || (weakNetwork && remoteVideo && !reconnecting)) && <div data-testid={offline ? 'live-viewer-offline' : 'live-net-weak'} role="status" className="absolute left-1/2 top-11 z-30 flex max-w-[90%] -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/75 px-3 py-1 text-[11px] font-bold">
              <WifiOff size={13} aria-hidden="true" />{offline ? 'No internet. The live continues when you are back online.' : 'Weak connection — playing a lower quality'}
            </div>}

            {/* Floating hearts from everyone */}
            <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
              {floatingReactions.map(r => <span key={r.id} data-testid="live-floating-reaction" className="absolute bottom-14 text-3xl animate-bounce" style={{ left: `${r.left}%` }}>{r.emoji}</span>)}
            </div>

            <GiftLayer comments={comments} room={room} />
            <QuestionOverlay room={room} />
            {!isHost && layout !== 'portrait' && <ProductPopup room={room} onBuy={id => void buyProduct(id)} />}

            {/* Top bar (always shown): host, Subscribe, LIVE, viewers, how long it has been live */}
            <div className="absolute left-2 right-12 z-30 flex min-w-0 items-center gap-1.5" style={{ top: 'max(0.5rem, env(safe-area-inset-top))' }} onClick={event => event.stopPropagation()}>
              <UserAvatar src={hostAvatar} name={hostName} size={28} className="shrink-0 ring-2 ring-white/60" />
              <span className="hidden min-w-0 items-center gap-1 rounded bg-black/50 px-1.5 py-0.5 text-xs font-bold @min-[380px]:flex"><span className="truncate">{hostName}</span>{hostVerified && <VerifiedBadge size={12} />}</span>
              {!isHost && <button type="button" onClick={() => void toggleFollow()} aria-pressed={following} className={`h-6 shrink-0 rounded-full px-2.5 text-[11px] font-bold ${following ? 'bg-white/25 text-white' : 'bg-white text-neutral-900'}`}>{following ? 'Subscribed' : 'Subscribe'}</button>}
              <span className="flex shrink-0 items-center gap-1 rounded bg-[#E41E3F] px-1.5 py-0.5 text-[11px] font-black uppercase"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />Live</span>
              <span className="flex shrink-0 items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-bold" aria-label={`${viewers} watching`}><Users size={11} />{compact(viewers)}</span>
              {clock && <span className="hidden shrink-0 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[11px] font-bold @min-[300px]:block" aria-label="Live for">{clock}</span>}
            </div>

            {/* New comments float over the video (Facebook / TikTok Live style), 5 s each */}
            {layout === 'portrait'
              ? <LiveCommentOverlay comments={visibleComments} hostId={currentStream.hostId} max={5} className="bottom-[calc(4.25rem+env(safe-area-inset-bottom))]" />
              : !(layout === 'landscape' && commentsOpen) && <LiveFloatingComments comments={visibleComments} hostId={currentStream.hostId} max={5} />}
            {layout === 'portrait' && room?.pinned && <div className="absolute inset-x-3 z-30 overflow-hidden rounded-lg bg-black/60" style={{ top: 'calc(max(0.5rem, env(safe-area-inset-top)) + 2.5rem)' }} onClick={event => event.stopPropagation()}><PinnedBar room={room} canModerate={isModerator} onUnpin={() => roomAction('unpin')} /></div>}

            {/* ===== CONTROLS (auto-hide after 3 s, tap to show) ===== */}
            <div className={`absolute inset-0 z-30 transition-opacity duration-300 ${controlsShown ? 'opacity-100' : 'pointer-events-none opacity-0'}`}>
              <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/70 to-transparent" />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/75 to-transparent" />
              {layout !== 'portrait' && <button type="button" onClick={event => { event.stopPropagation(); onClose(); }} aria-label="Close live" className="absolute right-2 top-2 grid h-10 w-10 place-items-center rounded-full bg-black/40 hover:bg-black/60"><X size={20} /></button>}
              <div className={`absolute inset-x-0 px-3 ${layout === 'portrait' ? '' : 'bottom-0 pb-2'}`} style={layout === 'portrait' ? { top: `calc(max(0.5rem, env(safe-area-inset-top)) + ${room?.pinned ? '6.5rem' : '2.5rem'})` } : undefined} onClick={event => event.stopPropagation()}>
                <div className="mb-1.5 h-1 w-full rounded-full bg-rose-600" aria-hidden="true" />
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => { setPaused(value => !value); showControls(); }} aria-label={paused ? 'Play' : 'Pause'} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10">{paused ? <Play size={18} fill="white" /> : <Pause size={18} fill="white" />}</button>
                  <button type="button" onClick={() => { setIsMuted(value => !value); showControls(); }} aria-label={isMuted ? 'Unmute' : 'Mute'} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10">{isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>
                  <input type="range" min={0} max={1} step={0.05} value={isMuted ? 0 : volume} aria-label="Volume" onChange={event => { const next = Number(event.target.value); setVolume(next); setIsMuted(next === 0); showControls(); }} className="hidden h-1 w-20 accent-white @min-[480px]:block" />
                  <span className="ml-1 hidden items-center gap-1 text-xs font-bold @min-[340px]:flex"><span className="h-2 w-2 rounded-full bg-rose-600" />LIVE</span>
                  <span className="ml-auto" />
                  <button type="button" onClick={() => setShowCaptions(value => !value)} aria-label="Captions" className={`hidden h-9 rounded-full px-2 text-xs font-black hover:bg-white/10 @min-[300px]:block ${showCaptions ? 'text-white' : 'text-neutral-400'}`}>CC</button>
                  {/* Quality: Auto / 1080p / 720p / 480p / 360p / Audio only */}
                  <div className="relative">
                    <button type="button" onClick={() => { setQualityMenuOpen(open => !open); showControls(); }} aria-label="Video quality" aria-expanded={qualityMenuOpen} className="flex h-9 items-center gap-1 rounded-full px-2 text-xs font-bold hover:bg-white/10">
                      <Settings2 size={16} /><span className="hidden @min-[340px]:inline">{qualityPref === 'auto' ? `Auto${stats.height ? ` (${stats.height}p)` : ''}` : qualityPref === 'audio' ? 'Audio' : `${qualityPref}p`}</span>
                      {stats.height >= 1080 && qualityPref !== 'audio' && <span className="rounded bg-rose-600 px-1 text-[9px] font-black">HD</span>}
                    </button>
                    {qualityMenuOpen && <div role="menu" className="absolute bottom-11 right-0 z-40 w-52 rounded-md bg-neutral-900 p-1.5 ring-1 ring-white/10">
                      <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Quality · {stats.height ? `${stats.height}p` : '—'}{stats.kbps ? ` · ${(stats.kbps / 1000).toFixed(1)} Mbps` : ''}</p>
                      {QUALITY_OPTIONS.map(option => <button key={option.id} type="button" role="menuitemradio" aria-checked={qualityPref === option.id} onClick={() => chooseQuality(option.id)} className={`flex min-h-9 w-full items-center justify-between rounded-lg px-2 text-left text-xs font-semibold hover:bg-white/10 ${qualityPref === option.id ? 'text-rose-300' : 'text-white'}`}>{option.label}{qualityPref === option.id && <span>✓</span>}</button>)}
                    </div>}
                  </div>
                  {layout === 'landscape' && !isHost && (features.gifts || features.superChat) && <button type="button" onClick={() => openPay(features.gifts ? 'gift' : 'superchat')} aria-label="Send a gift" className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"><Gift size={17} /></button>}
                  {layout === 'landscape' && <button type="button" onClick={() => setCommentsOpen(open => !open)} aria-label={commentsOpen ? 'Hide chat' : 'Show chat'} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10">💬</button>}
                  {canPip && remoteVideo && qualityPref !== 'audio' && <button type="button" data-testid="live-pip" onClick={() => void togglePip()} aria-label={inPip ? 'Back to the full player' : 'Picture in picture'} aria-pressed={inPip} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"><PictureInPicture2 size={17} /></button>}
                  {layout !== 'desktop' && <button type="button" onClick={() => void toggleRotate()} aria-label="Rotate" className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"><RotateCw size={17} /></button>}
                  <button type="button" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10">{isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}</button>
                </div>
              </div>
            </div>

            {/* ===== PHONE (upright): always on screen, like Facebook / YouTube Live ===== */}
            {layout === 'portrait' && <>
              <button type="button" onClick={event => { event.stopPropagation(); onClose(); }} aria-label="Close live" className="absolute right-2 z-40 grid h-9 w-9 place-items-center rounded-full bg-black/45" style={{ top: 'max(0.5rem, env(safe-area-inset-top))' }}><X size={19} /></button>
              <nav aria-label="Live actions" data-testid="live-viewer-rail" onClick={event => event.stopPropagation()} className="absolute bottom-[calc(4.75rem+env(safe-area-inset-bottom))] right-2 z-40 flex flex-col items-center gap-3">
                {railItem(votes.myVote === 1 ? 'Liked' : 'Like', <Heart size={21} fill={votes.myVote === 1 ? '#E41E3F' : 'none'} className={votes.myVote === 1 ? 'text-[#E41E3F]' : ''} />, () => void vote(1), { label: compact(votes.likesCount), pressed: votes.myVote === 1 })}
                {!isHost && (features.gifts || features.superChat) && railItem('Send a gift', <Gift size={21} />, () => openPay(features.gifts ? 'gift' : 'superchat'), { label: 'Gift' })}
                {railItem('Share', <Share2 size={20} />, () => void share(), { label: 'Share' })}
                {railItem('Open comments', <MessageCircle size={21} />, () => setCommentsOpen(true), { label: compact(visibleComments.length) })}
                {railItem('More about this live', <MoreHorizontal size={21} />, () => setInfoOpen(true), { label: 'More' })}
              </nav>
              <form onSubmit={handleSendComment} onClick={event => event.stopPropagation()} className="absolute inset-x-0 bottom-0 z-40 flex items-center gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2">
                <input type="text" value={commentInput} onChange={e => setCommentInput(e.target.value)} maxLength={500} disabled={chatLocked} data-testid="live-viewer-comment-input"
                  placeholder={!user ? 'Sign in to comment' : chatLocked ? 'Only subscribers can chat' : room?.emojiOnly ? 'Emoji-only chat' : slowWait ? `Slow mode · wait ${slowWait}s` : 'Add a comment…'}
                  aria-label="Add a comment" className="h-11 min-w-0 flex-1 rounded-full bg-black/55 px-4 text-sm text-white outline-none placeholder:text-white/70" />
                {commentInput.trim()
                  ? <button type="submit" aria-label="Send comment" disabled={slowWait > 0} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#0B5C3F] disabled:opacity-50"><Send size={17} /></button>
                  : <>
                      {!isHost && features.gifts && <button type="button" onClick={() => openPay('gift')} aria-label="Gift" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-black/55"><Gift size={19} /></button>}
                      <button type="button" onClick={() => handleSendReaction('❤️')} aria-label="Send a heart" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-black/55"><Heart size={19} /></button>
                    </>}
              </form>
            </>}
          </div>

          {/* ===== TITLE + CHANNEL ROW + COMMENTS (like YouTube) ===== */}
          {layout === 'portrait' && infoOpen && <div className="fixed inset-0 z-[64] bg-black/40" onClick={() => setInfoOpen(false)} aria-hidden="true" />}
          {(layout === 'desktop' || (layout === 'portrait' && infoOpen)) && <div data-testid="live-viewer-info" role={layout === 'portrait' ? 'dialog' : undefined} aria-label={layout === 'portrait' ? 'About this live' : undefined}
            className={layout === 'desktop' ? 'pt-4' : 'fixed inset-x-0 bottom-0 z-[65] max-h-[78dvh] overflow-y-auto rounded-t-2xl bg-[#212121] px-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2 animate-in slide-in-from-bottom'}>
            {layout === 'portrait' && <div className="mb-1 flex items-center justify-between"><span className="mx-auto h-1 w-10 rounded-full bg-white/30" /><button type="button" onClick={() => setInfoOpen(false)} aria-label="Close" className="absolute right-2 top-2 grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"><X size={18} /></button></div>}
            <h1 className={`font-extrabold leading-tight ${layout === 'desktop' ? 'text-xl' : 'pr-10 text-lg'} ${descOpen ? '' : 'line-clamp-2'}`}>{liveData?.title || `${hostName} is live`}</h1>
            <button type="button" onClick={() => setDescOpen(open => !open)} className="mt-1 text-left text-xs text-neutral-400">
              <span className="font-semibold text-neutral-300">{handle}</span> · {compact(viewers)} watching · {compact(votes.likesCount)} likes{liveFor ? ` · ${liveFor}` : ''} <span className="font-bold text-white">{descOpen ? ' less' : ' ...more'}</span>
            </button>
            {descOpen && <div className="mt-2 rounded-xl bg-white/10 p-3 text-sm text-neutral-200">
              <p>{liveData?.title}</p>
              {videoSize && <p className="mt-1 text-xs text-neutral-400" data-testid="live-viewer-video-size">Video received: {videoSize}</p>}
              <p className="mt-1 text-xs text-neutral-400">{liveData?.category || 'Just Chatting'}{liveData?.location ? ` · ${liveData.location}` : ''}{startedAt ? ` · Live since ${new Date(startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}</p>
            </div>}

            <div className="mt-3 flex items-center gap-3">
              <UserAvatar src={hostAvatar} name={hostName} size={40} />
              <div className="min-w-0">
                <p className="flex items-center gap-1 truncate text-sm font-bold">{hostName}<VerifiedBadge size={13} /></p>
                <p className="text-xs text-neutral-400">{compact(followerCount)} {followerCount === 1 ? 'subscriber' : 'subscribers'}</p>
              </div>
              {!isHost && <button type="button" onClick={() => void toggleFollow()} aria-pressed={following} className={`ml-1 min-h-9 shrink-0 rounded-full px-4 text-sm font-bold ${following ? 'bg-white/15 text-white' : 'bg-white text-neutral-900'}`}>{following ? 'Subscribed' : 'Subscribe'}</button>}
            </div>
            <div className="-mx-3 mt-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none]">
              <div className="flex shrink-0 items-center rounded-full bg-white/10">
                <button type="button" onClick={() => void vote(1)} aria-label="Like" aria-pressed={votes.myVote === 1} className="flex min-h-9 items-center gap-1.5 rounded-l-full px-3.5 text-sm font-semibold hover:bg-white/10"><ThumbsUp size={17} fill={votes.myVote === 1 ? 'white' : 'none'} />{compact(votes.likesCount)}</button>
                <span className="h-5 w-px bg-white/20" />
                <button type="button" onClick={() => void vote(-1)} aria-label="Dislike" aria-pressed={votes.myVote === -1} className="flex min-h-9 items-center rounded-r-full px-3.5 hover:bg-white/10"><ThumbsDown size={17} fill={votes.myVote === -1 ? 'white' : 'none'} /></button>
              </div>
              <button type="button" onClick={() => void share()} className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-semibold hover:bg-white/15"><Share2 size={16} />Share</button>
              <button type="button" onClick={toggleSave} aria-pressed={saved} className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-semibold hover:bg-white/15"><Bookmark size={16} fill={saved ? 'white' : 'none'} />{saved ? 'Saved' : 'Save'}</button>
              {!isHost && features.gifts && <button type="button" onClick={() => openPay('gift')} className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-semibold hover:bg-white/15"><Gift size={16} />Gift</button>}
              {!isHost && features.superChat && <button type="button" onClick={() => openPay('superchat')} className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-semibold hover:bg-white/15"><CircleDollarSign size={16} />Super Chat</button>}
              {features.pollsQa && <button type="button" onClick={() => setSheet('qa')} className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-semibold hover:bg-white/15"><HelpCircle size={16} />Q&amp;A</button>}
              {features.shopping && <button type="button" onClick={() => setSheet('shop')} className="flex min-h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-semibold hover:bg-white/15"><ShoppingBag size={16} />Shop</button>}
              <div className="flex shrink-0 items-center rounded-full bg-white/10 px-1"><LiveUserActions targetUserId={currentStream.hostId} targetName={hostName} streamId={streamId} compact actionsOnly onBlocked={onClose}/></div>
            </div>
            {!isHost && layout === 'portrait' && room?.product && <div className="mt-3"><ProductPopup room={room} inline onBuy={id => void buyProduct(id)} /></div>}
            {isGuest && <div role="status" className="mt-3 flex items-center gap-3 rounded-lg bg-[#0B5C3F] p-3 text-sm"><VideoIcon size={18} className="shrink-0" /><span className="min-w-0 flex-1 font-semibold">You are on the live. Everyone can see and hear you.</span><button type="button" onClick={leaveStage} className="h-9 shrink-0 rounded-lg bg-white px-3 text-sm font-semibold text-[#0B5C3F]">Leave</button></div>}
            {layout === 'portrait' && (room?.pinned || room?.poll) && <div className="mt-3 overflow-hidden rounded-lg bg-white/5">
              <PinnedBar room={room} canModerate={isModerator} onUnpin={() => roomAction('unpin')} />
              {room?.poll && <div className="p-3"><PollCard room={room} streamId={streamId} canModerate={isModerator} signedIn={Boolean(user)} onMessage={setToast} /></div>}
            </div>}

            {/* Comments box → bottom sheet with the full live chat */}
            {layout === 'portrait' && <button type="button" onClick={() => { setInfoOpen(false); setCommentsOpen(true); }} aria-label="Open comments" className="mt-3 w-full rounded-xl bg-white/10 p-3 text-left hover:bg-white/15">
              <span className="flex items-center justify-between text-sm font-bold">Comments {visibleComments.length}<ChevronDown size={16} className="text-neutral-400" /></span>
              {latestComment ? <span className="mt-2 flex items-start gap-2"><UserAvatar src={latestComment.userAvatar} name={latestComment.userName} size={24} /><span className="line-clamp-2 text-sm text-neutral-200">{latestComment.text}</span></span>
                : <span className="mt-2 block text-sm text-neutral-400">Be the first to comment</span>}
            </button>}
          </div>}
        </div>

        {/* Computer: live chat at the side, like YouTube live */}
        {layout === 'desktop' && chatHidden && <button type="button" onClick={() => setChatHidden(false)} className="absolute right-4 top-4 z-40 h-9 rounded-full bg-white/15 px-4 text-sm font-semibold hover:bg-white/25">Show chat</button>}
        {layout === 'desktop' && !chatHidden && <aside data-testid="live-chat-pane" className="flex w-[360px] shrink-0 flex-col border-l border-white/10 bg-[#0f0f0f]">
          <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><h2 className="text-sm font-bold">Comments <span className="font-normal text-neutral-400">{visibleComments.length}</span></h2><button type="button" onClick={() => setChatHidden(true)} className="flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-neutral-300 hover:bg-white/10"><MessageSquareOff size={14} />Hide chat</button></div>
          {chatTop}
          {chatList}
          {chatInput}
        </aside>}
      </div>

      {/* Phone: comments bottom sheet (portrait) / side sheet (landscape) */}
      {layout !== 'desktop' && commentsOpen && <div data-testid="live-chat-pane" role="dialog" aria-label="Live chat"
        className={`absolute z-[60] flex flex-col bg-[#212121] animate-in ${layout === 'landscape' ? 'bottom-0 right-0 top-0 w-[42%] max-w-sm slide-in-from-right' : 'inset-x-0 bottom-0 h-[62%] rounded-t-lg slide-in-from-bottom'}`}>
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <h2 className="text-base font-bold">Comments <span className="font-normal text-neutral-400">{visibleComments.length}</span></h2>
          <button type="button" onClick={() => setCommentsOpen(false)} aria-label="Close comments" className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10"><X size={18} /></button>
        </div>
        {chatTop}
        {chatList}
        {chatInput}
      </div>}
      {sheet === 'pay' && user && <PaySheet streamId={streamId} userId={user.id} hostName={hostName} hostId={currentStream.hostId} initialTab={payTab} features={features} onClose={() => setSheet(null)} onSent={setToast} onTopUp={goTopUp} />}
      {sheet === 'qa' && <QaSheet comments={comments} room={room} canModerate={isModerator} signedIn={Boolean(user)} streamId={streamId} onAsk={askQuestion} onClose={() => setSheet(null)} onMessage={setToast} />}
      {sheet === 'shop' && <ShopSheet items={products} room={room} canModerate={isModerator} streamId={streamId} onBuy={id => void buyProduct(id)} onClose={() => setSheet(null)} onMessage={setToast} />}
      {myInvite && !liveEnded && <GuestInvitePrompt hostName={hostName} busy={guestBusy} onJoin={() => void joinAsGuest()} onDecline={() => { setDeclinedInviteAt(Date.now()); roomAction('guest-decline'); }} />}
      {marketChat && user && <div className="text-[#1A1A1A]"><MarketChatBox listing={marketChat.listing} seller={marketChat.seller} whatsappEnabled={Boolean(marketChat.listing.whatsappEnabled)} minimized={marketChat.minimized}
        onMinimize={() => setMarketChat(value => value ? { ...value, minimized: true } : value)} onRestore={() => setMarketChat(value => value ? { ...value, minimized: false } : value)}
        onClose={() => setMarketChat(null)} onExpand={() => setMarketChat(value => value ? { ...value, minimized: false } : value)}
        onWhatsApp={() => void openWhatsAppOrder(marketChat.listing, user, () => setToast('Seller has no WhatsApp. Use Echat chat.')).then(result => setToast(friendlyError(result))).catch(error => setToast(friendlyError(error, 'Could not open WhatsApp')))} /></div>}
      <LiveToast message={moderationProblem} onDone={() => setModerationProblem('')} />
      {reportComment && <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 sm:items-center" onClick={() => setReportComment(null)}>
        <div role="dialog" aria-modal="true" aria-label="Report comment" data-testid="live-report-sheet" onClick={event => event.stopPropagation()} className="w-full max-w-md rounded-t-xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[#1A1A1A] sm:rounded-xl">
          <h3 className="text-[17px] font-bold">Report comment</h3>
          <p className="mt-1 line-clamp-2 text-sm text-[#65676B]">{reportComment.userName}: {reportComment.text}</p>
          <div className="mt-3 space-y-1">{['Spam or scam', 'Hate or harassment', 'Nudity or sexual content', 'Violence or threats', 'Something else'].map(reason => (
            <button key={reason} type="button" disabled={reporting} data-testid="live-report-reason" onClick={() => {
              const target = reportComment; setReporting(true);
              void api.reportLiveComment(chatStreamId, target.id, reason).then(() => { setReportComment(null); setToast('Thanks. The Echat team will look at it.'); })
                .catch(error => setToast(friendlyError(error, 'Could not send the report. Please try again.'))).finally(() => setReporting(false));
            }} className="flex min-h-11 w-full items-center rounded-lg px-3 text-left text-[15px] font-medium hover:bg-[#F0F2F5] disabled:opacity-50">{reason}</button>
          ))}</div>
          <button type="button" onClick={() => setReportComment(null)} className="mt-2 min-h-11 w-full rounded-lg bg-[#F0F2F5] text-[15px] font-semibold">Cancel</button>
        </div>
      </div>}
    </div>
  );
};
