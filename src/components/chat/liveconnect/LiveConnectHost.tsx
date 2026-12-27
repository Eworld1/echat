import React, { Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Check, Clock, Eye, Heart, MessageCircle, Pause, Radio, Search, UserPlus, Users, X } from 'lucide-react';
import {
  closeLiveSession, currentLiveSession, LIVE_CONNECT_EVENT, loadLiveScreen, newLiveKey, onLiveSession, setLiveSession, startLive, watchLive,
  type LiveConnectNews, type LiveConnectSession, type LiveInfo, type LivePerson, type LivePickPerson, type LiveSummary
} from '../../../services/liveConnect';
import { useAuth } from '../../../context/AuthContext';
import { isChatMuted, notifyOf, useChatSettings } from '../../../services/chatSettings';
import { useBackButton } from '../../../hooks/useBackButton';
import { UserAvatar } from '../../UserAvatar';

const LiveConnectScreen = React.lazy(() => loadLiveScreen().then(module => ({ default: module.LiveConnectScreen })));
const MenuGoLive = React.lazy(() => import('./MenuGoLive').then(module => ({ default: module.MenuGoLive })));
const GREEN = '#0B5C3F';

/**
 * Echat Live Connect on this phone (mounted once in Echat Chat): the "Go live" setup sheet, the live
 * screen (broadcaster or viewer), the broadcaster's summary afterwards, and a viewer's "live ended".
 */
export const LiveConnectHost: React.FC = () => {
  const session = useSyncExternalStore(onLiveSession, currentLiveSession);
  return <><LiveAlerts busy={Boolean(session)} />{session && <LiveSessionView session={session} />}</>;
};

/**
 * Someone I may watch went live: a banner at the top ("Esi is live · Watch"), once per live, not for my
 * own live, not while I'm already in a live, and not when that chat is muted or pop-ups are off in
 * Settings > Notifications. Opening the app from the phone notification (/chat?live=<id>) opens the live.
 */
const LiveAlerts: React.FC<{ busy: boolean }> = ({ busy }) => {
  const { user } = useAuth();
  const myId = user?.id || '';
  const settings = useChatSettings(myId);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [alert, setAlert] = useState<{ live: LiveInfo; invitedBy?: LivePerson } | null>(null);
  const seen = useRef(new Set<string>());

  // From the phone notification.
  useEffect(() => {
    if (!myId) return;
    // Echat Chat cleans the address on start and keeps the live's id for us (MessengerApp); used once.
    let id = '';
    try {
      id = new URLSearchParams(window.location.search).get('live') || sessionStorage.getItem('echat_open_live') || '';
      sessionStorage.removeItem('echat_open_live');
    } catch { /* ignore */ }
    if (!/^live_[\w-]{1,80}$/.test(id)) return;
    seen.current.add(id);
    try { const url = new URL(window.location.href); if (url.searchParams.has('live')) { url.searchParams.delete('live'); window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash); } } catch { /* ignore */ }
    watchLive(id, '');
  }, [myId]);

  useEffect(() => {
    if (!myId) return;
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<LiveConnectNews>).detail;
      if (!news?.live) return;
      if (news.type === 'live_connect_ended') { setAlert(current => (current?.live.id === news.live.id ? null : current)); return; }
      if (news.type !== 'live_connect_started' || news.live.host.id === myId || seen.current.has(news.live.id)) return;
      seen.current.add(news.live.id);
      const current = settingsRef.current;
      const chatKey = news.live.source.kind === 'group' ? news.live.source.groupId : news.live.host.id;
      if (!notifyOf(current).popup || isChatMuted(current, chatKey) || isChatMuted(current, news.live.host.id)) return;
      setAlert({ live: news.live, invitedBy: news.invitedBy });
    };
    window.addEventListener(LIVE_CONNECT_EVENT, onNews);
    return () => window.removeEventListener(LIVE_CONNECT_EVENT, onNews);
  }, [myId]);
  useEffect(() => { if (!alert) return; const timer = window.setTimeout(() => setAlert(null), 12_000); return () => window.clearTimeout(timer); }, [alert]);
  if (!alert || busy) return null;
  const { live, invitedBy } = alert;
  const where = live.source.kind === 'group' ? ` in ${live.source.groupName}` : '';
  return (
    <div role="status" aria-live="polite" data-testid="live-alert" className="fixed inset-x-2 top-[max(8px,env(safe-area-inset-top))] z-[290] mx-auto flex max-w-md items-center gap-3 rounded-xl border border-[#E4E6EB] bg-white px-3 py-2.5 shadow-md">
      <span className="relative shrink-0">
        <UserAvatar src={live.host.avatar} name={live.host.name} size={40} />
        <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-[4px] bg-[#E41E3F] px-1 text-[9px] font-bold leading-[14px] text-white">LIVE</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold text-[#1A1A1A]">{live.host.name} is live{where}</span>
        <span className="block truncate text-[12.5px] text-[#65676B]">{invitedBy ? `${invitedBy.name} invited you` : live.title || 'Tap Watch to join'}</span>
      </span>
      <button type="button" onClick={() => { setAlert(null); watchLive(live.id, live.source.kind === 'group' ? live.source.groupName : live.host.name); }} data-testid="live-alert-watch" className="h-9 shrink-0 rounded-full px-4 text-[14px] font-semibold text-white" style={{ background: GREEN }}>Watch</button>
      <button type="button" onClick={() => setAlert(null)} aria-label="Dismiss" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><X size={17} /></button>
    </div>
  );
};

