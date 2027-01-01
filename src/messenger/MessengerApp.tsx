import { PreviewLine } from '../components/chat/ChatIcons';
import React, { useEffect, useRef, useState } from 'react';
import { openMenuGoLive } from '../services/liveConnect';
import { LiveLinkLanding, liveIdInPath } from './LiveLinkLanding';
import { ArrowLeft, CalendarDays, CheckCheck, CirclePlus, Download, Home, Lock, LogOut, Megaphone, MonitorSmartphone, MoreHorizontal, Plus, QrCode, Radio, RadioTower, SendHorizontal, Settings as SettingsIcon, Star, Users } from 'lucide-react';
import { useBackButton } from '../hooks/useBackButton';
import { useUnreadCounts } from '../services/unread';
import { useStatusCollapse } from './updates/statusCollapse';
import { CallsTab, CenteredHeader, ChatBrandLine, ChannelsTab, ChatTabBar, FlatHeaderButton, SettingsTab, TAB_TITLES, UpdatesTab, openEchat, useChannelReportsCount, useChannelsUnread, type ChatTab } from './EchatChatParts';
import { enqueueMessage, newClientId, useOutbox } from '../services/outbox';
import { OfflineQueueBanner, QueuedBubble } from '../components/chat/OfflineQueue';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { SocketProvider } from '../context/SocketContext';
import { ChatSettingsSync } from '../components/chat/ChatSettingsSync';
import { TwoStepGate } from '../components/security/TwoStepGate';
import { AppLockGate } from '../components/security/AppLockGate';
import { EmailReminder } from '../components/email/EmailReminder';
import { ContentShield } from '../components/security/ContentShield';
import { PinRequestHost } from '../components/security/PinRequestHost';
import { CallScreen } from '../components/CallScreen';
import { CHAT_BASE, CHAT_LOGO } from './chatBase';
import { MessagePopupHost } from '../components/chat/MessagePopupHost';
import { UserAvatar } from '../components/UserAvatar';
import { MessagesPage } from '../pages/MessagesPage';
import { isStandalone } from '../hooks/useInstallPrompt';
import { useChatInstalled, watchChatInstall } from '../services/chatInstall';
import { InstallChatSheet } from './InstallChatSheet';
import { TranslateProvider } from '../components/chat/MessageTranslation';
import { OPEN_PROFILE_EVENT } from '../utils/profileNav';
import { onBackActionOpened, runTopBackAction } from '../hooks/useBackButton';
import { readCachedConversations, readCachedMessages, readCachedProfile, saveCachedProfile, type CachedProfile } from '../services/chatCache';
import { messagePreview } from '../../server/messagePreview';
import { resumeLiveSharing } from '../services/chatCards';
import type { User } from '../types';
import { OPEN_NEW_CHAT_EVENT, OPEN_NEW_GROUP_EVENT, NEW_CHAT_ACTION_EVENT, openChatAtMessage, readAllChats, type NewChatAction } from '../services/statusPrivacy';
import { friendlyError } from '../services/friendlyError';

const ConferenceHost = React.lazy(() => import('../components/chat/conference/ConferenceHost').then(module => ({ default: module.ConferenceHost })));
const LiveConnectHost = React.lazy(() => import('../components/chat/liveconnect/LiveConnectHost').then(module => ({ default: module.LiveConnectHost })));
const StatusPrivacyScreen = React.lazy(() => import('./updates/StatusPrivacy').then(module => ({ default: module.StatusPrivacyScreen })));
const AllStarredScreen = React.lazy(() => import('./updates/UpdatesScreens').then(module => ({ default: module.AllStarredScreen })));
const AllEventsScreen = React.lazy(() => import('./updates/UpdatesScreens').then(module => ({ default: module.AllEventsScreen })));
const LinkedDevicesScreen = React.lazy(() => import('./chats/LinkedDevices').then(module => ({ default: module.LinkedDevicesScreen })));
const BroadcastListsScreen = React.lazy(() => import('./chats/Broadcasts').then(module => ({ default: module.BroadcastListsScreen })));
const ChatsStatus = React.lazy(() => import('./updates/StatusParts').then(module => ({ default: module.ChatsStatus })));
type UpdatesScreen = null | 'status-privacy' | 'starred' | 'events' | 'linked-devices' | 'broadcasts';

