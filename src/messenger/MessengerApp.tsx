import { PreviewLine } from '../components/chat/ChatIcons';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, Download, Home, LogOut, MoreVertical, SendHorizontal, Settings as SettingsIcon, Share, X } from 'lucide-react';
import { useBackButton } from '../hooks/useBackButton';
import { useUnreadCounts } from '../services/unread';
import { CallsTab, ChatTabBar, EchatChatHeader, HeaderButton, SettingsTab, StatusTab, openEchat, type ChatTab } from './EchatChatParts';
import { enqueueMessage, newClientId, useOutbox } from '../services/outbox';
import { OfflineQueueBanner, QueuedBubble } from '../components/chat/OfflineQueue';
import { AuthProvider, friendlyAuthError, useAuth } from '../context/AuthContext';
import { SocketProvider } from '../context/SocketContext';
import { ChatSettingsSync } from '../components/chat/ChatSettingsSync';
import { TwoStepGate } from '../components/security/TwoStepGate';
import { AppLockGate } from '../components/security/AppLockGate';
import { EmailReminder } from '../components/email/EmailReminder';
import { ContentShield } from '../components/security/ContentShield';
import { PinRequestHost } from '../components/security/PinRequestHost';
import { CallScreen } from '../components/CallScreen';
import { UserAvatar } from '../components/UserAvatar';
import { MessagesPage } from '../pages/MessagesPage';
import { isStandalone, useInstallPrompt } from '../hooks/useInstallPrompt';
import { MESSENGER_INSTALLED_KEY } from '../components/OpenMessengerPrompt';
import { OPEN_PROFILE_EVENT } from '../utils/profileNav';
import { onBackActionOpened, runTopBackAction } from '../hooks/useBackButton';
import { readCachedConversations, readCachedMessages, readCachedProfile, saveCachedProfile, type CachedProfile } from '../services/chatCache';
import { messagePreview } from '../../server/messagePreview';
import type { User } from '../types';

const CONTINUED_KEY = 'echat_messenger_continued';
/** Profiles, sign-up and settings live in the main eChat app. */
const openInEchat = (path: string) => window.open(path, '_blank', 'noopener');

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
    <img src="/messenger/icon-192.png" alt="" className="h-20 w-20 rounded-[22px]" />
    <p className="text-[15px] font-semibold text-slate-800">{label}</p>
    <p className="text-xs text-slate-500">by EWORLD</p>
  </div>
);

/** Not signed in: same eChat email + password (or Google), no new account. */
const MessengerLogin: React.FC = () => {
  const { login, loginWithProvider, pendingVerification, pendingSocialSignup } = useAuth();
  const cached = readCachedProfile();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try { await login(email, password, true); }
    catch (err) { setError(friendlyAuthError(err)); }
    finally { setBusy(false); }
  };
  const google = async () => {
    setBusy(true); setError('');
    try { await loginWithProvider('google', true); }
    catch (err) { setError(friendlyAuthError(err, 'google')); }
    finally { setBusy(false); }
  };

  return (
    <main className="ec-human flex min-h-[100dvh] flex-col items-center justify-center bg-white px-6 py-10">
      <img src="/messenger/icon-192.png" alt="" className="h-20 w-20 rounded-[22px]" />
      <h1 className="mt-5 text-2xl font-bold text-slate-900">Echat Chat</h1>
      <p className="mt-1 text-center text-sm text-slate-500">{cached ? `Welcome back, ${cached.name}.` : 'Chat and call your eChat friends.'} Log in with your eChat account.</p>
      {pendingVerification && <p className="mt-4 w-full max-w-sm rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">Please verify your email first. <button type="button" className="font-bold underline" onClick={() => openInEchat('/home')}>Open eChat</button></p>}
      {pendingSocialSignup && <p className="mt-4 w-full max-w-sm rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">Finish creating your account in eChat first. <button type="button" className="font-bold underline" onClick={() => openInEchat('/home')}>Open eChat</button></p>}
      <form onSubmit={submit} className="mt-6 w-full max-w-sm space-y-3">
        <input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="eChat email" aria-label="eChat email" className="h-12 w-full rounded-xl border border-slate-300 px-4 text-[15px] outline-none focus:border-[#0B5C3F] focus:ring-2 focus:ring-[#0B5C3F]/25" />
        <input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} placeholder="Password" aria-label="Password" className="h-12 w-full rounded-xl border border-slate-300 px-4 text-[15px] outline-none focus:border-[#0B5C3F] focus:ring-2 focus:ring-[#0B5C3F]/25" />
        {error && <p role="alert" className="text-sm font-medium text-red-600">{error}</p>}
        <button type="submit" disabled={busy} className="h-12 w-full rounded-xl bg-[#0B5C3F] text-[15px] font-bold text-white hover:bg-[#094A33] disabled:opacity-60">{busy ? 'Logging in…' : 'Continue with eChat Account'}</button>
        <button type="button" disabled={busy} onClick={google} className="h-12 w-full rounded-xl border border-slate-300 text-[15px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60">Continue with Google</button>
      </form>
      <div className="mt-6 flex gap-4 text-sm">
        <button type="button" className="font-semibold text-[#0B5C3F]" onClick={() => openInEchat('/home')}>Forgot password?</button>
        <button type="button" className="font-semibold text-[#0B5C3F]" onClick={() => openInEchat('/home')}>Create eChat account</button>
      </div>
    </main>
  );
};

