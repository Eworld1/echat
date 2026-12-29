import { shareableAvatar } from '../../services/myPrivacy';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { ArrowLeft, Ban, Check, Clock, Eye, HelpCircle, LayoutGrid, MessageCircle, Mic, MicOff, Pin, Radio, Reply, Search, Send, Shield, SwitchCamera, Trash2, UserPlus, Users, Video, VideoOff, X } from 'lucide-react';
import type { LocalVideoTrack } from 'livekit-client';
import { fitFor, useBoxSize, useCameraReport, videoBoxStyle } from './videoShape';
import { db } from '../../services/firebase';
import { api } from '../../services/api';
import { addLiveComment, blockLiveViewer, deleteLiveComment, listenFollowerCount, timeoutLiveUser } from '../../services/liveDiscovery';
import { SLOW_MODE_OPTIONS, formatLeones, superChatTier } from '../../config/liveMoney';
import { LIVE_MOD_PERMS, LIVE_MOD_PERM_LABELS, type LiveModPerm } from '../../config/liveModeration';
import { VerifiedBadge } from '../VerifiedBadge';
import type { LiveComment, User } from '../../types';
import { UserAvatar } from '../UserAvatar';
import { LiveHostTools, useLiveRoomDoc } from './LiveHostTools';
import { GiftLayer, QuestionOverlay, isPaid } from './LiveViewerExtras';
import { LiveConfirm } from './LiveConfirm';
import { LiveCommentOverlay, LiveFloatingComments } from './LiveFloatingComments';
import { friendlyError } from '../../services/friendlyError';
import { LiveDetailsCard, LivePeopleCard, LiveStatsGrid, useLiveStats } from './LiveHostPanel';

export interface StreamHealth { quality: string; kbps: number; fps?: number; dropped?: number; resolution?: string }

const compact = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(n);
const timeOf = (at: number, now: number) => { const s = Math.max(0, Math.round((now - at) / 1000)); return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
const clockOf = (ms: number) => { const t = Math.max(0, Math.floor(ms / 1000)); const p = (n: number) => String(n).padStart(2, '0'); return `${p(Math.floor(t / 3600))}:${p(Math.floor((t % 3600) / 60))}:${p(t % 60)}`; };
/** A message is hidden for viewers when it contains one of the host's blocked words. */
export const hasBlockedWord = (text: string, words: string[] | undefined) => Boolean(words?.length && words.some(word => word && text.toLowerCase().includes(word)));

const Toggle: React.FC<{ on: boolean; label: string; onChange: (value: boolean) => void }> = ({ on, label, onChange }) => (
  <label className="flex min-h-10 items-center justify-between gap-3 text-sm">
    <span>{label}</span>
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}>
      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
    </button>
  </label>
);
const Card: React.FC<{ title: string; right?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ title, right, children, className = '' }) => (
  <section className={`rounded-lg border border-[#DADDE1] bg-white p-4 ${className}`}>
    <header className="mb-3 flex items-center justify-between gap-2"><h3 className="text-sm font-semibold text-[#1A1A1A]">{title}</h3>{right}</header>
    {children}
  </section>
);

/** Live viewers line, last ~10 minutes (a point every 10 s). */
const Sparkline: React.FC<{ points: number[] }> = ({ points }) => {
  if (points.length < 2) return <div className="h-14 rounded-md bg-[#F0F2F5]" aria-hidden="true" />;
  const max = Math.max(1, ...points);
  const path = points.map((value, index) => `${(index / (points.length - 1)) * 100},${40 - (value / max) * 36}`).join(' ');
  return <svg viewBox="0 0 100 42" preserveAspectRatio="none" className="h-14 w-full" aria-label="Viewers over time"><polyline points={path} fill="none" stroke="#0B5C3F" strokeWidth="1.6" vectorEffect="non-scaling-stroke" /></svg>;
};

