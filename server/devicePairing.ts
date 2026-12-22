/**
 * Echat Chat > Linked devices > Link a device (like WhatsApp).
 *
 * 1. The NEW device (not logged in) asks for a pairing: it gets a random pairing id (shown as a QR code and an
 *    8-letter code) and a secret it keeps to itself. Nothing in the QR code can log anyone in.
 * 2. The owner's phone (logged in) scans the QR code (or types the code): it sees which device it is and
 *    approves. Only a logged-in person can approve, and only for their own account.
 * 3. The new device, which polls with its secret, collects a one-time sign-in for the same account and
 *    becomes its own device session (listed in Linked devices, can be logged out on its own).
 *
 * Pairings live 60 seconds, are single use, are tied to the device that asked (its device id + secret), and
 * are refused once used, cancelled or expired. Kept in memory only (they are gone after a minute anyway).
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { User } from './types.js';

export const PAIRING_TTL_MS = 60_000;
const MAX_PAIRINGS = 5000;
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

type PairingStatus = 'waiting' | 'approved' | 'used' | 'cancelled';
interface Pairing {
  id: string;
  code: string;
  secretHash: string;
  deviceId: string;
  device: { name: string; country: string; userAgent: string };
  createdAt: number;
  expiresAt: number;
  status: PairingStatus;
  inspectorId?: string;
  approverId?: string;
}

export interface PairingDeps {
  getAuthUser(req: Request): User | null | undefined;
  validDeviceId(value: unknown): string;
  requestInfo(req: Request): { name: string; ip: string; country: string };
  /** New devices are not allowed right now (Suspicious Login Lockdown). */
  lockedForNewDevices(user: User): boolean;
  /** Make the device session for the new device (trusted: its owner approved it), tell the owner. */
  linkSession(owner: User, deviceId: string, device: Pairing['device'], req: Request): void;
  /** A one-time Firebase sign-in for this account (never put in a URL or QR code). */
  signInToken(owner: User): Promise<string>;
  userById(id: string): User | undefined;
}

const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const sameHash = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newCode = () => Array.from(crypto.randomBytes(8), byte => CODE_LETTERS[byte % CODE_LETTERS.length]).join('');
const cleanCode = (value: unknown) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

