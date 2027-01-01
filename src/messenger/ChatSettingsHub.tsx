import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive, Check, Eraser, FileDown, ImageDown, ArrowLeft, Bell, BookOpen, Camera, ChevronDown, ChevronRight, Database, Download, FileText, Fingerprint, Flag, HardDrive, HelpCircle,
  Info, KeyRound, Languages, Loader2, Lock, MessageSquareText, MessagesSquare, Palette, Pencil, Phone, PhoneOff, Plus, ScrollText, Search, Shield, ShieldCheck, Trash2, Upload, User as UserIcon, UserX, X, Zap
} from 'lucide-react';
import { CHAT_LOGO_LARGE } from './chatBase';
import { helpArticle, searchHelp, type HelpArticle } from './helpArticles';
import { ContactPicker, Screen as StatusScreen, StatusPrivacyScreen } from './updates/StatusPrivacy';
import { loadStatusPrivacy, type StatusContact } from '../services/statusPrivacy';
import { LOCK_AFTER, biometricAvailable, biometricKinds, forgetBiometric, hashPin, hasDeviceBiometric, lockIsOn, newSalt, registerBiometric, saveLockConfig, validPin } from '../services/appLock';
import { inAndroidApp, nativeCall, nativePlugin } from '../services/nativeApp';
import { saveToPhotosAvailable } from '../services/mediaSave';
import { ExportChatSheet } from '../components/chat/ExportChatSheet';
import { echatConfirm } from '../components/EchatDialog';
import { QUICK_MAX_MESSAGE, deleteQuickReply, saveQuickReply, takeQuickReplyError, useQuickReplies, type QuickReply } from '../services/quickReplies';
import { useAuth } from '../context/AuthContext';
import { api, type PrivacyChoice, type SecurityView } from '../services/api';
import { useBackButton } from '../hooks/useBackButton';
import { UserAvatar } from '../components/UserAvatar';
import { friendlyError } from '../services/friendlyError';
import { PHOTO_ACCEPT, photoPickProblem, uploadPhoto } from '../services/photoUpload';
import { ChatSettingsSection, saveChatSettings } from '../components/chat/ChatSettingsSheets';
import { MESSAGE_TONES, autoDownloadOf, notifyOf, useChatSettings, type MessageTone } from '../services/chatSettings';
import { playMessageTone } from '../utils/sounds';
import { formatBytes, useLowDataMode } from '../services/lowData';
import { clearSavedChats, savedChatSizes, readCachedConversations } from '../services/chatCache';
import { clearInlineMediaKinds, inlineMediaSummary, type InlineKind } from '../services/inlineMediaStore';
import { useOutbox } from '../services/outbox';
import { backupPasswordProblem, collectBackup, downloadBackup, lockBackup, openBackup, type BackupChat, type BackupData } from '../services/chatBackup';
import { PushNotificationsCard } from '../components/PushNotifications';
import { providerName, useTranslateState } from '../components/chat/MessageTranslation';
import { phoneLanguage } from '../services/translation';
import type { User } from '../types';

const SecurityPrivacy = React.lazy(() => import('../components/security/SecurityPrivacy').then(module => ({ default: module.SecurityPrivacy })));

/**
 * Echat Chat > Settings: sections A–G (Account, Privacy, Chats, Notifications, Storage and data, Security,
 * Help). Every switch here is real: it is saved on the account by the server (or, where it only concerns this
 * phone, like Data Saver and Storage, it says "on this phone"), and shown as saved only after it was saved.
 */
export type HubPage = 'app-lock' | 'account' | 'privacy' | 'chats' | 'backup' | 'translation' | 'quick-replies' | 'notifications' | 'storage' | 'security' | 'help' | 'appearance' | 'about' | 'licences' | 'feedback' | 'privacy-calls' | 'privacy-advanced' | 'privacy-checkup';

/* ------------------------------------------------------------------ small pieces */

const Panel: React.FC<{ title: string; onBack: () => void; children: React.ReactNode; testId?: string }> = ({ title, onBack, children, testId }) => {
  useBackButton(true, onBack, `echat-settings-${title}`);
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-white" data-testid={testId}>
      <header className="flex shrink-0 items-center gap-2 border-b border-[#E4E6EB] bg-white px-2 pb-3 pt-[max(12px,env(safe-area-inset-top))] text-[#1A1A1A]">
        <button type="button" onClick={onBack} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={22} /></button>
        <h2 className="min-w-0 flex-1 truncate text-[19px] font-bold">{title}</h2>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(16px,env(safe-area-inset-bottom))]">{children}</div>
    </div>
  );
};

const Heading: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="px-4 pb-1 pt-5 text-[13px] font-bold uppercase tracking-wide text-[#0B5C3F]">{children}</p>;
const Note: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="px-4 py-2 text-[13px] leading-snug text-[#65676B]">{children}</p>;
const Problem: React.FC<{ text: string }> = ({ text }) => text ? <p role="alert" className="mx-4 my-2 rounded-md bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#C62828]">{text}</p> : null;
const Saved: React.FC<{ text: string }> = ({ text }) => text ? <p role="status" className="mx-4 my-2 rounded-md bg-[#E7F1EC] px-3 py-2 text-sm font-semibold text-[#0B5C3F]">{text}</p> : null;

const Row: React.FC<{ icon?: React.ElementType; title: string; text?: string; onClick?: () => void; right?: React.ReactNode; testId?: string; danger?: boolean }> = ({ icon: Icon, title, text, onClick, right, testId, danger }) => {
  const body = <>
    {Icon && <Icon size={22} className={danger ? 'text-[#C62828]' : 'text-[#65676B]'} />}
    <span className="min-w-0 flex-1">
      <span className={`block text-[16px] ${danger ? 'font-semibold text-[#C62828]' : 'text-[#1A1A1A]'}`}>{title}</span>
      {text && <span className="block text-[13px] leading-snug text-[#65676B]">{text}</span>}
    </span>
    {right ?? (onClick && <ChevronRight size={18} className="text-[#8A8D91]" />)}
  </>;
  return onClick
    ? <button type="button" onClick={onClick} data-testid={testId} className="flex min-h-[60px] w-full items-center gap-4 px-4 py-2 text-left hover:bg-[#F0F2F5]">{body}</button>
    : <div data-testid={testId} className="flex min-h-[60px] w-full items-center gap-4 px-4 py-2">{body}</div>;
};

const Switch: React.FC<{ on: boolean; onChange: (on: boolean) => void; label: string; busy?: boolean; testId?: string }> = ({ on, onChange, label, busy, testId }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy} onClick={() => onChange(!on)} data-testid={testId}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${on ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}>
    <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition ${on ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
  </button>
);

const SwitchRow: React.FC<{ icon?: React.ElementType; title: string; text?: string; on: boolean; onChange: (on: boolean) => void; busy?: boolean; testId?: string }> = ({ icon, title, text, on, onChange, busy, testId }) => (
  <Row icon={icon} title={title} text={text} right={<Switch on={on} onChange={onChange} label={title} busy={busy} testId={testId} />} />
);

