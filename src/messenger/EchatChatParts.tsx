import React, { useCallback, useEffect, useRef, useState } from 'react';
import { withRetry } from '../services/retry';
import { ChevronRight, CircleDashed, Download, Radio, FileText, HelpCircle, Home, Info, LogOut, MessageCircle, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, ShieldAlert, UserRound, Users, Video, X, MonitorSmartphone } from 'lucide-react';
import { CHAT_LOGO } from './chatBase';
import { UserAvatar } from '../components/UserAvatar';
import { api, type CallHistoryItem } from '../services/api';
import { CALL_HISTORY_EVENT, flushCallHistory } from '../services/callHistory';
import { useSocket } from '../context/SocketContext';
import { lazyPage } from '../utils/lazyPage';
import { useBackButton } from '../hooks/useBackButton';
import { CHANNEL_EVENT, channelReportsApi, channelsApi, isEchatTeam } from '../services/channels';
import type { User } from '../types';
import { useAuth } from '../context/AuthContext';
import { friendlyError } from '../services/friendlyError';


/**
 * Bottom tabs, iPhone (WhatsApp-style) order: Updates (Status) · Calls · Channels · Chats · You (the Settings
 * tab; its id stays 'settings' so old links and shortcuts still open it).
 */
export type ChatTab = 'chats' | 'calls' | 'updates' | 'channels' | 'settings';
export const TAB_TITLES: Record<ChatTab, string> = { updates: 'Updates', calls: 'Calls', channels: 'Channels', chats: 'Chats', settings: 'You' };

/** Echat Chat → main Echat (Home feed, posts, Marketplace…): same tab in the browser, beside it in the installed app. */
export const openEchat = (path = '/home', standalone = false) => {
  if (standalone) window.open(path, '_blank', 'noopener');
  else window.location.assign(path);
};

/**
 * The header of every tab (WhatsApp style, one look for all five): ⋯ menu on the left, the title in the middle,
 * the green + (Chats) on the right. On Chats the middle also holds the small status circles that replace the title while the list
 * scrolls (`slotRef`, filled by the status row; see updates/statusCollapse.ts).
 */
export const CenteredHeader = React.forwardRef<HTMLElement, { title: string; left: React.ReactNode; right?: React.ReactNode; slotRef?: (element: HTMLDivElement | null) => void }>(({ title, left, right, slotRef }, ref) => (
  <header ref={ref} className="shrink-0 bg-white px-2 pt-[max(8px,env(safe-area-inset-top))]" data-testid="echat-chat-header">
    <div className="grid h-12 grid-cols-[48px_minmax(0,1fr)_48px] items-center">
      <div className="flex justify-start">{left}</div>
      <div className="relative flex h-full min-w-0 items-center justify-center">
        <h1 className="ec-status-title truncate text-[18px] font-bold text-[#1A1A1A]" data-testid="echat-chat-title">{title}</h1>
        {slotRef && <div ref={slotRef} className="pointer-events-none absolute inset-0 flex items-center justify-center [&>*]:pointer-events-auto" data-testid="header-status-slot" />}
      </div>
      <div className="flex justify-end">{right}</div>
    </div>
  </header>
));
CenteredHeader.displayName = 'CenteredHeader';

/** The official logo and "by EWORLD" at the end of the Chats list and the Updates page (the headers have no logo). */
export const ChatBrandLine: React.FC = () => (
  <p className="flex items-center justify-center gap-1.5 px-4 pb-4 pt-5 text-[12px] text-[#8A8D91]" data-testid="chat-brand-line">
    <img src={CHAT_LOGO} alt="" width={16} height={16} className="h-4 w-4 rounded-[5px]" />Echat Chat · by EWORLD
  </p>
);

/** Flat round header button: light grey, or solid green for +. */
export const FlatHeaderButton: React.FC<{ label: string; onClick: () => void; children: React.ReactNode; testId?: string; primary?: boolean; expanded?: boolean }> = ({ label, onClick, children, testId, primary, expanded }) => (
  <button type="button" onClick={onClick} aria-label={label} title={label} data-testid={testId} aria-expanded={expanded}
    className={`grid h-9 w-9 shrink-0 place-items-center rounded-full transition-colors active:scale-95 ${primary ? 'bg-[#0B5C3F] text-white hover:bg-[#094A33]' : 'bg-[#F0F2F5] text-[#1A1A1A] hover:bg-[#E4E6EB]'}`}>{children}</button>
);

