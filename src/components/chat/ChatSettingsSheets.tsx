import React, { useEffect, useRef, useState } from 'react';
import { friendlyError } from '../../services/friendlyError';
import { Check, ImagePlus, Loader2, X } from 'lucide-react';
import { api } from '../../services/api';
import { MUTE_ALWAYS, getChatSettings, setChatSettings, useChatSettings as useChatSettingsLive, wallpaperFor, type ChatSettingsData, type Wallpaper, type WallpaperPresetId } from '../../services/chatSettings';
import { PHOTO_ACCEPT, photoPickProblem, uploadPhoto } from '../../services/photoUpload';
import { usePreferences, type ThemeChoice } from '../../context/PreferencesContext';
import { useBackButton } from '../../hooks/useBackButton';
import { assetUrl } from '../../services/apiBase';

/* ------------------------------------------------------------------ wallpapers */

// Small flat line drawings, repeated (like WhatsApp's doodle): chat bubble, phone, heart, dot.
const doodle = (stroke: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='96' height='96' fill='none' stroke='${stroke}' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'><path d='M12 14h18a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-10l-6 5v-5h-2a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4z'/><rect x='60' y='10' width='14' height='24' rx='3'/><path d='M66 30h2'/><path d='M22 70c-4-4-9-7-9-11a5 5 0 0 1 9-3 5 5 0 0 1 9 3c0 4-5 7-9 11z'/><circle cx='72' cy='66' r='5'/><path d='M50 50h.01'/></svg>`)}")`;
const dots = (color: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='18' height='18'><circle cx='9' cy='9' r='1.3' fill='${color}'/></svg>`)}")`;

export const WALLPAPER_PRESETS: { id: WallpaperPresetId; label: string; light: React.CSSProperties; dark?: React.CSSProperties }[] = [
  { id: 'echat', label: 'Echat', light: { backgroundColor: '#EFEAE2', backgroundImage: doodle('#E3DCCF') }, dark: { backgroundColor: '#0B141A', backgroundImage: doodle('#17222B') } },
  { id: 'mint', label: 'Mint', light: { backgroundColor: '#D7EFE3' } },
  { id: 'sky', label: 'Sky', light: { backgroundColor: '#D6E8F7' } },
  { id: 'sand', label: 'Sand', light: { backgroundColor: '#F1E6CF' } },
  { id: 'blush', label: 'Blush', light: { backgroundColor: '#F3DEDC' } },
  { id: 'stone', label: 'Stone', light: { backgroundColor: '#E1E3E6' } },
  { id: 'olive', label: 'Olive', light: { backgroundColor: '#DFE5CF' } },
  { id: 'forest', label: 'Forest', light: { backgroundColor: '#0B5C3F', backgroundImage: doodle('#14714F') } },
  { id: 'night', label: 'Night', light: { backgroundColor: '#1F2C34', backgroundImage: doodle('#2A3942') } },
  { id: 'dots', label: 'Dots', light: { backgroundColor: '#E9EDEF', backgroundImage: dots('#C9D1D6'), backgroundSize: '18px 18px' } }
];

const isDarkNow = () => typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

export function wallpaperStyle(wallpaper: Wallpaper, dark = isDarkNow()): React.CSSProperties {
  if (wallpaper.kind === 'none') return { backgroundColor: dark ? '#111B21' : '#F0F2F5' };
  if (wallpaper.kind === 'photo') return { backgroundColor: '#111B21', backgroundImage: `url("${assetUrl(wallpaper.url).replace(/"/g, '%22')}")`, backgroundSize: 'cover', backgroundPosition: 'center' };
  const preset = WALLPAPER_PRESETS.find(item => item.id === (wallpaper.kind === 'preset' ? wallpaper.id : 'echat')) || WALLPAPER_PRESETS[0];
  return { backgroundSize: '96px 96px', ...(dark && preset.dark ? preset.dark : preset.light) };
}

/** The chat background: wallpaper + the dim layer (so messages stay easy to read on any photo). */
export const ChatWallpaperLayer: React.FC<{ wallpaper: Wallpaper }> = ({ wallpaper }) => {
  const dim = wallpaper.kind === 'none' ? 0 : wallpaper.dim;
  return (
    <div aria-hidden="true" data-testid="chat-wallpaper" data-wallpaper={wallpaper.kind === 'preset' ? wallpaper.id : wallpaper.kind} className="pointer-events-none absolute inset-0" style={wallpaperStyle(wallpaper)}>
      {dim > 0 && <div data-testid="chat-wallpaper-dim" className="absolute inset-0 bg-black" style={{ opacity: dim / 100 }} />}
    </div>
  );
};

/* ------------------------------------------------------------------ sheet */

const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode; testId?: string }> = ({ title, onClose, children, testId }) => {
  useBackButton(true, onClose);
  return (
    <div className="fixed inset-0 z-[95] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} data-testid={testId} onClick={event => event.stopPropagation()}
        className="ec-human flex max-h-[92dvh] w-full max-w-[480px] flex-col rounded-t-2xl bg-white pb-[max(0.75rem,env(safe-area-inset-bottom))] text-[#1A1A1A] dark:bg-[#242526] dark:text-white sm:rounded-2xl">
        <div className="relative flex shrink-0 items-center justify-center border-b border-[#E4E6EB] px-4 py-3 dark:border-white/10">
          <h3 className="text-[17px] font-bold">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF] dark:bg-white/10 dark:text-white"><X size={20} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
};

const Radio: React.FC<{ checked: boolean; label: string; hint?: string; onClick: () => void; busy?: boolean }> = ({ checked, label, hint, onClick, busy }) => (
  <button type="button" role="radio" aria-checked={checked} onClick={onClick} disabled={busy} className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F0F2F5] disabled:opacity-60 dark:hover:bg-white/5">
    <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 ${checked ? 'border-[#0B5C3F]' : 'border-[#8A8D91]'}`}>{checked && <span className="h-2.5 w-2.5 rounded-full bg-[#0B5C3F]" />}</span>
    <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium">{label}</span>{hint && <span className="block text-xs text-[#65676B]">{hint}</span>}</span>
  </button>
);

const Problem: React.FC<{ text: string }> = ({ text }) => text ? <p role="alert" className="mx-4 my-2 rounded-md bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#C62828]">{text}</p> : null;

/** Saves a change on the server, then puts the saved settings on this phone (nothing is shown as saved before). */
export async function saveChatSettings(uid: string, change: Record<string, unknown>): Promise<ChatSettingsData> {
  const settings = await api.updateChatSettings(change);
  setChatSettings(uid, settings);
  return settings;
}
const save = saveChatSettings;

/* ------------------------------------------------------------------ wallpaper sheet */

/** From a chat: "This chat only" or "All chats". From the Settings page (no partnerId): all chats. */
export const WallpaperSheet: React.FC<{ uid: string; partnerId?: string; partnerName?: string; onClose: () => void }> = ({ uid, partnerId = '', partnerName = '', onClose }) => {
  const [scope, setScope] = useState<'chat' | 'all'>(() => (partnerId && getChatSettings(uid).wallpaperChats?.[partnerId] ? 'chat' : 'all'));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const settings = getChatSettings(uid);
  const shown = scope === 'chat' ? wallpaperFor(settings, partnerId) : (settings.wallpaperAll || { kind: 'default', dim: 0 } as Wallpaper);
  const [dim, setDim] = useState(shown.kind === 'none' ? 0 : shown.dim);
  useEffect(() => { setDim(shown.kind === 'none' ? 0 : shown.dim); }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = async (value: Wallpaper, key: string) => {
    setBusy(key); setError('');
    try { await save(uid, { wallpaper: { scope, ...(scope === 'chat' ? { partnerId } : {}), value } }); }
    catch (err) { setError(friendlyError(err, 'Could not save the wallpaper. Try again.')); }
    finally { setBusy(''); }
  };
  const withDim = (value: Wallpaper): Wallpaper => (value.kind === 'none' ? value : { ...value, dim });
  const pick = async (files: FileList | null) => {
    const file = files?.[0];
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    const problem = photoPickProblem(file);
    if (problem) { setError(problem); return; }
    setBusy('photo'); setError('');
    try {
      const url = await uploadPhoto(file, 'echat/wallpapers');
      await save(uid, { wallpaper: { scope, ...(scope === 'chat' ? { partnerId } : {}), value: { kind: 'photo', url, dim: Math.max(dim, 20) } } });
      setDim(current => Math.max(current, 20));
    } catch (err) {
      setError(friendlyError(err, 'Could not upload this photo. Try again.'));
    } finally { setBusy(''); }
  };
  // Dim: the chat behind changes while sliding; saved when the finger lifts.
  const saveDim = () => { if (shown.kind !== 'none' && dim !== shown.dim) void apply({ ...shown, dim }, 'dim'); };
  const selected = (id: string) => (shown.kind === 'preset' && shown.id === id) || (id === 'echat' && shown.kind === 'default');

  return (
    <Sheet title="Chat wallpaper" onClose={onClose} testId="wallpaper-sheet">
      <div className="relative mx-4 mt-3 h-40 overflow-hidden rounded-lg border border-[#DADDE1] dark:border-white/10">
        <ChatWallpaperLayer wallpaper={shown.kind === 'none' ? shown : { ...shown, dim }} />
        <div className="relative flex h-full flex-col justify-center gap-2 px-3 text-[14px]">
          <span className="ec-bubble w-fit max-w-[75%] rounded-lg rounded-tl-none bg-white px-2.5 py-1.5 text-[#111B21] shadow-sm">Hi! How is it going?</span>
          <span className="ec-bubble ml-auto w-fit max-w-[75%] rounded-lg rounded-tr-none bg-[#D9FDD3] px-2.5 py-1.5 text-[#111B21] shadow-sm">All good, thanks</span>
        </div>
      </div>

      {partnerId && <div role="radiogroup" aria-label="Where to use this wallpaper" className="mx-4 mt-3 grid grid-cols-2 gap-1 rounded-lg bg-[#F0F2F5] p-1 dark:bg-white/10">
        {(['chat', 'all'] as const).map(value => (
          <button key={value} type="button" role="radio" aria-checked={scope === value} onClick={() => setScope(value)}
            className={`h-9 rounded-md text-sm font-semibold ${scope === value ? 'bg-white text-[#0B5C3F] shadow-sm dark:bg-[#3A3B3C] dark:text-white' : 'text-[#65676B] dark:text-slate-300'}`}>
            {value === 'chat' ? 'This chat only' : 'All chats'}
          </button>
        ))}
      </div>}
      <p className="mx-4 mt-1 text-xs text-[#65676B]">{scope === 'chat' ? `Only your chat with ${partnerName}.` : 'Every chat (chats with their own wallpaper go back to this one).'}</p>
      <Problem text={error} />

      <div className="grid grid-cols-5 gap-2 px-4 pt-3">
        {WALLPAPER_PRESETS.map(preset => (
          <button key={preset.id} type="button" onClick={() => void apply(withDim({ kind: 'preset', id: preset.id, dim: 0 }), preset.id)} disabled={Boolean(busy)} aria-label={`${preset.label} wallpaper`} aria-pressed={selected(preset.id)}
            className={`relative aspect-[3/4] overflow-hidden rounded-md border-2 ${selected(preset.id) ? 'border-[#0B5C3F]' : 'border-transparent'} disabled:opacity-70`}
            style={{ ...wallpaperStyle({ kind: 'preset', id: preset.id, dim: 0 }), backgroundSize: '48px 48px' }}>
            {busy === preset.id ? <span className="absolute inset-0 grid place-items-center bg-black/30 text-white"><Loader2 size={18} className="animate-spin" /></span>
              : selected(preset.id) && <span className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-[#0B5C3F] text-white"><Check size={13} strokeWidth={3} /></span>}
          </button>
        ))}
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2 px-4">
        <input ref={fileRef} type="file" accept={PHOTO_ACCEPT} className="hidden" data-testid="wallpaper-file" onChange={event => void pick(event.target.files)} />
        <button type="button" onClick={() => fileRef.current?.click()} disabled={Boolean(busy)} className="col-span-3 flex h-11 items-center justify-center gap-2 rounded-md bg-[#0B5C3F] text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-60">
          {busy === 'photo' ? <><Loader2 size={17} className="animate-spin" />Uploading photo…</> : <><ImagePlus size={18} />Upload from Gallery</>}
        </button>
        <button type="button" onClick={() => void apply({ kind: 'default', dim: 0 }, 'default')} disabled={Boolean(busy)} className="col-span-3 h-10 rounded-md bg-[#E4E6EB] text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-60 dark:bg-white/10 sm:col-span-1">Default</button>
        <button type="button" onClick={() => void apply({ kind: 'none' }, 'none')} disabled={Boolean(busy)} className="col-span-3 h-10 rounded-md bg-[#E4E6EB] text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-60 dark:bg-white/10 sm:col-span-2">Remove wallpaper</button>
      </div>

      <div className="px-4 pb-2 pt-4">
        <label htmlFor="wallpaper-dim" className="flex items-center justify-between text-sm font-semibold"><span>Dim</span><span className="text-[#65676B]">{shown.kind === 'none' ? 'No wallpaper' : `${dim}%`}</span></label>
        <input id="wallpaper-dim" type="range" min={0} max={80} step={5} value={dim} disabled={shown.kind === 'none' || Boolean(busy)} onChange={event => setDim(Number(event.target.value))}
          onPointerUp={saveDim} onKeyUp={saveDim} onTouchEnd={saveDim} className="mt-2 w-full accent-[#0B5C3F] disabled:opacity-40" />
        <p className="text-xs text-[#65676B]">Darkens the wallpaper so messages are easy to read.</p>
      </div>
    </Sheet>
  );
};

/* ------------------------------------------------------------------ mute */

export function muteLabel(until: number): string {
  if (until >= MUTE_ALWAYS) return 'Muted';
  return `Muted until ${new Date(until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
}

export const MuteSheet: React.FC<{ uid: string; partnerId: string; partnerName: string; onClose: () => void }> = ({ uid, partnerId, partnerName, onClose }) => {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const until = Number(getChatSettings(uid).muted?.[partnerId] || 0);
  const muted = until > Date.now();
  const choose = async (key: string, value: number | 'always' | null) => {
    setBusy(key); setError('');
    try { await save(uid, { mute: { partnerId, until: value } }); onClose(); }
    catch (err) { setError(friendlyError(err, 'Could not save. Try again.')); }
    finally { setBusy(''); }
  };
  return (
    <Sheet title={muted ? 'Notifications are muted' : 'Mute notifications'} onClose={onClose} testId="mute-sheet">
      <p className="px-4 pt-3 text-sm text-[#65676B]">{muted ? `${muteLabel(until)}. ` : ''}{`You won't get notifications or sounds for messages from ${partnerName}. Messages still arrive.`}</p>
      <Problem text={error} />
      <div className="py-2">
        {muted ? <Radio checked={false} label="Unmute" busy={Boolean(busy)} onClick={() => void choose('off', null)} /> : <>
          <Radio checked={false} label="8 hours" busy={Boolean(busy)} onClick={() => void choose('8h', Date.now() + 8 * 3600_000)} />
          <Radio checked={false} label="1 week" busy={Boolean(busy)} onClick={() => void choose('1w', Date.now() + 7 * 24 * 3600_000)} />
          <Radio checked={false} label="Always" busy={Boolean(busy)} onClick={() => void choose('always', 'always')} />
        </>}
      </div>
    </Sheet>
  );
};

/* ------------------------------------------------------------------ disappearing messages */

export const DISAPPEARING_OPTIONS: { seconds: number; label: string }[] = [
  { seconds: 24 * 3600, label: '24 hours' }, { seconds: 7 * 24 * 3600, label: '7 days' }, { seconds: 90 * 24 * 3600, label: '90 days' }, { seconds: 0, label: 'Off' }
];
export const disappearingLabel = (seconds: number) => DISAPPEARING_OPTIONS.find(option => option.seconds === seconds)?.label || 'Off';

export const DisappearingSheet: React.FC<{ uid: string; partnerId: string; partnerName: string; onClose: () => void }> = ({ uid, partnerId, partnerName, onClose }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = Number(getChatSettings(uid).disappearing?.[partnerId] || 0);
  const choose = async (seconds: number) => {
    if (seconds === current) { onClose(); return; }
    setBusy(true); setError('');
    try {
      await api.setDisappearingMessages(partnerId, seconds);
      const settings = getChatSettings(uid);
      const disappearing = { ...(settings.disappearing || {}) };
      if (seconds) disappearing[partnerId] = seconds; else delete disappearing[partnerId];
      setChatSettings(uid, { ...settings, disappearing });
      onClose();
    } catch (err) {
      setError(friendlyError(err, 'Could not save. Try again.'));
    } finally { setBusy(false); }
  };
  return (
    <Sheet title="Disappearing messages" onClose={onClose} testId="disappearing-sheet">
      <p className="px-4 pt-3 text-sm text-[#65676B]">{`New messages in this chat will be deleted for you and ${partnerName} after the time you choose. Messages sent before stay.`}</p>
      <Problem text={error} />
      <div role="radiogroup" className="py-2">
        {DISAPPEARING_OPTIONS.map(option => <Radio key={option.seconds} checked={current === option.seconds} label={option.label} busy={busy} onClick={() => void choose(option.seconds)} />)}
      </div>
    </Sheet>
  );
};

/* ------------------------------------------------------------------ general chat settings */

/** Font size + Enter is send (+ Theme in the chat sheet). Used in the chat's 3-dot menu and on the Settings page. */
export const ChatPreferencesControls: React.FC<{ uid: string; showTheme: boolean; showFont?: boolean; showEnter?: boolean }> = ({ uid, showTheme, showFont = true, showEnter = true }) => {
  const { theme, setTheme } = usePreferences();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const settings = getChatSettings(uid);
  const fontSize = settings.fontSize || 'medium';
  const enterIsSend = settings.enterIsSend !== false;
  const change = async (key: string, body: Record<string, unknown>) => {
    setBusy(key); setError('');
    try { await save(uid, body); }
    catch (err) { setError(friendlyError(err, 'Could not save. Try again.')); }
    finally { setBusy(''); }
  };
  const chooseTheme = async (next: ThemeChoice) => {
    setBusy('theme'); setError('');
    try { await save(uid, { theme: next }); setTheme(next); }
    catch (err) { setError(friendlyError(err, 'Could not save. Try again.')); }
    finally { setBusy(''); }
  };
  const previewSize = fontSize === 'small' ? 13 : fontSize === 'large' ? 17.5 : 14.5;
  return (
    <>
      <Problem text={error} />
      {showTheme && <>
      <p className="px-4 pb-1 pt-3 text-[15px] font-bold">Theme</p>
      <div role="radiogroup" aria-label="Theme">
        {([['light', 'Light'], ['dark', 'Dark'], ['system', 'System default']] as [ThemeChoice, string][]).map(([value, label]) => <Radio key={value} checked={theme === value} label={label} busy={Boolean(busy)} onClick={() => void chooseTheme(value)} />)}
      </div></>}
      {showFont && <>
      <p className="px-4 pb-1 pt-3 text-[15px] font-bold">Font size</p>
      <div role="radiogroup" aria-label="Font size">
        {([['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']] as const).map(([value, label]) => <Radio key={value} checked={fontSize === value} label={label} busy={Boolean(busy)} onClick={() => void change('font', { fontSize: value })} />)}
      </div>
      <div className="mx-4 mt-1 rounded-lg bg-[#EFEAE2] p-3 dark:bg-[#0B141A]">
        <span className="ec-bubble inline-block rounded-lg bg-white px-2.5 py-1.5 text-[#111B21] shadow-sm" style={{ fontSize: previewSize, lineHeight: 1.3 }}>This is how messages look</span>
      </div></>}
      {showEnter && <button type="button" role="switch" aria-checked={enterIsSend} onClick={() => void change('enter', { enterIsSend: !enterIsSend })} disabled={Boolean(busy)}
        className="mt-3 flex min-h-14 w-full items-center gap-3 px-4 text-left hover:bg-[#F0F2F5] disabled:opacity-60 dark:hover:bg-white/5">
        <span className="min-w-0 flex-1"><span className="block text-[15px] font-bold">Enter is send</span><span className="block text-xs text-[#65676B]">{enterIsSend ? 'Enter sends your message. Shift + Enter makes a new line.' : 'Enter makes a new line. Tap the send button to send.'}</span></span>
        <span className={`relative h-6 w-11 shrink-0 rounded-full transition ${enterIsSend ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}><span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${enterIsSend ? 'left-[22px]' : 'left-0.5'}`} /></span>
      </button>}
    </>
  );
};

export const GeneralChatSettingsSheet: React.FC<{ uid: string; onClose: () => void }> = ({ uid, onClose }) => (
  <Sheet title="Chat settings" onClose={onClose} testId="chat-settings-sheet"><ChatPreferencesControls uid={uid} showTheme /></Sheet>
);

/** Settings page > Chats: text size, Enter is send, wallpaper for all chats, muted chats (each one real and saved). */
export const ChatSettingsSection: React.FC<{ uid: string; showTheme?: boolean; showMuted?: boolean; showFont?: boolean; showEnter?: boolean; showWallpaper?: boolean }> = ({ uid, showTheme = false, showMuted = true, showFont = true, showEnter = true, showWallpaper = true }) => {
  const settings = useChatSettingsLive(uid);
  const [wallpaperOpen, setWallpaperOpen] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const now = Date.now();
  const muted = Object.entries(settings.muted || {}).filter(([, until]) => until > now);
  const all = settings.wallpaperAll || ({ kind: 'default', dim: 0 } as Wallpaper);
  useEffect(() => {
    if (!muted.length) return;
    let alive = true;
    // People and groups (a muted group shows its name too).
    Promise.all([api.getDmConversations(uid).catch(() => []), api.getChatGroups().catch(() => [])])
      .then(([list, groups]) => { if (alive) setNames({ ...Object.fromEntries(list.map(item => [item.user.id, item.user.name])), ...Object.fromEntries(groups.map(item => [item.group.id, item.group.name])) }); });
    return () => { alive = false; };
  }, [uid, muted.length]);
  const unmute = async (partnerId: string) => {
    setBusy(partnerId); setError('');
    try { await save(uid, { mute: { partnerId, until: null } }); }
    catch (err) { setError(friendlyError(err, 'Could not unmute. Try again.')); }
    finally { setBusy(''); }
  };
  const allLabel = all.kind === 'none' ? 'No wallpaper' : all.kind === 'photo' ? 'Your photo' : all.kind === 'preset' ? (WALLPAPER_PRESETS.find(item => item.id === all.id)?.label || 'Echat') : 'Echat default';
  return (
    <div data-testid="settings-chats" className="-mx-4 text-[#1A1A1A] dark:text-white">
      <ChatPreferencesControls uid={uid} showTheme={showTheme} showFont={showFont} showEnter={showEnter} />
      {showWallpaper && <button type="button" onClick={() => setWallpaperOpen(true)} className="mt-2 flex min-h-14 w-full items-center gap-3 px-4 text-left hover:bg-[#F0F2F5] dark:hover:bg-white/5">
        <span className="relative h-12 w-9 shrink-0 overflow-hidden rounded-md border border-[#DADDE1]"><ChatWallpaperLayer wallpaper={all} /></span>
        <span className="min-w-0 flex-1"><span className="block text-[15px] font-bold">Chat wallpaper</span><span className="block text-xs text-[#65676B]">{`All chats: ${allLabel}${all.kind !== 'none' && all.dim ? ` · ${all.dim}% dim` : ''}`}</span></span>
        <span className="text-sm font-semibold text-[#0B5C3F]">Change</span>
      </button>}
      {showMuted && <div className="px-4 pt-3" data-testid="muted-chats">
        <p className="text-[15px] font-bold">Muted chats</p>
        <Problem text={error} />
        {muted.length === 0 ? <p className="py-1 text-xs text-[#65676B]">No muted chats. Mute a chat from its 3-dot menu.</p> : (
          <ul className="mt-1 divide-y divide-[#E4E6EB] dark:divide-white/10">
            {muted.map(([partnerId, until]) => (
              <li key={partnerId} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{names[partnerId] || 'Chat'}</span><span className="block text-xs text-[#65676B]">{muteLabel(until)}</span></span>
                <button type="button" onClick={() => void unmute(partnerId)} disabled={busy === partnerId} className="rounded-md bg-[#E4E6EB] px-3 py-1.5 text-sm font-semibold hover:bg-[#D8DADF] disabled:opacity-60 dark:bg-white/10">{busy === partnerId ? 'Unmuting…' : 'Unmute'}</button>
              </li>
            ))}
          </ul>
        )}
      </div>}
      {wallpaperOpen && <WallpaperSheet uid={uid} onClose={() => setWallpaperOpen(false)} />}
    </div>
  );
};