/** A row that opens a list of choices underneath it (one choice saved at a time). */
function ChoiceRow<T extends string>({ icon, title, value, options, onPick, busy, testId }: { icon?: React.ElementType; title: string; value: T; options: { id: T; label: string }[]; onPick: (value: T) => void; busy?: boolean; testId?: string }) {
  const [open, setOpen] = useState(false);
  const label = options.find(item => item.id === value)?.label || '';
  return (
    <div data-testid={testId}>
      <Row icon={icon} title={title} text={busy ? 'Saving…' : label} onClick={() => setOpen(current => !current)} right={<ChevronDown size={18} className={`text-[#8A8D91] transition ${open ? 'rotate-180' : ''}`} />} />
      {open && (
        <div role="radiogroup" aria-label={title} className="mx-4 mb-2 overflow-hidden rounded-lg border border-[#DADDE1]">
          {options.map(item => (
            <button key={item.id} type="button" role="radio" aria-checked={item.id === value} disabled={busy} data-choice={item.id}
              onClick={() => { setOpen(false); if (item.id !== value) onPick(item.id); }}
              className="flex min-h-12 w-full items-center gap-3 border-b border-[#E4E6EB] px-4 text-left text-[15px] last:border-b-0 hover:bg-[#F0F2F5] disabled:opacity-60">
              <span className={`grid h-5 w-5 place-items-center rounded-full border-2 ${item.id === value ? 'border-[#0B5C3F]' : 'border-[#8A8D91]'}`}>{item.id === value && <span className="h-2.5 w-2.5 rounded-full bg-[#0B5C3F]" />}</span>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "Everyone / My friends / Nobody" (saved as public / friends / only_me). */
const errorText = (error: unknown, fallback: string) => friendlyError(error, fallback);

/** Run one save at a time per key, with an error / saved note. */
function useSaver() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const run = useCallback(async (key: string, job: () => Promise<unknown>, done = '') => {
    setBusy(key); setError(''); setSaved('');
    try { await job(); if (done) setSaved(done); return true; }
    catch (err) { setError(errorText(err, 'Could not save. Please try again.')); return false; }
    finally { setBusy(''); }
  }, []);
  return { busy, error, saved, run, setError, setSaved };
}

/* ------------------------------------------------------------------ A. Account */

const AccountPage: React.FC<{ user: User; onBack: () => void }> = ({ user, onBack }) => {
  const { updateCurrentUser } = useAuth();
  const [name, setName] = useState(user.name);
  const [bio, setBio] = useState(user.bio || '');
  const [progress, setProgress] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, error, saved, run, setError } = useSaver();
  const changed = name.trim() !== user.name || bio.trim() !== (user.bio || '').trim();

  const pickPhoto = (file: File | undefined) => {
    if (!file) return;
    const problem = photoPickProblem(file);
    if (problem) { setError(problem); return; }
    void run('photo', async () => {
      const avatar = await uploadPhoto(file, 'echat/avatars', { onProgress: setProgress });
      await updateCurrentUser({ avatar }); // the account and its Firebase copy, like Edit profile
    }, 'Profile photo changed.').finally(() => setProgress(0));
  };
  const save = () => {
    if (!name.trim()) { setError('Please enter your name.'); return; }
    void run('profile', () => updateCurrentUser({ name: name.trim(), bio: bio.trim() }), 'Saved.');
  };
  const joined = user.createdAt ? new Date(user.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  return (
    <Panel title="Account" onBack={onBack} testId="settings-account">
      <div className="flex flex-col items-center px-4 pt-6">
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy === 'photo'} className="relative rounded-full" aria-label="Change profile photo">
          <UserAvatar src={user.avatar} name={user.name} size={112} />
          <span className="absolute bottom-1 right-1 grid h-9 w-9 place-items-center rounded-full bg-[#0B5C3F] text-white ring-4 ring-white">{busy === 'photo' ? <Loader2 size={18} className="animate-spin" /> : <Camera size={18} />}</span>
        </button>
        {busy === 'photo' && <p className="mt-2 text-sm text-[#65676B]">Uploading… {progress}%</p>}
        <input ref={fileRef} type="file" accept={PHOTO_ACCEPT} className="hidden" onChange={event => { pickPhoto(event.target.files?.[0]); event.target.value = ''; }} />
      </div>
      <Problem text={error} /><Saved text={saved} />
      <div className="space-y-4 px-4 pt-4">
        <label className="block"><span className="text-[13px] font-semibold text-[#65676B]">Name</span>
          <input value={name} onChange={event => setName(event.target.value)} maxLength={80} data-testid="account-name" className="mt-1 h-12 w-full rounded-md border border-[#DADDE1] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
        </label>
        <label className="block"><span className="text-[13px] font-semibold text-[#65676B]">About</span>
          <textarea value={bio} onChange={event => setBio(event.target.value)} maxLength={500} rows={3} data-testid="account-about" placeholder="A few words about you" className="mt-1 w-full resize-none rounded-md border border-[#DADDE1] px-3 py-2 text-[16px] outline-none focus:border-[#0B5C3F]" />
        </label>
        <button type="button" onClick={save} disabled={!changed || busy === 'profile'} data-testid="account-save" className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[16px] font-bold text-white hover:bg-[#094A33] disabled:opacity-50">{busy === 'profile' ? <><Loader2 size={18} className="animate-spin" />Saving…</> : 'Save'}</button>
      </div>
      <Heading>Account information</Heading>
      <Row icon={Phone} title="Phone number" text={user.phoneNumber || 'Not added. Log in with your phone number to add one.'} />
      {user.email && !/@echat\.local$/.test(user.email) && <Row icon={UserIcon} title="Email" text={user.email} />}
      {joined && <Row icon={Info} title="On Echat since" text={joined} />}
      <Row icon={KeyRound} title="Account ID" text={user.id} />
      <Note>Your email and phone number are only shown to you. Who can see your photo and About is set in Privacy.</Note>
    </Panel>
  );
};

/* ------------------------------------------------------------------ B. Privacy */

const TIMERS = [{ id: '0', label: 'Off' }, { id: String(24 * 3600), label: '24 hours' }, { id: String(7 * 24 * 3600), label: '7 days' }, { id: String(90 * 24 * 3600), label: '90 days' }];

/**
 * Who can see / do something: Everyone, My contacts, My contacts except…, Nobody. Saved on the account as
 * public / friends (+ the people left out) / only_me; the server enforces it everywhere (profiles, chats,
 * live updates, groups, calls). "My contacts" = people who are friends with you on Echat.
 */
type WhoSetting = 'lastSeen' | 'photo' | 'about' | 'groups' | 'calls' | 'messages';
type ExceptSetting = 'lastSeen' | 'photo' | 'about' | 'groups' | 'calls';
type WhoValue = PrivacyChoice | 'friends_except';

/** Loads Settings > Privacy once per page and saves one choice at a time (the server's answer is shown). */
function usePrivacy() {
  const { user, updateUser } = useAuth();
  const [view, setView] = useState<SecurityView | null>(null);
  const [loadError, setLoadError] = useState('');
  const saver = useSaver();
  const load = useCallback(() => { setLoadError(''); api.getSecurity().then(setView).catch(err => setLoadError(errorText(err, 'Could not load your privacy settings.'))); }, []);
  useEffect(load, [load]);
  const save = (setting: string, value: string, except?: string[]) => saver.run(setting, async () => {
    const result = await api.securityCall<{ privacy: SecurityView['privacy']; privacySettings: Record<string, unknown> }>('/privacy', 'PATCH', { setting, value, ...(except ? { except } : {}) });
    setView(current => current ? { ...current, privacy: result.privacy } : current);
    if (user) updateUser({ ...user, privacySettings: result.privacySettings });
  });
  return { view, setView, loadError, load, save, ...saver };
}
type PrivacyState = ReturnType<typeof usePrivacy>;

const Loading: React.FC<{ state: PrivacyState }> = ({ state }) => (
  <p className="py-10 text-center text-sm text-[#65676B]">{state.loadError ? <>{state.loadError} <button type="button" onClick={state.load} className="font-semibold text-[#0B5C3F] underline">Try again</button></> : <span className="inline-flex items-center gap-2"><Loader2 size={16} className="animate-spin" />Loading…</span>}</p>
);

/** Choose the people left out ("My contacts except…"): my contacts, search, tick, save. */
const ExceptPicker: React.FC<{ title: string; initial: string[]; onSave: (ids: string[]) => Promise<void>; onClose: () => void }> = ({ title, initial, onSave, onClose }) => {
  const [contacts, setContacts] = useState<StatusContact[] | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    loadStatusPrivacy(controller.signal).then(data => setContacts(data.contacts)).catch(err => { if (!controller.signal.aborted) setProblem(friendlyError(err, 'Could not load your contacts. Please try again.')); });
    return () => controller.abort();
  }, []);
  if (!contacts) return <StatusScreen title={title} onBack={onClose} testId="privacy-except-loading"><p role={problem ? 'alert' : undefined} className="px-6 py-12 text-center text-[14px] text-[#65676B]">{problem || 'Loading…'}</p></StatusScreen>;
  return <ContactPicker title={title} hint="These contacts won't be included. Everyone else in My contacts is." contacts={contacts} initial={initial} requireOne onSave={onSave} onClose={onClose} />;
};

const WhoRow: React.FC<{ state: PrivacyState; setting: WhoSetting; title: string; icon?: React.ElementType; testId: string; noExcept?: boolean; pickerTitle?: string }> = ({ state, setting, title, icon, testId, noExcept, pickerTitle }) => {
  const [picking, setPicking] = useState(false);
  const privacy = state.view?.privacy;
  const choice = ((privacy as Record<string, unknown> | undefined)?.[setting] || 'public') as PrivacyChoice;
  const except = noExcept ? [] : (privacy?.except?.[setting as ExceptSetting] || []);
  const value: WhoValue = choice === 'friends' && except.length ? 'friends_except' : choice;
  const options: { id: WhoValue; label: string }[] = [
    { id: 'public', label: 'Everyone' }, { id: 'friends', label: 'My contacts' },
    ...(noExcept ? [] : [{ id: 'friends_except' as WhoValue, label: except.length ? `My contacts except ${except.length}` : 'My contacts except…' }]),
    { id: 'only_me', label: 'Nobody' },
  ];
  const pick = (next: WhoValue) => {
    if (next === 'friends_except') { setPicking(true); return; }
    void state.save(setting, next, next === 'friends' && !noExcept ? [] : undefined);
  };
  return <>
    <ChoiceRow testId={testId} icon={icon} title={title} value={value} options={options} onPick={pick} busy={state.busy === setting} />
    {value === 'friends_except' && <button type="button" onClick={() => setPicking(true)} data-testid={`${testId}-edit-except`} className="mb-1 ml-[60px] text-[14px] font-semibold text-[#0B5C3F]">Change who is left out</button>}
    {picking && <ExceptPicker title={pickerTitle || `${title}: leave out`} initial={except} onClose={() => setPicking(false)}
      onSave={async ids => { if (!(await state.save(setting, 'friends', ids))) throw new Error(state.error || 'Could not save. Please try again.'); }} />}
  </>;
};

const PrivacyPage: React.FC<{ onBack: () => void; onSecurity: () => void; onOpen: (page: HubPage) => void }> = ({ onBack, onSecurity, onOpen }) => {
  const state = usePrivacy();
  const { view, busy, error, run, save, setView } = state;
  const [blocked, setBlocked] = useState<{ id: string; name: string; avatar: string }[] | null>(null);
  const [showBlocked, setShowBlocked] = useState(false);
  const [statusScreen, setStatusScreen] = useState(false);
  const [effectsHelp, setEffectsHelp] = useState(false);
  const effectsArticle = helpArticle('camera-effects');
  useEffect(() => { if (showBlocked && !blocked) api.securityCall<{ blocked: { id: string; name: string; avatar: string }[] }>('/blocked', 'GET').then(result => setBlocked(result.blocked)).catch(() => setBlocked([])); }, [showBlocked, blocked]);

  const privacy = (view?.privacy || {}) as Record<string, string>;
  const setTimer = (value: string) => void run('timer', async () => setView(await api.advancedSetting('defaultTimer', Number(value))));
  const unblock = (id: string) => void run(`unblock-${id}`, async () => { await api.setBlocked(id, false); setBlocked(list => (list || []).filter(item => item.id !== id)); setView(current => current ? { ...current, blockedCount: Math.max(0, current.blockedCount - 1) } : current); });

  if (effectsHelp && effectsArticle) return <ArticlePage article={effectsArticle} onBack={() => setEffectsHelp(false)} />;
  return (
    <Panel title="Privacy" onBack={onBack} testId="settings-privacy">
      {!view ? <Loading state={state} /> : <>
        <Row icon={ShieldCheck} title="Privacy checkup" text="Go through your privacy choices step by step" onClick={() => onOpen('privacy-checkup')} testId="privacy-open-checkup" />
        <Problem text={error} />
        <Heading>Who can see my personal info</Heading>
        <WhoRow state={state} setting="lastSeen" title="Last seen and online" testId="privacy-lastSeen" />
        <WhoRow state={state} setting="photo" title="Profile picture" testId="privacy-photo" />
        <WhoRow state={state} setting="about" title="About" testId="privacy-about" />
        <ChoiceRow testId="privacy-status" title="Status" value={(privacy.status || 'friends') as 'friends' | 'only_me'} options={[{ id: 'friends', label: 'My contacts' }, { id: 'only_me', label: 'Only me' }]} onPick={value => void save('status', value)} busy={busy === 'status'} />
        <button type="button" onClick={() => setStatusScreen(true)} data-testid="privacy-status-audience" className="mb-1 ml-4 text-[14px] font-semibold text-[#0B5C3F]">Status audience: except, only share with, close friends</button>
        <Note>If you don't share your last seen, you can't see other people's either. Status choices apply to new statuses.</Note>
        <Heading>Who can contact me</Heading>
        <WhoRow state={state} setting="groups" title="Groups" testId="privacy-groups" pickerTitle="Groups: who can't add me" />
        <Note>Who can add you to groups. People who can't add you are told "their privacy settings".</Note>
        <Row icon={Phone} title="Calls" text={whoText(view, 'calls')} onClick={() => onOpen('privacy-calls')} testId="privacy-open-calls" />
        <Row icon={UserX} title="Blocked contacts" text={view.blockedCount ? `${view.blockedCount} blocked` : 'None'} onClick={() => setShowBlocked(open => !open)} testId="privacy-blocked" right={<ChevronDown size={18} className={`text-[#8A8D91] transition ${showBlocked ? 'rotate-180' : ''}`} />} />
        {showBlocked && (blocked === null ? <p className="px-4 py-2 text-sm text-[#65676B]">Loading…</p> : blocked.length === 0 ? <Note>You haven't blocked anyone. Block someone from their chat's menu.</Note> : (
          <ul className="mx-4 mb-2 divide-y divide-[#E4E6EB] rounded-lg border border-[#DADDE1]">
            {blocked.map(person => (
              <li key={person.id} className="flex items-center gap-3 px-3 py-2">
                <UserAvatar src={person.avatar} name={person.name} size={36} />
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{person.name}</span>
                <button type="button" onClick={() => unblock(person.id)} disabled={busy === `unblock-${person.id}`} className="rounded-md bg-[#E4E6EB] px-3 py-1.5 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-60">{busy === `unblock-${person.id}` ? 'Unblocking…' : 'Unblock'}</button>
              </li>
            ))}
          </ul>
        ))}
        <Heading>Messages</Heading>
        <ChoiceRow testId="privacy-timer" icon={MessagesSquare} title="Disappearing messages" value={String(view.advanced?.defaultTimer || 0)} options={TIMERS} onPick={setTimer} busy={busy === 'timer'} />
        <Note>The timer for new chats you start. Change it for one chat from that chat's menu.</Note>
        <SwitchRow title="Read receipts" text="Blue ticks. If you turn them off, you won't see other people's either." on={privacy.readReceipts !== 'off'} onChange={on => void save('readReceipts', on ? 'on' : 'off')} busy={busy === 'readReceipts'} testId="privacy-readReceipts" />
        <Heading>Camera</Heading>
        <SwitchRow icon={Camera} title="Allow camera effects" text="Background blur, touch-up, low light and filters in video calls. Done on your phone." on={privacy.cameraEffects !== 'off'} onChange={on => void save('cameraEffects', on ? 'on' : 'off')} busy={busy === 'cameraEffects'} testId="privacy-camera-effects" />
        <button type="button" onClick={() => setEffectsHelp(true)} data-testid="privacy-camera-effects-help" className="mb-2 ml-[60px] text-[14px] font-semibold text-[#0B5C3F]">About camera effects</button>
        <Heading>More protection</Heading>
        <Row icon={Lock} title="App lock" text={lockIsOn(view.appLock) ? `On${view.appLock?.fingerprint ? ' · fingerprint or face' : ' · PIN'}` : view.appLock ? 'Off. Your PIN protects Locked chats.' : 'Off. Lock Echat with a PIN, fingerprint or face.'} onClick={() => onOpen('app-lock')} testId="privacy-chat-lock" />
        <Row icon={Shield} title="Advanced" text="Who can message me, screenshots in chats" onClick={() => onOpen('privacy-advanced')} testId="privacy-open-advanced" />
      </>}
      {statusScreen && <StatusPrivacyScreen onClose={() => setStatusScreen(false)} />}
    </Panel>
  );
};

function whoText(view: SecurityView | null, setting: WhoSetting): string {
  const privacy = view?.privacy as (SecurityView['privacy'] & Record<string, unknown>) | undefined;
  const choice = (privacy?.[setting] || 'public') as PrivacyChoice;
  const except = setting === 'messages' ? [] : (privacy?.except?.[setting as ExceptSetting] || []);
  return choice === 'public' ? 'Everyone' : choice === 'only_me' ? 'Nobody' : except.length ? `My contacts except ${except.length}` : 'My contacts';
}

/** Privacy > Calls: who can call me (the server and Firestore refuse everyone else), Silence unknown callers. */
const CallsPrivacyPage: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const state = usePrivacy();
  const [reading, setReading] = useState(false);
  const silence = (state.view?.privacy as Record<string, string> | undefined)?.silenceUnknown === 'on';
  const article = helpArticle('silence-unknown-callers');
  if (reading && article) return <ArticlePage article={article} onBack={() => setReading(false)} />;
  return (
    <Panel title="Calls" onBack={onBack} testId="settings-privacy-calls">
      {!state.view ? <Loading state={state} /> : <>
        <Problem text={state.error} />
        <div className="mx-4 mt-4 flex flex-col items-center rounded-2xl bg-[#E7F1EC] px-4 py-5 text-center">
          <span className="grid h-14 w-14 place-items-center rounded-full bg-white text-[#0B5C3F]"><PhoneOff size={26} /></span>
          <p className="mt-2 text-[17px] font-bold text-[#1A1A1A]">Silence unknown callers</p>
          <p className="text-[14px] text-[#4B4F56]">Calls from people who aren't your contacts won't ring.</p>
        </div>
        <SwitchRow icon={PhoneOff} title="Silence unknown callers" text={silence ? 'On. They still show in Calls, with a quiet notification.' : 'Off. Every allowed call rings.'} on={silence} onChange={on => void state.save('silenceUnknown', on ? 'on' : 'off')} busy={state.busy === 'silenceUnknown'} testId="privacy-silence-unknown" />
        <button type="button" onClick={() => setReading(true)} data-testid="privacy-silence-help" className="mb-2 ml-[60px] text-[14px] font-semibold text-[#0B5C3F]">How Silence unknown callers works</button>
        <Heading>Who can call me</Heading>
        <WhoRow state={state} setting="calls" title="Who can call me" icon={Phone} testId="privacy-calls" pickerTitle="Calls: who can't call me" />
        <Note>People who can't call you are told the call can't go through. They can still message you if your message settings allow it.</Note>
      </>}
    </Panel>
  );
};

/** Privacy > Advanced: who can message me, and the screenshot protection that lives in Security. */
const AdvancedPrivacyPage: React.FC<{ onBack: () => void; onSecurity: () => void }> = ({ onBack, onSecurity }) => {
  const state = usePrivacy();
  return (
    <Panel title="Advanced privacy" onBack={onBack} testId="settings-privacy-advanced">
      {!state.view ? <Loading state={state} /> : <>
        <Problem text={state.error} />
        <Heading>Messages</Heading>
        <WhoRow state={state} setting="messages" title="Who can message me" icon={MessagesSquare} testId="privacy-messages" noExcept />
        <Note>People you don't allow can't start a new chat with you. Chats you already have stay.</Note>
        <Heading>Screenshots</Heading>
        <Row icon={Shield} title="Block screenshots in chats" text={state.view.advanced?.chatScreenshotBlock ? 'On (in the Echat Android app)' : 'Off'} onClick={onSecurity} testId="privacy-screenshots" />
      </>}
    </Panel>
  );
};

/**
 * Privacy > App lock (Echat Chat): a 4-digit PIN (hashed on this phone, saved on the account), App lock on / off,
 * unlock with fingerprint or face where the phone really has it (Android's own prompt in the Echat app, the
 * browser's passkey prompt elsewhere), and when to lock. Changes need the current PIN.
 */
const AppLockPage: React.FC<{ uid: string; name: string; onBack: () => void }> = ({ uid, name, onBack }) => {
  const [view, setView] = useState<SecurityView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [bioReady, setBioReady] = useState<boolean | null>(null);
  const [bioWords, setBioWords] = useState('fingerprint or face');
  const { busy, error, saved, run, setError, setSaved } = useSaver();
  const load = useCallback(() => { setLoadError(''); api.getSecurity().then(setView).catch(err => setLoadError(errorText(err, 'Could not load App lock.'))); }, []);
  useEffect(load, [load]);
  useEffect(() => {
    void biometricAvailable().then(setBioReady);
    void biometricKinds().then(kinds => setBioWords(kinds.face && !kinds.fingerprint ? 'face' : kinds.fingerprint && !kinds.face ? 'fingerprint' : 'fingerprint or face'));
  }, []);
  const lock = view?.appLock || null;
  const on = lockIsOn(lock);
  const digits = (value: string) => value.replace(/\D/g, '').slice(0, 4);
  const apply = (next: SecurityView) => { setView(next); saveLockConfig(uid, next.appLock || null); };
  const currentHash = async () => (lock ? hashPin(current, lock.pinSalt) : undefined);
  const needPin = !lock || current.length === 4;
  const change = (key: string, body: Record<string, unknown>, done: string) => {
    if (!needPin) { setError('Type your current PIN first.'); return; }
    void run(key, async () => apply(await api.securityCall<SecurityView>('/app-lock', 'PATCH', { currentHash: await currentHash(), ...body })), done);
  };
  const createPin = () => {
    if (!validPin(pin)) { setError('Your PIN must be 4 digits.'); return; }
    if (pin !== pin2) { setError('The PINs are not the same.'); return; }
    void run('pin', async () => {
      const salt = newSalt();
      apply(await api.securityCall<SecurityView>('/app-lock', 'PATCH', { currentHash: await currentHash(), pinSalt: salt, pinHash: await hashPin(pin, salt), ...(lock ? {} : { enabled: true, autoLockSeconds: 60 }) }));
      setPin(''); setPin2(''); setCurrent('');
    }, lock ? 'PIN changed.' : 'App lock is on. Echat asks for your PIN when it opens.');
  };
  const toggleBio = (next: boolean) => {
    if (!needPin) { setError('Type your current PIN first.'); return; }
    void run('bio', async () => {
      if (next) { try { await registerBiometric(uid, name); } catch { throw new Error(`Your ${bioWords} was not confirmed. Try again, or keep using your PIN.`); } }
      else forgetBiometric(uid);
      apply(await api.securityCall<SecurityView>('/app-lock', 'PATCH', { currentHash: await currentHash(), fingerprint: next }));
    }, next ? `Unlock with ${bioWords} is on.` : `Unlock with ${bioWords} is off. Your PIN still unlocks Echat.`);
  };
  const removePin = async () => {
    if (!needPin) { setError('Type your current PIN first.'); return; }
    if (!(await echatConfirm({ title: 'Remove your PIN?', message: 'App lock, Locked chats and the PIN for Live & Payments turn off.', confirmLabel: 'Remove PIN', danger: true }))) return;
    void run('remove', async () => { apply(await api.securityCall<SecurityView>('/app-lock', 'PATCH', { currentHash: await currentHash(), off: true })); forgetBiometric(uid); setCurrent(''); }, 'PIN removed. App lock is off.');
  };
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(''), 3000); return () => window.clearTimeout(timer); }, [saved, setSaved]);
  const after = lock?.autoLockSeconds ?? 60;
  const field = 'h-12 w-full rounded-md border border-[#DADDE1] px-3 text-center text-[20px] tracking-[0.6em] outline-none focus:border-[#0B5C3F]';

  return (
    <Panel title="App lock" onBack={onBack} testId="settings-app-lock">
      {!view ? <p className="py-10 text-center text-sm text-[#65676B]">{loadError ? <>{loadError} <button type="button" onClick={load} className="font-semibold text-[#0B5C3F] underline">Try again</button></> : <span className="inline-flex items-center gap-2"><Loader2 size={16} className="animate-spin" />Loading…</span>}</p> : <>
        <div className="mx-4 mt-4 flex flex-col items-center rounded-2xl bg-[#E7F1EC] px-4 py-5 text-center">
          <img src={CHAT_LOGO_LARGE} alt="" width={56} height={56} className="h-14 w-14 rounded-[14px]" />
          <p className="mt-2 text-[17px] font-bold text-[#1A1A1A]">{on ? 'Echat is locked when you leave it' : 'Lock Echat'}</p>
          <p className="text-[14px] text-[#4B4F56]">Unlock with your PIN{bioReady ? ` or ${bioWords}` : ''}.</p>
        </div>
        <Problem text={error} /><Saved text={saved} />
        {!lock ? <>
          <Heading>Create a PIN</Heading>
          <Note>4 digits. You use it to unlock Echat, and when your {bioWords} can't be used.</Note>
          <div className="space-y-3 px-4">
            <input type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={event => setPin(digits(event.target.value))} placeholder="PIN" aria-label="New PIN" data-testid="app-lock-new-pin" className={field} />
            <input type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={event => setPin2(digits(event.target.value))} placeholder="PIN again" aria-label="Type the PIN again" data-testid="app-lock-new-pin-again" className={field} />
            <button type="button" onClick={createPin} disabled={busy === 'pin' || pin.length !== 4 || pin2.length !== 4} data-testid="app-lock-save-pin" className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[16px] font-bold text-white disabled:opacity-50">{busy === 'pin' ? <><Loader2 size={18} className="animate-spin" />Saving…</> : 'Turn on App lock'}</button>
          </div>
        </> : <>
          <Heading>Your PIN</Heading>
          <Note>Type your current PIN to change App lock.</Note>
          <div className="px-4"><input type="password" inputMode="numeric" autoComplete="current-password" value={current} onChange={event => setCurrent(digits(event.target.value))} placeholder="Current PIN" aria-label="Current PIN" data-testid="app-lock-current" className={field} /></div>
          <SwitchRow icon={Lock} title="App lock" text={on ? 'On. Echat asks to unlock when you open it.' : 'Off. Your PIN still protects Locked chats.'} on={on} onChange={next => change('enabled', { enabled: next }, next ? 'App lock is on.' : 'App lock is off.')} busy={busy === 'enabled'} testId="app-lock-enabled" />
          {bioReady ? (
            <SwitchRow icon={Fingerprint} title={`Unlock with ${bioWords}`} text={lock.fingerprint && !hasDeviceBiometric(uid) ? 'On for your account. On this phone, turn it off and on again to set it up here.' : inAndroidApp() ? 'Uses your phone\'s own fingerprint or face lock.' : 'Uses your device\'s own lock (for example Face ID or Windows Hello) where the browser supports it.'} on={Boolean(lock.fingerprint && hasDeviceBiometric(uid))} onChange={toggleBio} busy={busy === 'bio'} testId="app-lock-biometric" />
          ) : bioReady === false ? <Note>This phone has no fingerprint or face unlock that Echat can use here, so your PIN unlocks Echat.</Note> : null}
          <Heading>Lock Echat</Heading>
          <div role="radiogroup" aria-label="Lock Echat" data-testid="app-lock-after">
            {LOCK_AFTER.map(item => (
              <button key={item.seconds} type="button" role="radio" aria-checked={after === item.seconds} data-choice={item.seconds} disabled={Boolean(busy)} onClick={() => change(`after-${item.seconds}`, { autoLockSeconds: item.seconds }, 'Saved.')}
                className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[15px] hover:bg-[#F0F2F5] disabled:opacity-60">
                <span className={`grid h-5 w-5 place-items-center rounded-full border-2 ${after === item.seconds ? 'border-[#0B5C3F]' : 'border-[#8A8D91]'}`}>{after === item.seconds && <span className="h-2.5 w-2.5 rounded-full bg-[#0B5C3F]" />}</span>{item.label}
              </button>
            ))}
          </div>
          {!LOCK_AFTER.some(item => item.seconds === after) && <Note>{after < 0 ? 'Now: only when Echat is opened (set in Echat settings). Choose one above to change it.' : `Now: after ${Math.round(after / 60)} minutes. Choose one above to change it.`}</Note>}
          <Note>Leaving for the camera, a photo or file picker, or the {bioWords} check doesn't lock Echat.</Note>
          <Heading>Change PIN</Heading>
          <div className="space-y-3 px-4">
            <input type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={event => setPin(digits(event.target.value))} placeholder="New PIN" aria-label="New PIN" data-testid="app-lock-new-pin" className={field} />
            <input type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={event => setPin2(digits(event.target.value))} placeholder="New PIN again" aria-label="Type the new PIN again" data-testid="app-lock-new-pin-again" className={field} />
            <button type="button" onClick={() => { if (!needPin) { setError('Type your current PIN first.'); return; } createPin(); }} disabled={busy === 'pin' || pin.length !== 4 || pin2.length !== 4} data-testid="app-lock-save-pin" className="h-12 w-full rounded-md bg-[#0B5C3F] text-[16px] font-bold text-white disabled:opacity-50">{busy === 'pin' ? 'Saving…' : 'Change PIN'}</button>
          </div>
          <div className="px-4 pb-8 pt-5"><button type="button" onClick={() => void removePin()} disabled={Boolean(busy)} data-testid="app-lock-remove" className="h-12 w-full rounded-md border border-[#F3C5C0] text-[16px] font-semibold text-[#C62828] hover:bg-[#FDECEA] disabled:opacity-60">Remove PIN</button></div>
        </>}
      </>}
    </Panel>
  );
};

const Step: React.FC<{ n: number; title: string; text: string; children: React.ReactNode; testId: string }> = ({ n, title, text, children, testId }) => (
  <section className="mx-3 mt-3 overflow-hidden rounded-xl border border-[#DADDE1]" data-testid={testId}>
    <div className="flex items-start gap-3 bg-[#E7F1EC] px-4 py-3">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-[14px] font-bold text-white">{n}</span>
      <span><span className="block text-[16px] font-bold text-[#1A1A1A]">{title}</span><span className="block text-[13px] text-[#4B4F56]">{text}</span></span>
    </div>
    <div className="py-1">{children}</div>
  </section>
);

/** Privacy checkup: the real settings, in three steps. */
const PrivacyCheckupPage: React.FC<{ onBack: () => void; onSecurity: () => void; onOpen: (page: HubPage) => void }> = ({ onBack, onSecurity, onOpen }) => {
  const state = usePrivacy();
  const { view } = state;
  return (
    <Panel title="Privacy checkup" onBack={onBack} testId="settings-privacy-checkup">
      {!view ? <Loading state={state} /> : <>
        <Problem text={state.error} />
        <Step n={1} title="Choose who can contact you" text="Limit who can call you, add you to groups and message you." testId="checkup-contact">
          <WhoRow state={state} setting="calls" title="Calls" icon={Phone} testId="checkup-calls" pickerTitle="Calls: who can't call me" />
          <SwitchRow icon={PhoneOff} title="Silence unknown callers" on={(view.privacy as Record<string, string>).silenceUnknown === 'on'} onChange={on => void state.save('silenceUnknown', on ? 'on' : 'off')} busy={state.busy === 'silenceUnknown'} testId="checkup-silence-unknown" />
          <WhoRow state={state} setting="groups" title="Groups" icon={MessagesSquare} testId="checkup-groups" pickerTitle="Groups: who can't add me" />
          <WhoRow state={state} setting="messages" title="Messages" icon={MessageSquareText} testId="checkup-messages" noExcept />
          <Row icon={UserX} title="Blocked contacts" text={view.blockedCount ? `${view.blockedCount} blocked` : 'None'} onClick={() => onOpen('privacy')} />
        </Step>
        <Step n={2} title="Control your personal information" text="Choose who sees your last seen, photo, About and status." testId="checkup-info">
          <WhoRow state={state} setting="lastSeen" title="Last seen and online" testId="checkup-lastSeen" />
          <WhoRow state={state} setting="photo" title="Profile picture" testId="checkup-photo" />
          <WhoRow state={state} setting="about" title="About" testId="checkup-about" />
          <ChoiceRow testId="checkup-status" title="Status" value={((view.privacy as Record<string, string>).status || 'friends') as 'friends' | 'only_me'} options={[{ id: 'friends', label: 'My contacts' }, { id: 'only_me', label: 'Only me' }]} onPick={value => void state.save('status', value)} busy={state.busy === 'status'} />
        </Step>
        <Step n={3} title="Add more privacy to your chats" text="Disappearing messages, read receipts and locks." testId="checkup-chats">
          <ChoiceRow testId="checkup-timer" icon={MessagesSquare} title="Disappearing messages" value={String(view.advanced?.defaultTimer || 0)} options={TIMERS} onPick={value => void state.run('timer', async () => state.setView(await api.advancedSetting('defaultTimer', Number(value))))} busy={state.busy === 'timer'} />
          <SwitchRow title="Read receipts" on={(view.privacy as Record<string, string>).readReceipts !== 'off'} onChange={on => void state.save('readReceipts', on ? 'on' : 'off')} busy={state.busy === 'readReceipts'} testId="checkup-readReceipts" />
          <Row icon={Lock} title="App lock" text={lockIsOn(view.appLock) ? 'On' : 'Off'} onClick={() => onOpen('app-lock')} testId="checkup-app-lock" />
        </Step>
        <p className="px-4 pb-8 pt-4 text-center text-[13px] text-[#65676B]">Every change is saved at once on your account.</p>
      </>}
    </Panel>
  );
};

/* ------------------------------------------------------------------ C. Chats + backup */

/** Export chat from Settings: choose a chat or group first. */
const ExportPicker: React.FC<{ uid: string; name: string; onClose: () => void }> = ({ uid, name, onClose }) => {
  const [rows, setRows] = useState<{ kind: 'chat' | 'group'; id: string; name: string; avatar?: string }[] | null>(null);
  const [problem, setProblem] = useState('');
  const [target, setTarget] = useState<{ kind: 'chat' | 'group'; id: string; name: string } | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([api.getDmConversations(uid, { includeSelf: true }), api.getChatGroups().catch(() => [])])
      .then(([chats, groups]) => { if (alive) setRows([...chats.map(row => ({ kind: 'chat' as const, id: row.user.id, name: row.user.id === uid ? 'You (Message yourself)' : row.user.name, avatar: row.user.avatar })), ...groups.map(row => ({ kind: 'group' as const, id: row.group.id, name: row.group.name, avatar: row.group.photo || '' }))]); })
      .catch(err => { if (alive) setProblem(errorText(err, 'Could not load your chats.')); });
    return () => { alive = false; };
  }, [uid]);
  return (
    <Panel title="Export chat" onBack={onClose} testId="settings-export-chat">
      <Note>Choose a chat. You get a text file you can save or share.</Note>
      {problem ? <Problem text={problem} /> : !rows ? <p className="flex items-center gap-2 px-4 py-3 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p> : !rows.length ? <Note>You have no chats yet.</Note> : (
        <ul data-testid="export-chat-list">
          {rows.map(row => <li key={`${row.kind}-${row.id}`}><button type="button" onClick={() => setTarget(row)} data-testid="export-chat-pick" data-name={row.name} className="flex min-h-[60px] w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F0F2F5]"><UserAvatar src={row.avatar} name={row.name} size={44} /><span className="min-w-0 flex-1 truncate text-[16px]">{row.name}</span><span className="text-[12px] text-[#8A8D91]">{row.kind === 'group' ? 'Group' : ''}</span></button></li>)}
        </ul>
      )}
      {target && <ExportChatSheet me={{ id: uid, name }} target={target} onClose={() => setTarget(null)} />}
    </Panel>
  );
};

