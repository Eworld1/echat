import { currentPlatform } from '../services/permissions';

/**
 * Monime payment links. They always open OUTSIDE eChat (the phone's browser), never inside the app,
 * as Google Play requires. Wallet payments stay inside eChat.
 */
/** Verification badge, fixed Le 150 (Monime counts in cents: 15000 = Le 150.00). */
export const MONIME_BADGE_LINK = 'https://pay.monime.io/084618345?amount=15000&checkout=true';
/** Add money to Wallet / gifts: any amount. */
export const MONIME_WALLET_LINK = 'https://pay.monime.io/084618345';
export const BADGE_PRICE = 150;

/**
 * Opens a link in the external browser.
 * Android app: an Android "intent" link, so the phone's browser (or the Monime app) opens it, not eChat.
 * Website / iPhone / computer: a new browser tab.
 */
export function openExternal(url: string): void {
  if (currentPlatform() === 'android-app') {
    const target = new URL(url);
    const intent = `intent://${target.host}${target.pathname}${target.search}#Intent;scheme=https;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;S.browser_fallback_url=${encodeURIComponent(url)};end`;
    window.location.href = intent;
    return;
  }
  // (No "noopener" flag: with it the browser always answers null, so a blocked pop-up can't be told apart.)
  const opened = window.open(url, '_blank');
  if (opened) opened.opener = null;
  else window.location.href = url; // pop-up blocked
}