/** Already signed in on eChat (same site, same login): one tap, no password. */
const ContinueAs: React.FC<{ user: User; onContinue: () => void }> = ({ user, onContinue }) => {
  const { logout } = useAuth();
  return (
    <main className="ec-human flex min-h-[100dvh] flex-col items-center justify-center bg-white px-6 py-10 text-center">
      <img src="/messenger/icon-192.png" alt="" className="h-16 w-16 rounded-[18px]" />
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

const InstallSheet: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { canInstall, installed, ios, install } = useInstallPrompt();
  const [iosHelp, setIosHelp] = useState(false);
  const [note, setNote] = useState('');
  const run = async () => {
    const result = await install();
    if (result === 'ios') setIosHelp(true);
    else if (result === 'accepted') onClose();
    else if (result === 'unavailable') setNote('Open your browser menu (⋮) and tap “Install app” or “Add to Home screen”.');
  };
  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 p-4 sm:items-center" onClick={onClose}>
      <div className="w-full max-w-sm rounded-lg bg-white p-6 shadow-md" onClick={event => event.stopPropagation()}>
        <div className="flex items-start gap-3">
          <img src="/messenger/icon-192.png" alt="" className="h-14 w-14 rounded-lg" />
          <div className="min-w-0 flex-1"><p className="text-lg font-bold text-slate-900">Install Echat Chat</p><p className="text-xs text-slate-500">Own app icon, opens fast, works offline with your saved chats.</p></div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-slate-400 hover:text-slate-700"><X size={20} /></button>
        </div>
        {installed ? <p className="mt-5 text-sm font-semibold text-[#0B5C3F]">Echat Chat is installed on this device.</p>
          : iosHelp || (ios && !canInstall) ? <ol className="mt-5 space-y-2 text-sm text-slate-700">
            <li>1. Open this page in <strong>Safari</strong> and tap <Share size={14} className="-mt-1 inline" /> <strong>Share</strong>.</li>
            <li>2. Tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
          </ol>
          : <button type="button" onClick={run} className="mt-5 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#0B5C3F] text-[15px] font-bold text-white hover:bg-[#094A33]"><Download size={18} /> Install Echat Chat</button>}
        {note && <p className="mt-3 text-sm text-slate-600">{note}</p>}
      </div>
    </div>
  );
};

const TAB_KEY = 'echat_chat_tab';

