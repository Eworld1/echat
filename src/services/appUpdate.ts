import { useSyncExternalStore } from 'react';

/**
 * "New update available" (like Facebook): the app never reloads by itself.
 *
 * Every website build gets new file names (/assets/main-AbC123.js). Now and then (and when the app comes
 * back to the screen) we look at the live page; if its main file name is different from the one this tab
 * is running, a new version is out and a small toast offers "Refresh". Nothing else changes until the
 * person refreshes or opens the app again, so a chat in progress is never interrupted.
 */
const CHECK_EVERY_MS = 5 * 60 * 1000;
const ENTRY = /\/assets\/(main|index|messenger|chat)-[A-Za-z0-9_-]+\.js/;

let available = false;
let started = false;
let checking = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

/** The main file this tab is running, e.g. "/assets/main-AbC123.js" (empty in dev mode). */
function runningEntry(): string {
  if (typeof document === 'undefined') return '';
  for (const script of Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'))) {
    const match = script.src.match(ENTRY);
    if (match) return match[0];
  }
  return '';
}

/** Mark that a new version is out (also used when a page of the old version can no longer load). */
export function markUpdateAvailable(): void {
  if (available) return;
  available = true;
  emit();
}

/** Look at the live page once. Never throws; quiet when offline. */
export async function checkForUpdate(): Promise<boolean> {
  const current = runningEntry();
  if (!current || checking || available) return available;
  checking = true;
  try {
    // Compare with the same app's live page: Echat Chat (/chat, older /messenger) or the main app. Decided by the
    // address (both apps' build files can be called main-….js, so the file name can't tell them apart).
    const path = window.location.pathname;
    const page = /^\/chat(\/|$)/.test(path) ? '/chat' : /^\/messenger(\/|$)/.test(path) ? '/messenger' : '/home';
    const res = await fetch(page, { cache: 'no-store', credentials: 'same-origin' });
    if (!res.ok) return available;
    const live = (await res.text()).match(ENTRY)?.[0] || '';
    if (live && live !== current) markUpdateAvailable();
  } catch {
    /* offline or busy: try again later */
  } finally {
    checking = false;
  }
  return available;
}

/** Starts the background check (production only). */
export function startUpdateChecks(): void {
  if (started || typeof window === 'undefined' || !import.meta.env.PROD) return;
  started = true;
  window.setInterval(() => { void checkForUpdate(); }, CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void checkForUpdate(); });
  window.setTimeout(() => { void checkForUpdate(); }, 60 * 1000);
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useUpdateAvailable(): boolean {
  return useSyncExternalStore(subscribe, () => available, () => false);
}
