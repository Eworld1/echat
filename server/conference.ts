/**
 * Echat Conference: group voice / video calls in Echat Chat groups, through LiveKit (the same LiveKit
 * setup as Go Live and Echat Learning). Phones send their audio / video once to LiveKit, which passes it
 * on, so a call works for many people (not every phone to every other phone).
 *
 * - Only members of the group can start, see or join its call. Each person gets a short ticket for that
 *   one call room (never the LiveKit keys).
 * - One call per group at a time: starting when a call is on joins it.
 * - The person who started it, or a group admin, can end it for everyone. Everybody else leaves.
 * - A call with nobody left in it for a while ends by itself.
 * - Members are told live when a call starts or ends (and rung: see the app).
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.js';
import { realAvatar } from './avatar.js';
import type { PushPayload } from './push.js';
import type { CallLog, ChatGroup, GroupCallParticipant, User } from './types.js';

export interface ConferenceVideo {
  url: string;
  ticket: (options: { identity: string; name: string; room: string; teacher: boolean; minutes: number; metadata?: string }) => Promise<string>;
  endRoom: (room: string) => Promise<void>;
  removePerson?: (room: string, identity: string) => Promise<void>;
}

export interface ConferenceDeps {
  getAuthUser(req: Request): User | null | undefined;
  sendToUser(userId: string, data: Record<string, unknown>): void;
  pushTo(userIds: string[], payload: Omit<PushPayload, 'badge'>): void;
  /** LiveKit (null when it is not set up on the server). */
  video(): ConferenceVideo | null;
  /** Save the call in Calls history (the same row, updated as people join, leave or decline). */
  saveCallLog?(log: CallLog): void;
}

export interface ConferenceSeat { joinedAt: number; leftAt?: number; inCall: boolean }
export interface Conference {
  id: string;
  groupId: string;
  room: string;
  kind: 'audio' | 'video';
  startedBy: string;
  startedAt: number;
  endedAt?: number;
  /** Everyone who joined, and whether they are in the call now. */
  seats: Record<string, ConferenceSeat>;
  /** Members rung (when it started, or again). */
  rang: string[];
  /** Said no to the ring (and never joined). */
  declined: string[];
}

const ID_PATTERN = /^[\w-]{1,80}$/;
/** Nobody in the call for this long: it ends by itself. */
const EMPTY_GRACE_MS = 2 * 60_000;
const TICKET_MINUTES = 4 * 60;