const TABS: { id: ChatTab; label: string; icon: React.ElementType }[] = [
  { id: 'updates', label: 'Updates', icon: CircleDashed },
  { id: 'calls', label: 'Calls', icon: Phone },
  { id: 'channels', label: 'Channels', icon: Radio },
  { id: 'chats', label: 'Chats', icon: MessageCircle },
  { id: 'settings', label: 'You', icon: UserRound }
];

/**
 * Bottom tabs (WhatsApp style, flat since 2026-12-23): a white bar across the bottom with a thin line on top,
 * five sections. The open tab is green with a light-green pill behind its icon; badges kept (unread chats, new
 * channel updates, channel reports). "You" shows your own photo.
 */
export const ChatTabBar: React.FC<{ tab: ChatTab; onTab: (tab: ChatTab) => void; unread?: number; channelsUnread?: number; settingsBadge?: number; me?: Pick<User, 'avatar' | 'name'> | null }> = ({ tab, onTab, unread = 0, channelsUnread = 0, settingsBadge = 0, me }) => (
  <nav aria-label="Echat Chat" className="shrink-0 border-t border-[#E4E6EB] bg-white pb-[env(safe-area-inset-bottom)]" data-testid="chat-nav-bar">
    <div className="mx-auto grid h-16 max-w-xl grid-cols-5">
      {TABS.map(({ id, label, icon: Icon }) => {
        const active = tab === id;
        return (
          <button key={id} type="button" onClick={() => onTab(id)} aria-current={active ? 'page' : undefined} aria-label={label} data-testid={`chat-tab-${id}`}
            className={`flex min-w-0 flex-col items-center justify-center gap-1 text-[12px] font-semibold transition-colors duration-150 max-[359px]:text-[11px] ${active ? 'text-[#0B5C3F]' : 'text-[#54656F]'}`}>
            <span className={`relative grid h-8 w-14 place-items-center rounded-full transition-colors duration-150 ${active ? 'bg-[#D8F0E3]' : ''}`} data-testid={active ? 'chat-nav-pill' : undefined}>
              {id === 'settings' && me
                ? <span className={`block rounded-full ${active ? 'ring-2 ring-[#0B5C3F]' : ''}`}><UserAvatar src={me.avatar} name={me.name || 'You'} size={24} /></span>
                : <Icon size={23} strokeWidth={active ? 2.5 : 2} />}
              {id === 'channels' && channelsUnread > 0 && <span data-testid="channels-dot" aria-label="New channel updates" className="absolute right-2.5 top-0.5 h-2.5 w-2.5 rounded-full bg-[#0B5C3F] ring-2 ring-white" />}
              {id === 'settings' && settingsBadge > 0 && <span data-testid="settings-badge" aria-label={`${settingsBadge} new channel reports`} className="absolute -top-1 right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#C62828] px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white">{settingsBadge > 99 ? '99+' : settingsBadge}</span>}
              {id === 'chats' && unread > 0 && <span data-testid="chats-tab-unread" className="absolute -top-1 right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#0B5C3F] px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white">{unread > 99 ? '99+' : unread}</span>}
            </span>
            <span className="max-w-full truncate">{label}</span>
          </button>
        );
      })}
    </div>
  </nav>
);

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
/** Day heading above a group of calls: Today, Yesterday, Monday…, then 12 Dec 2026. */
export const callDay = (time: number, now = new Date()) => {
  const date = new Date(time);
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, now)) return 'Today';
  if (sameDay(date, yesterday)) return 'Yesterday';
  if (now.getTime() - time < 6 * 86_400_000) return date.toLocaleDateString([], { weekday: 'long' });
  return date.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};
const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
/** Call length like WhatsApp: 0:42, 12:05, 1:02:09. */
export const callLength = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

