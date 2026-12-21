/**
 * Echat Chat: Location and Poll messages (1-to-1 and group chats).
 *
 * Both live inside the normal chat messages (echat DMs / echat_groupMessages), so reply, reactions,
 * forward, delete, disappearing messages and notifications keep working with no second message system.
 *
 * Location
 * - A shared spot: { lat, lng, name?, address?, source }.
 * - Live location: the sender's phone sends new coordinates while it shares. The server keeps only the
 *   newest position (no history), refuses updates after the chosen time (15 min / 1 h / 8 h) or after Stop,
 *   and wipes the coordinates when sharing ends. Ended sessions never start again.
 * - Coordinates are only ever sent to the people in that chat (the routes check membership).
 *
 * Poll
 * - Question, 2-12 options, multiple answers on/off, anonymous on/off.
 * - The server keeps who chose what (so a vote can be changed and never counted twice), but for an
 *   anonymous poll it only ever sends counts: no route and no live update carries voter ids.
 * - The creator (or a group admin) can end the poll; then votes are frozen.
 *
 * Place search / address lookup go through this server to OpenStreetMap Nominatim (free, no key),
 * at most one request a second, with a cache, as its usage policy asks.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { createStoreFactory, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { User } from './types.js';
import { db } from './db.js';
import { cleanEventInput, presentEvent, registerChatEventRoutes, type StoredEvent } from './chatEvents.js';

// ---------- Stored shapes ----------
export type LocationSource = 'current' | 'place' | 'pin' | 'live';
export interface StoredLocation {
  lat?: number;
  lng?: number;
  name?: string;
  address?: string;
  source: LocationSource;
  live?: {
    startedAt: number;
    expiresAt: number;
    updatedAt: number;
    accuracy?: number;
    endedAt?: number;
    endReason?: 'stopped' | 'expired' | 'deleted';
  };
}
export interface StoredPoll {
  id: string;
  question: string;
  options: { id: string; text: string }[];
  multiple: boolean;
  anonymous: boolean;
  creatorId: string;
  createdAt: number;
  /** Person id -> the option ids they chose. Never sent for anonymous polls. */
  votes: Record<string, string[]>;
  endedAt?: number;
  endedBy?: string;
  /** Goes up by one with every change, so phones keep the newest results (older polls: 0). */
  rev?: number;
}

/** What the app receives. */
export interface PresentedLocation {
  lat?: number;
  lng?: number;
  name?: string;
  address?: string;
  source: LocationSource;
  live?: { status: 'live' | 'ended'; startedAt: number; expiresAt: number; updatedAt: number; accuracy?: number; endedAt?: number; endReason?: string };
}
export interface PresentedPoll {
  id: string;
  question: string;
  options: { id: string; text: string; votes: number; voters?: string[] }[];
  multiple: boolean;
  anonymous: boolean;
  creatorId: string;
  totalVoters: number;
  /** What the person viewing chose (their own choice is never secret from them). */
  mine: string[];
  status: 'open' | 'ended';
  endedAt?: number;
  rev: number;
  /** Not anonymous only: the name and photo of each voter (photo as their privacy allows this viewer). */
  people?: Record<string, { name: string; avatar: string }>;
}

/**
 * A shared contact. Echat accounts are stored by id (name kept as it was, for when the account is gone);
 * their photo is shown only to people their photo privacy allows, and their phone number is never shared
 * (Echat keeps phone numbers private). Phone-book contacts carry only what the person picked and sent.
 */
export type StoredContact =
  | { kind: 'echat'; userId: string; name: string }
  | { kind: 'phone'; name: string; phones: string[]; email?: string };
export interface PresentedContact {
  kind: 'echat' | 'phone';
  name: string;
  userId?: string;
  avatar?: string;
  phones?: string[];
  email?: string;
  /** The Echat account no longer exists. */
  gone?: boolean;
}

// ---------- Limits ----------
export const POLL_MAX_QUESTION = 200;
export const POLL_MAX_OPTION = 100;
export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 12;
export const LIVE_DURATIONS = [15, 60, 480] as const;
const MAX_NAME = 120;
const MAX_ADDRESS = 300;
/** Live updates closer together than this are ignored (battery, data, and the server). */
const LIVE_MIN_GAP_MS = 4000;