const CONTINUED_KEY = 'echat_messenger_continued';

const useOnline = () => {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);
  return online;
};

const Boot: React.FC<{ label?: string }> = ({ label = 'Echat Chat' }) => (
  <div className="fixed inset-0 flex flex-col items-center justify-center gap-3 bg-white">
    <img src={CHAT_LOGO} alt="" className="h-24 w-24" />
    <p className="text-[15px] font-semibold text-slate-800">{label}</p>
    <p className="text-xs text-slate-500">by EWORLD</p>
  </div>
);

/**
 * Not signed in: the same Echat login screen as the main app (Google first, then email + password; sign up,
 * forgot password, phone and email checks all work here). Same account, no second login system.
 */
const AuthScreen = React.lazy(() => import('../components/AuthModal').then(module => ({ default: module.AuthModal })));
const LinkWithQr = React.lazy(() => import('./chats/LinkWithQr').then(module => ({ default: module.LinkWithQr })));
const MessengerLogin: React.FC = () => {
  const cached = readCachedProfile();
  // Linked devices: log in here by scanning a QR code with the phone that is already logged in (no password).
  const [linking, setLinking] = useState(false);
  // A live's share link, signed out: who is live first, then the login (the live opens after it).
  const [liveId] = useState(liveIdInPath);
  const [toLogin, setToLogin] = useState(false);
  if (liveId && !toLogin) return <LiveLinkLanding liveId={liveId} onLogin={() => setToLogin(true)} />;
  return (
    <React.Suspense fallback={<Boot />}>
      <AuthScreen isOpen brand="chat" welcomeName={cached?.name?.split(' ')[0] || undefined} extraLogin={
        <button type="button" onClick={() => setLinking(true)} data-testid="link-with-qr-button" className="mx-auto flex items-center gap-1.5 text-[14px] font-semibold text-[#1A1A1A] hover:text-[#0B5C3F]">
          <QrCode size={16} className="text-[#0B5C3F]" />Link with QR code
        </button>
      } />
      {linking && <LinkWithQr onClose={() => setLinking(false)} />}
    </React.Suspense>
  );
};

/** Already signed in on eChat (same site, same login): one tap, no password. */
const ContinueAs: React.FC<{ user: User; onContinue: () => void }> = ({ user, onContinue }) => {
  const { logout } = useAuth();
  return (
    <main className="ec-human flex min-h-[100dvh] flex-col items-center justify-center bg-white px-6 py-10 text-center">
      <img src={CHAT_LOGO} alt="Echat Chat" className="h-16 w-16" />
      <h1 className="mt-4 text-xl font-bold text-slate-900">Echat Chat</h1>
      <div className="mt-8 flex flex-col items-center">
        <UserAvatar src={user.avatar} name={user.name || 'eChat user'} size={96} />
        <p className="mt-3 text-lg font-bold text-slate-900">{user.name}</p>
        <p className="text-xs text-slate-500">Signed in on eChat</p>
      </div>
      <button type="button" onClick={onContinue} className="mt-8 h-12 w-full max-w-sm rounded-xl bg-[#0B5C3F] text-[15px] font-bold text-white hover:bg-[#094A33]">Continue as {user.name.split(' ')[0] || user.name}</button>
      <p className="mt-2 text-xs text-slate-500">Continue with eChat Account · no new password</p>
      <button type="button" onClick={() => { localStorage.removeItem(CONTINUED_KEY); void logout(); }} className="mt-6 text-sm font-semibold text-slate-600 hover:text-slate-900">Not you? Use another account</button>
    </main>
  );
};

/**
 * No network and no live login: the chats saved on this phone. New messages can still be written: they wait
 * in the offline queue and are sent once eChat is back online and signed in to this same account.
 */