export function registerDevicePairing(app: Express, deps: PairingDeps) {
  const pairings = new Map<string, Pairing>();
  const byCode = new Map<string, string>();
  const sweep = () => {
    const now = Date.now();
    for (const [id, item] of pairings) if (item.expiresAt + 5 * 60_000 < now) { pairings.delete(id); byCode.delete(item.code); }
  };
  setInterval(sweep, 60_000).unref?.();
  const live = (item: Pairing | undefined) => Boolean(item && item.expiresAt > Date.now());
  /** For the new device: its pairing, only with the right secret. */
  const mine = (req: Request): Pairing | null => {
    const item = pairings.get(String(req.body?.pairingId || ''));
    const secret = String(req.body?.secret || '');
    if (!item || !secret || !sameHash(hash(secret), item.secretHash)) return null;
    return item;
  };
  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const deviceView = (item: Pairing) => ({ name: item.device.name, country: item.device.country, userAgent: item.device.userAgent });
  const gone = { error: 'This QR code has expired or was already used. Ask for a new one on the other device.', code: 'pairing-expired' };

  // ---------- The NEW device (not logged in) ----------
  app.post('/api/link-pair/start', (req, res) => {
    const deviceId = deps.validDeviceId(req.body?.deviceId);
    if (!deviceId) return res.status(400).json({ error: 'Please reload the page and try again.' });
    if (pairings.size >= MAX_PAIRINGS) sweep();
    if (pairings.size >= MAX_PAIRINGS) return res.status(503).json({ error: 'Linking is busy right now. Please try again in a minute.' });
    const now = Date.now();
    const secret = crypto.randomBytes(32).toString('base64url');
    let code = newCode();
    while (byCode.has(code)) code = newCode();
    const info = deps.requestInfo(req);
    const item: Pairing = {
      id: crypto.randomBytes(16).toString('base64url'), code, secretHash: hash(secret), deviceId,
      device: { name: info.name, country: info.country, userAgent: String(req.get('user-agent') || '').slice(0, 300) },
      createdAt: now, expiresAt: now + PAIRING_TTL_MS, status: 'waiting'
    };
    pairings.set(item.id, item);
    byCode.set(code, item.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ pairingId: item.id, code: `${code.slice(0, 4)}-${code.slice(4)}`, secret, expiresAt: item.expiresAt, ttlMs: PAIRING_TTL_MS });
  });

  /** Asked every couple of seconds by the new device (POST: the secret never goes in a URL). */
  app.post('/api/link-pair/status', (req, res) => {
    const item = mine(req);
    res.setHeader('Cache-Control', 'no-store');
    if (!item) return res.status(404).json(gone);
    const status = item.status === 'waiting' && !live(item) ? 'expired' : item.status === 'approved' && !live(item) ? 'expired' : item.status;
    res.json({ status, expiresAt: item.expiresAt, scanned: Boolean(item.inspectorId) });
  });

  /** Approved: collect the one-time sign-in (once, from the device that asked, within the time). */
  app.post('/api/link-pair/claim', async (req, res) => {
    const item = mine(req);
    res.setHeader('Cache-Control', 'no-store');
    if (!item || item.status !== 'approved' || !live(item) || !item.approverId) return res.status(404).json(gone);
    if (deps.validDeviceId(req.body?.deviceId) !== item.deviceId) return res.status(403).json({ error: 'This link was made for another device.' });
    const owner = deps.userById(item.approverId);
    if (!owner) return res.status(404).json(gone);
    item.status = 'used'; // single use, decided before anything else can happen
    try {
      const token = await deps.signInToken(owner);
      deps.linkSession(owner, item.deviceId, item.device, req);
      res.json({ token, userId: owner.id });
    } catch (error) {
      console.error('[Link] sign-in token failed:', (error as Error)?.message);
      res.status(503).json({ error: 'Could not link this device right now. Please try again.' });
    }
  });

  app.post('/api/link-pair/cancel', (req, res) => {
    const item = mine(req);
    if (item && item.status === 'waiting') item.status = 'cancelled';
    res.json({ cancelled: true });
  });

  // ---------- The owner's phone (logged in) ----------
  /** Scanned (or typed) a code: which device is asking? */
  app.post('/api/link-device/inspect', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const code = cleanCode(req.body?.code);
    const raw = String(req.body?.pairingId || '').replace(/^echat-link:/, '');
    const item = pairings.get(raw) || (code.length === 8 ? pairings.get(byCode.get(code) || '') : undefined);
    if (!item || item.status !== 'waiting' || !live(item)) return res.status(404).json(gone);
    if (item.inspectorId && item.inspectorId !== user.id) return res.status(409).json({ error: 'Someone else is already linking this device.' });
    item.inspectorId = user.id;
    res.json({ pairingId: item.id, device: deviceView(item), expiresAt: item.expiresAt });
  });

  /** "Link this device": only the person who scanned it, only for their own account. */
  app.post('/api/link-device/approve', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const item = pairings.get(String(req.body?.pairingId || ''));
    if (!item || item.status !== 'waiting' || !live(item) || item.inspectorId !== user.id) return res.status(404).json(gone);
    if (deps.lockedForNewDevices(user)) return res.status(403).json({ error: 'Your account is locked for new devices right now (Suspicious Login Lockdown). Try again later.' });
    item.status = 'approved';
    item.approverId = user.id;
    item.expiresAt = Date.now() + PAIRING_TTL_MS; // the new device has a minute to collect it
    res.json({ approved: true, device: deviceView(item) });
  });

  app.post('/api/link-device/cancel', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const item = pairings.get(String(req.body?.pairingId || ''));
    if (item && item.inspectorId === user.id && item.status === 'waiting') item.status = 'cancelled';
    res.json({ cancelled: true });
  });
}