export function registerConferenceRoutes(app: Express, deps: ConferenceDeps) {
  const active = new Map<string, Conference>();
  const emptyTimers = new Map<string, NodeJS.Timeout>();

  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const memberGroup = (req: Request, res: Response, user: User): ChatGroup | null => {
    const id = String(req.params.id || '');
    const group = ID_PATTERN.test(id) ? db.getChatGroup(id) : undefined;
    if (!group || !group.members.includes(user.id)) { res.status(404).json({ error: 'Group not found' }); return null; }
    return group;
  };
  const inCall = (conference: Conference) => Object.entries(conference.seats).filter(([, seat]) => seat.inCall).map(([id]) => id);
  /** What the app sees: never the room's secrets, only who is in it. */
  const present = (conference: Conference) => ({
    id: conference.id, groupId: conference.groupId, kind: conference.kind, startedBy: conference.startedBy, startedAt: conference.startedAt,
    ...(conference.endedAt ? { endedAt: conference.endedAt } : {}),
    inCall: inCall(conference)
  });
  /** Calls history: one row per call, for everyone rung or in it; what happened for each person. */
  const record = (conference: Conference) => {
    if (!deps.saveCallLog) return;
    const ids = Array.from(new Set([conference.startedBy, ...conference.rang, ...Object.keys(conference.seats)]));
    const participants: GroupCallParticipant[] = ids.map(id => {
      const seat = conference.seats[id];
      if (seat) return { id, outcome: 'joined', joinedAt: seat.joinedAt, ...(seat.leftAt ? { leftAt: seat.leftAt } : {}) };
      return { id, outcome: conference.declined.includes(id) ? 'declined' : 'invited', invitedBy: conference.startedBy, invitedAt: conference.startedAt };
    });
    const joinedOthers = participants.some(person => person.id !== conference.startedBy && person.joinedAt);
    const group = db.getChatGroup(conference.groupId);
    try {
      deps.saveCallLog({
        id: conference.id, callerId: conference.startedBy, receiverId: '', callType: conference.kind, startedAt: conference.startedAt,
        status: joinedOthers ? 'answered' : conference.endedAt ? 'missed' : 'ringing',
        ...(conference.endedAt ? { endedAt: conference.endedAt } : {}),
        group: { participants },
        conference: { groupId: conference.groupId, groupName: group?.name || 'Group' }
      });
    } catch (error) {
      console.warn('[Conference] not saved in call history', (error as Error)?.message);
    }
  };
  const tellMembers = (group: ChatGroup, data: Record<string, unknown>, except?: string) => {
    for (const id of group.members) if (id !== except) deps.sendToUser(id, data);
  };

  const end = async (conference: Conference, reason: 'ended' | 'empty') => {
    if (conference.endedAt) return;
    conference.endedAt = Date.now();
    for (const seat of Object.values(conference.seats)) if (seat.inCall) { seat.inCall = false; seat.leftAt = conference.endedAt; }
    active.delete(conference.groupId);
    clearTimeout(emptyTimers.get(conference.id));
    emptyTimers.delete(conference.id);
    await deps.video()?.endRoom(conference.room).catch(error => console.warn('[Conference] could not close the call room', (error as Error)?.message));
    const group = db.getChatGroup(conference.groupId);
    if (group) tellMembers(group, { type: 'conference_ended', groupId: conference.groupId, conference: present(conference), reason });
    record(conference);
  };
  /** Nobody left in the call: wait a little (someone may be reconnecting), then end it. */
  const checkEmpty = (conference: Conference) => {
    clearTimeout(emptyTimers.get(conference.id));
    if (inCall(conference).length > 0 || conference.endedAt) return;
    const timer = setTimeout(() => { if (!inCall(conference).length) void end(conference, 'empty'); }, EMPTY_GRACE_MS);
    timer.unref?.();
    emptyTimers.set(conference.id, timer);
  };

  /** A ticket for this person to enter the call room. */
  const ticketFor = async (video: ConferenceVideo, conference: Conference, user: User) => video.ticket({
    identity: user.id, name: user.name || 'Echat member', room: conference.room, teacher: false, minutes: TICKET_MINUTES,
    metadata: JSON.stringify({ avatar: realAvatar(user.avatar) || '' })
  });
  const seatIn = (conference: Conference, userId: string) => {
    const seat = conference.seats[userId];
    conference.seats[userId] = { joinedAt: seat?.joinedAt || Date.now(), inCall: true };
    clearTimeout(emptyTimers.get(conference.id));
  };

  /** Is there a call in this group now? */
  app.get('/api/chat-groups/:id/conference', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const conference = active.get(group.id);
    res.json({ conference: conference ? present(conference) : null, available: Boolean(deps.video()) });
  });

  /** Start a call (or join the one that is on). Rings the other members. */
  app.post('/api/chat-groups/:id/conference', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const video = deps.video();
    if (!video) return res.status(503).json({ error: 'Group calls are not available right now. Please try again later.', code: 'not-configured' });
    const kind = req.body?.kind === 'video' ? 'video' : 'audio';
    let conference = active.get(group.id);
    const started = !conference;
    if (!conference) {
      const id = `conf_${crypto.randomBytes(10).toString('hex')}`;
      conference = { id, groupId: group.id, room: `echat-conf-${group.id}-${id}`, kind, startedBy: user.id, startedAt: Date.now(), seats: {}, rang: group.members.filter(member => member !== user.id), declined: [] };
      active.set(group.id, conference);
    }
    let ticket: string;
    try { ticket = await ticketFor(video, conference, user); }
    catch (error) {
      console.error('[Conference] ticket failed', (error as Error)?.message);
      if (started) active.delete(group.id);
      return res.status(503).json({ error: 'Group calls are not available right now. Please try again later.', code: 'ticket' });
    }
    seatIn(conference, user.id);
    record(conference);
    if (started) {
      tellMembers(group, { type: 'conference_started', groupId: group.id, groupName: group.name, groupPhoto: group.photo || '', from: { id: user.id, name: user.name, avatar: realAvatar(user.avatar) || '' }, conference: present(conference) }, user.id);
      deps.pushTo(conference.rang, { kind: 'message', title: group.name, body: `${user.name} is calling the group (${kind === 'video' ? 'video' : 'voice'})`, url: `/chat?group=${encodeURIComponent(group.id)}&conference=1`, tag: `conf-${conference.id}` });
    } else {
      tellMembers(group, { type: 'conference_updated', groupId: group.id, conference: present(conference) });
    }
    res.json({ conference: present(conference), url: video.url, ticket, started });
  });

  /** Join the call that is on. */
  app.post('/api/chat-groups/:id/conference/join', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const video = deps.video();
    const conference = active.get(group.id);
    if (!conference) return res.status(404).json({ error: 'This call has ended.', code: 'ended' });
    if (!video) return res.status(503).json({ error: 'Group calls are not available right now. Please try again later.', code: 'not-configured' });
    let ticket: string;
    try { ticket = await ticketFor(video, conference, user); }
    catch { return res.status(503).json({ error: 'Could not join the call. Please try again.', code: 'ticket' }); }
    seatIn(conference, user.id);
    record(conference);
    tellMembers(group, { type: 'conference_updated', groupId: group.id, conference: present(conference) });
    res.json({ conference: present(conference), url: video.url, ticket });
  });

  /** Leave the call (the others carry on). Saying no to the ring is the same, for someone not in it. */
  app.post('/api/chat-groups/:id/conference/leave', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const conference = active.get(group.id);
    if (!conference) return res.json({ ok: true, ended: true });
    const seat = conference.seats[user.id];
    if (seat?.inCall) { seat.inCall = false; seat.leftAt = Date.now(); }
    if (req.body?.declined === true && !seat && !conference.declined.includes(user.id)) conference.declined.push(user.id);
    record(conference);
    tellMembers(group, { type: 'conference_updated', groupId: group.id, conference: present(conference) });
    checkEmpty(conference);
    res.json({ ok: true, conference: present(conference) });
  });

  /**
   * Ring people again (from the call's participant list): members not in the call. Someone in the call can
   * ring each person at most once every 20 seconds.
   */
  const lastRing = new Map<string, number>();
  app.post('/api/chat-groups/:id/conference/ring', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const conference = active.get(group.id);
    if (!conference) return res.status(404).json({ error: 'This call has ended.', code: 'ended' });
    if (!conference.seats[user.id]?.inCall) return res.status(403).json({ error: 'Join the call first.' });
    const asked: string[] = Array.isArray(req.body?.userIds) ? req.body.userIds.filter((id: unknown): id is string => typeof id === 'string') : [];
    const now = Date.now();
    const targets = (asked.length ? asked : group.members)
      .filter(id => id !== user.id && group.members.includes(id) && !conference.seats[id]?.inCall)
      .filter(id => now - (lastRing.get(`${conference.id}:${id}`) || 0) > 20_000)
      .slice(0, 50);
    for (const id of targets) {
      lastRing.set(`${conference.id}:${id}`, now);
      if (!conference.rang.includes(id)) conference.rang.push(id);
      conference.declined = conference.declined.filter(person => person !== id);
      deps.sendToUser(id, { type: 'conference_started', groupId: group.id, groupName: group.name, groupPhoto: group.photo || '', from: { id: user.id, name: user.name, avatar: realAvatar(user.avatar) || '' }, conference: present(conference), again: true });
    }
    if (targets.length) record(conference);
    if (targets.length) deps.pushTo(targets, { kind: 'message', title: group.name, body: `${user.name} is calling you to the group ${conference.kind === 'video' ? 'video' : 'voice'} call`, url: `/chat?group=${encodeURIComponent(group.id)}&conference=1`, tag: `conf-${conference.id}` });
    res.json({ rung: targets });
  });

  /** End the call for everyone: the person who started it, or a group admin. */
  app.post('/api/chat-groups/:id/conference/end', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const conference = active.get(group.id);
    if (!conference) return res.json({ ok: true, ended: true });
    if (conference.startedBy !== user.id && !group.admins.includes(user.id)) return res.status(403).json({ error: 'Only the person who started the call or a group admin can end it for everyone.' });
    await end(conference, 'ended');
    res.json({ ok: true });
  });

  return {
    /** Someone left the group: they are out of its call too. */
    memberLeft(groupId: string, userId: string) {
      const conference = active.get(groupId);
      if (!conference) return;
      conference.rang = conference.rang.filter(id => id !== userId);
      const seat = conference.seats[userId];
      if (seat?.inCall) {
        seat.inCall = false; seat.leftAt = Date.now();
        // Out of the call room too (their ticket would otherwise still work until it runs out).
        void deps.video()?.removePerson?.(conference.room, userId).catch(error => console.warn('[Conference] could not remove from the call room', (error as Error)?.message));
        const group = db.getChatGroup(groupId);
        if (group) tellMembers(group, { type: 'conference_updated', groupId, conference: present(conference) });
        record(conference);
        checkEmpty(conference);
      }
    },
    activeFor: (groupId: string) => active.get(groupId) || null,
    /** Is this call (by its history id) still going? */
    isLive: (conferenceId: string) => [...active.values()].some(item => item.id === conferenceId)
  };
}
