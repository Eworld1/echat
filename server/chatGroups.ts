/**
 * Echat Chat groups (WhatsApp-style group conversations).
 *
 * - A group has members and admins. The person who makes it is the first admin.
 * - Only members can read or send. New members see messages from when they joined.
 * - Admins add / remove people, make or dismiss admins, and can turn on "Only admins can send"
 *   and "Only admins can edit group info".
 * - People can only be added when they accept messages from the person adding them (Security &
 *   Privacy > Messages) and nobody has blocked the other.
 * - Read ticks: each member's "read up to" time is shared with the others only when both have
 *   read receipts on (the same rule as private chats).
 * Messages are stored in their own collection (echat_groupMessages), never in the snapshot sync.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.js';
import { realAvatar } from './avatar.js';
import { isChatMuted } from './chatSettings.js';
import { cleanAttachmentList } from './chatAttachments.js';
import { messagePreview } from './messagePreview.js';
import type { GroupMessageRecord } from './persistence.js';
import { cardFromBody, liveIsActive, presentCards, type ChatCardsApi } from './chatCards.js';
import type { PushPayload } from './push.js';
import type { ChatGroup, User } from './types.js';

export const MAX_GROUP_MEMBERS = 256;
const MAX_NAME = 60;
const MAX_DESCRIPTION = 300;
const EDIT_WINDOW_MS = 15 * 60 * 1000;
const MESSAGES_PER_LOAD = 500;
const GROUP_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏'];
/** Cards and call lines are made by the app itself, never typed into a group. */
const RESERVED_TEXT = /^(\[(LISTING|OFFER|OFFER_STATUS|PAYMENT|CALL|SIGNAL)\]|__echat_missed_call__)/;
const MEDIA_TEXT = /^(\[(VOICE|AUDIO|IMAGE|VIDEO|FILE|CALL|SIGNAL)\]|data:|__echat_missed_call__)/;
const ID_PATTERN = /^[\w-]{1,80}$/;

export interface ChatGroupDeps {
  getAuthUser(req: Request): User | null | undefined;
  /** Someone left or was removed (Echat Conference takes them out of the group's call). */
  onMemberGone?(groupId: string, userId: string): void;
  sendToUser(userId: string, data: Record<string, unknown>): void;
  pushTo(userIds: string[], payload: Omit<PushPayload, 'badge'>): void;
  syncUnread(userId: string): void;
  isAdminUser(user: User): boolean;
  /** Save a report about a group message for the Echat team. */
  reportMessage(reporter: User, text: string, subjectUserId: string): { error?: string };
  /** Location / poll messages (live location timers). */
  cards?: () => ChatCardsApi;
}

