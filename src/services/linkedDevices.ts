/**
 * Echat Chat > Linked devices (server/devicePairing.ts).
 * - The NEW device (not logged in): start a pairing (QR code + 8-letter code), wait for approval, then collect
 *   a one-time sign-in for the same account (it becomes its own device session).
 * - The owner's phone (logged in): look at a scanned / typed code, then approve or cancel.
 * The QR code only holds a random pairing id: nothing in it can log anyone in.
 */
import { signInWithCustomToken } from 'firebase/auth';
import { apiUrl } from './apiBase';
import { auth } from './firebase';
import { deviceId, privateHeaders, readResponse } from './api';

async function open<T>(path: string, body: Record<string, unknown>, fallback: string): Promise<T> {
  const res = await fetch(apiUrl(`/api/link-pair/${path}`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  return readResponse<T>(res, fallback);
}
async function owner<T>(path: string, body: Record<string, unknown>, fallback: string): Promise<T> {
  const res = await fetch(apiUrl(`/api/link-device/${path}`), { method: 'POST', headers: await privateHeaders(), cache: 'no-store', body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  return readResponse<T>(res, fallback);
}

export const QR_PREFIX = 'echat-link:';
export interface Pairing { pairingId: string; code: string; secret: string; expiresAt: number; ttlMs: number }
export type PairingStatus = 'waiting' | 'approved' | 'used' | 'cancelled' | 'expired';

// ---------- The new device ----------
export const startPairing = () => open<Pairing>('start', { deviceId: deviceId() }, 'Could not make a QR code. Please try again.');
export const pairingStatus = (pairing: Pairing) => open<{ status: PairingStatus; expiresAt: number; scanned: boolean }>('status', { pairingId: pairing.pairingId, secret: pairing.secret }, 'Could not check the QR code.');
export const cancelPairing = (pairing: Pairing) => open('cancel', { pairingId: pairing.pairingId, secret: pairing.secret }, '').catch(() => undefined);
/** Approved on the phone: sign in to the same account on this device (Firebase; the app then opens the chats). */
export async function finishPairing(pairing: Pairing): Promise<void> {
  const { token } = await open<{ token: string; userId: string }>('claim', { pairingId: pairing.pairingId, secret: pairing.secret, deviceId: deviceId() }, 'Could not link this device. Please try again.');
  await signInWithCustomToken(auth, token);
}

// ---------- The owner's phone ----------
export interface PairingDevice { name: string; country: string; userAgent: string }
export const inspectPairing = (scanned: { pairingId?: string; code?: string }) =>
  owner<{ pairingId: string; device: PairingDevice; expiresAt: number }>('inspect', scanned, 'This QR code is not valid. Ask for a new one on the other device.');
export const approvePairing = (pairingId: string) => owner<{ approved: boolean; device: PairingDevice }>('approve', { pairingId }, 'Could not link the device. Please try again.');
export const cancelApproval = (pairingId: string) => owner('cancel', { pairingId }, '').catch(() => undefined);

/** "Chrome on Android", "Safari on iPhone"… from the browser's user agent (only for showing). */
export function describeBrowser(userAgent: string): { browser: string; platform: string; type: 'phone' | 'tablet' | 'computer' } {
  const ua = userAgent || '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const platform = /Android/.test(ua) ? 'Android' : /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Unknown';
  const type = /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua)) ? 'tablet' : /Mobile|iPhone|Android/.test(ua) ? 'phone' : 'computer';
  return { browser, platform, type };
}
