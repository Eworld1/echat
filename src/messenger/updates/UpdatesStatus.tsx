/**
 * Echat Chat > Updates (WhatsApp style): search, then "Status" with My status, Add channel status, and one row per
 * friend with active statuses (recent first, viewed below), then active statuses of channels I follow.
 * Personal statuses are the existing Echat statuses (StoriesBar: same data, privacy, viewer, creation, "seen").
 * Channel statuses are their own thing (server/channels.ts): only a channel's owner and admins share them, only
 * followers see them, and they end after 24 hours.
 */
import { rememberedManagedChannels } from '../../services/channels';
import { deleteChannelItem, onChannelItemPosted, queueChannelItem, retryChannelItem, useChannelOutbox } from '../../services/channelOutbox';
import { isTemporaryError } from '../../services/retry';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ChevronRight, ImagePlus, Loader2, Megaphone, Pencil, Plus, Radio, Search, Star, Trash2, Type, X } from 'lucide-react';
import { StoriesBar, type ChatStatusApi, type StoryGroup } from '../../components/StoriesBar';
import { UserAvatar } from '../../components/UserAvatar';
import { CHANNEL_EVENT, channelsApi, newChannelClientId, type Channel, type ChannelEventDetail, type ChannelStatus, type ChannelStatusGroup } from '../../services/channels';
import { api as serverApi } from '../../services/api';
import { PHOTO_ACCEPT, uploadPhoto } from '../../services/photoUpload';
import { friendlyError } from '../../services/friendlyError';
import { newChatAction } from '../../services/statusPrivacy';
import { echatConfirm } from '../../components/EchatDialog';
import { useBackButton } from '../../hooks/useBackButton';
import { PlusBadge, STATUS_GREEN, StatusRing, statusAgo } from './StatusParts';
import { ChatBrandLine } from '../EchatChatParts';

const ChannelPhoto: React.FC<{ photo?: string; name: string; size: number }> = ({ photo, name, size }) => (
  photo
    ? <img src={photo} alt="" className="h-full w-full rounded-full object-cover" style={{ width: size, height: size }} />
    : <span role="img" aria-label={name} className="grid place-items-center rounded-full bg-[#E4E6EB] text-[#65676B]" style={{ width: size, height: size }}><Megaphone size={Math.round(size * 0.46)} strokeWidth={2.25} /></span>
);

/** Light-grey round icon button (camera / pencil on the status rows). */
const RoundButton: React.FC<{ label: string; onClick: () => void; testId: string; children: React.ReactNode }> = ({ label, onClick, testId, children }) => (
  <button type="button" onClick={onClick} aria-label={label} title={label} data-testid={testId} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#F0F2F5] text-[#1A1A1A] transition-colors hover:bg-[#E4E6EB] active:scale-95">{children}</button>
);

/* ---------- channel statuses: data and "seen" (kept on this phone, like personal statuses) ---------- */
const CHANNEL_SEEN_KEY = 'echat_seen_channel_statuses';
const readChannelSeen = () => { try { return new Set(JSON.parse(localStorage.getItem(CHANNEL_SEEN_KEY) || '[]') as string[]); } catch { return new Set<string>(); } };

function useChannelStatuses(now: number) {
  const [groups, setGroups] = useState<ChannelStatusGroup[]>([]);
  const [seen, setSeen] = useState<Set<string>>(readChannelSeen);
  const load = useCallback(() => { void channelsApi.statuses().then(setGroups).catch(() => {}); }, []);
  useEffect(() => {
    let timer = 0;
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(load, 400); };
    const onChannel = (event: Event) => {
      const type = (event as CustomEvent<ChannelEventDetail>).detail?.type;
      if (type === 'channel_status' || type === 'channel_deleted' || type === 'channel_updated') later();
    };
    const onVisible = () => { if (!document.hidden) later(); };
    load();
    window.addEventListener(CHANNEL_EVENT, onChannel);
    window.addEventListener('online', later);
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearTimeout(timer); window.removeEventListener(CHANNEL_EVENT, onChannel); window.removeEventListener('online', later); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);
  // Expired statuses leave by themselves (the server never sends them, this covers the time the screen is open).
  const active = useMemo(() => groups
    .map(group => ({ ...group, statuses: group.statuses.filter(status => status.expiresAt > now) }))
    .filter(group => group.statuses.length > 0), [groups, now]);
  const markSeen = useCallback((id: string) => setSeen(current => {
    if (current.has(id)) return current;
    const next = new Set(current); next.add(id);
    try { localStorage.setItem(CHANNEL_SEEN_KEY, JSON.stringify([...next].slice(-500))); } catch { /* storage unavailable */ }
    return next;
  }), []);
  return { groups: active, seen, markSeen, reload: load };
}

