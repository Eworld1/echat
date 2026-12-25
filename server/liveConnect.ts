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
 * The broadcaster's app checks in every 20 s; if it goes quiet for 75 s the live ends by itself, so a
 * live is never left "on" when the phone died or lost the network for good.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.js';
import { realAvatar } from './avatar.js';
import type { User } from './types.js';

export interface LiveConnectVideo {
  url: string;
  ticket: (options: { identity: string; name: string; room: string; teacher: boolean; minutes: number; metadata?: string; watchOnly?: boolean }) => Promise<string>;
  endRoom: (room: string) => Promise<void>;
  removePerson?: (room: string, identity: string) => Promise<void>;
}

export interface LiveConnectDeps {
  getAuthUser(req: Request): User | null | undefined;
  sendToUser(userId: string, data: Record<string, unknown>): void;
  video(): LiveConnectVideo | null;
  isBlockedBetween(a: string, b: string): boolean;
  /** Test hook: how long the broadcaster may stay silent (default 75 s). */
  silenceMs?: number;
}

export type LiveSource = { kind: 'dm'; partnerId: string } | { kind: 'group'; groupId: string };
export interface LiveSeat { joinedAt: number; leftAt?: number; watching: boolean }
export interface LiveBroadcast {
  id: string;
  room: string;
  hostId: string;
  title: string;
  source: LiveSource;
  /** People in the chat can watch. */
  includeChat: boolean;
  /** Friends the broadcaster added. */
  invited: string[];
  startedAt: number;
  endedAt?: number;
  endReason?: 'ended' | 'host-lost' | 'host-left-group';
  lastAlive: number;
  seats: Record<string, LiveSeat>;
  /** Most people watching at the same time (as reported by the broadcaster's LiveKit room, never more than joined). */
  peakWatching: number;
}