/** How one call reads for me: "Missed video call", "Outgoing voice call", "Rejected"… and which arrow. */
export function callLine(call: CallHistoryItem): { label: string; missed: boolean; icon: React.ElementType } {
  const incoming = call.direction === 'incoming';
  const kind = `${call.group ? 'group ' : ''}${call.callType === 'video' ? 'video call' : 'voice call'}`;
  const arrow = incoming ? PhoneIncoming : PhoneOutgoing;
  // Silence unknown callers: it didn't ring, it waits here (counted with missed calls).
  if (incoming && call.note === 'silenced' && call.status !== 'answered') return { label: `Silenced ${kind}`, missed: true, icon: PhoneMissed };
  switch (call.status) {
    case 'answered': return { label: `${incoming ? 'Incoming' : 'Outgoing'} ${kind}`, missed: false, icon: arrow };
    case 'ringing': return { label: incoming ? `Incoming ${kind}` : `Calling · ${kind}`, missed: false, icon: arrow };
    case 'rejected':
      if (incoming && call.note === 'privacy') return { label: `Not allowed by your privacy settings · ${kind}`, missed: false, icon: arrow };
      return { label: incoming ? `Rejected · ${kind}` : `Rejected by them · ${kind}`, missed: false, icon: arrow };
    case 'failed': return { label: `Call failed · ${kind}`, missed: false, icon: arrow };
    case 'cancelled': return incoming ? { label: `Missed ${kind}`, missed: true, icon: PhoneMissed } : { label: `Cancelled · ${kind}`, missed: false, icon: PhoneOutgoing };
    default: return incoming ? { label: `Missed ${kind}`, missed: true, icon: PhoneMissed } : { label: `Not answered · ${kind}`, missed: false, icon: PhoneOutgoing };
  }
}

type CallFilter = 'all' | 'missed';

/** "Ana, Ben +2": the other people of a group call. */
const groupNames = (call: CallHistoryItem) => {
  if (call.conference) return call.conference.groupName;
  const names = (call.group?.people || []).map(person => person.user.name.split(' ')[0] || person.user.name);
  return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ') || 'Group call';
};
const GROUP_OUTCOME: Record<string, string> = { joined: 'Joined', invited: 'Ringing', no_answer: "Didn't answer", declined: 'Declined', busy: 'Busy in another call' };

/** Two faces of a group call, one over the other. */
const GroupFaces: React.FC<{ call: CallHistoryItem }> = ({ call }) => {
  // Echat Conference: the group's own photo (or the grey group icon). Drawn here, not imported from the group
  // chat files, so the Calls tab never pulls the group chat code into its own bundle.
  if (call.conference) return call.conference.groupPhoto
    ? <img src={call.conference.groupPhoto} alt={call.conference.groupName} className="h-12 w-12 shrink-0 rounded-full object-cover" />
    : <span role="img" aria-label={call.conference.groupName} className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#8A8D91]"><Users size={24} strokeWidth={2.25} /></span>;
  const [first, second] = call.group?.people || [];
  if (!second) return <UserAvatar src={first?.user.avatar} name={first?.user.name || 'Group call'} size={48} />;
  return (
    <span className="relative block h-12 w-12 shrink-0">
      <span className="absolute left-0 top-0"><UserAvatar src={first.user.avatar} name={first.user.name} size={34} /></span>
      <span className="absolute bottom-0 right-0 rounded-full ring-2 ring-white"><UserAvatar src={second.user.avatar} name={second.user.name} size={34} /></span>
    </span>
  );
};

