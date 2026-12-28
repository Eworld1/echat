/**
 * Echat Channels screens (Echat Chat > Updates, below Status). Only Echat Chat shows these.
 * - ChannelsSection: the channels I follow / own, suggestions, Find and New channel buttons.
 * - DiscoverScreen, CreateChannelScreen, ChannelScreen (updates), ChannelInfo (details, admins, report).
 * Every screen closes with the phone's Back button (useBackButton).
 */
import { deleteChannelItem, onChannelItemPosted, queueChannelItem, retryChannelItem, useChannelOutbox } from '../../services/channelOutbox';
import { isTemporaryError, withRetry } from '../../services/retry';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, BarChart3, Bell, BellOff, Camera, Share2, Check, ChevronRight, Copy, FileText, Flag, Languages, Loader2, LogOut, Megaphone, MoreVertical, Paperclip, Pencil, Play, Plus, Search, SendHorizontal, ShieldCheck, Smile, Trash2, UserMinus, UserPlus, X } from 'lucide-react';
import { CHANNEL_EVENT, CHANNEL_REACTIONS, REPORT_REASONS, channelLink, channelsApi, type ChannelInsights, newChannelClientId, type Channel, type ChannelEventDetail, type ChannelMedia, type ChannelPerson, type ChannelPost } from '../../services/channels';
import { api } from '../../services/api';
import { PHOTO_ACCEPT, uploadPhoto } from '../../services/photoUpload';
import { cloudinaryVideoPoster } from '../../services/upload';
import { friendlyError } from '../../services/friendlyError';
import { echatConfirm, echatCopyLink } from '../../components/EchatDialog';
import { UserAvatar } from '../../components/UserAvatar';
import { ChatMediaViewer, type ChatMediaItem } from '../../components/ChatMediaViewer';
import { useBackButton } from '../../hooks/useBackButton';
import { useAuth } from '../../context/AuthContext';
import { useMessageTranslation, useTranslateAction } from '../../components/chat/MessageTranslation';
import { inferredMimeType } from '../../pages/MessagesPage';

const GREEN = '#0B5C3F';
const MAX_FILES = 10;
const DOC_ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip';

/** Channel photo, or the grey channel icon when there is none (never a made-up picture). */
export const ChannelAvatar: React.FC<{ photo?: string; name: string; size: number }> = ({ photo, name, size }) => (
  photo
    ? <img src={photo} alt={name} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />
    : <span role="img" aria-label={name} className="grid shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#8A8D91]" style={{ width: size, height: size }}><Megaphone size={Math.round(size * 0.48)} strokeWidth={2.25} /></span>
);