/**
 * Chats: Enter is send; Save to Photos (Echat Android app); Export chat; Archive / Clear / Delete all chats, each
 * with its own clear confirmation (Delete asks twice); backup. Display settings are in Appearance.
 */
const ChatsPage: React.FC<{ uid: string; name: string; onBack: () => void; onBackup: () => void; onAppearance: () => void }> = ({ uid, name, onBack, onBackup, onAppearance }) => {
  const settings = useChatSettings(uid) as ReturnType<typeof useChatSettings> & { saveToPhotos?: boolean };
  const { busy, error, saved, run } = useSaver();
  const [exporting, setExporting] = useState(false);
  const bulk = async (action: 'archive' | 'clear' | 'delete') => {
    const asks = {
      archive: [{ title: 'Archive all chats?', message: 'All your chats and groups move to Archived. No message is deleted, and you can open them from Archived any time.', confirmLabel: 'Archive all', danger: false }],
      clear: [{ title: 'Clear all chats?', message: 'Every message in all your chats and groups is removed for you. The chats stay in your list. Other people keep their messages. This can\'t be undone.', confirmLabel: 'Clear all chats', danger: true }],
      delete: [
        { title: 'Delete all chats?', message: 'All your private chats and their messages are removed from your list, for you only. Groups are cleared, and you stay in them (exit a group from the group). Other people keep their messages.', confirmLabel: 'Continue', danger: true },
        { title: 'Delete all chats for good?', message: 'This can\'t be undone. If you want to keep them, make a backup first (Settings > Chats > Chat backup).', confirmLabel: 'Delete all chats', danger: true },
      ],
    }[action];
    for (const ask of asks) if (!(await echatConfirm(ask))) return;
    void run(`all-${action}`, async () => {
      const result = await api.chatsAll(action);
      window.dispatchEvent(new Event('echat:chats-changed'));
      return result;
    }, action === 'archive' ? 'All chats archived. Find them in Archived.' : action === 'clear' ? 'All chats cleared.' : 'All chats deleted.');
  };
  if (exporting) return <ExportPicker uid={uid} name={name} onClose={() => setExporting(false)} />;
  return (
    <Panel title="Chats" onBack={onBack} testId="settings-chats-page">
      <Problem text={error} /><Saved text={saved} />
      <Heading>Typing</Heading>
      <ChatSettingsSection uid={uid} showMuted={false} showFont={false} showWallpaper={false} />
      <Heading>Display</Heading>
      <Row icon={Palette} title="Theme, font size and wallpaper" text="In Appearance" onClick={onAppearance} testId="chats-open-appearance" />
      {saveToPhotosAvailable() && <>
        <Heading>Media</Heading>
        <SwitchRow icon={ImageDown} title="Save to Photos" text="Photos and videos people send you are saved to your phone's Gallery (Echat album). Never view-once media, and not while Data Saver is on." on={settings.saveToPhotos === true} onChange={on => void run('photos', () => saveChatSettings(uid, { saveToPhotos: on }))} busy={busy === 'photos'} testId="chats-save-to-photos" />
      </>}
      <Heading>Chat history</Heading>
      <Row icon={FileDown} title="Export chat" text="A text file of one chat, to save or share" onClick={() => setExporting(true)} testId="chats-export" />
      <Row icon={Archive} title="Archive all chats" text="Move every chat to Archived. Nothing is deleted." onClick={() => void bulk('archive')} testId="chats-archive-all" right={busy === 'all-archive' ? <Loader2 size={18} className="animate-spin text-[#65676B]" /> : undefined} />
      <Row icon={Eraser} title="Clear all chats" text="Remove every message. The chats stay in your list." onClick={() => void bulk('clear')} testId="chats-clear-all" danger right={busy === 'all-clear' ? <Loader2 size={18} className="animate-spin text-[#65676B]" /> : undefined} />
      <Row icon={Trash2} title="Delete all chats" text="Remove every chat and its messages from your list." onClick={() => void bulk('delete')} testId="chats-delete-all" danger right={busy === 'all-delete' ? <Loader2 size={18} className="animate-spin text-[#65676B]" /> : undefined} />
      <Note>These only change your own chats. Other people keep their messages.</Note>
      <Heading>Chat backup</Heading>
      <Row icon={Database} title="Chat backup and restore" text="Save your chats to a file locked with your password, or open a backup." onClick={onBackup} testId="settings-backup" />
    </Panel>
  );
};

