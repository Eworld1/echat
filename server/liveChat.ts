import crypto from 'node:crypto';
import type { Firestore, DocumentData } from 'firebase-admin/firestore';
import { chatPartOf, type LiveChatBackup, type SavedLive } from './liveChatBackup.js';

/**
 * Live chat.
 *
 * Comments live in Firestore liveStreams/{streamId}/comments (the Go Live server writes Super Chats and
 * gifts there too, and pin / Q&A read them there). Only reading is different from before: this server keeps
 * ONE listener per live that people are watching and answers every phone from memory. A comment is read
 * from the database once, not again by every viewer every 2 seconds (that used up the free daily reads,
 * after which every comment failed).
 */

export interface LiveChatLimits {
  /** Viewers: shortest time between two comments, and most per minute. */
  minGapMs: number;
  perMinute: number;
  /** Host, co-hosts and Echat admins. */
  hostMinGapMs: number;
  hostPerMinute: number;
}

const number = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};
export const limitsFromEnv = (env: Record<string, string | undefined> = process.env): LiveChatLimits => ({
  minGapMs: number(env.LIVE_COMMENT_MIN_GAP_MS, 2000),
  perMinute: number(env.LIVE_COMMENT_PER_MINUTE, 30),
  hostMinGapMs: number(env.LIVE_HOST_COMMENT_MIN_GAP_MS, 500),
  hostPerMinute: number(env.LIVE_HOST_COMMENT_PER_MINUTE, 90)
});

export const MAX_COMMENT_LENGTH = 500;
const KEEP = 200;
const READY_TIMEOUT_MS = 8000;
const RETRY_AFTER_FAILURE_MS = 10_000;
const NOT_FOUND_MS = 3000;
const IDLE_MS = 5 * 60_000;
const CHECK_TTL_MS = 5000;

/** A refusal with a message people can read and a code the app can act on. */
export class LiveChatError extends Error {
  constructor(public status: number, public code: string, message: string, public retryAfter?: number, public cause?: unknown) {
    super(message);
  }
}
const unavailable = (cause?: unknown) => new LiveChatError(503, 'chat-unavailable', 'Live chat is temporarily unavailable. Please try again shortly.', 10, cause);

export interface LiveComment {
  id: string; userId: string; userName: string; userAvatar: string; text: string; createdAt: number;
  kind?: string; isHost?: boolean; replyTo?: { id: string; userName: string; text: string }; [key: string]: unknown;
}

export interface LiveChatAuthor {
  /** Echat user id, then the Firebase login id when it differs (older accounts). */
  ids: string[];
  name: string;
  avatar: string;
  isAdmin: boolean;
  /** Verified Echat account (shown as a check next to the name). */
  verified?: boolean;
}

export interface LiveChatDeps {
  /** Echat Live's database: liveStreams/{id} (+ comments) and liveTimeouts, where the Go Live functions write. */
  firestore: Firestore | null;
  /** The app's database: blocks and followers (the same as `firestore` when there is only one). */
  appFirestore?: Firestore | null;
  limits: LiveChatLimits;
  /** Blocked in Echat itself (either direction). */
  isBlockedBetween: (a: string, b: string) => boolean;
  broadcast: (message: Record<string, unknown>) => void;
  /** Only to these people (a comment held by the word filter: its writer and the moderators). */
  sendToUsers?: (userIds: string[], message: Record<string, unknown>) => void;
  /** A copy of each live's chat rules and comments (MongoDB): the chat keeps working when Firestore refuses. */
  backup?: LiveChatBackup;
  now?: () => number;
}

interface Room {
  streamId: string;
  data: DocumentData | null;
  comments: Map<string, LiveComment>;
  ready: Promise<void>;
  stop: () => void;
  /** A listener died (for example the database refused): what we hold is kept and a new one is tried later. */
  broken: number;
  lastUsed: number;
  lastAt: number;
  /** Who may not comment, kept current by listeners (no reads per comment). */
  mod: Moderation;
  /** What was last copied to the backup (nothing is written again when nothing changed). */
  savedKey: string;
}

/**
 * The host's blocks (both ways) and this live's timeouts, from three listeners per live. Checking a comment
 * then costs no database reads, so commenting keeps working when the free daily reads are used up.
 * If a listener stops, the last known lists are kept (never forgotten).
 */