const LiveSessionView: React.FC<{ session: LiveConnectSession }> = ({ session }) => {
  if (session.stage === 'setup') return <GoLiveSheet key={session.key} session={session} />;
  if (session.stage === 'menu-setup') return <Suspense fallback={null}><MenuGoLive key={session.key} /></Suspense>;
  if (session.stage === 'summary') return <LiveSummaryScreen live={session.live} summary={session.summary} />;
  if (session.stage === 'ended') return <LiveEndedScreen live={session.live} reason={session.reason} />;
  if (!session.entry) return <OpeningLive key={session.key} role={session.role} error={session.error} />;
  const entry = session.entry;
  return (
    <Suspense fallback={<OpeningLive role={session.role} />}>
      <LiveConnectScreen key={entry.live.id} entry={entry} chatName={session.chatName} start={session.start} onEnded={result => {
        if (result.summary) setLiveSession({ stage: 'summary', key: newLiveKey(), live: result.live, summary: result.summary });
        else if (session.role === 'viewer' && result.note) setLiveSession({ stage: 'ended', key: newLiveKey(), live: result.live, reason: result.note });
        else closeLiveSession();
      }} />
    </Suspense>
  );
};

/** Shown at once after "Go live" / "Watch" while the server and LiveKit are set up behind it. */
const OpeningLive: React.FC<{ role: 'host' | 'viewer'; error?: string }> = ({ role, error }) => {
  useBackButton(true, closeLiveSession, 'live-opening');
  useEffect(() => { if (!error) return; const timer = window.setTimeout(closeLiveSession, 3500); return () => window.clearTimeout(timer); }, [error]);
  return (
    <div className="fixed inset-0 z-[300] grid place-items-center bg-black px-8 text-center text-white" role="dialog" aria-modal="true" aria-label="Live" data-testid="live-opening" data-state={error ? 'failed' : 'opening'}>
      <div>
        {error
          ? <p className="text-[15px]" data-testid="live-error">{error}</p>
          : <><span className="mx-auto mb-4 block h-10 w-10 animate-spin rounded-full border-4 border-white/25 border-t-white" /><p className="text-[15px] text-white/85">{role === 'host' ? 'Going live…' : 'Opening the live…'}</p></>}
        <button type="button" onClick={closeLiveSession} className="mt-6 rounded-full bg-white/15 px-5 py-2.5 text-[14px] font-semibold">{error ? 'Close' : 'Cancel'}</button>
      </div>
    </div>
  );
};