const OfflineChats: React.FC<{ profile: CachedProfile }> = ({ profile }) => {
  const [partnerId, setPartnerId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const conversations = readCachedConversations(profile.id);
  const partner = conversations.find(item => item.user.id === partnerId)?.user;
  const messages = partnerId ? readCachedMessages(profile.id, partnerId) : [];
  const queued = useOutbox(profile.id, partnerId || undefined);
  const write = () => {
    const text = draft.trim();
    if (!text || !partner) return;
    setDraft('');
    void enqueueMessage({ id: newClientId(), uid: profile.id, partnerId: partner.id, partnerName: partner.name, text });
  };
  return (
    <main className="ec-human flex h-[100dvh] flex-col bg-white">
      <OfflineQueueBanner uid={profile.id} compact />
      {partner ? <>
        <header className="flex items-center gap-3 border-b border-slate-200 px-3 py-2">
          <button type="button" onClick={() => setPartnerId(null)} aria-label="Back" className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-slate-100"><ArrowLeft size={20} /></button>
          <UserAvatar src={partner.avatar} name={partner.name} size={36} />
          <p className="truncate font-bold text-slate-900">{partner.name}</p>
        </header>
        <div className="flex flex-1 flex-col gap-2 overflow-y-auto bg-slate-50 px-3 py-4">
          {messages.length === 0 && <p className="py-10 text-center text-sm text-slate-500">No saved messages for this chat.</p>}
          {messages.map(message => {
            const mine = message.senderId === profile.id;
            return <div key={message._id} className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${mine ? 'self-end bg-[#0B5C3F] text-white' : 'self-start bg-[#F0F2F5] text-[#1A1A1A]'}`}>
              <p className="whitespace-pre-wrap break-words">{message.deletedForEveryone ? 'Message deleted' : <PreviewLine text={messagePreview(message)} />}</p>
              <p className={`mt-0.5 text-[10px] ${mine ? 'text-white/80' : 'text-slate-400'}`}>{new Date(message.createdAt).toLocaleString([], { hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })}</p>
            </div>;
          })}
          {queued.map(item => <QueuedBubble key={item.id} item={item} />)}
        </div>
        <form onSubmit={event => { event.preventDefault(); write(); }} className="flex items-end gap-2 border-t border-slate-200 bg-[#F0F2F5] px-2 py-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
          <textarea value={draft} onChange={event => setDraft(event.target.value.slice(0, 2000))} rows={1} placeholder="Message" aria-label="Message" className="max-h-32 min-h-10 flex-1 resize-none rounded-[20px] bg-white px-4 py-2.5 text-[15px] outline-none" />
          <button type="submit" disabled={!draft.trim()} aria-label="Send message" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white disabled:opacity-50"><SendHorizontal size={18} /></button>
        </form>
      </> : <>
        <header className="flex items-center gap-3 px-4 py-3">
          <UserAvatar src={profile.avatar} name={profile.name} size={36} />
          <h1 className="text-2xl font-bold text-slate-900">Chats</h1>
        </header>
        <div className="flex-1 overflow-y-auto px-2">
          {conversations.length === 0 && <p className="px-4 py-10 text-center text-sm text-slate-500">No chats saved on this phone yet.</p>}
          {conversations.map(item => <button key={item.user.id} type="button" onClick={() => setPartnerId(item.user.id)} className="flex min-h-[68px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-slate-50">
            <UserAvatar src={item.user.avatar} name={item.user.name} size={48} />
            <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold text-slate-900">{item.user.name}</span><span className="flex min-w-0  text-xs text-slate-500"><PreviewLine text={messagePreview(item.lastMessage)} /></span></span>
          </button>)}
        </div>
      </>}
    </main>
  );
};

const TAB_KEY = 'echat_chat_tab';

const MessengerHome: React.FC<{ user: User }> = ({ user }) => {
  const { logout } = useAuth();
  // Installed on this device (or this IS the app): no Install button, menu item or Settings row at all.
  const canInstall = !useChatInstalled();
  const standalone = isStandalone();
  const unread = useUnreadCounts(user.id).messages;
  const [tab, setTabState] = useState<ChatTab>(() => {
    // App icon shortcuts (long-press: Calls / Updates) and channel notifications open that tab; otherwise the
    // last tab of this visit, else Chats. 'status' is the old name of Updates (older shortcuts still use it).
    const wanted = new URLSearchParams(window.location.search).get('tab') || sessionStorage.getItem(TAB_KEY);
    if (wanted === 'status') return 'updates';
    // A channel notification (?channel=<id>) opens the Channels tab.
    if (new URLSearchParams(window.location.search).get('channel')) return 'channels';
    return wanted === 'calls' || wanted === 'updates' || wanted === 'channels' || wanted === 'settings' ? wanted : 'chats';
  });
  // A channel notification (?channel=<id>) opens that channel on the Channels tab.
  const [openChannelId, setOpenChannelId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('channel'));
  // Tapping a channel notification while Echat Chat is already open: the service worker sends the link here.
  useEffect(() => {
    const onWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'echat:open' || typeof event.data.url !== 'string') return;
      const target = new URL(event.data.url, window.location.origin);
      if (target.origin !== window.location.origin || !target.pathname.startsWith('/chat')) return;
      const channel = target.searchParams.get('channel');
      if (!channel) return;
      setTabState('channels');
      setOpenChannelId(null);
      window.requestAnimationFrame(() => setOpenChannelId(channel));
    };
    navigator.serviceWorker?.addEventListener('message', onWorkerMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onWorkerMessage);
  }, []);
  const [channelsUnread, setChannelsUnread] = useChannelsUnread();
  // Echat team only: new channel reports (badge on Settings).
  const [reportsCount, setReportsCount] = useChannelReportsCount(user);
  const setTab = (next: ChatTab) => { setTabState(next); try { sessionStorage.setItem(TAB_KEY, next); } catch { /* blocked */ } };
  const [openUserId, setOpenUserId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('chat'));
  const [installOpen, setInstallOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Chats: the status row collapses into the header while the chat list (its own scroll box) scrolls.
  const chatListRef = useRef<HTMLDivElement>(null);
  const chatsHeaderRef = useRef<HTMLElement>(null);
  const [statusSlot, setStatusSlot] = useState<HTMLDivElement | null>(null);
  useStatusCollapse(chatListRef, chatsHeaderRef);
  // Updates tab ⋮: Create channel, Status privacy, Starred, Events, Settings.
  const [screen, setScreen] = useState<UpdatesScreen>(null);
  const [createChannel, setCreateChannel] = useState(0);
  // New chat > New status: the Updates tab opens its "Create story" choices.
  const [newStatus, setNewStatus] = useState(0);
  // New chat (+) actions that live on other tabs: New channel, New status, Find people on Echat.
  useEffect(() => {
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<NewChatAction>).detail;
      if (action === 'channel') { setTab('channels'); setCreateChannel(n => n + 1); }
      if (action === 'status') { setTab('updates'); setNewStatus(n => n + 1); }
      if (action === 'find-people') openEchat('/friends', standalone);
    };
    window.addEventListener(NEW_CHAT_ACTION_EVENT, onAction);
    return () => window.removeEventListener(NEW_CHAT_ACTION_EVENT, onAction);
  }, [standalone]);
  /** Starred / Events: open the chat at that message (Chats stays mounted, MessagesPage does the rest). */
  const openAtMessage = (chat: string, messageId: string) => {
    setScreen(null);
    setTab('chats');
    window.setTimeout(() => openChatAtMessage(chat, messageId), 0);
  };
  // Chats ⋮ > Read all, with a short note of what happened.
  // One short toast at a time (a new one replaces the old one), gone by itself; errors can offer "Try again".
  const [menuNotice, setMenuNoticeState] = useState<{ text: string; retry?: () => void; id: number } | null>(null);
  const setMenuNotice = (text: string, retry?: () => void) => setMenuNoticeState({ text, retry, id: Date.now() });
  useEffect(() => { if (!menuNotice) return; const timer = window.setTimeout(() => setMenuNoticeState(null), menuNotice.retry ? 6000 : 3000); return () => window.clearTimeout(timer); }, [menuNotice]);
  const readAll = () => {
    setMenuOpen(false);
    // No "working on it" message: it is quick, and the badges clear by themselves. Only the result shows.
    readAllChats().then(result => setMenuNotice(result.chats + result.groups > 0 ? 'All chats marked as read' : 'No unread chats'))
      .catch(error => { console.warn('[Read all] failed:', error); setMenuNotice(friendlyError(error, 'Could not mark your chats as read.'), readAll); });
  };
  const doLogout = () => { setMenuOpen(false); localStorage.removeItem(CONTINUED_KEY); void logout(); };
  /** Open a chat from Calls / Status / Settings (Contact support): switch to Chats with that person open. */
  const openChat = (partner: User) => {
    setTab('chats');
    setOpenUserId(null);
    window.requestAnimationFrame(() => setOpenUserId(partner.id));
  };

  // Live location I was sharing before the app closed: carry on (only while its time lasts, only if location is still allowed).
  useEffect(() => { void resumeLiveSharing(); }, [user.id]);
  // Clean the URL (?install=1, ?chat=…, ?from=echat) so a refresh doesn't repeat them.
  useEffect(() => {
    // A live's share link (/chat/live/<id>) or a "… is live" notification (?live=…): kept for Live Connect
    // (loaded a moment later) to open it.
    const linked = liveIdInPath();
    if (!window.location.search && !linked) return;
    try { const live = linked || new URLSearchParams(window.location.search).get('live'); if (live) sessionStorage.setItem('echat_open_live', live); } catch { /* ignore */ }
    window.history.replaceState(null, '', CHAT_BASE);
  }, []);
  // Phone Back / swipe-back like WhatsApp: each chat or sheet that opens adds one history entry and Back
  // closes the top one (chat -> chat list; Calls / Status / Settings -> Chats). On Chats, Back leaves as usual.
  useEffect(() => {
    const stopListening = onBackActionOpened(() => window.history.pushState({ echatMessengerBack: true }, '', CHAT_BASE));
    const onPop = () => {
      if (runTopBackAction()) return;
      // Nothing open (the chat was closed with the on-screen arrow): skip the leftover entry.
      window.history.back();
    };
    window.addEventListener('popstate', onPop);
    return () => { stopListening(); window.removeEventListener('popstate', onPop); };
  }, []);
  useBackButton(tab !== 'chats', () => setTab('chats'), 'echat-chat-tab');
  useEffect(() => {
    const onProfile = (event: Event) => { const id = (event as CustomEvent<string>).detail; if (id) openEchat(`/profile?user=${encodeURIComponent(id)}`, standalone); };
    window.addEventListener(OPEN_PROFILE_EVENT, onProfile);
    return () => window.removeEventListener(OPEN_PROFILE_EVENT, onProfile);
  }, [standalone]);

  // Every tab has the centered header (no logo there), so the menu starts with the official logo.
  const menuItems = <>
        <div className="flex items-center gap-2 border-b border-slate-200 px-3 pb-2 pt-1" data-testid="menu-brand">
          <img src={CHAT_LOGO} alt="" width={24} height={24} className="h-6 w-6 shrink-0 rounded-[7px]" />
          <span className="min-w-0 leading-none"><span className="block text-[14px] font-bold text-[#0B5C3F]">Echat Chat</span><span className="mt-0.5 block text-[9.5px] font-semibold tracking-[0.14em] text-[#65676B]">by EWORLD</span></span>
        </div>
        {tab === 'chats' && <div className="border-b border-slate-200 pb-1.5" data-testid="chats-menu">
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); window.dispatchEvent(new Event(OPEN_NEW_GROUP_EVENT)); }} data-testid="menu-new-group" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Users size={18} /> New group</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setScreen('broadcasts'); }} data-testid="menu-broadcast" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Megaphone size={18} /> Broadcast lists</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openMenuGoLive(); }} data-testid="menu-go-live" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><RadioTower size={18} /> Go live</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setScreen('linked-devices'); }} data-testid="menu-linked-devices" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><MonitorSmartphone size={18} /> Linked devices</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setScreen('starred'); }} data-testid="menu-chats-starred" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Star size={18} /> Starred</button>
          <button type="button" role="menuitem" onClick={readAll} data-testid="menu-read-all" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><CheckCheck size={18} /> Read all</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setScreen('events'); }} data-testid="menu-chats-events" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><CalendarDays size={18} /> Events</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setTab('settings'); }} data-testid="menu-chats-settings" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><SettingsIcon size={18} /> Settings</button>
        </div>}
        {tab === 'updates' && <div className="border-b border-slate-200 pb-1.5" data-testid="updates-menu">
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setNewStatus(n => n + 1); }} data-testid="menu-new-status" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><CirclePlus size={18} /> New status</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setTab('channels'); setCreateChannel(n => n + 1); }} data-testid="menu-create-channel" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Radio size={18} /> Create channel</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setScreen('status-privacy'); }} data-testid="menu-status-privacy" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Lock size={18} /> Status privacy</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setScreen('starred'); }} data-testid="menu-starred" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Star size={18} /> Starred</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setScreen('events'); }} data-testid="menu-events" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><CalendarDays size={18} /> Events</button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setTab('settings'); }} data-testid="menu-updates-settings" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><SettingsIcon size={18} /> Settings</button>
        </div>}
        <p className="truncate px-3 py-2 text-sm font-bold">{user.name}</p>
        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openEchat('/home', standalone); }} data-testid="menu-open-echat" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Home size={18} /> Open Echat</button>
        {/* Chats and Updates have Settings in their own part of this menu; on You (Settings) it would go nowhere. */}
        {(tab === 'calls' || tab === 'channels') && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setTab('settings'); }} data-testid="menu-settings" className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><SettingsIcon size={18} /> Settings</button>}
        {canInstall && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setInstallOpen(true); }} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]" data-testid="menu-install"><Download size={18} /> Install Echat Chat</button>}
        <button type="button" role="menuitem" onClick={doLogout} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold text-red-600 hover:bg-red-50"><LogOut size={18} /> Log out</button>
  </>;
  // Every tab: ⋯ on the left (the same menu, opening to the right), flat like WhatsApp.
  const leftMenu = (
    <div className="relative">
      <FlatHeaderButton label="More" onClick={() => setMenuOpen(open => !open)} testId="header-more" expanded={menuOpen}><MoreHorizontal size={20} /></FlatHeaderButton>
      {menuOpen && <div role="menu" data-testid="header-menu" className="absolute left-0 top-11 z-40 w-64 origin-top-left rounded-2xl border border-[#E4E6EB] bg-white p-1.5 text-[#1A1A1A] shadow-[0_8px_24px_rgba(0,0,0,0.14)]">{menuItems}</div>}
    </div>
  );
  const chatsHeader = (
    <CenteredHeader ref={chatsHeaderRef} title="Chats" left={leftMenu} slotRef={setStatusSlot}
      right={<FlatHeaderButton label="New chat" onClick={() => window.dispatchEvent(new Event(OPEN_NEW_CHAT_EVENT))} testId="new-chat" primary><Plus size={21} strokeWidth={2.6} /></FlatHeaderButton>} />
  );
  const tabBar = <ChatTabBar tab={tab} onTab={setTab} unread={unread} channelsUnread={channelsUnread} settingsBadge={reportsCount} me={user} />;

  return (
    <TranslateProvider uid={user.id}>
    <div className="ec-human min-h-[100dvh] bg-white">
      {/* Chats stays mounted (hidden on the other tabs) so open chats, drafts and live updates are kept. */}
      <div className={tab === 'chats' ? '' : 'hidden'}>
        <MessagesPage variant="messenger" listHeader={chatsHeader} listFooter={tabBar} listScrollRef={chatListRef} listEnd={<ChatBrandLine />}
          listTop={<React.Suspense fallback={<div data-status-row className="h-[104px]" />}><ChatsStatus headerSlot={statusSlot} onOpenUpdates={() => setTab('updates')} /></React.Suspense>}
          initialUserId={openUserId} onViewProfile={id => openEchat(`/profile?user=${encodeURIComponent(id)}`, standalone)} />
      </div>
      {tab !== 'chats' && (
        <div className="flex h-[100dvh] flex-col">
          <CenteredHeader title={TAB_TITLES[tab]} left={leftMenu} right={<span className="h-9 w-9" aria-hidden="true" />} />
          <div key={tab} className="ec-tab-in flex min-h-0 flex-1 flex-col">
          {tab === 'calls' && <CallsTab onOpenChat={openChat} />}
          {tab === 'updates' && <UpdatesTab onOpenChat={openChat} newStatus={newStatus} />}
          {tab === 'channels' && <ChannelsTab openChannelId={openChannelId} onChannelsUnread={setChannelsUnread} createChannel={createChannel} />}
          {tab === 'settings' && <SettingsTab user={user} standalone={standalone} canInstall={canInstall} onInstall={() => setInstallOpen(true)} onLogout={doLogout} onOpenChat={openChat} reportsCount={reportsCount} onReportsCount={setReportsCount} onLinkedDevices={() => setScreen('linked-devices')} />}
          </div>
          {tabBar}
        </div>
      )}
      <React.Suspense fallback={null}>
        {screen === 'status-privacy' && <StatusPrivacyScreen onClose={() => setScreen(null)} />}
        {screen === 'starred' && <AllStarredScreen myId={user.id} onClose={() => setScreen(null)} onOpen={openAtMessage} />}
        {screen === 'events' && <AllEventsScreen onClose={() => setScreen(null)} onOpen={openAtMessage} />}
        {screen === 'linked-devices' && <LinkedDevicesScreen onClose={() => setScreen(null)} />}
        {screen === 'broadcasts' && <BroadcastListsScreen onClose={() => setScreen(null)} />}
      </React.Suspense>
      {/* Echat Conference: group calls ring on every tab, and the call stays open while you move around. */}
      <React.Suspense fallback={null}><ConferenceHost /></React.Suspense>
      {/* Echat Live Connect: going live from a chat, and watching (separate from calls). */}
      <React.Suspense fallback={null}><LiveConnectHost /></React.Suspense>
      {menuNotice && <div key={menuNotice.id} role="status" aria-live="polite" data-testid="menu-notice" className="ec-toast fixed bottom-[calc(96px+env(safe-area-inset-bottom))] left-1/2 z-[130] flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-2xl bg-[#1A1A1A]/95 px-4 py-2.5 text-[14px] font-medium text-white shadow-[0_8px_24px_rgba(0,0,0,0.25)]">
        <span className="min-w-0">{menuNotice.text}</span>
        {menuNotice.retry && <button type="button" onClick={() => { const again = menuNotice.retry; setMenuNoticeState(null); again?.(); }} data-testid="menu-notice-retry" className="shrink-0 font-bold text-[#7DDBA8]">Try again</button>}
      </div>}
      <CallScreen />
      <MessagePopupHost onOpen={() => setTab('chats')} />
      {installOpen && <InstallChatSheet onClose={() => setInstallOpen(false)} />}
    </div>
    </TranslateProvider>
  );
};

// Is Echat Chat really installed? Only real proof counts (services/chatInstall.ts).
watchChatInstall();

/** Opened from Echat (Menu → Echat Chat, "Open Echat Chat"): same login, so no "Continue as" step. */
const ARRIVED_FROM_ECHAT = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('from') === 'echat';

const MessengerApp: React.FC = () => {
  const { user, isLoading } = useAuth();
  const online = useOnline();
  const [continued, setContinued] = useState(() => localStorage.getItem(CONTINUED_KEY) || '');
  const cached = readCachedProfile();
  const [installFromLink, setInstallFromLink] = useState(() => new URLSearchParams(window.location.search).get('install') === '1');

  useEffect(() => { if (user) saveCachedProfile(user); }, [user]);
  // Logged in on this screen just now: that was the choice, so no extra "Continue as" step after it.
  const sawLogin = React.useRef(false);
  useEffect(() => {
    if (!isLoading && !user) sawLogin.current = true;
    if (sawLogin.current && user && continued !== user.id) { localStorage.setItem(CONTINUED_KEY, user.id); setContinued(user.id); }
  }, [isLoading, user, continued]);
  useEffect(() => {
    if (ARRIVED_FROM_ECHAT && user && continued !== user.id) { localStorage.setItem(CONTINUED_KEY, user.id); setContinued(user.id); }
  }, [user, continued]);

  // ?install=1 (from Echat, or "Open in Chrome"): the install sheet shows on any screen, logged in or not.
  const installSheet = installFromLink && <InstallChatSheet onClose={() => setInstallFromLink(false)} />;
  if ((isLoading || !user) && !online && cached) return <OfflineChats profile={cached} />;
  if (isLoading) return <><Boot />{installSheet}</>;
  if (!user) return <><MessengerLogin />{installSheet}</>;
  if (continued !== user.id && !ARRIVED_FROM_ECHAT) {
    return <><ContinueAs user={user} onContinue={() => { localStorage.setItem(CONTINUED_KEY, user.id); setContinued(user.id); }} />{installSheet}</>;
  }
  return <><MessengerHome user={user} />{installSheet}</>;
};

export const MessengerRoot: React.FC = () => (
  <AuthProvider>
    <SocketProvider>
      <ChatSettingsSync />
      <TwoStepGate />
      <AppLockGate variant="chat" />
        <PinRequestHost />
        <ContentShield />
        <EmailReminder />
      <MessengerApp />
    </SocketProvider>
  </AuthProvider>
);