const ID = /^[\w-]{1,80}$/;
const TICKET_MINUTES = 4 * 60;
const MAX_INVITED = 200;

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
    if (live.includeChat) {
      if (live.source.kind === 'dm') ids.add(live.source.partnerId);
      else for (const id of db.getChatGroup(live.source.groupId)?.members || []) ids.add(id);
    }
    ids.delete(live.hostId);
    return [...ids].filter(id => !deps.isBlockedBetween(live.hostId, id));
  };
  const mayWatch = (live: LiveBroadcast, userId: string) => userId === live.hostId || audienceOf(live).includes(userId);
  const watching = (live: LiveBroadcast) => Object.entries(live.seats).filter(([id, seat]) => seat.watching && id !== live.hostId).map(([id]) => id);

  const person = (id: string) => { const user = db.getUserById(id); return { id, name: user?.name || 'Echat member', avatar: realAvatar(user?.avatar) || '' }; };
  /** What the app sees. The chat it belongs to is given from this viewer's side (for a 1-to-1 live: the broadcaster). */
  const present = (live: LiveBroadcast) => ({
    id: live.id, title: live.title, host: person(live.hostId), startedAt: live.startedAt,
    ...(live.endedAt ? { endedAt: live.endedAt, endReason: live.endReason } : {}),
    source: live.source.kind === 'group' ? { kind: 'group', groupId: live.source.groupId, groupName: db.getChatGroup(live.source.groupId)?.name || 'Group' } : { kind: 'dm', partnerId: live.source.partnerId },
    includeChat: live.includeChat,
    watchingCount: watching(live).length
  });
  const summaryOf = (live: LiveBroadcast) => {
    const joined = Object.keys(live.seats).filter(id => id !== live.hostId);
    return {
      durationMs: Math.max(0, (live.endedAt || Date.now()) - live.startedAt),
      viewersJoined: joined.length,
      peakWatching: Math.min(live.peakWatching, joined.length),
      allowedViewers: audienceOf(live).length
    };
  };
  const tell = (live: LiveBroadcast, data: Record<string, unknown>) => {
    // Only people allowed to watch (someone removed from the group stops hearing about it).
    for (const id of new Set([live.hostId, ...audienceOf(live)])) deps.sendToUser(id, data);
  };

  const finish = async (live: LiveBroadcast, reason: NonNullable<LiveBroadcast['endReason']>) => {
    if (live.endedAt) return;
    live.endedAt = Date.now();
    live.endReason = reason;
    for (const seat of Object.values(live.seats)) if (seat.watching) { seat.watching = false; seat.leftAt = live.endedAt; }
    lives.delete(live.id);
    if (byHost.get(live.hostId) === live.id) byHost.delete(live.hostId);
    await deps.video()?.endRoom(live.room).catch(error => console.warn('[Live Connect] could not close the room', (error as Error)?.message));
    tell(live, { type: 'live_connect_ended', live: present(live), summary: summaryOf(live) });
  };

  // The broadcaster went quiet (phone off, network gone for good): end it.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const live of [...lives.values()]) if (now - live.lastAlive > silenceMs) void finish(live, 'host-lost');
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

  /** Lives I may watch now (for the LIVE bar in my chats). */
  app.get('/api/live-connect', (req, res) => {
    const user = authed(req, res); if (!user) return;
    res.json({ lives: [...lives.values()].filter(live => mayWatch(live, user.id)).map(present), available: Boolean(deps.video()) });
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
    const chatPeople = new Set<string>();
    if (kind === 'group') {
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

    const includeChat = body.includeChat !== false;
    // Only friends or people in this chat can be added (never a stranger by id).
    const friends = new Set(db.getUserById(user.id)?.friends || []);
    const invited = Array.from(new Set((Array.isArray(body.friendIds) ? body.friendIds : []).map(String)))
      .filter(id => id !== user.id && (friends.has(id) || chatPeople.has(id)) && Boolean(db.getUserById(id)))
      .slice(0, MAX_INVITED);
    if (!includeChat && !invited.length) return res.status(400).json({ error: 'Choose who can watch.' });

    const previous = byHost.get(user.id);
    if (previous && lives.get(previous)) await finish(lives.get(previous)!, 'ended'); // one live at a time
    const id = `live_${crypto.randomBytes(10).toString('hex')}`;
    const now = Date.now();
    const live: LiveBroadcast = {
      id, room: `echat-live-${id}`, hostId: user.id, title: String(body.title || '').trim().slice(0, 80), source, includeChat, invited,
      startedAt: now, lastAlive: now, seats: { [user.id]: { joinedAt: now, watching: true } }, peakWatching: 0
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
    res.json({ live: present(live), url: video.url, ticket, role: host ? 'host' : 'viewer', aliveEveryMs: Math.max(1000, Math.round(silenceMs / 3.5)) });
  });

  /** Stop watching (the live goes on). */
  app.post('/api/live-connect/:id/leave', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const id = String(req.params.id || '');
    const live = ID.test(id) ? lives.get(id) : undefined;
    const seat = live?.seats[user.id];
    if (live && seat?.watching && user.id !== live.hostId) {
      seat.watching = false; seat.leftAt = Date.now();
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
    if (Number.isFinite(peak) && peak > live.peakWatching) live.peakWatching = Math.min(peak, Object.keys(live.seats).length - 1);
    res.json({ ok: true, live: present(live) });
  });

  /** End the live (broadcaster only). Answers with the summary. */
  app.post('/api/live-connect/:id/end', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const live = findLive(req, res, user); if (!live) return;
    if (user.id !== live.hostId) return res.status(403).json({ error: 'Only the person who went live can end it.' });
    const peak = Math.round(Number(req.body?.peakWatching));
    if (Number.isFinite(peak) && peak > live.peakWatching) live.peakWatching = Math.min(peak, Object.keys(live.seats).length - 1);
    await finish(live, 'ended');
    res.json({ ok: true, live: present(live), summary: summaryOf(live) });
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
        void deps.video()?.removePerson?.(live.room, userId).catch(() => {});
        deps.sendToUser(userId, { type: 'live_connect_ended', live: present(live), removed: true });
        tell(live, { type: 'live_connect_updated', live: present(live) });
      }
    },
    activeCount: () => lives.size,
    stop: () => clearInterval(sweep)
  };
}
