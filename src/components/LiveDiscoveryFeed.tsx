import React, { useEffect, useMemo, useState } from 'react';
import { UserAvatar } from './UserAvatar';
import { ArrowLeft, Bell, Eye, LockKeyhole, MapPin, Radio, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import type { LiveCategory, LiveLocation, LiveStream } from '../types';
import { LIVE_CATEGORIES, LIVE_LOCATIONS, getLiveDiscoveryUserData, invalidateLiveDiscoveryUserData, listenLiveStreams, markLiveNotificationsRead } from '../services/liveDiscovery';
import { LiveUserActions } from './LiveUserActions';
import { getGoLiveEligibility } from '../config/featureFlags';
import { useLiveProfiles } from '../services/liveProfiles';
import { friendlyError } from '../services/friendlyError';
import { UpcomingLives } from './live/ScheduledLiveCard';

interface Props { onWatchLive: (stream: LiveStream) => void; onOpenGoLive: () => void; onBack: () => void; onViewProfile?: (userId: string) => void; }
type CategoryFilter = 'All' | LiveCategory;
type LocationFilter = 'All Locations' | 'Near Me' | LiveLocation;

export const LiveDiscoveryFeed: React.FC<Props> = ({ onWatchLive, onOpenGoLive, onBack, onViewProfile }) => {
  const { user, isDeveloper } = useAuth();
  const { onNotification } = useSocket();
  // Not-yet-approved people still open Go Live: it shows "Request Live Access" there (and an
  // approval made a minute ago works at once, because Go Live asks the server, not this cached user).
  const goLiveEligibility = getGoLiveEligibility({ role: user?.role, isAdmin: user?.isAdmin, isDeveloper, liveAccess: user?.liveAccess, isBlocked: user?.isBlocked });
  const canGoLive = !goLiveEligibility.blocked || goLiveEligibility.developer;
  const goLiveLabel = canGoLive ? 'Go Live' : 'Live access blocked';
  const [streams, setStreams] = useState<LiveStream[]>([]);
  const [followingIds, setFollowingIds] = useState<string[]>([]);
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  const [blockedByIds, setBlockedByIds] = useState<string[]>([]);
  const [category, setCategory] = useState<CategoryFilter>('All');
  const [feed, setFeed] = useState<'all' | 'following'>('all');
  const [location, setLocation] = useState<LocationFilter>('All Locations');
  const [search, setSearch] = useState('');
  const [notificationCount, setNotificationCount] = useState(0);
  const [showLockedHint, setShowLockedHint] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => listenLiveStreams(items => { setStreams(items); setLoading(false); setError(''); }, err => { setError(friendlyError(err, 'Could not load live streams.')); setLoading(false); }), []);
  useEffect(() => {
    if (!user?.id) { setFollowingIds([]); setBlockedIds([]); setBlockedByIds([]); setNotificationCount(0); return; }
    let active = true;
    let notificationsArrivedWhileLoading = 0;
    const unsubscribeNotification = onNotification(notification => {
      if (notification.type === 'live_stream' && !notification.read) {
        notificationsArrivedWhileLoading += 1;
        invalidateLiveDiscoveryUserData(user.id);
        setNotificationCount(count => count + 1);
      }
    });
    void getLiveDiscoveryUserData(user.id).then(data => {
      if (!active) return;
      setFollowingIds(data.followingIds);
      setBlockedIds(data.blockedIds);
      setBlockedByIds(data.blockedByIds);
      setNotificationCount(data.notificationCount + notificationsArrivedWhileLoading);
    }).catch(error => {
      if (active) setError(friendlyError(error, 'Could not load your live preferences.'));
    });
    return () => {
      active = false;
      unsubscribeNotification();
    };
  }, [user?.id, onNotification]);

  const nearbyCity = useMemo(() => LIVE_LOCATIONS.find(city => city !== 'Other' && (user?.location || '').toLowerCase().includes(city.toLowerCase())), [user?.location]);
  const visibleStreams = useMemo(() => {
    const term = search.trim().toLowerCase();
    // Only lives on air right now (lives/{hostId} status 'live' + fresh heartbeat), one per host.
    return streams.filter(stream => {
      if (stream.underReview) return false;
      if (user?.id && (blockedIds.includes(stream.hostId) || blockedByIds.includes(stream.hostId))) return false;
      if (feed === 'following' && !followingIds.includes(stream.hostId)) return false;
      if (category !== 'All' && (stream.category || 'Just Chatting') !== category) return false;
      if (location === 'Near Me' && (!nearbyCity || stream.location !== nearbyCity)) return false;
      if (location !== 'All Locations' && location !== 'Near Me' && stream.location !== location) return false;
      if (term && !`${stream.hostName} ${stream.title} ${stream.category || ''}`.toLowerCase().includes(term)) return false;
      return true;
    });
  }, [streams, user?.id, blockedIds, blockedByIds, feed, followingIds, category, location, nearbyCity, search]);

  // Host name / photo are shown live (a rename shows at once), not the copy saved when the live started.
  const hostProfiles = useLiveProfiles(visibleStreams.map(stream => stream.hostId));
  const shownStreams = visibleStreams.map(stream => {
    const profile = hostProfiles[stream.hostId];
    return profile ? { ...stream, hostName: profile.name || stream.hostName, hostAvatar: profile.avatar || stream.hostAvatar } : stream;
  });

  return <main className="ec-human mx-auto w-full max-w-[1050px] space-y-3 pb-16" aria-label="Live">
    <header className="flex flex-wrap items-center gap-2 rounded-lg border border-[#DADDE1] bg-white p-3 sm:p-4">
      <button type="button" onClick={onBack} aria-label="Back to Home" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-slate-700 hover:bg-slate-100"><ArrowLeft size={20}/></button>
      <h1 className="mr-auto flex items-center gap-2 text-xl font-bold text-[#1A1A1A]"><Radio size={20} className="text-[#E41E3F]"/>Live</h1>
      {notificationCount > 0 && <button type="button" onClick={() => user && void markLiveNotificationsRead(user.id).then(() => { invalidateLiveDiscoveryUserData(user.id); setNotificationCount(0); }).catch(error => setError(friendlyError(error, 'Could not mark live notifications as read.')))} title="Mark live notifications as read" className="inline-flex min-h-9 items-center gap-1 rounded-full bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-700"><Bell size={13}/>{notificationCount} new</button>}
      <div className="relative">
        <button type="button" aria-disabled={!canGoLive} onClick={() => canGoLive ? onOpenGoLive() : setShowLockedHint(true)} className={`inline-flex min-h-10 items-center gap-2 rounded-md px-4 text-sm font-semibold ${canGoLive ? 'bg-[#E41E3F] text-white hover:bg-[#C8102E]' : 'cursor-not-allowed bg-[#E4E6EB] text-[#65676B]'}`}>{!canGoLive && <LockKeyhole size={15}/>} {goLiveLabel}</button>
        {showLockedHint && !canGoLive && <div role="status" className="absolute right-0 top-full z-20 mt-2 w-64 rounded-md border border-[#DADDE1] bg-white px-3 py-2 text-xs font-semibold text-[#1A1A1A] shadow-sm">Your Go Live access is blocked. Contact an admin.<button type="button" onClick={() => setShowLockedHint(false)} aria-label="Dismiss message" className="ml-2 text-slate-500 underline">Dismiss</button></div>}
      </div>
    </header>
    <label className="flex min-h-11 items-center gap-2 rounded-full border border-[#DADDE1] bg-white px-4"><Search size={18} className="shrink-0 text-slate-500"/><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search live videos and people" className="min-w-0 flex-1 bg-transparent text-sm outline-none" aria-label="Search stream titles and creators"/></label>
    <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" role="tablist" aria-label="Live categories">
      {(['All', ...LIVE_CATEGORIES] as CategoryFilter[]).map(item => <button key={item} type="button" role="tab" aria-selected={category === item} onClick={() => setCategory(item)} className={category === item ? 'min-h-9 shrink-0 whitespace-nowrap rounded-full bg-[#0B5C3F] px-3.5 text-[13px] font-semibold text-white' : 'min-h-9 shrink-0 whitespace-nowrap rounded-full bg-white px-3.5 text-[13px] font-semibold text-[#1A1A1A] ring-1 ring-[#DADDE1] hover:bg-[#F0F2F5]'}>{item}</button>)}
    </div>
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#DADDE1] bg-white p-2">
      <div className="flex gap-1"><button type="button" onClick={() => setFeed('all')} className={feed === 'all' ? 'min-h-9 rounded-md bg-[#E7F1EC] px-4 text-sm font-semibold text-[#0B5C3F]' : 'min-h-9 rounded-md px-4 text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5]'}>All live</button><button type="button" onClick={() => setFeed('following')} className={feed === 'following' ? 'min-h-9 rounded-md bg-[#E7F1EC] px-4 text-sm font-semibold text-[#0B5C3F]' : 'min-h-9 rounded-md px-4 text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5]'}>Following</button></div>
      <label className="ml-auto flex min-h-10 items-center gap-1.5 text-xs font-semibold text-slate-600"><MapPin size={15}/><span className="hidden sm:inline">Location</span><select value={location} onChange={event => setLocation(event.target.value as LocationFilter)} className="max-w-[145px] rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs"><option>All Locations</option><option>Near Me</option>{LIVE_LOCATIONS.map(item => <option key={item} value={item}>{item}</option>)}</select></label>
    </div>
    {loading ? <div className="rounded-lg border border-[#DADDE1] bg-white py-8 text-center text-sm text-[#65676B]">Loading…</div> : error ? <p role="alert" className="rounded-md bg-rose-50 p-3 text-sm text-rose-700">{error}</p> : shownStreams.length === 0 ? <div className="rounded-lg border border-[#DADDE1] bg-white px-4 py-10 text-center text-sm font-semibold text-[#65676B]">No one is live right now.</div> : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {shownStreams.map(stream => <article key={stream.id} className="overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
        <button type="button" onClick={() => onWatchLive(stream)} className="relative flex aspect-video w-full items-end bg-[#1A1A1A] p-3 text-left text-white overflow-hidden">
          {stream.thumbnailUrl ? (
            <img src={stream.thumbnailUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
          ) : (
            <div className="absolute inset-0 grid place-items-center"><UserAvatar src={stream.hostAvatar} name={stream.hostName} size={72} /></div>
          )}
          <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/70 to-transparent" />
          <span className="absolute z-10 left-3 top-3 rounded bg-[#E41E3F] px-2 py-0.5 text-[11px] font-bold uppercase">Live</span>
          <span className="absolute z-10 right-3 top-3 rounded-full bg-black/60 px-2 py-1 text-xs font-bold"><Eye size={13} className="mr-1 inline"/>{stream.viewersCount || 0}</span>
          <span className="relative z-10 line-clamp-2 text-[15px] font-semibold">{stream.title || `${stream.hostName} is live`}</span>
        </button>
        <div className="space-y-2.5 p-3">
          <div className="flex items-center gap-2"><UserAvatar src={stream.hostAvatar} name={stream.hostName} size={40} /><div className="min-w-0 flex-1"><p className="truncate text-sm font-bold text-slate-900">{stream.hostName}{stream.hostId === user?.id && <span className="ml-1.5 rounded bg-[#F0F2F5] px-1.5 py-0.5 text-[11px] font-semibold text-[#65676B]">You</span>}</p><p className="truncate text-xs text-slate-500">{stream.location ? `Live from ${stream.location}` : 'Live now'}</p></div></div>
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="rounded-full bg-[#F0F2F5] px-2.5 py-1 text-xs font-semibold text-[#1A1A1A]">{stream.category || 'Just Chatting'}</span>{stream.location && <span className="flex items-center gap-1 text-xs text-slate-500"><MapPin size={13}/>{stream.location}</span>}<LiveUserActions targetUserId={stream.hostId} targetName={stream.hostName} streamId={stream.id} compact/></div>
          <button type="button" onClick={() => onWatchLive(stream)} className="min-h-9 w-full rounded-md bg-[#0B5C3F] text-sm font-semibold text-white hover:bg-[#094A33]">Watch</button>
        </div>
      </article>)}
    </div>}
    <UpcomingLives hiddenHostIds={[...blockedIds, ...blockedByIds]} onOpenProfile={onViewProfile} />
  </main>;
};