/** One "minute" of live sharing. Tests (and only tests) make it shorter to check that sharing ends by itself. */
function minuteMs(): number {
  const test = Number(process.env.ECHAT_TEST_LIVE_MINUTE_MS);
  return process.env.ECHAT_TEST_CERT && Number.isFinite(test) && test >= 10 ? test : 60_000;
}

const MAX_PHONES = 3;
/** "+232 76 123-456" -> kept as typed (digits, spaces, + ( ) - only), 5-15 digits. */
function cleanPhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.replace(/[^\d+()\s-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
  const digits = value.replace(/\D/g, '');
  return digits.length >= 5 && digits.length <= 15 && !/\+.*\+/.test(value) ? value : '';
}
const cleanLine = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const validLat = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
const validLng = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;
/** 6 decimals is about 10 cm: enough for a map, no fake precision. */
const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** A location the app asked to send. Returns the record to store, or an error for the person. */
export function cleanLocationInput(raw: unknown, now = Date.now()): { location: StoredLocation } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Choose a location to send.' };
  const body = raw as Record<string, unknown>;
  if (!validLat(body.lat) || !validLng(body.lng)) return { error: 'This location is not valid.' };
  const source: LocationSource = body.source === 'place' || body.source === 'pin' || body.source === 'live' ? body.source : 'current';
  const name = cleanLine(body.name, MAX_NAME);
  const address = cleanLine(body.address, MAX_ADDRESS);
  const location: StoredLocation = { lat: round6(body.lat), lng: round6(body.lng), source, ...(name ? { name } : {}), ...(address ? { address } : {}) };
  if (source === 'live') {
    const minutes = Number(body.minutes);
    if (!(LIVE_DURATIONS as readonly number[]).includes(minutes)) return { error: 'Choose how long to share your live location.' };
    const accuracy = Number(body.accuracy);
    location.live = { startedAt: now, expiresAt: now + minutes * minuteMs(), updatedAt: now, ...(Number.isFinite(accuracy) && accuracy > 0 ? { accuracy: Math.round(Math.min(accuracy, 100_000)) } : {}) };
  }
  return { location };
}

/** A poll the app asked to create (also used for Forward: a brand-new poll with no votes). */
export function cleanPollInput(raw: unknown, creatorId: string, now = Date.now()): { poll: StoredPoll } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Write a question and at least two options.' };
  const body = raw as Record<string, unknown>;
  const question = typeof body.question === 'string' ? body.question.replace(/\s+/g, ' ').trim() : '';
  if (!question) return { error: 'Write the poll question.' };
  if (question.length > POLL_MAX_QUESTION) return { error: `The question can be up to ${POLL_MAX_QUESTION} characters.` };
  if (!Array.isArray(body.options)) return { error: 'Add at least two options.' };
  if (body.options.length > POLL_MAX_OPTIONS) return { error: `A poll can have up to ${POLL_MAX_OPTIONS} options.` };
  const texts = body.options.map(option => (typeof option === 'string' ? option : (option && typeof option === 'object' ? (option as Record<string, unknown>).text : '')))
    .map(text => (typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''));
  if (texts.some(text => !text)) return { error: 'Options can\'t be empty.' };
  if (texts.some(text => text.length > POLL_MAX_OPTION)) return { error: `Each option can be up to ${POLL_MAX_OPTION} characters.` };
  if (texts.length < POLL_MIN_OPTIONS) return { error: 'Add at least two options.' };
  if (new Set(texts.map(text => text.toLowerCase())).size !== texts.length) return { error: 'Two options are the same.' };
  return {
    poll: {
      id: `poll_${crypto.randomBytes(10).toString('hex')}`,
      question,
      options: texts.map((text, index) => ({ id: `o${index + 1}`, text })),
      multiple: body.multiple === true,
      anonymous: body.anonymous === true,
      creatorId,
      createdAt: now,
      votes: {}
    }
  };
}