interface Moderation {
  ready: boolean;
  hostId: string;
  blocked: Set<string>;
  timeouts: Map<string, number>;
  stop: () => void;
}
const newModeration = (): Moderation => ({ ready: false, hostId: '', blocked: new Set(), timeouts: new Map(), stop: () => {} });

/** Control characters and "reverse the text" marks removed; one line; React escapes the rest on screen. */
export function cleanCommentText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const byTime = (a: LiveComment, b: LiveComment) => Number(a.createdAt) - Number(b.createdAt) || a.id.localeCompare(b.id);

export function createLiveChat(deps: LiveChatDeps) {
  const now = deps.now || Date.now;
  const rooms = new Map<string, Room>();
  const refused = new Map<string, { until: number; missing: boolean; cause?: unknown }>();
  const sent = new Map<string, number[]>();
  const inFlight = new Map<string, Promise<LiveComment>>();
  const checks = new Map<string, { at: number; problem: LiveChatError | null }>();

  const sweep = setInterval(() => {
    const at = now();
    for (const [id, room] of rooms) if (at - room.lastUsed > IDLE_MS) { room.stop(); rooms.delete(id); }
    for (const [key, times] of sent) if (!times.length || at - times[times.length - 1] > 60_000) sent.delete(key);
    for (const [key, item] of checks) if (at - item.at > 60_000) checks.delete(key);
    for (const [key, item] of refused) if (item.until < at) refused.delete(key);
  }, 60_000);
  sweep.unref?.();

  function listen(streamId: string, previous?: Room): Room {
    const database = deps.firestore!;
    const ref = database.collection('liveStreams').doc(streamId);
    const room: Room = { streamId, data: previous?.data || null, comments: previous?.comments || new Map(), ready: Promise.resolve(), stop: () => {}, broken: 0, lastUsed: now(), lastAt: previous?.lastAt || 0, mod: previous?.mod || newModeration(), savedKey: previous?.savedKey || '' };
    const unsubscribers: (() => void)[] = [];
    room.stop = () => { for (const stop of unsubscribers.splice(0)) stop(); room.mod.stop(); room.mod.stop = () => {}; };
    /** Start (once per listen) the block + timeout listeners for this live's host. */
    const watchModeration = (hostId: string) => {
      const mod = room.mod;
      if (!hostId || mod.hostId === hostId && unsubscribers.includes(mod.stop)) return;
      mod.stop();
      mod.hostId = hostId;
      // Blocks in both databases: bans made in a live (the live's database, where the host lists and lifts
      // them) and Echat-wide blocks (the app's database). Each list is kept per listener and joined.
      const lists = new Map<string, Set<string>>();
      const blockStores = [...new Set([database, deps.appFirestore || database])];
      const needed = blockStores.length * 2;
      let timeoutsLoaded = false;
      const update = () => {
        if (lists.size === needed) mod.blocked = new Set([...lists.values()].flatMap(list => [...list]));
        if (lists.size === needed && timeoutsLoaded) mod.ready = true;
        remember(room);
      };
      const failed = (what: string) => (error: unknown) => console.warn('[LiveChat] moderation listener stopped (last known list kept)', JSON.stringify({ streamId, what, ...describe(error) }));
      const stops = [
        ...blockStores.flatMap((store, index) => {
          const blocks = store.collection('blocks');
          return [
            blocks.where('blockerId', '==', hostId).onSnapshot(snapshot => { lists.set(`by-host-${index}`, new Set(snapshot.docs.map(item => String(item.get('blockedId') || '')))); update(); }, failed('blocks-by-host')),
            blocks.where('blockedId', '==', hostId).onSnapshot(snapshot => { lists.set(`of-host-${index}`, new Set(snapshot.docs.map(item => String(item.get('blockerId') || '')))); update(); }, failed('blocks-of-host'))
          ];
        }),
        database.collection('liveTimeouts').where('streamId', '==', streamId).onSnapshot(snapshot => {
          mod.timeouts = new Map(snapshot.docs.map(item => [String(item.get('userId') || ''), Number(item.get('expiresAt')) || 0]));
          timeoutsLoaded = true; update();
        }, failed('timeouts'))
      ];
      mod.stop = () => stops.forEach(stop => stop());
      unsubscribers.push(mod.stop);
    };
    room.ready = new Promise<void>((resolve, reject) => {
      let gotLive = false;
      let gotComments = false;
      const timer = setTimeout(() => fail(new Error('timed out')), READY_TIMEOUT_MS);
      const done = () => { if (gotLive && gotComments) { clearTimeout(timer); resolve(); } };
      const fail = (error: unknown) => {
        clearTimeout(timer);
        room.broken = now();
        room.stop();
        console.warn('[LiveChat] listener failed', JSON.stringify({ streamId, ...describe(error) }));
        reject(error);
      };
      unsubscribers.push(ref.onSnapshot(snapshot => {
        room.data = snapshot.exists ? snapshot.data() || {} : null;
        if (room.data) { watchModeration(String(room.data.hostId || '')); remember(room); }
        gotLive = true;
        done();
      }, fail));
      unsubscribers.push(ref.collection('comments').orderBy('createdAt', 'desc').limit(KEEP).onSnapshot(snapshot => {
        room.comments = new Map(snapshot.docs.map(item => [item.id, { ...item.data(), id: item.id } as LiveComment]));
        gotComments = true;
        done();
      }, fail));
    });
    room.ready.catch(() => { /* handled by open() */ });
    return room;
  }

  /** Copy what the chat needs to the backup, when it changed (a few small writes per live, not per comment). */
  function remember(room: Room) {
    if (!deps.backup || !room.data) return;
    const mod = room.mod;
    const saved: Omit<SavedLive, 'savedAt'> = { data: chatPartOf(room.data), modReady: mod.ready, ...(mod.ready ? { blocked: [...mod.blocked].sort(), timeouts: [...mod.timeouts.entries()].sort() } : {}) };
    const key = JSON.stringify(saved);
    if (key === room.savedKey) return;
    room.savedKey = key;
    deps.backup.saveLive(room.streamId, { ...saved, savedAt: now() }).catch(error => {
      if (room.savedKey === key) room.savedKey = '';
      console.warn('[LiveChat] backup not saved', JSON.stringify({ streamId: room.streamId, ...describe(error) }));
    });
  }

  /** Firestore refused: carry on from the backup (the live's rules, bans and the comments kept there). */
  async function restore(streamId: string, room: Room): Promise<boolean> {
    if (!deps.backup) return false;
    const saved = await deps.backup.loadLive(streamId).catch(() => null);
    if (!saved?.data?.hostId || now() - Number(saved.savedAt || 0) > 24 * 3600_000) return false;
    const kept = await deps.backup.loadComments(streamId, KEEP).catch(() => [] as LiveComment[]);
    room.data = saved.data;
    for (const comment of kept) if (!room.comments.has(comment.id)) room.comments.set(comment.id, comment);
    room.lastAt = Math.max(room.lastAt, ...kept.map(comment => Number(comment.createdAt) || 0));
    if (!room.mod.ready && saved.modReady) {
      room.mod.hostId = String(saved.data.hostId);
      room.mod.blocked = new Set(saved.blocked || []);
      room.mod.timeouts = new Map(saved.timeouts || []);
      room.mod.ready = true;
    }
    room.savedKey = JSON.stringify({ data: saved.data, modReady: saved.modReady, ...(saved.modReady ? { blocked: saved.blocked, timeouts: saved.timeouts } : {}) });
    console.warn('[LiveChat] database refused: chat carries on from the backup', JSON.stringify({ streamId, comments: kept.length }));
    return true;
  }

  /** The live and its comments, from memory. 404 when there is no such live; 503 when the database refuses. */
  async function open(streamId: string): Promise<Room> {
    if (!/^[\w-]{1,128}$/.test(streamId)) throw new LiveChatError(404, 'live-not-found', 'This live was not found.');
    if (!deps.firestore) throw unavailable(new Error('Firestore is not configured on this server'));
    let room = rooms.get(streamId);
    const stale = room && room.broken ? room : undefined;
    if (!room || (stale && now() - stale.broken >= RETRY_AFTER_FAILURE_MS)) {
      const block = refused.get(streamId);
      if (block && block.until > now()) throw block.missing ? new LiveChatError(404, 'live-not-found', 'This live was not found.') : unavailable(block.cause);
      room?.stop();
      room = listen(streamId, stale);
      rooms.set(streamId, room);
    }
    room.lastUsed = now();
    try { await room.ready; }
    catch (error) {
      // Never loaded: the backup, else say so (and don't hammer the database). Loaded before: keep serving what we have.
      if (!room.data && !(await restore(streamId, room))) {
        if (rooms.get(streamId) === room) rooms.delete(streamId);
        refused.set(streamId, { until: now() + RETRY_AFTER_FAILURE_MS, missing: false, cause: error });
        throw unavailable(error);
      }
    }
    if (!room.data) {
      room.stop();
      if (rooms.get(streamId) === room) rooms.delete(streamId);
      refused.set(streamId, { until: now() + NOT_FOUND_MS, missing: true });
      throw new LiveChatError(404, 'live-not-found', 'This live was not found.');
    }
    return room;
  }

  /**
   * The chat as this person may see it: comments held by the host's word filter only for their writer and the
   * moderators (never served to anyone else, whatever app asks).
   */
  const list = async (streamId: string, viewer?: LiveChatAuthor) => {
    const room = await open(streamId);
    const all = [...room.comments.values()].sort(byTime).slice(-KEEP);
    if (!all.some(item => item.held)) return all;
    const seesHeld = viewer && room.data ? canModerate(viewer, room.data) : false;
    return all.filter(item => !item.held || seesHeld || Boolean(viewer?.ids.includes(String(item.userId))));
  };
  /** A comment with one of the host's blocked words (whole words or phrases, any case). */
  const blockedWordIn = (text: string, data: DocumentData) => {
    const words = Array.isArray(data.room?.blockedWords) ? (data.room.blockedWords as unknown[]).map(word => String(word).toLowerCase().trim()).filter(Boolean) : [];
    const lower = text.toLowerCase();
    return words.some(word => lower.includes(word));
  };
  const moderatorIds = (data: DocumentData) => [String(data.hostId || ''), ...(Array.isArray(data.room?.cohosts) ? data.room.cohosts as string[] : [])].filter(Boolean);

  const canModerate = (author: LiveChatAuthor, data: DocumentData) => {
    const cohosts = Array.isArray(data.room?.cohosts) ? data.room.cohosts as string[] : [];
    return author.isAdmin || author.ids.includes(String(data.hostId || '')) || author.ids.some(id => cohosts.includes(id));
  };

  /** Viewers only: blocked, timed out, or not a subscriber while the host limits chat to subscribers. */
  async function viewerProblem(streamId: string, data: DocumentData, author: LiveChatAuthor, mod?: Moderation): Promise<LiveChatError | null> {
    const hostId = String(data.hostId || '');
    const denied = new LiveChatError(403, 'not-allowed', 'You cannot comment on this live.');
    if (author.ids.some(id => deps.isBlockedBetween(hostId, id))) return denied;
    const subscribersOnly = data.room?.subscribersOnly === true;
    // Blocks and timeouts from memory (the listeners), not a database read per comment.
    if (mod?.ready && mod.hostId === hostId) {
      if (author.ids.some(id => mod.blocked.has(id))) return denied;
      const until = Math.max(0, ...author.ids.map(id => mod.timeouts.get(id) || 0));
      if (until > now()) return new LiveChatError(403, 'timed-out', `You can comment again in ${Math.max(1, Math.ceil((until - now()) / 60000))} min.`);
      if (!subscribersOnly) return null;
    }
    const key = `${streamId}:${author.ids[0]}:${subscribersOnly}`;
    const cached = checks.get(key);
    if (cached && now() - cached.at < CHECK_TTL_MS) return cached.problem;
    const database = deps.firestore!;
    const app = deps.appFirestore || database;
    let problem: LiveChatError | null = null;
    try {
      const pairs = author.ids.flatMap(id => [`${hostId}_${id}`, `${id}_${hostId}`]);
      const [blocks, timeouts, follows] = await Promise.all([
        Promise.all([...new Set([database, app])].map(store => store.getAll(...pairs.map(id => store.collection('blocks').doc(id))))).then(all => all.flat()),
        database.getAll(...author.ids.map(id => database.collection('liveTimeouts').doc(`${streamId}_${id}`))),
        subscribersOnly ? app.getAll(...author.ids.map(id => app.collection('followers').doc(`${id}_${hostId}`))) : Promise.resolve([])
      ]);
      const timeout = timeouts.find(item => item.exists && Number(item.get('expiresAt')) > now());
      if (blocks.some(item => item.exists)) problem = denied;
      else if (timeout) {
        const minutes = Math.max(1, Math.ceil((Number(timeout.get('expiresAt')) - now()) / 60000));
        problem = new LiveChatError(403, 'timed-out', `You can comment again in ${minutes} min.`);
      } else if (subscribersOnly && !follows.some(item => item.exists)) problem = new LiveChatError(403, 'subscribers-only', 'Only subscribers can chat in this live.');
    } catch (error) {
      if (cached) return cached.problem;
      throw unavailable(error); // never let someone past a block we could not check
    }
    checks.set(key, { at: now(), problem });
    return problem;
  }

  /** Takes one place in the person's limit; the returned function gives it back if saving fails. */
  function takeSlot(key: string, gapMs: number, perMinute: number, slowMs: number): () => void {
    const at = now();
    const times = (sent.get(key) || []).filter(time => at - time < 60_000);
    const last = times[times.length - 1] || 0;
    const gap = Math.max(gapMs, slowMs);
    if (last && at - last < gap) {
      const wait = Math.ceil((gap - (at - last)) / 1000);
      throw new LiveChatError(429, 'rate-limited', slowMs > gapMs ? `Slow mode: wait ${wait}s` : `You're commenting too fast. Wait ${wait}s.`, wait);
    }
    if (perMinute > 0 && times.length >= perMinute) {
      const wait = Math.max(1, Math.ceil((60_000 - (at - times[0])) / 1000));
      throw new LiveChatError(429, 'rate-limited', `You've sent ${perMinute} comments this minute. Wait ${wait}s.`, wait);
    }
    sent.set(key, [...times, at]);
    return () => sent.set(key, (sent.get(key) || []).filter(time => time !== at));
  }

  async function post(streamId: string, author: LiveChatAuthor, body: Record<string, unknown>): Promise<LiveComment> {
    const text = cleanCommentText(body.text);
    if (!text) throw new LiveChatError(400, 'empty-comment', 'Write a comment first.');
    if (text.length > MAX_COMMENT_LENGTH) throw new LiveChatError(400, 'too-long', `Comments can be up to ${MAX_COMMENT_LENGTH} characters.`);
    const kind = typeof body.kind === 'string' ? body.kind : '';
    if (kind && kind !== 'question') throw new LiveChatError(400, 'bad-kind', 'Use the buttons to send Super Chats and gifts.');
    const clientId = typeof body.clientId === 'string' && /^[\w-]{8,64}$/.test(body.clientId) ? body.clientId : '';
    const userId = author.ids[0];

    const room = await open(streamId);
    const data = room.data!;
    // The same send repeated (a retry, a double tap): the one saved comment, not a second one.
    const id = clientId ? `c_${crypto.createHash('sha256').update(`${userId}:${clientId}`).digest('hex').slice(0, 28)}` : `c_${crypto.randomBytes(14).toString('hex')}`;
    const existing = room.comments.get(id);
    if (existing) return existing;
    const key = `${streamId}:${id}`;
    const running = inFlight.get(key);
    if (running) return running;

    if (data.isActive !== true) throw new LiveChatError(410, 'live-ended', 'This live has ended.');
    const work = (async () => {
      const moderator = canModerate(author, data);
      if (!moderator) {
        const problem = await viewerProblem(streamId, data, author, room.mod);
        if (problem) throw problem;
        if (data.room?.emojiOnly === true && /[\p{L}\p{N}]/u.test(text)) throw new LiveChatError(403, 'emoji-only', 'Emoji-only chat: send emojis only.');
      }
      const release = takeSlot(`${streamId}:${userId}`,
        moderator ? deps.limits.hostMinGapMs : deps.limits.minGapMs,
        moderator ? deps.limits.hostPerMinute : deps.limits.perMinute,
        moderator ? 0 : Number(data.room?.slowMode || 0) * 1000);
      // The quoted comment comes from what is saved, never from what the phone says someone wrote.
      const quoted = body.replyTo && typeof body.replyTo === 'object' ? room.comments.get(String((body.replyTo as Record<string, unknown>).id || '')) : undefined;
      room.lastAt = Math.max(now(), room.lastAt + 1); // two comments never share a time: the order is fixed
      const comment = {
        userId,
        userName: author.name,
        userAvatar: author.avatar,
        text,
        createdAt: room.lastAt,
        ...(kind ? { kind } : {}),
        ...(author.ids.includes(String(data.hostId || '')) ? { isHost: true } : {}),
        ...(author.verified ? { userVerified: true } : {}),
        // The host's word filter: kept, but only its writer and the moderators see it.
        ...(!moderator && blockedWordIn(text, data) ? { held: true } : {}),
        ...(quoted ? { replyTo: { id: quoted.id, userName: String(quoted.userName || ''), text: String(quoted.text || '').slice(0, 80) } } : {})
      };
      const ref = deps.firestore!.collection('liveStreams').doc(streamId).collection('comments').doc(id);
      const saved: LiveComment = { ...comment, id };
      try { await ref.create(comment); }
      catch (error) {
        if ((error as { code?: unknown })?.code === 6) { // already saved (retry after a restart)
          release();
          const snapshot = await ref.get().catch(() => null);
          if (snapshot?.exists) return { ...snapshot.data(), id } as LiveComment;
          throw new LiveChatError(503, 'save-failed', 'Your comment was not saved. Please try again.', 5, error);
        }
        // Firestore refused the write: the backup keeps it and everyone still gets it at once.
        const kept = deps.backup ? await deps.backup.saveComment(streamId, saved).then(() => true, () => false) : false;
        if (!kept) { release(); throw new LiveChatError(503, 'save-failed', 'Your comment was not saved. Please try again.', 5, error); }
        console.warn('[LiveChat] comment kept in the backup only', JSON.stringify({ streamId, commentId: id, ...describe(error) }));
      }
      deps.backup?.saveComment(streamId, saved).catch(() => { /* the Firestore copy is the main one */ });
      (rooms.get(streamId) || room).comments.set(id, saved);
      // Saved is what counts: if telling the other screens fails, they pick it up on their next read.
      try {
        if (saved.held) deps.sendToUsers?.([...new Set([userId, ...moderatorIds(data)])], { type: 'live_comment', streamId, comment: saved });
        else deps.broadcast({ type: 'live_comment', streamId, comment: saved });
      }
      catch (error) { console.warn('[LiveChat] broadcast failed', JSON.stringify({ streamId, commentId: id, ...describe(error) })); }
      return saved;
    })();
    inFlight.set(key, work);
    try { return await work; } finally { inFlight.delete(key); }
  }

  return {
    open,
    list,
    post,
    canModerate,
    forget(streamId: string, commentIds: string[]) { for (const id of commentIds) rooms.get(streamId)?.comments.delete(id); },
    /** A block / timeout just changed: check again on the next comment. */
    recheck(streamId: string) { for (const key of checks.keys()) if (key.startsWith(`${streamId}:`)) checks.delete(key); },
    /** The host just blocked someone here: refused at once (the listener confirms it a moment later). */
    noteBlocked(streamId: string, userId: string) { const room = rooms.get(streamId); if (room) { room.mod.blocked.add(userId); remember(room); } },
    /** Someone was just timed out here: refused at once. */
    noteTimeout(streamId: string, userId: string, expiresAt: number) { const room = rooms.get(streamId); if (room) { room.mod.timeouts.set(userId, expiresAt); remember(room); } },
    close() { clearInterval(sweep); for (const room of rooms.values()) room.stop(); rooms.clear(); }
  };
}

/** What goes in the server log about a failure: the kind of problem, never the person's words. */
export function describe(error: unknown): { category: string; code: string; detail: string } {
  const code = String((error as { code?: unknown })?.code ?? '');
  const detail = String((error as Error)?.message || error || '').slice(0, 300);
  const category = code === '8' || /quota|resource.exhausted/i.test(detail) ? 'database-quota'
    : code === '7' || code === '16' || /permission|unauthenticated/i.test(detail) ? 'database-permission'
    : code === '14' || /unavailable|timed out|deadline/i.test(detail) ? 'database-unreachable'
    : 'server-error';
  return { category, code, detail };
}