/* ---------- the page ---------- */
export const UpdatesStatusPage: React.FC<{ newStatus?: number }> = ({ newStatus }) => {
  const [query, setQuery] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    // Every minute, and at once when the app comes back to the front: expired statuses leave.
    const tick = () => { if (!document.hidden) setClock(Date.now()); };
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  const channel = useChannelStatuses(clock);
  const [viewer, setViewer] = useState<{ groups: ChannelStatusGroup[]; index: number } | null>(null);
  const [flow, setFlow] = useState<{ mode: 'media' | 'text' | null } | null>(null);
  const [toast, setToast] = useState('');
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 3500); return () => window.clearTimeout(timer); }, [toast]);
  const search = query.trim().toLowerCase();

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-white" data-testid="updates-tab">
      <div className="px-4 pb-2 pt-1">
        <label className="flex h-10 items-center gap-2.5 rounded-full bg-[#F0F2F5] px-4 focus-within:ring-2 focus-within:ring-[#0B5C3F]/25">
          <Search size={18} className="shrink-0 text-[#65676B]" />
          <input type="search" value={query} onChange={event => setQuery(event.target.value.slice(0, 60))} placeholder="Search" aria-label="Search status updates" data-testid="updates-search" className="min-w-0 flex-1 bg-transparent text-[16px] text-[#1A1A1A] outline-none placeholder:text-[#65676B]" />
        </label>
      </div>
      <div data-testid="status-tab">
        <h2 className="px-4 pb-1 pt-2 text-[22px] font-extrabold text-[#1A1A1A]">Status</h2>
        <React.Suspense fallback={<div className="h-[150px]" />}>
          <StoriesBar surface="chat" createRequest={newStatus} renderChat={api => (
            <StatusList api={api} search={search} channelGroups={channel.groups} channelSeen={channel.seen}
              onOpenChannel={index => setViewer({ groups: channel.groups, index })}
              onAddChannelStatus={mode => setFlow({ mode })} />
          )} />
        </React.Suspense>
        <WaitingStatuses onPosted={channel.reload} />
        <ChatBrandLine />
      </div>
      {viewer && <ChannelStatusViewer groups={viewer.groups} start={viewer.index} seen={channel.seen} onSeen={channel.markSeen}
        onClose={() => setViewer(null)} onDeleted={() => { setViewer(null); channel.reload(); setToast('Status deleted'); }} />}
      {flow && <ChannelStatusFlow mode={flow.mode} onClose={() => setFlow(null)} onShared={(name, queued) => { setFlow(null); channel.reload(); setToast(queued ? `Your status for ${name} will be shared when you're back online.` : `Shared to ${name}. It disappears after 24 hours.`); }} />}
      {toast && <div role="status" aria-live="polite" data-testid="updates-toast" className="fixed bottom-[calc(96px+env(safe-area-inset-bottom))] left-1/2 z-[230] max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-xl bg-[#1A1A1A] px-4 py-2.5 text-[14px] font-medium text-white">{toast}</div>}
    </div>
  );
};

const latestOf = (group: StoryGroup) => group.stories[group.stories.length - 1];
const matches = (search: string, ...texts: (string | undefined)[]) => !search || texts.some(text => (text || '').toLowerCase().includes(search));