const nameOf = (id: string) => db.getUserById(id)?.name || 'Echat user';
const receiptsOn = (id: string) => db.getUserById(id)?.privacySettings?.readReceipts !== false;
const isGroupAdmin = (group: ChatGroup, userId: string) => group.admins.includes(userId);
const cleanText = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const cleanPhoto = (value: unknown) => (typeof value === 'string' && value.length <= 1000 && (/^https:\/\/[^\s"'<>]+$/i.test(value) || /^\/uploads\/[\w./-]+$/.test(value)) ? value : '');

/**
 * Can `adder` put `target` in a group? Privacy > Groups (Everyone / My contacts / My contacts except… /
 * Nobody) when the person chose it, else the same rule as messaging them; and nobody blocked.
 */
export function addProblem(adder: User, targetId: string, isTeam: boolean): string {
  const target = db.getUserById(targetId);
  if (!target || target.isBlocked) return 'not found';
  if (target.id === adder.id) return 'yourself';
  if (db.isBlockedBetween(adder.id, target.id)) return 'blocked';
  if (isTeam) return '';
  const chosen = target.privacySettings?.groupAdd;
  const who = chosen || target.privacySettings?.whoCanMessage || 'everyone';
  if (who === 'nobody') return 'not accepting';
  if (who === 'friends' && !target.friends.includes(adder.id)) return 'friends only';
  if (chosen === 'friends' && db.privacyExcept(target, 'groups').includes(adder.id)) return 'friends only';
  return '';
}

/** Who sees which message: members, from when they joined, not hidden by "Delete for me" / "Clear chat". */
export function visibleTo(viewerId: string, group: ChatGroup, m: GroupMessageRecord): boolean {
  if (!group.members.includes(viewerId)) return false;
  if (m.createdAt < Number(group.joinedAt[viewerId] || 0)) return false;
  if ((m.deletedFor || []).includes(viewerId)) return false;
  return m.createdAt > db.chatClearedAt(viewerId, group.id);
}

/**
 * A message as the app receives it (shaped like a private-chat message, with the group and sender name).
 * viewerId: polls carry that person's own choice; anonymous polls never carry anyone's.
 */
export function presentGroupMessage(m: GroupMessageRecord, viewerId?: string) {
  const sender = db.getUserById(m.senderId);
  const base = {
    _id: m._id, groupId: m.groupId, senderId: m.senderId, receiverId: m.groupId, createdAt: m.createdAt, readAt: null,
    senderName: sender?.name || 'Echat user', senderAvatar: realAvatar(sender?.avatar)
  };
  if (m.system) {
    return { ...base, text: m.text, system: { ...m.system, actorName: nameOf(m.system.actorId), targetNames: (m.system.targetIds || []).map(nameOf) } };
  }
  if (m.deletedForEveryone) return { ...base, text: '', deletedForEveryone: true, ...(m.deletedAt ? { deletedAt: m.deletedAt } : {}), ...(m.deletedByAdmin ? { deletedByAdmin: true } : {}) };
  const { deletedFor: _hidden, ...rest } = m;
  void _hidden;
  return { ...presentCards(rest, viewerId), ...base };
}

/** The group as one member sees it. Read times only between people who both have read receipts on. */
export function presentGroup(group: ChatGroup, viewerId: string) {
  const mine = receiptsOn(viewerId);
  const readState: Record<string, number> = {};
  if (mine) for (const id of group.members) if (id !== viewerId && receiptsOn(id)) readState[id] = Number(group.lastRead[id] || group.joinedAt[id] || 0);
  return {
    id: group.id,
    name: group.name,
    description: group.description || '',
    photo: group.photo || '',
    createdBy: group.createdBy,
    createdAt: group.createdAt,
    members: group.members.map(id => db.getUserById(id)).filter((user): user is User => Boolean(user))
      .map(user => ({ id: user.id, name: user.name, avatar: realAvatar(user.avatar) })),
    admins: group.admins,
    onlyAdminsSend: Boolean(group.onlyAdminsSend),
    onlyAdminsEdit: Boolean(group.onlyAdminsEdit),
    joinedAt: group.joinedAt,
    receipts: mine,
    readState
  };
}


export function registerChatGroupRoutes(app: Express, deps: ChatGroupDeps) {
  const createdRecently = new Map<string, number[]>();

  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  /** The group, if this person is in it (else a 404 that says nothing about who is in it). */
  const memberGroup = (req: Request, res: Response, user: User): ChatGroup | null => {
    const id = String(req.params.id || '');
    const group = ID_PATTERN.test(id) ? db.getChatGroup(id) : undefined;
    if (!group || !group.members.includes(user.id)) { res.status(404).json({ error: 'Group not found' }); return null; }
    return group;
  };
  /** Send live to every member (build returns null to skip someone). */
  const tellMembers = (group: ChatGroup, build: (memberId: string) => Record<string, unknown> | null, except?: string) => {
    for (const id of group.members) {
      if (id === except) continue;
      const data = build(id);
      if (data) deps.sendToUser(id, data);
    }
  };
  const broadcastGroup = (group: ChatGroup) => tellMembers(group, id => ({ type: 'chat_group_updated', group: presentGroup(group, id) }));

  /** A group notice line ("Ama added Musa"), saved like a message and sent live to every member. */
  const addNotice = async (group: ChatGroup, kind: NonNullable<GroupMessageRecord['system']>['kind'], actorId: string, text: string, targetIds?: string[], detail?: string) => {
    const message: GroupMessageRecord = {
      _id: `gs_${crypto.randomBytes(12).toString('hex')}`, groupId: group.id, senderId: actorId, text, createdAt: Date.now(),
      system: { kind, actorId, ...(targetIds?.length ? { targetIds } : {}), ...(detail ? { detail } : {}) }
    };
    await db.insertGroupMessage(message);
    const shown = presentGroupMessage(message);
    tellMembers(group, () => ({ type: 'chat_group_message', groupId: group.id, groupName: group.name, message: shown }));
    return message;
  };

  /** My groups, newest activity first, with the last message I can see and my unread count. */
  /** Contact info: the groups I share with this person (only groups I am in, so nothing about other groups leaks). */
  app.get('/api/chat-groups/in-common/:userId', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const other = String(req.params.userId || '');
    if (!ID_PATTERN.test(other) || other === user.id) return res.json({ groups: [] });
    const groups = db.chatGroupsFor(user.id).filter(group => group.members.includes(other))
      .map(group => ({ id: group.id, name: group.name, photo: realAvatar(group.photo), memberCount: group.members.length }))
      .sort((a, b) => a.name.localeCompare(b.name));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ groups });
  });

  app.get('/api/chat-groups', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const rows = await Promise.all(db.chatGroupsFor(user.id).map(async group => {
        const since = Math.max(Number(group.lastRead[user.id] || 0), Number(group.joinedAt[user.id] || 0), db.chatClearedAt(user.id, group.id));
        const recent = await db.listGroupMessages(group.id, Math.max(Number(group.joinedAt[user.id] || 0) - 1, db.chatClearedAt(user.id, group.id)), 20);
        const last = [...recent].reverse().find(m => visibleTo(user.id, group, m)) || null;
        const unreadCount = await db.countGroupUnread(group.id, since, user.id);
        return { group: presentGroup(group, user.id), lastMessage: last ? presentGroupMessage(last, user.id) : null, unreadCount };
      }));
      rows.sort((a, b) => (b.lastMessage?.createdAt || b.group.createdAt) - (a.lastMessage?.createdAt || a.group.createdAt));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ groups: rows });
    } catch (error) {
      console.error('[Groups] list failed:', error instanceof Error ? error.message : error);
      res.status(503).json({ error: 'Groups are not available right now. Please try again.' });
    }
  });

  /** New group: { name, memberIds, description? }. People who can't be added are listed in `skipped`. */
  app.post('/api/chat-groups', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const name = cleanText(req.body?.name, MAX_NAME);
    if (!name) return res.status(400).json({ error: 'Type a group name.' });
    const ids: string[] = Array.isArray(req.body?.memberIds) ? [...new Set((req.body.memberIds as unknown[]).filter((id): id is string => typeof id === 'string' && ID_PATTERN.test(id)))] : [];
    if (!ids.length) return res.status(400).json({ error: 'Choose at least one person.' });
    if (ids.length > MAX_GROUP_MEMBERS - 1) return res.status(400).json({ error: `A group can have up to ${MAX_GROUP_MEMBERS} people.` });
    const recent = (createdRecently.get(user.id) || []).filter(at => Date.now() - at < 3600_000);
    if (recent.length >= 20) return res.status(429).json({ error: 'You made many groups this hour. Please wait a little.' });
    const team = deps.isAdminUser(user);
    const added: string[] = [];
    const skipped: { id: string; name: string; reason: string }[] = [];
    for (const id of ids) {
      const problem = addProblem(user, id, team);
      if (problem) { if (problem !== 'yourself') skipped.push({ id, name: nameOf(id), reason: problem }); } else added.push(id);
    }
    if (!added.length) return res.status(400).json({ error: 'None of these people can be added to a group by you.', skipped });
    const now = Date.now();
    const members = [user.id, ...added];
    const group: ChatGroup = {
      id: `grp_${crypto.randomBytes(10).toString('hex')}`, name, description: cleanText(req.body?.description, MAX_DESCRIPTION) || undefined,
      photo: cleanPhoto(req.body?.photo) || undefined, createdBy: user.id, createdAt: now, updatedAt: now,
      members, admins: [user.id], joinedAt: Object.fromEntries(members.map(id => [id, now])), lastRead: { [user.id]: now }
    };
    db.addChatGroup(group);
    createdRecently.set(user.id, [...recent, now]);
    try { await addNotice(group, 'created', user.id, `${user.name} created group "${name}"`, undefined, name); } catch { /* the group itself is saved */ }
    broadcastGroup(group);
    deps.pushTo(added.filter(id => !isChatMuted(db.getUserById(id)?.chatSettings, group.id)), { kind: 'message', title: name, body: `${user.name} added you to the group`, url: `/messages?group=${encodeURIComponent(group.id)}`, tag: `chatgroup-${group.id}` });
    res.status(201).json({ group: presentGroup(group, user.id), skipped });
  });

  app.get('/api/chat-groups/:id', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ group: presentGroup(group, user.id) });
  });

  /** Change name / description / photo (anyone, or admins only), and the two admin-only switches. */
  app.patch('/api/chat-groups/:id', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const admin = isGroupAdmin(group, user.id);
    const body = (req.body || {}) as Record<string, unknown>;
    const infoChange = ['name', 'description', 'photo'].some(key => key in body);
    if (infoChange && group.onlyAdminsEdit && !admin) return res.status(403).json({ error: 'Only group admins can change the group info.' });
    if (('onlyAdminsSend' in body || 'onlyAdminsEdit' in body) && !admin) return res.status(403).json({ error: 'Only group admins can change these settings.' });
    const notices: [NonNullable<GroupMessageRecord['system']>['kind'], string, string?][] = [];
    if ('name' in body) {
      const name = cleanText(body.name, MAX_NAME);
      if (!name) return res.status(400).json({ error: 'Type a group name.' });
      if (name !== group.name) notices.push(['renamed', `${user.name} changed the group name to "${name}"`, name]);
    }
    if ('description' in body && typeof body.description !== 'string') return res.status(400).json({ error: 'Type a description.' });
    if ('photo' in body && body.photo !== '' && !cleanPhoto(body.photo)) return res.status(400).json({ error: 'Upload the photo again.' });
    const description = 'description' in body ? String(body.description).trim().slice(0, MAX_DESCRIPTION) : group.description || '';
    if ('description' in body && description !== (group.description || '')) notices.push(['description', `${user.name} changed the group description`]);
    const photo = 'photo' in body ? cleanPhoto(body.photo) : group.photo || '';
    if ('photo' in body && photo !== (group.photo || '')) notices.push(['photo', photo ? `${user.name} changed the group photo` : `${user.name} removed the group photo`, photo ? 'set' : 'removed']);
    for (const key of ['onlyAdminsSend', 'onlyAdminsEdit'] as const) {
      if (key in body && typeof body[key] !== 'boolean') return res.status(400).json({ error: 'Choose On or Off.' });
      if (key in body && Boolean(body[key]) !== Boolean(group[key])) {
        const on = Boolean(body[key]);
        notices.push(['settings', key === 'onlyAdminsSend'
          ? `${user.name} changed this group so ${on ? 'only admins' : 'all members'} can send messages`
          : `${user.name} changed this group so ${on ? 'only admins' : 'all members'} can edit the group info`, `${key}:${on ? 'on' : 'off'}`]);
      }
    }
    const updated = db.changeChatGroup(group.id, g => {
      if ('name' in body) g.name = cleanText(body.name, MAX_NAME);
      if ('description' in body) g.description = description || undefined;
      if ('photo' in body) g.photo = photo || undefined;
      if ('onlyAdminsSend' in body) g.onlyAdminsSend = Boolean(body.onlyAdminsSend);
      if ('onlyAdminsEdit' in body) g.onlyAdminsEdit = Boolean(body.onlyAdminsEdit);
    })!;
    for (const [kind, text, detail] of notices) await addNotice(updated, kind, user.id, text, undefined, detail).catch(() => {});
    broadcastGroup(updated);
    res.json({ group: presentGroup(updated, user.id) });
  });

  /** Admins add people: { userIds }. */
  app.post('/api/chat-groups/:id/members', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    if (!isGroupAdmin(group, user.id)) return res.status(403).json({ error: 'Only group admins can add people.' });
    const ids: string[] = Array.isArray(req.body?.userIds) ? [...new Set((req.body.userIds as unknown[]).filter((id): id is string => typeof id === 'string' && ID_PATTERN.test(id)))] : [];
    const fresh = ids.filter(id => !group.members.includes(id));
    if (!fresh.length) return res.status(400).json({ error: 'Choose people who are not in the group yet.' });
    if (group.members.length + fresh.length > MAX_GROUP_MEMBERS) return res.status(400).json({ error: `A group can have up to ${MAX_GROUP_MEMBERS} people.` });
    const team = deps.isAdminUser(user);
    const added: string[] = [];
    const skipped: { id: string; name: string; reason: string }[] = [];
    for (const id of fresh) { const problem = addProblem(user, id, team); if (problem) skipped.push({ id, name: nameOf(id), reason: problem }); else added.push(id); }
    if (!added.length) return res.status(400).json({ error: 'None of these people can be added by you.', skipped });
    const now = Date.now();
    const updated = db.changeChatGroup(group.id, g => {
      g.members = [...g.members, ...added];
      for (const id of added) { g.joinedAt[id] = now; g.lastRead[id] = now; }
    })!;
    await addNotice(updated, 'added', user.id, `${user.name} added ${added.map(nameOf).join(', ')}`, added).catch(() => {});
    broadcastGroup(updated);
    deps.pushTo(added.filter(id => !isChatMuted(db.getUserById(id)?.chatSettings, group.id)), { kind: 'message', title: updated.name, body: `${user.name} added you to the group`, url: `/messages?group=${encodeURIComponent(group.id)}`, tag: `chatgroup-${group.id}` });
    res.json({ group: presentGroup(updated, user.id), skipped });
  });

  /** Admins remove someone. */
  app.delete('/api/chat-groups/:id/members/:userId', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const targetId = String(req.params.userId || '');
    if (!isGroupAdmin(group, user.id)) return res.status(403).json({ error: 'Only group admins can remove people.' });
    if (targetId === user.id) return res.status(400).json({ error: 'Use Exit group to leave.' });
    if (!group.members.includes(targetId)) return res.status(404).json({ error: 'This person is not in the group.' });
    const updated = db.changeChatGroup(group.id, g => {
      g.members = g.members.filter(id => id !== targetId);
      g.admins = g.admins.filter(id => id !== targetId);
      delete g.joinedAt[targetId]; delete g.lastRead[targetId];
    })!;
    deps.sendToUser(targetId, { type: 'chat_group_removed', groupId: group.id });
    deps.syncUnread(targetId);
    deps.onMemberGone?.(group.id, targetId);
    await addNotice(updated, 'removed', user.id, `${user.name} removed ${nameOf(targetId)}`, [targetId]).catch(() => {});
    broadcastGroup(updated);
    res.json({ group: presentGroup(updated, user.id) });
  });

  /** Make or dismiss an admin: { admin: true | false }. A group always keeps at least one admin. */
  app.post('/api/chat-groups/:id/admins/:userId', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const targetId = String(req.params.userId || '');
    if (!isGroupAdmin(group, user.id)) return res.status(403).json({ error: 'Only group admins can do this.' });
    if (!group.members.includes(targetId)) return res.status(404).json({ error: 'This person is not in the group.' });
    if (typeof req.body?.admin !== 'boolean') return res.status(400).json({ error: 'Choose Make admin or Dismiss as admin.' });
    const makeAdmin = req.body.admin as boolean;
    if (!makeAdmin && group.admins.length <= 1 && group.admins.includes(targetId)) return res.status(400).json({ error: 'A group needs at least one admin. Make someone else an admin first.' });
    if (makeAdmin === group.admins.includes(targetId)) return res.json({ group: presentGroup(group, user.id) });
    const updated = db.changeChatGroup(group.id, g => { g.admins = makeAdmin ? [...g.admins, targetId] : g.admins.filter(id => id !== targetId); })!;
    await addNotice(updated, 'admin', user.id, makeAdmin ? `${user.name} made ${nameOf(targetId)} an admin` : `${user.name} dismissed ${nameOf(targetId)} as admin`, [targetId], makeAdmin ? 'on' : 'off').catch(() => {});
    broadcastGroup(updated);
    res.json({ group: presentGroup(updated, user.id) });
  });

  /** Exit group. The last admin leaving makes the longest member an admin; the last person leaving deletes it. */
  app.post('/api/chat-groups/:id/leave', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const remaining = group.members.filter(id => id !== user.id);
    deps.onMemberGone?.(group.id, user.id);
    if (!remaining.length) {
      await db.deleteChatGroup(group.id);
      deps.sendToUser(user.id, { type: 'chat_group_removed', groupId: group.id });
      deps.syncUnread(user.id);
      return res.json({ success: true });
    }
    let promoted = '';
    const updated = db.changeChatGroup(group.id, g => {
      g.members = remaining;
      g.admins = g.admins.filter(id => id !== user.id);
      if (!g.admins.length) {
        promoted = [...remaining].sort((a, b) => Number(g.joinedAt[a] || 0) - Number(g.joinedAt[b] || 0))[0];
        g.admins = [promoted];
      }
      delete g.joinedAt[user.id]; delete g.lastRead[user.id];
    })!;
    deps.sendToUser(user.id, { type: 'chat_group_removed', groupId: group.id });
    deps.syncUnread(user.id);
    await addNotice(updated, 'left', user.id, `${user.name} left`).catch(() => {});
    if (promoted) await addNotice(updated, 'admin', promoted, `${nameOf(promoted)} is now an admin`, [promoted], 'on').catch(() => {});
    broadcastGroup(updated);
    res.json({ success: true });
  });

  /** The chat: newest 500 messages I can see, oldest first. */
  app.get('/api/chat-groups/:id/messages', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    try {
      const since = Math.max(Number(group.joinedAt[user.id] || 0) - 1, db.chatClearedAt(user.id, group.id));
      // ?limit=50&before=<time>: one page (slow networks, "Load earlier messages"). Default: the newest 500.
      const limit = Math.min(MESSAGES_PER_LOAD, Math.max(0, Math.floor(Number(req.query.limit) || 0))) || MESSAGES_PER_LOAD;
      const before = Math.max(0, Number(req.query.before) || 0);
      const page = await db.listGroupMessages(group.id, since, limit + 1, before);
      const hasMore = page.length > limit;
      const rows = page.slice(hasMore ? 1 : 0).filter(m => visibleTo(user.id, group, m)).map(m => presentGroupMessage(m, user.id));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ messages: rows, group: presentGroup(group, user.id), hasMore });
    } catch (error) {
      console.error('[Groups] messages failed:', error instanceof Error ? error.message : error);
      res.status(503).json({ error: 'Messages are not available right now. Please try again.' });
    }
  });

  const sendsInFlight = new Set<string>();
  /** Send: text, voice note / camera photo ([VOICE] / [IMAGE] data), or uploaded attachments. clientId makes repeats safe. */
  app.post('/api/chat-groups/:id/messages', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    if (group.onlyAdminsSend && !isGroupAdmin(group, user.id)) return res.status(403).json({ error: 'Only group admins can send messages.', code: 'admins-only' });
    const clientId = typeof req.body?.clientId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(req.body.clientId) ? req.body.clientId : '';
    const messageId = clientId ? `gm_${crypto.createHash('sha256').update(`${user.id}:${clientId}`).digest('hex').slice(0, 32)}` : `gm_${crypto.randomBytes(16).toString('hex')}`;
    const alreadySent = async () => {
      if (!clientId) return null;
      const existing = await db.getGroupMessage(messageId).catch(() => null);
      return existing && existing.senderId === user.id && existing.groupId === group.id ? existing : null;
    };
    { const existing = await alreadySent(); if (existing) return res.status(200).json(presentGroupMessage(existing, user.id)); }
    if (clientId && sendsInFlight.has(messageId)) return res.status(409).json({ error: 'This message is already being sent.', code: 'already-sending' });
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    // Files: checked by the shared rules (server/chatAttachments.ts): links, type, size, captions.
    const files = cleanAttachmentList(req.body?.attachments);
    if ('error' in files) return res.status(400).json({ error: files.error });
    const attachments = files.attachments;
    // Echat Chat cards: a location (field sharedLocation), a poll or a contact, each on its own.
    const card = cardFromBody(req.body, user, Boolean(text || attachments.length));
    if (card && 'error' in card) return res.status(card.status).json({ error: card.error });
    const { location, poll, contact, event } = card && !('error' in card) ? card : {} as { location?: undefined; poll?: undefined; contact?: undefined; event?: undefined };
    if (!text && !attachments.length && !location && !poll && !contact && !event) return res.status(400).json({ error: 'Message text or an attachment is required' });
    if (RESERVED_TEXT.test(text)) return res.status(400).json({ error: 'This kind of message can\'t be sent to a group.' });
    if (text.startsWith('data:')) return res.status(400).json({ error: 'Send photos and files with the attach button.' });
    if (!text.startsWith('[') && text.length > 2000) return res.status(400).json({ error: 'Message must be 2000 characters or fewer' });
    if (text.length > 4_000_000) return res.status(413).json({ error: 'File is too large' });
    let replyTo: GroupMessageRecord['replyTo'];
    if (typeof req.body?.replyToId === 'string' && ID_PATTERN.test(req.body.replyToId)) {
      const quoted = await db.getGroupMessage(req.body.replyToId).catch(() => null);
      if (quoted && quoted.groupId === group.id && !quoted.system && !quoted.deletedForEveryone && visibleTo(user.id, group, quoted)) {
        replyTo = { id: quoted._id, senderId: quoted.senderId, senderName: nameOf(quoted.senderId), preview: messagePreview(quoted) };
      }
    }
    const message: GroupMessageRecord = {
      _id: messageId, groupId: group.id, senderId: user.id, text,
      ...(attachments.length ? { attachments } : {}),
      ...(location ? { location } : {}),
      ...(poll ? { poll } : {}),
      ...(contact ? { contact } : {}),
      ...(event ? { event } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(req.body?.forwarded === true ? { forwarded: true } : {}),
      createdAt: Date.now()
    };
    if (clientId) { sendsInFlight.add(messageId); res.on('finish', () => sendsInFlight.delete(messageId)); res.on('close', () => sendsInFlight.delete(messageId)); }
    try {
      try { await db.insertGroupMessage(message); }
      catch (error) { const existing = await alreadySent(); if (existing) return res.status(200).json(presentGroupMessage(existing, user.id)); throw error; }
      if (location?.live) deps.cards?.().liveStarted('group', message);
      if (event) deps.cards?.().eventCreated('group', message);
      // I have read my own chat up to here.
      const fresh = db.changeChatGroup(group.id, g => { g.lastRead[user.id] = message.createdAt; }) || group;
      tellMembers(fresh, memberId => ({ type: 'chat_group_message', groupId: group.id, groupName: group.name, message: presentGroupMessage(message, memberId) }));
      const preview = messagePreview(message);
      const listeners = fresh.members.filter(id => id !== user.id);
      for (const id of listeners) deps.syncUnread(id);
      // Muted group: the message arrives (and counts as unread) but no push.
      const toPush = listeners.filter(id => !isChatMuted(db.getUserById(id)?.chatSettings, group.id)).slice(0, MAX_GROUP_MEMBERS);
      if (toPush.length) deps.pushTo(toPush, { kind: 'message', title: fresh.name, body: `${user.name}: ${preview}`, url: `/messages?group=${encodeURIComponent(group.id)}`, tag: `chatgroup-${group.id}`, ...(fresh.photo && /^https:\/\//.test(fresh.photo) ? { icon: fresh.photo } : {}) });
      res.status(201).json(presentGroupMessage(message, user.id));
    } catch (error) {
      console.error('[Groups] send failed:', error instanceof Error ? error.message : error);
      res.status(503).json({ error: 'Messages are not available right now. Please try again.' });
    }
  });

  /** One of this group's messages that I can see (not a group notice). */
  const groupMessage = async (req: Request, res: Response, user: User, group: ChatGroup) => {
    const id = String(req.params.messageId || '');
    const message = ID_PATTERN.test(id) ? await db.getGroupMessage(id).catch(() => null) : null;
    if (!message || message.groupId !== group.id || message.system || !visibleTo(user.id, group, message)) { res.status(404).json({ error: 'Message not found' }); return null; }
    return message;
  };
  /** Send the new version to every member who can see it (each gets their own view); returns `viewerId`'s view. */
  const emitUpdate = async (group: ChatGroup, id: string, viewerId?: string) => {
    const updated = await db.getGroupMessage(id);
    if (!updated) return null;
    tellMembers(group, memberId => (visibleTo(memberId, group, updated) ? { type: 'chat_group_message_updated', groupId: group.id, message: presentGroupMessage(updated, memberId) } : null));
    return presentGroupMessage(updated, viewerId);
  };

  app.patch('/api/chat-groups/:id/messages/:messageId', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const message = await groupMessage(req, res, user, group); if (!message) return;
    if (message.senderId !== user.id) return res.status(403).json({ error: 'You can only edit your own messages.' });
    if (message.deletedForEveryone) return res.status(400).json({ error: 'This message was deleted.' });
    if (!message.text || MEDIA_TEXT.test(message.text) || message.attachments?.length) return res.status(400).json({ error: 'Only text messages can be edited.' });
    if (Date.now() - message.createdAt > EDIT_WINDOW_MS) return res.status(400).json({ error: 'Messages can only be edited for 15 minutes after sending.' });
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 2000 || MEDIA_TEXT.test(text) || RESERVED_TEXT.test(text)) return res.status(400).json({ error: 'Type the new message (up to 2000 characters).' });
    if (text !== message.text) await db.updateGroupMessage(message._id, { set: { text, editedAt: Date.now() } });
    res.json(await emitUpdate(group, message._id, user.id));
  });

  /** Delete for me, or for everyone (my own messages; admins can delete anyone's). */
  app.post('/api/chat-groups/:id/messages/:messageId/delete', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const message = await groupMessage(req, res, user, group); if (!message) return;
    if (req.body?.scope === 'everyone') {
      const mine = message.senderId === user.id;
      if (!mine && !isGroupAdmin(group, user.id)) return res.status(403).json({ error: 'You can only delete your own messages for everyone.' });
      if (!message.deletedForEveryone) {
        // Live location: sharing stops for good first (timer and session too).
        if (message.location?.live) await deps.cards?.().endLive('group', message._id, 'deleted').catch(() => undefined);
        await db.updateGroupMessage(message._id, { set: { deletedForEveryone: true, deletedAt: Date.now(), text: '', ...(mine ? {} : { deletedByAdmin: true }) }, unset: ['mediaUrl', 'mediaType', 'attachments', 'audioDuration', 'replyTo', 'editedAt', 'reactions', 'location', 'poll', 'contact', 'event'] });
      }
      return res.json({ success: true, message: await emitUpdate(group, message._id, user.id) });
    }
    // The sender hiding their own live location also stops sharing it.
    if (message.senderId === user.id && liveIsActive(message.location)) await deps.cards?.().endLive('group', message._id, 'deleted').catch(() => undefined);
    await db.updateGroupMessage(message._id, { addDeletedFor: user.id });
    deps.sendToUser(user.id, { type: 'chat_group_message_hidden', groupId: group.id, id: message._id });
    res.json({ success: true });
  });

  app.post('/api/chat-groups/:id/messages/:messageId/react', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const message = await groupMessage(req, res, user, group); if (!message) return;
    if (message.deletedForEveryone) return res.status(400).json({ error: 'This message was deleted.' });
    const emoji = req.body?.emoji;
    if (emoji !== null && !GROUP_REACTIONS.includes(String(emoji))) return res.status(400).json({ error: 'Choose a reaction.' });
    const reactions = { ...(message.reactions || {}) };
    if (emoji === null) delete reactions[user.id]; else reactions[user.id] = String(emoji);
    if (Object.keys(reactions).length) await db.updateGroupMessage(message._id, { set: { reactions } });
    else await db.updateGroupMessage(message._id, { unset: ['reactions'] });
    res.json(await emitUpdate(group, message._id, user.id));
  });

  app.post('/api/chat-groups/:id/messages/:messageId/report', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const message = await groupMessage(req, res, user, group); if (!message) return;
    if (message.senderId === user.id) return res.status(400).json({ error: 'You can\'t report your own message.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (reason.length < 3) return res.status(400).json({ error: 'Choose why you are reporting this message.' });
    const said = message.deletedForEveryone ? '(deleted)' : messagePreview(message).slice(0, 300);
    const result = deps.reportMessage(user, `${reason}\nGroup "${group.name}" (${group.id}), message (${message._id}) from ${nameOf(message.senderId)} (${message.senderId}): ${said}`, message.senderId);
    if (result.error) return res.status(429).json({ error: result.error });
    res.status(201).json({ success: true });
  });

  /** Report the group itself (its name, photo or what it is for) to the Echat team. Members only. */
  app.post('/api/chat-groups/:id/report', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (reason.length < 3) return res.status(400).json({ error: 'Choose why you are reporting this group.' });
    const owner = group.createdBy || group.admins[0] || user.id;
    const result = deps.reportMessage(user, `${reason}\nGroup "${group.name}" (${group.id}), created by ${nameOf(owner)} (${owner}), ${group.members.length} members. Description: ${(group.description || '-').slice(0, 300)}`, owner);
    if (result.error) return res.status(429).json({ error: result.error });
    res.status(201).json({ success: true });
  });

  /** I read the chat: my unread count goes to 0; people with read receipts on see their ticks turn blue. */
  app.post('/api/chat-groups/:id/read', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const at = Date.now();
    db.changeChatGroup(group.id, g => { g.lastRead[user.id] = at; });
    deps.syncUnread(user.id);
    if (receiptsOn(user.id)) tellMembers(group, id => (receiptsOn(id) ? { type: 'chat_group_read', groupId: group.id, userId: user.id, at } : null), user.id);
    res.json({ success: true, at });
  });

  /** Clear chat (only for me). */
  app.post('/api/chat-groups/:id/clear', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const group = memberGroup(req, res, user); if (!group) return;
    const now = Date.now();
    db.clearChatFor(user.id, group.id, now);
    db.changeChatGroup(group.id, g => { g.lastRead[user.id] = now; });
    deps.syncUnread(user.id);
    res.json({ success: true, clearedAt: now });
  });

  return {
    /** A group message changed outside these routes (poll vote, live location): send it to the members. */
    async emitMessageUpdate(id: string, known?: GroupMessageRecord) {
      const message = known || await db.getGroupMessage(id);
      const group = message ? db.getChatGroup(message.groupId) : undefined;
      if (!group || !message) return;
      if (known) tellMembers(group, memberId => (visibleTo(memberId, group, known) ? { type: 'chat_group_message_updated', groupId: group.id, message: presentGroupMessage(known, memberId) } : null));
      else await emitUpdate(group, id);
    },
    /** Unread group messages for the app badge. */
    /** Chats ⋮ > Read all: every group with unread messages is read now (same as opening each one). */
    async readAll(user: User): Promise<number> {
      let changed = 0;
      for (const group of db.chatGroupsFor(user.id)) {
        const since = Math.max(Number(group.lastRead[user.id] || 0), Number(group.joinedAt[user.id] || 0), db.chatClearedAt(user.id, group.id));
        const unread = await db.countGroupUnread(group.id, since, user.id).catch(() => 0);
        if (!unread) continue;
        const at = Date.now();
        db.changeChatGroup(group.id, g => { g.lastRead[user.id] = at; });
        if (receiptsOn(user.id)) tellMembers(group, id => (receiptsOn(id) ? { type: 'chat_group_read', groupId: group.id, userId: user.id, at } : null), user.id);
        changed++;
      }
      return changed;
    },
    async unreadFor(userId: string): Promise<number> {
      let total = 0;
      for (const group of db.chatGroupsFor(userId)) {
        const since = Math.max(Number(group.lastRead[userId] || 0), Number(group.joinedAt[userId] || 0), db.chatClearedAt(userId, group.id));
        total += await db.countGroupUnread(group.id, since, userId).catch(() => 0);
      }
      return total;
    }
  };
}