const followers = (n: number) => `${n.toLocaleString()} follower${n === 1 ? '' : 's'}`;
const shortTime = (time: number) => {
  if (!time) return '';
  const date = new Date(time);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
const dayLabel = (time: number) => {
  const date = new Date(time);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { day: 'numeric', month: 'long', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};
const fileSize = (bytes?: number) => (!bytes ? '' : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`);

/** Full-screen page over the Updates tab, with its own top bar. */
const Screen: React.FC<{ title: React.ReactNode; onBack: () => void; right?: React.ReactNode; children: React.ReactNode; testId?: string; onTitleClick?: () => void }> = ({ title, onBack, right, children, testId, onTitleClick }) => (
  <div className="fixed inset-0 z-40 flex flex-col bg-white" data-testid={testId}>
    <header className="flex shrink-0 items-center gap-2 px-2 pb-2.5 pt-[max(10px,env(safe-area-inset-top))] border-b border-[#E4E6EB] bg-white text-[#1A1A1A]">
      <button type="button" onClick={onBack} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={22} /></button>
      {onTitleClick
        ? <button type="button" onClick={onTitleClick} className="flex min-w-0 flex-1 items-center gap-2.5 text-left" data-testid="channel-header">{title}</button>
        : <div className="flex min-w-0 flex-1 items-center gap-2.5">{title}</div>}
      {right}
    </header>
    {children}
  </div>
);

const ErrorNote: React.FC<{ text: string; onRetry?: () => void }> = ({ text, onRetry }) => (
  <div role="alert" className="mx-4 my-3 flex items-start gap-2 rounded-lg bg-[#FDECEA] px-3 py-2.5 text-[14px] text-[#B71C1C]">
    <AlertTriangle size={18} className="mt-0.5 shrink-0" />
    <p className="min-w-0 flex-1">{text}</p>
    {onRetry && <button type="button" onClick={onRetry} className="shrink-0 font-bold underline">Retry</button>}
  </div>
);

const FollowButton: React.FC<{ channel: Channel; onChange: (c: Channel) => void; small?: boolean }> = ({ channel, onChange, small }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (channel.role === 'owner') return null;
  const toggle = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (channel.following && !(await echatConfirm({ title: `Unfollow ${channel.name}?`, message: 'You will stop getting its updates.', confirmLabel: 'Unfollow' }))) return;
    setBusy(true); setError('');
    try { onChange(channel.following ? await channelsApi.unfollow(channel.id) : await channelsApi.follow(channel.id)); }
    catch (err) { setError(friendlyError(err, 'Please try again.')); }
    finally { setBusy(false); }
  };
  return (
    <span className="flex shrink-0 flex-col items-end">
      <button type="button" onClick={toggle} disabled={busy} data-testid="channel-follow" aria-pressed={channel.following}
        className={`flex items-center justify-center gap-1 rounded-full font-bold disabled:opacity-60 ${small ? 'h-8 px-3.5 text-[13px]' : 'h-10 px-5 text-[15px]'} ${channel.following ? 'bg-[#E4E6EB] text-[#1A1A1A]' : 'text-white'}`}
        style={channel.following ? undefined : { background: GREEN }}>
        {busy ? <Loader2 size={15} className="animate-spin" /> : channel.following ? <><Check size={15} /> Following</> : 'Follow'}
      </button>
      {error && <span className="mt-1 max-w-[140px] text-right text-[11px] text-[#B71C1C]">{error}</span>}
    </span>
  );
};

const ChannelRow: React.FC<{ channel: Channel; onOpen: () => void; onChange?: (c: Channel) => void; showFollow?: boolean }> = ({ channel, onOpen, onChange, showFollow }) => (
  <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={e => { if (e.key === 'Enter') onOpen(); }} data-testid="channel-row" data-channel-id={channel.id}
    className="flex min-h-[72px] cursor-pointer items-center gap-3 px-4 py-2 hover:bg-[#F0F2F5] active:bg-[#E4E6EB]">
    <ChannelAvatar photo={channel.photo} name={channel.name} size={50} />
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-[16px] font-bold text-[#1A1A1A]">{channel.name}</p>
        {!showFollow && channel.lastPostAt > 0 && <span className={`shrink-0 text-[12px] ${channel.unread ? 'font-bold' : 'text-[#65676B]'}`} style={channel.unread ? { color: GREEN } : undefined}>{shortTime(channel.lastPostAt)}</span>}
      </div>
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-[14px] text-[#65676B]">
          {channel.status === 'suspended' ? 'Suspended by Echat' : showFollow ? followers(channel.followerCount) : channel.lastPostPreview || (channel.role ? 'No updates yet. Post the first one.' : 'No updates yet')}
        </p>
        {!showFollow && channel.notify === 'muted' && <BellOff size={14} className="shrink-0 text-[#8A8D91]" aria-label="Muted" />}
        {!showFollow && channel.unread > 0 && <span data-testid="channel-unread" className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white" style={{ background: GREEN }}>{channel.unread > 99 ? '99+' : channel.unread}</span>}
      </div>
    </div>
    {showFollow && onChange && <FollowButton channel={channel} onChange={onChange} small />}
  </div>
);

// ---------------- Updates tab section ----------------

/** The last Updates ⋮ > Create channel tap already opened. */
let handledCreate = 0;
type Opened = { kind: 'channel'; id: string } | { kind: 'discover' } | { kind: 'create' } | null;

export const ChannelsSection: React.FC<{ openChannelId?: string | null; onUnread?: (count: number) => void; createRequest?: number }> = ({ openChannelId, onUnread, createRequest = 0 }) => {
  const [mine, setMine] = useState<Channel[] | null>(null);
  const [suggested, setSuggested] = useState<Channel[]>([]);
  const [error, setError] = useState('');
  const [opened, setOpened] = useState<Opened>(openChannelId ? { kind: 'channel', id: openChannelId } : null);

  const load = useCallback(async () => {
    try {
      const list = await withRetry(() => channelsApi.mine(), { feature: 'chat-channels' });
      setMine(list); setError('');
      onUnread?.(list.reduce((sum, c) => sum + (c.notify === 'muted' ? 0 : c.unread), 0));
      if (list.filter(c => !c.role).length < 3) {
        const found = await channelsApi.discover().catch(() => [] as Channel[]);
        setSuggested(found.filter(c => !c.following && !c.role).slice(0, 5));
      } else setSuggested([]);
    } catch (err) { setError(friendlyError(err, 'Could not load channels. Please try again.')); }
  }, [onUnread]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (openChannelId) setOpened({ kind: 'channel', id: openChannelId }); }, [openChannelId]);
  // Updates ⋮ > Create channel (each tap once, even if the Updates tab opens again later).
  useEffect(() => { if (createRequest > handledCreate) { handledCreate = createRequest; setOpened({ kind: 'create' }); } }, [createRequest]);
  // New updates, edits and changes arrive live: refresh the list (a little later, once for a burst).
  useEffect(() => {
    let timer = 0;
    const onEvent = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void load(), 400); };
    window.addEventListener(CHANNEL_EVENT, onEvent);
    window.addEventListener('online', onEvent);
    return () => { window.clearTimeout(timer); window.removeEventListener(CHANNEL_EVENT, onEvent); window.removeEventListener('online', onEvent); };
  }, [load]);

  const replace = (c: Channel) => {
    setSuggested(list => list.map(x => (x.id === c.id ? c : x)));
    setMine(list => {
      if (!list) return list;
      const rest = list.filter(x => x.id !== c.id);
      return c.following || c.role ? [c, ...rest] : rest;
    });
  };
  const close = () => { setOpened(null); void load(); };

  return (
    <section data-testid="channels-section">
      {/* The tab's big title already says "Channels": this row keeps Find and New channel. */}
      <div className="flex items-center gap-1 px-4 pb-1 pt-1">
        <h2 className="flex-1 text-[15px] font-semibold text-[#65676B]">Your channels</h2>
        <button type="button" onClick={() => setOpened({ kind: 'discover' })} aria-label="Find channels" title="Find channels" data-testid="channels-find" className="grid h-10 w-10 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><Search size={21} /></button>
        <button type="button" onClick={() => setOpened({ kind: 'create' })} aria-label="New channel" title="New channel" data-testid="channels-create" className="grid h-10 w-10 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><Plus size={23} /></button>
      </div>
      <p className="px-4 pb-2 text-[14px] text-[#65676B]">Follow channels for updates on topics you care about.</p>
      {error && !mine && <ErrorNote text={error} onRetry={() => void load()} />}
      {!mine && !error && <div className="space-y-3 px-4 py-2" aria-label="Loading channels">{[0, 1, 2].map(i => <div key={i} className="flex items-center gap-3"><span className="h-[50px] w-[50px] animate-pulse rounded-full bg-[#E4E6EB]" /><span className="h-4 flex-1 animate-pulse rounded bg-[#E4E6EB]" /></div>)}</div>}
      {mine?.map(c => <ChannelRow key={c.id} channel={c} onOpen={() => setOpened({ kind: 'channel', id: c.id })} />)}
      {mine && suggested.length > 0 && <>
        <p className="px-4 pb-1 pt-3 text-[14px] font-bold text-[#65676B]">Find channels to follow</p>
        {suggested.map(c => <ChannelRow key={c.id} channel={c} showFollow onChange={replace} onOpen={() => setOpened({ kind: 'channel', id: c.id })} />)}
      </>}
      {mine && <button type="button" onClick={() => setOpened({ kind: 'discover' })} className="mx-4 my-3 flex h-10 items-center gap-2 rounded-full border border-[#DADDE1] px-4 text-[14px] font-bold" style={{ color: GREEN }} data-testid="channels-explore"><Search size={16} /> Explore more</button>}

      {opened?.kind === 'discover' && <DiscoverScreen onClose={close} onOpen={id => setOpened({ kind: 'channel', id })} />}
      {opened?.kind === 'create' && <CreateChannelScreen onClose={close} onCreated={c => { replace(c); setOpened({ kind: 'channel', id: c.id }); }} />}
      {opened?.kind === 'channel' && <ChannelScreen id={opened.id} onClose={close} onChange={replace} />}
    </section>
  );
};

// ---------------- Find channels ----------------

const DiscoverScreen: React.FC<{ onClose: () => void; onOpen: (id: string) => void }> = ({ onClose, onOpen }) => {
  useBackButton(true, onClose, 'channels-discover');
  const [q, setQ] = useState('');
  const [list, setList] = useState<Channel[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      channelsApi.discover(q.trim()).then(found => { if (live) { setList(found); setError(''); } })
        .catch(err => { if (live) setError(friendlyError(err, 'Could not search. Please try again.')); });
    }, q ? 300 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [q]);
  return (
    <Screen title={<p className="truncate text-[19px] font-bold">Find channels</p>} onBack={onClose} testId="channels-discover">
      <div className="shrink-0 px-4 py-3">
        <label className="flex h-11 items-center gap-2 rounded-full bg-[#F0F2F5] px-4">
          <Search size={18} className="text-[#65676B]" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value.slice(0, 60))} placeholder="Search channels" aria-label="Search channels" data-testid="channels-search" className="min-w-0 flex-1 bg-transparent text-[16px] outline-none" />
          {q && <button type="button" onClick={() => setQ('')} aria-label="Clear search"><X size={18} className="text-[#65676B]" /></button>}
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        {error && <ErrorNote text={error} />}
        {!list && !error && <div className="grid place-items-center py-10"><Loader2 className="animate-spin text-[#65676B]" /></div>}
        {list && !list.length && <p className="px-6 py-10 text-center text-[15px] text-[#65676B]">{q ? `No channels found for "${q}".` : 'No channels yet. Be the first to make one.'}</p>}
        {list?.map(c => <ChannelRow key={c.id} channel={c} showFollow onChange={next => setList(l => l?.map(x => (x.id === next.id ? next : x)) || l)} onOpen={() => onOpen(c.id)} />)}
      </div>
    </Screen>
  );
};

// ---------------- New channel / edit info ----------------

const ChannelForm: React.FC<{ initial?: Channel; busyLabel: string; submitLabel: string; onSubmit: (v: { name: string; description: string; photo: string }) => Promise<void> }> = ({ initial, busyLabel, submitLabel, onSubmit }) => {
  const [name, setName] = useState(initial?.name || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [photo, setPhoto] = useState(initial?.photo || '');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const pickPhoto = async (file?: File) => {
    if (!file) return;
    setBusy('Uploading photo…'); setError('');
    try { setPhoto(await uploadPhoto(file, 'echat/channels')); }
    catch (err) { setError(friendlyError(err, 'The photo could not be uploaded. Please try again.')); }
    finally { setBusy(''); }
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (name.trim().length < 3) { setError('Give the channel a name (at least 3 letters).'); return; }
    setBusy(busyLabel); setError('');
    try { await onSubmit({ name: name.trim(), description: description.trim(), photo }); }
    catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); setBusy(''); }
  };
  return (
    <form onSubmit={submit} className="min-h-0 flex-1 overflow-y-auto px-4 pb-[calc(16px+env(safe-area-inset-bottom))] pt-5">
      <div className="flex flex-col items-center">
        <button type="button" onClick={() => fileRef.current?.click()} className="relative" aria-label="Choose channel photo" data-testid="channel-photo-pick">
          <ChannelAvatar photo={photo} name={name || 'Channel'} size={104} />
          <span className="absolute bottom-0 right-0 grid h-9 w-9 place-items-center rounded-full text-white ring-2 ring-white" style={{ background: GREEN }}><Camera size={18} /></span>
        </button>
        {photo && <button type="button" onClick={() => setPhoto('')} className="mt-2 text-[13px] font-semibold text-[#65676B] underline">Remove photo</button>}
        <input ref={fileRef} type="file" accept={PHOTO_ACCEPT} className="hidden" onChange={e => { void pickPhoto(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      <label className="mt-5 block text-[14px] font-bold text-[#1A1A1A]" htmlFor="channel-name">Channel name</label>
      <input id="channel-name" value={name} onChange={e => setName(e.target.value.slice(0, 60))} maxLength={60} placeholder="For example: Freetown Football News" data-testid="channel-name"
        className="mt-1 h-12 w-full rounded-lg border border-[#CED0D4] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
      <p className="mt-1 text-right text-[12px] text-[#65676B]">{name.length}/60</p>
      <label className="mt-2 block text-[14px] font-bold text-[#1A1A1A]" htmlFor="channel-description">Description</label>
      <textarea id="channel-description" value={description} onChange={e => setDescription(e.target.value.slice(0, 500))} rows={4} placeholder="What is this channel about?" data-testid="channel-description"
        className="mt-1 w-full resize-none rounded-lg border border-[#CED0D4] px-3 py-2.5 text-[16px] outline-none focus:border-[#0B5C3F]" />
      <p className="mt-1 text-right text-[12px] text-[#65676B]">{description.length}/500</p>
      {!initial && <p className="mt-2 flex gap-2 rounded-lg bg-[#F0F2F5] px-3 py-2.5 text-[13px] text-[#65676B]"><ShieldCheck size={18} className="shrink-0" style={{ color: GREEN }} /> Anyone on Echat Chat can find and follow your channel. Followers can't see each other, and they can't see your phone number.</p>}
      {error && <p role="alert" className="mt-3 text-[14px] font-semibold text-[#B71C1C]">{error}</p>}
      <button type="submit" disabled={Boolean(busy)} data-testid="channel-submit" className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-lg text-[16px] font-bold text-white disabled:opacity-60" style={{ background: GREEN }}>
        {busy ? <><Loader2 size={18} className="animate-spin" /> {busy}</> : submitLabel}
      </button>
    </form>
  );
};

const CreateChannelScreen: React.FC<{ onClose: () => void; onCreated: (c: Channel) => void }> = ({ onClose, onCreated }) => {
  useBackButton(true, onClose, 'channels-create');
  return (
    <Screen title={<p className="truncate text-[19px] font-bold">New channel</p>} onBack={onClose} testId="channel-create">
      <ChannelForm busyLabel="Creating…" submitLabel="Create channel" onSubmit={async v => onCreated(await channelsApi.create(v))} />
    </Screen>
  );
};

// ---------------- One channel: its updates ----------------

const mergePosts = (a: ChannelPost[], b: ChannelPost[]) => {
  const map = new Map<string, ChannelPost>();
  for (const p of [...a, ...b]) map.set(p.id, { ...map.get(p.id), ...p });
  return [...map.values()].sort((x, y) => x.createdAt - y.createdAt);
};

export const ChannelScreen: React.FC<{ id: string; onClose: () => void; onChange: (c: Channel) => void }> = ({ id, onClose, onChange }) => {
  useBackButton(true, onClose, `channel-${id}`);
  const [channel, setChannel] = useState<Channel | null>(null);
  const [posts, setPosts] = useState<ChannelPost[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [suspended, setSuspended] = useState(false);
  const [error, setError] = useState('');
  const [gone, setGone] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [editing, setEditing] = useState<ChannelPost | null>(null);
  const [reporting, setReporting] = useState<ChannelPost | null | 'channel'>(null);
  const [viewer, setViewer] = useState<{ items: ChatMediaItem[]; index: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const update = useCallback((c: Channel) => { setChannel(c); onChange(c); }, [onChange]);
  const load = useCallback(async () => {
    try {
      const [c, page] = await withRetry(() => Promise.all([channelsApi.get(id), channelsApi.posts(id)]), { feature: 'chat-channels', op: 'open' });
      setChannel(c); setPosts(page.posts.slice().reverse()); setHasMore(page.hasMore); setSuspended(Boolean(page.suspended) || c.status === 'suspended'); setError('');
      if (c.following) void channelsApi.seen(id).catch(() => {});
    } catch (err) {
      const text = friendlyError(err, 'Could not open the channel. Please try again.');
      if (/not found/i.test(text)) setGone(true); else setError(text);
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  // An update that waited for the internet was posted: it shows as a real update (merged, never twice).
  useEffect(() => onChannelItemPosted((item, post) => { if (post && item.channelId === id) { stickToBottom.current = true; setPosts(list => mergePosts(list, [post])); } }), [id]);

  // Stay at the newest update (like a chat) unless the person scrolled up to read older ones.
  useEffect(() => { if (stickToBottom.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }, [posts]);
  const onScroll = () => { const el = listRef.current; if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120; };

  useEffect(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<ChannelEventDetail>).detail;
      if (!detail || detail.channelId !== id) return;
      if (detail.type === 'channel_post' && detail.post) {
        setPosts(list => mergePosts(list, [detail.post!]));
        void channelsApi.seen(id).catch(() => {});
      } else if (detail.type === 'channel_post_updated' && detail.post) {
        setPosts(list => list.map(p => (p.id === detail.post!.id ? { ...p, text: detail.post!.text, editedAt: detail.post!.editedAt } : p)));
      } else if (detail.type === 'channel_post_deleted' && detail.postId) {
        setPosts(list => list.filter(p => p.id !== detail.postId));
      } else if (detail.type === 'channel_post_reactions' && detail.postId && detail.reactions) {
        setPosts(list => list.map(p => (p.id === detail.postId ? { ...p, reactions: detail.reactions! } : p)));
      } else if (detail.type === 'channel_deleted') setGone(true);
      else if (detail.type === 'channel_updated') void load();
    };
    window.addEventListener(CHANNEL_EVENT, onEvent);
    return () => window.removeEventListener(CHANNEL_EVENT, onEvent);
  }, [id, load]);

  const loadOlder = async () => {
    if (!posts.length || loadingOlder) return;
    setLoadingOlder(true);
    stickToBottom.current = false;
    const before = posts[0].createdAt;
    try { const page = await withRetry(() => channelsApi.posts(id, before), { feature: 'chat-channels', op: 'load-older' }); setPosts(list => mergePosts(page.posts, list)); setHasMore(page.hasMore); }
    catch (err) { setError(friendlyError(err, 'Could not load older updates.')); }
    finally { setLoadingOlder(false); }
  };

  const react = async (post: ChannelPost, emoji: string) => {
    if (!channel?.following && !channel?.role) { setError('Follow the channel to react.'); return; }
    const next = post.myReaction === emoji ? null : emoji;
    // Shown at once; saved in the background (the exact choice is sent, so trying again is safe). Put back
    // only if it really can't be saved.
    setPosts(list => list.map(p => (p.id === post.id ? { ...p, myReaction: next ?? undefined } : p)));
    try { const res = await withRetry(() => channelsApi.react(id, post.id, next), { feature: 'chat-channels', op: 'react' }); setPosts(list => list.map(p => (p.id === post.id ? { ...p, reactions: res.reactions, myReaction: res.myReaction } : p))); }
    catch (err) { setPosts(list => list.map(p => (p.id === post.id ? { ...p, myReaction: post.myReaction } : p))); setError(friendlyError(err, 'Could not react. Please try again.')); }
  };
  const remove = async (post: ChannelPost) => {
    if (!(await echatConfirm({ title: 'Delete update?', message: 'It will be deleted for all followers.', confirmLabel: 'Delete', danger: true }))) return;
    try { await channelsApi.deletePost(id, post.id); setPosts(list => list.filter(p => p.id !== post.id)); }
    catch (err) { setError(friendlyError(err, 'Could not delete. Please try again.')); }
  };

  const openMedia = (post: ChannelPost, index: number) => {
    const items: ChatMediaItem[] = post.media.flatMap((m, i) => (m.kind === 'document' ? [] : [{ id: `${post.id}-${i}`, url: m.url, name: m.name || (m.kind === 'image' ? 'Photo' : 'Video'), mimeType: m.mimeType || (m.kind === 'image' ? 'image/jpeg' : 'video/mp4'), size: m.size || 0, kind: m.kind }]));
    const target = post.media[index];
    setViewer({ items, index: Math.max(0, items.findIndex(item => item.url === target.url)) });
  };

  if (gone) {
    return (
      <Screen title={<p className="truncate text-[19px] font-bold">Channel</p>} onBack={onClose} testId="channel-screen">
        <p className="px-6 py-12 text-center text-[15px] text-[#65676B]" data-testid="channel-gone">This channel isn't available any more.</p>
      </Screen>
    );
  }

  const canPost = Boolean(channel?.role) && !suspended;
  let lastDay = '';
  return (
    <Screen testId="channel-screen" onBack={onClose} onTitleClick={channel ? () => setInfoOpen(true) : undefined}
      title={channel ? <>
        <ChannelAvatar photo={channel.photo} name={channel.name} size={40} />
        <span className="min-w-0 leading-tight">
          <span className="block truncate text-[17px] font-bold">{channel.name}</span>
          <span className="block truncate text-[12.5px] text-[#65676B]">{followers(channel.followerCount)}</span>
        </span>
      </> : <p className="text-[17px] font-bold">Loading…</p>}
      right={channel ? <button type="button" onClick={() => setInfoOpen(true)} aria-label="Channel info" data-testid="channel-info-open" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-[#F0F2F5]"><MoreVertical size={21} /></button> : undefined}>
      <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto bg-[#F0F2F5] px-3 py-3" data-testid="channel-posts">
        {error && <ErrorNote text={error} onRetry={() => { setError(''); void load(); }} />}
        {suspended && <p className="mx-auto mb-3 max-w-[560px] rounded-lg bg-[#FFF4E5] px-3 py-2.5 text-center text-[14px] text-[#7A4B00]" data-testid="channel-suspended">This channel was suspended by Echat for breaking the rules.</p>}
        {!channel && !error && <div className="grid place-items-center py-16"><Loader2 className="animate-spin text-[#65676B]" /></div>}
        {hasMore && <div className="mb-3 flex justify-center"><button type="button" onClick={() => void loadOlder()} disabled={loadingOlder} data-testid="channel-load-older" className="flex h-9 items-center gap-2 rounded-full bg-white px-4 text-[13px] font-bold shadow-sm disabled:opacity-60" style={{ color: GREEN }}>{loadingOlder && <Loader2 size={14} className="animate-spin" />} Load older updates</button></div>}
        {channel && !posts.length && !suspended && (
          <div className="mx-auto mt-8 max-w-[360px] text-center">
            <ChannelAvatar photo={channel.photo} name={channel.name} size={72} />
            <p className="mt-3 text-[15px] text-[#65676B]">{channel.role ? 'Your channel is ready. Post your first update below.' : 'No updates yet.'}</p>
          </div>
        )}
        {posts.map(post => {
          const day = dayLabel(post.createdAt);
          const heading = day !== lastDay ? day : '';
          lastDay = day;
          return (
            <React.Fragment key={post.id}>
              {heading && <p className="my-2 text-center"><span className="rounded-full bg-white px-3 py-1 text-[12px] font-semibold text-[#65676B] shadow-sm">{heading}</span></p>}
              <PostCard post={post} channel={channel} onReact={emoji => void react(post, emoji)} onEdit={() => setEditing(post)} onDelete={() => void remove(post)} onReport={() => setReporting(post)} onOpenMedia={index => openMedia(post, index)} />
            </React.Fragment>
          );
        })}
      </div>
      {channel && canPost && <WaitingUpdates channelId={id} />}
      {channel && canPost && <Composer channelId={id} editing={editing} onCancelEdit={() => setEditing(null)}
        onPosted={post => { stickToBottom.current = true; setPosts(list => mergePosts(list, [post])); }}
        onEdited={post => { setPosts(list => list.map(p => (p.id === post.id ? { ...p, ...post } : p))); setEditing(null); }} />}
      {channel && !canPost && !suspended && <FollowerBar channel={channel} onChange={update} />}
      {infoOpen && channel && <ChannelInfo channel={channel} onClose={() => setInfoOpen(false)} onChange={update} onDeleted={onClose} onReport={() => setReporting('channel')} />}
      {reporting && channel && <ReportSheet channel={channel} post={reporting === 'channel' ? null : reporting} onClose={() => setReporting(null)} />}
      {viewer && <ChatMediaViewer items={viewer.items} index={viewer.index} onIndexChange={index => setViewer(v => (v ? { ...v, index } : v))} onClose={() => setViewer(null)} label="Channel media" />}
    </Screen>
  );
};

/** Bottom bar for followers (no posting): Follow, or mute / unmute notifications. */
const FollowerBar: React.FC<{ channel: Channel; onChange: (c: Channel) => void }> = ({ channel, onChange }) => {
  const [busy, setBusy] = useState(false);
  const muteToggle = async () => {
    setBusy(true);
    try { onChange(await channelsApi.setNotify(channel.id, channel.notify === 'muted' ? 'all' : 'muted')); } catch { /* the button stays as it was */ }
    finally { setBusy(false); }
  };
  return (
    <div className="flex shrink-0 items-center justify-center border-t border-[#DADDE1] bg-white px-4 py-2.5 pb-[calc(10px+env(safe-area-inset-bottom))]">
      {channel.following
        ? <button type="button" onClick={() => void muteToggle()} disabled={busy} data-testid="channel-mute" className="flex h-10 items-center gap-2 rounded-full px-5 text-[15px] font-bold disabled:opacity-60" style={{ color: GREEN }}>
            {channel.notify === 'muted' ? <><Bell size={18} /> Unmute</> : <><BellOff size={18} /> Mute</>}
          </button>
        : <FollowButton channel={channel} onChange={onChange} />}
    </div>
  );
};

const PostCard: React.FC<{ post: ChannelPost; channel: Channel | null; onReact: (emoji: string) => void; onEdit: () => void; onDelete: () => void; onReport: () => void; onOpenMedia: (index: number) => void }> = ({ post, channel, onReact, onEdit, onDelete, onReport, onOpenMedia }) => {
  const [picker, setPicker] = useState(false);
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const counts = Object.entries(post.reactions || {}).filter(([, n]) => n > 0);
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  const visual = post.media.filter(m => m.kind !== 'document');
  const docs = post.media.filter(m => m.kind === 'document');
  const copy = async () => { setMenu(false); try { await navigator.clipboard.writeText(post.text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* not allowed */ } };
  // Translate, like in chats (Echat Chat's translation settings; never my own update). The update itself never changes.
  const { user } = useAuth();
  const mine = Boolean(user?.id && post.author?.id === user.id);
  const translation = useMessageTranslation(`channel_${post.id}`, post.text || '', mine);
  const translateAction = useTranslateAction(`channel_${post.id}`, post.text || '', mine);
  // Hold the update (or right-click on a computer): the same menu as the ⋮ button.
  const onHold = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest('button,a,video,input,textarea')) return;
    event.preventDefault();
    setMenu(true); setPicker(false);
  };
  return (
    <article onContextMenu={onHold} className="relative mx-auto mb-2.5 max-w-[560px] rounded-lg bg-white px-3 pb-2 pt-2.5 shadow-sm" data-testid="channel-post" data-post-id={post.id}>
      {post.author && <p className="mb-1 text-[12.5px] font-semibold" style={{ color: GREEN }}>{post.author.name}</p>}
      {visual.length > 0 && (
        <div className={`mb-2 grid gap-1 overflow-hidden rounded-md ${visual.length > 1 ? 'grid-cols-2' : ''}`}>
          {visual.slice(0, 4).map((m, i) => (
            <button key={m.url + i} type="button" onClick={() => onOpenMedia(post.media.indexOf(m))} className="relative block bg-[#E4E6EB]" aria-label={m.kind === 'image' ? 'Open photo' : 'Play video'}>
              {m.kind === 'image'
                ? <img src={m.url} alt="" loading="lazy" className={`w-full object-cover ${visual.length > 1 ? 'aspect-square' : 'max-h-[420px]'}`} />
                : <video src={m.url} poster={cloudinaryVideoPoster(m.url) || undefined} preload="metadata" muted playsInline className={`w-full object-cover ${visual.length > 1 ? 'aspect-square' : 'max-h-[420px]'}`} />}
              {m.kind === 'video' && <span className="absolute inset-0 grid place-items-center"><span className="grid h-12 w-12 place-items-center rounded-full bg-black/55 text-white"><Play size={22} fill="currentColor" /></span></span>}
              {i === 3 && visual.length > 4 && <span className="absolute inset-0 grid place-items-center bg-black/50 text-[22px] font-bold text-white">+{visual.length - 4}</span>}
            </button>
          ))}
        </div>
      )}
      {docs.map((m, i) => (
        <a key={m.url + i} href={m.url} target="_blank" rel="noopener noreferrer" className="mb-2 flex items-center gap-3 rounded-md bg-[#F0F2F5] px-3 py-2.5" data-testid="channel-document">
          <FileText size={26} style={{ color: GREEN }} className="shrink-0" />
          <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold text-[#1A1A1A]">{m.name || 'Document'}</span><span className="block text-[12px] text-[#65676B]">{fileSize(m.size) || 'Tap to open'}</span></span>
        </a>
      ))}
      {post.text && <>
        {translation.line && <span className="block" dir="ltr">{translation.line}</span>}
        <p className="whitespace-pre-wrap break-words text-[15.5px] leading-snug text-[#1A1A1A]" dir="auto">{translation.text}</p>
      </>}
      <div className="mt-1 flex items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          {counts.map(([emoji, n]) => (
            <button key={emoji} type="button" onClick={() => onReact(emoji)} aria-pressed={post.myReaction === emoji} data-testid="channel-reaction"
              className={`flex h-7 items-center gap-1 rounded-full border px-2 text-[13px] ${post.myReaction === emoji ? 'border-[#0B5C3F] bg-[#E7F3EE]' : 'border-[#DADDE1] bg-white'}`}>
              <span>{emoji}</span><span className="font-semibold text-[#1A1A1A]">{n}</span>
            </button>
          ))}
          {total > 0 && <span className="sr-only">{total} reactions</span>}
        </div>
        <span className="shrink-0 text-[11.5px] text-[#65676B]">{post.editedAt ? 'Edited · ' : ''}{new Date(post.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
        {channel?.status !== 'suspended' && <button type="button" onClick={() => { setPicker(p => !p); setMenu(false); }} aria-label="React" data-testid="channel-react" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><Smile size={19} /></button>}
        <button type="button" onClick={() => { setMenu(m => !m); setPicker(false); }} aria-label="More" data-testid="channel-post-menu" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><MoreVertical size={18} /></button>
      </div>
      {copied && <p className="mt-1 text-[12px] font-semibold" style={{ color: GREEN }}>Copied</p>}
      {picker && (
        <div className="mt-1.5 flex justify-end gap-1" role="group" aria-label="Choose a reaction">
          {CHANNEL_REACTIONS.map(emoji => (
            <button key={emoji} type="button" onClick={() => { setPicker(false); onReact(emoji); }} aria-label={`React ${emoji}`} data-testid="channel-react-choice"
              className={`grid h-10 w-10 place-items-center rounded-full text-[22px] ${post.myReaction === emoji ? 'bg-[#E7F3EE] ring-1 ring-[#0B5C3F]' : 'bg-[#F0F2F5]'}`}>{emoji}</button>
          ))}
        </div>
      )}
      {menu && (
        <div role="menu" className="absolute bottom-10 right-2 z-10 w-48 rounded-lg border border-[#DADDE1] bg-white p-1 shadow-md">
          {translateAction && <button type="button" role="menuitem" onClick={() => { setMenu(false); translateAction.run(); }} data-testid="channel-post-translate" className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[14px] font-semibold hover:bg-[#F0F2F5]"><Languages size={17} style={{ color: GREEN }} /> {translateAction.label}</button>}
          {post.text && <button type="button" role="menuitem" onClick={() => void copy()} className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[14px] font-semibold hover:bg-[#F0F2F5]"><Copy size={17} /> Copy text</button>}
          {post.canEdit && channel?.status !== 'suspended' && <button type="button" role="menuitem" onClick={() => { setMenu(false); onEdit(); }} data-testid="channel-post-edit" className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[14px] font-semibold hover:bg-[#F0F2F5]"><Pencil size={17} /> Edit</button>}
          {post.canDelete && <button type="button" role="menuitem" onClick={() => { setMenu(false); onDelete(); }} data-testid="channel-post-delete" className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[14px] font-semibold text-[#B71C1C] hover:bg-[#FDECEA]"><Trash2 size={17} /> Delete</button>}
          {!channel?.role && <button type="button" role="menuitem" onClick={() => { setMenu(false); onReport(); }} data-testid="channel-post-report" className="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-[14px] font-semibold text-[#B71C1C] hover:bg-[#FDECEA]"><Flag size={17} /> Report</button>}
        </div>
      )}
    </article>
  );
};

/** Updates waiting for the internet (or refused): above the box, with their state, Retry / Delete. */
const WaitingUpdates: React.FC<{ channelId: string }> = ({ channelId }) => {
  const waiting = useChannelOutbox(channelId, 'post');
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => { const update = () => setOnline(navigator.onLine !== false); window.addEventListener('online', update); window.addEventListener('offline', update); return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); }; }, []);
  if (!waiting.length) return null;
  return (
    <div className="shrink-0 space-y-1.5 border-t border-[#DADDE1] bg-[#F7F8FA] px-3 py-2" data-testid="channel-waiting">
      {waiting.map(item => {
        const files = item.files.length;
        const label = item.state === 'failed' ? 'Not posted' : item.state === 'sending' ? 'Posting…' : online ? 'Waiting to post…' : 'Waiting for connection';
        return (
          <div key={item.id} data-testid="channel-waiting-item" data-state={item.state} className="flex items-start gap-2 rounded-lg bg-white px-3 py-2 shadow-[0_1px_0.5px_rgba(11,20,26,0.13)]">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] text-[#1A1A1A]" dir="auto">{item.text || (files === 1 ? '1 file' : `${files} files`)}{item.text && files ? ` · ${files === 1 ? '1 file' : `${files} files`}` : ''}</span>
              <span className={`mt-0.5 flex items-center gap-1 text-[12px] font-semibold ${item.state === 'failed' ? 'text-[#C62828]' : 'text-[#667781]'}`}>
                {item.state === 'sending' ? <Loader2 size={12} className="animate-spin" /> : null}{label}{item.state === 'failed' && item.error ? `: ${item.error}` : ''}
              </span>
            </span>
            {item.state === 'failed' && <button type="button" onClick={() => retryChannelItem(item.id)} className="shrink-0 text-[13px] font-semibold" style={{ color: GREEN }}>Retry</button>}
            {item.state !== 'sending' && <button type="button" onClick={() => deleteChannelItem(item.id)} aria-label="Delete waiting update" className="shrink-0 text-[13px] font-semibold text-[#65676B]">Delete</button>}
          </div>
        );
      })}
    </div>
  );
};

/** Owner / admin: write an update with photos, videos or documents (or edit one). */
const Composer: React.FC<{ channelId: string; editing: ChannelPost | null; onCancelEdit: () => void; onPosted: (p: ChannelPost) => void; onEdited: (p: ChannelPost) => void }> = ({ channelId, editing, onCancelEdit, onPosted, onEdited }) => {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const clientId = useRef(newChannelClientId());
  // Media already uploaded for this update (kept if sending fails, so a retry doesn't upload again).
  const uploaded = useRef(new Map<File, ChannelMedia>());
  useEffect(() => { setText(editing ? editing.text : ''); setError(''); }, [editing]);
  const previews = useMemo(() => files.map(f => ({ file: f, url: f.type.startsWith('image/') ? URL.createObjectURL(f) : '' })), [files]);
  useEffect(() => () => previews.forEach(p => p.url && URL.revokeObjectURL(p.url)), [previews]);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files, ...Array.from(list)].slice(0, MAX_FILES);
    if (files.length + list.length > MAX_FILES) setError(`You can add up to ${MAX_FILES} files to one update.`);
    setFiles(next);
  };
  const upload = async (file: File, index: number, count: number): Promise<ChannelMedia> => {
    const done = uploaded.current.get(file);
    if (done) return done;
    const mimeType = inferredMimeType(file);
    const kind: ChannelMedia['kind'] = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : 'document';
    const label = count > 1 ? ` (${index + 1} of ${count})` : '';
    setStatus(`Uploading ${kind === 'document' ? file.name : kind}${label}…`);
    const typed = file.type === mimeType ? file : new File([file], file.name, { type: mimeType });
    const url = kind === 'image' ? await uploadPhoto(typed, 'echat/channels')
      : kind === 'video' ? (await api.uploadReelFile(typed, percent => setStatus(`Uploading video${label}… ${Math.round(percent)}%`))).url
      : await api.uploadFile(typed);
    const media: ChannelMedia = { url, kind, ...(kind === 'document' ? { name: file.name.slice(0, 180) } : {}), mimeType, size: file.size };
    uploaded.current.set(file, media);
    return media;
  };
  const send = async () => {
    if (status) return;
    const words = text.trim();
    setError('');
    if (editing) {
      if (!words && !editing.media.length) { setError('An update can\'t be empty.'); return; }
      setStatus('Saving…');
      try { onEdited(await channelsApi.editPost(channelId, editing.id, words)); setText(''); }
      catch (err) { setError(friendlyError(err, 'Could not save the change. Please try again.')); }
      finally { setStatus(''); }
      return;
    }
    if (!words && !files.length) return;
    // No connection (or it drops on the way): the update waits on this phone with its files and is posted
    // by itself when the internet is back, with the same clientId (never twice). The box is free again.
    const queueIt = () => {
      queueChannelItem({ id: clientId.current, channelId, what: 'post', text: words, files: files.map(file => ({ file, ...(uploaded.current.get(file) ? { media: uploaded.current.get(file) } : {}) })) });
      setText(''); setFiles([]); uploaded.current.clear(); clientId.current = newChannelClientId();
    };
    if (!navigator.onLine) { queueIt(); return; }
    try {
      const media: ChannelMedia[] = [];
      for (let i = 0; i < files.length; i++) media.push(await upload(files[i], i, files.length));
      setStatus('Posting…');
      const post = await channelsApi.post(channelId, { text: words, media, clientId: clientId.current });
      onPosted(post);
      setText(''); setFiles([]); uploaded.current.clear(); clientId.current = newChannelClientId();
    } catch (err) {
      if (isTemporaryError(err)) { queueIt(); return; }
      setError(friendlyError(err, 'Could not post the update. Please try again.'));
    }
    finally { setStatus(''); }
  };

  return (
    <div className="shrink-0 border-t border-[#DADDE1] bg-white px-2 pt-2 pb-[calc(8px+env(safe-area-inset-bottom))]" data-testid="channel-composer">
      {editing && <div className="mb-1.5 flex items-center gap-2 rounded-md bg-[#F0F2F5] px-3 py-1.5 text-[13px]"><Pencil size={14} style={{ color: GREEN }} /><span className="min-w-0 flex-1 truncate font-semibold">Editing update</span><button type="button" onClick={onCancelEdit} aria-label="Cancel editing"><X size={17} /></button></div>}
      {files.length > 0 && !editing && (
        <div className="mb-1.5 flex gap-2 overflow-x-auto pb-1">
          {previews.map(({ file, url }, i) => (
            <div key={i} className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-[#F0F2F5]">
              {url ? <img src={url} alt="" className="h-full w-full object-cover" /> : <span className="px-1 text-center text-[10px] font-semibold leading-tight text-[#65676B]">{file.type.startsWith('video/') ? 'Video' : file.name.slice(0, 18)}</span>}
              <button type="button" onClick={() => setFiles(list => list.filter((_, x) => x !== i))} aria-label={`Remove ${file.name}`} className="absolute right-0.5 top-0.5 grid h-5 w-5 place-items-center rounded-full bg-black/60 text-white"><X size={12} /></button>
            </div>
          ))}
        </div>
      )}
      {status && <p className="mb-1 flex items-center gap-2 px-2 text-[13px] text-[#65676B]" role="status"><Loader2 size={14} className="animate-spin" /> {status}</p>}
      {error && <p className="mb-1 px-2 text-[13px] font-semibold text-[#B71C1C]" role="alert">{error}</p>}
      <div className="flex items-end gap-1.5">
        {!editing && <button type="button" onClick={() => fileRef.current?.click()} aria-label="Add photos, videos or documents" data-testid="channel-attach" className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><Paperclip size={22} /></button>}
        <input ref={fileRef} type="file" multiple accept={`image/*,video/*,${DOC_ACCEPT}`} className="hidden" data-testid="channel-file-input" onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
        <textarea value={text} onChange={e => setText(e.target.value.slice(0, 4000))} rows={1} placeholder={editing ? 'Edit update' : 'Write an update'} aria-label="Update text" data-testid="channel-text" dir="auto"
          className="max-h-32 min-h-11 min-w-0 flex-1 resize-none rounded-[22px] bg-[#F0F2F5] px-4 py-2.5 text-[16px] outline-none" />
        <button type="button" onClick={() => void send()} disabled={Boolean(status) || (!text.trim() && !files.length && !editing)} aria-label={editing ? 'Save' : 'Post update'} data-testid="channel-send"
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-white disabled:opacity-50" style={{ background: GREEN }}>
          {editing ? <Check size={21} /> : <SendHorizontal size={20} />}
        </button>
      </div>
    </div>
  );
};

// ---------------- Channel info, admins, report ----------------

const InfoRow: React.FC<{ icon: React.ElementType; label: string; onClick: () => void; danger?: boolean; testId?: string; right?: React.ReactNode }> = ({ icon: Icon, label, onClick, danger, testId, right }) => (
  <button type="button" onClick={onClick} data-testid={testId} className={`flex min-h-[52px] w-full items-center gap-4 px-5 text-left text-[15.5px] font-semibold hover:bg-[#F0F2F5] ${danger ? 'text-[#B71C1C]' : 'text-[#1A1A1A]'}`}>
    <Icon size={21} className={danger ? '' : 'text-[#65676B]'} /> <span className="min-w-0 flex-1">{label}</span>{right}
  </button>
);

const ChannelInfo: React.FC<{ channel: Channel; onClose: () => void; onChange: (c: Channel) => void; onDeleted: () => void; onReport: () => void }> = ({ channel, onClose, onChange, onDeleted, onReport }) => {
  const [editing, setEditing] = useState(false);
  const [addingAdmin, setAddingAdmin] = useState(false);
  const [showInsights, setShowInsights] = useState(false);
  // Share: the phone's share menu (WhatsApp, SMS…), or copy the link on a computer.
  const [shareNote, setShareNote] = useState('');
  const shareChannel = async () => {
    const url = channelLink(channel.id);
    const text = `Follow ${channel.name} on Echat Chat`;
    try {
      if (navigator.share) { await navigator.share({ title: channel.name, text, url }); return; }
      await navigator.clipboard.writeText(`${text}: ${url}`);
      setShareNote('Link copied');
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return; // closed the share menu
      // The browser would not copy by itself: show the link with a Copy button instead.
      void echatCopyLink(url, 'Share this channel');
    }
    window.setTimeout(() => setShareNote(''), 2500);
  };
  const [error, setError] = useState('');
  useBackButton(true, onClose, 'channel-info');
  useBackButton(editing, () => setEditing(false), 'channel-info-edit');
  const owner = channel.role === 'owner';
  const myId = useAuth().user?.id || '';
  // Fresh details each time info opens (follower count and admins change while the channel is open).
  const channelId = channel.id;
  useEffect(() => { void channelsApi.get(channelId).then(onChange).catch(() => {}); }, [channelId]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (job: () => Promise<void>) => { setError(''); try { await job(); } catch (err) { setError(friendlyError(err, 'Please try again.')); } };

  if (editing) {
    return (
      <Screen title={<p className="truncate text-[19px] font-bold">Edit channel</p>} onBack={() => setEditing(false)} testId="channel-edit">
        <ChannelForm initial={channel} busyLabel="Saving…" submitLabel="Save" onSubmit={async v => { onChange(await channelsApi.update(channel.id, v)); setEditing(false); }} />
      </Screen>
    );
  }
  return (
    <Screen title={<p className="truncate text-[19px] font-bold">Channel info</p>} onBack={onClose} testId="channel-info">
      <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(16px+env(safe-area-inset-bottom))]">
        <div className="flex flex-col items-center px-5 pb-4 pt-6 text-center">
          <ChannelAvatar photo={channel.photo} name={channel.name} size={112} />
          <h2 className="mt-3 break-words text-[22px] font-bold text-[#1A1A1A]">{channel.name}</h2>
          <p className="text-[14px] text-[#65676B]" data-testid="channel-info-followers">Channel · {followers(channel.followerCount)}</p>
          <div className="mt-3"><FollowButton channel={channel} onChange={onChange} /></div>
        </div>
        {channel.description && <p className="whitespace-pre-wrap break-words border-t-8 border-[#F0F2F5] px-5 py-4 text-[15px] text-[#1A1A1A]" dir="auto">{channel.description}</p>}
        <p className="border-t-8 border-[#F0F2F5] px-5 pt-3 text-[13px] text-[#65676B]">Created {new Date(channel.createdAt).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' })}</p>
        {error && <ErrorNote text={error} />}
        <div className="py-1">
          {channel.following && <InfoRow icon={channel.notify === 'muted' ? BellOff : Bell} label="Notifications" testId="channel-notify"
            right={<span className="text-[14px] font-normal text-[#65676B]">{channel.notify === 'muted' ? 'Muted' : 'All updates'}</span>}
            onClick={() => void run(async () => onChange(await channelsApi.setNotify(channel.id, channel.notify === 'muted' ? 'all' : 'muted')))} />}
          {channel.role && <InfoRow icon={Pencil} label="Edit channel info" testId="channel-edit-open" onClick={() => setEditing(true)} />}
          <InfoRow icon={Share2} label="Share channel" testId="channel-share" onClick={() => void shareChannel()}
            right={shareNote ? <span className="text-[13px] font-semibold text-[#0B5C3F]" data-testid="channel-share-note">{shareNote}</span> : undefined} />
          {channel.role && <InfoRow icon={BarChart3} label="Insights" testId="channel-insights-open" onClick={() => setShowInsights(true)} />}
        </div>
        {channel.role && channel.owner && (
          <div className="border-t-8 border-[#F0F2F5] py-2" data-testid="channel-admins">
            <p className="px-5 pb-1 pt-1 text-[14px] font-bold text-[#65676B]">Owner and admins</p>
            <PersonRow person={channel.owner} label="Owner" />
            {(channel.admins || []).map(admin => (
              <PersonRow key={admin.id} person={admin} label="Admin"
                action={owner ? <button type="button" aria-label={`Remove ${admin.name} as admin`} data-testid="channel-admin-remove" className="grid h-9 w-9 place-items-center rounded-full text-[#B71C1C] hover:bg-[#FDECEA]"
                  onClick={() => void run(async () => { if (await echatConfirm({ title: `Remove ${admin.name} as admin?`, message: 'They will stay a follower but can\'t post any more.', confirmLabel: 'Remove' })) onChange(await channelsApi.removeAdmin(channel.id, admin.id)); })}><UserMinus size={19} /></button> : undefined} />
            ))}
            {owner && (channel.admins || []).length < 10 && <InfoRow icon={UserPlus} label="Add admin" testId="channel-admin-add" onClick={() => setAddingAdmin(true)} />}
          </div>
        )}
        <div className="border-t-8 border-[#F0F2F5] py-1">
          {channel.role === 'admin' && <InfoRow icon={LogOut} label="Stop being an admin" danger testId="channel-step-down"
            onClick={() => void run(async () => { if (myId && await echatConfirm({ title: 'Stop being an admin?', message: 'You will still follow the channel, but you can\'t post.', confirmLabel: 'Stop' })) onChange(await channelsApi.removeAdmin(channel.id, myId)); })} />}
          {!channel.role && <InfoRow icon={Flag} label="Report channel" danger testId="channel-report" onClick={onReport} />}
          {owner && <InfoRow icon={Trash2} label="Delete channel" danger testId="channel-delete"
            onClick={() => void run(async () => { if (await echatConfirm({ title: `Delete ${channel.name}?`, message: 'The channel and its updates will be gone for all followers. This can\'t be undone.', confirmLabel: 'Delete', danger: true })) { await channelsApi.remove(channel.id); onDeleted(); } })} />}
        </div>
      </div>
      {addingAdmin && <AddAdminSheet channel={channel} onClose={() => setAddingAdmin(false)} onChange={c => { onChange(c); setAddingAdmin(false); }} />}
      {showInsights && <InsightsScreen channel={channel} onClose={() => setShowInsights(false)} />}
    </Screen>
  );
};

/** Owner / admins: how the channel is doing (followers and activity, from the channel's own records). */
const InsightsScreen: React.FC<{ channel: Channel; onClose: () => void }> = ({ channel, onClose }) => {
  useBackButton(true, onClose);
  const [data, setData] = useState<ChannelInsights | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    setError('');
    channelsApi.insights(channel.id).then(result => { if (alive) setData(result); }).catch(err => { if (alive) setError(friendlyError(err, 'Could not load insights.')); });
    return () => { alive = false; };
  }, [channel.id, attempt]);
  const tiles: [string, number | undefined, string][] = [
    ['Followers', data?.followers, 'Now'],
    ['New followers', data?.newFollowers7, 'Last 7 days'],
    ['New followers', data?.newFollowers30, 'Last 30 days'],
    ['Updates', data?.updates7, 'Last 7 days'],
    ['Reactions', data?.reactions7, 'Last 7 days'],
    ['All updates', data?.updates, 'Since the start']
  ];
  return (
    <Screen title={<p className="truncate text-[19px] font-bold">Insights</p>} onBack={onClose} testId="channel-insights">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <p className="text-[14px] text-[#65676B]">{channel.name}</p>
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error} <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold underline">Retry</button></p>}
        <div className="mt-3 grid grid-cols-2 gap-3">
          {tiles.map(([label, value, when]) => <div key={`${label}${when}`} className="rounded-2xl bg-[#F0F2F5] p-4" data-testid="channel-insight">
            <p className="text-[13px] font-semibold text-[#65676B]">{label}</p>
            {data ? <p className="mt-1 text-[26px] font-extrabold text-[#1A1A1A]">{value ?? 0}</p> : <span className="mt-2 block h-7 w-12 animate-pulse rounded bg-[#E4E6EB]" />}
            <p className="text-[12px] text-[#65676B]">{when}</p>
          </div>)}
        </div>
        <p className="mt-4 text-[12.5px] text-[#65676B]">Only the owner and admins see these numbers.</p>
      </div>
    </Screen>
  );
};

