/**
 * Echat Live Connect (Echat Chat): go live from a 1-to-1 or group chat. Not a call: one person broadcasts
 * (camera + microphone) and the people they allow watch. Video goes through LiveKit, the same service as
 * Echat Conference, so it works for many viewers: the broadcaster sends once, LiveKit passes it on.
 *
 * Who may watch is decided here, never by the app:
 *  - the people in the chat it was started from (the other person in a 1-to-1 chat, or the group's
 *    members), when the broadcaster keeps "People in this chat" on;
 *  - friends the broadcaster picked;
 *  - never anyone who blocked the broadcaster, or whom the broadcaster blocked.
 * Viewers get a watch-only ticket (no camera, no microphone). Only the broadcaster can end it.
 * The broadcaster can ask one viewer at a time on camera (they must say yes); LiveKit then lets that viewer
 * send camera + microphone, and takes it back when they go back to watching or are taken off.
 * The broadcaster's app checks in every 20 s; if it goes quiet for 75 s the live ends by itself, so a
 * live is never left "on" when the phone died or lost the network for good.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.js';
import { realAvatar } from './avatar.js';
import type { User } from './types.js';
import type { PushPayload } from './push.js';
import { isChatMuted } from './chatSettings.js';

export interface LiveConnectVideo {
  url: string;
  ticket: (options: { identity: string; name: string; room: string; teacher: boolean; minutes: number; metadata?: string; watchOnly?: boolean }) => Promise<string>;
  endRoom: (room: string) => Promise<void>;
  removePerson?: (room: string, identity: string) => Promise<void>;
  /** Guests (stage 4): allow / stop camera + microphone for someone already watching. */
  setPublish?: (room: string, identity: string, allowed: boolean) => Promise<void>;
}

export interface LiveConnectDeps {
  /** Phone notifications (stage 3). */
  pushTo?(userIds: string[], payload: Omit<PushPayload, 'badge'>): void;
  getAuthUser(req: Request): User | null | undefined;
  sendToUser(userId: string, data: Record<string, unknown>): void;
  video(): LiveConnectVideo | null;
  isBlockedBetween(a: string, b: string): boolean;
  /** The broadcaster blocks someone (the same block as everywhere in Echat). */
  blockUser?(blockerId: string, targetId: string): void;
  /** A report about a live, a comment or a viewer: to the Echat admins. */
  reportToAdmins?(reporterId: string, text: string): void;
  /** Test hook: how long the broadcaster may stay silent (default 75 s). */
  silenceMs?: number;
  /** Test hook: how long reactions are gathered before being sent out together (default 400 ms). */
  reactionBatchMs?: number;
}

/** One comment. clientId comes from the phone (the same id on every retry, so a comment is never saved twice). */
export interface LiveComment { id: string; seq: number; clientId: string; userId: string; text: string; at: number; deleted?: boolean }
export const LIVE_REACTIONS = ['❤️', '👍', '😂', '😮', '👏', '🔥'] as const;

/** dm / group: from a chat. menu: from Chats ⋮ > Go live, not tied to a chat (who can watch: `audience`). */
export type LiveSource = { kind: 'dm'; partnerId: string } | { kind: 'group'; groupId: string } | { kind: 'menu' };
/** A ⋮ menu live: my accepted friends, or also anyone signed in who has the link. (Private never reaches the server.) */
export type LiveAudience = 'friends' | 'link';
export interface LiveSeat { joinedAt: number; leftAt?: number; watching: boolean }
/** Someone watching a Link access live without an account. The id is random (never linked to anyone). */
export interface LiveVisitor { key: string; joinedAt: number; lastSeen: number }
export interface LiveBroadcast {
  id: string;
  room: string;
  hostId: string;
  title: string;
  source: LiveSource;
  /** ⋮ menu lives only. */
  audience?: LiveAudience;
  /** Link access: people without an account may watch (watch and read comments only). */
  guestsAllowed?: boolean;
  /** Watching without an account now: visitor id -> private key (for this visit only) and when last heard from. */
  visitors?: Record<string, LiveVisitor>;
  /** How many watched without an account (for the summary). */
  visitorsEver?: number;
  /** People in the chat can watch. */
  includeChat: boolean;
  /** Viewers may invite their own friends (the broadcaster chose it). */
  allowShare: boolean;
  /** Already told it started (once per person per live). */
  notified: string[];
  /** Friends the broadcaster added. */
  invited: string[];
  startedAt: number;
  endedAt?: number;
  endReason?: 'ended' | 'host-lost' | 'host-left-group';
  lastAlive: number;
  seats: Record<string, LiveSeat>;
  /** Most people watching at the same time (as reported by the broadcaster's LiveKit room, never more than joined). */
  peakWatching: number;
  /** Live comments, oldest first (the last MAX_COMMENTS kept). seq goes up by one per comment. */
  comments: LiveComment[];
  seq: number;
  commentsTotal: number;
  reactionsTotal: number;
  pinnedId?: string;
  /** Removed by the broadcaster: can't watch this live again. */
  removed: string[];
  /** The viewer on camera with the broadcaster now (one at a time). */
  guestId?: string;
  /** The broadcaster asked this viewer to come on camera (waiting for yes / no). */
  guestAsk?: { userId: string; at: number };
  /** Everyone who was on camera as a guest (for the summary). */
  guestsEver: string[];
  /** Paused by the broadcaster since (camera + microphone off for everyone). */
  pausedAt?: number;
  pausedMs: number;
}

