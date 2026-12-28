import { canSharePost } from '../utils/postRules';
import { newClientId } from '../services/outbox';
import { withRetry } from '../services/retry';
import { LikersSheet } from './LikersSheet';
import { usePreferences } from '../context/PreferencesContext';
import { UserAvatar } from './UserAvatar';
import { getReelsMuted, setReelsMuted } from '../services/reels/reelSound';
import { POST_SHARED_EVENT, SharePostModal, postPermalink } from './SharePostModal';
import { initialsAvatar } from '../utils/avatar';
import React, { useEffect, useRef, useState } from 'react';
import { Post, ReactionType, User } from '../types';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { assetUrl } from '../services/apiBase';
import { useLiveProfiles, withLive } from '../services/liveProfiles';
import { VerifiedBadge } from './VerifiedBadge';
import { VideoLinkCard } from './VideoLinkCard';
import { LinkPreviewCard } from './LinkPreviewCard';
import { SharesListModal } from './SharesListModal';
import { useBackButton } from '../hooks/useBackButton';
import { SharedFromBox } from './PlacePostCard';
import { PhotoViewer } from './PhotoViewer';
import { PostPhotoGrid } from './PostPhotoGrid';
import { PauseBars } from './reels/PauseBars';
import { HoldToRecordButton, VoicePlayer, type VoiceClip } from './VoicePost';
import { LowDataVideoCover } from './LowData';
import { isUnlocked, lightVideoUrl, useLowDataMode } from '../services/lowData';
import { getPostImageUrls } from '../utils/postImages';
import { saveMediaToDevice, savedMessage } from '../utils/saveMedia';
import {
  ThumbsUp,
  MessageCircle,
  Share2,
  MoreHorizontal,
  Trash2,
  Pencil,
  Bookmark,
  Lock,
  Flag,
  Globe,
  Users,
  Send,
  Download
  , Eye
  , Play
  , Loader2
  , Volume2
  , VolumeX
  , X
  , Link2
  , EyeOff
  , UserCheck
  , UserPlus
  , Forward
  , CornerDownRight
} from 'lucide-react';
import { echatAlert } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { RichText } from './RichText';
import { VideoViewer } from './VideoViewer';
import { hidePost } from '../services/hiddenPosts';
import { followCreator, listenFollowingState, unfollowCreator } from '../services/liveDiscovery';
import { mentionText, rememberMention } from '../utils/mentions';
import { useMentions } from './MentionPicker';
import { playSound } from '../utils/sounds';
import { deleteNow, isDeleted, useDeletedVersion } from '../services/deleteQueue';
import { onCommentRefused, onCommentSaved, queueComment, serverCommentId, usePendingComments } from '../services/commentOutbox';

interface PostCardProps {
  post: Post;
  onPostUpdated: (post: Post) => void;
  onPostDeleted: (postId: string) => void;
  onViewProfile: (userId: string) => void;
  reelMode?: boolean;
  reelActive?: boolean;
  detailMode?: boolean;
  reelPreload?: 'metadata' | 'auto';
  /** Opened from a comment notification: open the comments, scroll to this comment and highlight it. */
  focusCommentId?: string;
  /** Opened from a like / tag notification: show the comments open. */
  openComments?: boolean;
}

type PostComment = Post['comments'][number];

/** One row of the ⋯ post menu (Facebook style: icon, label, small grey hint). */
const MenuItem: React.FC<{ icon: React.ReactNode; label: string; hint?: string; danger?: boolean; onClick: () => void }> = ({ icon, label, hint, danger, onClick }) => (
  <button type="button" role="menuitem" onClick={onClick} className={`flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-[#F0F2F5] ${danger ? 'text-[#C62828]' : ''}`}>
    <span className={`grid h-8 w-8 shrink-0 place-items-center ${danger ? '' : 'text-[#050505]'}`}>{icon}</span>
    <span className="min-w-0"><span className="block leading-5">{label}</span>{hint && <span className="block text-[12px] font-normal leading-4 text-[#65676B]">{hint}</span>}</span>
  </button>
);

const SEE_MORE_CHARS = 280;

/** "Just now", "5m", "3h", "2d", then a date — like Facebook. */
function timeAgo(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 7 * 86400) return `${Math.floor(seconds / 86400)}d`;
  const date = new Date(timestamp);
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}

let likeCss = false;
if (typeof document !== 'undefined' && !likeCss) {
  likeCss = true;
  const style = document.createElement('style');
  style.textContent = '@keyframes echatLikePop { 0% { transform: scale(1); } 35% { transform: scale(1.35) rotate(-12deg); } 70% { transform: scale(0.92); } 100% { transform: scale(1); } }';
  document.head.appendChild(style);
}

const REACTIONS: { type: ReactionType; label: string; emoji: string; color: string }[] = [
  { type: 'like', label: 'Like', emoji: '👍', color: 'text-[#0B5C3F] dark:text-[#6FCF9F]' },
  { type: 'love', label: 'Love', emoji: '❤️', color: 'text-rose-500' },
  { type: 'haha', label: 'Haha', emoji: '😂', color: 'text-amber-500' },
  { type: 'wow', label: 'Wow', emoji: '😮', color: 'text-amber-500' },
  { type: 'sad', label: 'Sad', emoji: '😢', color: 'text-amber-600' },
  { type: 'angry', label: 'Angry', emoji: '😡', color: 'text-orange-600' }
];

