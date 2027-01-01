import crypto from 'node:crypto';
import { deviceName } from './placeRules.js';

/**
 * Login security (Facebook / WhatsApp style), all checked on the server:
 * - 2-step login: an authenticator app (TOTP, RFC 6238: Google Authenticator, Microsoft Authenticator…)
 *   and / or a code sent by email, plus one-time recovery codes. A new device can do nothing until it
 *   enters a code.
 * - Sessions: every phone / browser that uses the account ("Where you're logged in"), with log out per
 *   device and "log out of all other devices"; a logged-out device is refused by the server.
 * - Login history (last 20) and login alerts for new devices.
 * Secrets never leave the server: the authenticator secret is stored encrypted, codes only as hashes.
 */

export interface SessionRecord {
  id: string;              // the device id the app sends (x-device-id)
  name: string;            // "Android phone (Chrome)"
  ip: string;              // shown masked
  country: string;         // from the network's country header when there is one
  createdAt: number;
  lastSeen: number;
  revokedAt?: number;      // logged out from Security settings: refused until a new login on that device
  twoFactorOkAt?: number;  // this device passed the 2-step check
  authTime?: number;       // when this device's current login happened (from its token): unlinking refuses that login everywhere
  linked?: boolean;        // added with Linked devices > Link a device (QR), approved from another of the owner's devices
}

export interface LoginEvent { at: number; deviceId: string; name: string; ip: string; country: string; kind: 'login' | 'password-changed' | '2fa-on' | '2fa-off' | 'logout-device' | 'logout-others' | 'device-linked' }

export interface AccountSecurity {
  totpSecret?: string;       // encrypted
  totpPending?: string;      // encrypted, waiting for the first code
  totpEnabled?: boolean;
  totpLastStep?: number;     // a code can only be used once
  emailCodes?: boolean;      // 2-step with codes sent by email
  recoveryCodes?: string[];  // sha256 of each unused code
  loginAlerts?: boolean;     // default ON
  sessions?: Record<string, SessionRecord>;
  history?: LoginEvent[];
  /** App Lock: PIN (PBKDF2 hash made on the phone, so the lock works offline), fingerprint, auto-lock. */
  /**
   * enabled: App Lock on (PIN, plus fingerprint / face when `fingerprint`). Older saves have no `enabled`:
   * then the lock is on exactly when fingerprint is on (as before).
   */
  appLock?: { pinSalt: string; pinHash: string; fingerprint: boolean; autoLockSeconds: number; updatedAt: number; enabled?: boolean };
  /** "Report a problem or a person" sent from Security & Privacy (also sent to the admins' bell). */
  reports?: { id: string; at: number; type: string; subject: string; details: string }[];
  /** Settings > Security & Privacy > Advanced Security. */
  advanced?: AdvancedSecurity;
  /** The calendar day (UTC, which is Sierra Leone time) the "Verify your email" reminder was last shown. */
  emailReminderDay?: string;
  /** Wrong passwords reported from devices that are not logged in to this account (Suspicious Login Lockdown). */
  failedLogins?: Record<string, { count: number; first: number; name: string }>;
  /** 3 wrong passwords from a new device: for 24 hours every NEW device must enter a code emailed to the owner. */
  lockdown?: { at: number; device: string };
  /** Logins of devices that were logged out / unlinked: refused even without a device id (newest 100). */
  revokedAuthTimes?: number[];
}

export interface AdvancedSecurity {
  /** Seconds new messages live in chats where no timer was chosen (0 = off). */
  defaultTimer?: number;
  screenshotBlock?: boolean;
  /** "Block screenshots in chats": the Echat Android app blocks screenshots / screen recording of my open chats (off by default). */
  chatScreenshotBlock?: boolean;
  /** Photos and voice notes this person sends in chats can be opened once, then they are removed. */
  viewOnce?: boolean;
  loginLockdown?: boolean;
  /** Ask for the App Lock PIN before Go Live and before sending money. */
  pinForMoney?: boolean;
  /** Chats hidden from the chat list; opened with the PIN / fingerprint. */
  lockedChats?: string[];
}

export const LOCKDOWN_MS = 24 * 3600_000;
export const lockdownActive = (security: AccountSecurity | undefined, now = Date.now()) => Boolean(security?.lockdown && now - security.lockdown.at < LOCKDOWN_MS);

/** The same PBKDF2 the phone uses for the App Lock PIN (appLock.ts): 150 000 rounds of SHA-256, 32 bytes. */
export function pinHashOf(pin: string, saltHex: string): Promise<string> {
  return new Promise(resolve => crypto.pbkdf2(pin, Buffer.from(saltHex, 'hex'), 150_000, 32, 'sha256', (error, key) => resolve(error ? '' : key.toString('hex'))));
}