/** A group call opened from Calls: who was in it, and a message or call button for each of them. */
const GroupCallSheet: React.FC<{ call: CallHistoryItem; onClose: () => void; onOpenChat: (user: User) => void; onCallGroup: (call: CallHistoryItem) => void }> = ({ call, onClose, onOpenChat, onCallGroup }) => {
  const { startCall } = useSocket();
  useBackButton(true, onClose, 'group-call-sheet');
  const line = callLine(call);
  return (
    <div className="fixed inset-0 z-[140] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="group-call-title" data-testid="group-call-sheet">
      <div className="max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white pb-[max(12px,env(safe-area-inset-bottom))] sm:rounded-2xl" onClick={event => event.stopPropagation()}>
        <div className="flex items-start gap-3 px-4 pb-2 pt-4">
          <div className="min-w-0 flex-1">
            <p id="group-call-title" className="truncate text-[17px] font-bold text-[#1A1A1A]">{call.conference ? call.conference.groupName : 'Group call'}</p>
            <p className={`mt-0.5 flex items-center gap-1 text-[13px] ${line.missed ? 'text-[#C62828]' : 'text-[#65676B]'}`}>
              <line.icon size={14} aria-hidden="true" />{line.label} · {callDay(call.startedAt)}, {clock(call.startedAt)}{call.duration !== null ? ` · ${callLength(call.duration)}` : ''}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><X size={20} /></button>
        </div>
        <ul>
          {(call.group?.people || []).map(person => (
            <li key={person.user.id || person.user.name} className="flex items-center gap-3 px-4 py-2" data-testid="group-call-person">
              <UserAvatar src={person.user.avatar} name={person.user.name} size={44} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{person.user.name}</span>
                <span className="block text-[13px] text-[#65676B]">{person.started ? 'Started the call' : GROUP_OUTCOME[person.outcome] || ''}</span>
              </span>
              {person.user.id && <>
                <button type="button" onClick={() => { onClose(); onOpenChat(person.user); }} aria-label={`Message ${person.user.name}`} className="grid h-10 w-10 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC]"><MessageCircle size={20} /></button>
                <button type="button" onClick={() => { onClose(); void startCall(person.user.id, person.user.name, person.user.avatar, call.callType); }} aria-label={`${call.callType === 'video' ? 'Video call' : 'Voice call'} ${person.user.name}`} className="grid h-10 w-10 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC]">{call.callType === 'video' ? <Video size={20} /> : <Phone size={19} />}</button>
              </>}
            </li>
          ))}
        </ul>
        {call.conference
          ? call.conference.member && <div className="px-4 pb-2 pt-2"><button type="button" onClick={() => { onClose(); onCallGroup(call); }} data-testid="group-call-again" className="flex h-11 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white active:bg-[#094A33]">{call.callType === 'video' ? <Video size={19} /> : <Phone size={18} />}{call.conference.live ? 'Join the call' : 'Call the group again'}</button></div>
          : <p className="px-4 pb-2 pt-1 text-[12px] text-[#65676B]">To call the group again, call one person, then tap Add person.</p>}
      </div>
    </div>
  );
};
const isMissed = (call: CallHistoryItem) => callLine(call).missed;
/** Newer page first; one row per call (a refresh replaces rows, never doubles them). */
const mergeCalls = (fresh: CallHistoryItem[], older: CallHistoryItem[]) => {
  const ids = new Set(fresh.map(call => call.id));
  const oldestFresh = fresh.length ? fresh[fresh.length - 1].startedAt : Infinity;
  return [...fresh, ...older.filter(call => !ids.has(call.id) && call.startedAt < oldestFresh)];
};

/**
 * Calls tab (WhatsApp style): my real 1-to-1 call history from the server, the same on every phone of mine.
 * Tap a call → that chat. The phone / camera button calls back with the same kind of call.
 */