const PersonRow: React.FC<{ person: ChannelPerson; label: string; action?: React.ReactNode }> = ({ person, label, action }) => (
  <div className="flex min-h-[60px] items-center gap-3 px-5 py-1.5" data-testid="channel-person">
    <UserAvatar src={person.avatar} name={person.name} size={42} />
    <div className="min-w-0 flex-1"><p className="truncate text-[15.5px] font-semibold text-[#1A1A1A]">{person.name}</p><p className="text-[13px] text-[#65676B]">{label}</p></div>
    {action}
  </div>
);

/** Owner: pick a follower to make an admin. */
const AddAdminSheet: React.FC<{ channel: Channel; onClose: () => void; onChange: (c: Channel) => void }> = ({ channel, onClose, onChange }) => {
  useBackButton(true, onClose, 'channel-add-admin');
  const [q, setQ] = useState('');
  const [people, setPeople] = useState<ChannelPerson[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      channelsApi.followers(channel.id, q.trim()).then(list => { if (live) setPeople(list); }).catch(err => { if (live) setError(friendlyError(err, 'Could not load followers.')); });
    }, q ? 300 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [channel.id, q]);
  const add = async (person: ChannelPerson) => {
    if (!(await echatConfirm({ title: `Make ${person.name} an admin?`, message: 'Admins can post updates and edit channel info. Only you can add or remove admins or delete the channel.', confirmLabel: 'Make admin' }))) return;
    try { onChange(await channelsApi.addAdmin(channel.id, person.id)); } catch (err) { setError(friendlyError(err, 'Could not add the admin.')); }
  };
  return (
    <Screen title={<p className="truncate text-[19px] font-bold">Add admin</p>} onBack={onClose} testId="channel-add-admin">
      <div className="shrink-0 px-4 py-3">
        <label className="flex h-11 items-center gap-2 rounded-full bg-[#F0F2F5] px-4"><Search size={18} className="text-[#65676B]" />
          <input autoFocus value={q} onChange={e => setQ(e.target.value.slice(0, 60))} placeholder="Search followers" aria-label="Search followers" className="min-w-0 flex-1 bg-transparent text-[16px] outline-none" />
        </label>
        <p className="mt-2 text-[13px] text-[#65676B]">Only people who follow the channel can be admins.</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && <ErrorNote text={error} />}
        {!people && !error && <div className="grid place-items-center py-10"><Loader2 className="animate-spin text-[#65676B]" /></div>}
        {people && !people.length && <p className="px-6 py-10 text-center text-[15px] text-[#65676B]">{q ? 'No followers with that name.' : 'No followers yet.'}</p>}
        {people?.map(p => <button key={p.id} type="button" onClick={() => void add(p)} className="block w-full text-left hover:bg-[#F0F2F5]" data-testid="channel-admin-candidate"><PersonRow person={p} label="Follower" action={<ChevronRight size={18} className="text-[#8A8D91]" />} /></button>)}
      </div>
    </Screen>
  );
};

