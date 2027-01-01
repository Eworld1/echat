/**
 * App Lock (Security & Privacy): open Echat with a PIN or the phone's fingerprint / face.
 * - The PIN never leaves the phone as plain text: it is turned into a PBKDF2 hash here (with a random salt);
 *   the account keeps salt + hash so the lock follows the person to their other phones, and a copy is kept
 *   on this phone so the lock also works offline.
 * - Fingerprint / face uses the phone's own lock: in the Echat Android app, Android's own biometric prompt
 *   (EchatBiometric plugin, BiometricPrompt); in a browser, WebAuthn (platform authenticator with user
 *   verification, e.g. Face ID in Safari, Windows Hello). The phone checks the finger / face, Echat only gets
 *   "verified". Nothing is simulated: without a real check, only the PIN unlocks.
 */
import { nativeCall, nativePlugin } from './nativeApp';

export interface AppLockConfig { pinSalt: string; pinHash: string; fingerprint: boolean; autoLockSeconds: number; enabled?: boolean }

/** App Lock is on: a PIN, and either the App lock switch (Echat Chat) or, for older saves, Fingerprint. */
export const lockIsOn = (config: AppLockConfig | null | undefined) => Boolean(config?.pinHash && (config.enabled ?? config.fingerprint));

/** Echat Chat lock timing choices (seconds in the background; 0 = as soon as Echat is left). */
export const LOCK_AFTER = [{ seconds: 0, label: 'Immediately' }, { seconds: 60, label: 'After 1 minute' }, { seconds: 900, label: 'After 15 minutes' }, { seconds: 3600, label: 'After 1 hour' }] as const;

const NATIVE = 'EchatBiometric';
const NATIVE_MARK = 'native';
const nativeBiometric = () => nativePlugin(NATIVE);

/** While Echat itself opens a system screen (the fingerprint prompt, a file / photo picker), leaving is not "leaving". */
let holdUntil = 0;
export const holdAppLock = (ms = 60_000) => { holdUntil = Date.now() + ms; };
export const releaseAppLock = () => { holdUntil = 0; };
export const appLockHeld = () => Date.now() < holdUntil;

const CONFIG_KEY = (uid: string) => `echat_app_lock_${uid}`;
const CREDENTIAL_KEY = (uid: string) => `echat_app_lock_cred_${uid}`;
export const APP_LOCK_CHANGED_EVENT = 'echat:app-lock-changed';

const toHex = (buffer: ArrayBuffer | Uint8Array) => Array.from(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)).map(byte => byte.toString(16).padStart(2, '0')).join('');
const fromHex = (hex: string) => new Uint8Array((hex.match(/.{2}/g) || []).map(pair => parseInt(pair, 16)));
const b64url = (buffer: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));

export const newSalt = () => toHex(crypto.getRandomValues(new Uint8Array(16)));

export async function hashPin(pin: string, saltHex: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: 150_000 }, key, 256);
  return toHex(bits);
}

export const validPin = (pin: string) => /^\d{4}$/.test(pin);

export function readLockConfig(uid: string | undefined | null): AppLockConfig | null {
  if (!uid) return null;
  try { const raw = localStorage.getItem(CONFIG_KEY(uid)); return raw ? JSON.parse(raw) as AppLockConfig : null; } catch { return null; }
}
export function saveLockConfig(uid: string, config: AppLockConfig | null): void {
  try {
    if (config) localStorage.setItem(CONFIG_KEY(uid), JSON.stringify(config));
    else { localStorage.removeItem(CONFIG_KEY(uid)); localStorage.removeItem(CREDENTIAL_KEY(uid)); }
  } catch { /* storage full: the lock still loads from the account */ }
  window.dispatchEvent(new Event(APP_LOCK_CHANGED_EVENT));
}

/** This phone can check a fingerprint / face (Android fingerprint, Face ID, Windows Hello…). */
export async function biometricAvailable(): Promise<boolean> {
  if (nativeBiometric()) {
    try { return Boolean((await nativeCall<{ available?: boolean }>(NATIVE, 'isAvailable')).available); } catch { return false; }
  }
  try {
    return typeof window !== 'undefined' && 'PublicKeyCredential' in window
      && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch { return false; }
}
export const hasDeviceBiometric = (uid: string) => { try { return Boolean(localStorage.getItem(CREDENTIAL_KEY(uid))); } catch { return false; } };

/** What this phone can use, for the wording ("fingerprint", "face", "fingerprint or face"). */
export async function biometricKinds(): Promise<{ fingerprint: boolean; face: boolean }> {
  if (!nativeBiometric()) return { fingerprint: true, face: false };
  try { const result = await nativeCall<{ fingerprint?: boolean; face?: boolean }>(NATIVE, 'isAvailable'); return { fingerprint: Boolean(result.fingerprint), face: Boolean(result.face) }; }
  catch { return { fingerprint: false, face: false }; }
}

/** Set up the fingerprint / face on THIS phone (the phone asks for the finger / face now). */
export async function registerBiometric(uid: string, name: string): Promise<void> {
  if (nativeBiometric()) {
    if (!(await verifyNative('Turn on unlock with fingerprint or face'))) throw new Error('Fingerprint was not set up.');
    localStorage.setItem(CREDENTIAL_KEY(uid), NATIVE_MARK);
    return;
  }
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Echat', id: window.location.hostname },
      user: { id: new TextEncoder().encode(uid.slice(0, 64)), name: name || 'Echat', displayName: name || 'Echat' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60_000,
      attestation: 'none'
    }
  }) as PublicKeyCredential | null;
  if (!credential) throw new Error('Fingerprint was not set up.');
  localStorage.setItem(CREDENTIAL_KEY(uid), b64url(credential.rawId));
}

/** Android's own prompt (Echat Android app). True only when Android confirmed the finger / face. */
async function verifyNative(title: string): Promise<boolean> {
  holdAppLock();
  try { return (await nativeCall<{ verified?: boolean }>(NATIVE, 'verify', { title, subtitle: 'Use your fingerprint or face', cancel: 'Use PIN' })).verified === true; }
  catch { return false; }
  finally { holdAppLock(3000); }
}

/** Ask the phone to check the fingerprint / face. True only when the phone confirmed it. */
export async function verifyBiometric(uid: string): Promise<boolean> {
  const id = localStorage.getItem(CREDENTIAL_KEY(uid));
  if (!id) return false;
  if (id === NATIVE_MARK) return nativeBiometric() ? verifyNative('Unlock Echat') : false;
  holdAppLock();
  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: [{ type: 'public-key', id: fromB64url(id), transports: ['internal'] }],
        userVerification: 'required',
        timeout: 60_000
      }
    }) as PublicKeyCredential | null;
    const flags = assertion ? new Uint8Array((assertion.response as AuthenticatorAssertionResponse).authenticatorData)[32] : 0;
    return Boolean(assertion) && (flags & 0x04) !== 0; // UV flag: the phone really checked the finger / face
  } catch { return false; } finally { holdAppLock(3000); }
}
export const forgetBiometric = (uid: string) => { try { localStorage.removeItem(CREDENTIAL_KEY(uid)); } catch { /* ignore */ } };