/** A contact the app asked to send. Echat accounts must exist and nobody may have blocked the other. */
export function cleanContactInput(raw: unknown, sender: User): { contact: StoredContact } | { error: string; status?: number } {
  if (!raw || typeof raw !== 'object') return { error: 'Choose a contact to send.' };
  const body = raw as Record<string, unknown>;
  if (body.kind === 'echat') {
    const id = typeof body.userId === 'string' && /^[\w-]{1,128}$/.test(body.userId) ? body.userId : '';
    const person = id ? db.getUserById(id) : undefined;
    if (!person || person.isBlocked) return { error: 'This Echat account was not found.', status: 404 };
    if (person.id !== sender.id && db.isBlockedBetween(sender.id, person.id)) return { error: 'You can\'t share this contact.', status: 403 };
    return { contact: { kind: 'echat', userId: person.id, name: String(person.name || 'Echat user').slice(0, MAX_NAME) } };
  }
  if (body.kind === 'phone') {
    const name = cleanLine(body.name, 80);
    const list = Array.isArray(body.phones) ? body.phones : [];
    if (list.length > MAX_PHONES) return { error: `A contact can have up to ${MAX_PHONES} phone numbers.` };
    const phones = [...new Set(list.map(cleanPhone).filter(Boolean))];
    if (!name) return { error: 'Write the contact\'s name.' };
    if (!phones.length) return { error: 'Add a valid phone number.' };
    const email = typeof body.email === 'string' && /^[^\s@<>]{1,64}@[^\s@<>]{1,190}\.[a-z]{2,}$/i.test(body.email.trim()) ? body.email.trim().slice(0, 254) : '';
    return { contact: { kind: 'phone', name, phones, ...(email ? { email } : {}) } };
  }
  return { error: 'Choose a contact to send.' };
}

/** What one person in the chat sees: Echat photo and name only as their privacy allows; never the Echat phone number. */
export function presentContact(contact: StoredContact, viewerId?: string): PresentedContact {
  if (contact.kind === 'phone') return { kind: 'phone', name: contact.name, phones: [...contact.phones], ...(contact.email ? { email: contact.email } : {}) };
  const person = db.getUserById(contact.userId);
  if (!person || person.isBlocked) return { kind: 'echat', name: contact.name, gone: true };
  const shown = db.sanitizeUser(person, viewerId ?? null);
  return { kind: 'echat', userId: person.id, name: person.name || contact.name, avatar: shown.avatar || '' };
}

/**
 * The card in a send request (private or group chat): sharedLocation, poll or contact. Always on its own:
 * never with text or files, never two cards in one message. null = this message has no card.
 */
export function cardFromBody(body: Record<string, unknown> | undefined, sender: User, hasOtherContent: boolean):
  null | { error: string; status: number } | { location?: StoredLocation; poll?: StoredPoll; contact?: StoredContact; event?: StoredEvent } {
  const given = (['sharedLocation', 'poll', 'contact', 'event'] as const).filter(key => body?.[key] !== undefined);
  if (!given.length) return null;
  if (given.length > 1 || hasOtherContent) return { error: 'Send a location, poll, contact or event on its own.', status: 400 };
  if (given[0] === 'event') {
    const cleaned = cleanEventInput(body!.event, sender.id);
    return 'error' in cleaned ? { error: cleaned.error, status: 400 } : { event: cleaned.event };
  }
  if (given[0] === 'sharedLocation') {
    const cleaned = cleanLocationInput(body!.sharedLocation);
    if ('error' in cleaned) return { error: cleaned.error, status: 400 };
    // Forwarding never starts a new live session (only the person sharing can start one).
    if (cleaned.location.live && body!.forwarded === true) return { error: 'A live location can\'t be forwarded.', status: 400 };
    return { location: cleaned.location };
  }
  if (given[0] === 'poll') {
    const cleaned = cleanPollInput(body!.poll, sender.id);
    return 'error' in cleaned ? { error: cleaned.error, status: 400 } : { poll: cleaned.poll };
  }
  const cleaned = cleanContactInput(body!.contact, sender);
  return 'error' in cleaned ? { error: cleaned.error, status: cleaned.status || 400 } : { contact: cleaned.contact };
}

