import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Camera, Check, Image as ImageIcon, Loader2, Mic } from 'lucide-react';
import { snoozePushPrompt } from '../services/push';
import {
  currentPlatform, finishPermissionsIntro, getPermissionStatus, howToAllow, onPermissionsChanged, permissionsIntroDone,
  requestPermission, type PermissionKind, type PermissionStatus
} from '../services/permissions';

interface Item<K = PermissionKind> { kind: K; icon: React.ReactNode; title: string; why: string }

const ITEMS: Item[] = [
  { kind: 'notifications', icon: <Bell size={26} />, title: 'Notifications', why: 'So you know when someone sends you a message, calls you, or likes your post, even when Echat is closed.' },
  { kind: 'microphone', icon: <Mic size={26} />, title: 'Microphone', why: 'For voice and video calls, voice messages, Voice Posts and going Live. Echat only listens while you use these.' },
  { kind: 'camera', icon: <Camera size={26} />, title: 'Camera', why: 'For video calls, taking photos in chat, stories and going Live. Echat only uses it while you use these.' }
];

const STATUS_TEXT: Record<PermissionStatus, string> = {
  on: 'On', off: 'Off', blocked: 'Blocked', missing: 'Not found on this device', unsupported: 'Not available here'
};

function useStatuses(): [Record<PermissionKind, PermissionStatus> | null, () => void] {
  const [statuses, setStatuses] = useState<Record<PermissionKind, PermissionStatus> | null>(null);
  const refresh = useCallback(() => {
    void Promise.all(ITEMS.map(item => getPermissionStatus(item.kind))).then(values =>
      setStatuses(Object.fromEntries(ITEMS.map((item, i) => [item.kind, values[i]])) as Record<PermissionKind, PermissionStatus>));
  }, []);
  useEffect(() => { refresh(); return onPermissionsChanged(refresh); }, [refresh]);
  return [statuses, refresh];
}

/**
 * First time on this device after login: one card per permission, with why we need it.
 * "Allow" opens the phone's / browser's own box; "Not now" goes to the next one. Never shown again
 * (Settings → Preferences → App permissions has them all).
 */