const ReportSheet: React.FC<{ channel: Channel; post: ChannelPost | null; onClose: () => void }> = ({ channel, post, onClose }) => {
  useBackButton(true, onClose, 'channel-report');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const send = async () => {
    if (!reason) { setError('Choose why you are reporting this.'); return; }
    setBusy(true); setError('');
    try { const res = await channelsApi.report(channel.id, reason, note.trim(), post?.id); setDone(res.already ? 'You already reported this. The Echat team will look at it.' : 'Thanks. The Echat team will look at your report.'); }
    catch (err) { setError(friendlyError(err, 'Could not send the report. Please try again.')); }
    finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div role="dialog" aria-label="Report" onClick={e => e.stopPropagation()} data-testid="channel-report-sheet" className="max-h-[90dvh] w-full max-w-[520px] overflow-y-auto rounded-t-2xl bg-white px-4 pb-[calc(16px+env(safe-area-inset-bottom))] pt-4">
        <div className="mb-2 flex items-center"><h2 className="flex-1 text-[18px] font-bold">{post ? 'Report update' : `Report ${channel.name}`}</h2><button type="button" onClick={onClose} aria-label="Close"><X size={22} /></button></div>
        {done ? <>
          <p className="py-4 text-[15px] text-[#1A1A1A]" role="status" data-testid="channel-report-done">{done}</p>
          <button type="button" onClick={onClose} className="h-11 w-full rounded-lg text-[15px] font-bold text-white" style={{ background: GREEN }}>Done</button>
        </> : <>
          <p className="mb-2 text-[14px] text-[#65676B]">Your report is private. The channel won't know who reported it.</p>
          {REPORT_REASONS.map(r => (
            <label key={r.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-1 text-[15px] hover:bg-[#F0F2F5]">
              <input type="radio" name="channel-report-reason" value={r.id} checked={reason === r.id} onChange={() => setReason(r.id)} className="h-4 w-4 accent-[#0B5C3F]" /> {r.label}
            </label>
          ))}
          <textarea value={note} onChange={e => setNote(e.target.value.slice(0, 500))} rows={3} placeholder="Tell us more (optional)" className="mt-2 w-full resize-none rounded-lg border border-[#CED0D4] px-3 py-2 text-[15px] outline-none focus:border-[#0B5C3F]" />
          {error && <p className="mt-1 text-[13px] font-semibold text-[#B71C1C]" role="alert">{error}</p>}
          <button type="button" onClick={() => void send()} disabled={busy} data-testid="channel-report-send" className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#B71C1C] text-[15px] font-bold text-white disabled:opacity-60">{busy && <Loader2 size={16} className="animate-spin" />} Send report</button>
        </>}
      </div>
    </div>
  );
};