export const liveIsActive = (location: StoredLocation | undefined, now = Date.now()) =>
  Boolean(location?.live && !location.live.endedAt && now < location.live.expiresAt);

/** What people in the chat see. Ended / expired live sharing never carries coordinates. */
export function presentLocation(location: StoredLocation, now = Date.now()): PresentedLocation {
  if (!location.live) {
    return { lat: location.lat, lng: location.lng, source: location.source, ...(location.name ? { name: location.name } : {}), ...(location.address ? { address: location.address } : {}) };
  }
  const live = location.live;
  if (liveIsActive(location, now)) {
    return {
      lat: location.lat, lng: location.lng, source: 'live', ...(location.name ? { name: location.name } : {}), ...(location.address ? { address: location.address } : {}),
      live: { status: 'live', startedAt: live.startedAt, expiresAt: live.expiresAt, updatedAt: live.updatedAt, ...(live.accuracy ? { accuracy: live.accuracy } : {}) }
    };
  }
  return { source: 'live', live: { status: 'ended', startedAt: live.startedAt, expiresAt: live.expiresAt, updatedAt: live.updatedAt, endedAt: live.endedAt || Math.min(now, live.expiresAt), endReason: live.endReason || 'expired' } };
}

/** What one person sees. Anonymous polls: counts only, never who voted (except their own choice). */
export function presentPoll(poll: StoredPoll, viewerId?: string): PresentedPoll {
  const voters = Object.entries(poll.votes || {}).filter(([, chosen]) => Array.isArray(chosen) && chosen.length > 0);
  return {
    id: poll.id,
    question: poll.question,
    options: poll.options.map(option => {
      const who = voters.filter(([, chosen]) => chosen.includes(option.id)).map(([id]) => id);
      return { id: option.id, text: option.text, votes: who.length, ...(poll.anonymous ? {} : { voters: who }) };
    }),
    multiple: poll.multiple,
    anonymous: poll.anonymous,
    creatorId: poll.creatorId,
    totalVoters: voters.length,
    mine: viewerId ? [...(poll.votes?.[viewerId] || [])] : [],
    status: poll.endedAt ? 'ended' : 'open',
    ...(poll.endedAt ? { endedAt: poll.endedAt } : {}),
    rev: poll.rev || 0,
    ...(poll.anonymous ? {} : { people: Object.fromEntries(voters.map(([id]) => {
      const person = db.getUserById(id);
      return [id, person ? { name: person.name || 'Echat user', avatar: db.sanitizeUser(person, viewerId ?? null).avatar || '' } : { name: 'Former member', avatar: '' }];
    })) })
  };
}

/** Swap stored location / poll for what this viewer may see. Works for private and group messages. */
export function presentCards<T extends { location?: StoredLocation; poll?: StoredPoll; contact?: StoredContact; event?: StoredEvent }>(message: T, viewerId?: string): T {
  if (!message.location && !message.poll && !message.contact && !message.event) return message;
  const out = { ...message } as Record<string, unknown>;
  if (message.event) out.event = presentEvent(message.event, viewerId);
  if (message.contact) out.contact = presentContact(message.contact, viewerId);
  if (message.location) out.location = presentLocation(message.location);
  if (message.poll) out.poll = presentPoll(message.poll, viewerId);
  return out as T;
}

