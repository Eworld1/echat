import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, CircleDot, Download, FileText, HelpCircle, Home, Info, LogOut, MessageCircle, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Settings as SettingsIcon, UserRound, Video } from 'lucide-react';
import { CHAT_LOGO } from './chatBase';
import { UserAvatar } from '../components/UserAvatar';
import { api, type CallHistoryItem } from '../services/api';
import { CALL_HISTORY_EVENT, flushCallHistory } from '../services/callHistory';
import { useSocket } from '../context/SocketContext';
import { lazyPage } from '../utils/lazyPage';
import type { User } from '../types';

const StoriesBar = lazyPage(() => import('../components/StoriesBar').then(module => ({ default: module.StoriesBar })));

export type ChatTab = 'chats' | 'calls' | 'status' | 'settings';

/** Echat Chat → main Echat (Home feed, posts, Marketplace…): same tab in the browser, beside it in the installed app. */
export const openEchat = (path = '/home', standalone = false) => {
  if (standalone) window.open(path, '_blank', 'noopener');
  else window.location.assign(path);
};

/** Green Echat Chat bar: the official Echat Chat logo, "Echat Chat" + "by EWORLD", and the buttons on the right. */
export const EchatChatHeader: React.FC<{ title?: string; right?: React.ReactNode }> = ({ title, right }) => (
  <header className="flex shrink-0 items-center gap-2.5 bg-[#0B5C3F] px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))] text-white">
    <img src={CHAT_LOGO} alt="Echat Chat" width={36} height={36} className="h-9 w-9 shrink-0 rounded-[10px] ring-1 ring-white/60" />
    <div className="min-w-0 flex-1 leading-none">
      <p className="truncate text-[21px] font-bold">{title || 'Echat Chat'}</p>
      <p className="mt-1 text-[10.5px] font-semibold tracking-[0.14em] text-white/80">by EWORLD</p>
    </div>
    {right}
  </header>
);

export const HeaderButton: React.FC<{ label: string; onClick: () => void; children: React.ReactNode; testId?: string }> = ({ label, onClick, children, testId }) => (
  <button type="button" onClick={onClick} aria-label={label} title={label} data-testid={testId} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white hover:bg-white/10 active:bg-white/15">{children}</button>
);

const TABS: { id: ChatTab; label: string; icon: React.ElementType }[] = [
  { id: 'chats', label: 'Chats', icon: MessageCircle },
  { id: 'calls', label: 'Calls', icon: Phone },
  { id: 'status', label: 'Status', icon: CircleDot },
  { id: 'settings', label: 'Settings', icon: SettingsIcon }
];

/** Bottom tabs: Chats · Calls · Status · Settings. The open tab is green with a bolder icon. */
export const ChatTabBar: React.FC<{ tab: ChatTab; onTab: (tab: ChatTab) => void; unread?: number }> = ({ tab, onTab, unread = 0 }) => (
  <nav aria-label="Echat Chat" className="grid h-[calc(60px+env(safe-area-inset-bottom))] shrink-0 grid-cols-4 border-t border-[#DADDE1] bg-white pb-[env(safe-area-inset-bottom)]">
    {TABS.map(({ id, label, icon: Icon }) => {
      const active = tab === id;
      return (
        <button key={id} type="button" onClick={() => onTab(id)} aria-current={active ? 'page' : undefined} data-testid={`chat-tab-${id}`}
          className={`flex min-w-0 flex-col items-center justify-center gap-1 text-[12px] font-semibold active:bg-[#F0F2F5] ${active ? 'text-[#0B5C3F]' : 'text-[#65676B]'}`}>
          <span className="relative">
            <Icon size={23} strokeWidth={active ? 2.6 : 2} />
            {id === 'chats' && unread > 0 && <span className="absolute -right-2.5 -top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#0B5C3F] px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white">{unread > 99 ? '99+' : unread}</span>}
          </span>
          {label}
        </button>
      );
    })}
  </nav>
);

