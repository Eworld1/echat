/**
 * Echat Chat: Events inside private and group chats (like WhatsApp events).
 *
 * An event lives inside a normal chat message (field `event`), next to polls and locations, so reply,
 * forward, delete, disappearing messages and notifications keep working with no second message system.
 *
 * - Anyone in the chat can create one: title, date, start (and end) time, place or meeting link,
 *   description, optional photo and extra notes. The creator is "Going" from the start.
 * - Everyone in the chat answers Going / Interested / Can't go and can change it. One answer per person,
 *   saved under their own id by the server (nobody can answer for someone else).
 * - Only the creator edits. The creator (or a group admin) can cancel. Changes reach every phone live.
 * - Notifications: new event (the normal chat message notification), changed, cancelled, a reminder
 *   before it starts (once, saved so a restart never sends it twice), and answers go to the creator.
 *   Muted chats get no push.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { createStoreFactory, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { User } from './types.js';
import { db } from './db.js';

export type Rsvp = 'going' | 'maybe' | 'no';
export const RSVPS: Rsvp[] = ['going', 'maybe', 'no'];

export interface StoredEvent {
  id: string;
  title: string;
  description?: string;
  /** Times are moments (ms since 1970); each phone shows them in its own time zone. */
  startAt: number;
  endAt?: number;
  location?: string;
  link?: string;
  imageUrl?: string;
  extra?: string;
  creatorId: string;
  createdAt: number;
  /** Person id -> their answer. */
  rsvp: Record<string, Rsvp>;
  cancelledAt?: number;
  cancelledBy?: string;
  editedAt?: number;
  rev?: number;
}

export type EventStatus = 'upcoming' | 'ongoing' | 'ended' | 'cancelled';
export interface PresentedEvent {
  id: string;
  title: string;
  description?: string;
  startAt: number;
  endAt?: number;
  location?: string;
  link?: string;
  imageUrl?: string;
  extra?: string;
  creatorId: string;
  createdAt: number;
  editedAt?: number;
  cancelledAt?: number;
  status: EventStatus;
  counts: Record<Rsvp, number>;
  /** Who answered what (everyone in the chat may see this, like WhatsApp). */
  responses: Record<Rsvp, string[]>;
  mine: Rsvp | null;
  people: Record<string, { name: string; avatar: string }>;
  rev: number;
}

export const EVENT_MAX_TITLE = 120;
export const EVENT_MAX_DESCRIPTION = 1500;
export const EVENT_MAX_EXTRA = 600;
export const EVENT_MAX_PLACE = 200;
const MAX_LINK = 600;
/** An event with no end time counts as running for this long (answers close after it). */
const DEFAULT_LENGTH_MS = 3 * 60 * 60_000;
const MAX_AHEAD_MS = 3 * 365 * 24 * 60 * 60_000;
const MAX_LENGTH_MS = 31 * 24 * 60 * 60_000;

// Control characters are removed on purpose (these words are shown to everyone in the chat).
// eslint-disable-next-line no-control-regex
const oneLine = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
// eslint-disable-next-line no-control-regex
const paragraph = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : '');

function cleanLink(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > MAX_LINK) return null;
  const text = value.trim();
  if (!text) return '';
  try {
    const url = new URL(/^[a-z][\w+.-]*:/i.test(text) ? text : `https://${text}`);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!url.hostname.includes('.')) return null;
    return url.href;
  } catch { return null; }
}
/**
 * This Echat server's own public addresses (host[:port]). When the phone can't reach Cloudinary, the server's
 * upload relay may keep a photo itself and answer https://<this server>/uploads/<name>: that is an Echat upload
 * too. Render gives the address (RENDER_EXTERNAL_HOSTNAME); ECHAT_OWN_HOSTS can add more (comma separated).
 */
