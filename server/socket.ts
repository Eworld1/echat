import { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'crypto';
import { db } from './db.js';
import type { CallLog, GroupCallParticipant } from './types.js';

interface GroupMember { id: string; name: string; avatar: string; muted: boolean; video: boolean; ws: WebSocket | null; awayTimer?: ReturnType<typeof setTimeout> }
interface GroupRoom {
  id: string;
  hostId: string;
  /** The two people of the 1-to-1 call this room grew from: they keep their own connection. */
  linked: [string, string] | null;
  members: Map<string, GroupMember>;
  /** Invited and still ringing: userId -> { inviterId, timer }. */
  pending: Map<string, { inviterId: string; timer: ReturnType<typeof setTimeout> }>;
  /** Call history row of this group call (its id is made here, never by a phone). */
  log: { id: string; creatorId: string; callType: 'audio' | 'video'; startedAt: number; endedAt?: number; people: Map<string, GroupCallParticipant> };
}

interface ClientConnection {
  ws: WebSocket;
  userId?: string;
}

export class SocketManager {
  private wss: WebSocketServer;
  private userSockets: Map<string, Set<WebSocket>> = new Map();
  private liveHosts = new Map<string, string>();
  /**
   * Call audio relay (fallback when WebRTC can't connect, e.g. a carrier blocks TURN): each socket can
   * be in one call relay. Audio frames go only to the partner's relay socket, and only when BOTH sides
   * joined the same callId naming each other — a third person can't listen in by guessing an id.
   */
  private relayOf = new Map<WebSocket, { callId: string; userId: string; partnerId: string }>();
  private relayFramesForwarded = 0;

  // Calls that are ringing and have not been answered, declined or cancelled yet.
  /** Call history row of each 1-to-1 call in progress ("caller>receiver" → log id + answered time). */
  private callLogs = new Map<string, { id: string; answeredAt?: number }>();
  private logCall(key: string, patch: { status?: 'answered' | 'declined' | 'missed' | 'cancelled'; end?: boolean }): void {
    const entry = this.callLogs.get(key);
    if (!entry) return;
    const now = Date.now();
    if (patch.status === 'answered') {
      if (entry.answeredAt) return;
      entry.answeredAt = now;
      db.updateCallLog(entry.id, { status: 'answered', answeredAt: now });
      return;
    }
    if (patch.end) {
      // Hung up: an answered call keeps "answered" (with its length); otherwise the given status.
      db.updateCallLog(entry.id, entry.answeredAt ? { endedAt: now, duration: Math.max(0, Math.round((now - entry.answeredAt) / 1000)) } : { status: patch.status || 'cancelled', endedAt: now });
      this.callLogs.delete(key);
    }
  }

  private pendingCalls = new Map<string, { callerId: string; receiverId: string; callType: 'audio' | 'video'; timer: ReturnType<typeof setTimeout> }>();
  private static readonly RING_TIMEOUT_MS = 45_000;

  /**
   * Group (conference) calls: a mesh of WebRTC connections, max 8 people. This server only passes
   * signalling between members of the same room and keeps who is in it (and their mic / camera state).
   */
  private rooms = new Map<string, GroupRoom>();
  private static readonly GROUP_MAX = 8;

  /**
   * Checks that the Firebase ID token sent with "auth" belongs to this user. Without it anyone could
   * claim another person's id and receive their private messages live.
   */
  public authVerifier?: (userId: string, idToken: string, deviceId: string) => Promise<false | { authTime: number }>;
  /** Which phone / browser (and which login on it) each signed-in socket is: closed at once when that device is unlinked. */
  private socketDevice = new WeakMap<WebSocket, { deviceId: string; authTime: number }>();

  /** Linked devices > Log out: close that device's live connections now (same device id, or the same login). */
  public closeDevice(userId: string, deviceId: string, authTime?: number) {
    for (const ws of [...(this.userSockets.get(userId) || [])]) {
      const meta = this.socketDevice.get(ws);
      if (!meta) continue;
      if ((deviceId && meta.deviceId === deviceId) || (authTime && meta.authTime === authTime)) {
        try { ws.send(JSON.stringify({ type: 'session_revoked', deviceId: meta.deviceId })); } catch { /* closing anyway */ }
        try { ws.close(4001, 'device logged out'); } catch { /* already closed */ }
      }
    }
  }

  private userIdOf(ws: WebSocket): string | undefined {
    for (const [uid, set] of this.userSockets) if (set.has(ws)) return uid;
    return undefined;
  }

  /** Connections whose "auth" message is still being checked. */
  private authPending = new WeakMap<WebSocket, Promise<unknown>>();

  /**
   * Who is really calling on this connection: the signed-in account, never just the callerId the phone
   * wrote (so nobody can pretend to be someone's contact to get past Privacy > Calls). While the login is
   * still being checked, the message is handled again once it is done ('wait').
   */
  private verifiedCaller(ws: WebSocket, payload: any, setCurrentUser: (uid: string) => void): string | 'wait' {
    const signedIn = this.userIdOf(ws);
    if (signedIn) return signedIn;
    const pending = this.authPending.get(ws);
    if (pending) { void pending.then(() => { if (this.userIdOf(ws)) this.handleMessage(ws, payload, setCurrentUser); }); return 'wait'; }
    // No login check on this server (local development only): the phone's own id.
    return this.authVerifier ? '' : String(payload?.callerId || '');
  }

  private clearPending(callerId: string, receiverId: string): boolean {
    const key = `${callerId}>${receiverId}`;
    const p = this.pendingCalls.get(key);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pendingCalls.delete(key);
    return true;
  }

  /** Nobody picked up: tell the receiver they missed a call (notification + live push). */
  private recordMissedCall(callerId: string, receiverId: string): void {
    const key = `${callerId}>${receiverId}`;
    const p = this.pendingCalls.get(key);
    if (!p) return;
    clearTimeout(p.timer);
    this.pendingCalls.delete(key);
    this.logCall(key, { status: 'missed', end: true });
    const caller = db.getUserById(callerId);
    if (!caller || !db.getUserById(receiverId)) return;
    const notif = db.addNotification({
      userId: receiverId,
      actorId: callerId,
      type: 'missed_call',
      message: `Missed ${p.callType} call from ${caller.name}`,
      targetId: callerId,
      callType: p.callType,
      read: false
    });
    this.sendToUser(receiverId, {
      type: 'new_notification',
      notification: { ...notif, actor: db.sanitizeUser(caller) }
    });
  }

  constructor(server: HttpServer) {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.setupListeners();
  }

  /** Is this group call (call history id) still going on this server? */
  public isGroupCallLive(logId: string): boolean {
    for (const room of this.rooms.values()) if (room.log.id === logId) return true;
    return false;
  }

  public getActiveCount(): number {
    return this.wss.clients.size;
  }

  public setLiveHost(streamId: string, hostId: string): void {
    this.liveHosts.set(streamId, hostId);
  }

  public clearLiveHost(streamId: string): void {
    this.liveHosts.delete(streamId);
  }

  private setupListeners() {
    this.wss.on('connection', (ws: WebSocket) => {
      let currentUserId: string | undefined;

      ws.on('message', (data: Buffer, isBinary: boolean) => {
        if (isBinary) { this.forwardRelayFrame(ws, data); return; }
        try {
          const payload = JSON.parse(data.toString());
          this.handleMessage(ws, payload, (userId) => {
            currentUserId = userId;
          });
        } catch (e) {
          console.error('Error handling WebSocket message:', e);
        }
      });

      ws.on('close', () => {
        this.leaveRelay(ws);
        this.groupSocketClosed(ws);
        if (currentUserId) {
          const set = this.userSockets.get(currentUserId);
          if (set) {
            set.delete(ws);
            if (set.size === 0) {
              this.userSockets.delete(currentUserId);
              db.setUserOnline(currentUserId, false);
              this.broadcastPresence(currentUserId, false);
            }
          }
        }
      });

      // Send initial connection ack
      ws.send(JSON.stringify({ type: 'connected', timestamp: Date.now() }));
    });
  }

  private relayPartnerSocket(ws: WebSocket): WebSocket | null {
    const me = this.relayOf.get(ws);
    if (!me) return null;
    for (const socket of this.userSockets.get(me.partnerId) || []) {
      const other = this.relayOf.get(socket);
      if (other && other.callId === me.callId && other.partnerId === me.userId && socket.readyState === WebSocket.OPEN) return socket;
    }
    return null;
  }

  private forwardRelayFrame(ws: WebSocket, data: Buffer) {
    // 0x01 voice frames are small; 0x03 video frames (JPEG pictures, relay video) can be up to 60 KB.
    if (data.length < 2 || data.length > (data[0] === 0x03 ? 60_000 : 8192)) return;
    // 0x02 = echo test: bounce it straight back (lets a phone check the binary path to the server).
    if (data[0] === 0x02) { if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: true }); return; }
    const partner = this.relayPartnerSocket(ws);
    if (!partner) return;
    // Drop audio instead of queueing when the partner's connection is backed up (keeps latency low).
    // Video gives way first, so voice keeps flowing on a slow connection.
    if (partner.bufferedAmount > (data[0] === 0x03 ? 24 : 64) * 1024) return;
    partner.send(data, { binary: true });
    this.relayFramesForwarded += 1;
  }

  private leaveRelay(ws: WebSocket) {
    const me = this.relayOf.get(ws);
    if (!me) return;
    const partner = this.relayPartnerSocket(ws);
    this.relayOf.delete(ws);
    if (partner) partner.send(JSON.stringify({ type: 'call_relay_peer', callId: me.callId, present: false }));
  }


  // ---------------- Group calls ----------------
  private memberOut(member: GroupMember) {
    return { id: member.id, name: member.name, avatar: member.avatar, muted: member.muted, video: member.video, away: !member.ws };
  }
  private roomOut(room: GroupRoom) {
    return { roomId: room.id, hostId: room.hostId, linked: room.linked, members: [...room.members.values()].map(m => this.memberOut(m)), pending: [...room.pending.keys()].map(id => { const user = db.getUserById(id); return { id, name: user?.name || 'Echat user', avatar: user?.avatar || '' }; }) };
  }
  private sendRoom(room: GroupRoom, extra: Record<string, unknown> = {}) {
    const data = JSON.stringify({ type: 'conf_room', ...this.roomOut(room), ...extra });
    for (const member of room.members.values()) if (member.ws?.readyState === WebSocket.OPEN) member.ws.send(data);
  }
  private roomOfUser(userId: string): GroupRoom | undefined {
    for (const room of this.rooms.values()) if (room.members.has(userId)) return room;
    return undefined;
  }
  /** What happened for one person in this group call (only ever moves forward: joined stays joined). */
  private groupPerson(room: GroupRoom, userId: string, patch: Partial<GroupCallParticipant>) {
    const person = room.log.people.get(userId) || { id: userId, outcome: 'invited' as const };
    if (person.joinedAt && patch.outcome && patch.outcome !== 'joined') delete patch.outcome; // joined before: keep "joined"
    room.log.people.set(userId, { ...person, ...patch });
  }
  /** Save the group call in call history; every person in it refreshes their Calls list. */
  private saveGroupLog(room: GroupRoom) {
    const people = [...room.log.people.values()];
    const joinedOthers = people.some(person => person.id !== room.log.creatorId && person.joinedAt);
    const log: CallLog = {
      id: room.log.id,
      callerId: room.log.creatorId,
      receiverId: '',
      callType: room.log.callType,
      startedAt: room.log.startedAt,
      status: joinedOthers ? 'answered' : room.log.endedAt ? 'missed' : 'ringing',
      ...(room.log.endedAt ? { endedAt: room.log.endedAt } : {}),
      group: { participants: people.map(person => ({ ...person })) }
    };
    try {
      if (!db.upsertCallLog(log)) return;
    } catch (error) {
      console.warn('[Calls] group call not saved:', error instanceof Error ? error.message : error);
      return;
    }
    for (const person of people) this.sendToUser(person.id, { type: 'call_history_changed', callId: log.id });
  }
  private makeMember(userId: string, ws: WebSocket | null, state?: { muted?: unknown; video?: unknown }): GroupMember {
    const user = db.getUserById(userId);
    return { id: userId, name: user?.name || 'Echat user', avatar: user?.avatar || '', muted: state?.muted === true, video: state?.video === true, ws };
  }
  private canCall(fromId: string, toId: string): boolean {
    return db.callAllowed(fromId, toId);
  }
  /** Members + people ringing + my 1-to-1 partner who is still joining. */
  private seatsTaken(room: GroupRoom): number {
    const partnerJoining = room.linked ? room.linked.filter(id => !room.members.has(id)).length : 0;
    return room.members.size + room.pending.size + partnerJoining;
  }
  private endRoom(room: GroupRoom, reason: string) {
    const now = Date.now();
    room.log.endedAt = now;
    for (const userId of room.pending.keys()) this.groupPerson(room, userId, { outcome: 'no_answer' });
    for (const userId of room.members.keys()) this.groupPerson(room, userId, { leftAt: now });
    // The 1-to-1 partner who never came into the group part: not answered.
    for (const person of room.log.people.values()) if (person.outcome === 'invited') this.groupPerson(room, person.id, { outcome: 'no_answer' });
    this.saveGroupLog(room);
    for (const p of room.pending.values()) clearTimeout(p.timer);
    for (const userId of room.pending.keys()) this.sendToUser(userId, { type: 'conf_invite_cancelled', roomId: room.id });
    for (const member of room.members.values()) {
      if (member.awayTimer) clearTimeout(member.awayTimer);
      if (member.ws?.readyState === WebSocket.OPEN) member.ws.send(JSON.stringify({ type: 'conf_ended', roomId: room.id, reason }));
    }
    this.rooms.delete(room.id);
  }
  private removeMember(room: GroupRoom, userId: string, why: 'left' | 'removed' | 'lost') {
    const member = room.members.get(userId);
    if (!member) return;
    if (member.awayTimer) clearTimeout(member.awayTimer);
    room.members.delete(userId);
    this.groupPerson(room, userId, { leftAt: Date.now() });
    if (why === 'removed' && member.ws?.readyState === WebSocket.OPEN) member.ws.send(JSON.stringify({ type: 'conf_removed', roomId: room.id }));
    // The call only ends when the last person leaves (or the host ends it).
    if (room.members.size === 0 || (room.members.size === 1 && room.pending.size === 0)) { this.endRoom(room, 'everyone_left'); return; }
    if (room.hostId === userId) room.hostId = room.members.keys().next().value as string;
    this.saveGroupLog(room);
    this.sendRoom(room, { event: why === 'removed' ? 'removed' : 'left', userId, name: member.name });
  }
  /** Connection dropped: keep the seat for 20s so a phone that reconnects stays in the call. */
  private groupSocketClosed(ws: WebSocket) {
    for (const room of this.rooms.values()) {
      for (const member of room.members.values()) {
        if (member.ws !== ws) continue;
        member.ws = null;
        member.awayTimer = setTimeout(() => this.removeMember(room, member.id, 'lost'), 20_000);
        (member.awayTimer as { unref?: () => void }).unref?.();
        this.sendRoom(room);
      }
    }
  }

  private handleGroup(ws: WebSocket, payload: Record<string, unknown>) {
    const userId = this.userIdOf(ws);
    if (!userId) return;
    const roomId = typeof payload.roomId === 'string' ? payload.roomId.slice(0, 80) : '';
    const reply = (data: Record<string, unknown>) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); };
    switch (payload.type) {
      // Turn a 1-to-1 call into a group call (I become the host) and invite people.
      case 'conf_create': {
        const partnerId = typeof payload.partnerId === 'string' ? payload.partnerId : '';
        if (!roomId || this.rooms.has(roomId) || this.roomOfUser(userId)) { reply({ type: 'conf_error', roomId, error: 'Already in a group call.' }); return; }
        const now = Date.now();
        const room: GroupRoom = {
          id: roomId, hostId: userId, linked: partnerId && partnerId !== userId ? [userId, partnerId] : null, members: new Map(), pending: new Map(),
          log: { id: `group_${crypto.randomBytes(9).toString('hex')}`, creatorId: userId, callType: payload.video === true ? 'video' : 'audio', startedAt: now, people: new Map() }
        };
        room.members.set(userId, this.makeMember(userId, ws, payload));
        this.rooms.set(roomId, room);
        this.groupPerson(room, userId, { outcome: 'joined', joinedAt: now });
        if (room.linked) this.groupPerson(room, partnerId, { outcome: 'invited', invitedBy: userId, invitedAt: now });
        this.saveGroupLog(room);
        // The 1-to-1 partner joins the room straight away (no ringing: they are already in the call).
        if (room.linked) this.sendToUser(partnerId, { type: 'conf_started', roomId, hostId: userId });
        reply({ type: 'conf_joined', ...this.roomOut(room) });
        break;
      }
      case 'conf_invite': {
        const room = this.rooms.get(roomId);
        if (!room || !room.members.has(userId)) return;
        const inviter = room.members.get(userId)!;
        const ids: string[] = Array.isArray(payload.userIds) ? (payload.userIds.filter((id: unknown) => typeof id === 'string') as string[]).slice(0, SocketManager.GROUP_MAX) : [];
        for (const targetId of ids) {
          if (targetId === userId || room.members.has(targetId) || room.pending.has(targetId)) continue;
          if (this.seatsTaken(room) >= SocketManager.GROUP_MAX) { reply({ type: 'conf_invite_failed', roomId, userId: targetId, reason: 'full' }); continue; }
          if (!this.canCall(userId, targetId)) { reply({ type: 'conf_invite_failed', roomId, userId: targetId, reason: 'not_allowed' }); continue; }
          if (!this.userSockets.get(targetId)?.size) { reply({ type: 'conf_invite_failed', roomId, userId: targetId, reason: 'offline' }); continue; }
          if (this.roomOfUser(targetId)) { reply({ type: 'conf_invite_failed', roomId, userId: targetId, reason: 'busy' }); continue; }
          const timer = setTimeout(() => {
            if (!room.pending.delete(targetId)) return;
            this.groupPerson(room, targetId, { outcome: 'no_answer' });
            if (this.rooms.has(roomId)) this.saveGroupLog(room);
            this.sendToUser(targetId, { type: 'conf_invite_cancelled', roomId });
            if (this.rooms.has(roomId)) this.sendRoom(room, { event: 'no_answer', userId: targetId, name: db.getUserById(targetId)?.name || '' });
          }, SocketManager.RING_TIMEOUT_MS);
          (timer as { unref?: () => void }).unref?.();
          room.pending.set(targetId, { inviterId: userId, timer });
          this.groupPerson(room, targetId, { outcome: 'invited', invitedBy: userId, invitedAt: Date.now(), leftAt: undefined });
          const host = room.members.get(room.hostId);
          this.sendToUser(targetId, {
            type: 'conf_invite', roomId, fromId: userId, fromName: inviter.name, fromAvatar: inviter.avatar,
            hostName: host?.name || inviter.name, members: [...room.members.values()].map(m => ({ id: m.id, name: m.name, avatar: m.avatar }))
          });
        }
        this.saveGroupLog(room);
        this.sendRoom(room);
        break;
      }
      case 'conf_join': {
        const room = this.rooms.get(roomId);
        if (!room) { reply({ type: 'conf_ended', roomId, reason: 'gone' }); return; }
        const existing = room.members.get(userId);
        if (existing) {
          // Reconnected (or another tab of mine): take the seat back.
          if (existing.awayTimer) { clearTimeout(existing.awayTimer); existing.awayTimer = undefined; }
          existing.ws = ws;
          reply({ type: 'conf_joined', rejoin: true, ...this.roomOut(room) });
          this.sendRoom(room);
          return;
        }
        const invited = room.pending.get(userId);
        const isLinkedPartner = Boolean(room.linked?.includes(userId));
        if (!invited && !isLinkedPartner) { reply({ type: 'conf_ended', roomId, reason: 'not_invited' }); return; }
        if (room.members.size >= SocketManager.GROUP_MAX) { reply({ type: 'conf_ended', roomId, reason: 'full' }); return; }
        if (invited) { clearTimeout(invited.timer); room.pending.delete(userId); }
        const others = this.roomOfUser(userId);
        if (others && others !== room) this.removeMember(others, userId, 'left');
        room.members.set(userId, this.makeMember(userId, ws, payload));
        const joinedAt = Date.now();
        this.groupPerson(room, userId, { outcome: 'joined', joinedAt: room.log.people.get(userId)?.joinedAt ?? joinedAt, leftAt: undefined });
        this.saveGroupLog(room);
        reply({ type: 'conf_joined', ...this.roomOut(room) });
        this.sendRoom(room, { event: 'joined', userId, name: room.members.get(userId)!.name });
        break;
      }
      case 'conf_decline': {
        const room = this.rooms.get(roomId);
        const invited = room?.pending.get(userId);
        if (!room || !invited) return;
        clearTimeout(invited.timer);
        room.pending.delete(userId);
        this.groupPerson(room, userId, { outcome: payload.busy ? 'busy' : 'declined' });
        if (room.members.size > 1 || room.pending.size > 0) this.saveGroupLog(room);
        this.sendRoom(room, { event: payload.busy ? 'busy' : 'declined', userId, name: db.getUserById(userId)?.name || '' });
        if (room.members.size <= 1 && room.pending.size === 0) this.endRoom(room, 'everyone_left');
        break;
      }
      case 'conf_signal': {
        const room = this.rooms.get(roomId);
        const to = typeof payload.to === 'string' ? payload.to : '';
        if (!room || !room.members.has(userId) || !room.members.has(to) || !payload.signal || typeof payload.signal !== 'object') return;
        const target = room.members.get(to)!;
        const data = { type: 'conf_signal', roomId, from: userId, signal: payload.signal };
        if (target.ws?.readyState === WebSocket.OPEN) target.ws.send(JSON.stringify(data));
        else this.sendToUser(to, data);
        break;
      }
      case 'conf_state': {
        const room = this.rooms.get(roomId);
        const member = room?.members.get(userId);
        if (!room || !member) return;
        if (typeof payload.muted === 'boolean') member.muted = payload.muted;
        if (typeof payload.video === 'boolean') member.video = payload.video;
        this.sendRoom(room);
        break;
      }
      case 'conf_leave': {
        const room = this.rooms.get(roomId);
        if (room) this.removeMember(room, userId, 'left');
        break;
      }
      // Host only: end for everyone, remove someone, mute someone.
      case 'conf_end': {
        const room = this.rooms.get(roomId);
        if (room && room.hostId === userId) this.endRoom(room, 'host_ended');
        break;
      }
      case 'conf_kick': {
        const room = this.rooms.get(roomId);
        const target = typeof payload.userId === 'string' ? payload.userId : '';
        if (room && room.hostId === userId && target !== userId) this.removeMember(room, target, 'removed');
        break;
      }
      case 'conf_mute': {
        const room = this.rooms.get(roomId);
        const target = typeof payload.userId === 'string' ? room?.members.get(payload.userId) : undefined;
        if (!room || room.hostId !== userId || !target || target.id === userId) return;
        target.muted = true;
        if (target.ws?.readyState === WebSocket.OPEN) target.ws.send(JSON.stringify({ type: 'conf_force_mute', roomId, byName: room.members.get(userId)?.name || 'The host' }));
        this.sendRoom(room);
        break;
      }
    }
  }

  public groupStats() {
    return { groupRooms: this.rooms.size };
  }

  public relayStats() {
    return { relaySockets: this.relayOf.size, relayFramesForwarded: this.relayFramesForwarded };
  }

  /** Only called after the "auth" message was verified. */
  private registerSocket(ws: WebSocket, userId: string, setCurrentUser: (uid: string) => void) {
    if (this.userIdOf(ws) === userId) return;
    setCurrentUser(userId);
    if (!this.userSockets.has(userId)) this.userSockets.set(userId, new Set());
    this.userSockets.get(userId)!.add(ws);
    db.setUserOnline(userId, true);
    this.broadcastPresence(userId, true);
    // Who is online now: only people whose online status this person may see (Privacy > Last seen and online).
    ws.send(JSON.stringify({ type: 'online_users_list', userIds: this.visibleOnline(userId) }));
  }

  private handleMessage(ws: WebSocket, payload: any, setCurrentUser: (uid: string) => void) {
    switch (payload.type) {
      case 'auth': {
        const { userId, idToken } = payload;
        if (!userId || typeof userId !== 'string') return;
        if (!this.authVerifier) { this.registerSocket(ws, userId, setCurrentUser); break; }
        const deviceId = typeof payload.deviceId === 'string' && /^[\w-]{6,80}$/.test(payload.deviceId) ? payload.deviceId : '';
        const fail = () => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'auth_failed' })); };
        const checking = this.authVerifier(userId, typeof idToken === 'string' ? idToken : '', deviceId)
          .then(ok => {
            if (!ok) { fail(); return; }
            if (ws.readyState !== WebSocket.OPEN) return;
            this.socketDevice.set(ws, { deviceId, authTime: ok.authTime });
            this.registerSocket(ws, userId, setCurrentUser);
          })
          .catch(fail)
          .finally(() => { if (this.authPending.get(ws) === checking) this.authPending.delete(ws); });
        this.authPending.set(ws, checking);
        break;
      }

      // Heartbeat: answer so the phone knows this connection is really alive (and can replace a dead one).
      case 'ping': {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'pong', t: Date.now() }));
        break;
      }

      case 'call_relay_join': {
        const userId = this.userIdOf(ws);
        const callId = typeof payload.callId === 'string' ? payload.callId.slice(0, 128) : '';
        const partnerId = typeof payload.partnerId === 'string' ? payload.partnerId.slice(0, 128) : '';
        if (!userId) { ws.send(JSON.stringify({ type: 'call_relay_error', callId, error: 'socket not signed in (auth not verified)' })); return; }
        if (!callId || !partnerId || partnerId === userId) { ws.send(JSON.stringify({ type: 'call_relay_error', callId, error: 'bad relay join' })); return; }
        this.relayOf.set(ws, { callId, userId, partnerId });
        const partner = this.relayPartnerSocket(ws);
        ws.send(JSON.stringify({ type: 'call_relay_joined', callId, partnerPresent: Boolean(partner) }));
        if (partner) partner.send(JSON.stringify({ type: 'call_relay_peer', callId, present: true }));
        break;
      }

      case 'call_relay_leave': {
        this.leaveRelay(ws);
        break;
      }

      case 'call_relay_ping': {
        ws.send(JSON.stringify({ type: 'call_relay_pong', t: Number(payload.t) || 0, signedIn: Boolean(this.userIdOf(ws)) }));
        break;
      }

      case 'chat_activity': {
        // "typing…" / "recording a voice message…": the sender is whoever this verified socket belongs to.
        const fromUserId = this.userIdOf(ws);
        const receivers: unknown[] = Array.isArray(payload.receiverIds) ? payload.receiverIds.slice(0, 50) : [];
        if (!fromUserId || typeof payload.chatId !== 'string' || payload.chatId.length > 200) return;
        const state = payload.state === 'typing' || payload.state === 'recording' ? payload.state : null;
        const name = String(payload.name || '').slice(0, 60);
        for (const receiverId of receivers) {
          if (typeof receiverId === 'string' && receiverId !== fromUserId) this.sendToUser(receiverId, { type: 'chat_activity', chatId: payload.chatId, fromUserId, name, state });
        }
        break;
      }

      case 'typing_start': {
        const { senderId, receiverId } = payload;
        this.sendToUser(receiverId, {
          type: 'user_typing',
          senderId,
          isTyping: true
        });
        break;
      }

      case 'typing_stop': {
        const { senderId, receiverId } = payload;
        this.sendToUser(receiverId, {
          type: 'user_typing',
          senderId,
          isTyping: false
        });
        break;
      }

      case 'message_seen': {
        // Only the signed-in person of this connection can mark their own chat seen.
        const viewerId = this.userIdOf(ws);
        const senderId = typeof payload.senderId === 'string' ? payload.senderId : '';
        if (!viewerId || !senderId || (payload.viewerId && payload.viewerId !== viewerId)) break;
        db.markConversationSeen(viewerId, senderId);
        // Read receipts off (either person): the sender is not told.
        if (db.receiptsShared(viewerId, senderId)) this.sendToUser(senderId, { type: 'messages_seen', viewerId });
        break;
      }

      case 'live:signal': {
        const fromUserId = this.userIdOf(ws);
        const { targetUserId, streamId, signal } = payload;
        const hostId = typeof streamId === 'string' ? this.liveHosts.get(streamId) : undefined;
        if (!fromUserId || !hostId || !signal || typeof signal !== 'object') break;
        if (fromUserId !== hostId && targetUserId !== hostId) break;
        const recipientId = fromUserId === hostId ? targetUserId : hostId;
        if (typeof recipientId !== 'string' || recipientId === fromUserId) break;
        this.sendToUser(recipientId, { type: 'live:signal', streamId, fromUserId, signal });
        break;
      }

      case 'live-caption': {
        const fromUserId = this.userIdOf(ws);
        const { streamId, text } = payload;
        if (!fromUserId || typeof streamId !== 'string' || this.liveHosts.get(streamId) !== fromUserId || typeof text !== 'string') break;
        this.broadcast({ type: 'live_caption', streamId, text: text.slice(0, 300), createdAt: Date.now() });
        break;
      }

      case 'conf_create':
      case 'conf_invite':
      case 'conf_join':
      case 'conf_decline':
      case 'conf_signal':
      case 'conf_state':
      case 'conf_leave':
      case 'conf_end':
      case 'conf_kick':
      case 'conf_mute':
        this.handleGroup(ws, payload);
        break;

      // 1-to-1 call, WhatsApp-style video switch: request / accept / decline / cancel / off.
      case 'call_video_signal': {
        const fromUserId = this.userIdOf(ws);
        const targetUserId = payload.targetUserId;
        const action = ['request', 'accept', 'decline', 'cancel', 'off'].includes(payload.action) ? payload.action : '';
        if (!fromUserId || !action || typeof targetUserId !== 'string' || targetUserId === fromUserId) break;
        this.sendToUser(targetUserId, { type: 'call_video_signal', fromUserId, callId: typeof payload.callId === 'string' ? payload.callId.slice(0, 128) : '', action });
        break;
      }

      // 1-to-1 call: my mic / camera state, so the other side shows it at once.
      case 'call_peer_state': {
        const fromUserId = this.userIdOf(ws);
        const targetUserId = payload.targetUserId;
        if (!fromUserId || typeof targetUserId !== 'string' || targetUserId === fromUserId) break;
        this.sendToUser(targetUserId, { type: 'call_peer_state', fromUserId, callId: typeof payload.callId === 'string' ? payload.callId.slice(0, 128) : '', muted: payload.muted === true, video: payload.video === true });
        break;
      }

      case 'call-switch-type': {
        const fromUserId = this.userIdOf(ws);
        const targetUserId = payload.targetUserId;
        const callType = payload.callType === 'video' ? 'video' : 'audio';
        if (!fromUserId || typeof targetUserId !== 'string' || targetUserId === fromUserId) break;
        this.sendToUser(targetUserId, { type: 'call-switch-type', fromUserId, callType });
        break;
      }

      // WebRTC Call Signaling (Supports call:initiate, call:offer, call:answer, call:ice-candidate, call:end, call:rejected)
      case 'call:initiate':
      case 'call_initiate': {
        const { callerId, receiverId, callType, offer } = payload;
        const receiverSockets = this.userSockets.get(receiverId);
        const realCaller = this.verifiedCaller(ws, payload, setCurrentUser);
        if (realCaller === 'wait') break;

        const caller = db.getUserById(callerId);

        // Respect the receiver's privacy: Calls (Everyone / My contacts / My contacts except… / Nobody) and blocking.
        // Only the signed-in account itself can start a call as itself.
        const target = db.getUserById(receiverId);
        if (!target || !caller || realCaller !== String(callerId) || !db.callAllowed(callerId, receiverId)) {
          ws.send(JSON.stringify({ type: 'call:rejected', rawType: 'call_rejected', receiverId, reason: 'not_allowed' }));
          break;
        }

        if (callerId && receiverId) {
          this.clearPending(callerId, receiverId);
          const type: 'audio' | 'video' = callType === 'audio' ? 'audio' : 'video';
          const timer = setTimeout(() => this.recordMissedCall(callerId, receiverId), SocketManager.RING_TIMEOUT_MS);
          (timer as { unref?: () => void }).unref?.();
          this.pendingCalls.set(`${callerId}>${receiverId}`, { callerId, receiverId, callType: type, timer });
          // Call history: only for the signed-in caller of this connection (nobody can log calls for someone else).
          if (this.userIdOf(ws) === callerId) {
            const key = `${callerId}>${receiverId}`;
            const previous = this.callLogs.get(key);
            if (previous) this.logCall(key, { status: 'cancelled', end: true });
            this.callLogs.set(key, { id: db.addCallLog({ callerId, receiverId, callType: type }).id });
          }
        }
        const signalData = {
          type: 'call:initiate',
          rawType: 'incoming_call',
          callerId,
          callerName: caller?.name || 'Unknown',
          callerAvatar: caller?.avatar || '',
          callType: callType || 'video',
          offer,
          createdAt: Date.now()
        };

        if (!receiverSockets || receiverSockets.size === 0) {
          // Even if socket is not active, also emit so other connections or fallback receive it
          ws.send(JSON.stringify({
            type: 'call:user_offline',
            rawType: 'call_user_offline',
            receiverId,
            reason: 'User is offline'
          }));
        } else {
          this.sendToUser(receiverId, signalData);
        }
        break;
      }

      case 'call:offer':
      case 'call_offer': {
        const { callerId, targetUserId, receiverId, offer, callType } = payload;
        const toUser = targetUserId || receiverId;
        const realCaller = this.verifiedCaller(ws, payload, setCurrentUser);
        if (realCaller === 'wait') break;
        // The same privacy check as starting a call (Privacy > Calls, and blocking), as the signed-in account.
        if (toUser && callerId && (realCaller !== String(callerId) || !this.canCall(String(callerId), String(toUser)))) {
          ws.send(JSON.stringify({ type: 'call:rejected', rawType: 'call_rejected', receiverId: toUser, reason: 'not_allowed' }));
          break;
        }
        if (toUser) {
          this.sendToUser(toUser, {
            type: 'call:offer',
            rawType: 'call_offer',
            callerId,
            offer,
            callType
          });
        }
        break;
      }

      case 'call:answer':
      case 'call_answer': {
        const { callerId, targetUserId, receiverId, answer } = payload;
        const toUser = callerId || targetUserId;
        const answerer = receiverId || this.userIdOf(ws);
        if (toUser && answerer) this.clearPending(toUser, answerer);
        if (toUser && answerer && answerer === this.userIdOf(ws)) this.logCall(`${toUser}>${answerer}`, { status: 'answered' });
        if (toUser) {
          this.sendToUser(toUser, {
            type: 'call:answer',
            rawType: 'call_answered',
            receiverId: receiverId || callerId,
            answer
          });
        }
        break;
      }

      case 'call:rejected':
      case 'call:reject':
      case 'call_reject': {
        const { callerId, targetUserId, receiverId, reason } = payload;
        const toUser = callerId || targetUserId;
        const decliner = receiverId || this.userIdOf(ws);
        if (toUser && decliner) this.clearPending(toUser, decliner);
        if (toUser && decliner && decliner === this.userIdOf(ws)) this.logCall(`${toUser}>${decliner}`, { status: 'declined', end: true });
        if (toUser) {
          this.sendToUser(toUser, {
            type: 'call:rejected',
            rawType: 'call_rejected',
            receiverId,
            reason: reason || 'declined'
          });
        }
        break;
      }

      case 'call:end':
      case 'call_end': {
        const { targetUserId, receiverId, callerId } = payload;
        const toUser = targetUserId || receiverId || callerId;
        const sender = this.userIdOf(ws);
        if (toUser && sender) {
          if (this.pendingCalls.has(`${sender}>${toUser}`)) this.recordMissedCall(sender, toUser); // caller cancelled
          else this.clearPending(toUser, sender); // receiver ended before answering
          // Call history: whoever hangs up ends the call (an unanswered one the receiver ends = declined).
          if (this.callLogs.has(`${sender}>${toUser}`)) this.logCall(`${sender}>${toUser}`, { status: 'cancelled', end: true });
          else this.logCall(`${toUser}>${sender}`, { status: 'declined', end: true });
        }
        if (toUser) {
          this.sendToUser(toUser, {
            type: 'call:end',
            rawType: 'call_ended'
          });
        }
        break;
      }

      case 'call:ice-candidate':
      case 'call:ice_candidate':
      case 'ice_candidate': {
        const { targetUserId, receiverId, candidate } = payload;
        const toUser = targetUserId || receiverId;
        const from = this.userIdOf(ws);
        if (toUser && from) {
          this.clearPending(toUser, from); // callee is connecting => answered, not missed
          this.logCall(`${toUser}>${from}`, { status: 'answered' });
        }
        if (toUser) {
          this.sendToUser(toUser, {
            type: 'call:ice-candidate',
            rawType: 'ice_candidate',
            candidate
          });
        }
        break;
      }

      default:
        break;
    }
  }

  public sendToUser(userId: string, data: any) {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    const str = JSON.stringify(privateProfilesFor(data, userId));
    sockets.forEach(ws => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(str);
      }
    });
  }

  /** Ids of the people online now that `viewerId` may see as online. */
  private visibleOnline(viewerId: string): string[] {
    return Array.from(this.userSockets.keys()).filter(id => {
      const subject = db.getUserById(id);
      return Boolean(subject && db.canSeePresence(subject, viewerId));
    });
  }

  /** Someone came online / went offline: told only to the people allowed to see it (Privacy > Last seen and online). */
  private broadcastPresence(userId: string, isOnline: boolean) {
    const subject = db.getUserById(userId);
    const str = JSON.stringify({ type: 'user_status', userId, isOnline, lastSeen: Date.now() });
    for (const [viewerId, sockets] of this.userSockets) {
      if (!subject || !db.canSeePresence(subject, viewerId)) continue;
      for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.send(str);
    }
  }

  public broadcast(data: any) {
    const str = JSON.stringify(data);
    // Someone in it hides their profile photo / About: each person gets the version they may see.
    if (JSON.stringify(privateProfilesFor(data, '')) !== str) {
      const sent = new Set<WebSocket>();
      for (const [viewerId, sockets] of this.userSockets) {
        const mine = JSON.stringify(privateProfilesFor(data, viewerId));
        for (const socket of sockets) { sent.add(socket); if (socket.readyState === WebSocket.OPEN) socket.send(mine); }
      }
      const stranger = JSON.stringify(privateProfilesFor(data, ''));
      this.wss.clients.forEach(client => { if (!sent.has(client) && client.readyState === WebSocket.OPEN) client.send(stranger); });
      return;
    }
    this.wss.clients.forEach(client => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(str);
      }
    });
  }
}