const when = (time: number) => {
  const date = new Date(time);
  const today = new Date();
  const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  if (today.getTime() - time < 6 * 86_400_000) return date.toLocaleDateString([], { weekday: 'long' });
  return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** How one call reads for me: "Missed", "Outgoing · 2:05", "No answer"… */
export function callLine(call: CallHistoryItem): { label: string; missed: boolean; icon: React.ElementType } {
  const incoming = call.direction === 'incoming';
  if (call.status === 'answered') return { label: `${incoming ? 'Incoming' : 'Outgoing'}${call.duration ? ` · ${length(call.duration)}` : ''}`, missed: false, icon: incoming ? PhoneIncoming : PhoneOutgoing };
  if (call.status === 'rejected') return { label: incoming ? 'Rejected' : 'Rejected by them', missed: false, icon: incoming ? PhoneIncoming : PhoneOutgoing };
  if (call.status === 'failed') return { label: 'Call failed', missed: false, icon: incoming ? PhoneIncoming : PhoneOutgoing };
  if (call.status === 'cancelled' && !incoming) return { label: 'Cancelled', missed: false, icon: PhoneOutgoing };
  if (call.status === 'ringing') return { label: incoming ? 'Incoming' : 'Calling', missed: false, icon: incoming ? PhoneIncoming : PhoneOutgoing };
  return incoming ? { label: 'Missed', missed: true, icon: PhoneMissed } : { label: 'No answer', missed: false, icon: PhoneOutgoing };
}

/** Calls tab: my real 1-to-1 call history (from the server), call back with one tap. */
export const CallsTab: React.FC<{ onOpenChat: (user: User) => void }> = ({ onOpenChat }) => {
  const { startCall } = useSocket();
  const [calls, setCalls] = useState<CallHistoryItem[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    void flushCallHistory().finally(() => api.getCallHistory().then(page => setCalls(page.calls)).catch(() => { setError(navigator.onLine ? 'Could not load your calls.' : 'You are offline. Your calls will show when you are back online.'); setCalls(current => current || []); }));
  }, []);
  useEffect(() => {
    load();
    // A call just ended (or the app came back to the front): refresh.
    const onVisible = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', load);
    window.addEventListener(CALL_HISTORY_EVENT, load);
    return () => { document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', load); window.removeEventListener(CALL_HISTORY_EVENT, load); };
  }, [load]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="calls-tab">
      <h2 className="px-4 pb-1 pt-3 text-[17px] font-bold text-[#1A1A1A]">Recent calls</h2>
      {error && <p role="status" className="mx-3 my-2 rounded-lg bg-[#FDECEC] px-3 py-2 text-[13px] text-[#8A1C1C]">{error} {navigator.onLine && <button type="button" onClick={load} className="font-semibold underline">Try again</button>}</p>}
      {calls === null && <p className="px-4 py-8 text-center text-[15px] text-[#65676B]">Loading calls…</p>}
      {calls?.length === 0 && !error && <div className="px-6 py-12 text-center"><Phone size={36} className="mx-auto text-[#65676B]" /><p className="mt-2 text-[16px] font-semibold text-[#1A1A1A]">No calls yet</p><p className="mt-1 text-[14px] text-[#65676B]">Open a chat and tap the phone or video button to call.</p></div>}
      <ul className="px-2">
        {calls?.map(call => {
          const line = callLine(call);
          return (
            <li key={call.id} data-testid="call-row" className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-[#F0F2F5]">
              <button type="button" onClick={() => onOpenChat(call.partner)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <UserAvatar src={call.partner.avatar} name={call.partner.name} size={48} />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[16px] font-semibold ${line.missed ? 'text-[#C62828]' : 'text-[#1A1A1A]'}`}>{call.partner.name}</span>
                  <span className={`flex items-center gap-1 text-[13px] ${line.missed ? 'text-[#C62828]' : 'text-[#65676B]'}`}><line.icon size={14} />{call.callType === 'video' ? 'Video · ' : ''}{line.label} · {when(call.startedAt)}</span>
                </span>
              </button>
              <button type="button" onClick={() => void startCall(call.partner.id, call.partner.name, call.partner.avatar, call.callType)} aria-label={`${call.callType === 'video' ? 'Video call' : 'Call'} ${call.partner.name}`}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC]">
                {call.callType === 'video' ? <Video size={21} /> : <Phone size={20} />}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/** Status tab: Echat Stories (24 hours), the same stories as on the Echat Home feed. */
export const StatusTab: React.FC<{ onOpenChat: (user: User) => void }> = ({ onOpenChat }) => (
  <div className="min-h-0 flex-1 overflow-y-auto" data-testid="status-tab">
    <h2 className="px-4 pb-1 pt-3 text-[17px] font-bold text-[#1A1A1A]">Status</h2>
    <p className="px-4 pb-2 text-[14px] text-[#65676B]">Photos and videos your friends share for 24 hours. Tap a status to view it, or add your own.</p>
    <React.Suspense fallback={<div className="h-[170px]" />}>
      <div className="px-3 pt-1"><StoriesBar onOpenChatWithUser={onOpenChat} /></div>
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
export const SettingsTab: React.FC<{ user: User; standalone: boolean; canInstall: boolean; onInstall: () => void; onLogout: () => void; onOpenChat: (user: User) => void }> = ({ user, standalone, canInstall, onInstall, onLogout, onOpenChat }) => {
  const [page, setPage] = useState<HubPageName | null>(null);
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
      <div className="border-t border-[#E4E6EB] py-1">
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
      {page && <React.Suspense fallback={<div className="fixed inset-0 z-[60] bg-white" />}><SettingsHubPages user={user} page={page} onPage={setPage} onSupport={contactSupport} /></React.Suspense>}
    </div>
  );
};