function ownHosts(): Set<string> {
  return new Set([process.env.RENDER_EXTERNAL_HOSTNAME, ...String(process.env.ECHAT_OWN_HOSTS || '').split(',')]
    .map(host => String(host || '').trim().toLowerCase()).filter(Boolean));
}
/** Event photos come from Echat's own uploads only (never a stranger's image that could track who opened it). */
function cleanImage(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 1000) return null;
  if (/^\/uploads\/[^\s]+$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname === 'res.cloudinary.com') return url.href;
    // A photo this server keeps itself (the upload relay's fallback): kept as /uploads/<name>, which the app
    // shows from the Echat server (and keeps working if the server's address ever changes).
    if ((url.protocol === 'https:' || url.protocol === 'http:') && ownHosts().has(url.host.toLowerCase())
      && /^\/uploads\/[A-Za-z0-9._-]{1,160}$/.test(url.pathname) && !url.search && !url.hash && !url.username) return url.pathname;
    return null;
  } catch { return null; }
}

export const eventEndsAt = (event: Pick<StoredEvent, 'startAt' | 'endAt'>) => event.endAt || event.startAt + DEFAULT_LENGTH_MS;
export function eventStatus(event: StoredEvent, now = Date.now()): EventStatus {
  if (event.cancelledAt) return 'cancelled';
  if (now < event.startAt) return 'upcoming';
  return now < eventEndsAt(event) ? 'ongoing' : 'ended';
}

/**
 * What the app sent for a new event, or for an edit (then `previous` is the event as it is now:
 * a start time already in the past may stay, but a new start time must not be in the past).
 */
export function cleanEventInput(raw: unknown, creatorId: string, now = Date.now(), previous?: StoredEvent):
  { event: StoredEvent } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Fill in the event details.' };
  const body = raw as Record<string, unknown>;
  const title = oneLine(body.title, EVENT_MAX_TITLE + 1);
  if (!title) return { error: 'Write the event name.' };
  if (title.length > EVENT_MAX_TITLE) return { error: `The event name can be up to ${EVENT_MAX_TITLE} characters.` };
  const startAt = Number(body.startAt);
  if (!Number.isFinite(startAt) || startAt <= 0) return { error: 'Choose the date and start time.' };
  const keepsOldStart = previous && previous.startAt === Math.round(startAt);
  if (!keepsOldStart && startAt < now - 5 * 60_000) return { error: 'The start time has already passed.' };
  if (startAt > now + MAX_AHEAD_MS) return { error: 'Choose a date within the next 3 years.' };
  let endAt: number | undefined;
  if (body.endAt !== undefined && body.endAt !== null && body.endAt !== '') {
    endAt = Number(body.endAt);
    if (!Number.isFinite(endAt)) return { error: 'The end time is not valid.' };
    if (endAt <= startAt) return { error: 'The end time must be after the start time.' };
    if (endAt - startAt > MAX_LENGTH_MS) return { error: 'An event can last up to 31 days.' };
  }
  const description = paragraph(body.description, EVENT_MAX_DESCRIPTION);
  const extra = paragraph(body.extra, EVENT_MAX_EXTRA);
  const location = oneLine(body.location, EVENT_MAX_PLACE);
  const link = cleanLink(body.link);
  if (link === null) return { error: 'The meeting link is not a valid web address.' };
  const imageUrl = cleanImage(body.imageUrl);
  if (imageUrl === null) return { error: 'The event photo could not be used. Please choose it again.' };
  const event: StoredEvent = {
    id: previous?.id || `evt_${crypto.randomBytes(10).toString('hex')}`,
    title,
    startAt: Math.round(startAt),
    ...(endAt ? { endAt: Math.round(endAt) } : {}),
    ...(description ? { description } : {}),
    ...(location ? { location } : {}),
    ...(link ? { link } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(extra ? { extra } : {}),
    creatorId: previous?.creatorId || creatorId,
    createdAt: previous?.createdAt || now,
    rsvp: previous ? { ...previous.rsvp } : { [creatorId]: 'going' },
    ...(previous?.cancelledAt ? { cancelledAt: previous.cancelledAt, cancelledBy: previous.cancelledBy } : {}),
    ...(previous ? { editedAt: now, rev: (previous.rev || 0) + 1 } : { rev: 0 })
  };
  return { event };
}