/** Title + who can watch. Private by default: only the people chosen here can ever watch. */
const GoLiveSheet: React.FC<{ session: Extract<LiveConnectSession, { stage: 'setup' }> }> = ({ session }) => {
  const [title, setTitle] = useState('');
  const [includeChat, setIncludeChat] = useState(true);
  const [allowShare, setAllowShare] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  useBackButton(true, closeLiveSession, 'live-setup');
  const inChat = new Set(session.chatPeople.map(person => person.id));
  // All my friends: names known on this phone, the rest looked up once.
  const [lookedUp, setLookedUp] = useState<LivePickPerson[]>([]);
  useEffect(() => {
    const known = new Set(session.friends.map(person => person.id));
    if (session.friendIds.every(id => known.has(id))) return;
    let alive = true;
    void import('../../../services/api').then(({ api }) => api.getUsers()).then(users => {
      if (!alive) return;
      const wanted = new Set(session.friendIds);
      setLookedUp(users.filter(user => wanted.has(user.id) && !known.has(user.id)).map(user => ({ id: user.id, name: user.name, avatar: user.avatar })));
    }).catch(() => {});
    return () => { alive = false; };
  }, [session]);
  // Friends not already in this chat (chat people are covered by the switch above).
  const friends = useMemo(() => {
    const ids = new Set(session.friendIds);
    return [...session.friends, ...lookedUp].filter(person => ids.has(person.id) && !inChat.has(person.id)).sort((a, b) => a.name.localeCompare(b.name));
  }, [session.friends, session.friendIds, lookedUp]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = friends.filter(person => person.name.toLowerCase().includes(query.trim().toLowerCase()));
  const chatLine = session.source.kind === 'dm'
    ? session.chatPeople[0]?.name || session.chatName
    : `All ${session.chatPeople.length} ${session.chatPeople.length === 1 ? 'member' : 'members'} of ${session.chatName}`;
  const total = (includeChat ? session.chatPeople.length : 0) + picked.size;
  const toggle = (id: string) => setPicked(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const go = () => startLive({ source: session.source, chatName: session.chatName, title: title.trim(), includeChat, friendIds: [...picked], allowShare });

  return (
    <div className="fixed inset-0 z-[300] flex items-end justify-center bg-black/50 sm:items-center" onClick={closeLiveSession}>
      <div role="dialog" aria-modal="true" aria-label="Go live" data-testid="live-setup" onClick={event => event.stopPropagation()} className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-xl bg-white text-[#1A1A1A] sm:rounded-xl">
        <div className="flex items-center gap-2 border-b border-[#E4E6EB] px-4 py-3">
          <span className="grid h-9 w-9 place-items-center rounded-full text-white" style={{ background: GREEN }}><Radio size={19} /></span>
          <h2 className="flex-1 text-[17px] font-semibold">Go live</h2>
          <button type="button" onClick={closeLiveSession} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={18} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          <label className="block text-[13px] font-semibold text-[#65676B]" htmlFor="live-title">Title</label>
          <input id="live-title" data-testid="live-title" value={title} onChange={event => setTitle(event.target.value.slice(0, 80))} placeholder="What's happening?" className="mt-1 h-11 w-full rounded-lg border border-[#DADDE1] px-3 text-[15px] outline-none focus:border-[#0B5C3F]" />

          <p className="mt-5 text-[13px] font-semibold text-[#65676B]">Who can watch</p>
          <button type="button" role="switch" aria-checked={includeChat} onClick={() => setIncludeChat(on => !on)} data-testid="live-include-chat" className="mt-1 flex min-h-14 w-full items-center gap-3 rounded-lg px-1 text-left hover:bg-[#F0F2F5]">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><Users size={19} /></span>
            <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium">People in this chat</span><span className="block truncate text-[13px] text-[#65676B]">{chatLine}</span></span>
            <span className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${includeChat ? 'justify-end' : 'justify-start bg-[#CED0D4]'}`} style={includeChat ? { background: GREEN } : undefined}><span className="h-5 w-5 rounded-full bg-white" /></span>
          </button>

          <p className="mt-4 text-[13px] font-semibold text-[#65676B]">Also invite friends</p>
          {friends.length > 6 && <div className="mt-1 flex h-10 items-center gap-2 rounded-full bg-[#F0F2F5] px-3"><Search size={16} className="text-[#65676B]" /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search friends" aria-label="Search friends" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" /></div>}
          {friends.length === 0
            ? <p className="py-3 text-[14px] text-[#65676B]">Friends you add on Echat show here.</p>
            : <ul className="mt-1" data-testid="live-friends">{shown.map(person => (
              <li key={person.id}>
                <button type="button" role="checkbox" aria-checked={picked.has(person.id)} onClick={() => toggle(person.id)} data-testid="live-friend" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-1 text-left hover:bg-[#F0F2F5]">
                  <UserAvatar src={person.avatar} name={person.name} size={36} />
                  <span className="min-w-0 flex-1 truncate text-[15px]">{person.name}</span>
                  <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${picked.has(person.id) ? 'border-transparent text-white' : 'border-[#BCC0C4]'}`} style={picked.has(person.id) ? { background: GREEN } : undefined}>{picked.has(person.id) && <Check size={14} strokeWidth={3} />}</span>
                </button>
              </li>
            ))}</ul>}

          <button type="button" role="switch" aria-checked={allowShare} onClick={() => setAllowShare(on => !on)} data-testid="live-allow-share" className="mt-4 flex min-h-14 w-full items-center gap-3 rounded-lg px-1 text-left hover:bg-[#F0F2F5]">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]"><UserPlus size={19} /></span>
            <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium">Viewers can invite their friends</span><span className="block text-[13px] text-[#65676B]">Off: only you can add people</span></span>
            <span className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${allowShare ? 'justify-end' : 'justify-start bg-[#CED0D4]'}`} style={allowShare ? { background: GREEN } : undefined}><span className="h-5 w-5 rounded-full bg-white" /></span>
          </button>
        </div>
        <div className="border-t border-[#E4E6EB] px-4 pb-[max(14px,env(safe-area-inset-bottom))] pt-3">
          <p className="mb-2 text-[13px] text-[#65676B]" data-testid="live-audience-line">{total ? `Only these ${total} ${total === 1 ? 'person' : 'people'}${allowShare ? ' and friends they invite' : ''} can watch. Your live is never public.` : 'Choose who can watch.'}</p>
          <button type="button" onClick={go} disabled={!total} data-testid="live-go" className="flex h-12 w-full items-center justify-center gap-2 rounded-lg text-[16px] font-semibold text-white disabled:opacity-50" style={{ background: GREEN }}><Radio size={19} />Go live</button>
        </div>
      </div>
    </div>
  );
};

const minutesText = (ms: number) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} sec`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60} sec` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/** After ending: real numbers only (from the server and the live's room), nothing estimated. */
const LiveSummaryScreen: React.FC<{ live: LiveInfo; summary: LiveSummary }> = ({ live, summary }) => {
  useBackButton(true, closeLiveSession, 'live-summary');
  const rows: [React.ReactNode, string, string, string][] = [
    [<Clock key="i" size={20} />, 'Duration', minutesText(summary.durationMs), 'summary-duration'],
    [<Users key="i" size={20} />, 'People who watched', String(summary.viewersJoined), 'summary-viewers'],
    [<Eye key="i" size={20} />, 'Most watching at once', String(summary.peakWatching), 'summary-peak'],
    [<Radio key="i" size={20} />, live.audience === 'link' ? 'Friends told it started' : 'People who could watch', String(summary.allowedViewers), 'summary-allowed'],
    ...(typeof summary.comments === 'number' ? [[<MessageCircle key="i" size={20} />, 'Comments', String(summary.comments), 'summary-comments'] as [React.ReactNode, string, string, string]] : []),
    ...(typeof summary.reactions === 'number' ? [[<Heart key="i" size={20} />, 'Reactions', String(summary.reactions), 'summary-reactions'] as [React.ReactNode, string, string, string]] : []),
    ...(summary.guests ? [[<UserPlus key="i" size={20} />, 'People on camera with you', String(summary.guests), 'summary-guests'] as [React.ReactNode, string, string, string]] : []),
    ...(summary.guestViewers ? [[<Eye key="i" size={20} />, 'Watched without an account', String(summary.guestViewers), 'summary-guest-viewers'] as [React.ReactNode, string, string, string]] : []),
    ...(summary.pausedMs && summary.pausedMs >= 1000 ? [[<Pause key="i" size={20} />, 'Paused for', minutesText(summary.pausedMs), 'summary-paused'] as [React.ReactNode, string, string, string]] : [])
  ];
  return (
    <div className="fixed inset-0 z-[300] flex flex-col bg-white text-[#1A1A1A]" role="dialog" aria-modal="true" aria-label="Live ended" data-testid="live-summary">
      <div className="mx-auto w-full max-w-md flex-1 overflow-y-auto px-5 pt-[max(28px,env(safe-area-inset-top))]">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-[#65676B]">Live ended</p>
        <h1 className="mt-1 text-[24px] font-bold leading-tight">{live.title || 'Your live'}</h1>
        <ul className="mt-6 divide-y divide-[#E4E6EB] rounded-lg border border-[#E4E6EB]">
          {rows.map(([icon, label, value, testId]) => (
            <li key={testId} className="flex min-h-14 items-center gap-3 px-4">
              <span className="text-[#0B5C3F]">{icon}</span>
              <span className="flex-1 text-[15px]">{label}</span>
              <span className="text-[17px] font-semibold tabular-nums" data-testid={testId}>{value}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mx-auto w-full max-w-md px-5 pb-[max(20px,env(safe-area-inset-bottom))] pt-3">
        <button type="button" onClick={closeLiveSession} data-testid="live-summary-done" className="h-12 w-full rounded-lg text-[16px] font-semibold text-white" style={{ background: GREEN }}>Done</button>
      </div>
    </div>
  );
};

const LiveEndedScreen: React.FC<{ live: LiveInfo; reason: string }> = ({ live, reason }) => {
  useBackButton(true, closeLiveSession, 'live-ended');
  return (
    <div className="fixed inset-0 z-[300] grid place-items-center bg-black px-8 text-center text-white" role="dialog" aria-modal="true" aria-label="Live ended" data-testid="live-ended">
      <div>
        <div className="mx-auto w-fit"><UserAvatar src={live.host.avatar} name={live.host.name} size={80} /></div>
        <p className="mt-4 text-[18px] font-semibold">{reason}</p>
        <button type="button" onClick={closeLiveSession} className="mt-6 rounded-full bg-white/15 px-6 py-2.5 text-[15px] font-semibold">Close</button>
      </div>
    </div>
  );
};

export type { LivePickPerson };
