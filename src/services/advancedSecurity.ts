import { useEffect, useState } from 'react';

/**
 * Settings > Security & Privacy > Advanced Security, as saved on the account (the server is the truth).
 * A copy is kept on this phone so the chat list, Screenshot Block and PIN for Live & Payments work at once,
 * even before the server answers.
 */
export interface AdvancedView {
  defaultTimer: number;
  screenshotBlock: boolean;
  /** "Block screenshots in chats" (Echat Android app). Missing on copies saved before it existed = off. */
  chatScreenshotBlock?: boolean;
  viewOnce: boolean;
  loginLockdown: boolean;
  lockdownAvailable: boolean;
  lockdownUntil: number;
  pinForMoney: boolean;
  lockedChats: string[];
}

const KEY = (uid: string) => `echat_advanced_${uid}`;
export const ADVANCED_CHANGED_EVENT = 'echat:advanced-changed';
const currentUid = () => { try { return localStorage.getItem('echat_user_id') || ''; } catch { return ''; } };

export function readAdvanced(uid = currentUid()): AdvancedView | null {
  if (!uid) return null;
  try { const raw = localStorage.getItem(KEY(uid)); return raw ? JSON.parse(raw) as AdvancedView : null; } catch { return null; }
}
export function saveAdvanced(uid: string, view: AdvancedView | null | undefined): void {
  if (!uid || !view) return;
  try { localStorage.setItem(KEY(uid), JSON.stringify(view)); } catch { /* storage full: the server copy still counts */ }
  window.dispatchEvent(new Event(ADVANCED_CHANGED_EVENT));
}
export function useAdvanced(uid: string | undefined): AdvancedView | null {
  const [view, setView] = useState(() => readAdvanced(uid || ''));
  useEffect(() => {
    const update = () => setView(readAdvanced(uid || ''));
    update();
    window.addEventListener(ADVANCED_CHANGED_EVENT, update);
    return () => window.removeEventListener(ADVANCED_CHANGED_EVENT, update);
  }, [uid]);
  return view;
}

/* ---------- Locked Chats: opened with the PIN / fingerprint until Echat locks or closes ---------- */
const openedLockedChats = new Set<string>();
export const isLockedChatOpen = (partnerId: string) => openedLockedChats.has(partnerId);
export const openLockedChatForNow = (partnerId: string) => { openedLockedChats.add(partnerId); };
export const closeLockedChats = () => { openedLockedChats.clear(); };

/* ---------- Ask for the PIN (one dialog for the whole app: PinRequestHost) ---------- */
export const PIN_REQUEST_EVENT = 'echat:pin-request';
export interface PinRequest {
  title: string;
  message?: string;
  /** Fingerprint can answer too (Locked Chats). Payments / Go Live need the typed PIN (the server checks it). */
  allowFingerprint?: boolean;
  /** Check the typed PIN on this phone (Locked Chats) before answering. */
  checkLocally?: boolean;
  resolve: (answer: { pin?: string; fingerprint?: boolean } | null) => void;
}
export function requestPin(options: Omit<PinRequest, 'resolve'>): Promise<{ pin?: string; fingerprint?: boolean } | null> {
  return new Promise(resolve => {
    const event = new CustomEvent<PinRequest>(PIN_REQUEST_EVENT, { detail: { ...options, resolve }, cancelable: true });
    // No dialog mounted (should not happen): treat as cancelled instead of hanging.
    if (window.dispatchEvent(event)) resolve(null);
  });
}

/* ---------- Who has Screenshot Block on (their stories / profile are protected on my screen) ---------- */
const protectedCache = new Map<string, { on: boolean; at: number }>();
export function useProtectedUser(userId: string | undefined, known?: boolean): boolean {
  const [on, setOn] = useState(() => Boolean(known ?? (userId ? protectedCache.get(userId)?.on : false)));
  useEffect(() => {
    if (known !== undefined) { setOn(Boolean(known)); return; }
    if (!userId) { setOn(false); return; }
    const cached = protectedCache.get(userId);
    if (cached && Date.now() - cached.at < 5 * 60_000) { setOn(cached.on); return; }
    let alive = true;
    void import('./apiBase').then(({ apiUrl }) => fetch(apiUrl(`/api/users/${encodeURIComponent(userId)}/protected`), { cache: 'no-store' }))
      .then(res => res.ok ? res.json() : { protected: false })
      .then((body: { protected?: boolean }) => { protectedCache.set(userId, { on: Boolean(body.protected), at: Date.now() }); if (alive) setOn(Boolean(body.protected)); })
      .catch(() => { /* offline: no extra protection */ });
    return () => { alive = false; };
  }, [userId, known]);
  return on;
}