/** What one person sees: everything, their own answer, and names / photos as each person's privacy allows. */
export function presentEvent(event: StoredEvent, viewerId?: string, now = Date.now()): PresentedEvent {
  const responses: Record<Rsvp, string[]> = { going: [], maybe: [], no: [] };
  for (const [id, answer] of Object.entries(event.rsvp || {})) if (RSVPS.includes(answer)) responses[answer].push(id);
  const people: PresentedEvent['people'] = {};
  for (const id of [...responses.going, ...responses.maybe, ...responses.no, event.creatorId]) {
    if (people[id]) continue;
    const person = db.getUserById(id);
    people[id] = person ? { name: person.name || 'Echat user', avatar: db.sanitizeUser(person, viewerId ?? null).avatar || '' } : { name: 'Former member', avatar: '' };
  }
  return {
    id: event.id,
    title: event.title,
    ...(event.description ? { description: event.description } : {}),
    startAt: event.startAt,
    ...(event.endAt ? { endAt: event.endAt } : {}),
    ...(event.location ? { location: event.location } : {}),
    ...(event.link ? { link: event.link } : {}),
    ...(event.imageUrl ? { imageUrl: event.imageUrl } : {}),
    ...(event.extra ? { extra: event.extra } : {}),
    creatorId: event.creatorId,
    createdAt: event.createdAt,
    ...(event.editedAt ? { editedAt: event.editedAt } : {}),
    ...(event.cancelledAt ? { cancelledAt: event.cancelledAt } : {}),
    status: eventStatus(event, now),
    counts: { going: responses.going.length, maybe: responses.maybe.length, no: responses.no.length },
    responses,
    mine: viewerId ? event.rsvp?.[viewerId] || null : null,
    people,
    rev: event.rev || 0
  };
}

// ---------- Routes, notifications and reminders ----------
export interface EventMessage { _id: string; senderId: string; deletedForEveryone?: boolean; event?: StoredEvent }
export interface EventDeps {
  getAuthUser(req: Request): User | null | undefined;
  storage(): StorageInfo;
  findMessage(id: string, viewerId: string): Promise<{ kind: 'dm' | 'group'; message: EventMessage; isChatAdmin: boolean } | null>;
  findAny(kind: 'dm' | 'group', id: string): Promise<EventMessage | null>;
  save(kind: 'dm' | 'group', id: string, update: { set?: { event?: StoredEvent } }): Promise<void>;
  emit(kind: 'dm' | 'group', id: string, message?: EventMessage): Promise<void>;
  /** Everyone in that chat now (private chat: both people; group: its members). */
  members(kind: 'dm' | 'group', message: EventMessage): Promise<string[]>;
  /** Push + live notice to these people, skipping anyone who muted the chat. */
  notify(kind: 'dm' | 'group', message: EventMessage, userIds: string[], body: string, tag: string): Promise<void>;
  /** All events list (Updates / Chats menu > Events): the groups this person is in, and a chat's name. */
  myGroups?(viewerId: string): string[];
  chatInfo?(viewerId: string, chat: string): { name: string; avatar: string } | null;
}

interface ReminderDoc extends LearnDoc { kind: 'dm' | 'group'; messageId: string; startAt: number; remindAt: number; reminded: boolean }
const reminderStore = createStoreFactory({ eventReminders: [{ key: { remindAt: 1 } }], eventIndex: [{ key: { scope: 1, startAt: -1 } }] }, 'echat_', 'chatevents');
/** Which chat an event is in, so one person's events can be listed without reading every chat: one row per
 *  private-chat person ("u:<id>") or per group ("g:<id>"). Who may see it is still checked on the message. */
