import { useContentProtection } from './security/ContentShield';
import { withRetry } from '../services/retry';
import { echatAlert } from './EchatDialog';
import { PaymentNumberLine } from './payments/PaymentSettings';
import { useSocket } from '../context/SocketContext';
import { DefaultAvatar, UserAvatar } from './UserAvatar';
import { openMyVerification } from '../utils/verificationNav';
import { VerifiedBadge } from './VerifiedBadge';
import { assetUrl } from '../services/apiBase';
import React, { useState, useEffect } from 'react';
import { User, Post } from '../types';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { avatarClick, openAvatarViewer } from './AvatarViewer';
import { PostCard } from './PostCard';
import { ReelsViewer } from './ReelsViewer';
import { ReelThumbnail } from './ReelThumbnail';
import { useBackButton } from '../hooks/useBackButton';
import { CreatePostModal } from './CreatePostModal';
import { LiveUserActions } from './LiveUserActions';
import { ConnectionsModal, type ConnectionsTab } from './ConnectionsModal';
import { ScheduledLiveCard } from './live/ScheduledLiveCard';
import { PastLives } from './live/LiveReplay';
import { listenFollowerCount, listenFollowingIds } from '../services/liveDiscovery';
import { useProfilePhotoUpload } from './ProfilePhotoEditor';
import { isGeneratedImage, isUsableAvatarUrl } from '../utils/avatar';
import {
  Camera,
  MapPin,
  Smartphone,
  Briefcase,
  GraduationCap,
  Calendar,
  UserCheck,
  UserPlus,
  MessageCircle,
  Edit3,
  X,
  Phone,
  Video,
  Grid,
  FileText,
  Users,
  TrendingUp, Film, Share2, BadgeCheck, Cake, CalendarDays } from 'lucide-react';
import { echatConfirm } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';

interface ProfileViewProps {
  userId: string;
  onOpenChat: (user: User) => void;
  onViewProfile: (userId: string) => void;
}