const ID = /^[\w-]{1,80}$/;
const TICKET_MINUTES = 4 * 60;
const MAX_INVITED = 200;
const MAX_COMMENTS = 500;
const COMMENT_MAX_LENGTH = 300;
const CLIENT_ID = /^[\w-]{6,64}$/;
/** A guest invitation is answered within a minute, or it lapses. */
const GUEST_ASK_MS = 60_000;
/** Watching without an account: at most this many at once per live (LiveKit minutes cost money). */
const MAX_VISITORS = 50;
/** A visitor's page reads comments every few seconds; silent this long = gone. */
const VISITOR_IDLE_MS = 30_000;
const VISITOR_ID = /^visitor_[0-9a-f]{16}$/;

export function registerLiveConnectRoutes(app: Express, deps: LiveConnectDeps) {
  const lives = new Map<string, LiveBroadcast>();
  const byHost = new Map<string, string>();
  const silenceMs = deps.silenceMs ?? 75_000;

  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };

  /** Everyone allowed to watch (the broadcaster not included). */
  const audienceOf = (live: LiveBroadcast): string[] => {
    const ids = new Set<string>(live.invited);
    // ⋮ menu live: all my accepted friends (Friends and Link access alike; they are the ones told it started).
    if (live.source.kind === 'menu') for (const id of db.getUserById(live.hostId)?.friends || []) ids.add(id);
    if (live.includeChat && live.source.kind !== 'menu') {
      if (live.source.kind === 'dm') ids.add(live.source.partnerId);
      else for (const id of db.getChatGroup(live.source.groupId)?.members || []) ids.add(id);
    }
    ids.delete(live.hostId);
    return [...ids].filter(id => !deps.isBlockedBetween(live.hostId, id) && !live.removed.includes(id));
  };
  /**
   * Who may watch. Link access: also anyone signed in who has the link (never someone in a block with the
   * broadcaster, never someone they removed). Having a Friends-only live's link gives nothing.
   */
  const mayWatch = (live: LiveBroadcast, userId: string) => userId === live.hostId || audienceOf(live).includes(userId)
    || (live.audience === 'link' && Boolean(db.getUserById(userId)) && !deps.isBlockedBetween(live.hostId, userId) && !live.removed.includes(userId));
  /** Lives shown to me (Live now, banners): only lives meant for me; a link live is never advertised to strangers. */
  const listedFor = (live: LiveBroadcast, userId: string) => userId === live.hostId || audienceOf(live).includes(userId);
  const watching = (live: LiveBroadcast) => Object.entries(live.seats).filter(([id, seat]) => seat.watching && id !== live.hostId).map(([id]) => id);
  const visitorCount = (live: LiveBroadcast) => Object.keys(live.visitors || {}).length;

  const person = (id: string) => { const user = db.getUserById(id); return { id, name: user?.name || 'Echat member', avatar: realAvatar(user?.avatar) || '' }; };
  /** What the app sees. The chat it belongs to is given from this viewer's side (for a 1-to-1 live: the broadcaster). */
  const present = (live: LiveBroadcast) => ({
    id: live.id, title: live.title, host: person(live.hostId), startedAt: live.startedAt,
    ...(live.endedAt ? { endedAt: live.endedAt, endReason: live.endReason } : {}),
    source: live.source.kind === 'group' ? { kind: 'group', groupId: live.source.groupId, groupName: db.getChatGroup(live.source.groupId)?.name || 'Group' } : live.source.kind === 'menu' ? { kind: 'menu' } : { kind: 'dm', partnerId: live.source.partnerId },
    ...(live.audience ? { audience: live.audience } : {}),
    includeChat: live.includeChat,
    allowShare: live.allowShare,
    watchingCount: watching(live).length + visitorCount(live),
    ...(live.audience === 'link' ? { guestsAllowed: Boolean(live.guestsAllowed), guestsWatching: visitorCount(live) } : {}),
    guest: live.guestId ? person(live.guestId) : null,
    paused: Boolean(live.pausedAt)
  });
  const summaryOf = (live: LiveBroadcast) => {
    const joined = Object.keys(live.seats).filter(id => id !== live.hostId);
    const end = live.endedAt || Date.now();
    return {
      durationMs: Math.max(0, end - live.startedAt),
      viewersJoined: joined.length,
      peakWatching: Math.min(live.peakWatching, joined.length + (live.visitorsEver || 0)),
      allowedViewers: audienceOf(live).length,
      comments: live.commentsTotal,
      reactions: live.reactionsTotal,
      guests: live.guestsEver.length,
      guestViewers: live.visitorsEver || 0,
      pausedMs: live.pausedMs + (live.pausedAt ? Math.max(0, end - live.pausedAt) : 0)
    };
  };
  /** A comment as the apps see it: who wrote it (name, photo, broadcaster, guest or viewer). */
  const commentOut = (live: LiveBroadcast, comment: LiveComment) => {
    const author = person(comment.userId);
    const role = comment.userId === live.hostId ? 'host' : comment.userId === live.guestId ? 'guest' : 'viewer';
    return { id: comment.id, seq: comment.seq, clientId: comment.clientId, userId: comment.userId, name: author.name, avatar: author.avatar, role, text: comment.text, at: comment.at };
  };
  const pinnedOut = (live: LiveBroadcast) => {
    const pinned = live.pinnedId ? live.comments.find(item => item.id === live.pinnedId && !item.deleted) : undefined;
    return pinned ? commentOut(live, pinned) : null;
  };
  /** Comments since `after` (for a phone that reconnected), plus what was deleted meanwhile. */
  const commentsSince = (live: LiveBroadcast, after: number) => ({
    comments: live.comments.filter(item => item.seq > after && !item.deleted).slice(-100).map(item => commentOut(live, item)),
    deletedIds: live.comments.filter(item => item.deleted).map(item => item.id),
    pinned: pinnedOut(live),
    lastSeq: live.seq
  });
  /** What the share link's page and visitors see: no account ids anywhere. */
  const publicOf = (live: LiveBroadcast) => {
    const host = person(live.hostId);
    return { title: live.title, host: { name: host.name, avatar: host.avatar }, startedAt: live.startedAt, watchingCount: watching(live).length + visitorCount(live), paused: Boolean(live.pausedAt), audience: live.audience || 'chat', ...(live.audience === 'link' ? { guestsAllowed: Boolean(live.guestsAllowed) } : {}) };
  };
  /** Comments for visitors: names and words only (no account ids). */
  const visitorComments = (live: LiveBroadcast, after: number) => {
    const page = commentsSince(live, after);
    const strip = (item: ReturnType<typeof commentOut>) => ({ id: item.id, seq: item.seq, name: item.name, avatar: item.avatar, role: item.role, text: item.text, at: item.at });
    return { comments: page.comments.map(strip), deletedIds: page.deletedIds, pinned: page.pinned ? strip(page.pinned) : null, lastSeq: page.lastSeq };
  };
  /** Comments, reactions and pins go to the broadcaster and the people watching now. */
  const tellWatchers = (live: LiveBroadcast, data: Record<string, unknown>) => {
    for (const id of new Set([live.hostId, ...Object.entries(live.seats).filter(([, seat]) => seat.watching).map(([id]) => id)])) {
      if (mayWatch(live, id)) deps.sendToUser(id, data);
    }
  };
  // Little speed limits (per person, per live): no flooding.
  const recent = new Map<string, number[]>();
  const allow = (key: string, max: number, windowMs: number) => {
    const now = Date.now();
    const list = (recent.get(key) || []).filter(at => now - at < windowMs);
    if (list.length >= max) { recent.set(key, list); return false; }
    list.push(now);
    recent.set(key, list);
    if (recent.size > 20_000) recent.clear();
    return true;
  };
  // Reactions are gathered for a moment and sent out together (a burst of hearts is one message, not fifty).
  const reactionBatches = new Map<string, Record<string, number>>();
  const reactionTimers = new Map<string, NodeJS.Timeout>();
  const flushReactions = (live: LiveBroadcast) => {
    reactionTimers.delete(live.id);
    const counts = reactionBatches.get(live.id);
    reactionBatches.delete(live.id);
    if (counts && !live.endedAt) tellWatchers(live, { type: 'live_connect_reactions', liveId: live.id, counts });
  };
  const tell = (live: LiveBroadcast, data: Record<string, unknown>) => {
    // Only people allowed to watch (someone removed from the group stops hearing about it), and whoever is
    // watching now through a link (so they see changes and the end too).
    const watchingNow = Object.entries(live.seats).filter(([id, seat]) => seat.watching && mayWatch(live, id)).map(([id]) => id);
    for (const id of new Set([live.hostId, ...audienceOf(live), ...watchingNow])) deps.sendToUser(id, data);
  };

  /**
   * Tell people a live started (once per person per live): a phone notification that opens the live,
   * except for people who muted that chat (the group, or their chat with the broadcaster). The app
   * shows its own banner from the live message, with the same mute rule.
   */
  const announce = (live: LiveBroadcast, ids: string[], by: User) => {
    const fresh = ids.filter(id => id !== live.hostId && !live.notified.includes(id));
    if (!fresh.length) return;
    live.notified.push(...fresh);
    const host = person(live.hostId);
    const group = live.source.kind === 'group' ? db.getChatGroup(live.source.groupId) : undefined;
    const muted = (id: string) => {
      const settings = db.getUserById(id)?.chatSettings;
      return isChatMuted(settings, live.hostId) || Boolean(group && group.members.includes(id) && isChatMuted(settings, group.id));
    };
    const toPush = fresh.filter(id => !muted(id));
    // Counts only (no names): shows in the server log that people were told once, and muted chats skipped.
    console.info(`[Live Connect] ${live.id}: told ${fresh.length}, phone alerts ${toPush.length}`);
    if (!toPush.length || !deps.pushTo) return;
    const invitedBy = by.id !== live.hostId ? ` · ${by.name} invited you` : '';
    deps.pushTo(toPush, {
      kind: 'message',
      title: `${host.name} is live${group ? ` in ${group.name}` : ''}`,
      body: `${live.title || 'Tap to watch'}${invitedBy}`,
      url: `/chat?live=${encodeURIComponent(live.id)}`,
      tag: `live-${live.id}`
    });
  };

  const finish = async (live: LiveBroadcast, reason: NonNullable<LiveBroadcast['endReason']>) => {
    if (live.endedAt) return;
    live.endedAt = Date.now();
    live.endReason = reason;
    for (const seat of Object.values(live.seats)) if (seat.watching) { seat.watching = false; seat.leftAt = live.endedAt; }
    lives.delete(live.id);
    if (byHost.get(live.hostId) === live.id) byHost.delete(live.hostId);
    clearTimeout(reactionTimers.get(live.id)); reactionTimers.delete(live.id); reactionBatches.delete(live.id);
    // Everyone hears "ended" (the broadcaster gets the summary) at once. The summary is counted here, from the live
    // itself, so it never depends on LiveKit. The video room is closed in the background: on a busy server LiveKit can
    // take a while to answer, and nobody should wait for it. Watching is already over (seats and the live are gone).
    tell(live, { type: 'live_connect_ended', live: present(live), summary: summaryOf(live) });
    void deps.video()?.endRoom(live.room).catch(error => console.warn('[Live Connect] could not close the room', (error as Error)?.message));
  };

  /**
   * The guest is off camera (they went back to watching, the broadcaster took them off, they left or were
   * removed). Their permission to send is taken back in LiveKit, so their camera stops for everyone.
   */
  const dropGuest = async (live: LiveBroadcast, why: 'left' | 'removed' | 'gone') => {
    const guestId = live.guestId;
    if (!guestId) return;
    live.guestId = undefined;
    if (why !== 'gone') await deps.video()?.setPublish?.(live.room, guestId, false).catch(error => console.warn('[Live Connect] could not stop the guest camera', (error as Error)?.message));
    else void deps.video()?.setPublish?.(live.room, guestId, false).catch(() => {});
    deps.sendToUser(guestId, { type: 'live_connect_guest', liveId: live.id, status: why === 'removed' ? 'removed' : 'off' });
    deps.sendToUser(live.hostId, { type: 'live_connect_guest', liveId: live.id, status: 'left', guest: person(guestId) });
    tell(live, { type: 'live_connect_updated', live: present(live) });
  };
  /** Someone stopped watching (left, removed, out of the group): not a guest or asked any more. */
  const stoppedWatching = (live: LiveBroadcast, userId: string) => {
    if (live.guestAsk?.userId === userId) live.guestAsk = undefined;
    if (live.guestId === userId) void dropGuest(live, 'gone');
  };

  // The broadcaster went quiet (phone off, network gone for good): end it.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const live of [...lives.values()]) {
      if (now - live.lastAlive > silenceMs) { void finish(live, 'host-lost'); continue; }
      // Visitors whose page went quiet (closed without saying goodbye): their place is given back.
      const idle = Object.entries(live.visitors || {}).filter(([, visitor]) => now - visitor.lastSeen > VISITOR_IDLE_MS).map(([id]) => id);
      if (idle.length) { for (const id of idle) delete live.visitors![id]; tell(live, { type: 'live_connect_updated', live: present(live) }); }
    }
  }, Math.min(15_000, Math.max(250, Math.round(silenceMs / 3))));
  sweep.unref?.();

  const ticketFor = (video: LiveConnectVideo, live: LiveBroadcast, user: User, host: boolean) => video.ticket({
    identity: user.id, name: user.name || 'Echat member', room: live.room, teacher: false, minutes: TICKET_MINUTES,
    metadata: JSON.stringify({ avatar: realAvatar(user.avatar) || '', role: host ? 'host' : 'viewer' }),
    watchOnly: !host
  });
  const findLive = (req: Request, res: Response, user: User): LiveBroadcast | null => {
    const id = String(req.params.id || '');
    const live = ID.test(id) ? lives.get(id) : undefined;
    // Not allowed looks the same as not there: a private live is never confirmed to outsiders.
    if (!live || !mayWatch(live, user.id)) { res.status(404).json({ error: 'This live has ended.', code: 'ended' }); return null; }
    return live;
  };

  /**
   * The share link's page (/chat/live/<id>): who is live, the title and the state, before or without signing in.
   * Only what the page shows: no account ids. Signed out: only a Link access live (a Friends or chat live is
   * "not available", never confirmed); signed in: only if I may watch. Ended or unknown looks the same.
   */
  app.get('/api/live-connect/public/:id', (req, res) => {
    if (!allow(`pub:${req.ip || ''}`, 60, 60_000)) return res.status(429).json({ error: 'Please wait a little and try again.' });
    res.set('Cache-Control', 'no-store');
    const id = String(req.params.id || '');
    const live = ID.test(id) ? lives.get(id) : undefined;
    // Signed in only when the token was checked (server.ts sets it); otherwise signed out.
    const viewerId = String(res.locals.liveViewerId || '');
    const user = viewerId ? db.getUserById(viewerId) : undefined;
    const visible = live && (user ? mayWatch(live, user.id) : live.audience === 'link');
    if (!live || !visible) return res.status(404).json({ error: 'This live has ended or is not available.', code: 'ended' });
    res.json({ live: publicOf(live), signedIn: Boolean(user) });
  });

  // ---------------- watching without an account (Link access lives where the broadcaster allowed it) ----------------
  const visitorOf = (req: Request, live: LiveBroadcast) => {
    const key = String(req.get('x-live-guest-key') || '');
    if (!/^[0-9a-f]{32}$/.test(key)) return null;
    const entry = Object.entries(live.visitors || {}).find(([, visitor]) => visitor.key === key);
    return entry ? { id: entry[0], visitor: entry[1] } : null;
  };
  const openLink = (req: Request, res: Response): LiveBroadcast | null => {
    const id = String(req.params.id || '');
    const live = ID.test(id) ? lives.get(id) : undefined;
    if (!live || live.audience !== 'link') { res.status(404).json({ error: 'This live has ended or is not available.', code: 'ended' }); return null; }
    return live;
  };

  /** A watch-only ticket under a random visitor name, and a private key for this visit. Limited per address and per live. */
  app.post('/api/live-connect/public/:id/watch', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const live = openLink(req, res); if (!live) return;
    if (!live.guestsAllowed) return res.status(403).json({ error: 'Log in to Echat to watch this live.', code: 'guests-off' });
    if (!allow(`gw:${req.ip || ''}`, 6, 10 * 60_000)) return res.status(429).json({ error: 'Please wait a little and try again.' });
    if (visitorCount(live) >= MAX_VISITORS) return res.status(429).json({ error: 'This live is full for people without an account. Log in to Echat to watch.', code: 'full' });
    const video = deps.video();
    if (!video) return res.status(503).json({ error: 'This live is not available right now. Please try again later.', code: 'not-configured' });
    const id = `visitor_${crypto.randomBytes(8).toString('hex')}`;
    let ticket: string;
    try { ticket = await video.ticket({ identity: id, name: 'Guest', room: live.room, teacher: false, minutes: TICKET_MINUTES, metadata: JSON.stringify({ avatar: '', role: 'visitor' }), watchOnly: true }); }
    catch { return res.status(503).json({ error: 'Could not open the live. Please try again.', code: 'ticket' }); }
    const now = Date.now();
    const key = crypto.randomBytes(16).toString('hex');
    live.visitors = { ...(live.visitors || {}), [id]: { key, joinedAt: now, lastSeen: now } };
    live.visitorsEver = (live.visitorsEver || 0) + 1;
    tell(live, { type: 'live_connect_updated', live: present(live) });
    res.json({ url: video.url, ticket, key, live: publicOf(live), ...visitorComments(live, 0) });
  });

  /** A visitor's page: new comments (names only), the count and whether it is still on. Also says "still here". */
  app.get('/api/live-connect/public/:id/comments', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const live = openLink(req, res); if (!live) return;
    const me = visitorOf(req, live);
    if (!me || !live.guestsAllowed) return res.status(403).json({ error: 'You can no longer watch this live.', code: 'removed' });
    me.visitor.lastSeen = Date.now();
    res.json({ live: publicOf(live), ...visitorComments(live, Math.max(0, Math.floor(Number(req.query.after) || 0))) });
  });

  /** A visitor leaves (their place is given back at once). */
  app.post('/api/live-connect/public/:id/leave', (req, res) => {
    const id = String(req.params.id || '');
    const live = ID.test(id) ? lives.get(id) : undefined;
    const me = live ? visitorOf(req, live) : null;
    if (live && me) { delete live.visitors![me.id]; tell(live, { type: 'live_connect_updated', live: present(live) }); }
    res.json({ ok: true });
  });

  /** The broadcaster lets people without an account watch, or not (off: everyone watching that way is out at once). */
  app.post('/api/live-connect/:id/guests', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who is live can change this.' });
    if (live.audience !== 'link') return res.status(400).json({ error: 'Only a Link access live can let people without Echat watch.' });
    live.guestsAllowed = req.body?.allowed === true;
    if (!live.guestsAllowed) {
      const out = Object.keys(live.visitors || {});
      live.visitors = {};
      await Promise.all(out.map(id => deps.video()?.removePerson?.(live.room, id).catch(() => undefined)));
    } else live.visitors = live.visitors || {};
    tell(live, { type: 'live_connect_updated', live: present(live) });
    res.json({ ok: true, live: present(live) });
  });

  /** Lives I may watch now (for the LIVE bar in my chats). */
  app.get('/api/live-connect', (req, res) => {
    const user = authed(req, res); if (!user) return;
    res.json({ lives: [...lives.values()].filter(live => listedFor(live, user.id)).map(present), available: Boolean(deps.video()) });
  });

  /** Start a live from a chat. */
  app.post('/api/live-connect', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const video = deps.video();
    if (!video) return res.status(503).json({ error: 'Going live is not available right now. Please try again later.', code: 'not-configured' });
    const body = (req.body || {}) as Record<string, unknown>;
    const kind = (body.source as { kind?: unknown })?.kind;
    const sourceId = String((body.source as { id?: unknown })?.id || '');
    let source: LiveSource;
    let audience: LiveAudience | undefined;
    let guestsAllowed = false;
    const chatPeople = new Set<string>();
    if (kind === 'menu') {
      // Chats ⋮ > Go live: not from a chat. Friends, or Link access (Private stays on the phone: never sent).
      if (body.audience !== 'friends' && body.audience !== 'link') return res.status(400).json({ error: 'Choose who can watch.' });
      source = { kind: 'menu' };
      audience = body.audience;
      guestsAllowed = audience === 'link' && body.guests === true;
    } else if (kind === 'group') {
      const group = ID.test(sourceId) ? db.getChatGroup(sourceId) : undefined;
      if (!group || !group.members.includes(user.id)) return res.status(404).json({ error: 'Group not found' });
      source = { kind: 'group', groupId: group.id };
      group.members.forEach(id => chatPeople.add(id));
    } else if (kind === 'dm') {
      const partner = ID.test(sourceId) ? db.getUserById(sourceId) : undefined;
      if (!partner || partner.id === user.id) return res.status(404).json({ error: 'Chat not found' });
      if (deps.isBlockedBetween(user.id, partner.id)) return res.status(403).json({ error: 'You can\'t go live in this chat.' });
      source = { kind: 'dm', partnerId: partner.id };
      chatPeople.add(partner.id);
    } else return res.status(400).json({ error: 'Go live from a chat.' });

    const includeChat = kind !== 'menu' && body.includeChat !== false;
    const allowShare = body.allowShare === true;
    // Only friends or people in this chat can be added (never a stranger by id).
    const friends = new Set(db.getUserById(user.id)?.friends || []);
    const invited = Array.from(new Set((Array.isArray(body.friendIds) ? body.friendIds : []).map(String)))
      .filter(id => id !== user.id && (friends.has(id) || chatPeople.has(id)) && Boolean(db.getUserById(id)))
      .slice(0, MAX_INVITED);
    if (kind !== 'menu' && !includeChat && !invited.length) return res.status(400).json({ error: 'Choose who can watch.' });

    const previous = byHost.get(user.id);
    if (previous && lives.get(previous)) await finish(lives.get(previous)!, 'ended'); // one live at a time
    const id = `live_${crypto.randomBytes(10).toString('hex')}`;
    const now = Date.now();
    const live: LiveBroadcast = {
      id, room: `echat-live-${id}`, hostId: user.id, title: String(body.title || '').trim().slice(0, 80), source, ...(audience ? { audience } : {}), ...(guestsAllowed ? { guestsAllowed: true, visitors: {}, visitorsEver: 0 } : {}), includeChat, invited,
      startedAt: now, lastAlive: now, seats: { [user.id]: { joinedAt: now, watching: true } }, peakWatching: 0,
      comments: [], seq: 0, commentsTotal: 0, reactionsTotal: 0, removed: [], allowShare, notified: [], guestsEver: [], pausedMs: 0
    };
    let ticket: string;
    try { ticket = await ticketFor(video, live, user, true); }
    catch (error) {
      console.error('[Live Connect] ticket failed', (error as Error)?.message);
      return res.status(503).json({ error: 'Could not go live right now. Please try again.', code: 'ticket' });
    }
    lives.set(id, live);
    byHost.set(user.id, id);
    tell(live, { type: 'live_connect_started', live: present(live) });
    announce(live, audienceOf(live), user);
    res.json({ live: present(live), url: video.url, ticket, role: 'host', allowedViewers: audienceOf(live).length, aliveEveryMs: Math.max(1000, Math.round(silenceMs / 3.5)) });
  });

  app.get('/api/live-connect/:id', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    res.json({ live: present(live) });
  });

  /** Watch: a watch-only ticket for the live's room. */
  app.post('/api/live-connect/:id/join', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    const video = deps.video();
    if (!video) return res.status(503).json({ error: 'Going live is not available right now. Please try again later.', code: 'not-configured' });
    const host = user.id === live.hostId;
    let ticket: string;
    try { ticket = await ticketFor(video, live, user, host); }
    catch { return res.status(503).json({ error: 'Could not open the live. Please try again.', code: 'ticket' }); }
    const seat = live.seats[user.id];
    live.seats[user.id] = { joinedAt: seat?.joinedAt || Date.now(), watching: true };
    tell(live, { type: 'live_connect_updated', live: present(live) });
    res.json({ live: present(live), url: video.url, ticket, role: host ? 'host' : 'viewer', aliveEveryMs: Math.max(1000, Math.round(silenceMs / 3.5)), ...commentsSince(live, 0) });
  });

  /** Stop watching (the live goes on). */
  app.post('/api/live-connect/:id/leave', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = String(req.params.id || '');
    const live = ID.test(id) ? lives.get(id) : undefined;
    const seat = live?.seats[user.id];
    if (live && seat?.watching && user.id !== live.hostId) {
      seat.watching = false; seat.leftAt = Date.now();
      stoppedWatching(live, user.id);
      tell(live, { type: 'live_connect_updated', live: present(live) });
    }
    res.json({ ok: true });
  });

  /** The broadcaster's app checking in (and the most viewers its room has seen at once). */
  app.post('/api/live-connect/:id/alive', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the broadcaster.' });
    live.lastAlive = Date.now();
    const peak = Math.round(Number(req.body?.peakWatching));
    if (Number.isFinite(peak) && peak > live.peakWatching) live.peakWatching = Math.min(peak, Object.keys(live.seats).length - 1 + (live.visitorsEver || 0));
    res.json({ ok: true, live: present(live) });
  });

  /** End the live (broadcaster only). Answers with the summary. */
  app.post('/api/live-connect/:id/end', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who went live can end it.' });
    const peak = Math.round(Number(req.body?.peakWatching));
    if (Number.isFinite(peak) && peak > live.peakWatching) live.peakWatching = Math.min(peak, Object.keys(live.seats).length - 1 + (live.visitorsEver || 0));
    await finish(live, 'ended');
    res.json({ ok: true, live: present(live), summary: summaryOf(live) });
  });

  // ---------------- guest on camera, pause (stage 4) ----------------

  /**
   * The broadcaster asks someone who is watching now to come on camera. Only one guest at a time. The
   * viewer must say yes on their own phone; nobody is ever put on camera without saying yes.
   */
  app.post('/api/live-connect/:id/guest/ask', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who is live can invite someone on camera.' });
    const target = String(req.body?.userId || '');
    if (!ID.test(target) || target === live.hostId || !live.seats[target]?.watching || !mayWatch(live, target)) return res.status(400).json({ error: 'They are not watching now.' });
    if (live.guestId && live.guestId !== target) return res.status(409).json({ error: 'Someone is already on the live with you. Take them off first.' });
    if (live.guestId === target) return res.json({ ok: true, live: present(live) });
    if (!allow(`ga:${live.id}`, 6, 60_000)) return res.status(429).json({ error: 'Please wait a little before asking again.' });
    live.guestAsk = { userId: target, at: Date.now() };
    deps.sendToUser(target, { type: 'live_connect_guest', liveId: live.id, status: 'asked', host: person(live.hostId) });
    res.json({ ok: true, live: present(live) });
  });

  /** The viewer answers: yes (they can send camera + microphone at once) or no (the broadcaster is told). */
  app.post('/api/live-connect/:id/guest/answer', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    const ask = live.guestAsk;
    if (!ask || ask.userId !== user.id || Date.now() - ask.at > GUEST_ASK_MS) return res.status(410).json({ error: 'This invitation has expired.', code: 'expired' });
    live.guestAsk = undefined;
    if (req.body?.accept !== true) {
      deps.sendToUser(live.hostId, { type: 'live_connect_guest', liveId: live.id, status: 'declined', guest: person(user.id) });
      return res.json({ ok: true, live: present(live) });
    }
    if (live.guestId && live.guestId !== user.id) return res.status(409).json({ error: 'Someone else is on the live now.' });
    if (!live.seats[user.id]?.watching) return res.status(400).json({ error: 'Open the live first.' });
    try { await deps.video()?.setPublish?.(live.room, user.id, true); }
    catch (error) {
      console.warn('[Live Connect] could not let the guest on camera', (error as Error)?.message);
      return res.status(503).json({ error: 'Could not put you on the live. Please try again.' });
    }
    live.guestId = user.id;
    if (!live.guestsEver.includes(user.id)) live.guestsEver.push(user.id);
    deps.sendToUser(live.hostId, { type: 'live_connect_guest', liveId: live.id, status: 'joined', guest: person(user.id) });
    tell(live, { type: 'live_connect_updated', live: present(live) });
    res.json({ ok: true, live: present(live) });
  });

  /** The guest goes back to watching. */
  app.post('/api/live-connect/:id/guest/leave', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (live.guestId === user.id) await dropGuest(live, 'left');
    res.json({ ok: true, live: present(live) });
  });

  /** The broadcaster takes the guest off camera (they keep watching). */
  app.post('/api/live-connect/:id/guest/remove', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who is live can do this.' });
    await dropGuest(live, 'removed');
    res.json({ ok: true, live: present(live) });
  });

  /** The guest's phone reconnected (a new connection starts watch-only): give back camera + microphone. */
  app.post('/api/live-connect/:id/guest/restore', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (live.guestId !== user.id) return res.status(403).json({ error: 'You are not on camera in this live.', code: 'not-guest' });
    try { await deps.video()?.setPublish?.(live.room, user.id, true); }
    catch { return res.status(503).json({ error: 'Could not put you back on the live. Please try again.' }); }
    res.json({ ok: true, live: present(live) });
  });

  /** Pause / continue (broadcaster): everyone sees "paused"; the broadcaster's phone turns camera + microphone off. */
  app.post('/api/live-connect/:id/pause', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who is live can pause it.' });
    const paused = req.body?.paused === true;
    if (paused && !live.pausedAt) live.pausedAt = Date.now();
    if (!paused && live.pausedAt) { live.pausedMs += Math.max(0, Date.now() - live.pausedAt); live.pausedAt = undefined; }
    tell(live, { type: 'live_connect_updated', live: present(live) });
    res.json({ ok: true, live: present(live) });
  });

  // ---------------- invitations (stage 3) ----------------

  /**
   * Share the invitation with more friends. The broadcaster can always add their friends; viewers can add
   * their own friends only when the broadcaster allowed it. Never strangers, never people in a block with
   * the broadcaster, never someone the broadcaster removed. Each new person is told once.
   */
  app.post('/api/live-connect/:id/invite', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    const isHost = user.id === live.hostId;
    if (!isHost && !live.allowShare) return res.status(403).json({ error: 'Only the person who is live can invite people to this live.' });
    if (!allow(`inv:${live.id}:${user.id}`, 10, 60_000)) return res.status(429).json({ error: 'You invited many people just now. Please wait a little.' });
    const myFriends = new Set(db.getUserById(user.id)?.friends || []);
    const already = new Set([live.hostId, ...audienceOf(live)]);
    const asked: string[] = Array.from(new Set<string>((Array.isArray(req.body?.userIds) ? req.body.userIds as unknown[] : []).map(id => String(id)))).slice(0, 50);
    const added = asked.filter(id => myFriends.has(id) && !already.has(id) && Boolean(db.getUserById(id)) && !live.removed.includes(id) && !deps.isBlockedBetween(live.hostId, id));
    if (!added.length) return res.json({ invited: [], live: present(live) });
    live.invited.push(...added);
    for (const id of added) deps.sendToUser(id, { type: 'live_connect_started', live: present(live), invitedBy: person(user.id) });
    announce(live, added, user);
    tell(live, { type: 'live_connect_updated', live: present(live) });
    res.json({ invited: added, live: present(live) });
  });

  // ---------------- comments, reactions, pin, moderation (stage 2) ----------------

  /** Comments since a number (a phone back from a network drop catches up; nothing lost, nothing twice). */
  app.get('/api/live-connect/:id/comments', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    const after = Math.max(0, Math.floor(Number(req.query.after) || 0));
    res.json(commentsSince(live, after));
  });

  /** Comment. The same clientId again (a retry after a network drop) answers the comment already saved. */
  app.post('/api/live-connect/:id/comments', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    const clientId = String(req.body?.clientId || '');
    if (!CLIENT_ID.test(clientId)) return res.status(400).json({ error: 'Please update Echat and try again.' });
    const existing = live.comments.find(item => item.userId === user.id && item.clientId === clientId);
    if (existing) return res.json({ comment: commentOut(live, existing), repeated: true });
    const text = String(req.body?.text || '').replace(/\s+/g, ' ').trim().slice(0, COMMENT_MAX_LENGTH);
    if (!text) return res.status(400).json({ error: 'Write a comment first.' });
    if (!allow(`c:${live.id}:${user.id}`, 6, 10_000)) return res.status(429).json({ error: 'Slow down a little, then comment again.' });
    const comment: LiveComment = { id: `lc_${crypto.randomBytes(8).toString('hex')}`, seq: ++live.seq, clientId, userId: user.id, text, at: Date.now() };
    live.comments.push(comment);
    live.commentsTotal += 1;
    if (live.comments.length > MAX_COMMENTS) live.comments.splice(0, live.comments.length - MAX_COMMENTS);
    const out = commentOut(live, comment);
    tellWatchers(live, { type: 'live_connect_comment', liveId: live.id, comment: out });
    res.status(201).json({ comment: out });
  });

  /** Delete a comment: the person who wrote it, or the broadcaster (moderation). */
  app.delete('/api/live-connect/:id/comments/:commentId', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    const comment = live.comments.find(item => item.id === String(req.params.commentId || ''));
    if (!comment || comment.deleted) return res.json({ ok: true });
    if (comment.userId !== user.id && user.id !== live.hostId) return res.status(403).json({ error: 'You can only delete your own comments.' });
    comment.deleted = true;
    comment.text = '';
    if (live.pinnedId === comment.id) live.pinnedId = undefined;
    tellWatchers(live, { type: 'live_connect_comment_deleted', liveId: live.id, commentId: comment.id, pinned: pinnedOut(live) });
    res.json({ ok: true });
  });

  /** Pin a comment at the top for everyone (broadcaster only). null: unpin. */
  app.post('/api/live-connect/:id/pin', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who is live can pin comments.' });
    const commentId = req.body?.commentId ? String(req.body.commentId) : '';
    if (commentId && !live.comments.some(item => item.id === commentId && !item.deleted)) return res.status(404).json({ error: 'That comment is gone.' });
    live.pinnedId = commentId || undefined;
    tellWatchers(live, { type: 'live_connect_pinned', liveId: live.id, pinned: pinnedOut(live) });
    res.json({ pinned: pinnedOut(live) });
  });

  /** A reaction (one of the six). Sent out to everyone watching in small batches. */
  app.post('/api/live-connect/:id/reactions', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    const emoji = String(req.body?.emoji || '');
    if (!(LIVE_REACTIONS as readonly string[]).includes(emoji)) return res.status(400).json({ error: 'Choose a reaction.' });
    if (!allow(`r:${live.id}:${user.id}`, 20, 5_000)) return res.json({ ok: true, counted: false }); // tapping very fast: extra taps dropped
    live.reactionsTotal += 1;
    const batch = reactionBatches.get(live.id) || {};
    batch[emoji] = (batch[emoji] || 0) + 1;
    reactionBatches.set(live.id, batch);
    if (!reactionTimers.has(live.id)) {
      const timer = setTimeout(() => flushReactions(live), deps.reactionBatchMs ?? 400);
      timer.unref?.();
      reactionTimers.set(live.id, timer);
    }
    res.json({ ok: true, counted: true });
  });

  /**
   * Broadcaster: remove a viewer from this live (they can't come back to it), and optionally block them
   * (the normal Echat block: they can't message or watch you any more).
   */
  app.post('/api/live-connect/:id/viewers/:userId/remove', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who is live can remove viewers.' });
    const target = String(req.params.userId || '');
    if (!ID.test(target) || target === live.hostId) return res.status(400).json({ error: 'Choose a viewer.' });
    // Someone watching without an account: out at once (their key stops working).
    if (VISITOR_ID.test(target)) {
      if (live.visitors) delete live.visitors[target];
      await deps.video()?.removePerson?.(live.room, target).catch(() => undefined);
      tell(live, { type: 'live_connect_updated', live: present(live) });
      return res.json({ ok: true, blocked: false, live: present(live) });
    }
    if (!live.removed.includes(target)) live.removed.push(target);
    const block = req.body?.block === true;
    if (block) deps.blockUser?.(live.hostId, target);
    const seat = live.seats[target];
    if (seat?.watching) { seat.watching = false; seat.leftAt = Date.now(); }
    stoppedWatching(live, target);
    await deps.video()?.removePerson?.(live.room, target).catch(error => console.warn('[Live Connect] could not remove from the room', (error as Error)?.message));
    deps.sendToUser(target, { type: 'live_connect_ended', live: present(live), removed: true });
    tell(live, { type: 'live_connect_updated', live: present(live) });
    res.json({ ok: true, blocked: block, live: present(live) });
  });

  /** Report the live, a comment or a viewer to the Echat team. */
  app.post('/api/live-connect/:id/report', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (!allow(`rep:${user.id}`, 10, 60 * 60_000)) return res.status(429).json({ error: 'You sent many reports this hour. Please wait a little.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (reason.length < 3) return res.status(400).json({ error: 'Choose why you are reporting.' });
    const comment = req.body?.commentId ? live.comments.find(item => item.id === String(req.body.commentId)) : undefined;
    const aboutId = comment?.userId || (req.body?.userId ? String(req.body.userId) : live.hostId);
    const about = person(aboutId);
    const what = comment ? `comment "${comment.text || '(deleted)'}" by ${about.name}` : aboutId === live.hostId ? `the live "${live.title || 'Untitled'}" by ${about.name}` : `viewer ${about.name}`;
    deps.reportToAdmins?.(user.id, `Echat Live Connect report from ${user.name}: ${what} (user ${aboutId}). Reason: ${reason}`);
    res.status(201).json({ ok: true });
  });

  return {
    /** Someone left / was removed from a group: out of its live (and a broadcaster leaving ends it). */
    memberLeft(groupId: string, userId: string) {
      for (const live of [...lives.values()]) {
        if (live.source.kind !== 'group' || live.source.groupId !== groupId) continue;
        if (live.hostId === userId) { void finish(live, 'host-left-group'); continue; }
        if (live.invited.includes(userId)) continue; // also invited as a friend: may still watch
        const seat = live.seats[userId];
        if (seat?.watching) { seat.watching = false; seat.leftAt = Date.now(); }
        stoppedWatching(live, userId);
        void deps.video()?.removePerson?.(live.room, userId).catch(() => {});
        deps.sendToUser(userId, { type: 'live_connect_ended', live: present(live), removed: true });
        tell(live, { type: 'live_connect_updated', live: present(live) });
      }
    },
    activeCount: () => lives.size,
    stop: () => clearInterval(sweep)
  };
}