interface IndexDoc extends LearnDoc { scope: string; kind: 'dm' | 'group'; messageId: string; startAt: number }
const scopesOf = (kind: 'dm' | 'group', message: EventMessage): string[] => {
  const m = message as EventMessage & { groupId?: string; receiverId?: string };
  if (kind === 'group') return m.groupId ? [`g:${m.groupId}`] : [];
  return [m.senderId, m.receiverId].filter((id): id is string => Boolean(id)).map(id => `u:${id}`);
};

/** How long before the start the reminder goes. Tests (and only tests) make it short. */
function reminderLeadMs(): number {
  const test = Number(process.env.ECHAT_TEST_EVENT_LEAD_MS);
  return process.env.ECHAT_TEST_CERT && Number.isFinite(test) && test >= 10 ? test : 60 * 60_000;
}
/** Timers are set only for reminders due within this window; a sweep picks up the rest later. */
const TIMER_WINDOW_MS = 6 * 60 * 60_000;
const SWEEP_MS = 30 * 60_000;

const answerWords: Record<Rsvp, string> = { going: 'is going to', maybe: 'is interested in', no: 'can\'t go to' };

export interface ChatEventsApi {
  /** A new event message was saved: time its reminder. */
  created(kind: 'dm' | 'group', message: EventMessage): void;
}
const LIST_PAST_MS = 7 * 24 * 60 * 60_000;
const LIST_MAX = 100;