// ---------- Routes ----------
export interface CardMessage {
  _id: string;
  senderId: string;
  deletedForEveryone?: boolean;
  location?: StoredLocation;
  poll?: StoredPoll;
  event?: StoredEvent;
}
export interface CardTarget {
  kind: 'dm' | 'group';
  message: CardMessage;
  /** May this person end any poll here (a group admin)? */
  isChatAdmin: boolean;
}
export interface ChatCardDeps {
  getAuthUser(req: Request): User | null | undefined;
  storage(): StorageInfo;
  /** The message, only if this person is in that chat and can see it (else null: a 404 that says nothing). */
  findMessage(id: string, viewerId: string): Promise<CardTarget | null>;
  /** Find a message without a viewer (the expiry timer). */
  findAny(kind: 'dm' | 'group', id: string): Promise<CardMessage | null>;
  save(kind: 'dm' | 'group', id: string, update: { set?: Partial<CardMessage>; unset?: ('location' | 'poll' | 'event')[] }): Promise<void>;
  /** Send the new version live to everyone in that chat (each person gets their own view). */
  emit(kind: 'dm' | 'group', id: string, message?: CardMessage): Promise<void>;
  /** Tell the chat that live sharing stopped (a short notice, not the coordinates). */
  notifyStopped(kind: 'dm' | 'group', id: string, sender: User): Promise<void>;
  /** Events: everyone in the chat now, and push + live notice to some of them (muted chats skipped). */
  members(kind: 'dm' | 'group', message: CardMessage): Promise<string[]>;
  notify(kind: 'dm' | 'group', message: CardMessage, userIds: string[], body: string, tag: string): Promise<void>;
  /** Events list: my groups, and a chat's name / photo as I see it. */
  myGroups?(viewerId: string): string[];
  chatInfo?(viewerId: string, chat: string): { name: string; avatar: string } | null;
}

/** Live location sessions that are still running (so a restart still ends them on time). */
interface LiveSessionDoc extends LearnDoc { kind: 'dm' | 'group'; messageId: string; senderId: string; expiresAt: number }
const liveStore = createStoreFactory({ liveLocations: [{ key: { expiresAt: 1 } }] }, 'echat_', 'chatcards');

export interface ChatCardsApi {
  /** A new live location message was saved: start its timer. */
  liveStarted(kind: 'dm' | 'group', message: CardMessage): void;
  /** The message was deleted (for everyone, or the sender hid it): end sharing now. */
  endLive(kind: 'dm' | 'group', id: string, reason: 'stopped' | 'deleted'): Promise<void>;
  /** A new event message was saved: time its reminder (server/chatEvents.ts). */
  eventCreated(kind: 'dm' | 'group', message: CardMessage): void;
}