function getAge(dobString?: string): number | null {
  if (!dobString) return null;
  const birthDate = new Date(dobString);
  if (isNaN(birthDate.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const m = today.getMonth() - birthDate.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
    age--;
  }
  return age;
}

/** Facebook-style profile buttons: flat, 6px corners, green for the main action, grey otherwise. */
const BTN = 'flex min-h-9 items-center gap-1.5 rounded-md px-3 py-1.5 text-left text-[15px] font-semibold leading-tight transition-colors disabled:opacity-60';
const BTN_GREEN = 'bg-[#0B5C3F] text-white hover:bg-[#094A33]';
const BTN_GREY = 'bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF] dark:bg-white/10 dark:text-white';

type ProfileResponse = { user: User; posts: Post[]; reels?: Post[]; friends: User[]; profileLocked?: 'friends' | 'only_me' };
const PROFILE_TIMEOUT_MS = 15_000;
const PROFILE_CACHE_KEY = 'echat_profile_cache_v1';
const PROFILE_CACHE_MAX = 15;
/** One request per profile at a time: repeated taps join the request already running. */
const profileLoads = new Map<string, Promise<ProfileResponse>>();
function fetchProfile(id: string): Promise<ProfileResponse> {
  const running = profileLoads.get(id);
  if (running) return running;
  const load = api.getUserProfile(id, AbortSignal.timeout(PROFILE_TIMEOUT_MS)).finally(() => profileLoads.delete(id));
  profileLoads.set(id, load);
  return load;
}
/** The last copy of a few profiles, per signed-in account, on this device (cleared at logout). */
function readProfileCache(viewerId: string | undefined, id: string): ProfileResponse | null {
  try { const all = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || '{}'); const hit = all[`${viewerId || 'guest'}:${id}`]; return hit?.data?.user ? hit.data : null; } catch { return null; }
}
function saveProfileCache(viewerId: string | undefined, id: string, data: ProfileResponse) {
  try {
    const all = JSON.parse(localStorage.getItem(PROFILE_CACHE_KEY) || '{}') as Record<string, { at: number; data: ProfileResponse }>;
    all[`${viewerId || 'guest'}:${id}`] = { at: Date.now(), data: { ...data, posts: (data.posts || []).slice(0, 20), reels: (data.reels || []).slice(0, 12), friends: (data.friends || []).slice(0, 30) } };
    const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, PROFILE_CACHE_MAX);
    const text = JSON.stringify(Object.fromEntries(kept));
    if (text.length < 600_000) localStorage.setItem(PROFILE_CACHE_KEY, text);
  } catch { /* storage full: the profile still shows, just not saved */ }
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  userId,
  onOpenChat,
  onViewProfile
}) => {
  const { user: currentUser, updateCurrentUser, updateUser } = useAuth();
  const { startCall } = useSocket();
  const [profileData, setProfileData] = useState<{ user: User; posts: Post[]; reels?: Post[]; friends: User[]; profileLocked?: 'friends' | 'only_me' } | null>(null);
  const [activeTab, setActiveTab] = useState<'posts' | 'reels' | 'about' | 'friends' | 'photos' | 'videos'>('posts');
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isCreatePostOpen, setIsCreatePostOpen] = useState(false);
  const [isCreateReelOpen, setIsCreateReelOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isBoosting, setIsBoosting] = useState(false);

  // Edit form state
  const [editName, setEditName] = useState('');
  const [editDob, setEditDob] = useState('');
  const [editDobVisibility, setEditDobVisibility] = useState<User['dobVisibility']>('public');
  const [editBio, setEditBio] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editWork, setEditWork] = useState('');
  const [editEducation, setEditEducation] = useState('');
  const [editAvatar, setEditAvatar] = useState('');
  const [editCover, setEditCover] = useState('');
  // Choose -> crop -> upload -> saved on the profile right away (shown everywhere instantly).
  const photoUpload = useProfilePhotoUpload((kind, url) => { if (kind === 'avatar') setEditAvatar(url); else setEditCover(url); });
  const [profileNotice, setProfileNotice] = useState('');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [selectedReel, setSelectedReel] = useState<Post | null>(null);
  // Friends / Following / Followers list (tap the counts or the Friends tab).
  const [connectionsTab, setConnectionsTab] = useState<ConnectionsTab | null>(null);
  const [followerCount, setFollowerCount] = useState(0);
  useEffect(() => (userId ? listenFollowerCount(userId, setFollowerCount) : undefined), [userId]);
  const [followingCount, setFollowingCount] = useState(0);
  useEffect(() => (userId ? listenFollowingIds(userId, ids => setFollowingCount(ids.length), () => setFollowingCount(0)) : undefined), [userId]);
  useEffect(() => { setConnectionsTab(null); }, [userId]);
  useBackButton(isEditModalOpen, () => setIsEditModalOpen(false), 'profile-edit');
  useBackButton(Boolean(selectedReel), () => setSelectedReel(null), 'profile-reel');

  /**
   * Fast profile: the copy saved last time shows at once (name, photo, About, posts), the fresh one loads
   * in the background. A slow or dead connection gives up after 15 s with Retry (never an endless spinner);
   * taps while a load is running join it; leaving the page (or opening another profile) cancels it.
   */
  const [loadError, setLoadError] = useState('');
  const ticketRef = React.useRef(0);
  const applyProfile = (raw: ProfileResponse) => {
    const data = 'user' in raw && raw.user
      ? raw
      : { user: raw as unknown as User, posts: [] as Post[], reels: [] as Post[], friends: [] as User[] };
    setProfileData({ ...data, posts: data.posts.filter(post => post.type === 'post' && post.isReel !== true && post.videoType !== 'reel'), reels: (data.reels || data.posts.filter(post => post.type === 'reel' || post.isReel === true)).filter(post => post.type === 'reel' || post.isReel === true) });
    setEditName(data.user.name);
    setEditDob(data.user.dob || '');
    setEditDobVisibility(data.user.dobVisibility || 'public');
    setEditBio(data.user.bio || '');
    setEditLocation(data.user.location || '');
    setEditWork(data.user.work || '');
    setEditEducation(data.user.education || '');
    setEditAvatar(data.user.avatar);
    setEditCover(data.user.coverPhoto);
  };
  const loadProfile = async () => {
    const ticket = ++ticketRef.current;
    const id = userId;
    setIsLoading(true); setLoadError('');
    try {
      const raw = await fetchProfile(id);
      if (ticket !== ticketRef.current) return;
      saveProfileCache(currentUser?.id, id, raw);
      applyProfile(raw);
    } catch (err) {
      if (ticket !== ticketRef.current) return;
      console.error('Failed to load profile:', err);
      setLoadError(navigator.onLine === false ? 'You are offline. Connect to the internet and try again.' : (err as { name?: string })?.name === 'TimeoutError' || (err as { name?: string })?.name === 'AbortError' ? 'The profile is taking too long to load. Check your connection and try again.' : friendlyError(err, 'Could not load this profile.'));
    } finally {
      if (ticket === ticketRef.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    // Another profile: show its saved copy (if any) straight away, then load the fresh one.
    const cached = readProfileCache(currentUser?.id, userId);
    if (cached) applyProfile(cached); else setProfileData(null);
    void loadProfile();
    return () => { ticketRef.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    const updateViewedProfile = (event: Event) => {
      const updated = (event as CustomEvent<Partial<User>>).detail;
      if (!updated?.id || updated.id !== userId) return;
      setProfileData(current => current ? { ...current, user: { ...current.user, ...updated } } : current);
    };
    window.addEventListener('echat:profile-updated', updateViewedProfile);
    return () => window.removeEventListener('echat:profile-updated', updateViewedProfile);
  }, [userId]);

  const isOwnProfile = currentUser?.id === userId;
  // Screenshot Block: this person's profile (photo, posts) is protected on my screen.
  useContentProtection(Boolean(profileData?.user?.contentProtected) && !isOwnProfile);
  const isFriend = currentUser?.friends.includes(userId);
  const hasSentRequest = currentUser?.friendRequestsSent.includes(userId);
  const hasReceivedRequest = currentUser?.friendRequestsReceived.includes(userId);
  const handleBoost = async () => {
    if (!profileData?.user || isBoosting) return;
    try {
      setIsBoosting(true);
      const res = await api.boostUser(profileData.user.id);
      setProfileData(prev => {
        if (!prev) return null;
        const currentBoosted = prev.user.boostedBy || [];
        const nextBoosted = res.hasBoosted
          ? (currentUser && !currentBoosted.includes(currentUser.id) ? [...currentBoosted, currentUser.id] : currentBoosted)
          : currentBoosted.filter(id => id !== currentUser?.id);
        return {
          ...prev,
          user: {
            ...prev.user,
            boostsCount: res.boostsCount,
            boostedBy: nextBoosted
          }
        };
      });
    } catch (err) {
      console.error('Failed to boost:', err);
    } finally {
      setIsBoosting(false);
    }
  };

  // Tried again quietly on a network blip (a repeat is safe: the server confirms it once, no second alert).
  const handleSendFriendRequest = async () => {
    try { await withRetry(() => api.sendFriendRequest(userId), { feature: 'main-friends', op: 'request' }); }
    catch (err) { echatAlert(friendlyError(err, 'Could not send the friend request. Please try again.')); }
    loadProfile();
  };

  const handleAcceptFriendRequest = async () => {
    try { await withRetry(() => api.acceptFriendRequest(userId), { feature: 'main-friends', op: 'accept' }); }
    catch (err) { echatAlert(friendlyError(err, 'Could not accept the friend request. Please try again.')); }
    loadProfile();
  };

  // /u/<id> shows a rich preview (photo + name + bio) when pasted in WhatsApp, Facebook… (see api/preview.ts).
  const [profileLinkCopied, setProfileLinkCopied] = useState(false);
  const shareProfile = async () => {
    const url = `${window.location.origin}/u/${encodeURIComponent(userId)}`;
    const name = profileData?.user.name || 'this profile';
    try {
      if (navigator.share && window.matchMedia('(pointer: coarse)').matches) { await navigator.share({ title: `${name} on Echat`, url }); return; }
      await navigator.clipboard.writeText(url);
      setProfileLinkCopied(true);
      window.setTimeout(() => setProfileLinkCopied(false), 2000);
    } catch { /* share sheet closed */ }
  };

  const handleUnfriend = async () => {
    if (!(await echatConfirm({ title: 'Unfriend?', message: 'You will no longer be friends on Echat.', confirmLabel: 'Unfriend', danger: true }))) return;
    await api.unfriend(userId);
    loadProfile();
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProfile(true);
    setProfileNotice('');
    try {
      await updateCurrentUser({
        name: editName,
        dob: editDob,
        dobVisibility: editDobVisibility,
        bio: editBio,
        location: editLocation,
        work: editWork,
        education: editEducation,
        avatar: editAvatar,
        coverPhoto: editCover
      });
      setIsEditModalOpen(false);
      setProfileNotice('Profile updated');
      loadProfile();
    } catch (err) {
      console.error('Failed to update profile:', err);
      setProfileNotice(friendlyError(err, 'Could not update profile'));
    } finally {
      setIsSavingProfile(false);
    }
  };

  if (!profileData) {
    if (loadError && !isLoading) {
      return (
        <div className="max-w-4xl mx-auto px-6 py-12 text-center" role="alert" data-testid="profile-load-error">
          <p className="text-[15px] font-semibold text-[#1A1A1A]">Couldn't load this profile</p>
          <p className="mt-1 text-sm text-[#65676B]">{loadError}</p>
          <button type="button" onClick={() => void loadProfile()} data-testid="profile-retry" className="mt-4 rounded-md bg-[#0B5C3F] px-5 py-2 text-[15px] font-semibold text-white hover:bg-[#094A33]">Retry</button>
        </div>
      );
    }
    return (
      <div className="max-w-4xl mx-auto py-12 text-center text-slate-400" data-testid="profile-loading">
        <div className="w-8 h-8 border-4 border-[#0B5C3F] border-t-transparent rounded-full animate-spin mx-auto mb-3" />
        <p className="text-sm">Loading profile...</p>
      </div>
    );
  }

  const { user, posts, friends } = profileData;
  const profilePosts = posts;
  const normalPosts = profilePosts.filter(post => post.type === 'post' && post.isReel !== true && post.videoType !== 'reel');
  const reels = (profileData.reels || []).filter(post => (post.type === 'reel' || post.isReel === true) && post.mediaType === 'video');
  const dobLabel = user.dob
    ? `${new Date(user.dob).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}${getAge(user.dob) !== null ? ` (${getAge(user.dob)} years old)` : ''}`
    : user.dobMonthDay
      ? `Born on ${new Date(`2000-${user.dobMonthDay}`).toLocaleDateString([], { month: 'long', day: 'numeric' })}`
      : '';
  const birthdayMonthDay = user.dob?.slice(5) || user.dobMonthDay;
  const isBirthdayToday = Boolean(birthdayMonthDay && birthdayMonthDay === `${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}` && (isOwnProfile || user.dobVisibility !== 'only_me'));

  // Extract all photos from user's posts
  const photos = normalPosts.filter(p => p.mediaUrl && p.mediaType === 'image').map(p => p.mediaUrl!);
  const videos = normalPosts.filter(p => p.mediaType === 'video');

  return (
    <div className="ec-human mx-auto max-w-[1100px] pb-12">
      {loadError && !isLoading && <div role="status" data-testid="profile-stale" className="mx-3 mt-2 flex items-center gap-2 rounded-md bg-[#FFF3C4] px-3 py-2 text-[13.5px] text-[#54656F]"><span className="flex-1">Showing the saved copy. {loadError}</span><button type="button" onClick={() => void loadProfile()} className="font-semibold text-[#0B5C3F] underline">Retry</button></div>}
      {/* Cover and Avatar Section */}
      <div className="bg-white rounded-b-lg border border-t-0 border-[#DADDE1] overflow-hidden dark:border-white/10">
        {/* Cover Photo */}
        <div className="relative h-48 sm:h-72 bg-[#DADDE1] dark:bg-white/10">
          {user.coverPhoto && !isGeneratedImage(user.coverPhoto) && <img
            key={user.coverPhoto}
            src={user.coverPhoto}
            alt=""
            onError={event => { event.currentTarget.style.display = 'none'; }}
            className="w-full h-full object-cover"
          />}
          {isOwnProfile && (
            <button
              type="button"
              onClick={() => photoUpload.choose('cover')}
              disabled={photoUpload.uploading !== null}
              aria-label="Edit cover photo"
              className="absolute bottom-3 right-3 bg-white hover:bg-[#F0F2F5] text-[#1A1A1A] px-3 py-1.5 rounded-md text-sm font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-70 max-sm:px-2.5"
            >
              {photoUpload.uploading === 'cover' ? <span className="h-[15px] w-[15px] animate-spin rounded-full border-2 border-slate-400 border-t-slate-800" /> : <Camera size={15} />}
              <span className="max-sm:hidden">{photoUpload.uploading === 'cover' ? 'Uploading…' : 'Edit Cover Photo'}</span>
            </button>
          )}
        </div>

        {isBirthdayToday && <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DADDE1] bg-[#F0F2F5] px-5 py-3 text-[#1A1A1A] dark:border-white/10 dark:bg-white/5 dark:text-slate-100"><div className="font-semibold">🎂 {isOwnProfile ? `Happy Birthday, ${user.name}! Your friends can see it’s your birthday.` : `Today is ${user.name}’s Birthday!`}</div>{!isOwnProfile && <button type="button" onClick={() => onOpenChat(user)} className="min-h-9 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33]">Wish them happy birthday</button>}</div>}

        {/* Profile Info Header */}
        <div className="px-6 pb-6 pt-0 relative">
          <div className="flex flex-col -mt-16 sm:-mt-20 gap-3 mb-3">
            {/* Avatar */}
            <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-end sm:gap-4">
              <div className="relative shrink-0">
                <div
                  role="button"
                  tabIndex={0}
                  title="View profile picture"
                  onClick={avatarClick({ userId: user.id, name: user.name, avatar: user.avatar })}
                  onKeyDown={event => { if (event.key === 'Enter') openAvatarViewer({ userId: user.id, name: user.name, avatar: user.avatar }); }}
                  className="h-32 w-32 cursor-pointer overflow-hidden rounded-full border-4 border-white bg-white transition hover:brightness-95 sm:h-40 sm:w-40 dark:border-[#242526]"
                >
                  <UserAvatar src={user.avatar} name={user.name} fill />
                </div>
                {user.isOnline && (
                  <span className="absolute bottom-3 right-3 w-5 h-5 bg-[#31A24C] rounded-full ring-4 ring-white dark:ring-[#242526]" />
                )}
                {isOwnProfile && (
                  <button
                    type="button"
                    onClick={() => photoUpload.choose('avatar')}
                    disabled={photoUpload.uploading !== null}
                    className="absolute bottom-1 right-1 p-2 bg-[#E4E6EB] hover:bg-[#D8DADF] text-[#1A1A1A] rounded-full border-2 border-white transition-colors"
                    title="Change profile picture"
                    aria-label="Change profile picture"
                  >
                    {photoUpload.uploading === 'avatar' ? <span className="block h-4 w-4 animate-spin rounded-full border-2 border-slate-400 border-t-slate-800" /> : <Camera size={16} />}
                  </button>
                )}
              </div>

              {(() => {
                const isDevProfile = Boolean(
                  user.isOfficialDeveloper ||
                  user.email?.toLowerCase().trim() === 'eldermoses89@gmail.com' ||
                  user.role === 'developer'
                );
                const hasBoosted = Boolean(currentUser && user.boostedBy?.includes(currentUser.id));

                return (
                  <>
                    <div className="min-w-0 sm:mb-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h1 className="text-2xl sm:text-[32px] font-bold text-[#1A1A1A] leading-tight break-words dark:text-white">
                          {user.name}
                          {(user.isVerified || isDevProfile) && <span className="ml-1.5 inline-block align-[-3px]"><VerifiedBadge size={22} /></span>}
                        </h1>
                        {isDevProfile && (
                          <span className="rounded bg-[#E7F1EC] px-2 py-0.5 text-xs font-semibold text-[#0B5C3F] dark:bg-white/10 dark:text-[#6fcf9f]">
                            Echat Official Developer
                          </span>
                        )}
                        {!isDevProfile && user.role === 'admin' && (
                          <span className="rounded bg-[#E4E6EB] px-2 py-0.5 text-xs font-semibold text-[#1A1A1A] dark:bg-white/10 dark:text-white">
                            Admin
                          </span>
                        )}
                      </div>
                      
                      {/* Buttons only: no text selection / dictionary popup when tapped */}
                      <div className="flex items-center gap-2 text-[15px] text-[#65676B] mt-1 flex-wrap select-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] dark:text-slate-400">
                        <button type="button" onClick={() => setConnectionsTab('friends')} className="rounded-md font-semibold text-[#65676B] hover:underline dark:text-slate-300">{friends.length} {friends.length === 1 ? 'friend' : 'friends'}</button>
                        <span>•</span>
                        <button type="button" onClick={() => setConnectionsTab('followers')} className="rounded-md font-semibold text-[#65676B] hover:underline dark:text-slate-300">{followerCount.toLocaleString()} {followerCount === 1 ? 'follower' : 'followers'}</button>
                        <span>•</span>
                        <button type="button" onClick={() => setConnectionsTab('following')} className="rounded-md font-semibold text-[#65676B] hover:underline dark:text-slate-300">{followingCount.toLocaleString()} following</button>
                        {isDevProfile && (
                          <>
                            <span>•</span>
                            <span className="font-semibold">
                              {user.boostsCount || 0} boosts
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>

            {/* Action Buttons */}
            <div className="flex items-center gap-2 flex-wrap">
              {(() => {
                const isDevProfile = Boolean(
                  user.isOfficialDeveloper ||
                  user.email?.toLowerCase().trim() === 'eldermoses89@gmail.com' ||
                  user.role === 'developer'
                );
                const hasBoosted = Boolean(currentUser && user.boostedBy?.includes(currentUser.id));

                return (
                  <>
                    {/* Boost Button (Only on Developer Profile) */}
                    {isDevProfile && (
                      <button
                        onClick={handleBoost}
                        disabled={isBoosting}
                        className={`${BTN} ${hasBoosted ? BTN_GREY : BTN_GREEN}`}
                        title={hasBoosted ? 'You have boosted this developer account' : 'Boost this developer account'}
                      >
                        <TrendingUp size={16} />
                        <span>{isBoosting ? 'Boosting…' : hasBoosted ? 'Boosted' : 'Boost'}</span>
                        <span className="rounded bg-black/10 px-1.5 text-xs tabular-nums">
                          {user.boostsCount || 0}
                        </span>
                      </button>
                    )}

                    {!isOwnProfile && <LiveUserActions targetUserId={user.id} targetName={user.name} />}

                    <button type="button" onClick={() => void shareProfile()} title="Share profile link"
                      className={`${BTN} ${BTN_GREY}`}>
                      <Share2 size={16} />{profileLinkCopied ? 'Link copied' : 'Share'}
                    </button>

                    {isOwnProfile ? (
                      <>
                      <button
                        onClick={() => setIsEditModalOpen(true)}
                        className={`${BTN} ${BTN_GREY}`}
                      >
                        <Edit3 size={16} />
                        Edit profile
                      </button>
                      {/* Paid blue tick: buy, or see status / renew */}
                      {currentUser?.isVerified && currentUser.verificationSource !== 'paid' ? null : (
                        <button type="button" onClick={openMyVerification}
                          className={`${BTN} ${BTN_GREEN}`}>
                          <BadgeCheck size={16} />
                          {currentUser?.isVerified ? 'My Verification' : <>Get Verified<span className="max-sm:hidden"> - Buy Blue Tick</span> · Le 150/month</>}
                        </button>
                      )}
                      </>
                    ) : (
                      <>
                        {isFriend ? (
                          <button
                            onClick={handleUnfriend}
                            className={`${BTN} ${BTN_GREY}`}
                          >
                            <UserCheck size={16} />
                            Friends
                          </button>
                        ) : hasReceivedRequest ? (
                          <button
                            onClick={handleAcceptFriendRequest}
                            className={`${BTN} ${BTN_GREEN}`}
                          >
                            Accept Request
                          </button>
                        ) : hasSentRequest ? (
                          <button
                            disabled
                            className={`${BTN} ${BTN_GREY} cursor-not-allowed opacity-70`}
                          >
                            Request Sent
                          </button>
                        ) : (
                          <button
                            onClick={handleSendFriendRequest}
                            className={`${BTN} ${BTN_GREEN}`}
                          >
                            <UserPlus size={16} />
                            Add Friend
                          </button>
                        )}

                        <button
                          onClick={() => onOpenChat(user)}
                          className={`${BTN} ${BTN_GREY}`}
                        >
                          <MessageCircle size={16} />
                          Message
                        </button>

                        <button
                          onClick={() => startCall(user.id, user.name, user.avatar, 'audio')}
                          className={`${BTN} ${BTN_GREY}`}
                          title="Voice call"
                        >
                          <Phone size={16} />
                          <span className="hidden sm:inline">Call</span>
                        </button>

                        <button
                          onClick={() => startCall(user.id, user.name, user.avatar, 'video')}
                          className={`${BTN} ${BTN_GREY}`}
                          title="Video call"
                        >
                          <Video size={16} />
                          <span className="hidden sm:inline">Video</span>
                        </button>
                      </>
                    )}
                  </>
                );
              })()}
            </div>
          </div>

          {/* Bio */}
          {user.bio && (
            <p className="text-[15px] text-[#1A1A1A] max-w-2xl leading-relaxed mt-2 dark:text-slate-200">
              {user.bio}
            </p>
          )}

          {/* Details Row */}
          <div className="flex items-center gap-x-5 gap-y-2 flex-wrap mt-3 text-sm text-[#65676B] pt-3 border-t border-[#DADDE1] dark:border-white/10 dark:text-slate-400">
            {(user.paymentInfo?.orangeMoney || user.paymentInfo?.other) && (
              <span className="flex items-start gap-1.5" data-testid="payment-number">
                <Smartphone size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span>Payment Number: <strong className="font-mono font-semibold text-slate-700">{user.paymentInfo.orangeMoney || user.paymentInfo.other}</strong>{user.paymentInfo.orangeMoney ? ' (Orange Money)' : ''}{user.paymentInfo.name ? ` · ${user.paymentInfo.name}` : ''}</span>
              </span>
            )}
            {user.location && (
              <span className="flex items-start gap-1.5">
                <MapPin size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span>Lives in <strong className="text-slate-700 font-semibold">{user.location}</strong></span>
              </span>
            )}
            {user.work && (
              <span className="flex items-start gap-1.5">
                <Briefcase size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span>Works at <strong className="text-slate-700 font-semibold">{user.work}</strong></span>
              </span>
            )}
            {user.education && (
              <span className="flex items-start gap-1.5">
                <GraduationCap size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span>Studied at <strong className="text-slate-700 font-semibold">{user.education}</strong></span>
              </span>
            )}
            {dobLabel && (
              <span className="flex items-start gap-1.5">
                <Calendar size={15} className="mt-0.5 shrink-0 text-slate-400" />
                <span>{dobLabel.startsWith('Born on ') ? dobLabel : <>Born <strong className="text-slate-700 font-semibold">{dobLabel}</strong></>}</span>
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <Calendar size={15} className="text-slate-400" />
              Joined {new Date(user.createdAt).toLocaleDateString([], { month: 'long', year: 'numeric' })}
            </span>
          </div>

          {/* Tabs */}
          <div className="flex items-center gap-1 mt-3 border-t border-[#DADDE1] overflow-x-auto dark:border-white/10">
            <button
              onClick={() => setActiveTab('posts')}
              className={`px-3 py-3 text-[15px] font-semibold border-b-[3px] whitespace-nowrap transition-colors ${
                activeTab === 'posts' ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5]'
              }`}
            >
              Posts ({normalPosts.length})
            </button>
            <button onClick={() => setActiveTab('reels')} className={`px-3 py-3 text-[15px] font-semibold border-b-[3px] whitespace-nowrap transition-colors ${activeTab === 'reels' ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5]'}`}>
              Reels ({reels.length})
            </button>
            <button
              onClick={() => setActiveTab('about')}
              className={`px-3 py-3 text-[15px] font-semibold border-b-[3px] whitespace-nowrap transition-colors ${
                activeTab === 'about' ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5]'
              }`}
            >
              About
            </button>
            <button
              onClick={() => { setActiveTab('friends'); setConnectionsTab('friends'); }}
              className={`px-3 py-3 text-[15px] font-semibold border-b-[3px] whitespace-nowrap transition-colors ${
                activeTab === 'friends' ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5]'
              }`}
            >
              Friends ({friends.length})
            </button>
            <button
              onClick={() => setActiveTab('photos')}
              className={`px-3 py-3 text-[15px] font-semibold border-b-[3px] whitespace-nowrap transition-colors ${
                activeTab === 'photos' ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5]'
              }`}
            >
              Photos ({photos.length})
            </button>
            <button onClick={() => setActiveTab('videos')} className={`px-3 py-3 text-[15px] font-semibold border-b-[3px] whitespace-nowrap transition-colors ${activeTab === 'videos' ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5]'}`}>
              Videos ({videos.length})
            </button>
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <div className={`mt-3 ${activeTab === 'posts' ? '2xl:grid 2xl:grid-cols-[360px_minmax(0,1fr)] 2xl:items-start 2xl:gap-4' : ''}`}>
        {/* Big computer screens: Facebook's left column (Intro, Photos, Friends) next to the posts */}
        {activeTab === 'posts' && (
          <div className="sticky top-20 hidden space-y-3 2xl:block">
            <section className="rounded-lg bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:bg-[#242526]">
              <h3 className="mb-2 text-[20px] font-bold text-[#1A1A1A] dark:text-white">Intro</h3>
              {user.bio && <p className="mb-3 text-center text-[15px] text-[#1A1A1A] dark:text-slate-200">{user.bio}</p>}
              <ul className="space-y-2.5 text-[15px] text-[#1A1A1A] dark:text-slate-200">
                {user.work && <li className="flex items-center gap-3"><Briefcase size={20} className="shrink-0 text-[#8C939D]" />Works at <b>{user.work}</b></li>}
                {user.education && <li className="flex items-center gap-3"><GraduationCap size={20} className="shrink-0 text-[#8C939D]" />Studied at <b>{user.education}</b></li>}
                {user.location && user.location !== 'Global' && <li className="flex items-center gap-3"><MapPin size={20} className="shrink-0 text-[#8C939D]" />Lives in <b>{user.location}</b></li>}
                {dobLabel && <li className="flex items-center gap-3"><Cake size={20} className="shrink-0 text-[#8C939D]" />{dobLabel}</li>}
                {(user.paymentInfo?.orangeMoney || user.paymentInfo?.other) && <li><PaymentNumberLine info={user.paymentInfo} /></li>}
                <li className="flex items-center gap-3"><CalendarDays size={20} className="shrink-0 text-[#8C939D]" />Joined {new Date(user.createdAt).toLocaleDateString([], { month: 'long', year: 'numeric' })}</li>
              </ul>
              {isOwnProfile && <button type="button" onClick={() => setActiveTab('about')} className="mt-3 h-9 w-full rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">See about</button>}
            </section>
            <section className="rounded-lg bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:bg-[#242526]">
              <div className="mb-2 flex items-center justify-between"><h3 className="text-[20px] font-bold text-[#1A1A1A] dark:text-white">Photos</h3>{photos.length > 0 && <button type="button" onClick={() => setActiveTab('photos')} className="rounded-md px-2 py-1 text-[15px] text-[#0B5C3F] hover:bg-[#F0F2F5]">See all photos</button>}</div>
              {photos.length === 0 ? <p className="text-[15px] text-[#65676B]">No photos yet.</p> : (
                <div className="grid grid-cols-3 gap-1 overflow-hidden rounded-lg">
                  {photos.slice(0, 9).map((url, index) => <button key={`${url}-${index}`} type="button" onClick={() => setActiveTab('photos')} className="aspect-square overflow-hidden bg-[#F0F2F5]"><img src={assetUrl(url)} alt="" loading="lazy" className="h-full w-full object-cover" /></button>)}
                </div>
              )}
            </section>
            <section className="rounded-lg bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.12)] dark:bg-[#242526]">
              <div className="flex items-center justify-between"><h3 className="text-[20px] font-bold text-[#1A1A1A] dark:text-white">Friends</h3>{friends.length > 0 && <button type="button" onClick={() => setActiveTab('friends')} className="rounded-md px-2 py-1 text-[15px] text-[#0B5C3F] hover:bg-[#F0F2F5]">See all friends</button>}</div>
              <p className="mb-2 text-[15px] text-[#65676B]">{friends.length} {friends.length === 1 ? 'friend' : 'friends'}</p>
              {friends.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {friends.slice(0, 9).map(friend => (
                    <button key={friend.id} type="button" onClick={() => onViewProfile(friend.id)} className="min-w-0 text-left">
                      <span className="block aspect-square overflow-hidden rounded-lg"><UserAvatar src={friend.avatar} name={friend.name} fill shape="square" /></span>
                      <span className="mt-1 block truncate text-[13px] font-semibold text-[#1A1A1A] dark:text-white">{friend.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
        <div className="min-w-0">
        {activeTab === 'posts' && <ScheduledLiveCard hostId={user.id} isOwn={isOwnProfile} />}
        {activeTab === 'posts' && <PastLives hostId={user.id} />}
        {activeTab === 'posts' && (
          <div className="space-y-3">
            {normalPosts.length === 0 ? (
              <div className="bg-white rounded-lg p-8 text-center text-[#65676B] border border-[#DADDE1] dark:border-white/10">
                <FileText size={32} className="mx-auto mb-2 opacity-50" />
                <p className="text-sm font-semibold">{profileData?.profileLocked ? (profileData.profileLocked === 'friends' ? `Only ${user.name.split(' ')[0]}'s friends can see their posts and friends` : `${user.name.split(' ')[0]} keeps their posts and friends private`) : 'No posts yet'}</p>
                {isOwnProfile && <button type="button" onClick={() => setIsCreatePostOpen(true)} className="mt-3 rounded-md bg-[#0B5C3F] px-4 py-2 text-sm font-semibold text-white hover:bg-[#094A33]">Create post</button>}
              </div>
            ) : (
              normalPosts.map(p => (
                <PostCard
                  key={p.id}
                  post={p}
                  onPostUpdated={loadProfile}
                  onPostDeleted={loadProfile}
                  onViewProfile={onViewProfile}
                />
              ))
            )}
          </div>
        )}
        </div>

        {activeTab === 'reels' && (
          reels.length ? <div className="grid grid-cols-3 items-start gap-2 sm:gap-3">
            {reels.map(reel => <ReelThumbnail key={reel.id} post={reel} onClick={() => setSelectedReel(reel)} />)}
          </div> : <div className="rounded-lg border border-[#DADDE1] bg-white p-10 text-center text-[#65676B] dark:border-white/10"><Film size={32} className="mx-auto mb-2 text-[#65676B]" /><p className="font-semibold text-[#1A1A1A] dark:text-white">No reels yet</p>{isOwnProfile && <><p className="mt-1 text-sm">Create a short video Reel to share it here.</p><button type="button" onClick={() => setIsCreateReelOpen(true)} className="mt-3 rounded-md bg-[#0B5C3F] px-4 py-2 text-sm font-semibold text-white hover:bg-[#094A33]">Create Reel</button></>}</div>
        )}

        {activeTab === 'about' && (
          <div className="bg-white rounded-lg p-4 border border-[#DADDE1] dark:border-white/10 space-y-4">
            <h3 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white">About {user.name}</h3>
            <div className="space-y-3 text-sm text-slate-700">
              <p><strong>Bio:</strong> {user.bio || 'No bio provided'}</p>
              <p><strong>Email:</strong> {user.email}</p>
              {dobLabel && (
                <p>
                  <strong>Date of Birth:</strong> {dobLabel.startsWith('Born on ') ? dobLabel.slice(8) : dobLabel}
                </p>
              )}
              <p><strong>Location:</strong> {user.location || 'Not specified'}</p>
              <p><strong>Workplace:</strong> {user.work || 'Not specified'}</p>
              <p><strong>Education:</strong> {user.education || 'Not specified'}</p>
            </div>
          </div>
        )}

        {activeTab === 'friends' && (
          <div className="bg-white rounded-lg p-4 border border-[#DADDE1] dark:border-white/10">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h3 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white">Friends ({friends.length})</h3>
              <button type="button" onClick={() => setConnectionsTab('friends')} className="rounded-md px-3 py-1.5 text-[15px] font-medium text-[#0B5C3F] hover:bg-[#F0F2F5] dark:text-[#6fcf9f]">See all</button>
            </div>
            {friends.length === 0 ? (
              <p className="text-sm text-slate-400">No friends added yet.</p>
            ) : (
              <div className="grid grid-cols-3 items-start gap-2 sm:gap-3">
                {friends.map(f => (
                  <button
                    type="button"
                    key={f.id}
                    onClick={() => onViewProfile(f.id)}
                    className="min-w-0 rounded-lg p-1 text-left transition-colors hover:bg-[#F0F2F5] dark:hover:bg-white/5"
                  >
                    <span className="block aspect-square w-full overflow-hidden rounded-lg border border-[#DADDE1] dark:border-white/10">
                      <UserAvatar src={f.avatar} name={f.name} fill shape="square" />
                    </span>
                    <span className="mt-1.5 line-clamp-2 break-words text-[13px] font-semibold leading-tight text-[#1A1A1A] dark:text-white">{f.name}</span>
                    {f.location && <span className="mt-0.5 block truncate text-xs text-[#65676B]">{f.location}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'photos' && (
          <div className="bg-white rounded-lg p-4 border border-[#DADDE1] dark:border-white/10">
            <h3 className="text-[17px] font-semibold text-[#1A1A1A] dark:text-white mb-4">Photos</h3>
            {photos.length === 0 ? (
              <p className="text-sm text-slate-400">No photos uploaded yet.</p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {photos.map((src, idx) => (
                  <img
                    key={idx}
                    src={src}
                    alt={`photo-${idx}`}
                    className="h-44 w-full object-cover rounded-md cursor-pointer hover:opacity-90 transition"
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === 'videos' && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{videos.length ? videos.map(post => <article key={post.id} className="overflow-hidden rounded-lg border border-[#DADDE1] bg-black dark:border-white/10"><video src={post.mediaUrl} poster={post.thumbnailUrl} controls playsInline preload="metadata" className="aspect-video w-full object-cover" /><p className="bg-white p-2 text-xs text-slate-700 line-clamp-2">{post.content || 'Video post'}</p></article>) : <div className="col-span-full rounded-lg border border-[#DADDE1] bg-white p-10 text-center text-[#65676B] dark:border-white/10">No videos yet</div>}</div>}
      </div>

      <CreatePostModal isOpen={isCreatePostOpen} onClose={() => setIsCreatePostOpen(false)} onPostCreated={() => { setIsCreatePostOpen(false); void loadProfile(); }} />
      <CreatePostModal isOpen={isCreateReelOpen} onClose={() => setIsCreateReelOpen(false)} onPostCreated={() => { setIsCreateReelOpen(false); void loadProfile(); }} forcePublic videoOnly title="Create a public Reel" />

      {profileNotice && <div role="status" className="fixed bottom-20 left-1/2 z-[70] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2 text-sm font-medium text-white">{profileNotice}</div>}

      {selectedReel && <ReelsViewer posts={reels} initialPostId={selectedReel.id} onClose={() => setSelectedReel(null)} onPostUpdated={() => { void loadProfile(); }} onPostDeleted={() => { setSelectedReel(null); void loadProfile(); }} onViewProfile={onViewProfile} />}

      {isOwnProfile && photoUpload.elements}
      {isOwnProfile && photoUpload.error && !isEditModalOpen && <div role="alert" className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-md rounded-md bg-[#b91c1c] px-4 py-3 text-sm font-semibold text-[#ffffff]">{photoUpload.error}</div>}

      {/* Edit Profile (Facebook-style: pictures with Upload buttons, no image links shown) */}
      {isEditModalOpen && (
        <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-[#000000]/60 sm:items-center sm:p-6" onClick={() => setIsEditModalOpen(false)} role="presentation">
          <div role="dialog" aria-modal="true" aria-labelledby="edit-profile-title" onClick={event => event.stopPropagation()} style={{ colorScheme: 'light' }}
            className="flex h-dvh w-full flex-col bg-[#ffffff] text-[#111111] sm:h-auto sm:max-h-[90vh] sm:max-w-[560px] sm:rounded-lg sm:border sm:border-[#DADDE1]">
            <div className="flex items-center justify-between border-b border-[#eceef1] px-5 pb-3 pt-[calc(env(safe-area-inset-top)+14px)] sm:pt-4">
              <h3 id="edit-profile-title" className="text-[20px] font-bold">Edit profile</h3>
              <button type="button" onClick={() => setIsEditModalOpen(false)} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full text-[#4b5563] hover:bg-[#f1f2f4]"><X size={20} /></button>
            </div>

            <form onSubmit={handleSaveProfile} className="flex min-h-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
                {/* Profile picture */}
                <section>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h4 className="text-[17px] font-semibold">Profile picture</h4>
                    <div className="flex items-center gap-1">
                      {!isGeneratedImage(editAvatar) && <button type="button" disabled={photoUpload.uploading !== null} onClick={() => void photoUpload.remove('avatar')} className="rounded-md px-3 py-1.5 text-[15px] font-medium text-[#b91c1c] hover:bg-[#fdecec] disabled:opacity-60">Remove</button>}
                      <button type="button" disabled={photoUpload.uploading !== null} onClick={() => photoUpload.choose('avatar')} className="rounded-md px-3 py-1.5 text-[15px] font-medium text-[#0B5C3F] hover:bg-[#E7F1EC] disabled:opacity-60">Upload photo</button>
                    </div>
                  </div>
                  <div className="flex justify-center">
                    <button type="button" disabled={photoUpload.uploading !== null} onClick={() => photoUpload.choose('avatar')} className="group relative block h-40 w-40 rounded-full" aria-label="Upload profile picture">
                      <span className="absolute inset-0 overflow-hidden rounded-full"><DefaultAvatar /></span>
                      {isUsableAvatarUrl(editAvatar) && <img key={editAvatar} src={assetUrl(editAvatar)} alt="Profile picture" onError={event => { event.currentTarget.style.display = 'none'; }} className="absolute inset-0 h-full w-full rounded-full object-cover" />}
                      <span className="absolute inset-0 rounded-full ring-1 ring-[#DADDE1]" />
                      {photoUpload.uploading === 'avatar'
                        ? <span className="absolute inset-0 grid place-items-center rounded-full bg-[#000000]/45 text-[#ffffff]"><span className="h-9 w-9 animate-spin rounded-full border-4 border-[#ffffff]/40 border-t-[#ffffff]" /></span>
                        : <span className="absolute bottom-1 right-1 grid h-10 w-10 place-items-center rounded-full border-2 border-[#ffffff] bg-[#E4E6EB] text-[#1A1A1A] transition-colors group-hover:bg-[#D8DADF]"><Camera size={19} /></span>}
                    </button>
                  </div>
                </section>

                {/* Cover photo */}
                <section>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <h4 className="text-[17px] font-semibold">Cover photo</h4>
                    <div className="flex items-center gap-1">
                      {!isGeneratedImage(editCover) && <button type="button" disabled={photoUpload.uploading !== null} onClick={() => void photoUpload.remove('cover')} className="rounded-md px-3 py-1.5 text-[15px] font-medium text-[#b91c1c] hover:bg-[#fdecec] disabled:opacity-60">Remove</button>}
                      <button type="button" disabled={photoUpload.uploading !== null} onClick={() => photoUpload.choose('cover')} className="rounded-md px-3 py-1.5 text-[15px] font-medium text-[#0B5C3F] hover:bg-[#E7F1EC] disabled:opacity-60">Upload cover</button>
                    </div>
                  </div>
                  <button type="button" disabled={photoUpload.uploading !== null} onClick={() => photoUpload.choose('cover')} className="group relative block aspect-[16/9] w-full overflow-hidden rounded-lg border border-[#DADDE1]" aria-label="Upload cover photo">
                    <span className="absolute inset-0 bg-[#DADDE1]" />
                    {editCover && <img key={editCover} src={editCover} alt="Cover photo" onError={event => { event.currentTarget.style.display = 'none'; }} className="absolute inset-0 h-full w-full object-cover" />}
                    {photoUpload.uploading === 'cover'
                      ? <span className="absolute inset-0 grid place-items-center bg-[#000000]/40"><span className="h-9 w-9 animate-spin rounded-full border-4 border-[#ffffff]/40 border-t-[#ffffff]" /></span>
                      : <span className="absolute bottom-3 right-3 flex items-center gap-1.5 rounded-md bg-[#ffffff] px-3 py-1.5 text-[14px] font-semibold text-[#1A1A1A] transition-colors group-hover:bg-[#F0F2F5]"><Camera size={16} />Edit Cover Photo</span>}
                  </button>
                  {photoUpload.error && <p role="alert" className="mt-2 text-[13px] font-semibold text-[#b91c1c]">{photoUpload.error}</p>}
                  {!photoUpload.error && photoUpload.notice && <p className="mt-2 text-[13px] font-semibold text-[#0B5C3F]">{photoUpload.notice}</p>}
                </section>

                {/* Name + bio */}
                <section className="space-y-3">
                  <label className="block">
                    <span className="mb-1.5 block text-[14px] font-bold">Full name</span>
                    <input type="text" value={editName} onChange={e => setEditName(e.target.value)} required maxLength={80} style={{ colorScheme: 'light' }}
                      className="h-12 w-full rounded-md border border-[#DADDE1] bg-[#F0F2F5] px-4 text-[15px] text-[#111827] outline-none focus:border-[#0B5C3F] focus:bg-[#ffffff]" />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-[14px] font-bold">Bio</span>
                    <textarea value={editBio} onChange={e => setEditBio(e.target.value)} rows={3} maxLength={300} placeholder="Describe who you are" style={{ colorScheme: 'light' }}
                      className="w-full resize-none rounded-md border border-[#DADDE1] bg-[#F0F2F5] px-4 py-3 text-[15px] text-[#111827] outline-none placeholder:text-[#7b818a]! focus:border-[#0B5C3F] focus:bg-[#ffffff]" />
                    <span className="mt-1 block text-right text-[12px] text-[#9ca3af]">{editBio.length}/300</span>
                  </label>
                </section>

                {/* Other details, folded away so the form stays simple */}
                <details className="group rounded-lg border border-[#DADDE1] px-4 py-3">
                  <summary className="flex cursor-pointer list-none items-center justify-between text-[15px] font-bold">More about you <span className="text-[13px] font-semibold text-[#6b7280] group-open:hidden">Location, work, birthday</span></summary>
                  <div className="mt-3 space-y-3 text-[14px]">
                    {([['Location', editLocation, setEditLocation], ['Workplace', editWork, setEditWork], ['Education', editEducation, setEditEducation]] as const).map(([label, value, setValue]) => (
                      <label key={label} className="block">
                        <span className="mb-1 block font-semibold text-[#374151]">{label}</span>
                        <input type="text" value={value} onChange={e => setValue(e.target.value)} style={{ colorScheme: 'light' }} className="h-11 w-full rounded-md border border-[#DADDE1] bg-[#F0F2F5] px-3.5 text-[#111827] outline-none focus:border-[#0B5C3F] focus:bg-[#ffffff]" />
                      </label>
                    ))}
                    <label className="block">
                      <span className="mb-1 block font-semibold text-[#374151]">Date of birth</span>
                      <input type="date" value={editDob} max={new Date(new Date().setFullYear(new Date().getFullYear() - 18)).toISOString().split('T')[0]} onChange={e => setEditDob(e.target.value)} style={{ colorScheme: 'light' }} className="h-11 w-full rounded-md border border-[#DADDE1] bg-[#F0F2F5] px-3.5 text-[#111827] outline-none focus:border-[#0B5C3F] focus:bg-[#ffffff]" />
                    </label>
                    <label className="block">
                      <span className="mb-1 block font-semibold text-[#374151]">Birthday visibility</span>
                      <select value={editDobVisibility || 'public'} onChange={event => setEditDobVisibility(event.target.value as User['dobVisibility'])} style={{ colorScheme: 'light' }} className="h-11 w-full rounded-md border border-[#DADDE1] bg-[#F0F2F5] px-3 text-[#111827] outline-none focus:border-[#0B5C3F]">
                        <option value="public">Public — show full date</option>
                        <option value="friends">Friends only — show full date</option>
                        <option value="only_me">Only me</option>
                        <option value="month_day_only">Show month and day only</option>
                      </select>
                      {editDobVisibility === 'only_me' && <span className="mt-1 block text-[12px] font-medium text-[#b45309]">Your friends will not be notified about your birthday.</span>}
                    </label>
                  </div>
                </details>
              </div>

              <div className="flex gap-2 border-t border-[#eceef1] px-5 pb-[calc(env(safe-area-inset-bottom)+14px)] pt-3">
                <button type="button" onClick={() => setIsEditModalOpen(false)} className="h-10 flex-1 rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] sm:flex-none sm:px-6">Cancel</button>
                <button type="submit" disabled={isSavingProfile || photoUpload.uploading !== null}
                  className="flex h-10 flex-[2] items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] disabled:cursor-wait disabled:opacity-70 sm:ml-auto sm:flex-none sm:px-8">
                  {photoUpload.uploading ? 'Uploading…' : isSavingProfile ? 'Saving…' : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {connectionsTab && (
        <ConnectionsModal
          profileUser={{ id: user.id, name: user.name }}
          friends={friends}
          initialTab={connectionsTab}
          onClose={() => setConnectionsTab(null)}
          onViewProfile={onViewProfile}
          onFriendsChanged={next => {
            setProfileData(current => current ? { ...current, friends: next } : current);
            if (currentUser && isOwnProfile) updateUser({ ...currentUser, friends: next.map(friend => friend.id) });
          }}
        />
      )}
    </div>
  );
};