export function registerChatEventRoutes(app: Express, deps: EventDeps): ChatEventsApi {
  const reminders = () => reminderStore(deps.storage()).collection<ReminderDoc>('eventReminders');
  const index = () => reminderStore(deps.storage()).collection<IndexDoc>('eventIndex');
  /** Save (or move) the index rows of an event. */
  const indexEvent = async (kind: 'dm' | 'group', message: EventMessage) => {
    if (!message.event) return;
    const now = Date.now();
    for (const scope of scopesOf(kind, message)) {
      const id = `${message._id}:${scope}`;
      const existing = await index().get(id).catch(() => null);
      if (existing) { if (existing.startAt !== message.event.startAt) await index().update(id, { startAt: message.event.startAt }); continue; }
      await index().insert({ id, scope, kind, messageId: message._id, startAt: message.event.startAt, createdAt: now, updatedAt: now }).catch(() => null);
    }
  };
  // Events made before the list existed: index them once from their reminders (in the background).
  setTimeout(() => void reminders().find({}, { limit: 3000 }).then(async rows => {
    for (const row of rows) {
      const message = await deps.findAny(row.kind, row.messageId).catch(() => null);
      if (message?.event) await indexEvent(row.kind, message).catch(() => null);
    }
  }).catch(() => undefined), 5000).unref?.();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const locks = new Map<string, Promise<unknown>>();
  const serial = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const before = locks.get(id) || Promise.resolve();
    const run = before.catch(() => undefined).then(work);
    const tail = run.catch(() => undefined);
    locks.set(id, tail);
    void tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return run;
  };

  /** Send the reminder once: the "reminded" mark is saved before anyone is told. */
  const fire = (id: string) => serial(`remind:${id}`, async () => {
    timers.delete(id);
    const doc = await reminders().get(id);
    if (!doc || doc.reminded) return;
    await reminders().update(id, { reminded: true });
    const message = await deps.findAny(doc.kind, doc.messageId).catch(() => null);
    const event = message?.event;
    const now = Date.now();
    if (!message || message.deletedForEveryone || !event || event.cancelledAt || event.startAt !== doc.startAt || now >= event.startAt) return;
    const inChat = new Set(await deps.members(doc.kind, message).catch(() => [] as string[]));
    const who = Object.entries(event.rsvp || {}).filter(([, answer]) => answer === 'going' || answer === 'maybe').map(([person]) => person);
    const to = [...new Set([event.creatorId, ...who])].filter(person => inChat.has(person));
    const minutes = Math.max(1, Math.round((event.startAt - now) / 60_000));
    const when = minutes >= 90 ? `in about ${Math.round(minutes / 60)} hours` : minutes >= 50 ? 'in about 1 hour' : `in ${minutes} minute${minutes === 1 ? '' : 's'}`;
    await deps.notify(doc.kind, message, to, `Reminder: "${event.title}" starts ${when}`, `event-remind-${event.id}`);
  }).catch(error => console.warn('[Events] reminder failed:', (error as Error).message));

  const timeIt = (doc: ReminderDoc) => {
    const old = timers.get(doc.id);
    if (old) { clearTimeout(old); timers.delete(doc.id); }
    if (doc.reminded) return;
    const wait = doc.remindAt - Date.now();
    if (wait > TIMER_WINDOW_MS) return;
    const timer = setTimeout(() => void fire(doc.id), Math.max(0, wait));
    timer.unref?.();
    timers.set(doc.id, timer);
  };

  /** Save (or move) the reminder for this event. An event that starts within the lead time gets none. */
  const plan = async (kind: 'dm' | 'group', messageId: string, event: StoredEvent) => {
    const remindAt = event.startAt - reminderLeadMs();
    const store = reminders();
    const existing = await store.get(messageId).catch(() => null);
    if (event.cancelledAt || remindAt <= Date.now()) {
      if (existing && !existing.reminded) { await store.update(messageId, { reminded: true }).catch(() => null); timeIt({ ...existing, reminded: true }); }
      return;
    }
    if (existing && existing.startAt === event.startAt) { timeIt(existing); return; }
    const now = Date.now();
    const doc: ReminderDoc = { id: messageId, kind, messageId, startAt: event.startAt, remindAt, reminded: false, createdAt: existing?.createdAt || now, updatedAt: now };
    if (existing) await store.update(messageId, { startAt: doc.startAt, remindAt, reminded: false });
    else await store.insert(doc);
    timeIt(doc);
  };

  // After a restart (and every 30 minutes): time the reminders that are due soon.
  const sweep = () => void reminders().find({ reminded: false }, { range: { field: 'remindAt', lt: Date.now() + TIMER_WINDOW_MS } })
    .then(rows => rows.forEach(timeIt))
    .catch(error => console.warn('[Events] reminders not loaded:', (error as Error).message));
  setTimeout(sweep, 3000).unref?.();
  setInterval(sweep, SWEEP_MS).unref?.();

  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const idOf = (req: Request) => { const id = String(req.params.messageId || ''); return /^[\w-]{1,80}$/.test(id) ? id : ''; };
  const fail = (res: Response, result: { status: number; error: string; code?: string }) => res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });

  /**
   * GET /api/chat-events → my events from every chat (private chats and my groups): coming up first (soonest
   * first), then the last 7 days. Each one is checked on its message: only chats I can see now.
   */
  app.get('/api/chat-events', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const scopes = [`u:${user.id}`, ...(deps.myGroups?.(user.id) || []).map(id => `g:${id}`)];
      const since = Date.now() - LIST_PAST_MS;
      const rows = (await Promise.all(scopes.map(scope => index().find({ scope }, { sort: { field: 'startAt', direction: -1 }, limit: LIST_MAX, range: { field: 'startAt', gt: since } }))))
        .flat();
      const seen = new Set<string>();
      const items: { messageId: string; kind: 'dm' | 'group'; chat: string; chatName: string; chatAvatar: string; event: PresentedEvent }[] = [];
      for (const row of rows) {
        if (seen.has(row.messageId)) continue;
        seen.add(row.messageId);
        const found = await deps.findMessage(row.messageId, user.id).catch(() => null);
        const event = found?.message.event;
        if (!found || found.message.deletedForEveryone || !event) continue;
        const m = found.message as EventMessage & { groupId?: string; receiverId?: string };
        const chat = found.kind === 'group' ? `group:${m.groupId}` : `dm:${m.senderId === user.id ? m.receiverId : m.senderId}`;
        const info = deps.chatInfo?.(user.id, chat);
        if (!info) continue;
        items.push({ messageId: row.messageId, kind: found.kind, chat, chatName: info.name, chatAvatar: info.avatar, event: presentEvent(event, user.id) });
      }
      const now = Date.now();
      const rank = (item: typeof items[number]) => (item.event.status === 'upcoming' || item.event.status === 'ongoing' ? 0 : 1);
      items.sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? a.event.startAt - b.event.startAt : b.event.startAt - a.event.startAt));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ items: items.slice(0, LIST_MAX), now });
    } catch (error) {
      console.error('[Events] list failed:', (error as Error).message);
      res.status(503).json({ error: 'Could not load events. Please try again.' });
    }
  });

  /** Going / Interested / Can't go, or take the answer back (response: null). Only ever for yourself. */
  app.post('/api/chat-cards/:messageId/rsvp', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = idOf(req);
    if (!id) return res.status(404).json({ error: 'Message not found' });
    const answer = req.body?.response;
    if (answer !== null && !RSVPS.includes(answer)) return res.status(400).json({ error: 'Choose Going, Interested or Can\'t go.' });
    try {
      const result = await serial(id, async () => {
        const found = await deps.findMessage(id, user.id);
        const event = found?.message.event;
        if (!found || found.message.deletedForEveryone) return { status: 404, error: 'Message not found' };
        if (!event) return { status: 400, error: 'This message is not an event.' };
        if (event.cancelledAt) return { status: 409, error: 'This event was cancelled.', code: 'event-cancelled' };
        if (Date.now() >= eventEndsAt(event)) return { status: 409, error: 'This event has ended.', code: 'event-ended' };
        const before = event.rsvp?.[user.id] || null;
        if (before === answer) return { status: 200, event, kind: found.kind, message: found.message, changed: false };
        const rsvp = { ...(event.rsvp || {}) };
        if (answer) rsvp[user.id] = answer as Rsvp; else delete rsvp[user.id];
        const next: StoredEvent = { ...event, rsvp, rev: (event.rev || 0) + 1 };
        await deps.save(found.kind, id, { set: { event: next } });
        return { status: 200, event: next, kind: found.kind, message: { ...found.message, event: next }, changed: true };
      });
      if (!('event' in result) || !result.event) return fail(res, result as { status: number; error: string; code?: string });
      res.json({ event: presentEvent(result.event, user.id) });
      if (result.changed) {
        void deps.emit(result.kind, id, result.message).catch(() => undefined);
        // The creator hears about answers (not their own), like WhatsApp.
        if (answer && result.event.creatorId !== user.id) void deps.notify(result.kind, result.message, [result.event.creatorId], `${user.name || 'Someone'} ${answerWords[answer as Rsvp]} "${result.event.title}"`, `event-rsvp-${result.event.id}`).catch(() => undefined);
      }
    } catch (error) {
      console.error('[Events] answer failed:', (error as Error).message);
      if (!res.headersSent) res.status(503).json({ error: 'Could not save your answer. Please try again.' });
    }
  });

  /** Edit (the creator only): name, time, place, link, description, photo, notes. */
  app.patch('/api/chat-cards/:messageId/event', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = idOf(req);
    if (!id) return res.status(404).json({ error: 'Message not found' });
    try {
      const result = await serial(id, async () => {
        const found = await deps.findMessage(id, user.id);
        const event = found?.message.event;
        if (!found || found.message.deletedForEveryone) return { status: 404, error: 'Message not found' };
        if (!event) return { status: 400, error: 'This message is not an event.' };
        if (event.creatorId !== user.id) return { status: 403, error: 'Only the person who created this event can edit it.' };
        if (event.cancelledAt) return { status: 409, error: 'This event was cancelled.', code: 'event-cancelled' };
        const cleaned = cleanEventInput(req.body?.event, user.id, Date.now(), event);
        if ('error' in cleaned) return { status: 400, error: cleaned.error };
        // Nothing changed (a repeat of the same edit, e.g. sent again after a lost answer): saved already,
        // nobody is notified again.
        const same = (['title', 'startAt', 'endAt', 'description', 'location', 'link', 'imageUrl', 'extra'] as const)
          .every(key => (cleaned.event[key] ?? '') === (event[key] ?? ''));
        if (same) return { status: 200, event, unchanged: true };
        await deps.save(found.kind, id, { set: { event: cleaned.event } });
        return { status: 200, event: cleaned.event, before: event, kind: found.kind, message: { ...found.message, event: cleaned.event } };
      });
      if (!('event' in result) || !result.event) return fail(res, result as { status: number; error: string; code?: string });
      res.json({ event: presentEvent(result.event, user.id) });
      if ('unchanged' in result) return;
      void deps.emit(result.kind, id, result.message).catch(() => undefined);
      void plan(result.kind, id, result.event).catch(error => console.warn('[Events] reminder not saved:', (error as Error).message));
      void indexEvent(result.kind, result.message).catch(() => undefined);
      const moved = result.before.startAt !== result.event.startAt || result.before.endAt !== result.event.endAt;
      const placed = result.before.location !== result.event.location || result.before.link !== result.event.link;
      const what = moved && placed ? 'changed the time and place of' : moved ? 'changed the time of' : placed ? 'changed the place of' : 'updated';
      const everyone = (await deps.members(result.kind, result.message).catch(() => [] as string[])).filter(person => person !== user.id);
      void deps.notify(result.kind, result.message, everyone, `${user.name || 'Someone'} ${what} the event "${result.event.title}"`, `event-${result.event.id}`).catch(() => undefined);
    } catch (error) {
      console.error('[Events] edit failed:', (error as Error).message);
      if (!res.headersSent) res.status(503).json({ error: 'Could not save the event. Please try again.' });
    }
  });

  /** Cancel (the creator, or a group admin). Answers are kept so people see who was coming. */
  app.post('/api/chat-cards/:messageId/cancel-event', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = idOf(req);
    if (!id) return res.status(404).json({ error: 'Message not found' });
    try {
      const result = await serial(id, async () => {
        const found = await deps.findMessage(id, user.id);
        const event = found?.message.event;
        if (!found || found.message.deletedForEveryone) return { status: 404, error: 'Message not found' };
        if (!event) return { status: 400, error: 'This message is not an event.' };
        if (event.creatorId !== user.id && !found.isChatAdmin) return { status: 403, error: 'Only the person who created this event can cancel it.' };
        if (event.cancelledAt) return { status: 409, error: 'This event was already cancelled.', code: 'event-cancelled' };
        const next: StoredEvent = { ...event, cancelledAt: Date.now(), cancelledBy: user.id, rev: (event.rev || 0) + 1 };
        await deps.save(found.kind, id, { set: { event: next } });
        return { status: 200, event: next, kind: found.kind, message: { ...found.message, event: next } };
      });
      if (!('event' in result) || !result.event) return fail(res, result as { status: number; error: string; code?: string });
      res.json({ event: presentEvent(result.event, user.id) });
      void deps.emit(result.kind, id, result.message).catch(() => undefined);
      void plan(result.kind, id, result.event).catch(() => undefined);
      const everyone = (await deps.members(result.kind, result.message).catch(() => [] as string[])).filter(person => person !== user.id);
      void deps.notify(result.kind, result.message, everyone, `${user.name || 'Someone'} cancelled the event "${result.event.title}"`, `event-${result.event.id}`).catch(() => undefined);
    } catch (error) {
      console.error('[Events] cancel failed:', (error as Error).message);
      if (!res.headersSent) res.status(503).json({ error: 'Could not cancel the event. Please try again.' });
    }
  });

  return {
    created(kind, message) {
      if (message.event) void plan(kind, message._id, message.event).catch(error => console.warn('[Events] reminder not saved:', (error as Error).message));
      if (message.event) void indexEvent(kind, message).catch(error => console.warn('[Events] not listed:', (error as Error).message));
    }
  };
}