/**
 * Privacy > Profile photo / About on the live connection: a copy of `data` where every person in it
 * ({ id, avatar, bio } objects, and xxxId + xxxAvatar pairs such as authorId / authorAvatar) shows the
 * photo and About only if `viewerId` may see them. Returns `data` itself when nothing had to change.
 */
export function privateProfilesFor(data: unknown, viewerId: string): unknown {
  const hidden = (id: unknown, what: 'photo' | 'about') => {
    if (typeof id !== 'string' || !id) return false;
    const person = db.getUserById(id);
    if (!person) return false;
    const choice = what === 'photo' ? person.privacySettings?.profilePhotoVisibility : person.privacySettings?.aboutVisibility;
    return !db.canSeePrivate(person, choice, viewerId, what);
  };
  const walk = (value: unknown, depth: number): unknown => {
    if (!value || typeof value !== 'object' || depth > 8) return value;
    if (Array.isArray(value)) {
      let changed = false;
      const out = value.map(item => { const next = walk(item, depth + 1); if (next !== item) changed = true; return next; });
      return changed ? out : value;
    }
    const source = value as Record<string, unknown>;
    let out: Record<string, unknown> | null = null;
    const set = (key: string, next: unknown) => { if (source[key] === next) return; out ||= { ...source }; out[key] = next; };
    if (typeof source.id === 'string') {
      if (typeof source.avatar === 'string' && source.avatar && hidden(source.id, 'photo')) set('avatar', '');
      if (typeof source.bio === 'string' && source.bio && hidden(source.id, 'about')) set('bio', '');
    }
    for (const [key, item] of Object.entries(source)) {
      const pair = /^(.*)Avatar$/.exec(key);
      if (pair && typeof item === 'string' && item && key !== 'avatar') {
        const owner = source[`${pair[1]}Id`] ?? (pair[1] === 'user' || pair[1] === 'author' || pair[1] === 'creator' ? source.userId ?? source.authorId ?? source.creatorId : undefined);
        if (hidden(owner, 'photo')) set(key, '');
        continue;
      }
      if (item && typeof item === 'object') { const next = walk(item, depth + 1); if (next !== item) set(key, next); }
    }
    return out || value;
  };
  return walk(data, 0);
}
