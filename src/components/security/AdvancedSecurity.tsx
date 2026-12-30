import React, { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, EyeOff, Folder, Grip, Hourglass, Info, Loader2, Lock, MessageSquareLock, ScanEye, Shield, ShieldCheck, X } from 'lucide-react';
import { api, type SecurityView } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useBackButton } from '../../hooks/useBackButton';
import { openLockedChatForNow, requestPin, saveAdvanced } from '../../services/advancedSecurity';
import { avatarSrc } from '../UserAvatar';
import { nativeScreenBlocking } from '../../services/nativePrivacy';

/**
 * Settings > Security & Privacy > Advanced Security (built to the owner's photo): light grey page, one white
 * card per setting, light-blue circle icons, blue switches. Every switch is saved on the Echat server and
 * enforced there (server.ts "Advanced Security").
 */
// The main Echat app sets --ec-accent to Echat green; Echat Chat (no value) keeps this blue.
const BLUE = 'var(--ec-accent, #1877F2)';
const TIMERS: [number, string][] = [[24 * 3600, '24 hours'], [7 * 24 * 3600, '7 days'], [90 * 24 * 3600, '90 days'], [0, 'Off']];

const Circle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="grid h-[58px] w-[58px] shrink-0 place-items-center rounded-full bg-[#DCE8FB] dark:bg-[#1877F2]/20" style={{ color: BLUE }}>{children}</span>
);
const Switch: React.FC<{ on: boolean; label: string; onClick: () => void; busy?: boolean; disabled?: boolean }> = ({ on, label, onClick, busy, disabled }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick} disabled={busy || disabled}
    className="relative h-[34px] w-[58px] shrink-0 rounded-full transition disabled:opacity-50" style={{ backgroundColor: on ? BLUE : '#BCC0C4' }}>
    <span className={`absolute top-[3px] h-[28px] w-[28px] rounded-full bg-white shadow transition-all ${on ? 'left-[27px]' : 'left-[3px]'}`} />
  </button>
);
const Card: React.FC<{ children: React.ReactNode; testId: string; onClick?: () => void }> = ({ children, testId, onClick }) => {
  const cls = 'flex min-h-[92px] w-full items-center gap-4 rounded-[20px] bg-white px-4 py-4 text-left shadow-[0_2px_8px_rgba(0,0,0,0.07)] dark:bg-[#242526]';
  return onClick ? <button type="button" data-testid={testId} onClick={onClick} className={`${cls} hover:bg-[#FAFBFC]`}>{children}</button> : <div data-testid={testId} className={cls}>{children}</div>;
};
const Title: React.FC<{ title: string; hint?: React.ReactNode }> = ({ title, hint }) => (
  <span className="min-w-0 flex-1">
    <span className="block text-[19px] font-semibold leading-tight text-[#1A1A1A] dark:text-white">{title}</span>
    {hint && <span className="mt-1 block text-[15px] leading-snug text-[#65676B] dark:text-slate-300">{hint}</span>}
  </span>
);