export const CallsTab: React.FC<{ onOpenChat: (user: User) => void }> = ({ onOpenChat }) => {
  const { startCall } = useSocket();
  const [calls, setCalls] = useState<CallHistoryItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<CallFilter>('all');
  const [openGroup, setOpenGroup] = useState<CallHistoryItem | null>(null);
  const { user } = useAuth();
  const [callNote, setCallNote] = useState('');
  useEffect(() => { if (!callNote) return; const timer = window.setTimeout(() => setCallNote(''), 4000); return () => window.clearTimeout(timer); }, [callNote]);
  /** Echat Conference: call the group again (or join its call while it is on). */
  const onCallGroup = (call: CallHistoryItem) => {
    if (!call.conference || !user) return;
    const groupId = call.conference.groupId;
    void import('../services/conference').then(module => { if (!module.callGroup(groupId, call.callType, user.id)) setCallNote('You are already in a call.'); }).catch(problem => setCallNote(friendlyError(problem, 'Could not start the call. Please try again.')));
  };
  /** Older pages were loaded: a refresh of the newest page must not hide "Load older calls" state. */
  const olderLoaded = useRef(false);
  const offlineText = 'You are offline. Your calls will show when you are back online.';

  /** Newest page (on open, back to the front, a call saved): keeps the older pages already loaded. */
  const load = useCallback(() => {
    setError('');
    void flushCallHistory().finally(() => withRetry(() => api.getCallHistory(), { feature: 'chat-calls' }).then(page => {
      setCalls(current => (current ? mergeCalls(page.calls, current) : page.calls));
      if (!olderLoaded.current) setHasMore(page.hasMore);
      setUnavailable(page.unavailable);
    }).catch(() => {
      setError(navigator.onLine ? 'Could not load your calls.' : offlineText);
      setCalls(current => current || []);
    }));
  }, []);
  const loadOlder = async () => {
    if (!calls?.length || loadingOlder) return;
    setLoadingOlder(true);
    setError('');
    try {
      const before = calls[calls.length - 1].startedAt;
      const page = await withRetry(() => api.getCallHistory(before), { feature: 'chat-calls', op: 'load-older' });
      setCalls(current => {
        const list = current || [];
        const ids = new Set(list.map(call => call.id));
        return [...list, ...page.calls.filter(call => !ids.has(call.id))];
      });
      olderLoaded.current = true;
      setHasMore(page.hasMore);
    } catch {
      setError(navigator.onLine ? 'Could not load older calls.' : offlineText);
    } finally {
      setLoadingOlder(false);
    }
  };
  useEffect(() => {
    load();
    // A call of mine was saved (any of my phones), the app came back to the front, or the network came back.
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', load);
    window.addEventListener(CALL_HISTORY_EVENT, load);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', load); window.removeEventListener(CALL_HISTORY_EVENT, load); };
  }, [load]);

  const shown = (calls || []).filter(call => filter === 'all' || isMissed(call));
  let lastDay = '';
  const chip = (id: CallFilter, label: string) => (
    <button type="button" onClick={() => setFilter(id)} aria-pressed={filter === id} data-testid={`calls-filter-${id}`}
      className={`h-8 rounded-full px-3.5 text-[14px] font-semibold ${filter === id ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-[#54656F] hover:bg-[#E4E6EB]'}`}>{label}</button>
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="calls-tab">
      <div className="flex items-center gap-2 px-4 pb-1 pt-3">
        <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">Recent calls</h2>
        {chip('all', 'All')}
        {chip('missed', 'Missed')}
      </div>
      {unavailable && <p role="status" className="mx-3 my-2 rounded-lg bg-[#FFF4E5] px-3 py-2 text-[13px] text-[#7A4B00]" data-testid="calls-unavailable">New calls can't be saved right now. Your calls still work. Please try again later.</p>}
      {error && <p role="status" className="mx-3 my-2 rounded-lg bg-[#FDECEC] px-3 py-2 text-[13px] text-[#8A1C1C]">{error} {navigator.onLine && <button type="button" onClick={load} className="font-semibold underline">Try again</button>}</p>}
      {calls === null && (
        <div aria-label="Loading calls" data-testid="calls-loading">
          {[0, 1, 2, 3].map(i => (
            <div key={i} className="flex items-center gap-3 px-4 py-2.5">
              <span className="h-12 w-12 shrink-0 animate-pulse rounded-full bg-[#F0F2F5]" />
              <span className="flex-1 space-y-2"><span className="block h-3.5 w-2/5 animate-pulse rounded bg-[#F0F2F5]" /><span className="block h-3 w-3/5 animate-pulse rounded bg-[#F0F2F5]" /></span>
            </div>
          ))}
        </div>
      )}
      {calls !== null && shown.length === 0 && !error && (
        <div className="px-6 py-12 text-center">
          <Phone size={36} className="mx-auto text-[#65676B]" />
          <p className="mt-2 text-[16px] font-semibold text-[#1A1A1A]">{filter === 'missed' && calls.length ? 'No missed calls' : 'No calls yet'}</p>
          <p className="mt-1 text-[14px] text-[#65676B]">Open a chat and tap the phone or video button to call.</p>
        </div>
      )}
      <ul className="pb-2">
        {shown.map(call => {
          const line = callLine(call);
          const day = callDay(call.startedAt);
          const heading = day !== lastDay ? day : '';
          lastDay = day;
          const red = line.missed ? 'text-[#C62828]' : '';
          return (
            <React.Fragment key={call.id}>
              {heading && <li className="px-4 pb-1 pt-3 text-[13px] font-semibold text-[#65676B]" data-testid="calls-day">{heading}</li>}
              <li data-testid="call-row" data-status={call.status} data-direction={call.direction} data-group={call.group ? 'yes' : undefined} className="flex items-center gap-3 px-2 hover:bg-[#F0F2F5]">
                <button type="button" onClick={() => (call.group ? setOpenGroup(call) : onOpenChat(call.partner))} aria-label={call.group ? `Group call with ${groupNames(call)}` : `Open chat with ${call.partner.name}`} className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-2 text-left">
                  {call.group ? <GroupFaces call={call} /> : <UserAvatar src={call.partner.avatar} name={call.partner.name} size={48} />}
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-[16px] font-semibold ${red || 'text-[#1A1A1A]'}`}>{call.group ? groupNames(call) : call.partner.name}</span>
                    <span className={`flex min-w-0 items-center gap-1 text-[13px] ${red || 'text-[#65676B]'}`}>
                      <line.icon size={14} className={`shrink-0 ${line.missed ? '' : call.status === 'answered' ? 'text-[#0B5C3F]' : ''}`} aria-hidden="true" />
                      <span className="truncate">{line.label}</span>
                    </span>
                  </span>
                  <span className="shrink-0 text-right text-[12px] leading-tight text-[#65676B]">
                    <span className="block">{clock(call.startedAt)}</span>
                    {call.duration !== null && <span className="mt-0.5 block" aria-label={`Length ${callLength(call.duration)}`}>{callLength(call.duration)}</span>}
                  </span>
                </button>
                {call.conference?.member
                  ? <button type="button" onClick={() => onCallGroup(call)} aria-label={call.conference.live ? `Join the call in ${call.conference.groupName}` : `${call.callType === 'video' ? 'Video call' : 'Voice call'} ${call.conference.groupName}`}
                    className={call.conference.live ? 'mr-1 flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-[#0B5C3F] px-3.5 text-[14px] font-semibold text-white' : 'mr-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC]'} data-testid="call-group">
                    {call.conference.live ? <>{call.callType === 'video' ? <Video size={16} /> : <Phone size={16} />}Join</> : call.callType === 'video' ? <Video size={21} /> : <Phone size={20} />}
                  </button>
                  : call.group
                  ? <button type="button" onClick={() => setOpenGroup(call)} aria-label={`People in the group call with ${groupNames(call)}`}
                    className="mr-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC]" data-testid="call-people"><Users size={21} /></button>
                  : <button type="button" onClick={() => void startCall(call.partner.id, call.partner.name, call.partner.avatar, call.callType)} aria-label={`${call.callType === 'video' ? 'Video call' : 'Voice call'} ${call.partner.name}`}
                    className="mr-1 grid h-11 w-11 shrink-0 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC]" data-testid="call-back">
                    {call.callType === 'video' ? <Video size={21} /> : <Phone size={20} />}
                  </button>}
              </li>
            </React.Fragment>
          );
        })}
      </ul>
      {openGroup && <GroupCallSheet call={openGroup} onClose={() => setOpenGroup(null)} onOpenChat={onOpenChat} onCallGroup={onCallGroup} />}
      {callNote && <p role="status" data-testid="calls-note" className="fixed left-1/2 top-[max(1rem,env(safe-area-inset-top))] z-[150] -translate-x-1/2 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-sm font-medium text-white">{callNote}</p>}
      {hasMore && calls !== null && (
        <div className="px-4 pb-6 pt-1">
          <button type="button" onClick={() => void loadOlder()} disabled={loadingOlder} data-testid="calls-load-older"
            className="h-10 w-full rounded-md border border-[#DADDE1] text-[15px] font-semibold text-[#0B5C3F] hover:bg-[#F0F2F5] disabled:opacity-60">
            {loadingOlder ? 'Loading…' : 'Load older calls'}
          </button>
        </div>
      )}
    </div>
  );
};

/** New channel updates I haven't seen (not muted ones), for the dot on the Updates tab. Refreshed live. */
export function useChannelsUnread(): [number, (count: number) => void] {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let timer = 0;
    const load = () => { void channelsApi.mine().then(list => setCount(list.reduce((sum, c) => sum + (c.notify === 'muted' ? 0 : c.unread), 0))).catch(() => {}); };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(load, 600); };
    load();
    window.addEventListener(CHANNEL_EVENT, later);
    window.addEventListener('online', later);
    return () => { window.clearTimeout(timer); window.removeEventListener(CHANNEL_EVENT, later); window.removeEventListener('online', later); };
  }, []);
  return [count, setCount];
}

/** Echat team only: new channel reports waiting (Settings badge). Refreshed live; 0 for everyone else. */
export function useChannelReportsCount(user: User | null | undefined): [number, (count: number) => void] {
  const team = isEchatTeam(user);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!team) return;
    let timer = 0;
    const load = () => { void channelReportsApi.count().then(setCount).catch(() => {}); };
    const onEvent = (event: Event) => {
      if ((event as CustomEvent<{ type?: string }>).detail?.type !== 'channel_report_new') return;
      window.clearTimeout(timer); timer = window.setTimeout(load, 500);
    };
    load();
    window.addEventListener(CHANNEL_EVENT, onEvent);
    window.addEventListener('online', load);
    return () => { window.clearTimeout(timer); window.removeEventListener(CHANNEL_EVENT, onEvent); window.removeEventListener('online', load); };
  }, [team]);
  return [team ? count : 0, setCount];
}
const ChannelReportsPage = lazyPage(() => import('./channels/ChannelReports').then(module => ({ default: module.ChannelReportsPage })));

const ChannelsSection = lazyPage(() => import('./channels/Channels').then(module => ({ default: module.ChannelsSection })));

const UpdatesStatusPage = lazyPage(() => import('./updates/UpdatesStatus').then(module => ({ default: module.UpdatesStatusPage })));

/**
 * Updates tab (like WhatsApp): search, then Status: My status, Add channel status, friends' statuses (one row
 * each, segmented rings) and channel statuses. Statuses are Echat Stories (24 hours), the same as before.
 */
export const UpdatesTab: React.FC<{ onOpenChat?: (user: User) => void; newStatus?: number }> = ({ newStatus }) => (
  <React.Suspense fallback={<div className="min-h-0 flex-1" data-testid="updates-tab" />}>
    <UpdatesStatusPage newStatus={newStatus} />
  </React.Suspense>
);

/** Channels: its own tab now (it was under Updates). The same channels, posts, settings and reports. */
export const ChannelsTab: React.FC<{ openChannelId?: string | null; onChannelsUnread?: (count: number) => void; createChannel?: number }> = ({ openChannelId, onChannelsUnread, createChannel }) => (
  <div className="min-h-0 flex-1 overflow-y-auto" data-testid="channels-tab">
    <React.Suspense fallback={<div className="h-40" />}>
      <ChannelsSection openChannelId={openChannelId} onUnread={onChannelsUnread} createRequest={createChannel} />
    </React.Suspense>
  </div>
);

const Row: React.FC<{ icon: React.ElementType; title: string; text?: string; onClick: () => void; danger?: boolean; testId?: string }> = ({ icon: Icon, title, text, onClick, danger, testId }) => (
  <button type="button" onClick={onClick} data-testid={testId} className="flex min-h-[60px] w-full items-center gap-4 px-4 py-2 text-left hover:bg-[#F0F2F5]">
    <Icon size={22} className={danger ? 'text-[#C62828]' : 'text-[#65676B]'} />
    <span className="min-w-0 flex-1">
      <span className={`block text-[16px] ${danger ? 'font-semibold text-[#C62828]' : 'text-[#1A1A1A]'}`}>{title}</span>
      {text && <span className="block text-[13px] text-[#65676B]">{text}</span>}
    </span>
    {!danger && <ChevronRight size={18} className="text-[#8A8D91]" />}
  </button>
);

const SettingsHub = React.lazy(() => import('./ChatSettingsHub').then(module => ({ default: module.SettingsSections })));
const SettingsHubPages = React.lazy(() => import('./ChatSettingsHub').then(module => ({ default: module.SettingsPages })));
type HubPageName = import('./ChatSettingsHub').HubPage | 'security-full';

/**
 * Settings tab: profile, then sections A–G (each opens its own page, see ChatSettingsHub), then Open Echat,
 * Install, support, legal and Log out. Everything here is real and saved on the account.
 */
export const SettingsTab: React.FC<{ user: User; standalone: boolean; canInstall: boolean; onInstall: () => void; onLogout: () => void; onOpenChat: (user: User) => void; reportsCount?: number; onReportsCount?: (count: number) => void; onLinkedDevices?: () => void }> = ({ user, standalone, canInstall, onInstall, onLogout, onOpenChat, reportsCount = 0, onReportsCount, onLinkedDevices }) => {
  const [page, setPage] = useState<HubPageName | null>(null);
  const [reportsOpen, setReportsOpen] = useState(false);
  const team = isEchatTeam(user);
  const [supportNote, setSupportNote] = useState('');
  const contactSupport = () => {
    setSupportNote('');
    api.getSupportContact().then(person => { setPage(null); onOpenChat(person); }).catch(error => setSupportNote(error instanceof Error ? error.message : 'Support is not available right now.'));
  };
  const go = (path: string) => openEchat(path, standalone);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-white" data-testid="settings-tab">
      <button type="button" onClick={() => setPage('account')} data-testid="settings-profile" className="flex w-full items-center gap-4 border-b border-[#E4E6EB] px-4 py-4 text-left hover:bg-[#F0F2F5]">
        <UserAvatar src={user.avatar} name={user.name} size={64} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[19px] font-bold text-[#1A1A1A]">{user.name}</span>
          <span className="block truncate text-[14px] text-[#65676B]">{user.bio || 'Photo, name and About'}</span>
        </span>
        <ChevronRight size={18} className="text-[#8A8D91]" />
      </button>
      <React.Suspense fallback={<div className="h-[420px]" />}>
        <SettingsHub onOpen={setPage} />
      </React.Suspense>
      {team && <div className="border-t border-[#E4E6EB] py-1" data-testid="settings-team">
        <p className="px-4 pt-2 text-[12px] font-bold uppercase tracking-wide text-[#0B5C3F]">Echat team</p>
        <button type="button" onClick={() => setReportsOpen(true)} data-testid="settings-channel-reports" className="flex min-h-[60px] w-full items-center gap-4 px-4 py-2 text-left hover:bg-[#F0F2F5]">
          <ShieldAlert size={22} className="text-[#65676B]" />
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] text-[#1A1A1A]">Channel reports</span>
            <span className="block text-[13px] text-[#65676B]">Review reported channels and updates</span>
          </span>
          {reportsCount > 0 && <span data-testid="channel-reports-badge" className="flex h-[22px] min-w-[22px] items-center justify-center rounded-full bg-[#C62828] px-1.5 text-[12px] font-bold text-white">{reportsCount > 99 ? '99+' : reportsCount}</span>}
          <ChevronRight size={18} className="text-[#8A8D91]" />
        </button>
      </div>}
      <div className="border-t border-[#E4E6EB] py-1">
        {onLinkedDevices && <Row icon={MonitorSmartphone} title="Linked devices" text="Phones and computers using your account" onClick={onLinkedDevices} testId="settings-linked-devices" />}
        <Row icon={UserRound} title="My profile on Echat" text="Posts, photos and friends" onClick={() => go(`/profile?user=${encodeURIComponent(user.id)}`)} />
        <Row icon={Home} title="Open Echat" text="Feed, posts, Marketplace and more. Same account." onClick={() => go('/home')} testId="settings-open-echat" />
        {canInstall && <Row icon={Download} title="Install Echat Chat" text="Its own app with the green icon. Same account." onClick={onInstall} testId="settings-install" />}
      </div>
      <div className="border-t border-[#E4E6EB] py-1">
        <Row icon={HelpCircle} title="Contact support" text="Chat with the Echat team (E-Chat Assistant answers at once)" onClick={contactSupport} testId="settings-support" />
        {supportNote && <p role="status" className="px-4 pb-2 text-[13px] text-[#C62828]">{supportNote}</p>}
        <Row icon={FileText} title="Privacy Policy" onClick={() => go('/privacy')} />
        <Row icon={Info} title="Terms of Service" onClick={() => go('/terms')} />
      </div>
      <div className="border-t border-[#E4E6EB] py-1">
        <Row icon={LogOut} title="Log out" onClick={onLogout} danger testId="settings-logout" />
      </div>
      <p className="px-4 pb-6 pt-2 text-center text-[12px] text-[#8A8D91]">Echat Chat · by EWORLD</p>
      {team && reportsOpen && <React.Suspense fallback={<div className="fixed inset-0 z-[60] bg-[#F0F2F5]" />}><ChannelReportsPage onClose={() => setReportsOpen(false)} onCount={onReportsCount} /></React.Suspense>}
      {page && <React.Suspense fallback={<div className="fixed inset-0 z-[60] bg-white" />}><SettingsHubPages user={user} page={page} onPage={setPage} onSupport={contactSupport} /></React.Suspense>}
    </div>
  );
};
