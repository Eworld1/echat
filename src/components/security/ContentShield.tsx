import React, { useEffect, useState } from 'react';
import { EyeOff } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { useAdvanced } from '../../services/advancedSecurity';

/**
 * Screenshot Block (Advanced Security). A website / Trusted Web Activity cannot switch off the phone's own
 * screenshot button, so eChat does everything it really can:
 * - eChat is covered the moment it goes to the background or loses focus (app switcher preview, most
 *   computer snipping tools);
 * - the PrintScreen key (and Cmd+Shift on a Mac) covers it at once and empties the clipboard;
 * - photos / videos can't be long-pressed, dragged or right-clicked to save;
 * - in a chat, the other person is told when a screenshot key is pressed.
 * It is on when the person turned it on, or while they look at the chat / profile / story of someone who did.
 */
const PROTECT_EVENT = 'echat:content-protection';
let protectedViews = 0;
let protectedChatPartner = '';

/** Protect the screen while a chat / profile / story of someone with Screenshot Block on is open. */
export function useContentProtection(active: boolean, chatPartnerId = '') {
  useEffect(() => {
    if (!active) return;
    protectedViews += 1;
    if (chatPartnerId) protectedChatPartner = chatPartnerId;
    window.dispatchEvent(new Event(PROTECT_EVENT));
    return () => {
      protectedViews = Math.max(0, protectedViews - 1);
      if (chatPartnerId && protectedChatPartner === chatPartnerId) protectedChatPartner = '';
      window.dispatchEvent(new Event(PROTECT_EVENT));
    };
  }, [active, chatPartnerId]);
}
/** The chat now open (for "X tried to take a screenshot" even when only I have Screenshot Block on). */
export function setOpenChatPartner(partnerId: string) { protectedChatPartner = partnerId; }

export const ContentShield: React.FC = () => {
  const { user } = useAuth();
  const advanced = useAdvanced(user?.id);
  const [others, setOthers] = useState(protectedViews > 0);
  const [covered, setCovered] = useState(false);
  const [notice, setNotice] = useState('');
  const on = Boolean(user && (advanced?.screenshotBlock || others));

  useEffect(() => {
    const update = () => setOthers(protectedViews > 0);
    window.addEventListener(PROTECT_EVENT, update);
    return () => window.removeEventListener(PROTECT_EVENT, update);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('ec-protect', on);
    if (!on) { setCovered(false); return; }
    const cover = () => setCovered(true);
    const uncover = () => { if (document.visibilityState === 'visible' && document.hasFocus()) setCovered(false); };
    const onVisibility = () => { if (document.visibilityState === 'hidden') cover(); else uncover(); };
    const flash = (message: string) => {
      setCovered(true); setNotice(message);
      void navigator.clipboard?.writeText('').catch(() => {});
      if (protectedChatPartner) void api.reportScreenshot(protectedChatPartner);
      window.setTimeout(() => { setNotice(''); uncover(); }, 2500);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'PrintScreen' || event.code === 'PrintScreen') { event.preventDefault(); flash('Screenshots are blocked in eChat'); }
      else if (event.metaKey && event.shiftKey && ['3', '4', '5', 's', 'S'].includes(event.key)) flash('Screenshots are blocked in eChat');
    };
    const noSave = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (target && target.closest('img, video, canvas, [data-protect]')) event.preventDefault();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', cover);
    window.addEventListener('focus', uncover);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    document.addEventListener('contextmenu', noSave, true);
    document.addEventListener('dragstart', noSave, true);
    return () => {
      root.classList.remove('ec-protect');
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', cover);
      window.removeEventListener('focus', uncover);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      document.removeEventListener('contextmenu', noSave, true);
      document.removeEventListener('dragstart', noSave, true);
    };
  }, [on]);

  if (!on || !covered) return null;
  return (
    <div data-testid="screenshot-shield" aria-hidden={!notice} className="fixed inset-0 z-[9800] flex flex-col items-center justify-center bg-white text-[#1A1A1A] dark:bg-[#18191A] dark:text-white">
      <span className="grid h-16 w-16 place-items-center rounded-full bg-[#E7F0FD]" style={{ color: '#1877F2' }}><EyeOff size={30} /></span>
      <p className="mt-3 text-[16px] font-semibold">{notice || 'eChat is hidden'}</p>
      {!notice && <p className="mt-1 text-sm text-[#65676B]">Screenshot Block is on. Tap to come back.</p>}
    </div>
  );
};
