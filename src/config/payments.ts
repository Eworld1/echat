import { currentPlatform } from '../services/permissions';

/**
 * Monime payment links. They always open OUTSIDE eChat, in the phone's real browser (Chrome),
 * never inside the app or an in-app WebView: inside a WebView Monime loses its cookies and shows
 * "Missing CSRF session" after "Proceed To Pay". Wallet payments stay inside eChat.
 *
 * Always the original pay.monime.io link, opened only when the person taps Pay: Monime then creates a
 * FRESH checkout each time. eChat never stores, re-opens or pre-loads a checkout.monime.io address.
 */
/** Verification badge, fixed Le 150 (Monime counts in cents: 15000 = Le 150.00). */
export const MONIME_BADGE_LINK = 'https://pay.monime.io/084618345?amount=15000&checkout=true';
/** Add money to Wallet / gifts: any amount. */
export const MONIME_WALLET_LINK = 'https://pay.monime.io/084618345';
export const BADGE_PRICE = 150;

/** What the person is paying for, so eChat can show "I Have Paid" for it when they come back. */
export interface MonimePending {
  purpose: 'badge' | 'wallet' | 'gift';
  amount?: number;
  label: string;
  recipientId?: string;
  recipientName?: string;
}
const PENDING_KEY = 'echat_monime_pending';
const PENDING_MAX_AGE = 3 * 60 * 60 * 1000;
export const MONIME_PENDING_EVENT = 'echat:monime-pending';

export function readMonimePending(): (MonimePending & { at: number }) | null {
  try {
    const value = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null') as (MonimePending & { at: number }) | null;
    if (!value || !value.purpose || Date.now() - Number(value.at) > PENDING_MAX_AGE) return null;
    return value;
  } catch { return null; }
}
export function clearMonimePending(): void {
  try { localStorage.removeItem(PENDING_KEY); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(MONIME_PENDING_EVENT));
}

/** Facebook, Instagram, Messenger, TikTok, Snapchat, LINE… built-in browsers (Android WebViews say "; wv)"). */
export function isInAppBrowser(): boolean {
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|FB_IAB|Instagram|Messenger|musical_ly|TikTok|Snapchat|Line\/|; wv\)/i.test(ua);
}

/**
 * Opens a link in the real browser.
 * Android (eChat app, Chrome, or an in-app browser): an Android intent aimed at Chrome, so it opens in
 * the Chrome app with its own cookies; if Chrome is missing, the phone's browser opens the same link.
 * iPhone / computer: a new browser tab (or this tab if pop-ups are blocked).
 */
export function openExternal(url: string): void {
  const platform = currentPlatform();
  if (platform === 'android-app' || platform === 'android-browser') {
    const target = new URL(url);
    window.location.href = `intent://${target.host}${target.pathname}${target.search}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
    return;
  }
  // (No "noopener" flag: with it the browser always answers null, so a blocked pop-up can't be told apart.)
  const opened = window.open(url, '_blank');
  if (opened) opened.opener = null;
  else window.location.href = url; // pop-up blocked
}

/** Tap Pay: remember what is being paid, then open a fresh Monime checkout in the real browser. */
export function openMonime(url: string, pending: MonimePending): void {
  try { localStorage.setItem(PENDING_KEY, JSON.stringify({ ...pending, at: Date.now() })); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event(MONIME_PENDING_EVENT));
  openExternal(url);
}