const MessengerHome: React.FC<{ user: User }> = ({ user }) => {
  const { logout } = useAuth();
  const { canInstall } = useInstallPrompt();
  const standalone = isStandalone();
  const unread = useUnreadCounts(user.id).messages;
  const [tab, setTabState] = useState<ChatTab>(() => {
    const saved = sessionStorage.getItem(TAB_KEY);
    return saved === 'calls' || saved === 'status' || saved === 'settings' ? saved : 'chats';
  });
  const setTab = (next: ChatTab) => { setTabState(next); try { sessionStorage.setItem(TAB_KEY, next); } catch { /* blocked */ } };
  const [openUserId, setOpenUserId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('chat'));
  const [installOpen, setInstallOpen] = useState(() => new URLSearchParams(window.location.search).get('install') === '1');
  const [menuOpen, setMenuOpen] = useState(false);
  const doLogout = () => { setMenuOpen(false); localStorage.removeItem(CONTINUED_KEY); void logout(); };
  /** Open a chat from Calls / Status / Settings (Contact support): switch to Chats with that person open. */
  const openChat = (partner: User) => {
    setTab('chats');
    setOpenUserId(null);
    window.requestAnimationFrame(() => setOpenUserId(partner.id));
  };

  // Clean the URL (?install=1, ?chat=…, ?from=echat) so a refresh doesn't repeat them.
  useEffect(() => { if (window.location.search) window.history.replaceState(null, '', '/messenger'); }, []);
  // Phone Back / swipe-back like WhatsApp: each chat or sheet that opens adds one history entry and Back
  // closes the top one (chat -> chat list; Calls / Status / Settings -> Chats). On Chats, Back leaves as usual.
  useEffect(() => {
    const stopListening = onBackActionOpened(() => window.history.pushState({ echatMessengerBack: true }, '', '/messenger'));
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

  const headerButtons = <>
    {canInstall && <button type="button" onClick={() => setInstallOpen(true)} className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/15 px-3 text-xs font-bold text-white hover:bg-white/25"><Download size={15} /> Install</button>}
    <HeaderButton label="Open Echat" onClick={() => openEchat('/home', standalone)} testId="open-echat"><Home size={21} /></HeaderButton>
    <div className="relative">
      <HeaderButton label="More" onClick={() => setMenuOpen(open => !open)}><MoreVertical size={21} /></HeaderButton>
      {menuOpen && <div role="menu" className="absolute right-0 top-11 z-40 w-60 rounded-lg border border-slate-200 bg-white p-1.5 text-[#1A1A1A] shadow-md">
        <p className="truncate px-3 py-2 text-sm font-bold">{user.name}</p>
        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openEchat('/home', standalone); }} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Home size={18} /> Open Echat</button>
        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setTab('settings'); }} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><SettingsIcon size={18} /> Settings</button>
        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setInstallOpen(true); }} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold hover:bg-[#F0F2F5]"><Download size={18} /> Install Echat Chat</button>
        <button type="button" role="menuitem" onClick={doLogout} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-semibold text-red-600 hover:bg-red-50"><LogOut size={18} /> Log out</button>
      </div>}
    </div>
  </>;
  const tabBar = <ChatTabBar tab={tab} onTab={setTab} unread={unread} />;

  return (
    <div className="ec-human min-h-[100dvh] bg-white">
      {/* Chats stays mounted (hidden on the other tabs) so open chats, drafts and live updates are kept. */}
      <div className={tab === 'chats' ? '' : 'hidden'}>
        <MessagesPage variant="messenger" listHeader={<EchatChatHeader right={headerButtons} />} listFooter={tabBar} initialUserId={openUserId} onViewProfile={id => openEchat(`/profile?user=${encodeURIComponent(id)}`, standalone)} />
      </div>
      {tab !== 'chats' && (
        <div className="flex h-[100dvh] flex-col">
          <EchatChatHeader title={tab === 'calls' ? 'Calls' : tab === 'status' ? 'Status' : 'Settings'} right={headerButtons} />
          {tab === 'calls' && <CallsTab onOpenChat={openChat} />}
          {tab === 'status' && <StatusTab onOpenChat={openChat} />}
          {tab === 'settings' && <SettingsTab user={user} standalone={standalone} canInstall={canInstall} onInstall={() => setInstallOpen(true)} onLogout={doLogout} onOpenChat={openChat} />}
          {tabBar}
        </div>
      )}
      <CallScreen />
      {installOpen && <InstallSheet onClose={() => setInstallOpen(false)} />}
    </div>
  );
};

// Tell eChat (same site, same storage) that Messenger is installed, so "Download Messenger" opens it instead.
const markInstalled = () => { try { localStorage.setItem(MESSENGER_INSTALLED_KEY, '1'); } catch { /* blocked */ } };
if (typeof window !== 'undefined') {
  if (isStandalone()) markInstalled();
  window.addEventListener('appinstalled', markInstalled);
}

/** Opened from Echat (Menu → Echat Chat, "Open Echat Chat"): same login, so no "Continue as" step. */
const ARRIVED_FROM_ECHAT = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('from') === 'echat';

const MessengerApp: React.FC = () => {
  const { user, isLoading } = useAuth();
  const online = useOnline();
  const [continued, setContinued] = useState(() => localStorage.getItem(CONTINUED_KEY) || '');
  const cached = readCachedProfile();

  useEffect(() => { if (user) saveCachedProfile(user); }, [user]);
  useEffect(() => {
    if (ARRIVED_FROM_ECHAT && user && continued !== user.id) { localStorage.setItem(CONTINUED_KEY, user.id); setContinued(user.id); }
  }, [user, continued]);

  if ((isLoading || !user) && !online && cached) return <OfflineChats profile={cached} />;
  if (isLoading) return <Boot />;
  if (!user) return <MessengerLogin />;
  if (continued !== user.id && !ARRIVED_FROM_ECHAT) {
    return <ContinueAs user={user} onContinue={() => { localStorage.setItem(CONTINUED_KEY, user.id); setContinued(user.id); }} />;
  }
  return <MessengerHome user={user} />;
};

export const MessengerRoot: React.FC = () => (
  <AuthProvider>
    <SocketProvider>
      <ChatSettingsSync />
      <TwoStepGate />
      <AppLockGate />
        <PinRequestHost />
        <ContentShield />
        <EmailReminder />
      <MessengerApp />
    </SocketProvider>
  </AuthProvider>
);