const StatusList: React.FC<{
  api: ChatStatusApi; search: string; channelGroups: ChannelStatusGroup[]; channelSeen: Set<string>;
  onOpenChannel: (index: number) => void; onAddChannelStatus: (mode: 'media' | 'text' | null) => void;
}> = ({ api, search, channelGroups, channelSeen, onOpenChannel, onAddChannelStatus }) => {
  const own = api.ownGroup;
  const friends = api.otherGroups.filter(group => matches(search, group.authorName, ...group.stories.map(story => story.caption || story.text)));
  const recent = friends.filter(group => group.stories.some(story => !api.isSeen(story)));
  const viewed = friends.filter(group => group.stories.every(story => api.isSeen(story)));
  const channels = channelGroups.map((group, index) => ({ group, index })).filter(({ group }) => matches(search, group.channel.name, ...group.statuses.map(status => status.text)));
  const friendRow = (group: StoryGroup) => {
    const seen = group.stories.map(api.isSeen);
    return (
      <button key={group.authorId} type="button" onClick={() => api.open(group.authorId)} data-testid="status-friend-row" data-seen={seen.every(Boolean) ? 'true' : 'false'}
        className="flex min-h-[72px] w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F5F6F7] active:bg-[#F0F2F5]">
        <StatusRing seen={seen} size={56} testId="status-friend-ring"><UserAvatar src={group.authorAvatar} name={group.authorName || 'Echat user'} size={48} /></StatusRing>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16px] font-semibold text-[#1A1A1A]">{group.authorName || 'Echat user'}</span>
          <span className="block text-[13px] text-[#65676B]" data-testid="status-friend-time">{statusAgo(latestOf(group)?.createdAt || api.now, api.now)}</span>
        </span>
        {group.stories.some(story => story.closeFriends) && <span title="Close friends" aria-label="Close friends" data-testid="story-close-friends" className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-white" style={{ background: STATUS_GREEN }}><Star size={12} fill="currentColor" /></span>}
      </button>
    );
  };
  return (
    <div>
      {!search && <>
        {/* My status */}
        <div className="flex items-center gap-3 px-4 py-2" data-testid="updates-my-status-row">
          <button type="button" onClick={() => (own ? api.open(own.authorId) : api.createMenu())} data-testid="updates-my-status" className="flex min-w-0 flex-1 items-center gap-3 text-left">
            <span className="relative shrink-0">
              {own
                ? <StatusRing seen={own.stories.map(() => false)} size={56} testId="my-status-ring"><UserAvatar src={api.me.avatar} name={api.me.name} size={48} /></StatusRing>
                : <span className="block p-1"><UserAvatar src={api.me.avatar} name={api.me.name} size={48} /><PlusBadge /></span>}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[16px] font-bold text-[#1A1A1A]">My status</span>
              <span className="block truncate text-[13px] text-[#65676B]" data-testid="my-status-text">{own ? statusAgo(latestOf(own).createdAt, api.now) : 'Tap to add status update'}</span>
            </span>
          </button>
          <RoundButton label="Photo or video status" onClick={api.camera} testId="updates-status-camera"><Camera size={19} /></RoundButton>
          <RoundButton label="Text status" onClick={api.text} testId="updates-status-text"><Pencil size={18} /></RoundButton>
        </div>
        {/* Add channel status (separate from my personal status) */}
        <div className="flex items-center gap-3 px-4 py-2" data-testid="updates-channel-status-row">
          <button type="button" onClick={() => onAddChannelStatus(null)} data-testid="updates-add-channel-status" className="flex min-w-0 flex-1 items-center gap-3 text-left">
            <span className="relative block shrink-0 p-1">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><Radio size={22} /></span>
              <PlusBadge />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[16px] font-bold text-[#1A1A1A]">Add channel status</span>
              <span className="block truncate text-[13px] text-[#65676B]">Disappears after 24 hours</span>
            </span>
          </button>
          <RoundButton label="Photo or video channel status" onClick={() => onAddChannelStatus('media')} testId="channel-status-camera"><Camera size={19} /></RoundButton>
          <RoundButton label="Text channel status" onClick={() => onAddChannelStatus('text')} testId="channel-status-text"><Pencil size={18} /></RoundButton>
        </div>
      </>}
      {recent.length > 0 && <p className="px-4 pb-1 pt-3 text-[14px] font-semibold text-[#65676B]">Recent updates</p>}
      {recent.map(friendRow)}
      {viewed.length > 0 && <p className="px-4 pb-1 pt-3 text-[14px] font-semibold text-[#65676B]">Viewed updates</p>}
      {viewed.map(friendRow)}
      {channels.length > 0 && <p className="px-4 pb-1 pt-3 text-[14px] font-semibold text-[#65676B]">Channel statuses</p>}
      {channels.map(({ group, index }) => {
        const seen = group.statuses.map(status => channelSeen.has(status.id));
        return (
          <button key={group.channel.id} type="button" onClick={() => onOpenChannel(index)} data-testid="status-channel-row" data-seen={seen.every(Boolean) ? 'true' : 'false'}
            className="flex min-h-[72px] w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F5F6F7] active:bg-[#F0F2F5]">
            <StatusRing seen={seen} size={56}><ChannelPhoto photo={group.channel.photo} name={group.channel.name} size={48} /></StatusRing>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[16px] font-semibold text-[#1A1A1A]">{group.channel.name}</span>
              <span className="block text-[13px] text-[#65676B]">{statusAgo(group.statuses[group.statuses.length - 1].createdAt, api.now)}</span>
            </span>
          </button>
        );
      })}
      {search && !recent.length && !viewed.length && !channels.length && <p className="px-4 py-8 text-center text-[14px] text-[#65676B]" data-testid="updates-search-empty">No status updates match.</p>}
    </div>
  );
};

/* ---------- viewing channel statuses ---------- */
const STATUS_SECONDS = 5;

const ChannelStatusViewer: React.FC<{
  groups: ChannelStatusGroup[]; start: number; seen: Set<string>;
  onSeen: (id: string) => void; onClose: () => void; onDeleted: () => void;
}> = ({ groups, start, seen, onSeen, onClose, onDeleted }) => {
  useBackButton(true, onClose, 'channel-status-viewer');
  const firstUnseen = (index: number) => Math.max(0, groups[index]?.statuses.findIndex(status => !seen.has(status.id)) ?? 0);
  const [groupIndex, setGroupIndex] = useState(start);
  const [statusIndex, setStatusIndex] = useState(() => firstUnseen(start));
  const [videoProgress, setVideoProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const group = groups[groupIndex];
  const status: ChannelStatus | undefined = group?.statuses[statusIndex];
  const next = useCallback(() => {
    if (!group) return onClose();
    if (statusIndex + 1 < group.statuses.length) setStatusIndex(statusIndex + 1);
    else if (groupIndex + 1 < groups.length) { setGroupIndex(groupIndex + 1); setStatusIndex(0); }
    else onClose();
  }, [group, groupIndex, groups.length, statusIndex, onClose]);
  const previous = () => {
    if (statusIndex > 0) setStatusIndex(statusIndex - 1);
    else if (groupIndex > 0) { setGroupIndex(groupIndex - 1); setStatusIndex(groups[groupIndex - 1].statuses.length - 1); }
  };
  useEffect(() => { if (status) onSeen(status.id); setVideoProgress(0); setError(''); }, [status, onSeen]);
  useEffect(() => {
    if (!status || status.kind === 'video' || busy) return;
    const timer = window.setTimeout(next, STATUS_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [status, next, busy]);
  if (!group || !status) return null;
  const remove = async () => {
    if (!(await echatConfirm({ title: 'Delete this status?', message: 'Followers will no longer see it.', confirmLabel: 'Delete', danger: true }))) return;
    setBusy(true);
    try { await channelsApi.deleteStatus(group.channel.id, status.id); onDeleted(); }
    catch (err) { setError(friendlyError(err, 'Could not delete the status. Please try again.')); setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[220] flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={`${group.channel.name} channel status`} data-testid="channel-status-viewer">
      <div className="absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/60 to-transparent px-3 pb-6 pt-[max(10px,env(safe-area-inset-top))]">
        <div className="flex gap-1" aria-hidden="true">
          {group.statuses.map((item, index) => (
            <span key={item.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/35">
              {index < statusIndex && <span className="block h-full w-full bg-white" />}
              {index === statusIndex && (status.kind === 'video'
                ? <span className="block h-full origin-left bg-white" style={{ transform: `scaleX(${videoProgress})` }} />
                : <span key={`${status.id}-${busy}`} className="ec-status-progress block h-full w-full bg-white" style={{ animationDuration: `${STATUS_SECONDS}s`, animationPlayState: busy ? 'paused' : 'running' }} />)}
            </span>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3">
          <span className="block h-10 w-10 shrink-0 overflow-hidden rounded-full"><ChannelPhoto photo={group.channel.photo} name={group.channel.name} size={40} /></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold">{group.channel.name}</span>
            <span className="block text-[12px] text-white/80">{statusAgo(status.createdAt)}</span>
          </span>
          {status.canDelete && <button type="button" onClick={() => void remove()} disabled={busy} aria-label="Delete status" data-testid="channel-status-delete" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><Trash2 size={20} /></button>}
          <button type="button" onClick={onClose} aria-label="Close" data-testid="channel-status-close" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><X size={22} /></button>
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center" data-testid="channel-status-content" data-kind={status.kind}>
        {status.kind === 'text' && <div className="flex h-full w-full items-center justify-center px-8 text-center" style={{ background: status.background || STATUS_GREEN }}><p className="whitespace-pre-wrap break-words text-[26px] font-semibold leading-snug">{status.text}</p></div>}
        {status.kind === 'image' && status.media && <img src={status.media.url} alt="" className="max-h-full max-w-full object-contain" />}
        {status.kind === 'video' && status.media && <video key={status.id} src={status.media.url} autoPlay playsInline className="max-h-full max-w-full"
          onError={() => setError('This video is not available.')}
          onTimeUpdate={event => { const video = event.currentTarget; if (video.duration) setVideoProgress(Math.min(1, video.currentTime / video.duration)); }}
          onEnded={next} />}
        {/* Tap the left side for the previous status, the right side for the next one. */}
        <button type="button" onClick={previous} aria-label="Previous status" className="absolute inset-y-0 left-0 w-1/3" />
        <button type="button" onClick={next} aria-label="Next status" data-testid="channel-status-next" className="absolute inset-y-0 right-0 w-2/3" />
      </div>
      {(status.kind !== 'text' && status.text) && <p className="shrink-0 bg-black/60 px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3 text-center text-[15px]">{status.text}</p>}
      {error && <p role="alert" className="absolute inset-x-4 bottom-[max(24px,env(safe-area-inset-bottom))] rounded-lg bg-white px-3 py-2 text-center text-[14px] font-medium text-[#C62828]">{error}</p>}
    </div>
  );
};

/* ---------- sharing a channel status ---------- */
const BACKGROUNDS = ['#0B5C3F', '#1A1A1A', '#1D4ED8', '#7E22CE', '#C2410C', '#BE123C'];
type Managed = Pick<Channel, 'id' | 'name' | 'photo'>;
/** The channels I run, remembered on this phone (services/channels): a channel status can be written offline. */
const savedManaged = (): Managed[] | null => rememberedManagedChannels();

/**
 * Add channel status: my channels (owner or admin, not suspended) -> which channel (if more than one) ->
 * photo / video or text -> share. People who run no channel get a short explanation and a way to make one.
 */
/** Channel statuses waiting for the internet (or refused), under Status: state, Retry / Delete. */
const WaitingStatuses: React.FC<{ onPosted: () => void }> = ({ onPosted }) => {
  const waiting = useChannelOutbox(undefined, 'status');
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => { const update = () => setOnline(navigator.onLine !== false); window.addEventListener('online', update); window.addEventListener('offline', update); return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); }; }, []);
  useEffect(() => onChannelItemPosted(item => { if (item.what === 'status') onPosted(); }), [onPosted]);
  if (!waiting.length) return null;
  return (
    <div className="mx-4 mb-3 space-y-1.5" data-testid="channel-status-waiting">
      {waiting.map(item => (
        <div key={item.id} data-testid="channel-status-waiting-item" data-state={item.state} className="flex items-start gap-2 rounded-lg bg-[#F0F2F5] px-3 py-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-semibold text-[#1A1A1A]">Status for {item.channelName || 'your channel'}{item.text ? `: ${item.text}` : item.files.length ? ' (photo or video)' : ''}</span>
            <span className={`mt-0.5 flex items-center gap-1 text-[12px] font-semibold ${item.state === 'failed' ? 'text-[#C62828]' : 'text-[#667781]'}`}>
              {item.state === 'sending' && <Loader2 size={12} className="animate-spin" />}
              {item.state === 'failed' ? `Not shared${item.error ? `: ${item.error}` : ''}` : item.state === 'sending' ? 'Sharing…' : online ? 'Waiting to share…' : 'Waiting for connection'}
            </span>
          </span>
          {item.state === 'failed' && <button type="button" onClick={() => retryChannelItem(item.id)} className="shrink-0 text-[13px] font-semibold text-[#0B5C3F]">Retry</button>}
          {item.state !== 'sending' && <button type="button" onClick={() => deleteChannelItem(item.id)} aria-label="Delete waiting status" className="shrink-0 text-[13px] font-semibold text-[#65676B]">Delete</button>}
        </div>
      ))}
    </div>
  );
};

const ChannelStatusFlow: React.FC<{ mode: 'media' | 'text' | null; onClose: () => void; onShared: (channelName: string, queued?: boolean) => void }> = ({ mode: firstMode, onClose, onShared }) => {
  useBackButton(true, onClose, 'channel-status-flow');
  // Offline: the channels remembered from the last visit (the status then waits and goes when back online).
  const [managed, setManaged] = useState<Managed[] | null>(() => (navigator.onLine === false ? savedManaged() : null));
  const [loadError, setLoadError] = useState('');
  const [channel, setChannel] = useState<Managed | null>(() => { const saved = navigator.onLine === false ? savedManaged() : null; return saved && saved.length === 1 ? saved[0] : null; });
  const [mode, setMode] = useState(firstMode);
  const load = useCallback(() => {
    setLoadError('');
    channelsApi.mine().then(list => {
      const mine = list.filter(item => (item.role === 'owner' || item.role === 'admin') && item.status === 'active').map(({ id, name, photo }) => ({ id, name, photo }));
      setManaged(mine);
      if (mine.length === 1) setChannel(current => current || mine[0]);
    }).catch(err => {
      // No connection: use the channels remembered on this phone, quietly.
      const saved = savedManaged();
      if (saved) { setManaged(saved); if (saved.length === 1) setChannel(current => current || saved[0]); return; }
      setLoadError(friendlyError(err, 'Could not load your channels. Please try again.'));
    });
  }, []);
  useEffect(load, [load]);

  if (channel && mode) return <ChannelStatusComposer channel={channel} mode={mode} onClose={onClose} onShared={queued => onShared(channel.name, queued)} />;
  const sheet = (title: string, body: React.ReactNode) => (
    <div className="fixed inset-0 z-[216] flex items-end justify-center bg-black/50 sm:items-center" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="max-h-[85dvh] w-full max-w-sm overflow-y-auto rounded-t-2xl bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-2xl" onClick={event => event.stopPropagation()} data-testid="channel-status-sheet">
        <div className="flex items-center justify-between pb-1"><h2 className="px-1 text-[17px] font-bold text-[#1A1A1A]">{title}</h2><button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={18} /></button></div>
        {body}
      </div>
    </div>
  );
  if (loadError) return sheet('Add channel status', <div className="px-1 py-2"><p role="alert" className="text-[14px] text-[#C62828]">{loadError}</p><button type="button" onClick={load} className="mt-3 h-10 w-full rounded-full bg-[#F0F2F5] text-[15px] font-semibold text-[#1A1A1A]">Try again</button></div>);
  if (!managed) return sheet('Add channel status', <p className="flex items-center gap-2 px-1 py-4 text-[14px] text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading your channels…</p>);
  if (!managed.length) return sheet('Add channel status', (
    <div className="px-1 pb-1" data-testid="channel-status-no-channel">
      <p className="text-[14px] leading-relaxed text-[#3A3B3C]">You don't run a channel yet. Channel statuses are shared by a channel's owner and admins, and they disappear after 24 hours.</p>
      <button type="button" onClick={() => { onClose(); newChatAction('channel'); }} data-testid="channel-status-create-channel" className="mt-4 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]"><Plus size={18} />Create a channel</button>
    </div>
  ));
  if (!channel) return sheet('Choose a channel', (
    <ul data-testid="channel-status-pick">
      {managed.map(item => (
        <li key={item.id}><button type="button" onClick={() => setChannel(item)} data-testid="channel-status-pick-item" className="flex min-h-14 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-[#F0F2F5]">
          <span className="block h-10 w-10 shrink-0 overflow-hidden rounded-full"><ChannelPhoto photo={item.photo} name={item.name} size={40} /></span>
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[#1A1A1A]">{item.name}</span>
          <ChevronRight size={18} className="text-[#8A8D91]" />
        </button></li>
      ))}
    </ul>
  ));
  return sheet(`Status for ${channel.name}`, (
    <div data-testid="channel-status-kind">
      <button type="button" onClick={() => setMode('media')} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#F0F2F5]"><Camera size={18} /></span>Photo or video</button>
      <button type="button" onClick={() => setMode('text')} className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]"><span className="grid h-9 w-9 place-items-center rounded-full bg-[#F0F2F5]"><Type size={18} /></span>Text</button>
    </div>
  ));
};

const ChannelStatusComposer: React.FC<{ channel: Managed; mode: 'media' | 'text'; onClose: () => void; onShared: (queued?: boolean) => void }> = ({ channel, mode, onClose, onShared }) => {
  const [text, setText] = useState('');
  const [background, setBackground] = useState(BACKGROUNDS[0]);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const clientId = useRef(newChannelClientId());
  const uploaded = useRef<{ file: File; url: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : ''), [file]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const kind: 'image' | 'video' | null = file ? (file.type.startsWith('video/') ? 'video' : 'image') : null;
  const pick = (list: FileList | null) => {
    const chosen = list?.[0];
    if (!chosen) return;
    if (!chosen.type.startsWith('image/') && !chosen.type.startsWith('video/')) { setError('Choose a photo or a video.'); return; }
    setError(''); setFile(chosen);
  };
  const share = async () => {
    if (busy) return;
    setError('');
    if (mode === 'text' && !text.trim()) { setError('Write something for your channel status.'); return; }
    if (mode === 'media' && (!file || !kind)) { setError('Choose a photo or video first.'); return; }
    // No connection (or it drops on the way): the status waits on this phone (with its photo / video) and is
    // shared by itself when the internet is back, with the same clientId (never twice).
    const queueIt = () => {
      const done = file && uploaded.current?.file === file ? uploaded.current.url : '';
      queueChannelItem({ id: clientId.current, channelId: channel.id, channelName: channel.name, what: 'status', text: text.trim(),
        files: file ? [{ file, ...(done && kind ? { media: { url: done, kind } } : {}) }] : [], ...(mode === 'text' ? { background } : {}) });
      onShared(true);
    };
    if (!navigator.onLine) { queueIt(); return; }
    try {
      if (mode === 'text') {
        if (!text.trim()) { setError('Write something for your channel status.'); return; }
        setBusy('Sharing…');
        await channelsApi.addStatus(channel.id, { kind: 'text', text: text.trim(), background, clientId: clientId.current });
      } else {
        if (!file || !kind) { setError('Choose a photo or video first.'); return; }
        let url = uploaded.current?.file === file ? uploaded.current.url : '';
        if (!url) {
          setBusy(kind === 'video' ? 'Uploading video…' : 'Uploading photo…');
          url = kind === 'image' ? await uploadPhoto(file, 'echat/channels') : (await serverApi.uploadReelFile(file, percent => setBusy(`Uploading video… ${Math.round(percent)}%`))).url;
          uploaded.current = { file, url };
        }
        setBusy('Sharing…');
        await channelsApi.addStatus(channel.id, { kind, text: text.trim(), media: { url, kind }, clientId: clientId.current });
      }
      onShared();
    } catch (err) {
      if (isTemporaryError(err)) { queueIt(); return; }
      setError(friendlyError(err, 'Could not share the channel status. Please try again.'));
    }
    finally { setBusy(''); }
  };
  return (
    <div className="fixed inset-0 z-[216] flex flex-col bg-white" role="dialog" aria-modal="true" aria-label="Channel status" data-testid="channel-status-composer" data-mode={mode}>
      <header className="flex shrink-0 items-center gap-2 border-b border-[#E4E6EB] px-2 pb-2 pt-[max(8px,env(safe-area-inset-top))]">
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={22} /></button>
        <span className="min-w-0 flex-1">
          <span className="block text-[16px] font-bold text-[#1A1A1A]">Channel status</span>
          <span className="block truncate text-[13px] text-[#65676B]">{channel.name} · disappears after 24 hours</span>
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {mode === 'text' ? <>
          <div className="mx-4 mt-4 flex min-h-[260px] flex-1 items-center justify-center rounded-2xl p-6" style={{ background }}>
            <textarea value={text} onChange={event => { setText(event.target.value.slice(0, 700)); setError(''); }} placeholder="Type a status" aria-label="Status text" data-testid="channel-status-input" rows={4}
              style={{ fontSize: 24, lineHeight: 1.3 }} className="w-full resize-none bg-transparent text-center font-semibold text-white outline-none placeholder:text-white/70" />
          </div>
          <div className="flex justify-center gap-3 px-4 py-4" role="radiogroup" aria-label="Background colour">
            {BACKGROUNDS.map(color => <button key={color} type="button" role="radio" aria-checked={background === color} aria-label={`Background ${color}`} onClick={() => setBackground(color)}
              className={`h-9 w-9 rounded-full ${background === color ? 'ring-2 ring-[#1A1A1A] ring-offset-2' : ''}`} style={{ background: color }} />)}
          </div>
        </> : <>
          <input ref={fileRef} type="file" accept={`${PHOTO_ACCEPT},video/*`} className="hidden" data-testid="channel-status-file" onChange={event => { pick(event.target.files); event.target.value = ''; }} />
          <div className="mx-4 mt-4 flex min-h-[260px] flex-1 items-center justify-center overflow-hidden rounded-2xl bg-[#F0F2F5]">
            {!file && <button type="button" onClick={() => fileRef.current?.click()} data-testid="channel-status-choose" className="flex flex-col items-center gap-2 p-6 text-[15px] font-semibold text-[#1A1A1A]"><span className="grid h-14 w-14 place-items-center rounded-full bg-white text-[#0B5C3F]"><ImagePlus size={26} /></span>Choose a photo or video</button>}
            {file && kind === 'image' && <img src={preview} alt="" className="max-h-[55dvh] max-w-full object-contain" />}
            {file && kind === 'video' && <video src={preview} controls playsInline className="max-h-[55dvh] max-w-full" />}
          </div>
          {file && <button type="button" onClick={() => fileRef.current?.click()} className="mx-auto mt-2 text-[14px] font-semibold text-[#0B5C3F]">Choose another</button>}
          <label className="mx-4 mt-3 block">
            <span className="sr-only">Caption</span>
            <input value={text} onChange={event => setText(event.target.value.slice(0, 700))} placeholder="Add a caption" data-testid="channel-status-caption" className="h-11 w-full rounded-full bg-[#F0F2F5] px-4 text-[15px] text-[#1A1A1A] outline-none focus:ring-2 focus:ring-[#0B5C3F]/25" />
          </label>
        </>}
        {error && <p role="alert" className="mx-4 mt-3 rounded-lg bg-[#FDECEA] px-3 py-2 text-[14px] font-medium text-[#C62828]">{error}</p>}
      </div>
      <div className="shrink-0 border-t border-[#E4E6EB] px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
        <button type="button" onClick={() => void share()} disabled={Boolean(busy)} data-testid="channel-status-share" className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-70">
          {busy ? <><Loader2 size={18} className="animate-spin" />{busy}</> : 'Share'}
        </button>
      </div>
    </div>
  );
};