export function registerChatCardRoutes(app: Express, deps: ChatCardDeps): ChatCardsApi {
  // Events: Going / Interested / Can't go, edit, cancel and reminders (their own module).
  const events = registerChatEventRoutes(app, deps);
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const sessions = () => liveStore(deps.storage()).collection<LiveSessionDoc>('liveLocations');

  // One change at a time per message, so two votes at the same moment can't overwrite each other.
  const locks = new Map<string, Promise<unknown>>();
  const serial = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const before = locks.get(id) || Promise.resolve();
    const run = before.catch(() => undefined).then(work);
    const tail = run.catch(() => undefined);
    locks.set(id, tail);
    void tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return run;
  };

  /** End live sharing: wipe the coordinates, keep only "ended". Safe to call twice. */
  const finishLive = (kind: 'dm' | 'group', id: string, reason: 'stopped' | 'expired' | 'deleted') => serial(id, async () => {
    const timer = timers.get(id);
    if (timer) { clearTimeout(timer); timers.delete(id); }
    const message = await deps.findAny(kind, id).catch(() => null);
    const live = message?.location?.live;
    if (message && message.location && live && !live.endedAt) {
      const now = Date.now();
      const endedAt = reason === 'expired' ? Math.min(now, live.expiresAt) : now;
      const location: StoredLocation = { source: 'live', live: { startedAt: live.startedAt, expiresAt: live.expiresAt, updatedAt: live.updatedAt, endedAt, endReason: reason } };
      if (!message.deletedForEveryone) await deps.save(kind, id, { set: { location } });
      await deps.emit(kind, id).catch(() => undefined);
    }
    await sessions().remove(id).catch(() => false);
    return message;
  });

  const schedule = (kind: 'dm' | 'group', id: string, expiresAt: number) => {
    const old = timers.get(id);
    if (old) clearTimeout(old);
    const wait = Math.max(0, Math.min(expiresAt - Date.now(), 2 ** 31 - 1));
    const timer = setTimeout(() => { timers.delete(id); void finishLive(kind, id, 'expired').catch(error => console.warn('[Location] could not end live sharing:', (error as Error).message)); }, wait);
    timer.unref?.();
    timers.set(id, timer);
  };

  // After a restart: end what ran out while the server was down, and time the rest again.
  setTimeout(() => {
    void sessions().find({}).then(rows => rows.forEach(row => schedule(row.kind, row.messageId, row.expiresAt)))
      .catch(error => console.warn('[Location] live sessions not loaded:', (error as Error).message));
  }, 3000).unref?.();

  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const target = async (req: Request, res: Response, user: User): Promise<CardTarget | null> => {
    const id = String(req.params.messageId || '');
    const found = /^[\w-]{1,80}$/.test(id) ? await deps.findMessage(id, user.id).catch(() => null) : null;
    if (!found || found.message.deletedForEveryone) { res.status(404).json({ error: 'Message not found' }); return null; }
    return found;
  };

  // ----- Polls -----
  /**
   * Vote, change a vote, or take it back (optionIds: []). One record per person, so repeats and network
   * retries never add votes. Fast path: one read (with the membership check) and one write, inside the
   * per-message queue; the answer goes back at once and the live update to the chat follows from memory.
   */
  app.post('/api/chat-cards/:messageId/vote', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = String(req.params.messageId || '');
    if (!/^[\w-]{1,80}$/.test(id)) return res.status(404).json({ error: 'Message not found' });
    const raw = req.body?.optionIds;
    if (!Array.isArray(raw) || raw.length > POLL_MAX_OPTIONS || raw.some(value => typeof value !== 'string')) return res.status(400).json({ error: 'Choose an option.' });
    const chosen = [...new Set(raw as string[])];
    try {
      const result = await serial(id, async () => {
        const found = await deps.findMessage(id, user.id);
        const poll = found?.message.poll;
        if (!found || found.message.deletedForEveryone) return { status: 404, error: 'Message not found' };
        if (!poll) return { status: 400, error: 'This message is not a poll.' };
        if (poll.endedAt) return { status: 409, error: 'This poll has ended.', code: 'poll-ended' };
        const valid = new Set(poll.options.map(option => option.id));
        if (chosen.some(option => !valid.has(option))) return { status: 400, error: 'Choose an option from this poll.' };
        if (!poll.multiple && chosen.length > 1) return { status: 400, error: 'This poll allows one answer.' };
        const votes = { ...(poll.votes || {}) };
        const before = JSON.stringify(votes[user.id] || []);
        if (chosen.length) votes[user.id] = poll.options.map(option => option.id).filter(option => chosen.includes(option));
        else delete votes[user.id];
        // The same choice again (a retry): nothing to save or send.
        if (JSON.stringify(votes[user.id] || []) === before) return { status: 200, poll, kind: found.kind, message: found.message, unchanged: true };
        const next: StoredPoll = { ...poll, votes, rev: (poll.rev || 0) + 1 };
        await deps.save(found.kind, id, { set: { poll: next } });
        return { status: 200, poll: next, kind: found.kind, message: { ...found.message, poll: next }, unchanged: false };
      });
      if (!('poll' in result) || !result.poll) return res.status(result.status).json({ error: result.error, ...('code' in result ? { code: result.code } : {}) });
      res.json({ poll: presentPoll(result.poll, user.id) });
      if (!result.unchanged) void deps.emit(result.kind, id, result.message).catch(() => undefined);
    } catch (error) {
      console.error('[Poll] vote failed:', (error as Error).message);
      if (!res.headersSent) res.status(503).json({ error: 'Could not save your vote. Please try again.' });
    }
  });

  /** End the poll: the person who made it, or a group admin. Votes are frozen after this. */
  app.post('/api/chat-cards/:messageId/end-poll', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const found = await target(req, res, user); if (!found) return;
    const poll = found.message.poll;
    if (!poll) return res.status(400).json({ error: 'This message is not a poll.' });
    if (poll.creatorId !== user.id && !found.isChatAdmin) return res.status(403).json({ error: 'Only the person who made this poll can end it.' });
    try {
      const result = await serial(found.message._id, async () => {
        const fresh = await deps.findAny(found.kind, found.message._id);
        if (!fresh?.poll || fresh.deletedForEveryone) return { status: 404, error: 'Message not found' };
        if (fresh.poll.endedAt) return { status: 409, error: 'This poll has already ended.', code: 'poll-ended' };
        const next: StoredPoll = { ...fresh.poll, endedAt: Date.now(), endedBy: user.id, rev: (fresh.poll.rev || 0) + 1 };
        await deps.save(found.kind, found.message._id, { set: { poll: next } });
        return { status: 200, poll: next };
      });
      if (!('poll' in result) || !result.poll) return res.status(result.status).json({ error: result.error, ...('code' in result ? { code: result.code } : {}) });
      await deps.emit(found.kind, found.message._id).catch(() => undefined);
      res.json({ poll: presentPoll(result.poll, user.id) });
    } catch (error) {
      console.error('[Poll] end failed:', (error as Error).message);
      res.status(503).json({ error: 'Could not end the poll. Please try again.' });
    }
  });

  // ----- Live location -----
  /** A new position from the sender's phone (only the sender, only while sharing is on). */
  app.post('/api/chat-cards/:messageId/live', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const found = await target(req, res, user); if (!found) return;
    const location = found.message.location;
    if (!location?.live) return res.status(400).json({ error: 'This is not a live location.' });
    if (found.message.senderId !== user.id) return res.status(403).json({ error: 'Only the person sharing can update this location.' });
    if (!liveIsActive(location)) return res.status(410).json({ error: 'Live location sharing has ended.', code: 'live-ended' });
    const { lat, lng } = req.body || {};
    if (!validLat(lat) || !validLng(lng)) return res.status(400).json({ error: 'This location is not valid.' });
    const accuracy = Number(req.body?.accuracy);
    const result = await serial(found.message._id, async () => {
      const fresh = await deps.findAny(found.kind, found.message._id);
      const live = fresh?.location?.live;
      if (!fresh?.location || !live || fresh.deletedForEveryone || !liveIsActive(fresh.location)) return 'ended' as const;
      const now = Date.now();
      if (now - live.updatedAt < LIVE_MIN_GAP_MS) return 'skipped' as const;
      const next: StoredLocation = {
        ...fresh.location, lat: round6(lat), lng: round6(lng),
        live: { ...live, updatedAt: now, ...(Number.isFinite(accuracy) && accuracy > 0 ? { accuracy: Math.round(Math.min(accuracy, 100_000)) } : {}) }
      };
      await deps.save(found.kind, found.message._id, { set: { location: next } });
      return 'saved' as const;
    }).catch(() => 'error' as const);
    if (result === 'ended') return res.status(410).json({ error: 'Live location sharing has ended.', code: 'live-ended' });
    if (result === 'error') return res.status(503).json({ error: 'Could not update your location. Please try again.' });
    if (result === 'saved') await deps.emit(found.kind, found.message._id).catch(() => undefined);
    res.json({ success: true, saved: result === 'saved' });
  });

  /** Stop sharing now (only the sender). */
  app.post('/api/chat-cards/:messageId/stop-live', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const found = await target(req, res, user); if (!found) return;
    const location = found.message.location;
    if (!location?.live) return res.status(400).json({ error: 'This is not a live location.' });
    if (found.message.senderId !== user.id) return res.status(403).json({ error: 'Only the person sharing can stop this.' });
    if (!liveIsActive(location)) return res.json({ success: true, already: true });
    await finishLive(found.kind, found.message._id, 'stopped');
    await deps.notifyStopped(found.kind, found.message._id, user).catch(() => undefined);
    res.json({ success: true });
  });

  // ----- Place search and address lookup (OpenStreetMap Nominatim, through this server) -----
  const placeCache = new Map<string, { at: number; value: unknown }>();
  let nextNominatimAt = 0;
  const perPerson = new Map<string, number[]>();
  const nominatim = async (pathAndQuery: string): Promise<unknown> => {
    const hit = placeCache.get(pathAndQuery);
    if (hit && Date.now() - hit.at < 24 * 60 * 60_000) return hit.value;
    // Their policy: at most one request a second for the whole app.
    const wait = Math.max(0, nextNominatimAt - Date.now());
    nextNominatimAt = Math.max(Date.now(), nextNominatimAt) + 1100;
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    const base = (process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
    const response = await fetch(`${base}${pathAndQuery}`, { headers: { 'User-Agent': 'EchatChat/1.0 (chat location sharing)', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`places ${response.status}`);
    const value = await response.json();
    placeCache.set(pathAndQuery, { at: Date.now(), value });
    if (placeCache.size > 2000) placeCache.delete(placeCache.keys().next().value as string);
    return value;
  };
  const tooMany = (userId: string) => {
    const now = Date.now();
    const recent = (perPerson.get(userId) || []).filter(at => now - at < 60_000);
    recent.push(now);
    perPerson.set(userId, recent);
    return recent.length > 20;
  };
  type NominatimRow = { lat?: string; lon?: string; display_name?: string; name?: string; address?: Record<string, string> };
  const placeOf = (row: NominatimRow) => {
    const lat = Number(row.lat), lng = Number(row.lon);
    if (!validLat(lat) || !validLng(lng)) return null;
    const address = cleanLine(row.display_name, MAX_ADDRESS);
    const a = row.address || {};
    const name = cleanLine(row.name || a.amenity || a.building || a.shop || a.road || a.suburb || a.neighbourhood || a.village || a.town || a.city || address.split(',')[0], MAX_NAME);
    return { lat: round6(lat), lng: round6(lng), name, address };
  };

  app.get('/api/places/search', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const q = cleanLine(req.query.q, 120);
    if (q.length < 2) return res.status(400).json({ error: 'Type a place or address.' });
    if (tooMany(user.id)) return res.status(429).json({ error: 'Too many searches. Please wait a minute.' });
    const near = validLat(Number(req.query.lat)) && validLng(Number(req.query.lng)) ? { lat: Number(req.query.lat), lng: Number(req.query.lng) } : null;
    // Near the person (when they allowed location): prefer places around them, but still find others.
    const box = near ? `&viewbox=${near.lng - 0.5},${near.lat + 0.5},${near.lng + 0.5},${near.lat - 0.5}` : '';
    try {
      const rows = await nominatim(`/search?format=jsonv2&addressdetails=1&limit=8&q=${encodeURIComponent(q)}${box}`) as NominatimRow[];
      res.setHeader('Cache-Control', 'no-store');
      res.json({ places: (Array.isArray(rows) ? rows : []).map(placeOf).filter(Boolean) });
    } catch (error) {
      console.warn('[Places] search failed:', (error as Error).message);
      res.status(503).json({ error: 'Place search is not available right now. You can drop a pin on the map instead.', code: 'places-unavailable' });
    }
  });

  app.get('/api/places/reverse', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const lat = Number(req.query.lat), lng = Number(req.query.lng);
    if (!validLat(lat) || !validLng(lng)) return res.status(400).json({ error: 'This location is not valid.' });
    if (tooMany(user.id)) return res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
    try {
      // Rounded to about 10 m: better cache use, and no more precision leaves Echat than a street address needs.
      const row = await nominatim(`/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`) as NominatimRow & { error?: string };
      const place = row && !row.error ? placeOf({ ...row, lat: String(lat), lon: String(lng) }) : null;
      res.setHeader('Cache-Control', 'no-store');
      res.json({ place });
    } catch (error) {
      console.warn('[Places] address lookup failed:', (error as Error).message);
      res.json({ place: null });
    }
  });

  return {
    liveStarted(kind, message) {
      const live = message.location?.live;
      if (!live) return;
      void sessions().insert({ id: message._id, kind, messageId: message._id, senderId: message.senderId, expiresAt: live.expiresAt, createdAt: Date.now(), updatedAt: Date.now() })
        .catch(error => console.warn('[Location] live session not saved:', (error as Error).message));
      schedule(kind, message._id, live.expiresAt);
    },
    async endLive(kind, id, reason) {
      await finishLive(kind, id, reason);
    },
    eventCreated(kind, message) {
      events.created(kind, message);
    }
  };
}
