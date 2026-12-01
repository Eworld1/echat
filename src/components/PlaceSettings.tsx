import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, EyeOff, Eye, Flag, Loader2, Lock, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import { EmailAuthProvider, GoogleAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup } from 'firebase/auth';
import { useAuth } from '../context/AuthContext';
import { auth } from '../services/firebase';
import { api, type PlaceKindPath, type PlaceManageData } from '../services/api';
import { ImagePicker } from './ImagePicker';
import { UserAvatar } from './UserAvatar';
import type { Group, Page, User } from '../types';
import { echatConfirm } from './EchatDialog';

/**
 * Page / Group Settings, like Facebook: one clean list of sections (title, short explanation, control on the
 * right). Info + photos + who-can-do-what + switches are saved together with "Save settings"; members, roles,
 * blocking, pin, hide and delete happen at once (each with its own confirm). Dangerous actions (delete,
 * remove an admin, transfer ownership) also ask "Confirm it's you" (password / Google sign-in).
 */

type Place = Page | Group;
type Kind = PlaceKindPath;
type Level = PlaceManageData['level'];

export const PAGE_CATEGORIES = ['Technology & Gaming', 'Social Network', 'Entertainment & Media', 'Business & Startup', 'Education & Learning', 'Art & Design', 'Sports & Fitness', 'News & Media', 'Church & Mosque', 'Shop & Market', 'Health', 'Government & NGO'];
export const GROUP_CATEGORIES = ['Community', 'School & Study', 'Business & Market', 'Church & Mosque', 'Sports', 'Family & Friends', 'Jobs', 'Health', 'Technology', 'Entertainment', 'Other'];

/** My level on a Page / Group from what the app already has (roles are public). */
export function placeLevel(place: Place, userId: string | undefined, isDeveloper: boolean): Level {
  if (!userId) return 'none';
  if (place.ownerId === userId) return 'owner';
  const role = place.roles?.[userId];
  if (role) return role;
  return isDeveloper ? 'admin' : 'none';
}
export const isManager = (level: Level) => level === 'owner' || level === 'admin';
export const isModerator = (level: Level) => isManager(level) || level === 'moderator';

/* ------------------------------------------------------------------ small pieces */

const Section: React.FC<{ title: string; description?: string; children: React.ReactNode; danger?: boolean }> = ({ title, description, children, danger }) => (
  <section className={`rounded-lg border bg-white ${danger ? 'border-[#E41E3F]/40' : 'border-[#DADDE1]'}`}>
    <header className="border-b border-[#E4E6EB] px-4 py-3">
      <h3 className={`text-[17px] font-bold ${danger ? 'text-[#E41E3F]' : 'text-[#1A1A1A]'}`}>{title}</h3>
      {description && <p className="mt-0.5 text-[13px] leading-snug text-[#65676B]">{description}</p>}
    </header>
    <div className="divide-y divide-[#E4E6EB]">{children}</div>
  </section>
);

/** Title + explanation on the left, switch on the right. */
const ToggleRow: React.FC<{ title: string; description: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }> = ({ title, description, value, onChange, disabled }) => (
  <div className="flex items-start gap-3 px-4 py-3">
    <div className="min-w-0 flex-1">
      <p className="text-[15px] font-semibold text-[#1A1A1A]">{title}</p>
      <p className="mt-0.5 text-[13px] leading-snug text-[#65676B]">{description}</p>
    </div>
    <button type="button" role="switch" aria-checked={value} aria-label={title} disabled={disabled} onClick={() => onChange(!value)}
      className={`relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50 ${value ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}>
      <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ${value ? 'left-[22px]' : 'left-0.5'}`} />
    </button>
  </div>
);

/** Title + explanation, then the choices as buttons (wraps on small phones, never overlaps). */
function ChoiceRow<T extends string>({ title, description, value, options, onChange, disabled }: { title: string; description?: string; value: T; options: [T, string][]; onChange: (value: T) => void; disabled?: boolean }) {
  return (
    <div className="px-4 py-3">
      <p className="text-[15px] font-semibold text-[#1A1A1A]">{title}</p>
      {description && <p className="mt-0.5 text-[13px] leading-snug text-[#65676B]">{description}</p>}
      <div role="radiogroup" aria-label={title} className="mt-2 flex flex-wrap gap-2">
        {options.map(([id, label]) => (
          <button key={id} type="button" role="radio" aria-checked={value === id} disabled={disabled} onClick={() => onChange(id)}
            className={`min-h-9 rounded-full border px-3.5 text-sm font-semibold transition-colors disabled:opacity-50 ${value === id ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] bg-white text-[#1A1A1A] hover:bg-[#F0F2F5]'}`}>
            {value === id && <Check size={14} className="-ml-0.5 mr-1 inline" />}{label}
          </button>
        ))}
      </div>
    </div>
  );
}

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <label className="block px-4 py-3">
    <span className="text-[15px] font-semibold text-[#1A1A1A]">{label}</span>
    {hint && <span className="mt-0.5 block text-[13px] text-[#65676B]">{hint}</span>}
    <span className="mt-1.5 block">{children}</span>
  </label>
);
const inputClass = 'h-11 w-full rounded-md border border-[#DADDE1] bg-[#F0F2F5] px-3 text-[15px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F] focus:bg-white';
const greenBtn = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-50';
const greyBtn = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-50';
const redBtn = 'inline-flex h-10 items-center justify-center gap-1.5 rounded-md bg-[#E41E3F] px-4 text-sm font-semibold text-white hover:bg-[#C8102E] disabled:opacity-50';