/** Appearance: theme (light / dark / phone setting), font size and wallpaper for all chats. Saved on the account. */
const AppearancePage: React.FC<{ uid: string; onBack: () => void }> = ({ uid, onBack }) => (
  <Panel title="Appearance" onBack={onBack} testId="settings-appearance">
    <ChatSettingsSection uid={uid} showTheme showMuted={false} showEnter={false} />
  </Panel>
);

const BackupPage: React.FC<{ user: User; onBack: () => void }> = ({ user, onBack }) => {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [progress, setProgress] = useState(-1);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [openPassword, setOpenPassword] = useState('');
  const [opening, setOpening] = useState(false);
  const [restored, setRestored] = useState<BackupData | null>(null);
  const [reading, setReading] = useState<BackupChat | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const make = async () => {
    const problem = backupPasswordProblem(password, again);
    if (problem) { setError(problem); return; }
    setError(''); setDone(''); setProgress(0);
    try {
      const data = await collectBackup({ id: user.id, name: user.name }, setProgress);
      const name = downloadBackup(await lockBackup(data, password));
      const count = data.chats.reduce((sum, chat) => sum + chat.messages.length, 0);
      setDone(`Saved ${name}: ${data.chats.length} chats, ${count} messages. Keep the password safe: without it the file can't be opened.`);
      setPassword(''); setAgain('');
    } catch (err) { setError(errorText(err, 'Could not make the backup. Please try again.')); }
    finally { setProgress(-1); }
  };
  const open = async () => {
    if (!file) return;
    setOpening(true); setError('');
    try { setRestored(await openBackup(await file.text(), openPassword)); setOpenPassword(''); }
    catch (err) { setError(friendlyError(err, 'Could not open this file.')); }
    finally { setOpening(false); }
  };

  if (reading) return (
    <Panel title={reading.name} onBack={() => setReading(null)} testId="backup-reader">
      <Note>From your backup. Read only.</Note>
      <ul className="space-y-2 px-3 pb-4">
        {reading.messages.map(message => (
          <li key={message.id} className={`max-w-[85%] rounded-lg px-3 py-2 text-[15px] ${message.from === restored?.account.id ? 'ml-auto bg-[#D9F2E3]' : 'bg-[#F0F2F5]'}`}>
            {reading.kind === 'group' && message.from !== restored?.account.id && <p className="text-[12px] font-bold text-[#0B5C3F]">{message.fromName}</p>}
            {message.text && <p className="whitespace-pre-wrap break-words">{message.text.replace(/^\[(VOICE|AUDIO|IMAGE)\]data:\S+/, '[Voice note or photo]')}</p>}
            {message.attachments.map(item => <a key={item.url} href={item.url} target="_blank" rel="noopener noreferrer" className="block truncate text-[13px] font-semibold text-[#0B5C3F] underline">{item.name || 'Attachment'}</a>)}
            <p className="mt-0.5 text-right text-[11px] text-[#65676B]">{new Date(message.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
          </li>
        ))}
      </ul>
    </Panel>
  );

  return (
    <Panel title="Chat backup" onBack={onBack} testId="settings-backup-page">
      <Problem text={error} /><Saved text={done} />
      <Heading>Back up now</Heading>
      <Note>Your chats and groups are saved in one file on this phone, locked with a password you choose. The password never leaves your phone and Echat can't open the file without it. The file keeps every message's text and the links to photos, videos and files.</Note>
      <div className="space-y-3 px-4">
        <input type="password" value={password} onChange={event => setPassword(event.target.value)} placeholder="Backup password (8+ characters)" autoComplete="new-password" data-testid="backup-password" className="h-12 w-full rounded-md border border-[#DADDE1] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
        <input type="password" value={again} onChange={event => setAgain(event.target.value)} placeholder="Type the password again" autoComplete="new-password" data-testid="backup-password-again" className="h-12 w-full rounded-md border border-[#DADDE1] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
        <button type="button" onClick={() => void make()} disabled={progress >= 0} data-testid="backup-make" className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[16px] font-bold text-white hover:bg-[#094A33] disabled:opacity-60">
          {progress >= 0 ? <><Loader2 size={18} className="animate-spin" />Backing up… {progress}%</> : <><Download size={18} />Back up to a file</>}
        </button>
      </div>
      <Heading>Restore chats</Heading>
      <Note>Open a backup file with its password to read the chats in it, on any phone.</Note>
      <div className="space-y-3 px-4">
        <input ref={fileRef} type="file" accept=".echatbackup,application/octet-stream,application/json" className="hidden" data-testid="backup-file" onChange={event => { setFile(event.target.files?.[0] || null); setRestored(null); event.target.value = ''; }} />
        <button type="button" onClick={() => fileRef.current?.click()} className="flex h-12 w-full items-center justify-center gap-2 rounded-md border border-[#DADDE1] text-[16px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]"><Upload size={18} />{file ? file.name : 'Choose a backup file'}</button>
        {file && !restored && <>
          <input type="password" value={openPassword} onChange={event => setOpenPassword(event.target.value)} placeholder="Backup password" autoComplete="current-password" data-testid="backup-open-password" className="h-12 w-full rounded-md border border-[#DADDE1] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
          <button type="button" onClick={() => void open()} disabled={opening || !openPassword} data-testid="backup-open" className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[16px] font-bold text-white disabled:opacity-60">{opening ? <><Loader2 size={18} className="animate-spin" />Opening…</> : 'Open backup'}</button>
        </>}
      </div>
      {restored && <>
        <Note>Backup of {restored.account.name}, made {new Date(restored.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.</Note>
        <ul data-testid="backup-chats">
          {restored.chats.map(chat => <li key={`${chat.kind}-${chat.id}`}><Row icon={chat.kind === 'group' ? MessagesSquare : UserIcon} title={chat.name} text={`${chat.messages.length} messages`} onClick={() => setReading(chat)} /></li>)}
        </ul>
      </>}
    </Panel>
  );
};

/* ------------------------------------------------------------------ Translation (Echat Chat) */

const TranslationPage: React.FC<{ uid: string; onBack: () => void }> = ({ uid, onBack }) => {
  const settings = useChatSettings(uid);
  const state = useTranslateState();
  const { busy, error, run } = useSaver();
  const languages = state?.languages || [];
  const language = settings.translate?.language || state?.target || phoneLanguage();
  const save = (change: { language?: string; auto?: boolean }, key: string) => void run(key, () => saveChatSettings(uid, { translate: change }));
  return (
    <Panel title="Translation" onBack={onBack} testId="settings-translation">
      <Problem text={error} />
      {!state?.enabled ? <>
        <Note>Translation is not available right now. Please try again later.</Note>
      </> : <>
        <Heading>My language</Heading>
        <ChoiceRow testId="translate-language" icon={Languages} title="Translate messages into" value={language}
          options={languages.map(item => ({ id: item.code, label: `${item.name}${item.native !== item.name ? ` (${item.native})` : ''}${item.beta ? ' · beta' : ''}` }))}
          onPick={value => save({ language: value }, 'language')} busy={busy === 'language'} />
        {languages.some(item => item.beta && item.code === language) && <Note>This language is new in translation and may make mistakes. Check important messages with the person.</Note>}
        <SwitchRow title="Translate automatically" text="Messages in other languages show in your language at once. You can always tap Show original." on={Boolean(settings.translate?.auto)} onChange={on => save({ auto: on }, 'auto')} busy={busy === 'auto'} testId="translate-auto" />
        <Note>Without automatic translation, press and hold a message and tap Translate. To translate your own message before sending, type it and tap the translate button next to Send.</Note>
      </>}
      <Heading>Privacy</Heading>
      <Note>When you translate, only the words of that message are sent, through the Echat server, to {(state?.providers || []).map(providerName).join(', then ') || 'a translation service'}{(state?.providers || []).length > 1 ? ' (the next one is used only when the one before is unavailable)' : ''}. Your name, your account and who you chat with are not sent. {state?.providers?.includes('mymemory') ? 'MyMemory is a free public service and may keep the words it translates in its own translation memory, so avoid translating passwords, codes or very private details.' : ''}</Note>
      <Note>Messages are never changed: the other person still sees exactly what they wrote, and only you see your translation. Translations are kept on the Echat server for up to 30 days so the same words are not translated twice, then deleted.</Note>
      <Note>Machine translation can make mistakes, especially with slang and names. Krio is not offered yet because the translation services do not support it reliably.</Note>
    </Panel>
  );
};

/* ------------------------------------------------------------------ D. Notifications */

/**
 * Echat Android app: incoming calls ring full screen (even on the lock screen) when Echat is closed. Android 14+
 * asks people to allow that; this row says whether it is allowed and opens Android's setting.
 */
const FullScreenCallsRow: React.FC = () => {
  const [status, setStatus] = useState<{ allowed: boolean; canAsk: boolean } | null>(null);
  useEffect(() => {
    if (!nativePlugin('EchatCalls')) return;
    const check = () => { void nativeCall<{ allowed: boolean; canAsk: boolean }>('EchatCalls', 'fullScreenStatus').then(setStatus).catch(() => setStatus(null)); };
    check();
    const again = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);
  if (!status) return null;
  return <>
    <Heading>Calls</Heading>
    <Row icon={Phone} title="Full-screen incoming calls" testId="notify-fullscreen-calls"
      text={status.allowed ? 'On. When Echat is closed, calls ring full screen, even on the lock screen.' : 'Off. Calls ring as a notification. Tap to allow full-screen calls.'}
      onClick={status.allowed ? undefined : () => void nativeCall('EchatCalls', 'openFullScreenSettings').catch(() => {})}
      right={status.allowed ? <Check size={20} className="text-[#0B5C3F]" /> : undefined} />
  </>;
};

const NotificationsPage: React.FC<{ uid: string; onBack: () => void }> = ({ uid, onBack }) => {
  const settings = useChatSettings(uid);
  const notify = notifyOf(settings);
  const { busy, error, run } = useSaver();
  const save = (change: Partial<typeof notify>, key: string) => void run(key, () => saveChatSettings(uid, { notify: change }));
  const pickTone = (key: 'messageTone' | 'groupTone', tone: MessageTone) => { playMessageTone(tone); save({ [key]: tone }, key); };
  return (
    <Panel title="Notifications" onBack={onBack} testId="settings-notifications">
      <Problem text={error} />
      <Heading>Messages</Heading>
      <ChoiceRow testId="notify-messageTone" icon={Bell} title="Notification tone" value={notify.messageTone} options={MESSAGE_TONES} onPick={tone => pickTone('messageTone', tone)} busy={busy === 'messageTone'} />
      <Heading>Groups</Heading>
      <ChoiceRow testId="notify-groupTone" icon={MessagesSquare} title="Notification tone" value={notify.groupTone} options={MESSAGE_TONES} onPick={tone => pickTone('groupTone', tone)} busy={busy === 'groupTone'} />
      <Heading>While Echat is open</Heading>
      <SwitchRow title="Vibrate" text="Short buzz for a new message (phones that can vibrate)." on={notify.vibrate} onChange={on => save({ vibrate: on }, 'vibrate')} busy={busy === 'vibrate'} testId="notify-vibrate" />
      <SwitchRow title="Pop-up" text="A banner at the top for a new message from another chat. Locked chats never show the text." on={notify.popup} onChange={on => save({ popup: on }, 'popup')} busy={busy === 'popup'} testId="notify-popup" />
      <Note>Muted chats and groups make no sound, vibration or pop-up.</Note>
      <Heading>When Echat is closed</Heading>
      <div className="px-4"><PushNotificationsCard /></div>
      <FullScreenCallsRow />
      <Heading>Muted conversations</Heading>
      <ChatSettingsSection uid={uid} showMuted />
    </Panel>
  );
};

/* ------------------------------------------------------------------ E. Storage and data */

const StoragePage: React.FC<{ uid: string; onBack: () => void }> = ({ uid, onBack }) => {
  const settings = useChatSettings(uid);
  const auto = autoDownloadOf(settings);
  const [lowData, setLowData] = useLowDataMode();
  const queued = useOutbox(uid);
  const [total, setTotal] = useState<{ usage: number; quota: number } | null>(null);
  const [media, setMedia] = useState<Record<InlineKind, { count: number; bytes: number }> | null>(null);
  const [chats, setChats] = useState(() => savedChatSizes(uid));
  const [pickedChats, setPickedChats] = useState<string[]>([]);
  const [pickedMedia, setPickedMedia] = useState<InlineKind[]>([]);
  const { busy, error, saved, run } = useSaver();
  const names = Object.fromEntries(readCachedConversations(uid).map(row => [row.user.id, row.user.name]));

  const refresh = useCallback(() => {
    setChats(savedChatSizes(uid));
    void inlineMediaSummary().then(setMedia);
    void navigator.storage?.estimate?.().then(result => setTotal({ usage: result.usage || 0, quota: result.quota || 0 })).catch(() => setTotal(null));
  }, [uid]);
  useEffect(refresh, [refresh]);

  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter(value => value !== item) : [...list, item]);
  const clearChats = () => void run('chats', async () => { await clearSavedChats(uid, pickedChats); setPickedChats([]); refresh(); }, 'Cleared from this phone. The chats are still on your account.');
  const clearMedia = () => void run('media', async () => { await clearInlineMediaKinds(pickedMedia); setPickedMedia([]); refresh(); }, 'Cleared from this phone. They load again from Echat when you open them.');
  const setAuto = (network: 'wifi' | 'mobile', kind: 'photos' | 'videos', on: boolean) => void run(`${network}-${kind}`, () => saveChatSettings(uid, { autoDownload: { network, kind, on } }));
  const mediaBytes = (media?.voice.bytes || 0) + (media?.photo.bytes || 0);
  const chatBytes = chats.reduce((sum, item) => sum + item.bytes, 0);

  return (
    <Panel title="Storage and data" onBack={onBack} testId="settings-storage">
      <Problem text={error} /><Saved text={saved} />
      <Heading>Manage storage</Heading>
      <Row icon={HardDrive} title="Used by Echat on this phone" text={total ? `${formatBytes(total.usage)}${total.quota ? ` of ${formatBytes(total.quota)} allowed` : ''}` : 'This browser does not say.'} testId="storage-total" />
      <Row icon={MessagesSquare} title="Saved chats" text={`${chats.length} chats · ${formatBytes(chatBytes)} (for opening without internet)`} />
      <Row icon={Database} title="Voice notes and photos" text={media ? `${media.voice.count} voice notes · ${media.photo.count} photos · ${formatBytes(mediaBytes)}` : 'Counting…'} />
      <Row icon={Upload} title="Waiting to send" text={queued.length ? `${queued.length} messages in the offline queue` : 'Nothing waiting'} />
      <Heading>Clear selected</Heading>
      <Note>Clearing only removes the copy on this phone. Nothing is deleted from your account.</Note>
      <div className="px-4">
        {(['voice', 'photo'] as InlineKind[]).map(kind => (
          <label key={kind} className="flex min-h-11 items-center gap-3 text-[15px]">
            <input type="checkbox" checked={pickedMedia.includes(kind)} onChange={() => setPickedMedia(list => toggle(list, kind))} className="h-5 w-5 accent-[#0B5C3F]" data-testid={`storage-pick-${kind}`} />
            <span className="flex-1">{kind === 'voice' ? 'Voice notes' : 'Camera photos'}</span>
            <span className="text-[13px] text-[#65676B]">{formatBytes(media?.[kind].bytes || 0)}</span>
          </label>
        ))}
        <button type="button" onClick={clearMedia} disabled={!pickedMedia.length || busy === 'media'} data-testid="storage-clear-media" className="mt-1 h-11 w-full rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-50">{busy === 'media' ? 'Clearing…' : 'Clear selected media'}</button>
        {chats.length > 0 && <div className="mt-4">
          {chats.map(item => (
            <label key={item.partnerId} className="flex min-h-11 items-center gap-3 text-[15px]">
              <input type="checkbox" checked={pickedChats.includes(item.partnerId)} onChange={() => setPickedChats(list => toggle(list, item.partnerId))} className="h-5 w-5 accent-[#0B5C3F]" data-testid="storage-pick-chat" />
              <span className="min-w-0 flex-1 truncate">{names[item.partnerId] || 'Chat'}</span>
              <span className="text-[13px] text-[#65676B]">{item.messages} msgs · {formatBytes(item.bytes)}</span>
            </label>
          ))}
          <button type="button" onClick={clearChats} disabled={!pickedChats.length || busy === 'chats'} data-testid="storage-clear-chats" className="mt-1 h-11 w-full rounded-md bg-[#E4E6EB] text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-50">{busy === 'chats' ? 'Clearing…' : 'Clear selected saved chats'}</button>
        </div>}
      </div>
      <Heading>Automatic downloads</Heading>
      <Note>Photos and videos in chats that load by themselves. When it's off, tap a photo or video to download it.</Note>
      <p className="px-4 pt-1 text-[14px] font-bold text-[#1A1A1A]">On Wi-Fi</p>
      <SwitchRow title="Photos" on={auto.wifi.photos} onChange={on => setAuto('wifi', 'photos', on)} busy={busy === 'wifi-photos'} testId="auto-wifi-photos" />
      <SwitchRow title="Videos" on={auto.wifi.videos} onChange={on => setAuto('wifi', 'videos', on)} busy={busy === 'wifi-videos'} testId="auto-wifi-videos" />
      <p className="px-4 pt-1 text-[14px] font-bold text-[#1A1A1A]">On mobile data</p>
      <SwitchRow title="Photos" on={auto.mobile.photos} onChange={on => setAuto('mobile', 'photos', on)} busy={busy === 'mobile-photos'} testId="auto-mobile-photos" />
      <SwitchRow title="Videos" on={auto.mobile.videos} onChange={on => setAuto('mobile', 'videos', on)} busy={busy === 'mobile-videos'} testId="auto-mobile-videos" />
      <Note>Phones that don't say which network they use count as Wi-Fi.</Note>
      <Heading>Data saver</Heading>
      <SwitchRow title="Data Saver (this phone)" text="Nothing downloads by itself, videos don't play by themselves, and photos you send are made smaller." on={lowData} onChange={setLowData} testId="storage-data-saver" />
    </Panel>
  );
};

/* ------------------------------------------------------------------ F. Security */

const SecurityPage: React.FC<{ onBack: () => void; onFull: () => void; onBackup: () => void }> = ({ onBack, onFull, onBackup }) => {
  const [view, setView] = useState<SecurityView | null>(null);
  const [loadError, setLoadError] = useState('');
  const { busy, error, run } = useSaver();
  const load = useCallback(() => { setLoadError(''); api.getSecurity().then(setView).catch(err => setLoadError(errorText(err, 'Could not load your security settings.'))); }, []);
  useEffect(load, [load]);
  const twoStep = view && (view.twoFactor.authenticator || view.twoFactor.email);
  return (
    <Panel title="Security" onBack={onBack} testId="settings-security">
      <Problem text={error} />
      {!view ? <p className="py-10 text-center text-sm text-[#65676B]">{loadError ? <>{loadError} <button type="button" onClick={load} className="font-semibold text-[#0B5C3F] underline">Try again</button></> : <span className="inline-flex items-center gap-2"><Loader2 size={16} className="animate-spin" />Loading…</span>}</p> : <>
        <Row icon={ShieldCheck} title="Two-step verification" text={twoStep ? 'On' : 'Off. Ask for a code when someone logs in on a new device.'} onClick={onFull} testId="security-two-step" />
        <Row icon={Phone} title="Active sessions and devices" text={`${view.sessions.length} logged in. See them and log out any device.`} onClick={onFull} testId="security-sessions" />
        <Row icon={Lock} title="App lock and chat lock" text={view.appLock ? 'PIN is on' : 'Off'} onClick={onFull} />
        <SwitchRow icon={Bell} title="Security notifications" text="Tell me (bell, and email when possible) when my account logs in on a new device." on={view.loginAlerts} onChange={on => void run('alerts', async () => setView(await api.securityCall('', 'PATCH', { loginAlerts: on })))} busy={busy === 'alerts'} testId="security-alerts" />
        <Row icon={Database} title="Encrypted backup" text="A backup file locked with your own password." onClick={onBackup} />
        <Heading>About message security</Heading>
        <Note>Your messages travel to Echat over an encrypted connection (HTTPS) and are stored on Echat's servers. They are not end-to-end encrypted. Backups you make here are locked with your password on your phone.</Note>
      </>}
    </Panel>
  );
};

const FullSecurityPage: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <Panel title="Security and privacy" onBack={onBack} testId="settings-security-full">
    <React.Suspense fallback={<p className="py-10 text-center text-sm text-[#65676B]">Loading…</p>}>
      <div className="px-2"><SecurityPrivacy onBack={onBack} /></div>
    </React.Suspense>
  </Panel>
);

/* ------------------------------------------------------------------ G. Help */

const buildInfo = () => (typeof __ECHAT_BUILD__ !== 'undefined' ? __ECHAT_BUILD__ : { version: '1.0.0', builtAt: '', commit: '' });
const versionText = () => { const build = buildInfo(); return `Version ${build.version}${build.builtAt ? ` · built ${build.builtAt}` : ''}${build.commit ? ` · ${build.commit}` : ''}`; };
const openLegal = (file: 'privacy' | 'terms') => window.open(`/${file}.html`, '_blank', 'noopener');

/** One Help Center article, full screen. */
const ArticlePage: React.FC<{ article: HelpArticle; onBack: () => void }> = ({ article, onBack }) => (
  <Panel title="Help Center" onBack={onBack} testId="help-article">
    <article className="px-4 pb-8 pt-4 text-[#1A1A1A]" data-article={article.id}>
      <h3 className="text-[22px] font-bold leading-tight">{article.title}</h3>
      <p className="mt-1 text-[15px] text-[#65676B]">{article.summary}</p>
      {article.sections.map((section, index) => (
        <section key={index} className="mt-5">
          {section.heading && <h4 className="text-[16px] font-bold text-[#0B5C3F]">{section.heading}</h4>}
          {section.text.map(line => <p key={line} className="mt-1.5 text-[15px] leading-relaxed">{line}</p>)}
        </section>
      ))}
    </article>
  </Panel>
);

/** Help Center list with search (used on Help and feedback). Opens an article. */
const HelpCenterList: React.FC<{ onOpen: (article: HelpArticle) => void }> = ({ onOpen }) => {
  const [query, setQuery] = useState('');
  const found = searchHelp(query);
  return (
    <>
      <div className="px-4 pb-2">
        <label className="flex h-11 items-center gap-2 rounded-full bg-[#F0F2F5] px-4">
          <Search size={17} className="text-[#65676B]" />
          <input value={query} onChange={event => setQuery(event.target.value.slice(0, 60))} placeholder="Search help" aria-label="Search help" data-testid="help-search" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
          {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search"><X size={17} className="text-[#65676B]" /></button>}
        </label>
      </div>
      <div className="mx-4 divide-y divide-[#E4E6EB] rounded-lg border border-[#DADDE1]" data-testid="help-center">
        {found.map(article => (
          <button key={article.id} type="button" onClick={() => onOpen(article)} data-testid="help-article-link" data-article={article.id} className="flex min-h-[56px] w-full items-center gap-3 px-3 py-2 text-left hover:bg-[#F0F2F5]">
            <BookOpen size={19} className="shrink-0 text-[#0B5C3F]" />
            <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold text-[#1A1A1A]">{article.title}</span><span className="block text-[13px] leading-snug text-[#65676B]">{article.summary}</span></span>
            <ChevronRight size={18} className="shrink-0 text-[#8A8D91]" />
          </button>
        ))}
        {!found.length && <p className="px-3 py-4 text-[14px] text-[#65676B]">No articles match. Try other words, or contact support.</p>}
      </div>
    </>
  );
};

/** Send feedback or report a problem: goes to the Echat team (Admin > Reports). */
const FeedbackForm: React.FC = () => {
  const [kind, setKind] = useState<'feedback' | 'problem'>('feedback');
  const [subject, setSubject] = useState('');
  const [details, setDetails] = useState('');
  const { busy, error, saved, run } = useSaver();
  const send = () => void run('report', async () => {
    await api.securityCall('/reports', 'POST', { type: 'A problem with eChat', subject: `${kind === 'feedback' ? 'Feedback' : 'Problem'}: ${subject.trim() || 'Echat Chat'}`.slice(0, 120), details: details.trim() });
    setSubject(''); setDetails('');
  }, 'Thank you. The Echat team got your report.');
  return (
    <>
      <Problem text={error} /><Saved text={saved} />
      <div className="space-y-3 px-4" data-testid="feedback-form">
        <div role="radiogroup" aria-label="What is it?" className="flex gap-2">
          {([['feedback', 'Feedback or idea'], ['problem', 'Something is wrong']] as const).map(([value, label]) => (
            <button key={value} type="button" role="radio" aria-checked={kind === value} onClick={() => setKind(value)} data-choice={value}
              className={`h-10 flex-1 rounded-full border text-[14px] font-semibold ${kind === value ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] text-[#1A1A1A]'}`}>{label}</button>
          ))}
        </div>
        <input value={subject} onChange={event => setSubject(event.target.value)} maxLength={100} placeholder={kind === 'feedback' ? 'Your idea in a few words' : 'What\'s wrong? (short)'} data-testid="problem-subject" className="h-12 w-full rounded-md border border-[#DADDE1] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
        <textarea value={details} onChange={event => setDetails(event.target.value)} maxLength={1500} rows={4} placeholder={kind === 'feedback' ? 'Tell us what would make Echat better for you.' : 'Tell us what happened and what you expected.'} data-testid="problem-details" className="w-full resize-none rounded-md border border-[#DADDE1] px-3 py-2 text-[16px] outline-none focus:border-[#0B5C3F]" />
        <button type="button" onClick={send} disabled={details.trim().length < 5 || busy === 'report'} data-testid="problem-send" className="flex h-12 w-full items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-[16px] font-bold text-white disabled:opacity-50">{kind === 'feedback' ? <MessageSquareText size={18} /> : <Flag size={18} />}{busy === 'report' ? 'Sending…' : 'Send'}</button>
        <p className="text-[12px] text-[#8A8D91]">Your name and account are sent with it so the Echat team can reply.</p>
      </div>
    </>
  );
};

const HelpPage: React.FC<{ onBack: () => void; onSupport: () => void; onAbout: () => void }> = ({ onBack, onSupport, onAbout }) => {
  const [article, setArticle] = useState<HelpArticle | null>(null);
  if (article) return <ArticlePage article={article} onBack={() => setArticle(null)} />;
  return (
    <Panel title="Help and feedback" onBack={onBack} testId="settings-help">
      <Heading>Echat Help Center</Heading>
      <HelpCenterList onOpen={setArticle} />
      <Heading>Get help</Heading>
      <Row icon={HelpCircle} title="Contact support" text="Chat with the Echat team." onClick={onSupport} testId="help-support" />
      <Heading>Send feedback</Heading>
      <FeedbackForm />
      <Heading>Legal</Heading>
      <Row icon={Shield} title="Privacy Policy" onClick={() => openLegal('privacy')} />
      <Row icon={FileText} title="Terms of Service" onClick={() => openLegal('terms')} />
      <Heading>App information</Heading>
      <Row icon={Info} title="Echat Chat" text={versionText()} onClick={onAbout} testId="help-app-info" />
      <p className="px-4 pb-6 pt-2 text-center text-[12px] text-[#8A8D91]">Echat Chat · by EWORLD</p>
    </Panel>
  );
};

const FeedbackPage: React.FC<{ onBack: () => void }> = ({ onBack }) => (
  <Panel title="Send feedback" onBack={onBack} testId="settings-feedback">
    <Note>Ideas, praise or problems: it all goes straight to the Echat team.</Note>
    <FeedbackForm />
  </Panel>
);

/** About Echat: logo, version, Help Center, feedback, legal, open-source licences. */
const AboutPage: React.FC<{ onBack: () => void; onHelp: () => void; onFeedback: () => void; onLicences: () => void }> = ({ onBack, onHelp, onFeedback, onLicences }) => (
  <Panel title="About Echat" onBack={onBack} testId="settings-about">
    <div className="flex flex-col items-center px-4 pb-4 pt-8 text-center">
      <img src={CHAT_LOGO_LARGE} alt="Echat Chat" width={88} height={88} className="h-[88px] w-[88px] rounded-[22px]" />
      <p className="mt-3 text-[20px] font-bold text-[#1A1A1A]">Echat Chat</p>
      <p className="text-[14px] text-[#65676B]" data-testid="about-version">{versionText()}</p>
      <p className="mt-1 text-[13px] text-[#8A8D91]">by EWORLD</p>
    </div>
    <Row icon={BookOpen} title="Help Center" text="Answers about chats, calls, privacy and more" onClick={onHelp} testId="about-help" />
    <Row icon={MessageSquareText} title="Send feedback" text="Tell the Echat team what you think" onClick={onFeedback} testId="about-feedback" />
    <Row icon={FileText} title="Terms of Service" onClick={() => openLegal('terms')} testId="about-terms" />
    <Row icon={Shield} title="Privacy Policy" onClick={() => openLegal('privacy')} testId="about-privacy" />
    <Row icon={ScrollText} title="Open-source licences" text="Software Echat is built with" onClick={onLicences} testId="about-licences" />
    <p className="px-4 pb-6 pt-4 text-center text-[12px] text-[#8A8D91]">© {new Date().getFullYear()} EWORLD · Echat</p>
  </Panel>
);

/** Open-source licences: made from the finished build (licences.json), so it lists what is really in the app. */
const LicencesPage: React.FC<{ onBack: () => void }> = ({ onBack }) => {
  const [list, setList] = useState<{ name: string; version: string; license: string; url: string }[] | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let alive = true;
    fetch('/licences.json', { cache: 'no-cache' })
      .then(response => (response.ok ? response.json() : Promise.reject(new Error('missing'))))
      .then(data => { if (alive) setList(Array.isArray(data?.packages) ? data.packages : []); })
      .catch(() => { if (alive) setProblem(navigator.onLine ? 'The list could not be loaded. Please try again later.' : 'You are offline. Connect to the internet to see the list.'); });
    return () => { alive = false; };
  }, []);
  return (
    <Panel title="Open-source licences" onBack={onBack} testId="settings-licences">
      <Note>Echat Chat is built with these open-source packages. Thank you to everyone who makes them. Tap one to read its licence.</Note>
      {problem ? <Note>{problem}</Note> : !list ? <p className="flex items-center gap-2 px-4 py-3 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p> : (
        <ul className="divide-y divide-[#F0F2F5] pb-6" data-testid="licence-list">
          {list.map(item => (
            <li key={`${item.name}@${item.version}`}>
              <a href={item.url} target="_blank" rel="noopener noreferrer" data-testid="licence-item" className="flex min-h-[52px] items-center gap-3 px-4 py-2 hover:bg-[#F0F2F5]">
                <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{item.name}</span><span className="block text-[13px] text-[#65676B]">{item.version} · {item.license}</span></span>
                <ChevronRight size={18} className="shrink-0 text-[#8A8D91]" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
};

/* ------------------------------------------------------------------ Quick replies */

/** Settings > Quick replies: add, change, delete, search. Saved on the account (every device), usable offline. */
const QuickRepliesPage: React.FC<{ uid: string; onBack: () => void }> = ({ uid, onBack }) => {
  const { items, loaded, pending } = useQuickReplies(uid);
  const [query, setQuery] = useState('');
  const [form, setForm] = useState<{ id?: string; shortcut: string; message: string } | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  useEffect(() => { const refused = takeQuickReplyError(); if (refused) setError(refused); }, [items]);
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(''), 2500); return () => window.clearTimeout(timer); }, [saved]);
  const q = query.trim().toLowerCase();
  const shown = items.filter(item => !q || item.shortcut.includes(q) || item.message.toLowerCase().includes(q));
  const save = () => {
    if (!form) return;
    const result = saveQuickReply(uid, form);
    if (result.error) { setError(result.error); return; }
    setError(''); setForm(null); setSaved(navigator.onLine ? 'Saved' : 'Saved on this phone. It will sync when you are online.');
  };
  const remove = async (item: QuickReply) => {
    if (!(await echatConfirm({ title: `Delete ${item.shortcut}?`, message: 'This quick reply is removed from all your devices.', confirmLabel: 'Delete', danger: true }))) return;
    deleteQuickReply(uid, item.id);
    setSaved('Deleted');
  };
  return (
    <Panel title="Quick replies" onBack={onBack} testId="settings-quick-replies">
      <Note>Save messages you send often. In a chat, tap the quick reply button next to the message box, or type / and the shortcut. The message goes into the box so you can change it before you tap Send. Write {'{{name}}'} to put in the other person's first name.</Note>
      <Problem text={error} /><Saved text={saved} />
      {pending > 0 && <Note>{pending === 1 ? '1 change is' : `${pending} changes are`} waiting to sync. They will be saved when you are online.</Note>}
      {form ? <div className="space-y-2 px-4 py-2" data-testid="quick-reply-form">
        <label className="block text-[13px] font-semibold text-[#0B5C3F]" htmlFor="qr-shortcut">Shortcut</label>
        <input id="qr-shortcut" value={form.shortcut} onChange={event => setForm({ ...form, shortcut: event.target.value.slice(0, 31) })} placeholder="/price" autoCapitalize="none" autoCorrect="off" data-testid="quick-reply-shortcut" className="h-12 w-full rounded-md border border-[#DADDE1] px-3 text-[16px] outline-none focus:border-[#0B5C3F]" />
        <label className="block text-[13px] font-semibold text-[#0B5C3F]" htmlFor="qr-message">Message</label>
        <textarea id="qr-message" value={form.message} onChange={event => setForm({ ...form, message: event.target.value.slice(0, QUICK_MAX_MESSAGE) })} rows={4} placeholder="Hello {{name}}, …" data-testid="quick-reply-message" className="w-full resize-none rounded-md border border-[#DADDE1] px-3 py-2 text-[16px] outline-none focus:border-[#0B5C3F]" />
        <p className="text-right text-[12px] text-[#8A8D91]">{form.message.length}/{QUICK_MAX_MESSAGE}</p>
        <div className="flex gap-2">
          <button type="button" onClick={save} data-testid="quick-reply-save" className="h-11 flex-1 rounded-md bg-[#0B5C3F] text-[15px] font-bold text-white">Save</button>
          <button type="button" onClick={() => { setForm(null); setError(''); }} className="h-11 rounded-md px-4 text-[15px] font-semibold text-[#54656F] hover:bg-[#F0F2F5]">Cancel</button>
        </div>
      </div> : <div className="flex gap-2 px-4 py-2">
        <span className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-md bg-[#F0F2F5] px-3"><Search size={16} className="text-[#65676B]" /><input value={query} onChange={event => setQuery(event.target.value.slice(0, 60))} placeholder="Search quick replies" aria-label="Search quick replies" data-testid="quick-reply-filter" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" /></span>
        <button type="button" onClick={() => { setForm({ shortcut: '/', message: '' }); setError(''); }} data-testid="quick-reply-add" className="flex h-11 items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-[15px] font-bold text-white"><Plus size={18} />Add</button>
      </div>}
      {!loaded && !items.length && <p className="flex items-center gap-2 px-4 py-3 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>}
      {loaded && !items.length && !form && <Note>No quick replies yet. Tap Add to make one.</Note>}
      <ul className="pb-6" data-testid="quick-reply-list">
        {shown.map(item => <li key={item.id} className="flex items-start gap-2 border-b border-[#F0F2F5] px-4 py-3" data-testid="quick-reply-item" data-shortcut={item.shortcut}>
          <span className="min-w-0 flex-1"><span className="block text-[15px] font-bold text-[#0B5C3F]">{item.shortcut}</span><span className="block whitespace-pre-wrap break-words text-[14px] text-[#1A1A1A]">{item.message}</span></span>
          <button type="button" onClick={() => { setForm({ id: item.id, shortcut: item.shortcut, message: item.message }); setError(''); window.scrollTo({ top: 0 }); }} aria-label={`Edit ${item.shortcut}`} data-testid="quick-reply-edit" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><Pencil size={17} /></button>
          <button type="button" onClick={() => void remove(item)} aria-label={`Delete ${item.shortcut}`} data-testid="quick-reply-delete" className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[#C62828] hover:bg-[#FDECEA]"><Trash2 size={17} /></button>
        </li>)}
      </ul>
    </Panel>
  );
};

/* ------------------------------------------------------------------ hub list + page switch */

const SECTIONS: { page: HubPage; icon: React.ElementType; title: string; text: string; testId: string }[] = [
  { page: 'account', icon: UserIcon, title: 'Account', text: 'Profile photo, name, About, phone number', testId: 'settings-open-account' },
  { page: 'privacy', icon: Lock, title: 'Privacy', text: 'Last seen, profile photo, About, Status, read receipts, blocked', testId: 'settings-open-privacy' },
  { page: 'security', icon: Shield, title: 'Security', text: 'Two-step, sessions and devices, app lock, security notifications', testId: 'settings-open-security' },
  { page: 'chats', icon: MessagesSquare, title: 'Chats', text: 'Enter is send, backup and restore', testId: 'settings-chats' },
  { page: 'appearance', icon: Palette, title: 'Appearance', text: 'Theme, font size, chat wallpaper', testId: 'settings-open-appearance' },
  { page: 'notifications', icon: Bell, title: 'Notifications', text: 'Message and group tones, vibration, pop-up, muted', testId: 'settings-open-notifications' },
  { page: 'storage', icon: HardDrive, title: 'Storage and data', text: 'Manage storage, automatic downloads, Data Saver', testId: 'settings-open-storage' },
  { page: 'translation', icon: Languages, title: 'Translation', text: 'My language, translate messages automatically', testId: 'settings-open-translation' },
  { page: 'quick-replies', icon: Zap, title: 'Quick replies', text: 'Saved messages: tap the quick reply button or type / in a chat', testId: 'settings-open-quick-replies' },
  { page: 'help', icon: HelpCircle, title: 'Help and feedback', text: 'Help Center, contact support, send feedback', testId: 'settings-open-help' },
  { page: 'about', icon: Info, title: 'About Echat', text: 'Version, terms, privacy policy, licences', testId: 'settings-open-about' },
];

/** What Settings search finds: every section, and the settings inside them (each opens the page it is on). */
const SEARCH_INDEX: { title: string; where: HubPage; words?: string }[] = [
  ...SECTIONS.map(section => ({ title: section.title, where: section.page, words: section.text })),
  { title: 'Profile photo and name', where: 'account', words: 'picture avatar about bio' },
  { title: 'Last seen and online', where: 'privacy' },
  { title: 'Profile picture privacy', where: 'privacy', words: 'who can see photo' },
  { title: 'Status privacy', where: 'privacy', words: 'who can see status' },
  { title: 'Read receipts', where: 'privacy', words: 'blue ticks seen' },
  { title: 'Disappearing messages', where: 'privacy', words: 'default message timer' },
  { title: 'Groups privacy', where: 'privacy', words: 'who can add me to groups' },
  { title: 'Who can call me', where: 'privacy-calls', words: 'calls privacy' },
  { title: 'Silence unknown callers', where: 'privacy-calls', words: 'calls quiet spam ring strangers' },
  { title: 'Allow camera effects', where: 'privacy', words: 'video call blur background filter touch up low light' },
  { title: 'Who can message me', where: 'privacy-advanced', words: 'messages advanced' },
  { title: 'Privacy checkup', where: 'privacy-checkup', words: 'check review' },
  { title: 'My contacts except', where: 'privacy', words: 'exclude leave out hide from' },
  { title: 'Blocked contacts', where: 'privacy', words: 'block unblock' },
  { title: 'Two-step verification', where: 'security', words: 'code login 2fa' },
  { title: 'App lock', where: 'app-lock', words: 'pin fingerprint face lock unlock' },
  { title: 'Chat lock', where: 'security', words: 'lock a chat locked chats' },
  { title: 'Active sessions and devices', where: 'security', words: 'log out devices' },
  { title: 'Enter is send', where: 'chats', words: 'keyboard typing' },
  { title: 'Export chat', where: 'chats', words: 'save share text file history' },
  { title: 'Archive all chats', where: 'chats', words: 'archived' },
  { title: 'Clear all chats', where: 'chats', words: 'remove messages' },
  { title: 'Delete all chats', where: 'chats', words: 'remove' },
  ...(saveToPhotosAvailable() ? [{ title: 'Save to Photos', where: 'chats' as HubPage, words: 'gallery media save photos videos' }] : []),
  { title: 'Chat backup and restore', where: 'chats', words: 'export file password' },
  { title: 'Theme', where: 'appearance', words: 'dark light mode' },
  { title: 'Font size', where: 'appearance', words: 'text size bigger smaller' },
  { title: 'Chat wallpaper', where: 'appearance', words: 'background' },
  { title: 'Notification tone', where: 'notifications', words: 'sound ringtone' },
  { title: 'Vibrate', where: 'notifications' },
  { title: 'Muted chats', where: 'notifications', words: 'mute unmute' },
  { title: 'Automatic downloads', where: 'storage', words: 'photos videos wifi mobile data' },
  { title: 'Data Saver', where: 'storage', words: 'low data' },
  { title: 'Clear storage', where: 'storage', words: 'space free up' },
  { title: 'Help Center', where: 'help', words: 'questions answers articles' },
  { title: 'Contact support', where: 'help' },
  { title: 'Send feedback', where: 'feedback', words: 'report a problem idea' },
  { title: 'Version', where: 'about', words: 'app information build' },
  { title: 'Terms of Service', where: 'about' },
  { title: 'Privacy Policy', where: 'about' },
  { title: 'Open-source licences', where: 'licences', words: 'licenses software' },
];
const PAGE_TITLE: Partial<Record<HubPage, string>> = Object.fromEntries([...SECTIONS.map(section => [section.page, section.title]), ['feedback', 'Help and feedback'], ['licences', 'About Echat'], ['privacy-calls', 'Privacy'], ['privacy-advanced', 'Privacy'], ['privacy-checkup', 'Privacy'], ['app-lock', 'Privacy']]);

export const SettingsSections: React.FC<{ onOpen: (page: HubPage) => void }> = ({ onOpen }) => {
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results = words.length ? SEARCH_INDEX.filter(item => words.every(word => `${item.title} ${item.words || ''}`.toLowerCase().includes(word))) : [];
  return (
    <div className="py-1" data-testid="settings-sections">
      <div className="px-4 pb-2 pt-2">
        <label className="flex h-11 items-center gap-2 rounded-full bg-[#F0F2F5] px-4">
          <Search size={17} className="text-[#65676B]" />
          <input value={query} onChange={event => setQuery(event.target.value.slice(0, 60))} placeholder="Search settings" aria-label="Search settings" data-testid="settings-search" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
          {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search"><X size={17} className="text-[#65676B]" /></button>}
        </label>
      </div>
      {words.length ? (
        <div data-testid="settings-search-results">
          {results.map(item => <Row key={`${item.where}-${item.title}`} icon={Search} title={item.title} text={`Settings › ${PAGE_TITLE[item.where] || ''}`} onClick={() => { setQuery(''); onOpen(item.where); }} testId="settings-search-result" />)}
          {!results.length && <Note>No settings match "{query.trim()}".</Note>}
        </div>
      ) : SECTIONS.map(section => <Row key={section.page} icon={section.icon} title={section.title} text={section.text} onClick={() => onOpen(section.page)} testId={section.testId} />)}
    </div>
  );
};

export const SettingsPages: React.FC<{ user: User; page: HubPage | 'security-full' | null; onPage: (page: HubPage | 'security-full' | null) => void; onSupport: () => void }> = ({ user, page, onPage, onSupport }) => {
  const back = (to: HubPage | null = null) => () => onPage(to);
  switch (page) {
    case 'account': return <AccountPage user={user} onBack={back()} />;
    case 'privacy': return <PrivacyPage onBack={back()} onSecurity={() => onPage('security-full')} onOpen={onPage} />;
    case 'privacy-calls': return <CallsPrivacyPage onBack={back('privacy')} />;
    case 'app-lock': return <AppLockPage uid={user.id} name={user.name} onBack={back('privacy')} />;
    case 'privacy-advanced': return <AdvancedPrivacyPage onBack={back('privacy')} onSecurity={() => onPage('security-full')} />;
    case 'privacy-checkup': return <PrivacyCheckupPage onBack={back('privacy')} onSecurity={() => onPage('security-full')} onOpen={onPage} />;
    case 'chats': return <ChatsPage uid={user.id} name={user.name} onBack={back()} onBackup={() => onPage('backup')} onAppearance={() => onPage('appearance')} />;
    case 'appearance': return <AppearancePage uid={user.id} onBack={back()} />;
    case 'backup': return <BackupPage user={user} onBack={back('chats')} />;
    case 'translation': return <TranslationPage uid={user.id} onBack={back()} />;
    case 'quick-replies': return <QuickRepliesPage uid={user.id} onBack={back()} />;
    case 'notifications': return <NotificationsPage uid={user.id} onBack={back()} />;
    case 'storage': return <StoragePage uid={user.id} onBack={back()} />;
    case 'security': return <SecurityPage onBack={back()} onFull={() => onPage('security-full')} onBackup={() => onPage('backup')} />;
    case 'security-full': return <FullSecurityPage onBack={back('security')} />;
    case 'help': return <HelpPage onBack={back()} onSupport={onSupport} onAbout={() => onPage('about')} />;
    case 'feedback': return <FeedbackPage onBack={back('about')} />;
    case 'about': return <AboutPage onBack={back()} onHelp={() => onPage('help')} onFeedback={() => onPage('feedback')} onLicences={() => onPage('licences')} />;
    case 'licences': return <LicencesPage onBack={back('about')} />;
    default: return null;
  }
};