export const LiveStudio: React.FC<{
  streamId: string;
  host: Pick<User, 'id' | 'name' | 'avatar'>;
  startedAt: number;
  title: string;
  isObs: boolean;
  preview: React.ReactNode;
  /** The camera's real shape (width / height): the video box takes it (no crop, no empty borders). */
  previewAspect?: number;
  comments: LiveComment[];
  controls?: { micOn: boolean; camOn: boolean; onToggleMic: () => void; onToggleCam: () => void; onFlip: () => void };
  health: StreamHealth | null;
  replayNote: string;
  onEnd: () => void;
  getCameraTrack?: () => LocalVideoTrack | undefined;
  previewEl?: () => HTMLVideoElement | null;
  onMessage: (text: string) => void;
  /** New followers since the live started (for the summary). */
  onNewFollowers?: (count: number) => void;
}> = ({ streamId, host, startedAt, title, isObs, preview, previewAspect, comments, controls, health, replayNote, onEnd, getCameraTrack, previewEl, onMessage, onNewFollowers }) => {
  const { room, features, productIds, live } = useLiveRoomDoc(streamId);
  const [tab, setTab] = useState<'stream' | 'chat' | 'analytics'>('stream');
  const [now, setNow] = useState(Date.now());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'super' | 'questions'>('all');
  const [openId, setOpenId] = useState('');
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<LiveComment | null>(null);
  const draftRef = useRef<HTMLInputElement | null>(null);
  const [wordDraft, setWordDraft] = useState('');
  const [samples, setSamples] = useState<number[]>([]);
  const [followers, setFollowers] = useState<{ start: number | null; now: number }>({ start: null, now: 0 });
  const [sold, setSold] = useState<Array<{ title: string; count: number }>>([]);
  const [confirmEnd, setConfirmEnd] = useState(false);
  /** Phones: the live fills the screen; the studio (chat tools, analytics, settings) opens over it. */
  const [studioOpen, setStudioOpen] = useState(false);
  const [stageDraft, setStageDraft] = useState('');
  const stageBoxRef = useRef<HTMLDivElement | null>(null);
  const stageSize = useBoxSize(stageBoxRef);
  const stageFit = fitFor(previewAspect ?? 0, stageSize.width, stageSize.height);
  const cameraReport = useCameraReport();
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const viewersNow = Number(live?.viewersCount || 0);
  const viewersRef = useRef(viewersNow); viewersRef.current = viewersNow;
  useEffect(() => {
    const sample = () => setSamples(list => [...list.slice(-59), viewersRef.current]);
    sample();
    const timer = window.setInterval(sample, 10_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => listenFollowerCount(host.id, count => setFollowers(value => ({ start: value.start ?? count, now: count }))), [host.id]);
  // The live's real numbers, counted on the server every 30 s while the Analytics column is on screen.
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia?.('(min-width: 1024px)').matches);
  useEffect(() => {
    const query = window.matchMedia?.('(min-width: 1024px)');
    if (!query) return;
    const change = () => setWide(query.matches);
    query.addEventListener?.('change', change);
    return () => query.removeEventListener?.('change', change);
  }, []);
  const { stats, error: statsError } = useLiveStats(streamId, wide || tab === 'analytics');
  const newFollowers = stats?.newFollowers ?? Math.max(0, followers.now - (followers.start ?? followers.now));
  useEffect(() => { onNewFollowers?.(newFollowers); }, [newFollowers, onNewFollowers]);
  // Top products sold: Marketplace orders for this live's items since it started (checked every minute).
  const productKey = productIds.join(',');
  useEffect(() => {
    if (!features.shopping || !productKey) return;
    const ids = productKey.split(',');
    const load = () => void getDocs(query(collection(db, 'echat_v2_market_orders'), where('sellerId', '==', host.id))).then(snapshot => {
      const counts = new Map<string, { title: string; count: number }>();
      snapshot.docs.map(item => item.data()).filter(order => ids.includes(String(order.listingId)) && Number(order.createdAt) >= startedAt && order.status !== 'declined')
        .forEach(order => { const key = String(order.listingId); const current = counts.get(key) || { title: String(order.listingTitle || 'Item'), count: 0 }; current.count += Number(order.quantity || 1); counts.set(key, current); });
      setSold([...counts.values()].sort((a, b) => b.count - a.count).slice(0, 5));
    }).catch(() => {});
    load();
    const timer = window.setInterval(load, 60_000);
    return () => window.clearInterval(timer);
  }, [features.shopping, productKey, host.id, startedAt]);

  const cohosts = room?.cohosts || [];
  const nameOf = (uid: string) => comments.find(c => c.userId === uid)?.userName || 'Moderator';
  const shown = useMemo(() => comments.filter(c => {
    if (filter === 'super' && !isPaid(c, room)) return false;
    if (filter === 'questions' && c.kind !== 'question') return false;
    const term = search.trim().toLowerCase();
    return !term || c.text.toLowerCase().includes(term) || c.userName.toLowerCase().includes(term);
  }), [comments, filter, search, room]);
  useEffect(() => { if (!search && filter === 'all') listRef.current?.scrollTo({ top: listRef.current.scrollHeight }); }, [shown.length, search, filter]);

  const roomAction = (action: string, data: Record<string, unknown> = {}, done = '') =>
    void api.liveRoomAction(streamId, action, data).then(() => { if (done) onMessage(done); }).catch(error => onMessage(friendlyError(error, 'Could not update the live')));
  const act = async (label: string, run: () => Promise<unknown>) => {
    setOpenId('');
    try { await run(); onMessage(label); } catch (error) { onMessage(friendlyError(error, 'Could not do that')); }
  };
  const sendAsHost = async () => {
    const text = draft.trim();
    if (!text) return;
    try {
      await addLiveComment(streamId, {
        userId: host.id, userName: host.name, userAvatar: shareableAvatar(host.avatar), text: text.slice(0, 500), createdAt: Date.now(), isHost: true,
        ...(replyTo ? { replyTo: { id: replyTo.id, userName: replyTo.userName, text: replyTo.text.slice(0, 80) } } : {})
      });
      setDraft('');
      setReplyTo(null);
    } catch (error) { onMessage(friendlyError(error, 'Could not send your comment. Please try again.')); } // text stays for a retry
  };
  const blocked = room?.blockedWords || [];
  const setBlocked = (words: string[]) => roomAction('chat-settings', { blockedWords: words }, 'Blocked words saved');
  const supporters = Object.entries(room?.supporters || {}).map(([uid, value]) => ({ uid, ...value })).sort((a, b) => b.amount - a.amount).slice(0, 3);
  const poll = room?.poll;
  const healthColour = health?.quality === 'Excellent' ? '#2E9E5B' : health?.quality === 'Good' ? '#E0A100' : health?.quality === 'Poor' ? '#E41E3F' : '#8A8D91';

  /* ---------------------------------------------------------- columns */
  const healthBlock = (
    <div className="border-t border-white/10 px-3 py-2.5 text-xs" role="status" aria-label="Stream health">
      <p className="flex items-center gap-2 font-semibold"><span className="h-2.5 w-2.5 rounded-full" style={{ background: healthColour }} />Stream health: {health?.quality || 'Checking'}</p>
      <p className="mt-1 text-white/70">{health ? `${(health.kbps / 1000).toFixed(1)} Mbps${health.fps !== undefined ? ` · ${health.fps} fps` : ''}${health.resolution ? ` · ${health.resolution}` : ''}${health.dropped !== undefined ? ` · ${health.dropped} dropped frames` : ''}` : 'Waiting for numbers…'}</p>
      <p className="mt-1 text-white/70">{replayNote}</p>
    </div>
  );
  const toolsBlock = (
    <div className="border-t border-white/10 p-2">
      <LiveHostTools streamId={streamId} comments={comments} room={room} features={features} productIds={productIds} getCameraTrack={getCameraTrack} previewEl={previewEl} onMessage={onMessage} />
    </div>
  );
  /** Phones: what the Stream tab of the studio sheet shows (the video itself stays full screen behind it). */
  const phoneToolsColumn = (
    <div className="space-y-3">
      <section className="overflow-hidden rounded-lg bg-[#1A1A1A] text-white">{healthBlock}{toolsBlock}</section>
      {cameraReport && <section data-testid="live-camera-check" className="rounded-lg border border-[#DADDE1] bg-white p-3 text-xs">
        <p className="text-sm font-semibold">Camera check</p>
        <p className={`mt-1 font-semibold ${cameraReport.ok ? 'text-[#0B5C3F]' : 'text-[#E41E3F]'}`}>{cameraReport.ok ? 'Matches how the phone is held' : 'The camera did not turn to match the phone'}</p>
        <p className="mt-1">{cameraReport.upright ? 'Upright' : 'Sideways'} ({cameraReport.orientation}) · frames {cameraReport.frames} · camera says {cameraReport.settings}</p>
        <p className="mt-1 break-words text-[#65676B]">{cameraReport.steps.join(' · ')}</p>
      </section>}
      <LiveDetailsCard streamId={streamId} hostId={host.id} title={live?.title || title} description={live?.description || ''} onMessage={onMessage} />
    </div>
  );
  const streamColumn = (
    <div className="space-y-3">
      <section className="overflow-hidden rounded-lg bg-[#1A1A1A] text-white">
        <div className="relative bg-black" style={videoBoxStyle(previewAspect ?? 16 / 9, '62dvh')} data-testid="live-host-video-box">
          {preview}
          {/* New comments float over the video for the host, 5 s each (Facebook / TikTok Live style) */}
          <LiveFloatingComments comments={comments} hostId={host.id} className="bottom-3" />
          <GiftLayer comments={comments} room={room} />
          <QuestionOverlay room={room} />
        </div>
        <div className="flex flex-wrap items-center gap-2 p-3">
          {controls && <>
            <button type="button" onClick={controls.onToggleMic} aria-label={controls.micOn ? 'Mute microphone' : 'Unmute microphone'} className={`flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold ${controls.micOn ? 'bg-white/10' : 'bg-[#E41E3F]'}`}>{controls.micOn ? <Mic size={16} /> : <MicOff size={16} />}{controls.micOn ? 'Mute' : 'Unmute'}</button>
            <button type="button" onClick={controls.onToggleCam} aria-label={controls.camOn ? 'Turn camera off' : 'Turn camera on'} className={`flex h-10 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold ${controls.camOn ? 'bg-white/10' : 'bg-[#E41E3F]'}`}>{controls.camOn ? <Video size={16} /> : <VideoOff size={16} />}{controls.camOn ? 'Camera' : 'Camera off'}</button>
            <button type="button" onClick={controls.onFlip} aria-label="Flip camera" className="flex h-10 items-center gap-1.5 rounded-lg bg-white/10 px-3 text-sm font-semibold"><SwitchCamera size={16} />Flip</button>
          </>}
          <button type="button" onClick={() => setConfirmEnd(true)} className="ml-auto h-10 rounded-lg bg-[#E41E3F] px-4 text-sm font-semibold">End Live</button>
        </div>
        {healthBlock}
        {toolsBlock}
      </section>
      <LiveDetailsCard streamId={streamId} hostId={host.id} title={live?.title || title} description={live?.description || ''} onMessage={onMessage} />
    </div>
  );

  const chatColumn = (
    <div className="flex min-h-0 flex-col gap-3">
      <section className="flex min-h-[460px] flex-1 flex-col rounded-lg border border-[#DADDE1] bg-white lg:min-h-[520px]">
        <header className="space-y-2 border-b border-[#E4E6EB] p-3">
          <h3 className="text-sm font-semibold">Comments <span className="font-normal text-[#65676B]">{comments.length}</span></h3>
          <label className="flex h-9 items-center gap-2 rounded-lg bg-[#F0F2F5] px-3"><Search size={15} className="text-[#65676B]" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search chat" aria-label="Search chat" className="min-w-0 flex-1 bg-transparent text-sm outline-none" /></label>
          <div className="flex gap-1.5" role="tablist" aria-label="Filter chat">
            {([['all', 'All'], ['super', 'Super Chat only'], ['questions', 'Questions only']] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)} className={`h-8 rounded-full px-3 text-xs font-semibold ${filter === id ? 'bg-[#0B5C3F] text-white' : 'bg-[#F0F2F5] text-[#1A1A1A]'}`}>{label}</button>)}
          </div>
        </header>
        <div ref={listRef} className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
          {shown.length === 0 && <p className="py-8 text-center text-sm text-[#65676B]">{comments.length ? 'No messages match.' : 'No comments yet. Comments from your viewers show here at once.'}</p>}
          {shown.map(c => {
            const paid = isPaid(c, room);
            const tier = paid && c.kind === 'superchat' ? superChatTier(c.amount || 0) : null;
            const hidden = hasBlockedWord(c.text, blocked);
            const isMod = cohosts.includes(c.userId);
            const own = c.userId === host.id;
            return (
              <div key={c.id} className="rounded-lg" style={tier ? { background: tier.bg } : undefined}>
                <button type="button" onClick={() => setOpenId(id => id === c.id ? '' : c.id)} aria-expanded={openId === c.id} className={`flex w-full items-start gap-2 rounded-lg p-2 text-left text-sm ${tier ? '' : 'hover:bg-[#F0F2F5]'}`}>
                  <UserAvatar src={c.userAvatar} name={c.userName} size={32} />
                  <span data-testid="studio-comment" className={`min-w-0 flex-1 ${c.pending ? 'opacity-60' : ''}`}>
                    <span className="flex min-w-0 items-center gap-1.5 text-xs">
                      <span className="truncate font-semibold text-[#1A1A1A]">{c.userName}</span>
                      {(own || c.isHost) && <span className="shrink-0 rounded bg-[#E41E3F] px-1.5 py-px text-[10px] font-bold uppercase text-white">Host</span>}
                      {c.userVerified && <VerifiedBadge size={13} />}
                      {isMod && <span className="shrink-0 text-[#65676B]">Moderator</span>}
                      {c.held && <span className="shrink-0 rounded bg-[#F0F2F5] px-1.5 py-px text-[10px] font-bold uppercase text-[#65676B]">Held</span>}
                      <span className="shrink-0 text-[#8A8D91]">{c.pending ? 'Sending…' : timeOf(c.createdAt, now)}</span>
                    </span>
                    {c.replyTo && <span className="mt-0.5 block truncate border-l-2 border-[#BCC0C4] pl-2 text-xs text-[#65676B]">{c.replyTo.userName}: {c.replyTo.text}</span>}
                    {paid && <span className="mr-1.5 rounded bg-[#1A1A1A] px-1.5 py-0.5 text-[10px] font-bold text-white">{formatLeones(c.amount || 0)}</span>}
                    {c.kind === 'question' && <span className="mr-1.5 rounded bg-[#E7F1EC] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#0B5C3F]">Question</span>}
                    {hidden && <span className="mr-1.5 rounded bg-[#F0F2F5] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#65676B]">Hidden word</span>}
                    <span className={`break-words ${hidden ? 'text-[#8A8D91] line-through' : 'text-[#1A1A1A]'}`}>{c.text}</span>
                  </span>
                </button>
                {openId === c.id && <div className="flex flex-wrap gap-1.5 px-2 pb-2">
                  {!c.kind && !own && <button type="button" onClick={() => { setOpenId(''); setReplyTo(c); window.setTimeout(() => draftRef.current?.focus(), 0); }} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold"><Reply size={13} />Reply</button>}
                  {!c.kind && <button type="button" onClick={() => { setOpenId(''); roomAction('pin', { commentId: c.id }, 'Message pinned'); }} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold"><Pin size={13} />Pin</button>}
                  {c.kind === 'question' && <button type="button" onClick={() => { setOpenId(''); roomAction('show-question', { commentId: c.id }, 'Question on screen'); }} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold"><HelpCircle size={13} />Show on screen</button>}
                  <button type="button" onClick={() => void act('Message hidden', () => deleteLiveComment(streamId, c.id))} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold"><Trash2 size={13} />Hide</button>
                  {!own && <>
                    <button type="button" onClick={() => void act(`${c.userName} can't chat for 5 minutes`, () => timeoutLiveUser(streamId, host.id, c.userId, 5))} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold"><Clock size={13} />Timeout 5 min</button>
                    <button type="button" onClick={() => void act(`${c.userName} is banned`, () => blockLiveViewer(streamId, c.userId))} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#B3261E]"><Ban size={13} />Ban user</button>
                    <button type="button" onClick={() => { setOpenId(''); roomAction(isMod ? 'cohost-remove' : 'cohost-add', { userId: c.userId }, isMod ? 'Moderator removed' : `${c.userName} is now a moderator`); }} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold"><Shield size={13} />{isMod ? 'Remove moderator' : 'Make moderator'}</button>
                    {!isObs && <button type="button" onClick={() => { setOpenId(''); roomAction('invite', { userId: c.userId, name: c.userName, avatar: c.userAvatar }, `Invited ${c.userName}`); }} className="flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold"><UserPlus size={13} />Invite on camera</button>}
                  </>}
                </div>}
              </div>
            );
          })}
        </div>
        <div className="border-t border-[#E4E6EB]">
          {replyTo && <div className="flex items-center gap-2 px-3 pt-2 text-xs text-[#65676B]"><span className="min-w-0 flex-1 truncate">Replying to <b className="text-[#1A1A1A]">{replyTo.userName}</b>: {replyTo.text}</span><button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply" className="grid h-6 w-6 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={13} /></button></div>}
          <div className="flex gap-1 overflow-x-auto px-2 pt-2 [scrollbar-width:none]" aria-label="Emojis">
            {['🙏', '😂', '🔥', '👏', '💚', '😍', '🇸🇱', '👍'].map(emoji => <button key={emoji} type="button" onClick={() => setDraft(value => (value + emoji).slice(0, 500))} aria-label={`Add ${emoji}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-lg hover:bg-[#F0F2F5]">{emoji}</button>)}
          </div>
          <form onSubmit={event => { event.preventDefault(); void sendAsHost(); }} className="flex items-center gap-2 p-2">
            <UserAvatar src={host.avatar} name={host.name} size={32} />
            <input ref={draftRef} value={draft} onChange={event => setDraft(event.target.value)} maxLength={500} placeholder={replyTo ? `Reply to ${replyTo.userName}...` : 'Add a comment...'} aria-label="Add a comment" className="h-10 min-w-0 flex-1 rounded-full bg-[#F0F2F5] px-4 text-sm outline-none" />
            <button type="submit" disabled={!draft.trim()} aria-label="Send comment" className="ec-btn-blue grid h-10 w-10 shrink-0 place-items-center rounded-full disabled:opacity-50"><Send size={16} /></button>
          </form>
        </div>
      </section>

      <Card title="Chat settings">
        <div className="mb-2">
          <p className="text-sm">Slow mode</p>
          <div className="mt-1.5 grid grid-cols-4 gap-1.5">{SLOW_MODE_OPTIONS.map(seconds => <button key={seconds} type="button" aria-pressed={(room?.slowMode || 0) === seconds} onClick={() => roomAction('slow-mode', { seconds }, seconds ? `Slow mode ${seconds}s` : 'Slow mode off')} className={`h-9 rounded-md text-sm font-semibold ${(room?.slowMode || 0) === seconds ? 'bg-[#0B5C3F] text-white' : 'bg-[#F0F2F5]'}`}>{seconds ? `${seconds}s` : 'Off'}</button>)}</div>
        </div>
        <Toggle on={Boolean(room?.subscribersOnly)} label="Subscribers-only chat" onChange={value => roomAction('chat-settings', { subscribersOnly: value }, value ? 'Only subscribers can chat' : 'Everyone can chat')} />
        <Toggle on={Boolean(room?.emojiOnly)} label="Emoji-only chat" onChange={value => roomAction('chat-settings', { emojiOnly: value }, value ? 'Emoji-only chat on' : 'Emoji-only chat off')} />
        <div className="mt-3">
          <p className="text-sm">Blocked words</p>
          <p className="text-xs text-[#65676B]">Comments with these words are held: only you, your moderators and the writer see them.</p>
          <form onSubmit={event => { event.preventDefault(); const word = wordDraft.trim().toLowerCase(); if (word && !blocked.includes(word)) setBlocked([...blocked, word]); setWordDraft(''); }} className="mt-1.5 flex gap-2">
            <input value={wordDraft} onChange={event => setWordDraft(event.target.value.slice(0, 30))} placeholder="Type a word" aria-label="Blocked word" className="h-9 min-w-0 flex-1 rounded-md bg-[#F0F2F5] px-3 text-sm outline-none" />
            <button type="submit" disabled={!wordDraft.trim()} className="h-9 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold disabled:opacity-50">Add</button>
          </form>
          {blocked.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{blocked.map(word => <span key={word} className="flex h-7 items-center gap-1 rounded-full bg-[#F0F2F5] pl-3 pr-1 text-xs font-semibold">{word}<button type="button" onClick={() => setBlocked(blocked.filter(item => item !== word))} aria-label={`Remove ${word}`} className="grid h-5 w-5 place-items-center rounded-full hover:bg-[#DADDE1]"><X size={11} /></button></span>)}</div>}
        </div>
        <div className="mt-3">
          <p className="text-sm">Moderators</p>
          <p className="text-xs text-[#65676B]">Tap a chat message → Make moderator. Choose what each moderator may do; they also run polls and show questions.</p>
          {cohosts.length === 0 ? <p className="mt-1.5 text-xs text-[#65676B]">No moderators yet.</p> : <ul className="mt-1.5 space-y-1.5" data-testid="studio-moderators">{cohosts.map(uid => {
            const perms = room?.modPerms?.[uid] ?? [...LIVE_MOD_PERMS];
            const toggle = (perm: LiveModPerm) => roomAction('mod-perms', { userId: uid, perms: perms.includes(perm) ? perms.filter(item => item !== perm) : [...perms, perm] }, 'Moderator permissions saved');
            return (
              <li key={uid} className="rounded-md bg-[#F0F2F5] px-3 py-2 text-sm" data-testid="studio-moderator">
                <div className="flex items-center justify-between"><span className="flex items-center gap-1.5 font-semibold"><Shield size={13} />{nameOf(uid)}</span><button type="button" onClick={() => roomAction('cohost-remove', { userId: uid }, 'Moderator removed')} className="text-xs font-semibold text-[#0B5C3F]">Remove</button></div>
                <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label={`What ${nameOf(uid)} may do`}>{LIVE_MOD_PERMS.map(perm => (
                  <button key={perm} type="button" role="checkbox" aria-checked={perms.includes(perm)} data-testid={`studio-mod-perm-${perm}`} onClick={() => toggle(perm)}
                    className={`flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-semibold ${perms.includes(perm) ? 'bg-[#0B5C3F] text-white' : 'bg-white text-[#65676B]'}`}>{perms.includes(perm) && <Check size={12} />}{LIVE_MOD_PERM_LABELS[perm]}</button>
                ))}</div>
              </li>
            );
          })}</ul>}
        </div>
      </Card>
      <LivePeopleCard streamId={streamId} hostId={host.id} cohosts={cohosts} onMessage={onMessage} />
    </div>
  );

  const analyticsColumn = (
    <div className="space-y-3">
      <Card title="Live viewers now" right={<span className="flex items-center gap-1 text-xs text-[#65676B]"><Users size={13} />Peak {compact(Math.max(Number(live?.peakViewers || 0), stats?.peakViewers || 0, viewersNow))}</span>}>
        <p className="text-4xl font-bold text-[#1A1A1A]" aria-label="Live viewers now">{compact(viewersNow)}</p>
        <Sparkline points={samples} />
      </Card>
      <LiveStatsGrid stats={stats} error={statsError} live />
      <Card title="Earnings this live">
        <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 text-sm">
          <dt className="text-[#65676B]">Super Chat &amp; Stickers</dt><dd className="font-semibold">{formatLeones(room?.earningsSuperChat || 0)}</dd>
          <dt className="text-[#65676B]">Gifts</dt><dd className="font-semibold">{formatLeones(room?.earningsGifts || 0)}</dd>
          <dt className="border-t border-[#E4E6EB] pt-1.5 font-semibold">Total</dt><dd className="border-t border-[#E4E6EB] pt-1.5 text-lg font-bold text-[#0B5C3F]">{formatLeones(room?.earnings || 0)}</dd>
        </dl>
      </Card>
      <Card title="Top supporters">
        {supporters.length === 0 ? <p className="text-sm text-[#65676B]">No Super Chats or gifts yet.</p> : <ol className="space-y-2">{supporters.map((item, index) => <li key={item.uid} className="flex items-center gap-2 text-sm"><span className="w-4 text-xs font-bold text-[#65676B]">{index + 1}</span><UserAvatar src={item.avatar} name={item.name} size={28} /><span className="min-w-0 flex-1 truncate font-semibold">{item.name}</span><span className="font-semibold">{formatLeones(item.amount)}</span></li>)}</ol>}
      </Card>
      <Card title="Poll results">
        {!poll ? <p className="text-sm text-[#65676B]">No poll running. Start one from Poll under the video.</p> : <>
          <p className="text-sm font-semibold">{poll.question}</p>
          <p className="text-xs text-[#65676B]">{poll.total} {poll.total === 1 ? 'vote' : 'votes'}{poll.open ? ' · open' : ' · ended'}</p>
          <div className="mt-2 space-y-1.5">{poll.options.map((option, index) => { const count = poll.counts?.[`o${index}`] || 0; const percent = poll.total ? Math.round((count / poll.total) * 100) : 0; return (
            <div key={index}><div className="flex justify-between text-xs"><span className="truncate">{option}</span><span className="font-semibold">{percent}% · {count}</span></div><div className="mt-0.5 h-2 rounded-full bg-[#F0F2F5]"><div className="h-2 rounded-full bg-[#0B5C3F] transition-all" style={{ width: `${percent}%` }} /></div></div>
          ); })}</div>
        </>}
      </Card>
      {features.shopping && <Card title="Top products sold">
        {sold.length === 0 ? <p className="text-sm text-[#65676B]">No orders from this live yet.</p> : <ol className="space-y-1.5">{sold.map(item => <li key={item.title} className="flex justify-between gap-2 text-sm"><span className="truncate">{item.title}</span><span className="font-semibold">{item.count} sold</span></li>)}</ol>}
      </Card>}
    </div>
  );

  const endConfirm = <LiveConfirm open={confirmEnd} title="End Live?" text="Are you sure you want to end live? Viewers will see Live Ended." confirmLabel="End Live" onCancel={() => setConfirmEnd(false)} onConfirm={() => { setConfirmEnd(false); onEnd(); }} />;
  const openStudio = (which: 'stream' | 'chat' | 'analytics') => { setTab(which); setStudioOpen(true); };
  const sendFromStage = async () => {
    const text = stageDraft.trim();
    if (!text) return;
    try {
      await addLiveComment(streamId, { userId: host.id, userName: host.name, userAvatar: shareableAvatar(host.avatar), text: text.slice(0, 500), createdAt: Date.now(), isHost: true });
      setStageDraft('');
    } catch (error) { onMessage(friendlyError(error, 'Could not send your comment. Please try again.')); }
  };
  const railButton = (label: string, icon: React.ReactNode, onClick: () => void, options: { active?: boolean; testId?: string; badge?: number; ariaLabel?: string } = {}) => (
    <button type="button" onClick={onClick} aria-label={options.ariaLabel || label} data-testid={options.testId} className="flex w-14 flex-col items-center gap-1 text-[11px] font-semibold text-white">
      <span className={`relative grid h-11 w-11 place-items-center rounded-full [@media(max-height:540px)]:h-10 [@media(max-height:540px)]:w-10 ${options.active ? 'bg-[#E41E3F]' : 'bg-black/45'}`}>
        {icon}
        {Boolean(options.badge) && <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-[#E41E3F] px-1 text-center text-[10px] font-bold leading-5">{compact(options.badge || 0)}</span>}
      </span>
      <span className="drop-shadow [@media(max-height:540px)]:hidden">{label}</span>
    </button>
  );

  // ===== Phones and small tablets: full-screen live (like Facebook / YouTube Live on a phone) =====
  if (!wide) {
    return (
      <div className="ec-human fixed inset-0 z-50 overflow-hidden bg-black text-white" role="dialog" aria-label="Live Studio" data-testid="live-host-stage" data-live-id={streamId}>
        {/* The camera fills the screen: upright 9:16, sideways 16:9, never cropped, never stretched */}
        <div ref={stageBoxRef} className="group absolute inset-0" data-testid="live-host-video-box" data-fit={stageFit}>
          {preview}
          <GiftLayer comments={comments} room={room} />
          <QuestionOverlay room={room} />
        </div>

        <header className="absolute inset-x-0 top-0 z-30 flex items-start gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div className="flex min-w-0 items-center gap-2 rounded-full bg-black/45 py-1 pl-1 pr-3">
            <UserAvatar src={host.avatar} name={host.name} size={32} />
            <div className="min-w-0">
              <p className="max-w-[40vw] truncate text-[13px] font-semibold leading-tight">{live?.title || title || `${host.name} is live`}</p>
              <p className="font-mono text-[11px] leading-tight text-white/80">{clockOf(now - startedAt)}{isObs ? ' · OBS' : ''}</p>
            </div>
          </div>
          <span className="ml-auto flex h-7 shrink-0 items-center gap-1 rounded-md bg-[#E41E3F] px-2 text-xs font-bold uppercase"><span className="h-1.5 w-1.5 rounded-full bg-white" />Live</span>
          <span className="flex h-7 shrink-0 items-center gap-1 rounded-md bg-black/45 px-2 text-xs font-semibold" aria-label={`${viewersNow} watching`}><Eye size={13} />{compact(viewersNow)}</span>
          <button type="button" onClick={() => setConfirmEnd(true)} aria-label="End live" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-black/45"><X size={18} /></button>
        </header>
        {(health?.quality === 'Good' || health?.quality === 'Poor') && <p role="status" className="absolute left-3 top-[calc(max(0.75rem,env(safe-area-inset-top))+44px)] z-30 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-semibold"><span className="h-2 w-2 rounded-full" style={{ background: healthColour }} />{health?.quality === 'Poor' ? 'Weak connection' : 'Good connection'}</p>}

        {/* Sideways (a short screen): smaller buttons without labels, from the top, so they all fit */}
        <nav aria-label="Live controls" className="absolute bottom-36 right-2 z-30 flex flex-col items-center gap-3 [@media(max-height:540px)]:bottom-auto [@media(max-height:540px)]:top-14 [@media(max-height:540px)]:gap-1.5">
          {controls && railButton('Flip', <SwitchCamera size={20} />, controls.onFlip, { ariaLabel: 'Flip camera', testId: 'live-host-flip' })}
          {controls && railButton(controls.micOn ? 'Mute' : 'Unmute', controls.micOn ? <Mic size={20} /> : <MicOff size={20} />, controls.onToggleMic, { active: !controls.micOn, ariaLabel: controls.micOn ? 'Mute microphone' : 'Unmute microphone' })}
          {controls && railButton(controls.camOn ? 'Camera' : 'Camera off', controls.camOn ? <Video size={20} /> : <VideoOff size={20} />, controls.onToggleCam, { active: !controls.camOn, ariaLabel: controls.camOn ? 'Turn camera off' : 'Turn camera on' })}
          {railButton('Comments', <MessageCircle size={20} />, () => openStudio('chat'), { badge: comments.length, testId: 'live-host-comments', ariaLabel: 'Open comments' })}
          {railButton('Studio', <LayoutGrid size={20} />, () => openStudio('stream'), { testId: 'live-host-studio', ariaLabel: 'Open studio tools' })}
        </nav>

        {/* New comments over the video, newest at the bottom */}
        <LiveCommentOverlay comments={comments} hostId={host.id} max={5} className="bottom-36 [@media(max-height:540px)]:bottom-20 [@media(max-height:540px)]:max-w-xs" />

        <div className="absolute inset-x-0 bottom-0 z-30 flex flex-col gap-3 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] [@media(max-height:540px)]:flex-row-reverse [@media(max-height:540px)]:items-center [@media(max-height:540px)]:pr-16">
          <button type="button" onClick={() => setConfirmEnd(true)} data-testid="live-host-end" className="mx-auto flex h-12 w-full max-w-xs items-center justify-center gap-2 rounded-full bg-[#E41E3F] text-base font-bold [@media(max-height:540px)]:mx-0 [@media(max-height:540px)]:h-11 [@media(max-height:540px)]:w-auto [@media(max-height:540px)]:shrink-0 [@media(max-height:540px)]:px-5"><X size={18} />End Live</button>
          <form onSubmit={event => { event.preventDefault(); void sendFromStage(); }} className="flex min-w-0 flex-1 items-center gap-2 [@media(max-height:540px)]:max-w-md">
            <input value={stageDraft} onChange={event => setStageDraft(event.target.value)} maxLength={500} placeholder="Say something…" aria-label="Say something to your viewers" className="h-11 min-w-0 flex-1 rounded-full bg-black/50 px-4 text-sm text-white outline-none placeholder:text-white/70" />
            <button type="submit" disabled={!stageDraft.trim()} aria-label="Send comment" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#0B5C3F] disabled:opacity-50"><Send size={17} /></button>
          </form>
        </div>

        {studioOpen && (
          <div className="fixed inset-0 z-[60] flex flex-col bg-[#F0F2F5] text-[#1A1A1A]" role="dialog" aria-label="Studio tools" data-testid="live-host-studio-sheet">
            <header className="flex items-center gap-2 border-b border-[#DADDE1] bg-white px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
              <button type="button" onClick={() => setStudioOpen(false)} aria-label="Back to live" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={20} /></button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{live?.title || title || `${host.name} is live`}</p>
                <p className="flex items-center gap-2 text-xs text-[#65676B]"><span className="flex items-center gap-1 rounded bg-[#E41E3F] px-1.5 py-0.5 text-[10px] font-bold uppercase text-white"><Radio size={10} />Live</span><span className="font-mono">{clockOf(now - startedAt)}</span><span>· {compact(viewersNow)} watching</span></p>
              </div>
            </header>
            <nav className="grid grid-cols-3 border-b border-[#DADDE1] bg-white" role="tablist" aria-label="Studio sections">
              {([['stream', 'Stream'], ['chat', `Comments ${comments.length}`], ['analytics', 'Analytics']] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`h-11 border-b-2 text-sm font-semibold ${tab === id ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B]'}`}>{label}</button>)}
            </nav>
            <main className="min-h-0 flex-1 overflow-y-auto p-3">
              <div className={tab === 'stream' ? '' : 'hidden'}>{phoneToolsColumn}</div>
              <div className={`${tab === 'chat' ? 'flex' : 'hidden'} min-h-full flex-col`}>{chatColumn}</div>
              <div className={tab === 'analytics' ? '' : 'hidden'}>{analyticsColumn}</div>
            </main>
          </div>
        )}
        {endConfirm}
      </div>
    );
  }

  return (
    <div className="ec-human fixed inset-0 z-50 flex flex-col bg-[#F0F2F5] text-[#1A1A1A]" role="dialog" aria-label="Live Studio">
      <header className="flex items-center gap-3 border-b border-[#DADDE1] bg-white px-3 py-2.5 sm:px-4">
        <UserAvatar src={host.avatar} name={host.name} size={36} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{live?.title || title || `${host.name} is live`}</p>
          <p className="flex items-center gap-2 text-xs text-[#65676B]"><span className="flex items-center gap-1 rounded bg-[#E41E3F] px-1.5 py-0.5 text-[10px] font-bold uppercase text-white"><Radio size={10} />Live</span><span className="font-mono">{clockOf(now - startedAt)}</span><span>· {compact(viewersNow)} watching</span>{isObs && <span>· OBS</span>}</p>
        </div>
        <button type="button" onClick={() => setConfirmEnd(true)} className="hidden h-9 rounded-lg bg-[#E41E3F] px-4 text-sm font-semibold text-white sm:block">End Live</button>
      </header>
      <nav className="grid grid-cols-3 border-b border-[#DADDE1] bg-white lg:hidden" role="tablist" aria-label="Studio sections">
        {([['stream', 'Stream'], ['chat', `Comments ${comments.length}`], ['analytics', 'Analytics']] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`h-11 border-b-2 text-sm font-semibold ${tab === id ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#65676B]'}`}>{label}</button>)}
      </nav>
      <main className="min-h-0 flex-1 overflow-y-auto p-3 lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.85fr)] lg:gap-3 lg:overflow-hidden">
        <div className={`${tab === 'stream' ? '' : 'hidden'} lg:block lg:min-h-0 lg:overflow-y-auto`}>{streamColumn}</div>
        <div className={`${tab === 'chat' ? 'flex' : 'hidden'} min-h-full flex-col lg:flex lg:min-h-0 lg:overflow-y-auto`}>{chatColumn}</div>
        <div className={`${tab === 'analytics' ? '' : 'hidden'} lg:block lg:min-h-0 lg:overflow-y-auto`}>{analyticsColumn}</div>
      </main>
      {endConfirm}
    </div>
  );
};