export const AdvancedSecurity: React.FC<{ view: SecurityView; onView: (view: SecurityView) => void; onBack: () => void; onCreatePin: () => void }> = ({ view, onView, onBack, onCreatePin }) => {
  const { user } = useAuth();
  const advanced = view.advanced;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [info, setInfo] = useState(false);
  const [lockedList, setLockedList] = useState<null | { id: string; name: string; avatar: string }[]>(null);
  useBackButton(info, () => setInfo(false), 'advanced-e2e-info');
  useBackButton(lockedList !== null, () => setLockedList(null), 'advanced-locked-chats');

  const save = async (setting: string, value: unknown, pin?: string, done?: string) => {
    setBusy(setting); setError(''); setNotice('');
    try {
      const next = await api.advancedSetting(setting, value, pin);
      onView(next);
      if (user) saveAdvanced(user.id, next.advanced);
      if (done) setNotice(done);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save. Please try again.'); }
    finally { setBusy(''); }
  };
  const needPin = () => { if (view.appLock) return false; setError('Create your Echat PIN first. Locked Chats and PIN for Live & Payments use it.'); onCreatePin(); return true; };

  const togglePinForMoney = async () => {
    if (needPin()) return;
    if (!advanced.pinForMoney) { await save('pinForMoney', true, undefined, 'Echat will ask for your PIN before Go Live and before sending money.'); return; }
    const answer = await requestPin({ title: 'Enter your PIN to turn this off' });
    if (answer?.pin) await save('pinForMoney', false, answer.pin);
  };
  const openLockedChats = async () => {
    if (needPin()) return;
    const answer = await requestPin({ title: 'Open Locked Chats', allowFingerprint: true, checkLocally: true });
    if (!answer) return;
    setBusy('locked'); setError('');
    try { setLockedList((await api.securityCall<{ chats: { id: string; name: string; avatar: string }[] }>('/locked-chats', 'GET')).chats); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not load your locked chats.'); }
    finally { setBusy(''); }
  };
  const openChat = (id: string) => {
    openLockedChatForNow(id);
    window.history.pushState({ echatApp: true, tab: 'messages' }, '', `/messages?chat=${encodeURIComponent(id)}`);
    window.dispatchEvent(new Event('echat:navigate'));
  };

  const timerLabel = TIMERS.find(([seconds]) => seconds === advanced.defaultTimer)?.[1] || 'Off';
  const lockedCount = advanced.lockedChats.length;

  if (lockedList) return (
    <div className="-mx-4 min-h-[70vh] bg-[#F2F3F5] px-4 pb-24 dark:bg-[#18191A]" data-testid="locked-chats">
      <div className="relative flex items-center justify-center py-5">
        <button type="button" onClick={() => setLockedList(null)} aria-label="Back" className="absolute left-0 grid h-11 w-11 place-items-center rounded-full hover:bg-black/5" style={{ color: BLUE }}><ChevronLeft size={34} /></button>
        <h1 className="text-[26px] font-bold text-[#1A1A1A] dark:text-white">Locked Chats</h1>
      </div>
      {lockedList.length === 0 ? <p className="px-2 text-[15px] text-[#65676B]">No locked chats. To lock one, open the chat, tap ⋮ and choose Lock chat.</p> : (
        <div className="space-y-3">{lockedList.map(person => (
          <Card key={person.id} testId="locked-chat-row" onClick={() => openChat(person.id)}>
            <img src={avatarSrc(person.avatar, person.name)} data-avatar="" alt="" className="h-[58px] w-[58px] shrink-0 rounded-full object-cover" />
            <Title title={person.name} hint="Tap to open" />
            <ChevronRight size={24} className="text-[#8A8D91]" />
          </Card>
        ))}</div>
      )}
      <p className="mt-4 px-2 text-[13px] text-[#65676B]">Locked chats don't show in your chat list, and their notifications only say "New message". To remove a lock, open the chat, tap ⋮ and choose Remove chat lock.</p>
    </div>
  );

  return (
    <div className="-mx-4 min-h-[70vh] bg-[#F2F3F5] px-4 pb-24 dark:bg-[#18191A]" data-testid="advanced-security">
      <div className="relative flex items-center justify-center py-5">
        <button type="button" onClick={onBack} aria-label="Back" className="absolute left-0 grid h-11 w-11 place-items-center rounded-full hover:bg-black/5" style={{ color: BLUE }}><ChevronLeft size={34} /></button>
        <h1 className="text-[26px] font-bold text-[#1A1A1A] dark:text-white">Advanced Security</h1>
      </div>
      {error && <p role="alert" className="mb-3 rounded-xl bg-[#FDECEA] px-3 py-2 text-sm font-semibold text-[#C62828]">{error}</p>}
      {notice && <p role="status" className="mb-3 rounded-xl bg-[#E7F3FF] px-3 py-2 text-sm font-semibold text-[#1A1A1A]">{notice}</p>}

      <div className="space-y-4">
        <Card testId="adv-e2e">
          <Circle><ShieldCheck size={30} /></Circle>
          <Title title="End-to-End Encryption" hint="Messages are encrypted in transit and on our servers" />
          <button type="button" onClick={() => setInfo(true)} aria-label="How Echat protects your messages" className="grid h-11 w-11 shrink-0 place-items-center rounded-full" style={{ color: BLUE }}><Info size={30} /></button>
        </Card>

        <Card testId="adv-disappearing">
          <Circle><Hourglass size={28} /></Circle>
          <span className="min-w-0 flex-1">
            <span className="block text-[19px] font-semibold leading-tight text-[#1A1A1A] dark:text-white">Disappearing Messages</span>
            <span className="relative mt-1 inline-flex items-center gap-1.5 text-[16px] text-[#65676B] dark:text-slate-300">
              {busy === 'defaultTimer' ? <Loader2 size={15} className="animate-spin" /> : null}{timerLabel}<ChevronDown size={18} style={{ color: BLUE }} />
              <select value={advanced.defaultTimer} onChange={event => void save('defaultTimer', Number(event.target.value), undefined, Number(event.target.value) ? `New messages in your chats disappear after ${TIMERS.find(([s]) => s === Number(event.target.value))?.[1]}.` : 'Disappearing messages are off for new chats.')}
                aria-label="Disappearing messages" disabled={busy !== ''} className="absolute inset-0 cursor-pointer opacity-0">
                {TIMERS.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
              </select>
            </span>
          </span>
        </Card>

        <Card testId="adv-screenshot">
          <Circle><ScanEye size={28} /></Circle>
          <Title title="Screenshot Block" hint={<>
            Hides your chats, stories and profile photo when Echat is switched away from, and stops long-press saving of photos and videos.
            <span data-testid="adv-screenshot-limit" className="mt-1 block">Screenshot blocking works in the Echat Android/iPhone app only. Browser and PWA versions provide limited privacy protection.</span>
          </>} />
          <Switch on={advanced.screenshotBlock} label="Screenshot Block" busy={busy === 'screenshotBlock'} onClick={() => void save('screenshotBlock', !advanced.screenshotBlock, undefined, !advanced.screenshotBlock ? 'Screenshot Block is on. In a browser this gives limited privacy protection, not full screenshot blocking.' : '')} />
        </Card>

        <Card testId="adv-chat-screenshot">
          <Circle><MessageSquareLock size={28} /></Circle>
          <Title title="Block screenshots in chats" hint={nativeScreenBlocking()
            ? 'Screenshots and screen recordings of your open chats are blocked in this app.'
            : <span data-testid="adv-chat-screenshot-web">Screenshot blocking works in the Echat Android/iPhone app only.</span>} />
          <Switch on={Boolean(advanced.chatScreenshotBlock)} label="Block screenshots in chats" busy={busy === 'chatScreenshotBlock'} onClick={() => void save('chatScreenshotBlock', !advanced.chatScreenshotBlock, undefined, !advanced.chatScreenshotBlock ? (nativeScreenBlocking() ? 'Screenshots of your chats are now blocked in this app.' : 'Saved. Screenshots of your chats will be blocked when you use the Echat Android app.') : '')} />
        </Card>

        <Card testId="adv-view-once">
          <Circle><EyeOff size={28} /></Circle>
          <Title title="View Once" />
          <Switch on={advanced.viewOnce} label="View Once" busy={busy === 'viewOnce'} onClick={() => void save('viewOnce', !advanced.viewOnce, undefined, !advanced.viewOnce ? 'Photos and voice notes you send can be opened once, then they are deleted.' : '')} />
        </Card>

        <Card testId="adv-lockdown">
          <Circle><Shield size={28} fill="currentColor" /></Circle>
          <Title title="Suspicious Login Lockdown" hint={advanced.lockdownUntil > Date.now()
            ? <>Locked for new devices until {new Date(advanced.lockdownUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · <button type="button" className="font-semibold" style={{ color: BLUE }} onClick={() => void (async () => { setBusy('end'); try { const next = await api.securityCall('/lockdown/end'); onView(next); setNotice('Lockdown ended.'); } catch (err) { setError(err instanceof Error ? err.message : 'Could not end it.'); } finally { setBusy(''); } })()}>End now</button></>
            : advanced.lockdownAvailable ? undefined : 'Needs an email on your account'} />
          <Switch on={advanced.loginLockdown} label="Suspicious Login Lockdown" busy={busy === 'loginLockdown'} disabled={!advanced.lockdownAvailable && !advanced.loginLockdown}
            onClick={() => void save('loginLockdown', !advanced.loginLockdown, undefined, !advanced.loginLockdown ? 'If someone types a wrong password 3 times on a new device, your account locks for new devices and we email you a code.' : '')} />
        </Card>

        <Card testId="adv-locked-chats" onClick={() => void openLockedChats()}>
          <Circle><Folder size={28} fill="currentColor" /></Circle>
          <Title title="Locked Chats" />
          <span className="shrink-0 text-[16px] text-[#5B7BA6] dark:text-[#8AB4F8]">{busy === 'locked' ? <Loader2 size={18} className="animate-spin" /> : `${lockedCount} chat${lockedCount === 1 ? '' : 's'} hidden`}</span>
          <ChevronRight size={24} className="shrink-0 text-[#8A8D91]" />
        </Card>

        <Card testId="adv-pin-money">
          <Circle><Grip size={28} /></Circle>
          <Title title="PIN for Live & Payments" />
          <Switch on={advanced.pinForMoney} label="PIN for Live & Payments" busy={busy === 'pinForMoney'} onClick={() => void togglePinForMoney()} />
        </Card>
      </div>

      {info && (
        <div className="fixed inset-0 z-[97] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => setInfo(false)}>
          <div role="dialog" aria-modal="true" aria-label="How Echat protects your messages" data-testid="e2e-info" onClick={event => event.stopPropagation()} className="w-full max-w-md rounded-t-2xl bg-white p-5 text-[#1A1A1A] dark:bg-[#242526] dark:text-white sm:rounded-2xl">
            <div className="flex items-start gap-3"><Circle><Lock size={26} /></Circle><h3 className="flex-1 pt-3 text-[18px] font-bold">How Echat protects your messages</h3><button type="button" onClick={() => setInfo(false)} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5] dark:hover:bg-white/10"><X size={22} /></button></div>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-[15px] leading-snug">
              <li>Your messages travel to Echat encrypted (HTTPS), so people on the same Wi-Fi or network can't read them.</li>
              <li>They are kept on encrypted servers.</li>
              <li>Echat messages are <b>not end-to-end encrypted yet</b>: the Echat server can read them, for example for the E-Chat Assistant and to stop spam and abuse.</li>
              <li>For more privacy use Disappearing Messages, View Once and Locked Chats.</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdvancedSecurity;