const KEY_SOURCE = process.env.ACCOUNT_SECURITY_KEY || process.env.FIREBASE_SERVICE_ACCOUNT_JSON || 'dev-only-key';
const KEY = crypto.createHash('sha256').update(`echat-account-security:${KEY_SOURCE}`).digest();
const sha = (value: string) => crypto.createHash('sha256').update(`echat-codes:${value}`).digest('hex');

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}
export function decryptSecret(stored: string | undefined): string {
  if (!stored) return '';
  try {
    const [iv, tag, data] = stored.split('.').map(part => Buffer.from(part, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch { return ''; }
}

// ---------------- TOTP (RFC 6238, 30 s, 6 digits) ----------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buffer: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(text: string): Buffer {
  const clean = text.replace(/=+$/, '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0; const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | B32.indexOf(char); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const code = ((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString();
  return code.padStart(6, '0');
}
/** The step (30 s window) a code matches, allowing 1 step of clock difference either way; null = wrong. */
export function matchTotp(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code) || !secret) return null;
  const step = Math.floor(now / 30000);
  for (const offset of [0, -1, 1]) {
    const candidate = totpAt(secret, step + offset);
    if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(code))) return step + offset;
  }
  return null;
}
export const otpauthUrl = (secret: string, account: string) =>
  `otpauth://totp/${encodeURIComponent(`Echat:${account}`)}?secret=${secret}&issuer=Echat&algorithm=SHA1&digits=6&period=30`;

// ---------------- recovery codes ----------------
export function newRecoveryCodes(): { plain: string[]; hashed: string[] } {
  const plain = Array.from({ length: 8 }, () => {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase(); // 10 characters
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  return { plain, hashed: plain.map(code => sha(code)) };
}
const normalRecovery = (code: string) => {
  const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean.length === 10 ? `${clean.slice(0, 5)}-${clean.slice(5)}` : '';
};

// ---------------- email codes (kept on the server only, 10 minutes, 5 tries) ----------------
const emailCodes = new Map<string, { hash: string; exp: number; tries: number; sentAt: number }>();
export function issueEmailCode(userId: string): { code: string } | { waitSeconds: number } {
  const current = emailCodes.get(userId);
  if (current && Date.now() - current.sentAt < 60_000) return { waitSeconds: Math.ceil((60_000 - (Date.now() - current.sentAt)) / 1000) };
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  emailCodes.set(userId, { hash: sha(`${userId}:${code}`), exp: Date.now() + 10 * 60_000, tries: 0, sentAt: Date.now() });
  return { code };
}
function checkEmailCode(userId: string, code: string): boolean {
  const entry = emailCodes.get(userId);
  if (!entry || entry.exp < Date.now() || entry.tries >= 5 || !/^\d{6}$/.test(code)) return false;
  entry.tries += 1;
  if (entry.hash !== sha(`${userId}:${code}`)) return false;
  emailCodes.delete(userId);
  return true;
}

export const twoFactorOn = (security: AccountSecurity | undefined) => Boolean(security?.totpEnabled || security?.emailCodes);

/**
 * Check a 2-step code of any kind (authenticator, email code, recovery code). Returns the updated security
 * record (an authenticator code / recovery code can only be used once) or null when the code is wrong.
 */
export function verifySecondFactor(userId: string, security: AccountSecurity, rawCode: string): AccountSecurity | null {
  const code = String(rawCode || '').trim();
  const digits = code.replace(/\s/g, '');
  if (security.totpEnabled && /^\d{6}$/.test(digits)) {
    const step = matchTotp(decryptSecret(security.totpSecret), digits);
    if (step !== null && step > (security.totpLastStep || 0)) return { ...security, totpLastStep: step };
  }
  if (security.emailCodes && /^\d{6}$/.test(digits) && checkEmailCode(userId, digits)) return { ...security };
  const recovery = normalRecovery(code);
  if (recovery && security.recoveryCodes?.includes(sha(recovery))) {
    return { ...security, recoveryCodes: security.recoveryCodes.filter(item => item !== sha(recovery)) };
  }
  return null;
}
/** Confirm a code sent while turning email codes on (before they count as a 2-step method). */
export const checkEnrolmentEmailCode = (userId: string, code: string) => checkEmailCode(userId, String(code || '').trim());

// ---------------- sessions ----------------
export const validDeviceId = (value: unknown) => typeof value === 'string' && /^[\w-]{6,80}$/.test(value) ? value : '';
export function requestInfo(headers: Record<string, string | string[] | undefined>, ip: string) {
  const header = (name: string) => { const value = headers[name]; return Array.isArray(value) ? value[0] : value || ''; };
  const country = (header('cf-ipcountry') || header('x-vercel-ip-country') || header('x-country-code') || '').toUpperCase().slice(0, 2);
  return { name: deviceName(header('user-agent')), ip: ip || '', country: /^[A-Z]{2}$/.test(country) && country !== 'XX' ? country : '' };
}
/** "41.223.x.x" — enough to recognise a network, without showing the full address. */
export function maskIp(ip: string): string {
  const v4 = ip.replace(/^::ffff:/, '').match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (v4) return `${v4[1]}.${v4[2]}.x.x`;
  const parts = ip.split(':').filter(Boolean);
  return parts.length > 2 ? `${parts.slice(0, 2).join(':')}:…` : ip ? 'hidden' : '';
}
export function addHistory(security: AccountSecurity, event: LoginEvent): AccountSecurity {
  return { ...security, history: [event, ...(security.history || [])].slice(0, 20) };
}