/** Full-screen layers go straight into <body>, so a moving / animated parent can't shrink them. */
export const OnTop: React.FC<{ children: React.ReactNode }> = ({ children }) => (typeof document === 'undefined' ? <>{children}</> : createPortal(children, document.body));

const Modal: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <OnTop><div className="fixed inset-0 z-[140] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()} className="w-full max-w-md rounded-t-lg bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-lg">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[17px] font-bold text-[#1A1A1A]">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B]"><X size={18} /></button>
      </div>
      {children}
    </section>
  </div></OnTop>
);

/** Search people by name (for roles, blocking, invites, transfer). */
const UserPicker: React.FC<{ placeholder: string; exclude?: string[]; onPick: (user: User) => void; disabled?: boolean }> = ({ placeholder, exclude = [], onPick, disabled }) => {
  const [query, setQuery] = useState('');
  const [all, setAll] = useState<User[] | null>(null);
  useEffect(() => { if (query && all === null) api.getUsers().then(setAll).catch(() => setAll([])); }, [query, all]);
  const results = useMemo(() => {
    const text = query.trim().toLowerCase();
    if (!text || !all) return [];
    return all.filter(user => !exclude.includes(user.id) && (user.name || '').toLowerCase().includes(text)).slice(0, 6);
  }, [query, all, exclude]);
  return (
    <div className="relative">
      <div className="flex h-11 items-center gap-2 rounded-md border border-[#DADDE1] bg-[#F0F2F5] px-3 focus-within:border-[#0B5C3F] focus-within:bg-white">
        <Search size={16} className="shrink-0 text-[#65676B]" />
        <input value={query} disabled={disabled} onChange={event => setQuery(event.target.value)} placeholder={placeholder} aria-label={placeholder} className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
      </div>
      {query.trim() && (
        <ul className="mt-1 overflow-hidden rounded-md border border-[#DADDE1] bg-white">
          {all === null && <li className="px-3 py-2 text-sm text-[#65676B]">Searching…</li>}
          {all !== null && results.length === 0 && <li className="px-3 py-2 text-sm text-[#65676B]">No one called "{query.trim()}".</li>}
          {results.map(user => (
            <li key={user.id}><button type="button" onClick={() => { onPick(user); setQuery(''); }} className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-[#F0F2F5]"><UserAvatar src={user.avatar} name={user.name} size={32} /><span className="truncate text-[15px] font-semibold text-[#1A1A1A]">{user.name}</span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
};

const PersonRow: React.FC<{ person: { id: string; name: string; avatar: string }; note?: string; children?: React.ReactNode }> = ({ person, note, children }) => (
  <div className="flex items-center gap-3 px-4 py-2.5">
    <UserAvatar src={person.avatar} name={person.name} size={40} />
    <div className="min-w-0 flex-1"><p className="truncate text-[15px] font-semibold text-[#1A1A1A]">{person.name}</p>{note && <p className="truncate text-xs text-[#65676B]">{note}</p>}</div>
    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">{children}</div>
  </div>
);

/* ------------------------------------------------------------------ confirm it's you (two-step) */

/**
 * Two-step check before dangerous actions: log in again (password or Google). Phone accounts log out and
 * back in. The server only accepts the action if that login was in the last 10 minutes.
 */
export const ConfirmIdentityDialog: React.FC<{ action: string; onConfirmed: () => void; onCancel: () => void }> = ({ action, onConfirmed, onCancel }) => {
  const fbUser = auth.currentUser;
  const providers = fbUser?.providerData.map(item => item.providerId) || [];
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const done = async () => { await fbUser?.getIdToken(true); onConfirmed(); };
  const withPassword = async () => {
    if (!fbUser?.email || !password) return;
    setBusy(true); setError('');
    try { await reauthenticateWithCredential(fbUser, EmailAuthProvider.credential(fbUser.email, password)); await done(); }
    catch { setError('Wrong password. Try again.'); }
    finally { setBusy(false); }
  };
  const withGoogle = async () => {
    if (!fbUser) return;
    setBusy(true); setError('');
    try { await reauthenticateWithPopup(fbUser, new GoogleAuthProvider()); await done(); }
    catch { setError('Google sign-in did not finish. Try again.'); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Confirm it's you" onClose={onCancel}>
      <p className="mb-3 flex items-start gap-2 rounded-md bg-[#F0F2F5] p-3 text-sm text-[#1A1A1A]"><Lock size={16} className="mt-0.5 shrink-0 text-[#0B5C3F]" />To {action}, log in again first.</p>
      {providers.includes('password') && fbUser?.email && <>
        <input type="password" value={password} onChange={event => setPassword(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void withPassword(); }} autoFocus autoComplete="current-password" placeholder="Your password" aria-label="Your password" className={inputClass} />
        <button type="button" disabled={busy || !password} onClick={() => void withPassword()} className={`${greenBtn} mt-2 h-11 w-full`}>{busy ? <Loader2 size={16} className="animate-spin" /> : null}Confirm</button>
      </>}
      {providers.includes('google.com') && <button type="button" disabled={busy} onClick={() => void withGoogle()} className={`${greyBtn} mt-2 h-11 w-full`}>Continue with Google</button>}
      {!providers.includes('password') && !providers.includes('google.com') && (
        <p className="text-sm text-[#65676B]">Your account uses a phone number. Log out and log in again with the SMS code, then do this within 10 minutes.</p>
      )}
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#1A1A1A]">{error}</p>}
    </Modal>
  );
};

/** Run a dangerous action: ask "Confirm it's you" first; if the server still wants it (old login), ask again once. */
function useTwoStep() {
  const [pending, setPending] = useState<{ action: string; run: () => Promise<void> } | null>(null);
  const ask = (action: string, run: () => Promise<void>) => setPending({ action, run });
  const dialog = pending && (
    <ConfirmIdentityDialog action={pending.action} onCancel={() => setPending(null)} onConfirmed={() => { const job = pending; setPending(null); void job.run(); }} />
  );
  return { ask, dialog };
}

/* ------------------------------------------------------------------ report */

const REPORT_REASONS: [string, string][] = [['spam', 'Spam'], ['fake', 'Fake'], ['hate', 'Hate'], ['scam', 'Scam'], ['adult', 'Adult content'], ['other', 'Something else']];

/** Any user: report a Page / Group (or one of its members) to the Echat admin. */
export const ReportPlaceDialog: React.FC<{ kind: Kind; place: Place; target?: { id: string; name: string }; onClose: () => void }> = ({ kind, place, target, onClose }) => {
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const send = async () => {
    if (!reason) return;
    setBusy(true); setError('');
    try { await api.reportPlace(kind, place.id, { reason, note, ...(target ? { targetUserId: target.id } : {}) }); setDone(true); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not send the report'); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={target ? `Report ${target.name}` : `Report ${place.name}`} onClose={onClose}>
      {done ? <>
        <p className="rounded-md bg-[#E7F1EC] p-3 text-sm font-semibold text-[#0B5C3F]">Thanks. The Echat team will look at your report.</p>
        <button type="button" onClick={onClose} className={`${greyBtn} mt-3 h-11 w-full`}>Close</button>
      </> : <>
        <p className="mb-2 text-sm text-[#65676B]">Why are you reporting {target ? 'this person' : `this ${kind === 'pages' ? 'Page' : 'Group'}`}?</p>
        <div role="radiogroup" aria-label="Reason" className="flex flex-wrap gap-2">
          {REPORT_REASONS.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={reason === id} onClick={() => setReason(id)} className={`min-h-9 rounded-full border px-3.5 text-sm font-semibold ${reason === id ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] text-[#1A1A1A]'}`}>{label}</button>
          ))}
        </div>
        <textarea value={note} onChange={event => setNote(event.target.value)} rows={3} maxLength={500} placeholder="Tell us more (optional)" aria-label="Tell us more" className="mt-3 w-full resize-none rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-3 text-[15px] outline-none focus:border-[#0B5C3F] focus:bg-white" />
        {error && <p role="alert" className="mt-1 text-sm font-semibold text-[#1A1A1A]">{error}</p>}
        <button type="button" disabled={!reason || busy} onClick={() => void send()} className={`${greenBtn} mt-3 h-11 w-full`}>{busy && <Loader2 size={16} className="animate-spin" />}Send report</button>
      </>}
    </Modal>
  );
};

/* ------------------------------------------------------------------ settings screen */

type Draft = Record<string, unknown>;
const pageDraft = (page: Page): Draft => ({
  name: page.name, category: page.category || '', bio: page.bio || '', website: page.website || '', email: page.email || '', phone: page.phone || '', location: page.location || '',
  avatar: page.avatar || '', cover: page.cover || '',
  whoCanPost: page.whoCanPost || 'followers', whoCanComment: page.whoCanComment || 'everyone', whoCanMessage: page.whoCanMessage || 'everyone', whoCanTag: page.whoCanTag || 'everyone', whoCanShare: page.whoCanShare || 'everyone',
  postApproval: page.postApproval !== false, profanityFilter: page.profanityFilter === true,
  notify: { enabled: page.notify?.enabled !== false, post: page.notify?.post !== false, comment: page.notify?.comment !== false, follower: page.notify?.follower !== false, message: page.notify?.message !== false }
});
const groupDraft = (group: Group): Draft => ({
  name: group.name, description: group.description || '', category: group.category || '', avatar: group.avatar || '', cover: group.cover || '',
  privacy: group.privacy || 'public', whoCanJoin: group.whoCanJoin || 'everyone', whoCanInvite: group.whoCanInvite || 'members', whoCanPost: group.whoCanPost || 'members', whoCanComment: group.whoCanComment || 'members',
  postApproval: group.postApproval !== false, profanityFilter: group.profanityFilter === true, blockLinks: group.blockLinks === true, imageApproval: group.imageApproval === true
});

interface PlaceSettingsProps {
  kind: Kind;
  place: Place;
  onClose: () => void;
  onSaved: (place: Place) => void;
  onDeleted: () => void;
}

export const PlaceSettings: React.FC<PlaceSettingsProps> = ({ kind, place, onClose, onSaved, onDeleted }) => {
  const { user, isDeveloper } = useAuth();
  const isPage = kind === 'pages';
  const noun = isPage ? 'Page' : 'Group';
  const start = useMemo(() => (isPage ? pageDraft(place as Page) : groupDraft(place as Group)), [isPage, place]);
  const [draft, setDraft] = useState<Draft>(start);
  const [saved, setSaved] = useState<Draft>(start);
  const [manage, setManage] = useState<PlaceManageData | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [hidden, setHidden] = useState(Boolean(place.hidden));
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [reporting, setReporting] = useState<{ id: string; name: string } | null>(null);
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0);
  const [deleteName, setDeleteName] = useState('');
  const [transferTo, setTransferTo] = useState<User | null>(null);
  const [newRole, setNewRole] = useState<'admin' | 'moderator' | 'editor'>('moderator');
  const [muteDays, setMuteDays] = useState(1);
  const twoStep = useTwoStep();

  const level: Level = manage?.level || placeLevel(place, user?.id, isDeveloper);
  const manager = isManager(level);
  const owner = level === 'owner';
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const flash = (text: string) => { setToast(text); window.setTimeout(() => setToast(current => (current === text ? '' : current)), 3000); };
  const set = (key: string, value: unknown) => setDraft(current => ({ ...current, [key]: value }));
  const str = (key: string) => String(draft[key] ?? '');

  const reload = () => api.getPlaceManage(kind, place.id).then(setManage).catch(e => setLoadError(e instanceof Error ? e.message : 'Could not load settings'));
  useEffect(() => { void reload(); }, [kind, place.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = async () => { if (dirty && !(await echatConfirm({ title: 'Discard changes?', message: 'Your changes will not be saved.', confirmLabel: 'Discard', danger: true }))) return; onClose(); };
  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true); setError('');
    try {
      const updated = await api.savePlaceSettings(kind, place.id, draft);
      setSaved(draft);
      onSaved({ ...place, ...updated, posts: place.posts } as Place);
      flash('Settings saved');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save settings'); }
    finally { setSaving(false); }
  };

  const act = async (label: string, job: () => Promise<unknown>, done?: string) => {
    setBusy(label); setError('');
    try { await job(); await reload(); if (done) flash(done); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not do that'); }
    finally { setBusy(''); }
  };
  const member = (target: { id: string; name: string }, action: Parameters<typeof api.placeMemberAction>[3], done: string, days?: number) =>
    act(`${action}-${target.id}`, () => api.placeMemberAction(kind, place.id, target.id, action, days), done);

  const roleOptions: ['admin' | 'moderator' | 'editor', string][] = isPage
    ? [['admin', 'Admin'], ['moderator', 'Moderator'], ['editor', 'Editor']]
    : [['admin', 'Admin'], ['moderator', 'Moderator']];
  const roleHelp: Record<string, string> = {
    admin: 'Post, approve, delete posts, manage members, change settings',
    moderator: 'Approve posts, delete comments, ban and mute people',
    editor: 'Post as the Page only'
  };
  const notify = (draft.notify || {}) as Record<string, boolean>;
  const setNotify = (key: string, value: boolean) => set('notify', { ...notify, [key]: value });
  const statusLabel: Record<PlaceManageData['verificationStatus'], string> = { not_verified: 'Not Verified', pending: 'Pending', verified: 'Verified', paid: 'Paid Verified' };
  const teamIds = [place.ownerId, ...(manage?.roles.map(item => item.id) || [])];

  return (
    <OnTop>
    <div className="fixed inset-0 z-[120] flex flex-col bg-[#F0F2F5]" role="dialog" aria-modal="true" aria-label={`${noun} settings`}>
      {/* top bar */}
      <header className="flex shrink-0 items-center gap-2 border-b border-[#DADDE1] bg-white px-2 pb-2 pt-[calc(env(safe-area-inset-top)+8px)]">
        <button type="button" onClick={close} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={21} /></button>
        <div className="min-w-0 flex-1"><h2 className="truncate text-[17px] font-bold text-[#1A1A1A]">{noun} settings</h2><p className="truncate text-xs text-[#65676B]">{place.name}</p></div>
        {manager && <button type="button" onClick={() => void save()} disabled={!dirty || saving} className={`${greenBtn} h-10 px-4`}>{saving && <Loader2 size={16} className="animate-spin" />}Save settings</button>}
      </header>
      {toast && <p role="status" className="fixed left-1/2 top-20 z-[150] -translate-x-1/2 rounded-full bg-[#1A1A1A] px-4 py-2 text-sm font-semibold text-white">{toast}</p>}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl space-y-3 px-3 py-3 pb-[calc(env(safe-area-inset-bottom)+5rem)]">
          {error && <p role="alert" className="rounded-md border border-[#DADDE1] bg-white p-3 text-sm font-semibold text-[#1A1A1A]">{error}</p>}
          {loadError && <p role="alert" className="rounded-md border border-[#DADDE1] bg-white p-3 text-sm font-semibold text-[#1A1A1A]">{loadError}</p>}

          {manager && <>
            {/* ---------- info ---------- */}
            <Section title={`${noun} info`} description="Shown on your profile.">
              <Field label={`${noun} name`}><input value={str('name')} onChange={event => set('name', event.target.value)} maxLength={80} className={inputClass} /></Field>
              <Field label="Category">
                <select value={str('category')} onChange={event => set('category', event.target.value)} className={inputClass}>
                  <option value="">Choose a category</option>
                  {(isPage ? PAGE_CATEGORIES : GROUP_CATEGORIES).concat(str('category') && !(isPage ? PAGE_CATEGORIES : GROUP_CATEGORIES).includes(str('category')) ? [str('category')] : []).map(item => <option key={item} value={item}>{item}</option>)}
                </select>
              </Field>
              <Field label={isPage ? 'Bio / About' : 'Description'}><textarea value={str(isPage ? 'bio' : 'description')} onChange={event => set(isPage ? 'bio' : 'description', event.target.value)} rows={3} maxLength={1000} className="w-full resize-none rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-3 text-[15px] outline-none focus:border-[#0B5C3F] focus:bg-white" /></Field>
              {isPage && <>
                <Field label="Website" hint="Starts with https://"><input value={str('website')} onChange={event => set('website', event.target.value)} inputMode="url" placeholder="https://" className={inputClass} /></Field>
                <Field label="Email"><input value={str('email')} onChange={event => set('email', event.target.value)} inputMode="email" placeholder="name@example.com" className={inputClass} /></Field>
                <Field label="Phone"><input value={str('phone')} onChange={event => set('phone', event.target.value)} inputMode="tel" placeholder="+232 …" className={inputClass} /></Field>
                <Field label="Location"><input value={str('location')} onChange={event => set('location', event.target.value)} placeholder="Freetown" className={inputClass} /></Field>
              </>}
              {!isPage && (
                <ChoiceRow title="Privacy" value={str('privacy') as 'public' | 'private' | 'hidden'} onChange={value => set('privacy', value)}
                  description={str('privacy') === 'public' ? 'Public: anyone can find and join.' : str('privacy') === 'private' ? 'Private: anyone can find it, but must ask to join. Only members see posts.' : 'Hidden: only invited people can find it.'}
                  options={[['public', 'Public'], ['private', 'Private'], ['hidden', 'Hidden']]} />
              )}
            </Section>

            {/* ---------- photos (two separate sections) ---------- */}
            <Section title="Cover photo" description="The wide photo at the top.">
              <div className="px-4 py-3"><ImagePicker label="Cover photo" variant="cover" value={str('cover')} onChange={value => set('cover', value)} fallbackName={str('name')} /></div>
            </Section>
            <Section title={isPage ? 'Profile picture / Logo' : 'Group picture'} description="The small square picture next to the name.">
              <div className="px-4 py-3"><ImagePicker label={isPage ? 'Logo' : 'Group picture'} variant="avatar" value={str('avatar')} onChange={value => set('avatar', value)} fallbackName={str('name')} /></div>
            </Section>

            {/* ---------- who can do what ---------- */}
            {isPage ? (
              <Section title="Privacy and who can do what">
                <ChoiceRow title="Who can post on the Page?" value={str('whoCanPost') as 'everyone' | 'admins' | 'followers'} onChange={value => set('whoCanPost', value)} options={[['everyone', 'Everyone'], ['followers', 'Only followers'], ['admins', 'Only admins']]} />
                <ChoiceRow title="Who can comment?" value={str('whoCanComment') as 'everyone' | 'followers' | 'admins'} onChange={value => set('whoCanComment', value)} options={[['everyone', 'Everyone'], ['followers', 'Followers only'], ['admins', 'Admins only']]} />
                <ChoiceRow title="Who can message the Page?" value={str('whoCanMessage') as 'everyone' | 'none'} onChange={value => set('whoCanMessage', value)} options={[['everyone', 'Everyone'], ['none', 'No one']]} />
                <ChoiceRow title="Who can tag the Page?" value={str('whoCanTag') as 'everyone' | 'none'} onChange={value => set('whoCanTag', value)} options={[['everyone', 'Everyone'], ['none', 'No one']]} />
                <ChoiceRow title="Who can share Page posts?" value={str('whoCanShare') as 'everyone' | 'none'} onChange={value => set('whoCanShare', value)} options={[['everyone', 'Everyone'], ['none', 'No one']]} />
              </Section>
            ) : (
              <Section title="Membership">
                <ChoiceRow title="Who can join?" value={str('whoCanJoin') as 'everyone' | 'approval' | 'invite'} onChange={value => set('whoCanJoin', value)} options={[['everyone', 'Everyone'], ['approval', 'Approval needed'], ['invite', 'Invite only']]} />
                <ToggleRow title="Member approval" description="New members wait for an admin to approve them." value={str('whoCanJoin') === 'approval'} onChange={value => set('whoCanJoin', value ? 'approval' : 'everyone')} />
                <ChoiceRow title="Who can invite?" value={str('whoCanInvite') as 'admins' | 'members'} onChange={value => set('whoCanInvite', value)} options={[['admins', 'Admins only'], ['members', 'All members']]} />
                <ChoiceRow title="Who can post?" value={str('whoCanPost') as 'admins' | 'members'} onChange={value => set('whoCanPost', value)} options={[['admins', 'Admins only'], ['members', 'All members']]} />
                <ChoiceRow title="Who can comment?" value={str('whoCanComment') as 'members' | 'admins'} onChange={value => set('whoCanComment', value)} options={[['members', 'All members'], ['admins', 'Admins only']]} />
              </Section>
            )}

            <Section title="Content control">
              <ToggleRow title="Post approval" description={isPage ? 'Followers’ posts wait for an admin to approve them.' : 'Members’ posts wait for an admin to approve them.'} value={draft.postApproval === true} onChange={value => set('postApproval', value)} />
              <ToggleRow title="Profanity filter" description="Block bad words in posts and comments automatically." value={draft.profanityFilter === true} onChange={value => set('profanityFilter', value)} />
              {!isPage && <>
                <ToggleRow title="Block links" description="Members can't post links." value={draft.blockLinks === true} onChange={value => set('blockLinks', value)} />
                <ToggleRow title="Approve photos" description="Members' posts with photos wait for an admin." value={draft.imageApproval === true} onChange={value => set('imageApproval', value)} />
              </>}
            </Section>

            {isPage && (
              <Section title="Notifications" description="What this Page tells you about.">
                <ToggleRow title="Page notifications" description="Turn all Page notifications on or off." value={notify.enabled !== false} onChange={value => setNotify('enabled', value)} />
                <ToggleRow title="New post" description="Someone posts on the Page." value={notify.post !== false} disabled={notify.enabled === false} onChange={value => setNotify('post', value)} />
                <ToggleRow title="New comment" description="Someone comments on a Page post." value={notify.comment !== false} disabled={notify.enabled === false} onChange={value => setNotify('comment', value)} />
                <ToggleRow title="New follower" description="Someone follows the Page." value={notify.follower !== false} disabled={notify.enabled === false} onChange={value => setNotify('follower', value)} />
                <ToggleRow title="New message" description="Someone messages the Page." value={notify.message !== false} disabled={notify.enabled === false} onChange={value => setNotify('message', value)} />
              </Section>
            )}

            {dirty && (
              <div className="sticky bottom-3 z-10 flex items-center justify-between gap-2 rounded-lg border border-[#DADDE1] bg-white p-3">
                <p className="text-sm font-semibold text-[#1A1A1A]">You have changes</p>
                <div className="flex gap-2"><button type="button" onClick={() => setDraft(saved)} className={greyBtn}>Undo</button><button type="button" onClick={() => void save()} disabled={saving} className={greenBtn}>{saving && <Loader2 size={15} className="animate-spin" />}Save settings</button></div>
              </div>
            )}
          </>}

          {/* ---------- members (moderators too) ---------- */}
          {!isPage && manage && (
            <Section title="Pending members" description="People who asked to join.">
              {manage.pendingMembers.length === 0 ? <p className="px-4 py-3 text-sm text-[#65676B]">No one is waiting.</p> : manage.pendingMembers.map(person => (
                <PersonRow key={person.id} person={person}>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void member(person, 'approve', `${person.name} can join now`)} className={greenBtn}>Approve</button>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void member(person, 'decline', 'Request declined')} className={greyBtn}>Decline</button>
                </PersonRow>
              ))}
            </Section>
          )}

          {manage && isModerator(level) && (
            <Section title={isPage ? 'Followers and blocking' : 'Blocking and banning'} description="Blocked and banned people can't see, follow / join, like or comment.">
              <div className="space-y-2 px-4 py-3">
                <UserPicker placeholder="Search a person" exclude={teamIds} onPick={person => setPicked({ id: person.id, name: person.name })} />
                {picked && (
                  <div className="rounded-md border border-[#DADDE1] p-3">
                    <p className="mb-2 text-[15px] font-semibold text-[#1A1A1A]">{picked.name}</p>
                    <div className="flex flex-wrap gap-2">
                      {manager && <button type="button" disabled={Boolean(busy)} onClick={() => { void echatConfirm({ title: `Block ${picked.name}?`, message: 'They will not be able to post or comment here.', confirmLabel: 'Block', danger: true }).then(ok => { if (ok) void member(picked, 'block', `${picked.name} is blocked`).then(() => setPicked(null)); }); }} className={greyBtn}>Block</button>}
                      <button type="button" disabled={Boolean(busy)} onClick={() => { void echatConfirm({ title: `Ban ${picked.name}?`, message: 'They will be removed and cannot come back.', confirmLabel: 'Ban', danger: true }).then(ok => { if (ok) void member(picked, 'ban', `${picked.name} is banned`).then(() => setPicked(null)); }); }} className={greyBtn}>Ban</button>
                      {!isPage && <span className="inline-flex items-center gap-1">
                        <select value={muteDays} onChange={event => setMuteDays(Number(event.target.value))} aria-label="Mute for" className="h-9 rounded-md border border-[#DADDE1] bg-white px-2 text-sm"><option value={1}>1 day</option><option value={7}>7 days</option><option value={30}>30 days</option></select>
                        <button type="button" disabled={Boolean(busy)} onClick={() => void member(picked, 'mute', `${picked.name} is muted`, muteDays).then(() => setPicked(null))} className={greyBtn}>Mute</button>
                      </span>}
                      <button type="button" onClick={() => setReporting(picked)} className={greyBtn}><Flag size={14} />Report</button>
                      <button type="button" onClick={() => setPicked(null)} className={greyBtn}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
              {manage.blocked.map(person => <PersonRow key={`b-${person.id}`} person={person} note="Blocked">{manager && <button type="button" disabled={Boolean(busy)} onClick={() => void member(person, 'unblock', `${person.name} is unblocked`)} className={greyBtn}>Unblock</button>}</PersonRow>)}
              {manage.banned.map(person => <PersonRow key={`x-${person.id}`} person={person} note="Banned"><button type="button" disabled={Boolean(busy)} onClick={() => void member(person, 'unban', `${person.name} is unbanned`)} className={greyBtn}>Unban</button></PersonRow>)}
              {manage.muted.map(person => <PersonRow key={`m-${person.id}`} person={person} note={`Muted until ${new Date(person.until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`}><button type="button" disabled={Boolean(busy)} onClick={() => void member(person, 'unmute', `${person.name} is unmuted`)} className={greyBtn}>Unmute</button></PersonRow>)}
            </Section>
          )}

          {/* ---------- roles ---------- */}
          {manage && manager && (
            <Section title={`${noun} roles`} description="Owner: full control. Only the owner can delete, transfer or add admins.">
              <PersonRow person={{ id: place.ownerId, name: place.ownerName || (place.ownerId === user?.id ? user.name : 'Owner'), avatar: place.ownerId === user?.id ? user?.avatar || '' : '' }} note="Owner" />
              {manage.roles.map(person => (
                <PersonRow key={person.id} person={person} note={`${person.role[0].toUpperCase()}${person.role.slice(1)} · ${roleHelp[person.role]}`}>
                  {(owner || person.role !== 'admin') && (
                    <button type="button" disabled={Boolean(busy)} onClick={async () => {
                      if (!(await echatConfirm({ title: `Remove ${person.name}?`, message: `${person.name} will no longer be ${person.role}.`, confirmLabel: 'Remove', danger: true }))) return;
                      const run = () => act(`role-${person.id}`, () => api.setPlaceRole(kind, place.id, person.id, null), `${person.name} removed`);
                      if (person.role === 'admin') twoStep.ask(`remove ${person.name} as admin`, run); else void run();
                    }} className={greyBtn}>Remove</button>
                  )}
                </PersonRow>
              ))}
              <div className="space-y-2 px-4 py-3">
                <p className="text-[15px] font-semibold text-[#1A1A1A]">Add someone</p>
                <div role="radiogroup" aria-label="Role" className="flex flex-wrap gap-2">
                  {roleOptions.filter(([id]) => owner || id !== 'admin').map(([id, label]) => (
                    <button key={id} type="button" role="radio" aria-checked={newRole === id} onClick={() => setNewRole(id)} className={`min-h-9 rounded-full border px-3.5 text-sm font-semibold ${newRole === id ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] text-[#1A1A1A]'}`}>{label}</button>
                  ))}
                </div>
                <p className="text-xs text-[#65676B]">{roleHelp[newRole]}</p>
                <UserPicker placeholder={`Search a person to make ${newRole}`} exclude={teamIds} disabled={Boolean(busy)}
                  onPick={person => void act(`role-${person.id}`, () => api.setPlaceRole(kind, place.id, person.id, newRole), `${person.name} is now ${newRole === 'admin' ? 'an admin' : `a ${newRole}`}`)} />
              </div>
              {owner && (
                <div className="space-y-2 px-4 py-3">
                  <p className="text-[15px] font-semibold text-[#1A1A1A]">Transfer ownership</p>
                  <p className="text-xs text-[#65676B]">The new owner gets full control. You stay as an admin.</p>
                  {transferTo ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-[#1A1A1A]">New owner: <strong>{transferTo.name}</strong></span>
                      <button type="button" className={greenBtn} onClick={async () => {
                        if (!(await echatConfirm({ title: 'Transfer ownership?', message: `Make ${transferTo.name} the owner of ${place.name}? You cannot undo this yourself.`, confirmLabel: 'Make owner', danger: true }))) return;
                        twoStep.ask('transfer ownership', () => act('transfer', async () => { const updated = await api.transferPlace(kind, place.id, transferTo.id); onSaved({ ...place, ...updated, posts: place.posts } as Place); setTransferTo(null); }, 'Ownership transferred'));
                      }}>Transfer</button>
                      <button type="button" onClick={() => setTransferTo(null)} className={greyBtn}>Cancel</button>
                    </div>
                  ) : <UserPicker placeholder="Search the new owner" exclude={[place.ownerId]} onPick={setTransferTo} />}
                </div>
              )}
            </Section>
          )}

          {/* ---------- verification ---------- */}
          {manage && manager && (
            <Section title="Verification" description="The blue badge next to the name.">
              <div className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-semibold text-[#1A1A1A]">Status</p>
                  <p className="mt-0.5 text-[13px] text-[#65676B]">{manage.verificationStatus === 'pending' ? 'The Echat team will check your request.' : manage.verificationStatus === 'not_verified' ? 'Ask Echat for the blue badge.' : 'This has the blue badge.'}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${manage.verificationStatus === 'not_verified' ? 'bg-[#F0F2F5] text-[#65676B]' : manage.verificationStatus === 'pending' ? 'bg-[#FFF4D6] text-[#7A5600]' : 'bg-[#E7F1EC] text-[#0B5C3F]'}`}>{statusLabel[manage.verificationStatus]}</span>
              </div>
              {manage.verificationStatus === 'not_verified' && owner && (
                <div className="flex flex-wrap gap-2 px-4 py-3">
                  <button type="button" disabled={Boolean(busy)} onClick={() => void act('verify', () => api.requestPlaceVerification(kind, place.id), 'Request sent')} className={greenBtn}>Request Verification</button>
                  <button type="button" onClick={() => { window.history.pushState({ echatApp: true }, '', '/verification'); window.dispatchEvent(new Event('echat:navigate')); }} className={greyBtn}>Get Verified - Paid</button>
                </div>
              )}
            </Section>
          )}

          {/* ---------- security ---------- */}
          {manage && manager && (
            <Section title="Security" description="Every action by the team is recorded. The log can't be deleted.">
              {owner && (
                <div className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold text-[#1A1A1A]">{hidden ? 'Hidden from Search' : 'Shown in Search'}</p>
                    <p className="mt-0.5 text-[13px] text-[#65676B]">{hidden ? `People with the link, and ${isPage ? 'followers' : 'members'}, can still open it.` : `Hide this ${noun} from lists and Search for now.`}</p>
                  </div>
                  <button type="button" disabled={Boolean(busy)} onClick={() => void act('hide', async () => { const result = await api.hidePlace(kind, place.id, !hidden); setHidden(result.hidden); onSaved({ ...place, hidden: result.hidden }); }, hidden ? 'Shown in Search again' : 'Hidden from Search')} className={`${greyBtn} shrink-0`}>
                    {hidden ? <><Eye size={15} />Unhide</> : <><EyeOff size={15} />Hide</>}
                  </button>
                </div>
              )}
              <div className="px-4 py-3">
                <p className="mb-2 flex items-center gap-1.5 text-[15px] font-semibold text-[#1A1A1A]"><ShieldAlert size={16} className="text-[#0B5C3F]" />Activity log</p>
                {manage.activity.length === 0 ? <p className="text-sm text-[#65676B]">Nothing yet.</p> : (
                  <ul className="max-h-72 space-y-2 overflow-y-auto">
                    {manage.activity.map(item => (
                      <li key={item.id} className="text-sm text-[#1A1A1A]">
                        <strong>{item.actorName}</strong> {item.action.toLowerCase()}{item.detail ? <>: <span className="text-[#65676B]">{item.detail}</span></> : null}
                        <span className="block text-xs text-[#65676B]">{new Date(item.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Section>
          )}

          {/* ---------- danger zone ---------- */}
          {owner && (
            <Section title="Danger zone" danger description={`Deleting removes the ${noun}, its posts and its ${isPage ? 'followers' : 'members'} for good.`}>
              <div className="px-4 py-3"><button type="button" onClick={() => { setDeleteName(''); setDeleteStep(1); }} className={redBtn}><Trash2 size={16} />Delete {noun}</button></div>
            </Section>
          )}
          {!manager && level === 'moderator' && <p className="px-1 text-sm text-[#65676B]">As a moderator you can approve posts, delete comments and ban or mute people. Only the owner and admins change settings.</p>}
        </div>
      </div>

      {/* report a person from the blocking section */}
      {reporting && <ReportPlaceDialog kind={kind} place={place} target={reporting} onClose={() => { setReporting(null); setPicked(null); }} />}

      {deleteStep === 1 && (
        <Modal title={`Delete ${noun}`} onClose={() => setDeleteStep(0)}>
          <p className="text-sm text-[#1A1A1A]">Type <strong>{place.name}</strong> to confirm.</p>
          <input value={deleteName} onChange={event => setDeleteName(event.target.value)} autoFocus aria-label={`Type the ${noun} name`} className={`${inputClass} mt-2`} />
          <button type="button" disabled={deleteName.trim().toLowerCase() !== place.name.trim().toLowerCase()} onClick={() => setDeleteStep(2)} className={`${redBtn} mt-3 w-full`}>Continue</button>
        </Modal>
      )}
      {deleteStep === 2 && (
        <Modal title="Are you sure?" onClose={() => setDeleteStep(0)}>
          <p className="text-sm text-[#1A1A1A]">This cannot be undone. {place.name}, its posts and its {isPage ? 'followers' : 'members'} will be gone.</p>
          <div className="mt-4 flex gap-2">
            <button type="button" onClick={() => setDeleteStep(0)} className={`${greyBtn} h-10 flex-1`}>Cancel</button>
            <button type="button" onClick={() => { setDeleteStep(0); twoStep.ask(`delete this ${noun}`, () => act('delete', async () => { await api.deletePlace(kind, place.id, deleteName); onDeleted(); })); }} className={`${redBtn} flex-1`}>Delete</button>
          </div>
        </Modal>
      )}
      {twoStep.dialog}
    </div>
    </OnTop>
  );
};

/** Invite people to a group (Hidden / Invite-only groups need it). */
export const InviteToGroupDialog: React.FC<{ group: Group; onClose: () => void }> = ({ group, onClose }) => {
  const [sent, setSent] = useState<string[]>([]);
  const [error, setError] = useState('');
  const invite = async (person: User) => {
    setError('');
    try { await api.inviteToGroup(group.id, person.id); setSent(current => [...current, person.name]); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not send the invite'); }
  };
  return (
    <Modal title={`Invite to ${group.name}`} onClose={onClose}>
      <UserPicker placeholder="Search a friend" exclude={group.members} onPick={person => void invite(person)} />
      {sent.length > 0 && <p role="status" className="mt-3 rounded-md bg-[#E7F1EC] p-3 text-sm font-semibold text-[#0B5C3F]">Invite sent to {sent.join(', ')}.</p>}
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-[#1A1A1A]">{error}</p>}
      <button type="button" onClick={onClose} className={`${greyBtn} mt-3 h-11 w-full`}>Done</button>
    </Modal>
  );
};