export const PermissionsWelcome: React.FC<{ userId: string | null }> = ({ userId }) => {
  const [steps, setSteps] = useState<Item<PermissionKind | 'photos'>[] | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!userId || permissionsIntroDone()) { setSteps(null); return; }
    let alive = true;
    // Wait a moment so it never covers the first screen while it loads.
    const timer = window.setTimeout(() => {
      void Promise.all(ITEMS.map(item => getPermissionStatus(item.kind))).then(values => {
        if (!alive) return;
        const todo = ITEMS.filter((_, i) => values[i] === 'off');
        if (!todo.length) { finishPermissionsIntro(); return; }
        snoozePushPrompt(); // the small "Turn on notifications?" card must not show on top of this
        setSteps([...todo, { kind: 'photos' as const, icon: <ImageIcon size={26} />, title: 'Photos and files', why: 'When you add a photo or file, your phone opens its gallery and you choose. Echat only sees the photos and files you pick, never the rest.' }]);
      });
    }, 2500);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [userId]);

  if (!steps || index >= steps.length) return null;
  const step = steps[index];
  const kind = step.kind;
  const next = () => {
    setNote('');
    if (index + 1 >= steps.length) { finishPermissionsIntro(); setSteps(null); } else setIndex(index + 1);
  };
  const allow = async () => {
    setBusy(true); setNote('');
    if (kind === 'photos') return;
    const result = await requestPermission(kind);
    setBusy(false);
    if (result === 'on' || result === 'missing' || result === 'unsupported') { next(); return; }
    setNote(result === 'blocked' ? `It's blocked. You can turn it on later in Settings → Preferences → App permissions.` : 'Not allowed this time. You can turn it on later in Settings.');
  };

  return (
    <div className="ec-human fixed inset-0 z-[8000] grid place-items-center bg-black/55 p-4" role="presentation">
      <section role="dialog" aria-modal="true" aria-labelledby="perm-title" aria-describedby="perm-why" className="w-full max-w-sm overflow-hidden rounded-2xl bg-white text-[#1A1A1A]">
        <div className="px-6 pb-6 pt-7 text-center">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-[#E7F1EC] text-[#0B5C3F]">{step.icon}</span>
          <p className="mt-4 text-xs font-semibold text-[#65676B]">Step {index + 1} of {steps.length}</p>
          <h2 id="perm-title" className="mt-1 text-xl font-bold">{kind === 'photos' ? step.title : `Allow ${step.title}?`}</h2>
          <p id="perm-why" className="mt-2 text-[15px] leading-6 text-[#3A3B3C]">{step.why}</p>
          {note && <p role="status" className="mt-3 rounded-lg bg-[#F0F2F5] px-3 py-2 text-sm text-[#1A1A1A]">{note}</p>}
          <div className="mt-6 flex gap-2">
            {kind === 'photos'
              ? <button type="button" onClick={next} className="h-12 flex-1 rounded-xl bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]">Got it</button>
              : <>
                  <button type="button" onClick={next} disabled={busy} className="h-12 flex-1 rounded-xl bg-[#E4E6EB] text-[15px] font-semibold hover:bg-[#D8DADF]">{note ? 'Next' : 'Not now'}</button>
                  {!note && <button type="button" onClick={() => void allow()} disabled={busy} className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-70">{busy ? <Loader2 size={18} className="animate-spin" /> : null}Allow</button>}
                </>}
          </div>
        </div>
      </section>
    </div>
  );
};

/** Settings → Preferences → App permissions: what is ON / OFF, and a way to turn each on again. */
export const AppPermissionsCard: React.FC = () => {
  const [statuses, refresh] = useStatuses();
  const [busy, setBusy] = useState<PermissionKind | null>(null);
  const [help, setHelp] = useState<PermissionKind | null>(null);
  const platform = currentPlatform();

  const turnOn = async (kind: PermissionKind) => {
    setBusy(kind); setHelp(null);
    const result = await requestPermission(kind);
    setBusy(null);
    if (result === 'blocked') setHelp(kind);
    refresh();
  };

  return (
    <div className="overflow-hidden rounded-md border border-[#DADDE1]">
      {ITEMS.map(item => {
        const status = statuses?.[item.kind];
        const on = status === 'on';
        return (
          <div key={item.kind} className="border-b border-[#E4E6EB] p-3 last:border-b-0">
            <div className="flex items-center gap-3">
              <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${on ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-[#65676B]'}`}>{React.cloneElement(item.icon as React.ReactElement<{ size: number }>, { size: 20 })}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-bold text-[#1A1A1A]">{item.title}</p>
                <p className={`text-xs font-semibold ${on ? 'text-[#0B5C3F]' : status === 'blocked' ? 'text-[#C62828]' : 'text-[#65676B]'}`}>{status ? STATUS_TEXT[status] : 'Checking…'}</p>
              </div>
              {on && <Check size={20} className="text-[#0B5C3F]" aria-label="On" />}
              {status === 'off' && <button type="button" disabled={busy === item.kind} onClick={() => void turnOn(item.kind)} className="flex h-9 items-center gap-1.5 rounded-lg bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-70">{busy === item.kind && <Loader2 size={14} className="animate-spin" />}Turn on</button>}
              {status === 'blocked' && <button type="button" onClick={() => setHelp(help === item.kind ? null : item.kind)} className="h-9 rounded-lg bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">How to turn on</button>}
            </div>
            <p className="mt-1.5 pl-[52px] text-xs leading-5 text-[#65676B]">{item.why}</p>
            {help === item.kind && status === 'blocked' && <p role="status" className="mt-2 ml-[52px] rounded-lg bg-[#F0F2F5] p-3 text-sm leading-6 text-[#1A1A1A]">{howToAllow(item.kind, platform)}<button type="button" onClick={refresh} className="mt-2 block font-semibold text-[#0B5C3F] hover:underline">I turned it on, check again</button></p>}
          </div>
        );
      })}
      <div className="p-3">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#F0F2F5] text-[#65676B]"><ImageIcon size={20} /></span>
          <div className="min-w-0 flex-1"><p className="text-sm font-bold text-[#1A1A1A]">Photos and files</p><p className="text-xs font-semibold text-[#65676B]">You choose each time</p></div>
        </div>
        <p className="mt-1.5 pl-[52px] text-xs leading-5 text-[#65676B]">Your phone opens its gallery when you add a photo or file. Echat only sees what you pick. Nothing to turn on.</p>
      </div>
    </div>
  );
};