const PostCardBody: React.FC<PostCardProps> = ({
  post: postFromFeed,
  onPostUpdated,
  onPostDeleted,
  onViewProfile,
  reelMode = false,
  reelActive,
  detailMode = false,
  reelPreload = 'metadata',
  focusCommentId = '',
  openComments = false
}) => {
  const { user, isDeveloper, updateUser } = useAuth();
  const { t } = usePreferences();

  /*
   * Instant actions (like Facebook / TikTok): my Like, new comments and comment likes show at once and stay
   * on screen while the server saves them, even if the feed refreshes in between. When the server confirms,
   * its copy takes over; if it fails, the change is undone.
   */
  const [myReactionOverride, setMyReactionOverride] = useState<{ type: ReactionType | null } | null>(null);
  // My comments still being saved (services/commentOutbox: kept on this phone, one id each, never sent twice).
  const pendingComments = usePendingComments({ kind: 'post', postId: postFromFeed.id }, user?.id || '');
  const tempComments = React.useMemo(() => pendingComments.map(item => ({ id: serverCommentId(item), postId: postFromFeed.id, authorId: item.author.id, author: item.author, content: item.text, createdAt: item.createdAt, likes: [] as string[], pending: true, ...(item.rootId ? { parentId: item.rootId } : {}) }) as PostComment), [pendingComments, postFromFeed.id]);
  const [commentLikeOverrides, setCommentLikeOverrides] = useState<Record<string, string[]>>({});
  const post: Post = React.useMemo(() => {
    let reactions = postFromFeed.reactions || [];
    if (myReactionOverride && user) {
      reactions = reactions.filter(r => r.userId !== user.id);
      if (myReactionOverride.type) reactions = [...reactions, { userId: user.id, type: myReactionOverride.type, createdAt: Date.now() }];
    }
    const saved = postFromFeed.comments || [];
    // A waiting comment hides as soon as the saved one (same id) is in the feed's copy: never shown twice.
    const waiting = tempComments.filter(temp => !saved.some(item => item.id === temp.id));
    const comments = [...saved, ...waiting].map(item => commentLikeOverrides[item.id] ? { ...item, likes: commentLikeOverrides[item.id] } : item);
    return { ...postFromFeed, reactions, comments };
  }, [postFromFeed, myReactionOverride, tempComments, commentLikeOverrides, user]);
  const [showReactionsBar, setShowReactionsBar] = useState(false);
  const [showComments, setShowComments] = useState(false);
  const [showLikers, setShowLikers] = useState(false);
  const [textExpanded, setTextExpanded] = useState(false);
  const [likePop, setLikePop] = useState(0);
  const [commentInput, setCommentInput] = useState('');
  const commentMention = useMentions<HTMLInputElement>(commentInput, setCommentInput);
  const [voiceComment, setVoiceComment] = useState<VoiceClip | null>(null);
  const [sendingVoiceComment, setSendingVoiceComment] = useState(false);
  const [voiceCommentError, setVoiceCommentError] = useState('');
  const [showOptions, setShowOptions] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const [reportReason, setReportReason] = useState('Inappropriate or offensive content');
  const [copiedLink, setCopiedLink] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showSharesList, setShowSharesList] = useState(false);
  const sharesButton = (label: string, className = '') => (
    <button type="button" onClick={event => { event.stopPropagation(); setShowSharesList(true); }} className={`whitespace-nowrap hover:underline ${className}`} aria-label={`${label}. See who shared`}>{label}</button>
  );
  const [isSaving, setIsSaving] = useState(false);
  const [editText, setEditText] = useState(post.content || '');
  const editMention = useMentions<HTMLTextAreaElement>(editText, setEditText);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');
  const cardRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);
  const [imageToast, setImageToast] = useState('');
  const [showViewersModal, setShowViewersModal] = useState(false);
  const [postViewers, setPostViewers] = useState<{ id: string; name: string; avatar: string; viewedAt: number }[]>([]);
  const [loadingViewers, setLoadingViewers] = useState(false);
  const [isReelMuted, setIsReelMuted] = useState(() => typeof window === 'undefined' || getReelsMuted());
  const reelHoldTimer = useRef<number | null>(null);
  const reelHeld = useRef(false);
  const [isReelPlaying, setIsReelPlaying] = useState(false);
  const [isReelBuffering, setIsReelBuffering] = useState(true);
  const [reelPlaybackError, setReelPlaybackError] = useState(false);
  const [reelsAutoplay, setReelsAutoplay] = useState(() => { if (typeof window === 'undefined') return true; const saved = window.localStorage.getItem('reels_autoplay'); return saved !== null ? saved === 'true' : user?.reelsAutoplay !== false; });
  const [wifiOnlyAutoplay, setWifiOnlyAutoplay] = useState(() => { if (typeof window === 'undefined') return false; const saved = window.localStorage.getItem('reels_wifi_only'); return saved !== null ? saved === 'true' : Boolean(user?.reelsWifiOnly); });
  const manualPauseRef = useRef(false);
  const manualPlayRef = useRef(false);
  // Low Data Mode: no autoplay; videos show a cover (thumbnail + Play + size) and play a 480p copy when tapped.
  const [lowData] = useLowDataMode();
  const firstMediaUrl = assetUrl(getPostImageUrls(post)[0] || '');
  const [videoUnlocked, setVideoUnlocked] = useState(() => isUnlocked(firstMediaUrl));
  const [playRequested, setPlayRequested] = useState(false);
  const [lightVideoFailed, setLightVideoFailed] = useState(false);
  const videoGated = lowData && post.mediaType === 'video' && !videoUnlocked;
  const lightVideo = lowData && !lightVideoFailed ? lightVideoUrl(firstMediaUrl) : firstMediaUrl;
  const unlockVideo = () => { manualPauseRef.current = false; manualPlayRef.current = true; setPlayRequested(true); setVideoUnlocked(true); };

  // Feed videos (like Facebook): play muted while on screen, pause when scrolled away, 🔇 / 🔊 button,
  // tap = full-screen player with sound.
  const [feedMuted, setFeedMuted] = useState(true);
  const [feedPlaying, setFeedPlaying] = useState(false);
  const [videoViewerAt, setVideoViewerAt] = useState<number | null>(null);
  const [feedVideoEl, setFeedVideoEl] = useState<HTMLVideoElement | null>(null);
  const openVideoViewer = () => { const video = videoRef.current; const at = video?.currentTime || 0; video?.pause(); setVideoViewerAt(at); };
  useEffect(() => { if (!reelMode && videoRef.current) videoRef.current.muted = feedMuted; }, [feedMuted, reelMode]);
  const viewerOpen = videoViewerAt !== null;
  useEffect(() => {
    const video = feedVideoEl;
    if (reelMode || post.mediaType !== 'video' || !video || videoGated || viewerOpen || typeof IntersectionObserver === 'undefined') return;
    const connection = (navigator as Navigator & { connection?: { type?: string; effectiveType?: string; saveData?: boolean } }).connection;
    const onMobileData = connection?.type === 'cellular' || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType || '');
    const mayAutoplay = !(wifiOnlyAutoplay && onMobileData) && !connection?.saveData;
    const onPlay = () => {
      setFeedPlaying(true);
      document.querySelectorAll<HTMLVideoElement>('[data-echat-feed-video="true"]').forEach(other => { if (other !== video) other.pause(); });
    };
    const onPause = () => setFeedPlaying(false);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    const observer = new IntersectionObserver(entries => {
      const visible = entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.6);
      if (visible && mayAutoplay && document.visibilityState === 'visible') {
        void video.play().catch(() => { video.muted = true; setFeedMuted(true); void video.play().catch(() => {}); });
      } else if (!visible) video.pause();
    }, { threshold: [0, 0.6] });
    observer.observe(video);
    return () => { observer.disconnect(); video.removeEventListener('play', onPlay); video.removeEventListener('pause', onPause); video.pause(); };
  }, [reelMode, post.mediaType, videoGated, viewerOpen, wifiOnlyAutoplay, feedVideoEl]);
  // Live names/photos (Facebook-style): the author, the original of a share, and every commenter.
  const liveProfiles = useLiveProfiles([post.authorId, post.sharedPost?.author?.id, ...(post.comments || []).map(comment => comment.authorId)]);

  const openPostDetail = () => {
    if (detailMode || showDetailModal) return;
    setShowDetailModal(true);
  };

  const closePostDetail = () => {
    setShowDetailModal(false);
  };
  useBackButton(showDetailModal, closePostDetail, `post-detail-${post.id}`);
  useEffect(() => {
    if (detailMode) return;
    const match = window.location.pathname.match(/^\/photo\/([^/]+)\/(\d+)$/);
    if (!match) return;
    try { if (decodeURIComponent(match[1]) === post.id) setPhotoIndex(Number(match[2])); } catch { /* Ignore malformed photo links. */ }
  }, [post.id, detailMode]);
  useEffect(() => { if (!imageToast) return; const timer = window.setTimeout(() => setImageToast(''), 2200); return () => window.clearTimeout(timer); }, [imageToast]);

  useEffect(() => {
    const node = cardRef.current;
    if (!node || !user || post.authorId === user.id || typeof IntersectionObserver === 'undefined') return;
    let recorded = false;
    const observer = new IntersectionObserver(entries => {
      if (recorded || !entries.some(entry => entry.isIntersecting)) return;
      recorded = true;
      api.recordPostView(post.id).then(({ viewsCount }) => onPostUpdated({ ...postFromFeedRef.current, viewsCount })).catch(() => {});
      observer.disconnect();
    }, { threshold: 0.6 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [post.id, user?.id]);

  useEffect(() => {
    const video = videoRef.current;
    if (!reelMode || !video || (reelActive === undefined && typeof IntersectionObserver === 'undefined')) return;
    const connection = (navigator as Navigator & { connection?: { type?: string; effectiveType?: string } }).connection;
    const isMobileData = connection?.type === 'cellular' || ['slow-2g', '2g', '3g'].includes(connection?.effectiveType || '');
    const blockedByDataSaver = wifiOnlyAutoplay && isMobileData;
    const pauseOtherReels = () => document.querySelectorAll<HTMLVideoElement>('[data-echat-reel-video="true"]').forEach(other => { if (other !== video) other.pause(); });
    const playWhenEligible = (allowManual = true) => {
      if (document.visibilityState === 'hidden') return;
      if (reelActive === false) {
        video.pause();
        return;
      }
      if ((reelsAutoplay && !blockedByDataSaver && !lowData && !manualPauseRef.current) || (allowManual && manualPlayRef.current)) {
        pauseOtherReels();
        video.muted = isReelMuted;
        void video.play().catch(async (error: unknown) => {
          // Browser blocked sound on autoplay: keep playing muted and show 🔇 truthfully.
          if ((error as DOMException)?.name === 'NotAllowedError' && !video.muted) {
            video.muted = true;
            setIsReelMuted(true);
            setReelsMuted(true, false);
            try { await video.play(); return; } catch { /* fall through to the play button */ }
          }
          manualPauseRef.current = true;
          setIsReelBuffering(false);
        });
      } else video.pause();
    };
    let observer: IntersectionObserver | undefined;
    if (reelActive !== undefined) {
      if (reelActive) playWhenEligible();
      else {
        manualPauseRef.current = false;
        manualPlayRef.current = false;
        video.pause();
        if (video.readyState > 0) video.currentTime = 0;
      }
    } else {
      observer = new IntersectionObserver(entries => {
        const visible = entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.6);
        if (visible) playWhenEligible();
        else {
          manualPauseRef.current = false;
          manualPlayRef.current = false;
          video.pause();
          if (video.readyState > 0) video.currentTime = 0;
        }
      }, { threshold: [0, 0.6, 1] });
      observer.observe(video);
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') video.pause();
      else playWhenEligible(false);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => { observer?.disconnect(); document.removeEventListener('visibilitychange', onVisibilityChange); video.pause(); };
  }, [reelMode, reelActive, post.id, reelsAutoplay, wifiOnlyAutoplay, isReelMuted, lowData, videoGated]);

  useEffect(() => {
    const onReelSettings = () => {
      setReelsAutoplay(window.localStorage.getItem('reels_autoplay') !== 'false');
      setWifiOnlyAutoplay(window.localStorage.getItem('reels_wifi_only') === 'true');
      setIsReelMuted(getReelsMuted());
    };
    window.addEventListener('echat:reels-settings', onReelSettings);
    return () => window.removeEventListener('echat:reels-settings', onReelSettings);
  }, []);

  // Reels: tap = sound on/off (or play if paused), press and hold = pause while held.
  const onReelPressStart = () => {
    reelHeld.current = false;
    if (reelHoldTimer.current) window.clearTimeout(reelHoldTimer.current);
    reelHoldTimer.current = window.setTimeout(() => {
      const video = videoRef.current;
      if (video && !video.paused) { reelHeld.current = true; video.pause(); }
    }, 280);
  };
  const onReelPressEnd = () => {
    if (reelHoldTimer.current) window.clearTimeout(reelHoldTimer.current);
    reelHoldTimer.current = null;
    if (reelHeld.current) void videoRef.current?.play().catch(() => {});
  };
  const handleReelTap = () => {
    if (reelHeld.current) { reelHeld.current = false; return; }
    const video = videoRef.current;
    if (!video) return;
    // Tap = Pause / Play only. Sound is changed ONLY with the speaker button in the Reels top bar.
    toggleReelPlayback();
  };

  const toggleReelPlayback = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      manualPauseRef.current = false;
      manualPlayRef.current = true;
      video.muted = isReelMuted;
      void video.play().catch(() => {});
    } else {
      manualPauseRef.current = true;
      manualPlayRef.current = false;
      video.pause();
    }
  };

  const handleCardClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (detailMode) return;
    const target = event.target as HTMLElement;
    if (target.closest('button,a,input,textarea,select,video,[role="dialog"]')) return;
    openPostDetail();
  };

  const handleLoadPostViewers = async () => {
    setShowViewersModal(true);
    setLoadingViewers(true);
    try { setPostViewers(await withRetry(() => api.getPostViewers(post.id), { feature: 'main-post', op: 'viewers' })); }
    catch (err) { echatAlert(friendlyError(err, 'Could not load viewers.')); }
    finally { setLoadingViewers(false); }
  };

  // Safe author access
  const author: Partial<User> & { id: string; name: string; avatar: string } = { ...(post.author || {
    id: post.authorId,
    name: 'Echat User',
    avatar: initialsAvatar('Echat User'),
    isVerified: false
  }), ...(!(post.author as { isPage?: boolean } | undefined)?.isPage ? withLive({}, liveProfiles[post.authorId]) : {}),
    // My own posts: show my current name + photo instantly after I change them.
    ...(user && post.authorId === user.id && !(post.author as { isPage?: boolean } | undefined)?.isPage ? { name: user.name, avatar: user.avatar } : {}) } as Partial<User> & { id: string; name: string; avatar: string };

  const myReaction = user ? post.reactions.find(r => r.userId === user.id) : null;
  const currentReactionMeta = myReaction ? REACTIONS.find(r => r.type === myReaction.type) : null;

  // Instant Like (like Facebook / TikTok): the screen changes at once, the server is told in the background.
  // Taps are sent one after another with the exact state, so fast taps never end up wrong.
  const postRef = useRef(post);
  postRef.current = post;
  const postFromFeedRef = useRef(postFromFeed);
  postFromFeedRef.current = postFromFeed;
  const reactQueue = useRef<Promise<unknown>>(Promise.resolve());
  const reactSeq = useRef(0);
  const handleReact = (type: ReactionType) => {
    setShowReactionsBar(false);
    if (!user) return;
    const mine = (postRef.current.reactions || []).find(r => r.userId === user.id);
    const on = !(mine && mine.type === type);
    if (on) playSound('like_pop');
    setMyReactionOverride({ type: on ? type : null });
    const seq = ++reactSeq.current;
    const postId = postRef.current.id;
    // The exact state is sent, so trying again quietly is safe (a blip or a short time offline never undoes the like).
    reactQueue.current = reactQueue.current.catch(() => {}).then(() => withRetry(() => api.reactToPost(postId, type, on ? 'on' : 'off'), { feature: 'main-like', op: 'post', offlineWaitMs: 120_000 }))
      .then(updated => {
        if (seq !== reactSeq.current) return; // a newer tap is still on its way
        onPostUpdated(updated);
        setMyReactionOverride(null);
      })
      .catch(err => {
        console.warn('Like not saved, undoing it:', err);
        if (seq !== reactSeq.current) return;
        setMyReactionOverride(null); // back to what the server has
        setImageToast(navigator.onLine === false ? 'No internet. Your like was not saved.' : 'Could not save your like. Please try again.');
      });
  };

  const isSaved = Boolean(user?.savedPosts?.includes(post.id));
  const isVoicePost = post.mediaType === 'audio';
  const postMediaUrls = isVoicePost ? [] : getPostImageUrls(post);
  const openPhoto = (index: number) => {
    if (!window.location.pathname.startsWith('/photo/')) window.history.pushState({ ...window.history.state, echatPhotoViewer: true }, '', `/photo/${encodeURIComponent(post.id)}/${index}`);
    setPhotoIndex(index);
  };
  const network = typeof navigator !== 'undefined' ? (navigator as Navigator & { connection?: { type?: string; effectiveType?: string } }).connection : undefined;
  const autoplayBlockedByDataSaver = wifiOnlyAutoplay && (network?.type === 'cellular' || ['slow-2g', '2g', '3g'].includes(network?.effectiveType || ''));

  // Save quietly to the phone's Gallery: no browser tab, no link, no file-host name.
  const handleDownloadMedia = async () => {
    const urls = (post.mediaType === 'video' ? [post.mediaUrl || postMediaUrls[0]] : postMediaUrls).filter(Boolean).map(url => assetUrl(url as string));
    if (!urls.length) return;
    setImageToast(urls.length > 1 ? `Saving ${urls.length} photos…` : 'Saving…');
    try {
      for (let index = 0; index < urls.length; index++) await saveMediaToDevice(urls[index], index);
      setImageToast(savedMessage());
    } catch (error) {
      setImageToast(friendlyError(error, 'Could not save. Please try again.'));
    }
  };

  const handleToggleSave = async () => {
    if (!user) return;
    setIsSaving(true);
    try {
      // The state wanted is sent ("saved" / "not saved"), so a quiet retry can never undo it.
      const want = !isSaved;
      const { savedPosts } = await withRetry(() => api.toggleSavePost(post.id, want), { feature: 'main-post', op: 'save' });
      updateUser({ ...user, savedPosts });
      setShowOptions(false);
      setImageToast(savedPosts.includes(post.id) ? 'Saved to Menu > Saved' : 'Removed from Saved');
    } catch (err) {
      setImageToast(friendlyError(err, 'Could not update your saved posts.'));
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveEdit = async () => {
    setIsSavingEdit(true);
    setEditError('');
    try {
      const updated = await api.editPost(post.id, { content: editText });
      onPostUpdated(updated);
      setIsEditing(false);
    } catch (err) {
      setEditError(friendlyError(err, 'Could not save your changes.'));
    } finally {
      setIsSavingEdit(false);
    }
  };

  const discardVoiceComment = () => {
    if (voiceComment) URL.revokeObjectURL(voiceComment.previewUrl);
    setVoiceComment(null);
  };

  const voiceSendRef = useRef<{ file: File; id: string; url: string } | null>(null);
  const sendVoiceComment = async () => {
    if (!voiceComment || !user || sendingVoiceComment) return;
    setSendingVoiceComment(true);
    setVoiceCommentError('');
    // One id and one upload per voice comment: a retry (by itself or a second tap) never uploads it again
    // and never makes a second comment.
    const sending = voiceSendRef.current?.file === voiceComment.file ? voiceSendRef.current : { file: voiceComment.file, id: newClientId(), url: '' };
    voiceSendRef.current = sending;
    try {
      if (!sending.url) sending.url = await withRetry(() => api.uploadFile(voiceComment.file), { feature: 'main-voice-comment', op: 'upload', offlineWaitMs: 60_000 });
      const text = commentInput.trim();
      const updated = await withRetry(() => api.commentPost(post.id, text, { url: sending.url, duration: voiceComment.duration }, undefined, sending.id), { feature: 'main-voice-comment', op: 'save', offlineWaitMs: 60_000 });
      voiceSendRef.current = null;
      discardVoiceComment();
      setCommentInput('');
      onPostUpdated(updated);
    } catch (err) {
      setVoiceCommentError(friendlyError(err, 'Could not send voice comment.'));
    } finally {
      setSendingVoiceComment(false);
    }
  };

  /**
   * Send a comment or a reply: it shows at once ("Just now") and is saved in the background, once
   * (services/commentOutbox: one id per comment, kept on this phone and retried quietly until saved).
   */
  const submitComment = (text: string, parent?: { rootId: string; targetId: string }) => {
    if (!text || !user) return;
    queueComment({ userId: user.id, target: { kind: 'post', postId: post.id }, text, parentId: parent?.targetId, rootId: parent?.rootId, author: { id: user.id, name: user.name, avatar: user.avatar || '' } });
  };
  const onPostUpdatedRef = useRef(onPostUpdated);
  onPostUpdatedRef.current = onPostUpdated;
  useEffect(() => {
    const postId = postFromFeed.id;
    const stopSaved = onCommentSaved((item, result) => {
      if (item.target.kind === 'post' && item.target.postId === postId && (result as Post | null)?.id === postId) onPostUpdatedRef.current(result as Post);
    });
    // Refused for good (muted, blocked…): the words go back in the box, nothing is lost.
    const stopRefused = onCommentRefused((item, error) => {
      if (item.target.kind !== 'post' || item.target.postId !== postId) return;
      if (item.parentId) setReplyText(current => current || item.text); else setCommentInput(current => current || item.text);
      setImageToast(friendlyError(error, 'Could not send your comment.'));
    });
    return () => { stopSaved(); stopRefused(); };
  }, [postFromFeed.id]);

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    if (voiceComment) { void sendVoiceComment(); return; }
    const text = commentInput.trim();
    if (!text || !user) return;
    setCommentInput('');
    submitComment(text);
  };

  // ----- Replies (Facebook style: one level, "View 2 replies" / "Hide replies") -----
  const [replyTo, setReplyTo] = useState<{ rootId: string; commentId: string; name: string } | null>(null);
  const [replyText, setReplyText] = useState('');
  const replyMention = useMentions<HTMLInputElement>(replyText, setReplyText);
  const [openThreads, setOpenThreads] = useState<Set<string>>(() => new Set());
  // Notification → this exact comment: comments open, its reply thread open, scrolled into view, highlighted.
  useEffect(() => {
    if (!focusCommentId && !openComments) return;
    setShowComments(true);
    if (!focusCommentId) return;
    const target = (postFromFeed.comments || []).find(item => item.id === focusCommentId);
    if (target?.parentId) setOpenThreads(current => new Set(current).add(target.parentId!));
    let tries = 0;
    const timer = window.setInterval(() => {
      const el = document.getElementById(`comment-${focusCommentId}`);
      tries += 1;
      if (el) {
        window.clearInterval(timer);
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.setAttribute('data-highlighted', 'true');
        el.classList.add('ec-comment-highlight');
        // Stays 5 s, then fades out slowly over 2.5 s (the transition on the comment row).
        window.setTimeout(() => { el.classList.remove('ec-comment-highlight'); el.removeAttribute('data-highlighted'); }, 5000);
      } else if (tries > 20) window.clearInterval(timer);
    }, 150);
    return () => window.clearInterval(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusCommentId, openComments, (postFromFeed.comments || []).length]);
  const toggleThread = (rootId: string) => setOpenThreads(current => { const next = new Set(current); if (next.has(rootId)) next.delete(rootId); else next.add(rootId); return next; });
  const startReply = (comment: PostComment) => {
    if (!user) return;
    const rootId = comment.parentId || comment.id;
    const name = (comment.authorId === user.id ? user.name : comment.author?.name) || 'Echat member';
    setShowComments(true);
    setOpenThreads(current => new Set(current).add(rootId));
    setReplyTo({ rootId, commentId: comment.id, name });
    // Replying inside a thread tags the person, like Facebook.
    if (comment.parentId && comment.authorId !== user.id) { rememberMention({ id: comment.authorId, name }); setReplyText(`${mentionText(name)} `); } else setReplyText('');
    window.setTimeout(() => { const input = replyMention.ref.current; input?.focus(); input?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 60);
  };
  const sendReply = (event: React.FormEvent) => {
    event.preventDefault();
    const text = replyText.trim();
    if (!text || !replyTo) return;
    const target = replyTo;
    setReplyText('');
    setReplyTo(null);
    setOpenThreads(current => new Set(current).add(target.rootId));
    submitComment(text, { rootId: target.rootId, targetId: target.commentId });
  };
  const focusCommentBox = () => {
    window.setTimeout(() => { const input = commentMention.ref.current; input?.scrollIntoView({ block: 'center', behavior: 'smooth' }); input?.focus(); }, 30);
  };

  // Instant comment Like (heart fills at once, saved in the background, undone only if it fails).
  const toggleCommentLike = (comment: PostComment) => {
    if (!user || (comment as { pending?: boolean }).pending) return;
    const likes = comment.likes || [];
    const liked = !likes.includes(user.id);
    if (liked) playSound('like_pop');
    const clear = () => setCommentLikeOverrides(current => { const next = { ...current }; delete next[comment.id]; return next; });
    setCommentLikeOverrides(current => ({ ...current, [comment.id]: liked ? [...likes, user.id] : likes.filter(id => id !== user.id) }));
    withRetry(() => api.likePostComment(post.id, comment.id, liked), { feature: 'main-like', op: 'comment', offlineWaitMs: 120_000 })
      .then(result => {
        const latest = postFromFeedRef.current;
        onPostUpdated({ ...latest, comments: (latest.comments || []).map(item => item.id === comment.id ? { ...item, likes: result.likes } : item) });
        clear();
      })
      .catch(() => { clear(); setImageToast('Could not save your like. Please try again.'); });
  };

  // Profile picture posts: Like + Comment only (the post type decides, see utils/postRules).
  const shareable = canSharePost(post);
  /** Runs only after the shared post was saved: real count, and Home shows the new post at the top. */
  const handleSharedCount = (sharesCount: number, sharedPost: Post) => {
    onPostUpdated({ ...postFromFeedRef.current, sharesCount });
    window.dispatchEvent(new CustomEvent<Post>(POST_SHARED_EVENT, { detail: sharedPost }));
  };

  // Instant delete (services/deleteQueue): gone at once, deleted on the server in the background, kept until confirmed.
  const handleDelete = () => {
    deleteNow({ kind: 'post', id: post.id });
    onPostDeleted(post.id);
  };

  const handleReport = async () => {
    try {
      await api.reportPost(post.id, reportReason);
      setShowReportModal(false);
      echatAlert('Post reported to Developer / Admin for review.');
    } catch (err) {
      console.error('Failed to report post:', err);
    }
  };

  const canDelete = Boolean(user && (user.id === post.authorId || isDeveloper));

  // Count distinct reactions
  const reactionCounts = (post.reactions || []).reduce((acc, r) => {
    acc[r.type] = (acc[r.type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const topReactions = REACTIONS.filter(r => reactionCounts[r.type]).slice(0, 3);

  const allComments = post.comments || [];
  const rootComments = allComments.filter(comment => !comment.parentId || !allComments.some(item => item.id === comment.parentId));
  const repliesByParent: Record<string, PostComment[]> = {};
  for (const comment of allComments) if (comment.parentId && allComments.some(item => item.id === comment.parentId)) (repliesByParent[comment.parentId] ||= []).push(comment);
  const rootCount = rootComments.length;
  const replyCount = allComments.length - rootCount;
  const reactionTotal = post.reactions?.length || 0;
  const reactionSummary = myReaction ? (reactionTotal <= 1 ? 'You' : `You and ${reactionTotal - 1} other${reactionTotal - 1 === 1 ? '' : 's'}`) : String(reactionTotal);

  const renderComment = (comment: PostComment, isReply: boolean) => {
    const commentAuthor = { ...(comment.author || { id: comment.authorId, name: 'Echat member', avatar: initialsAvatar('Echat User') }), ...withLive({}, liveProfiles[comment.authorId]), ...(user && comment.authorId === user.id ? { name: user.name, avatar: user.avatar } : {}) };
    const likes = comment.likes || [];
    const liked = Boolean(user && likes.includes(user.id));
    const pending = Boolean((comment as { pending?: boolean }).pending);
    const likeText = liked ? (likes.length === 1 ? 'You like this' : `You and ${likes.length - 1} other${likes.length - 1 === 1 ? '' : 's'}`) : `${likes.length} like${likes.length === 1 ? '' : 's'}`;
    return (
      <div id={`comment-${comment.id}`} className="flex scroll-mt-24 items-start gap-2 rounded-xl transition-[background-color,box-shadow] duration-[2500ms] ease-in-out">
        <UserAvatar src={commentAuthor.avatar} name={commentAuthor.name || 'Echat member'} size={isReply ? 28 : 34} onClick={() => onViewProfile(comment.authorId)} />
        <div className="min-w-0 flex-1">
          <div className={`relative inline-block max-w-full rounded-2xl bg-[#F0F2F5] px-3 py-2 ${pending ? 'opacity-70' : ''}`}>
            <button type="button" onClick={() => onViewProfile(comment.authorId)} className="block text-left text-[13px] font-semibold leading-4 text-[#050505] hover:underline">{commentAuthor.name || 'Echat member'}</button>
            {comment.content && <p className="mt-0.5 whitespace-pre-wrap break-words text-[15px] leading-5 text-[#050505]"><RichText text={comment.content} mentions={[...(comment.mentions || []), ...(post.mentions || [])]} /></p>}
            {comment.audioUrl && <div className="mt-1 w-64 max-w-full"><VoicePlayer compact src={assetUrl(comment.audioUrl)} duration={comment.audioDuration} /></div>}
            <VideoLinkCard text={comment.content} />
            <LinkPreviewCard text={comment.content} compact />
            {likes.length > 0 && (
              <span title={likeText} aria-label={likeText} className="absolute -bottom-2.5 right-0 flex items-center gap-1 rounded-full bg-white py-0.5 pl-0.5 pr-1.5 text-[12px] text-[#65676B] shadow-[0_1px_3px_rgba(0,0,0,0.2)]">
                <span className="grid h-4 w-4 place-items-center rounded-full text-white" style={{ background: '#0B5C3F' }}><ThumbsUp size={9} className="fill-current" /></span>{likes.length}
              </span>
            )}
          </div>
          <div className="mt-1 flex items-center gap-3.5 px-3 text-[12px] font-semibold text-[#65676B]">
            <span className="font-normal">{pending ? 'Just now' : timeAgo(comment.createdAt)}</span>
            <button type="button" onClick={() => toggleCommentLike(comment)} disabled={pending || !user} aria-pressed={liked} className={`hover:underline disabled:opacity-60 ${liked ? 'ec-tag' : ''}`}>Like</button>
            <button type="button" onClick={() => startReply(comment)} disabled={pending || !user} className="hover:underline disabled:opacity-60">Reply</button>
            {comment.editedAt && <span className="font-normal">Edited</span>}
          </div>
          {liked && likes.length > 1 && <p className="px-3 text-[12px] text-[#65676B]">{likeText} like this</p>}
        </div>
      </div>
    );
  };

  // ✕ / "Hide post": gone from this feed at once.
  const hideThisPost = () => {
    setShowOptions(false);
    hidePost(post.id);
    echatAlert("Post hidden. You won't see it in your feed.");
    onPostDeleted(post.id);
  };

  // Follow / Unfollow the author from the ⋯ menu (instant, saved in the background).
  const [followingAuthor, setFollowingAuthor] = useState(false);
  useEffect(() => {
    if (!showOptions || !user || post.authorId === user.id) return;
    return listenFollowingState(user.id, post.authorId, setFollowingAuthor);
  }, [showOptions, user?.id, post.authorId]);
  const toggleFollowAuthor = async () => {
    if (!user) return;
    const next = !followingAuthor;
    const first = (author.name || 'them').split(' ')[0];
    setFollowingAuthor(next);
    setShowOptions(false);
    setImageToast(next ? `You're now following ${first}` : `You unfollowed ${first}`);
    try { if (next) await followCreator(user.id, post.authorId); else await unfollowCreator(user.id, post.authorId); }
    catch { setFollowingAuthor(!next); setImageToast('Could not update. Please try again.'); }
  };

  // Like: tap = Like; hold (phone) or hover (computer) = the reactions bar.
  const pressTimer = useRef<number | undefined>(undefined);
  const hoverTimer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  const stopPress = () => window.clearTimeout(pressTimer.current);
  const likePressHandlers = {
    onPointerDown: (event: React.PointerEvent) => {
      if (event.pointerType === 'mouse') return;
      longPressed.current = false;
      stopPress();
      pressTimer.current = window.setTimeout(() => { longPressed.current = true; navigator.vibrate?.(15); setShowReactionsBar(true); }, 450);
    },
    onPointerUp: stopPress,
    onPointerCancel: stopPress,
    onPointerLeave: stopPress,
    onMouseEnter: () => { window.clearTimeout(hoverTimer.current); hoverTimer.current = window.setTimeout(() => setShowReactionsBar(true), 650); },
    onMouseLeave: () => window.clearTimeout(hoverTimer.current)
  };
  const onLikeClick = () => {
    window.clearTimeout(hoverTimer.current);
    if (longPressed.current) { longPressed.current = false; return; }
    setLikePop(value => value + 1);
    handleReact(myReaction ? myReaction.type : 'like');
  };

  const isDevAuthor = author.isOfficialDeveloper || author.email?.toLowerCase().trim() === 'eldermoses89@gmail.com';
  const displayName = isDevAuthor ? 'Echat Official - Developer' : author.name;
  const isLongText = (post.content || '').length > SEE_MORE_CHARS + 40 || (post.content || '').split('\n').length > 7;

  return (
    <div ref={cardRef} id={`post-${post.id}`} onClick={handleCardClick} role={detailMode ? undefined : 'button'} tabIndex={detailMode ? undefined : 0} onKeyDown={detailMode ? undefined : e => { if (e.key === 'Enter' && e.target === e.currentTarget) openPostDetail(); }} className={reelMode ? 'relative isolate h-full min-h-0 w-full overflow-hidden bg-black text-white' : `bg-white rounded-lg shadow-[0_1px_2px_rgba(0,0,0,0.12)] overflow-hidden transition scroll-mt-20 ${detailMode ? '' : 'cursor-pointer'}`}>
      {/* Post Header */}
      <div className={reelMode ? 'absolute inset-x-0 top-0 z-20 flex items-center justify-between bg-gradient-to-b from-black/75 to-transparent p-3 pb-7 text-white' : 'flex items-start justify-between gap-2 px-4 pb-2 pt-3'}>
        <div className="flex min-w-0 items-center gap-2.5">
          <UserAvatar src={author.avatar} name={author.name || 'Echat user'} size={40} onClick={() => onViewProfile(author.id)} className={reelMode ? 'ring-2 ring-white/80' : ''} />
          <div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                onClick={() => onViewProfile(author.id)}
                className={`text-[15px] font-semibold leading-5 hover:underline cursor-pointer flex items-center gap-1 ${reelMode ? 'text-white' : 'text-[#050505]'}`}
              >
                <span>{displayName}</span>
                {(author.isVerified || isDevAuthor) && <VerifiedBadge size={14} />}
              </span>
              {post.feeling && (
                <span className={`text-xs font-medium ${reelMode ? 'text-white/80' : 'text-slate-500'}`}>is {post.feeling}</span>
              )}
              {post.taggedUsers && post.taggedUsers.length > 0 && (
                <span className={`text-xs font-medium ${reelMode ? 'text-white/80' : 'text-slate-500'}`}>
                  — with{' '}
                  {post.taggedUsers.slice(0, 2).map((u, i, arr) => (
                    <span key={u.id}>
                      {i > 0 && (arr.length === 2 ? ' and ' : ', ')}
                      <span role="link" tabIndex={0} onClick={() => onViewProfile(u.id)} onKeyDown={event => { if (event.key === 'Enter') onViewProfile(u.id); }} className={`font-bold hover:underline cursor-pointer ${reelMode ? 'ec-tag-dark' : 'ec-tag'}`}>
                        @{u.name}
                      </span>
                    </span>
                  ))}
                  {post.taggedUsers.length > 2 && ` and ${post.taggedUsers.length - 2} other${post.taggedUsers.length - 2 > 1 ? 's' : ''}`}
                </span>
              )}
            </div>
            <div className={`flex items-center gap-1 text-[13px] leading-4 ${reelMode ? 'text-white/75' : 'text-[#65676B]'}`}>
              <time dateTime={new Date(post.createdAt).toISOString()} title={new Date(post.createdAt).toLocaleString()}>{timeAgo(post.createdAt)}</time>
              {post.editedAt && <span className={reelMode ? 'text-white/70' : 'text-slate-400'}>· Edited</span>}
              <span aria-hidden="true">·</span>
              {post.privacy === 'only_me' ? (
                <span title="Only me"><Lock size={12} /></span>
              ) : post.privacy === 'friends' ? (
                <span title="Friends"><Users size={12} /></span>
              ) : (
                <span title="Public"><Globe size={12} /></span>
              )}
            </div>
          </div>
        </div>

        {/* Options Dropdown + ✕ (hide) like Facebook */}
        <div className="relative flex shrink-0 items-center">
          <button
            type="button"
            onClick={() => setShowOptions(!showOptions)}
            aria-label="Post options"
            aria-expanded={showOptions}
            className={`grid h-9 w-9 place-items-center rounded-full transition ${reelMode ? 'text-white hover:bg-white/15' : 'text-[#65676B] hover:bg-[#F0F2F5]'}`}
          >
            <MoreHorizontal size={20} />
          </button>
          {!reelMode && !detailMode && user && post.authorId !== user.id && (
            <button type="button" onClick={hideThisPost} aria-label="Hide post" title="Hide post" className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] transition hover:bg-[#F0F2F5]"><X size={20} /></button>
          )}

          {showOptions && (
            <>
              <button type="button" aria-label="Close menu" onClick={() => setShowOptions(false)} className="fixed inset-0 z-20 cursor-default" />
              <div role="menu" className="absolute right-0 top-10 z-30 w-64 overflow-hidden rounded-lg bg-white py-1.5 text-[15px] font-medium text-[#050505] shadow-[0_2px_12px_rgba(0,0,0,0.2)]">
                {user && <MenuItem icon={<Bookmark size={20} className={isSaved ? 'fill-[#0B5C3F] text-[#0B5C3F]' : ''} />} label={isSaved ? 'Unsave post' : 'Save post'} hint={isSaved ? undefined : 'Add this to your saved items.'} onClick={() => void handleToggleSave()} />}
                {user && post.authorId !== user.id && !(post.author as { isPage?: boolean } | undefined)?.isPage && <MenuItem icon={followingAuthor ? <UserCheck size={20} /> : <UserPlus size={20} />} label={followingAuthor ? `Unfollow ${(author.name || '').split(' ')[0]}` : `Follow ${(author.name || '').split(' ')[0]}`} hint={followingAuthor ? 'Stop seeing their updates first.' : 'See more of their posts.'} onClick={() => void toggleFollowAuthor()} />}
                {postMediaUrls.length > 0 && <MenuItem icon={<Download size={20} />} label={post.mediaType === 'video' ? 'Save video' : postMediaUrls.length > 1 ? 'Save photos' : 'Save photo'} hint="Save to your phone's Gallery." onClick={() => { setShowOptions(false); void handleDownloadMedia(); }} />}
                <MenuItem icon={<Link2 size={20} />} label="Copy link" onClick={() => { navigator.clipboard.writeText(postPermalink(post.id)).catch(() => {}); setCopiedLink(true); setShowOptions(false); setImageToast('Link copied'); setTimeout(() => setCopiedLink(false), 2000); }} />
                {!detailMode && user && post.authorId !== user.id && <MenuItem icon={<EyeOff size={20} />} label="Hide post" hint="See fewer posts like this." onClick={hideThisPost} />}
                {user?.id !== post.authorId && <MenuItem icon={<Flag size={20} />} label="Report post" hint="Tell Echat something is wrong." onClick={() => { setShowReportModal(true); setShowOptions(false); }} />}
                {user?.id === post.authorId && <MenuItem icon={<Pencil size={20} />} label="Edit post" onClick={() => { setEditText(post.content || ''); setEditError(''); setIsEditing(true); setShowOptions(false); }} />}
                {canDelete && <MenuItem icon={<Trash2 size={20} />} label="Delete post" danger onClick={() => { setShowOptions(false); handleDelete(); }} />}
              </div>
            </>
          )}
        </div>
      </div>

      {showLikers && <LikersSheet postId={post.id} myId={user?.id} onClose={() => setShowLikers(false)} onViewProfile={onViewProfile} />}
      {shareable && showShareModal && (
        <SharePostModal post={post} onClose={() => setShowShareModal(false)} onShared={handleSharedCount} />
      )}
      {showSharesList && <SharesListModal load={() => api.getPostShares(post.sharedPostId || post.id)} onClose={() => setShowSharesList(false)} onViewProfile={onViewProfile} />}


      {/* Inline editor (author only) */}
      {isEditing && (
        <div className="px-4 pb-3">
          {editMention.popup}
          <textarea
            ref={editMention.ref}
            value={editText}
            onChange={e => setEditText(e.target.value)}
            onKeyDown={event => { editMention.onKeyDown(event); }}
            rows={4}
            className="w-full p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          {editError && <p className="text-xs font-semibold text-red-600 mt-1">{editError}</p>}
          <div className="flex justify-end gap-2 mt-2">
            <button
              onClick={() => setIsEditing(false)}
              className="px-3.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700"
            >
              {t('cancel')}
            </button>
            <button
              disabled={isSavingEdit}
              onClick={handleSaveEdit}
              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-xs font-bold text-white"
            >
              {isSavingEdit ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      )}

      {/* Post Text Content */}
      {!isEditing && post.content && (
        <div className={reelMode ? 'absolute bottom-28 left-3 right-16 z-20 max-h-[20dvh] overflow-hidden drop-shadow-md' : 'px-4 pb-3'}>
          <p className={`whitespace-pre-line break-words ${reelMode ? 'line-clamp-4 text-sm leading-relaxed text-white' : 'text-[15px] leading-5 text-[#050505]'}`}>
            <RichText text={!reelMode && isLongText && !textExpanded ? `${post.content.slice(0, SEE_MORE_CHARS).trimEnd()}… ` : post.content} mentions={post.mentions} dark={reelMode} />
            {!reelMode && isLongText && (
              <button type="button" onClick={event => { event.stopPropagation(); setTextExpanded(value => !value); }} className="font-semibold text-slate-500 hover:underline">
                {textExpanded ? ' See less' : 'See more'}
              </button>
            )}
          </p>
        </div>
      )}
      {!reelMode && !isEditing && post.content && <VideoLinkCard text={post.content} />}
      {!reelMode && !isEditing && post.content && <LinkPreviewCard text={post.content} />}

      {/* Shared from a Page / Group (a copy of that post) */}
      {post.sharedFrom && !reelMode && <div className="mb-3"><SharedFromBox shared={post.sharedFrom} /></div>}

      {/* Re-shared post: the original is embedded */}
      {post.sharedPostId && !reelMode && (
        <div className="mx-4 mb-3 rounded-2xl border border-slate-200 overflow-hidden bg-slate-50/60">
          {post.sharedPost ? (() => { const sharedAuthor = withLive({ ...post.sharedPost.author }, post.sharedPost.author.id ? liveProfiles[post.sharedPost.author.id] : undefined); return (
            <>
              <div className="p-3 flex items-center gap-2.5">
                <img
                  src={sharedAuthor.avatar || initialsAvatar(sharedAuthor.name || '')}
                  alt=""
                  onClick={() => post.sharedPost?.author.id && onViewProfile(post.sharedPost.author.id)}
                  className="w-8 h-8 rounded-full object-cover cursor-pointer"
                />
                <div>
                  <p className="text-xs font-bold text-slate-900">{sharedAuthor.name}</p>
                  <p className="text-[10px] text-slate-400">
                    {new Date(post.sharedPost.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>
              {post.sharedPost.content && (
                <p className="px-3 pb-3 text-sm text-slate-800 whitespace-pre-wrap break-words">{post.sharedPost.content}</p>
              )}
              {post.sharedPost.mediaUrl && (
                post.sharedPost.mediaType === 'audio'
                  ? <div className="px-3 pb-3"><VoicePlayer src={assetUrl(post.sharedPost.mediaUrl)} /></div>
                  : post.sharedPost.mediaType === 'video'
                  ? <SharedVideo url={post.sharedPost.mediaUrl} />
                  : lowData ? <PostPhotoGrid urls={[post.sharedPost.mediaUrl]} altPrefix="Shared photo" />
                  : <img src={post.sharedPost.mediaUrl} alt="" className="w-full max-h-80 object-cover" />
              )}
            </>
          ); })() : (
            <p className="p-4 text-xs text-slate-500">This post is no longer available.</p>
          )}
        </div>
      )}

      {/* Voice post */}
      {isVoicePost && post.mediaUrl && (
        <div className="px-4 pb-3">
          <VoicePlayer src={assetUrl(post.mediaUrl)} duration={post.mediaDuration} />
        </div>
      )}

      {/* Post Media (Image / Video) */}
      {postMediaUrls.length > 0 && (
        <div className={`relative mx-auto flex items-center justify-center overflow-hidden ${post.mediaType === 'video' || reelMode ? 'bg-black' : 'bg-[#F0F2F5]'} ${reelMode ? 'absolute inset-0 z-0 h-full w-full max-h-none max-w-none' : 'w-full'}`}>
          {post.mediaType === 'video' && videoGated ? (
            <LowDataVideoCover url={firstMediaUrl} poster={post.thumbnailUrl ? assetUrl(post.thumbnailUrl) : undefined} onPlay={unlockVideo} countsAsSaving={reelMode} label={reelMode ? 'Play Reel' : 'Play video'} className={reelMode ? 'h-full min-h-full' : 'aspect-video max-h-[500px]'} />
          ) : post.mediaType === 'video' ? (
            <video data-echat-reel-video={reelMode ? 'true' : undefined} data-echat-feed-video={reelMode ? undefined : 'true'} ref={element => { videoRef.current = element; if (!reelMode) setFeedVideoEl(element); }} src={lightVideo} autoPlay={playRequested} poster={post.thumbnailUrl ? assetUrl(post.thumbnailUrl) : undefined} controls={false} playsInline loop preload={reelMode ? (lowData ? 'none' : reelPreload) : 'metadata'} muted={reelMode ? isReelMuted : feedMuted} onClick={reelMode ? handleReelTap : event => { event.stopPropagation(); openVideoViewer(); }} onPointerDown={reelMode ? onReelPressStart : undefined} onPointerUp={reelMode ? onReelPressEnd : undefined} onPointerCancel={reelMode ? onReelPressEnd : undefined} onContextMenu={reelMode ? event => event.preventDefault() : undefined} onPlay={() => { setIsReelPlaying(true); setIsReelBuffering(false); }} onPause={() => setIsReelPlaying(false)} onLoadStart={() => { if (reelMode) { setIsReelBuffering(true); setReelPlaybackError(false); } }} onWaiting={() => reelMode && setIsReelBuffering(true)} onCanPlay={() => setIsReelBuffering(false)} onError={() => { if (lightVideo !== firstMediaUrl) { setLightVideoFailed(true); return; } if (reelMode) { setIsReelBuffering(false); setReelPlaybackError(true); } }} className={reelMode ? 'h-full w-full object-cover' : `w-full object-contain ${detailMode ? 'max-h-[78vh]' : 'max-h-[500px]'}`} />
          ) : null}
          {!reelMode && post.mediaType === 'video' && !videoGated && (
            <>
              {!feedPlaying && <button type="button" onClick={event => { event.stopPropagation(); openVideoViewer(); }} aria-label="Play video" className="absolute inset-0 grid place-items-center"><span className="grid h-14 w-14 place-items-center rounded-full bg-black/55 text-white"><Play size={28} fill="currentColor" className="ml-1" /></span></button>}
              <button type="button" onClick={event => { event.stopPropagation(); setFeedMuted(value => !value); }} aria-label={feedMuted ? 'Turn sound on' : 'Turn sound off'} className="absolute bottom-3 right-3 z-10 grid h-9 w-9 place-items-center rounded-full bg-black/60 text-white">{feedMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}</button>
            </>
          )}
          {post.mediaType !== 'video' && (
            <>
              {!reelMode && (
                <PostPhotoGrid
                  urls={postMediaUrls.map(url => assetUrl(url))}
                  altPrefix="Post photo"
                  onSelect={openPhoto}
                />
              )}
              {reelMode && <img src={assetUrl(postMediaUrls[0])} alt="Post image" className="max-h-[78vh] w-full object-contain" />}
              {imageToast&&<p role="status" className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-black/80 px-4 py-2 text-xs font-semibold text-white">{imageToast}</p>}
            </>
          )}
          {reelMode && !videoGated && !isReelPlaying && (autoplayBlockedByDataSaver || !reelsAutoplay || manualPauseRef.current) && <button type="button" onClick={event => { event.stopPropagation(); toggleReelPlayback(); }} aria-label="Play Reel" className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white"><PauseBars />{autoplayBlockedByDataSaver && <span className="rounded-full bg-black/60 px-3 py-1 text-xs">Tap to play — you’re on mobile data</span>}</button>}
          {reelMode && !videoGated && isReelBuffering && !isReelPlaying && !reelPlaybackError && ((reelsAutoplay && !autoplayBlockedByDataSaver) || manualPlayRef.current) && <div aria-label="Loading Reel" className="pointer-events-none absolute inset-0 grid place-items-center bg-black/10 text-white"><Loader2 size={32} className="animate-spin" /></div>}
          {reelMode && reelPlaybackError && <div className="absolute inset-0 grid place-items-center bg-black/60 p-4 text-center text-white"><div><p className="mb-2 text-sm font-semibold">This Reel couldn’t play.</p><button type="button" onClick={() => { setReelPlaybackError(false); setIsReelBuffering(true); videoRef.current?.load(); if (reelsAutoplay) videoRef.current?.play().catch(() => {}); }} className="rounded-full bg-white px-4 py-2 text-sm font-bold text-slate-900">Tap to retry</button></div></div>}
          {/* Reels sound: the 🔊/🔇 button in the Reels top bar (and tapping the video) controls every reel. */}
        </div>
      )}

      {reelMode ? (<>
      {/* Stats Bar (Reactions summary & Comments count) */}
      <div className={reelMode ? 'absolute bottom-[58px] left-3 right-16 z-20 flex items-center justify-between gap-2 rounded-xl bg-black/55 px-3 py-1.5 text-[11px] font-semibold text-white drop-shadow-md' : 'px-4 py-2 border-b border-slate-100 flex items-center justify-between gap-3 text-xs text-slate-500 font-medium'}>
        {!reelMode ? (
          <>
            <div className="flex min-w-0 items-center gap-1.5">
              {(post.reactions?.length || 0) > 0 ? (
                <>
                  <span className="flex items-center">
                    {(topReactions.length ? topReactions : REACTIONS.slice(0, 1)).map(r => (
                      <span key={r.type} title={`${r.label}`} className="-ml-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white text-[11px] ring-2 ring-white first:ml-0">{r.emoji}</span>
                    ))}
                  </span>
                  <span className="whitespace-nowrap text-[13px] text-slate-500">{post.reactions.length}</span>
                </>
              ) : <span className="text-[13px] text-slate-400">Be the first to like this</span>}
            </div>
            <div className="flex shrink-0 items-center gap-3 text-[13px] text-slate-500">
              {(post.comments || []).length > 0 && <button onClick={() => setShowComments(!showComments)} className="whitespace-nowrap hover:underline">{(post.comments || []).length} comment{(post.comments || []).length === 1 ? '' : 's'}</button>}
              {shareable && (post.sharesCount || 0) > 0 && sharesButton(`${post.sharesCount} share${post.sharesCount === 1 ? '' : 's'}`)}
              {user?.id === post.authorId
                ? <button type="button" onClick={handleLoadPostViewers} className="flex items-center gap-1 whitespace-nowrap hover:underline" title="See who viewed this post" aria-label={`${post.viewsCount || 0} views. See who viewed`}><Eye size={14} />{(post.viewsCount || 0).toLocaleString()}</button>
                : <span className="flex items-center gap-1 whitespace-nowrap" title="Views" aria-label={`${post.viewsCount || 0} views`}><Eye size={14} />{(post.viewsCount || 0).toLocaleString()}</span>}
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center gap-1.5">
              {(post.reactions || []).length > 0 ? (
                <>
                  <div className="flex items-center -space-x-1">
                    {topReactions.map(r => (
                      <span
                        key={r.type}
                        className="w-5 h-5 rounded-full bg-white shadow-xs flex items-center justify-center text-xs"
                      >
                        {r.emoji}
                      </span>
                    ))}
                  </div>
                  <span className="font-semibold text-white">{post.reactions.length}</span>
                </>
              ) : (
                <span>{t('be_first_react')}</span>
              )}
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => setShowComments(!showComments)}
                className="cursor-pointer hover:underline"
              >
                {(post.comments || []).length} comments
              </button>
              {shareable && ((post.sharesCount || 0) > 0 ? sharesButton(`${post.sharesCount} share${post.sharesCount === 1 ? '' : 's'}`) : <span>0 shares</span>)}
              {user?.id === post.authorId ? (
                <button onClick={handleLoadPostViewers} className="hover:underline" title="See who viewed this post">Viewed by {post.viewsCount || 0}</button>
              ) : <span>{post.viewsCount || 0} views</span>}
            </div>
          </>
        )}
      </div>

      {/* Interactive Action Bar (Like, Comment, Share) */}
      <div className={reelMode ? 'absolute bottom-2 left-2 right-14 z-20 flex items-center justify-between rounded-xl bg-black/55 px-1 py-1 text-xs font-semibold text-white drop-shadow-md' : 'relative px-2 py-1 flex items-center justify-between text-slate-600 font-semibold text-xs sm:text-sm'}>
        {/* Reaction Popover Bar */}
        {showReactionsBar && (
          <div
            onMouseLeave={() => setShowReactionsBar(false)}
            className="absolute -top-12 left-4 bg-white rounded-full shadow-2xl border border-slate-200 px-2 py-1.5 flex items-center gap-1.5 z-30 animate-in fade-in slide-in-from-bottom-2"
          >
            {REACTIONS.map((r) => (
              <button
                key={r.type}
                onClick={() => handleReact(r.type)}
                className="hover:scale-125 active:scale-95 transition text-2xl p-1 cursor-pointer"
                title={r.label}
              >
                {r.emoji}
              </button>
            ))}
          </div>
        )}

        {/* Like Button */}
        <button
          onMouseEnter={() => setShowReactionsBar(true)}
          onClick={() => { setLikePop(value => value + 1); handleReact(myReaction ? myReaction.type : 'like'); }}
          aria-pressed={Boolean(myReaction)}
          className={`min-w-0 flex-1 py-2 flex items-center justify-center gap-1.5 rounded-xl transition cursor-pointer ${reelMode ? 'hover:bg-white/15' : 'hover:bg-slate-50'} ${
            currentReactionMeta ? `${reelMode && currentReactionMeta.type === 'like' ? 'text-[#6FCF9F]' : currentReactionMeta.color} font-bold` : reelMode ? 'text-white' : 'text-slate-600'
          }`}
        >
          <span key={likePop} className="inline-flex" style={likePop ? { animation: 'echatLikePop .38s ease-out' } : undefined}>
            {currentReactionMeta ? (
              currentReactionMeta.type === 'like' ? <ThumbsUp size={18} className="fill-current" /> : <span className="text-base">{currentReactionMeta.emoji}</span>
            ) : (
              <ThumbsUp size={18} />
            )}
          </span>
          <span>{currentReactionMeta ? currentReactionMeta.label : 'Like'}</span>
        </button>

        {/* Comment Button */}
        <button
          onClick={() => setShowComments(!showComments)}
          className={`min-w-0 flex-1 py-2 flex items-center justify-center gap-1.5 rounded-xl transition cursor-pointer ${reelMode ? 'text-white hover:bg-white/15' : 'text-slate-600 hover:bg-slate-50'}`}
        >
          <MessageCircle size={18} />
          <span>{t('comment')}</span>
        </button>

        {/* Share Button (not on profile picture posts) */}
        {shareable && <button
          onClick={() => setShowShareModal(true)}
          className={`min-w-0 flex-1 py-2 flex items-center justify-center gap-1.5 rounded-xl transition cursor-pointer ${reelMode ? 'text-white hover:bg-white/15' : 'text-slate-600 hover:bg-slate-50'}`}
        >
          <Share2 size={18} />
          <span>{t('share')}</span>
        </button>}

        {/* Save (bookmark) — saved posts appear in Menu > Saved */}
        {!reelMode && (
          <button
            type="button"
            onClick={() => void handleToggleSave()}
            disabled={isSaving || !user}
            aria-pressed={isSaved}
            aria-label={isSaved ? 'Unsave post' : 'Save post'}
            title={isSaved ? 'Saved — tap to remove from Saved' : 'Save post'}
            className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl transition hover:bg-slate-50 disabled:opacity-50 ${isSaved ? 'text-[#0B5C3F]' : 'text-slate-600'}`}
          >
            <Bookmark size={18} className={isSaved ? 'fill-[#0B5C3F]' : ''} />
          </button>
        )}

        {/* Download photo / video */}
        {!reelMode && !isVoicePost && postMediaUrls.length > 0 && (
          <button
            type="button"
            onClick={() => void handleDownloadMedia()}
            aria-label={post.mediaType === 'video' ? 'Download video' : 'Download photo'}
            title={post.mediaType === 'video' ? 'Download video' : 'Download photo'}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-600 transition hover:bg-slate-50 max-[359px]:hidden"
          >
            <Download size={18} />
          </button>
        )}
      </div>

      {imageToast && postMediaUrls.length === 0 && <p role="status" className="mx-4 mb-2 rounded-full bg-slate-900 px-4 py-2 text-center text-xs font-semibold text-white">{imageToast}</p>}

      {/* Comments Section */}
      {showComments && (
        <div className={reelMode ? 'absolute inset-x-0 bottom-0 z-30 max-h-[45%] overflow-y-auto overscroll-contain bg-white p-4 text-slate-900 shadow-2xl' : 'p-4 bg-slate-50/70 border-t border-slate-100 space-y-3'}>
          {/* Add comment input */}
          {commentMention.popup}
          <form onSubmit={handleAddComment} className="flex items-center gap-2.5">
            <UserAvatar src={user?.avatar} name={user?.name || 'You'} size={32} />
            <div className="flex-1 relative flex items-center">
              <input
                ref={commentMention.ref}
                type="text"
                value={commentInput}
                onChange={(e) => setCommentInput(e.target.value)}
                onKeyDown={event => { commentMention.onKeyDown(event); }}
                placeholder="Write a comment... (@ to tag)"
                aria-label="Write a comment"
                className="min-h-[44px] w-full rounded-full border border-slate-200 bg-[#F0F2F5] py-2 pl-4 pr-28 text-base text-slate-800 transition focus:border-blue-400 focus:bg-white focus:outline-hidden"
              />
              <span className="absolute right-[4.5rem]">
                <HoldToRecordButton compact disabled={sendingVoiceComment} onRecorded={clip => { discardVoiceComment(); setVoiceCommentError(''); setVoiceComment(clip); }} onError={setVoiceCommentError} />
              </span>
              <button
                type="submit"
                disabled={(!commentInput.trim() && !voiceComment) || sendingVoiceComment}
                className="absolute right-1.5 flex min-h-8 items-center gap-1 rounded-full bg-[#1877F2] px-3 text-xs font-bold text-white transition hover:bg-[#166FE5] disabled:bg-slate-300 cursor-pointer"
              >
                <Send size={13} />Post
              </button>
            </div>
          </form>
          {voiceComment && (
            <div className="ml-10 flex items-center gap-2">
              <div className="flex-1"><VoicePlayer compact src={voiceComment.previewUrl} duration={voiceComment.duration} onRemove={sendingVoiceComment ? undefined : discardVoiceComment} /></div>
              <button type="button" onClick={() => void sendVoiceComment()} disabled={sendingVoiceComment} className="flex min-h-8 items-center gap-1 rounded-full bg-[#1877F2] px-3 text-xs font-bold text-white disabled:bg-slate-300"><Send size={13} />{sendingVoiceComment ? 'Sending…' : 'Send'}</button>
            </div>
          )}
          {voiceCommentError && <p role="alert" className="ml-10 text-xs font-semibold text-red-600">{voiceCommentError}</p>}

          {/* Comments list */}
          <div className="space-y-2.5 pt-1">
            {(post.comments || []).map((comment) => {
              const commentAuthor = { ...(comment.author || {
                id: comment.authorId,
                name: 'User',
                avatar: initialsAvatar('Echat User')
              }), ...withLive({}, liveProfiles[comment.authorId]), ...(user && comment.authorId === user.id ? { name: user.name, avatar: user.avatar } : {}) };
              return (
                <div key={comment.id} className="flex items-start gap-2.5 group">
                  <UserAvatar src={commentAuthor.avatar} name={commentAuthor.name || 'Echat user'} size={32} onClick={() => onViewProfile(comment.authorId)} className="mt-0.5" />
                  <div className="flex-1">
                    <div className="bg-white rounded-2xl px-3.5 py-2 shadow-2xs border border-slate-200/70 inline-block max-w-full">
                      <p
                        onClick={() => onViewProfile(comment.authorId)}
                        className="text-xs font-bold text-slate-900 hover:underline cursor-pointer"
                      >
                        {commentAuthor.name}
                      </p>
                      {comment.content && <p className="text-xs text-slate-700 mt-0.5 leading-relaxed break-words">
                        <RichText text={comment.content} mentions={[...(comment.mentions || []), ...(post.mentions || [])]} />
                      </p>}
                      {comment.audioUrl && <div className="mt-1 w-64 max-w-full"><VoicePlayer compact src={assetUrl(comment.audioUrl)} duration={comment.audioDuration} /></div>}
                      <VideoLinkCard text={comment.content} />
                      <LinkPreviewCard text={comment.content} compact />
                    </div>
                    <div className="flex items-center gap-3 px-2 mt-0.5 text-[10px] text-slate-400 font-semibold">
                      <span>{(comment as { pending?: boolean }).pending ? 'Just now' : new Date(comment.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                      <button type="button" onClick={() => toggleCommentLike(comment)} aria-pressed={Boolean(user && comment.likes?.includes(user.id))} className={`cursor-pointer hover:underline ${user && comment.likes?.includes(user.id) ? 'text-[#E41E3F]' : 'hover:text-blue-600'}`}>{user && comment.likes?.includes(user.id) ? '♥ ' : ''}{t('like')}{comment.likes?.length ? ` · ${comment.likes.length}` : ''}</button>
                      <button className="hover:text-blue-600 hover:underline cursor-pointer">{t('reply')}</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      </>) : (<>
      {/* Counts: reactions on the left, comments · shares on the right */}
      {((post.reactions?.length || 0) > 0 || (post.comments || []).length > 0 || (shareable && (post.sharesCount || 0) > 0) || user?.id === post.authorId) && (
        <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-[15px] text-[#65676B]">
          <div className="flex min-w-0 items-center gap-1.5">
            {/* "You and 4 others": tap to see who reacted (Facebook style) */}
            {(post.reactions?.length || 0) > 0 && (
              <button type="button" onClick={event => { event.stopPropagation(); setShowLikers(true); }} data-testid="reaction-summary"
                aria-label={`${reactionSummary} reacted. See who reacted`} className="flex min-w-0 items-center gap-1.5 hover:underline">
                <span className="flex items-center">
                  {(topReactions.length ? topReactions : REACTIONS.slice(0, 1)).map(r => (
                    <span key={r.type} title={r.label} className="-ml-1 grid h-[18px] w-[18px] place-items-center rounded-full bg-white text-[12px] ring-2 ring-white first:ml-0">{r.emoji}</span>
                  ))}
                </span>
                <span className="truncate">{reactionSummary}</span>
              </button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            {rootCount + replyCount > 0 && <button type="button" onClick={() => setShowComments(true)} className="hover:underline">{rootCount + replyCount} comment{rootCount + replyCount === 1 ? '' : 's'}</button>}
            {shareable && (post.sharesCount || 0) > 0 && sharesButton(`${post.sharesCount} share${post.sharesCount === 1 ? '' : 's'}`)}
            {user?.id === post.authorId && <button type="button" onClick={handleLoadPostViewers} className="flex items-center gap-1 hover:underline" title="See who viewed this post" aria-label={`${post.viewsCount || 0} views. See who viewed`}><Eye size={15} />{(post.viewsCount || 0).toLocaleString()}</button>}
          </div>
        </div>
      )}

      {/* Like / Comment / Share (long-press Like for reactions) */}
      <div className="relative mx-3 flex items-center border-t border-[#CED0D4] py-1 text-[15px] font-semibold text-[#65676B]">
        {showReactionsBar && (
          <>
            {/* Closes on a new touch only: the finger lifting after the long-press must not close it. */}
            <button type="button" aria-label="Close reactions" onPointerDown={() => setShowReactionsBar(false)} className="fixed inset-0 z-20 cursor-default" />
            <div role="menu" aria-label="Reactions" onMouseLeave={() => setShowReactionsBar(false)} className="absolute -top-14 left-0 z-30 flex items-center gap-1 rounded-full bg-white px-2 py-1.5 shadow-[0_2px_12px_rgba(0,0,0,0.25)] animate-in fade-in slide-in-from-bottom-2">
              {REACTIONS.map(r => (
                <button key={r.type} type="button" role="menuitem" onClick={() => handleReact(r.type)} title={r.label} aria-label={r.label} className="grid h-11 w-11 place-items-center rounded-full text-[30px] transition hover:-translate-y-1 hover:scale-125 active:scale-95">{r.emoji}</button>
              ))}
            </div>
          </>
        )}
        <button
          type="button"
          {...likePressHandlers}
          onClick={onLikeClick}
          onContextMenu={event => event.preventDefault()}
          aria-pressed={Boolean(myReaction)}
          aria-label={currentReactionMeta ? `${currentReactionMeta.label}. Hold for more reactions` : 'Like. Hold for more reactions'}
          className={`flex min-h-10 flex-1 select-none items-center justify-center gap-2 rounded-md transition hover:bg-[#F0F2F5] ${currentReactionMeta ? currentReactionMeta.type === 'like' ? 'ec-tag' : currentReactionMeta.color : ''}`}
        >
          <span key={likePop} className="inline-flex" style={likePop ? { animation: 'echatLikePop .38s ease-out' } : undefined}>
            {currentReactionMeta && currentReactionMeta.type !== 'like' ? <span className="text-[19px] leading-none">{currentReactionMeta.emoji}</span> : <ThumbsUp size={20} className={currentReactionMeta ? 'fill-current' : ''} />}
          </span>
          <span>{currentReactionMeta ? currentReactionMeta.label : 'Like'}</span>
        </button>
        <button type="button" onClick={focusCommentBox} className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-md transition hover:bg-[#F0F2F5]">
          <MessageCircle size={20} />
          <span>{t('comment')}</span>
        </button>
        {shareable && <button type="button" onClick={() => setShowShareModal(true)} className="flex min-h-10 flex-1 items-center justify-center gap-2 rounded-md transition hover:bg-[#F0F2F5]">
          <Forward size={21} />
          <span>{t('share')}</span>
        </button>}
      </div>

      {imageToast && postMediaUrls.length === 0 && <p role="status" className="mx-4 mb-2 rounded-full bg-[#1A1A1A] px-4 py-2 text-center text-xs font-semibold text-white">{imageToast}</p>}

      {/* Comments (Facebook style): newest thread shown; "View all" opens the rest; replies nested */}
      <div className="border-t border-[#CED0D4] mx-3 pb-2 pt-2">
        {!showComments && rootCount > 1 && <button type="button" onClick={() => setShowComments(true)} className="mb-2 px-1 text-[15px] font-semibold text-[#65676B] hover:underline">View all {rootCount + replyCount} comments</button>}
        {showComments && rootCount > 1 && <button type="button" onClick={() => setShowComments(false)} className="mb-2 px-1 text-[15px] font-semibold text-[#65676B] hover:underline">Hide comments</button>}
        <div className="space-y-2.5">
          {(showComments ? rootComments : rootComments.slice(-1)).map(root => (
            <div key={root.id}>
              {renderComment(root, false)}
              {(repliesByParent[root.id]?.length || 0) > 0 && (
                <div className="ml-[42px] mt-1.5 space-y-2">
                  {openThreads.has(root.id)
                    ? <>
                        {repliesByParent[root.id].map(reply => <div key={reply.id}>{renderComment(reply, true)}</div>)}
                        <button type="button" onClick={() => toggleThread(root.id)} className="px-1 text-[13px] font-semibold text-[#65676B] hover:underline">Hide replies</button>
                      </>
                    : <button type="button" onClick={() => toggleThread(root.id)} className="flex items-center gap-1.5 px-1 text-[13px] font-semibold text-[#65676B] hover:underline"><CornerDownRight size={15} />View {repliesByParent[root.id].length} {repliesByParent[root.id].length === 1 ? 'reply' : 'replies'}</button>}
                </div>
              )}
              {replyTo?.rootId === root.id && (
                <form onSubmit={sendReply} className="ml-[42px] mt-2">
                  <p className="mb-1 flex items-center gap-2 px-1 text-[12px] text-[#65676B]">Replying to <b className="text-[#050505]">{replyTo.name}</b><button type="button" onClick={() => setReplyTo(null)} className="font-semibold hover:underline">· Cancel</button></p>
                  {replyMention.popup}
                  <div className="flex items-center gap-2">
                    <UserAvatar src={user?.avatar} name={user?.name || 'You'} size={28} />
                    <div className="relative flex min-w-0 flex-1 items-center">
                      <input ref={replyMention.ref} value={replyText} onChange={event => setReplyText(event.target.value)} onKeyDown={event => { replyMention.onKeyDown(event); if (event.key === 'Escape') setReplyTo(null); }} placeholder={`Reply to ${replyTo.name}…`} aria-label={`Reply to ${replyTo.name}`}
                        className="min-h-[38px] w-full rounded-full bg-[#F0F2F5] py-2 pl-3.5 pr-11 text-[15px] text-[#050505] outline-none placeholder:text-[#65676B]" />
                      <button type="submit" disabled={!replyText.trim()} aria-label="Send reply" className="absolute right-1 grid h-8 w-8 place-items-center rounded-full text-[#0B5C3F] disabled:text-[#BCC0C4]"><Send size={18} /></button>
                    </div>
                  </div>
                </form>
              )}
            </div>
          ))}
        </div>

        {/* Write a comment… (always at the bottom) */}
        {commentMention.popup}
        <form onSubmit={handleAddComment} className={`flex items-center gap-2 ${rootCount ? 'mt-3' : ''}`}>
          <UserAvatar src={user?.avatar} name={user?.name || 'You'} size={32} />
          <div className="relative flex min-w-0 flex-1 items-center">
            <input
              ref={commentMention.ref}
              type="text"
              value={commentInput}
              onChange={(e) => setCommentInput(e.target.value)}
              onKeyDown={event => { commentMention.onKeyDown(event); }}
              placeholder="Write a comment..."
              aria-label="Write a comment"
              className="min-h-[38px] w-full rounded-full bg-[#F0F2F5] py-2 pl-3.5 pr-20 text-[15px] text-[#050505] outline-none placeholder:text-[#65676B]"
            />
            <span className="absolute right-10">
              <HoldToRecordButton compact disabled={sendingVoiceComment} onRecorded={clip => { discardVoiceComment(); setVoiceCommentError(''); setVoiceComment(clip); }} onError={setVoiceCommentError} />
            </span>
            <button type="submit" disabled={(!commentInput.trim() && !voiceComment) || sendingVoiceComment} aria-label="Post comment" className="absolute right-1 grid h-8 w-8 place-items-center rounded-full text-[#0B5C3F] transition disabled:text-[#BCC0C4]"><Send size={18} /></button>
          </div>
        </form>
        {voiceComment && (
          <div className="ml-10 mt-2 flex items-center gap-2">
            <div className="flex-1"><VoicePlayer compact src={voiceComment.previewUrl} duration={voiceComment.duration} onRemove={sendingVoiceComment ? undefined : discardVoiceComment} /></div>
            <button type="button" onClick={() => void sendVoiceComment()} disabled={sendingVoiceComment} className="flex min-h-8 items-center gap-1 rounded-full bg-[#0B5C3F] px-3 text-xs font-bold text-white disabled:bg-slate-300"><Send size={13} />{sendingVoiceComment ? 'Sending…' : 'Send'}</button>
          </div>
        )}
        {voiceCommentError && <p role="alert" className="ml-10 mt-1 text-xs font-semibold text-red-600">{voiceCommentError}</p>}
      </div>
      </>)}

      {/* Report Modal */}
      {showReportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-3xl p-6 max-w-md w-full shadow-2xl">
            <h3 className="text-base font-bold text-slate-900 mb-2">{t('report_post')}</h3>
            <p className="text-xs text-slate-500 mb-4">
              Help us keep Echat safe. Why are you reporting this post?
            </p>
            <div className="space-y-2 mb-6">
              {[
                'Inappropriate or offensive content',
                'Harassment or hate speech',
                'Spam or misleading information',
                'Violence or dangerous content'
              ].map(reason => (
                <label key={reason} className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer p-2 rounded-xl hover:bg-slate-50">
                  <input
                    type="radio"
                    name="reportReason"
                    checked={reportReason === reason}
                    onChange={() => setReportReason(reason)}
                    className="text-blue-600"
                  />
                  <span>{reason}</span>
                </label>
              ))}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setShowReportModal(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-full"
              >
                {t('cancel')}
              </button>
              <button
                onClick={handleReport}
                className="px-4 py-2 text-xs font-semibold bg-red-600 text-white rounded-full hover:bg-red-700"
              >
                Submit Report
              </button>
            </div>
          </div>
        </div>
      )}

      {showDetailModal && !detailMode && (
        <div role="dialog" aria-modal="true" aria-label="Post details" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-2 sm:p-5" onClick={closePostDetail}>
          <div className="relative max-h-[96vh] w-full max-w-3xl overflow-y-auto rounded-2xl" onClick={e => e.stopPropagation()}>
            <button onClick={closePostDetail} aria-label="Close post" className="sticky top-2 z-20 float-right mr-2 mt-2 rounded-full bg-white p-2 text-slate-700 shadow"><span aria-hidden="true">×</span></button>
            <PostCard post={post} onPostUpdated={onPostUpdated} onPostDeleted={onPostDeleted} onViewProfile={onViewProfile} detailMode />
          </div>
        </div>
      )}

      {showViewersModal && (
        <div role="dialog" aria-modal="true" aria-label="Post viewers" className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4" onClick={() => setShowViewersModal(false)}>
          <section className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between"><h2 className="font-bold text-slate-900">Post viewers</h2><button onClick={() => setShowViewersModal(false)} className="rounded-full p-2 hover:bg-slate-100" aria-label="Close">×</button></div>
            {loadingViewers ? <p className="py-6 text-center text-sm text-slate-500">Loading viewers…</p> : postViewers.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">No viewers yet.</p> : <div className="max-h-[60vh] space-y-3 overflow-y-auto">{postViewers.map(viewer => <div key={viewer.id} className="flex items-center gap-3"><UserAvatar src={viewer.avatar} name={viewer.name} size={40} /><span className="flex-1 text-sm font-semibold text-slate-800">{viewer.name}</span><time className="text-xs text-slate-500">{new Date(viewer.viewedAt).toLocaleString()}</time></div>)}</div>}
          </section>
        </div>
      )}
      {videoViewerAt !== null && <VideoViewer src={lightVideo} poster={post.thumbnailUrl ? assetUrl(post.thumbnailUrl) : undefined} startAt={videoViewerAt}
        onClose={time => { setVideoViewerAt(null); const video = videoRef.current; if (video) { try { video.currentTime = time; } catch { /* not seekable */ } } }} />}
      {photoIndex !== null && post.mediaType !== 'video' && <PhotoViewer post={post} images={postMediaUrls} initialIndex={photoIndex} onClose={() => setPhotoIndex(null)}
        liked={Boolean(myReaction)} onLike={() => handleReact(myReaction ? myReaction.type : 'like')}
        onComment={() => { setShowComments(true); window.setTimeout(() => { const input = cardRef.current?.querySelector<HTMLInputElement>('input[aria-label="Write a comment"]'); input?.scrollIntoView({ block: 'center' }); input?.focus(); }, 120); }}
        onShare={shareable ? () => setShowShareModal(true) : undefined} />}
    </div>
  );
};

/** Re-shared video: in Low Data Mode a cover first, then a 480p copy. */
const SharedVideo: React.FC<{ url: string }> = ({ url }) => {
  const [lowData] = useLowDataMode();
  const [open, setOpen] = useState(() => isUnlocked(url));
  const [requested, setRequested] = useState(false);
  const [failed, setFailed] = useState(false);
  if (lowData && !open) return <LowDataVideoCover url={url} countsAsSaving={false} onPlay={() => { setOpen(true); setRequested(true); }} className="aspect-video max-h-80" />;
  const src = lowData && !failed ? lightVideoUrl(url) : url;
  return <video src={src} autoPlay={requested} controls playsInline preload="none" onError={() => { if (src !== url) setFailed(true); }} className="w-full max-h-80 object-contain bg-black" />;
};

/** A post deleted on this phone (or still being deleted in the background) never shows, in any list. */
export const PostCard: React.FC<PostCardProps> = props => {
  useDeletedVersion();
  return isDeleted('post', props.post.id) ? null : <PostCardBody {...props} />;
};
