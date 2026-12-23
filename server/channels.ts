/**
 * Echat Channels (Echat Chat > Updates): one-way broadcast channels, like WhatsApp Channels.
 *
 * - Any signed-in person can make a channel (name, description, photo) and becomes its owner.
 * - Everyone signed in can find public channels, open them, read updates, and follow / unfollow.
 * - Only the owner and the admins the owner picks can post updates (text, photos, videos, documents).
 *   The author edits an update; the author or the owner deletes it. Owner + admins edit channel info.
 *   Only the owner adds / removes admins and deletes the channel. An admin can step down.
 * - Followers react (one reaction each per update), choose notifications (all / muted) and report.
 * - The Echat team (platform admins) sees reports and can suspend a channel or hide an update.
 * - Follower lists are private: people only see the follower count.
 * Storage: its own MongoDB collections (echat_channels, echat_channelFollows, echat_channelPosts,
 * echat_channelReactions, echat_channelReports) with indexes, never the in-memory snapshot.
 * Without MONGO_URI (development / tests) the same API runs on JSON files.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db.js';
import { realAvatar } from './avatar.js';
import { createStoreFactory, LearningConflictError, LearningStorageError, newId, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { PushPayload } from './push.js';
import type { User } from './types.js';

export const CHANNEL_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏'] as const;
export const REPORT_REASONS = ['spam', 'scam', 'violence', 'hate', 'nudity', 'false_information', 'impersonation', 'other'] as const;
const MAX_NAME = 60;
const MIN_NAME = 3;
const MAX_DESCRIPTION = 500;
const MAX_POST = 4000;
const MAX_MEDIA = 10;
const MAX_ADMINS = 10;
const MAX_OWNED = 10;
const MAX_FOLLOWING = 500;
const PAGE = 30;
const ID_PATTERN = /^[\w-]{1,80}$/;
const CLIENT_ID = /^[\w-]{6,64}$/;
const DAY = 24 * 3600_000;
const HOUR = 3600_000;

export interface ChannelMedia { url: string; kind: 'image' | 'video' | 'document'; name?: string; mimeType?: string; size?: number }
export interface ChannelDoc extends LearnDoc {
  name: string; nameLower: string; description: string; photo: string;
  ownerId: string; admins: string[];
  status: 'active' | 'suspended' | 'deleted';
  followerCount: number; postCount: number; lastPostAt: number; lastPostPreview: string;
  suspendedReason?: string; deletedAt?: number;
  /** Official warnings from the Echat team. */
  warnings?: number; removedBy?: string;
}
export interface FollowDoc extends LearnDoc { channelId: string; userId: string; notify: 'all' | 'muted'; lastSeenAt: number }
export interface PostDoc extends LearnDoc {
  channelId: string; authorId: string; text: string; media: ChannelMedia[];
  reactions: Record<string, number>;
  state: 'live' | 'deleted' | 'hidden';
  editedAt?: number; deletedAt?: number; hiddenAt?: number;
}
/**
 * A channel status (Echat Chat > Updates > Add channel status): a photo, video or text the channel owner or an
 * admin shares for 24 hours, separate from personal statuses. Followers see it until it expires.
 */
export interface ChannelStatusDoc extends LearnDoc {
  channelId: string; authorId: string;
  kind: 'text' | 'image' | 'video';
  text: string; background: string;
  media: { url: string; kind: 'image' | 'video' } | null;
  expiresAt: number;
  state: 'live' | 'deleted';
  deletedAt?: number;
}
export const CHANNEL_STATUS_HOURS = 24;
const MAX_STATUS_TEXT = 700;
const STATUS_BACKGROUND = /^#[0-9a-f]{6}$/i;

/** A channel status the app sent, cleaned. Returns an error message instead when it can't be used. */
export function cleanChannelStatus(body: Record<string, unknown> | undefined): Pick<ChannelStatusDoc, 'kind' | 'text' | 'background' | 'media'> | string {
  const kind = body?.kind;
  if (kind !== 'text' && kind !== 'image' && kind !== 'video') return 'Choose a photo, video or text status.';
  const text = cleanBlock(body?.text, MAX_STATUS_TEXT);
  if (kind === 'text') {
    if (!text) return 'Write something for your channel status.';
    const background = typeof body?.background === 'string' && STATUS_BACKGROUND.test(body.background) ? body.background : '#0B5C3F';
    return { kind, text, background, media: null };
  }
  const media = cleanMedia(body?.media ? [body.media] : []);
  if (!media || media.length !== 1 || media[0].kind !== kind) return 'The photo or video can\'t be used. Please choose it again.';
  return { kind, text, background: '', media: { url: media[0].url, kind } };
}

export interface ReactionDoc extends LearnDoc { postId: string; channelId: string; userId: string; emoji: string; postCreatedAt: number }
export interface ReportDoc extends LearnDoc {
  channelId: string; postId: string; reporterId: string; reason: string; note: string;
  /** What the channel / update said when it was reported (kept even if it is deleted later). */
  snapshot: string;
  status: 'open' | 'closed'; closedBy?: string;
  /** What the Echat team decided (kept private: the reporter only hears "reviewed"). */
  outcome?: ModerationAction | 'closed';
  handledAt?: number;
  /** The reporter was told "reviewed" (once, never again for this report). */
  reporterNotifiedAt?: number;
}
export const MODERATION_ACTIONS = ['dismiss', 'delete_post', 'warn', 'suspend', 'remove'] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];
/** One line of moderation history: who did what, when (kept for good). */
export interface ModerationDoc extends LearnDoc {
  adminId: string; action: ModerationAction | 'restore' | 'hide_post' | 'restore_post' | 'close';
  channelId: string; postId: string; reportId: string; note: string;
}

const CHANNEL_COLLECTIONS = {
  channels: [{ key: { status: 1, followerCount: -1 } }, { key: { ownerId: 1, status: 1 } }],
  channelFollows: [{ key: { userId: 1, createdAt: -1 } }, { key: { channelId: 1 } }],
  channelPosts: [{ key: { channelId: 1, state: 1, createdAt: -1 } }],
  channelReactions: [{ key: { postId: 1, emoji: 1 } }, { key: { channelId: 1, userId: 1, postCreatedAt: -1 } }],
  channelReports: [{ key: { status: 1, createdAt: -1 } }, { key: { channelId: 1 } }, { key: { createdAt: -1 } }],
  channelModeration: [{ key: { reportId: 1, createdAt: -1 } }, { key: { channelId: 1, createdAt: -1 } }],
  channelStatuses: [{ key: { state: 1, expiresAt: -1 } }, { key: { channelId: 1, state: 1, expiresAt: -1 } }]
} satisfies Record<string, { key: Record<string, 1 | -1>; unique?: boolean }[]>;
type ChannelCollection = keyof typeof CHANNEL_COLLECTIONS;

export interface ChannelDeps {
  getAuthUser(req: Request): User | null | undefined;
  storage(): StorageInfo;
  sendToUser(userId: string, data: Record<string, unknown>): void;
  pushTo(userIds: string[], payload: Omit<PushPayload, 'badge'>): void;
  /** Platform admins (Echat team). */
  isAdminUser(user: User): boolean;
  /** Tell the Echat team about a report. */
  notifyTeam(reporter: User, message: string, targetId: string): void;
  /** A notification to one person (bell + live + phone push), from the Echat team. */
  notifyPerson(userId: string, actorId: string, message: string, link: string): void;
}

// ---------- cleaning input ----------
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g;
/** One line (names): no control characters, spaces collapsed. */
export const cleanLine = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(CONTROL, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
/** A block of text (descriptions, updates): keeps line breaks, at most one empty line in a row. */
export const cleanBlock = (value: unknown, max: number) => (typeof value === 'string'
  ? value.replace(/\r\n?/g, '\n').replace(CONTROL, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max)
  : '');
const cleanPhoto = (value: unknown) => (typeof value === 'string' && value.length <= 1000 && (/^https:\/\/[^\s"'<>]+$/i.test(value) || /^\/uploads\/[\w./-]+$/.test(value)) ? value : '');
const LINK = /(https?:\/\/|www\.|\.(com|net|org|io|app|me|ly)\b)/i;
const RESERVED = /\b(e-?chat|eworld)\b/i;

/** Why a channel name can't be used ('' = fine). Team accounts may use Echat / EWORLD. */
export function nameProblem(name: string, isTeam: boolean): string {
  if (name.length < MIN_NAME) return `Give the channel a name (at least ${MIN_NAME} letters).`;
  if (LINK.test(name)) return 'Channel names can\'t contain links.';
  if (!isTeam && RESERVED.test(name)) return 'Only the Echat team can use "Echat" or "EWORLD" in a channel name.';
  return '';
}

/** Photos, videos and documents the app uploaded: https or /uploads/ links only. null = not valid. */
export function cleanMedia(raw: unknown): ChannelMedia[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_MEDIA) return null;
  const out: ChannelMedia[] = [];
  for (const value of raw) {
    if (!value || typeof value !== 'object') return null;
    const { url, kind, name, mimeType, size } = value as Record<string, unknown>;
    if (typeof url !== 'string' || url.length > 2000 || !(/^https:\/\/[^\s"'<>]+$/i.test(url) || /^\/uploads\/[\w./-]+$/.test(url))) return null;
    if (kind !== 'image' && kind !== 'video' && kind !== 'document') return null;
    if (size !== undefined && (typeof size !== 'number' || !Number.isFinite(size) || size < 0)) return null;
    const item: ChannelMedia = { url, kind };
    const cleanName = cleanLine(name, 180);
    if (kind === 'document' && !cleanName) return null;
    if (cleanName) item.name = cleanName;
    if (typeof mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(mimeType)) item.mimeType = mimeType.slice(0, 120);
    if (typeof size === 'number') item.size = Math.round(size);
    out.push(item);
  }
  return out;
}

const previewOf = (text: string, media: ChannelMedia[]) => {
  if (text) return text.replace(/\s+/g, ' ').slice(0, 120);
  const first = media[0];
  if (!first) return '';
  return first.kind === 'image' ? 'Photo' : first.kind === 'video' ? 'Video' : `Document: ${first.name || 'file'}`;
};

export type ChannelRole = 'owner' | 'admin' | null;
export const roleOf = (channel: ChannelDoc, userId: string): ChannelRole =>
  channel.ownerId === userId ? 'owner' : channel.admins.includes(userId) ? 'admin' : null;

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }

export function registerChannelRoutes(app: Express, deps: ChannelDeps) {
  const storeFor = createStoreFactory(CHANNEL_COLLECTIONS, 'echat_', 'channels');
  const col = <T extends LearnDoc>(name: ChannelCollection) => storeFor(deps.storage()).collection<T>(name);
  const channels = () => col<ChannelDoc>('channels');
  const follows = () => col<FollowDoc>('channelFollows');
  const posts = () => col<PostDoc>('channelPosts');
  const reactions = () => col<ReactionDoc>('channelReactions');
  const reports = () => col<ReportDoc>('channelReports');
  const moderation = () => col<ModerationDoc>('channelModeration');
  const statuses = () => col<ChannelStatusDoc>('channelStatuses');

  // ---------- rate limits (per person, in memory) ----------
  const hits = new Map<string, number[]>();
  const tooMany = (key: string, max: number, windowMs: number) => {
    const now = Date.now();
    if (hits.size > 50_000) for (const [k, list] of hits) if (!list.some(t => now - t < DAY)) hits.delete(k);
    const list = (hits.get(key) || []).filter(t => now - t < windowMs);
    if (list.length >= max) { hits.set(key, list); return true; }
    list.push(now); hits.set(key, list);
    return false;
  };
  const limit = (key: string, max: number, windowMs: number, message: string) => { if (tooMany(key, max, windowMs)) throw new HttpError(429, message); };

  /** Every route: signed in, errors turned into simple messages. */
  const route = (handler: (req: Request, res: Response, user: User) => Promise<unknown>) => async (req: Request, res: Response) => {
    const user = deps.getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Please log in again.' });
    try { await handler(req, res, user); }
    catch (error) {
      if (res.headersSent) return;
      if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
      if (error instanceof LearningStorageError) return res.status(503).json({ error: 'Channels are not available right now. Please try again in a moment.' });
      console.error('[Channels]', error instanceof Error ? error.message : error);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  };
  const team = (user: User) => deps.isAdminUser(user);

  /** A channel this person may see (blocked owners and deleted channels look like "not found"). */
  const visibleChannel = async (rawId: unknown, user: User): Promise<ChannelDoc> => {
    const id = String(rawId || '');
    const channel = ID_PATTERN.test(id) ? await channels().get(id) : null;
    if (!channel || channel.status === 'deleted') throw new HttpError(404, 'Channel not found');
    if (!roleOf(channel, user.id) && !team(user) && db.isBlockedBetween(user.id, channel.ownerId)) throw new HttpError(404, 'Channel not found');
    return channel;
  };
  const followOf = (channelId: string, userId: string) => follows().get(`f_${channelId}_${userId}`);
  const needRole = (channel: ChannelDoc, user: User, roles: ChannelRole[], message: string) => {
    if (!roles.includes(roleOf(channel, user.id))) throw new HttpError(403, message);
  };
  const needActive = (channel: ChannelDoc) => {
    if (channel.status === 'suspended') throw new HttpError(423, 'This channel was suspended by Echat for breaking the rules.');
  };

  const person = (id: string) => { const u = db.getUserById(id); return { id, name: u?.name || 'Echat user', avatar: realAvatar(u?.avatar) }; };
  const unreadFor = async (channel: ChannelDoc, follow: FollowDoc | null) => {
    if (!follow || channel.status !== 'active' || channel.lastPostAt <= follow.lastSeenAt) return 0;
    return posts().count({ channelId: channel.id, state: 'live' }, { field: 'createdAt', gt: follow.lastSeenAt });
  };
  /** The channel as this person sees it. Owners and admins also get the admin list. */
  const present = async (channel: ChannelDoc, user: User, follow?: FollowDoc | null) => {
    const myFollow = follow === undefined ? await followOf(channel.id, user.id) : follow;
    const role = roleOf(channel, user.id);
    return {
      id: channel.id, name: channel.name, description: channel.description, photo: channel.photo,
      followerCount: channel.followerCount, postCount: channel.postCount,
      lastPostAt: channel.lastPostAt, lastPostPreview: channel.status === 'active' ? channel.lastPostPreview : '',
      createdAt: channel.createdAt, status: channel.status === 'suspended' ? 'suspended' : 'active',
      role, following: Boolean(myFollow), notify: myFollow?.notify || 'all',
      unread: await unreadFor(channel, myFollow || null),
      ...(role ? { owner: person(channel.ownerId), admins: channel.admins.map(person) } : {})
    };
  };
  const presentPost = (post: PostDoc, myReaction: string | null, role: ChannelRole) => ({
    id: post.id, channelId: post.channelId, text: post.text, media: post.media,
    reactions: Object.fromEntries(Object.entries(post.reactions || {}).filter(([, n]) => n > 0)),
    myReaction, createdAt: post.createdAt, ...(post.editedAt ? { editedAt: post.editedAt } : {}),
    // Followers don't see which admin wrote an update; the owner and admins do.
    ...(role ? { author: person(post.authorId), canEdit: false } : {})
  });
  const withRights = (out: ReturnType<typeof presentPost>, post: PostDoc, channel: ChannelDoc, user: User) => {
    const role = roleOf(channel, user.id);
    if (!role) return out;
    return { ...out, canEdit: post.authorId === user.id, canDelete: post.authorId === user.id || role === 'owner' };
  };

  const recountFollowers = async (channel: ChannelDoc) => {
    const followerCount = await follows().count({ channelId: channel.id });
    return channels().update(channel.id, { followerCount });
  };
  /** After a post is added / removed: count, newest time and preview. */
  const refreshLastPost = async (channelId: string) => {
    const [latest] = await posts().find({ channelId, state: 'live' }, { sort: { field: 'createdAt', direction: -1 }, limit: 1 });
    const postCount = await posts().count({ channelId, state: 'live' });
    return channels().update(channelId, { postCount, lastPostAt: latest?.createdAt || 0, lastPostPreview: latest ? previewOf(latest.text, latest.media) : '' });
  };
  /** Live update to every follower (and owner / admins) of a channel. */
  const tellFollowers = async (channel: ChannelDoc, data: Record<string, unknown>) => {
    const list = await follows().find({ channelId: channel.id });
    const ids = new Set([...list.map(f => f.userId), channel.ownerId, ...channel.admins]);
    for (const id of ids) deps.sendToUser(id, { ...data, channelId: channel.id });
    return list;
  };

  // ---------- my channels, discover / search ----------
  app.get('/api/channels/mine', route(async (_req, res, user) => {
    const list = await follows().find({ userId: user.id }, { sort: { field: 'createdAt', direction: -1 }, limit: MAX_FOLLOWING });
    const found = await Promise.all(list.map(async f => ({ follow: f, channel: await channels().get(f.channelId) })));
    const owned = await channels().find({ ownerId: user.id, status: 'active' }, { limit: MAX_OWNED * 2 });
    const suspendedOwned = await channels().find({ ownerId: user.id, status: 'suspended' }, { limit: MAX_OWNED * 2 });
    const seen = new Set<string>();
    const out = [];
    for (const { follow, channel } of found) {
      if (!channel || channel.status === 'deleted' || seen.has(channel.id)) continue;
      if (!roleOf(channel, user.id) && db.isBlockedBetween(user.id, channel.ownerId)) continue;
      seen.add(channel.id);
      out.push(await present(channel, user, follow));
    }
    for (const channel of [...owned, ...suspendedOwned]) if (!seen.has(channel.id)) { seen.add(channel.id); out.push(await present(channel, user, null)); }
    out.sort((a, b) => (b.lastPostAt || b.createdAt) - (a.lastPostAt || a.createdAt));
    res.json({ channels: out });
  }));

  app.get('/api/channels/discover', route(async (req, res, user) => {
    const q = cleanLine(req.query.q, 60).toLowerCase();
    const list = await channels().find({ status: 'active' }, {
      sort: { field: 'followerCount', direction: -1 }, limit: q ? 60 : 40,
      ...(q ? { contains: { field: 'nameLower', text: q } } : {})
    });
    const out = [];
    for (const channel of list) {
      if (!roleOf(channel, user.id) && db.isBlockedBetween(user.id, channel.ownerId)) continue;
      out.push(await present(channel, user));
      if (out.length >= 30) break;
    }
    res.json({ channels: out });
  }));

  // ---------- channel statuses (24 hours, separate from personal statuses) ----------
  const presentStatus = (status: ChannelStatusDoc, role: ChannelRole, userId: string) => ({
    id: status.id, channelId: status.channelId, kind: status.kind, text: status.text, background: status.background,
    media: status.media, createdAt: status.createdAt, expiresAt: status.expiresAt,
    ...(role ? { canDelete: status.authorId === userId || role === 'owner' } : {})
  });
  /**
   * Active channel statuses for me: channels I follow, own or help run (suspended, deleted and blocked channels
   * are left out). One query for every live status (only the last 24 hours exist), then my channels only.
   */
  app.get('/api/channels/statuses', route(async (_req, res, user) => {
    const now = Date.now();
    const live = await statuses().find({ state: 'live' }, { range: { field: 'expiresAt', gt: now }, sort: { field: 'createdAt', direction: 1 }, limit: 2000 });
    if (!live.length) return res.json({ channels: [] });
    const byChannel = new Map<string, ChannelStatusDoc[]>();
    for (const status of live) byChannel.set(status.channelId, [...(byChannel.get(status.channelId) || []), status]);
    const out = [];
    for (const [channelId, list] of byChannel) {
      const channel = await channels().get(channelId);
      if (!channel || channel.status !== 'active') continue;
      const role = roleOf(channel, user.id);
      if (!role) {
        if (db.isBlockedBetween(user.id, channel.ownerId)) continue;
        if (!(await followOf(channel.id, user.id))) continue;
      }
      out.push({
        channel: { id: channel.id, name: channel.name, photo: channel.photo, role },
        statuses: list.slice(-30).map(status => presentStatus(status, role, user.id))
      });
    }
    // Newest status first, like the people list.
    out.sort((a, b) => b.statuses[b.statuses.length - 1].createdAt - a.statuses[a.statuses.length - 1].createdAt);
    res.json({ channels: out });
  }));

  app.post('/api/channels/:id/statuses', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner', 'admin'], 'Only the channel owner and admins can add a channel status.');
    needActive(channel);
    const input = cleanChannelStatus(req.body);
    if (typeof input === 'string') throw new HttpError(400, input);
    const clientId = typeof req.body?.clientId === 'string' && CLIENT_ID.test(req.body.clientId) ? req.body.clientId : '';
    const id = clientId ? `cs_${crypto.createHash('sha256').update(`${channel.id}:${user.id}:${clientId}`).digest('hex').slice(0, 24)}` : newId('cs');
    const role = roleOf(channel, user.id);
    if (clientId) {
      const existing = await statuses().get(id);
      if (existing) return res.status(200).json({ status: presentStatus(existing, role, user.id) });
    }
    limit(`status:${channel.id}`, 30, DAY, 'This channel shared 30 statuses today. Please try again tomorrow.');
    limit(`statusburst:${user.id}`, 10, 60_000, 'You are sharing very fast. Please wait a minute.');
    const now = Date.now();
    const status: ChannelStatusDoc = { id, createdAt: now, updatedAt: now, channelId: channel.id, authorId: user.id, ...input, expiresAt: now + CHANNEL_STATUS_HOURS * HOUR, state: 'live' };
    try { await statuses().insert(status); }
    catch (error) {
      if (!(error instanceof LearningConflictError)) throw error;
      return res.status(200).json({ status: presentStatus((await statuses().get(id))!, role, user.id) });
    }
    res.status(201).json({ status: presentStatus(status, role, user.id) });
    void tellFollowers(channel, { type: 'channel_status' }).catch(error => console.warn('[Channels] status notify failed:', error instanceof Error ? error.message : error));
  }));

  app.delete('/api/channels/:id/statuses/:statusId', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner', 'admin'], 'Only the channel owner and admins can delete channel statuses.');
    const statusId = String(req.params.statusId || '');
    const status = ID_PATTERN.test(statusId) ? await statuses().get(statusId) : null;
    if (!status || status.channelId !== channel.id || status.state !== 'live') throw new HttpError(404, 'Status not found');
    if (status.authorId !== user.id && roleOf(channel, user.id) !== 'owner') throw new HttpError(403, 'Only the owner can delete statuses shared by other admins.');
    await statuses().update(status.id, { state: 'deleted', deletedAt: Date.now() });
    res.json({ ok: true });
    void tellFollowers(channel, { type: 'channel_status' }).catch(() => {});
  }));

  // ---------- create, open, edit, delete ----------
  app.post('/api/channels', route(async (req, res, user) => {
    const name = cleanLine(req.body?.name, MAX_NAME);
    const problem = nameProblem(name, team(user));
    if (problem) throw new HttpError(400, problem);
    const description = cleanBlock(req.body?.description, MAX_DESCRIPTION);
    const photo = cleanPhoto(req.body?.photo);
    if (req.body?.photo && !photo) throw new HttpError(400, 'That photo can\'t be used. Please upload it again.');
    if (await channels().count({ ownerId: user.id, status: 'active' }) >= MAX_OWNED) throw new HttpError(400, `You can own up to ${MAX_OWNED} channels.`);
    limit(`create:${user.id}`, 3, DAY, 'You made 3 channels today. Please try again tomorrow.');
    const now = Date.now();
    const channel: ChannelDoc = {
      id: newId('ch'), createdAt: now, updatedAt: now, name, nameLower: name.toLowerCase(), description, photo,
      ownerId: user.id, admins: [], status: 'active', followerCount: 1, postCount: 0, lastPostAt: 0, lastPostPreview: ''
    };
    await channels().insert(channel);
    // The owner follows their own channel (and can't unfollow it).
    const follow: FollowDoc = { id: `f_${channel.id}_${user.id}`, createdAt: now, updatedAt: now, channelId: channel.id, userId: user.id, notify: 'all', lastSeenAt: now };
    await follows().insert(follow);
    res.status(201).json({ channel: await present(channel, user, follow) });
  }));

  app.get('/api/channels/:id', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    res.json({ channel: await present(channel, user) });
  }));

  app.patch('/api/channels/:id', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner', 'admin'], 'Only the channel owner and admins can change channel info.');
    needActive(channel);
    const changes: Partial<ChannelDoc> = {};
    if (req.body?.name !== undefined) {
      const name = cleanLine(req.body.name, MAX_NAME);
      const problem = nameProblem(name, team(user));
      if (problem) throw new HttpError(400, problem);
      changes.name = name; changes.nameLower = name.toLowerCase();
    }
    if (req.body?.description !== undefined) changes.description = cleanBlock(req.body.description, MAX_DESCRIPTION);
    if (req.body?.photo !== undefined) {
      const photo = cleanPhoto(req.body.photo);
      if (req.body.photo && !photo) throw new HttpError(400, 'That photo can\'t be used. Please upload it again.');
      changes.photo = photo;
    }
    if (!Object.keys(changes).length) throw new HttpError(400, 'Nothing to change.');
    limit(`edit:${channel.id}`, 30, HOUR, 'Too many changes. Please wait a little.');
    const fresh = (await channels().update(channel.id, changes))!;
    void tellFollowers(fresh, { type: 'channel_updated' }).catch(() => {});
    res.json({ channel: await present(fresh, user) });
  }));

  app.delete('/api/channels/:id', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    if (roleOf(channel, user.id) !== 'owner' && !team(user)) throw new HttpError(403, 'Only the channel owner can delete the channel.');
    await channels().update(channel.id, { status: 'deleted', deletedAt: Date.now() });
    void tellFollowers(channel, { type: 'channel_deleted' }).catch(() => {});
    res.json({ ok: true });
  }));

  // ---------- follow, notifications, seen ----------
  app.post('/api/channels/:id/follow', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needActive(channel);
    limit(`follow:${user.id}`, 60, HOUR, 'Too many follows. Please wait a little.');
    if (!(await followOf(channel.id, user.id))) {
      if (await follows().count({ userId: user.id }) >= MAX_FOLLOWING) throw new HttpError(400, `You can follow up to ${MAX_FOLLOWING} channels.`);
      const now = Date.now();
      try { await follows().insert({ id: `f_${channel.id}_${user.id}`, createdAt: now, updatedAt: now, channelId: channel.id, userId: user.id, notify: 'all', lastSeenAt: now }); }
      catch (error) { if (!(error instanceof LearningConflictError)) throw error; }
    }
    const fresh = (await recountFollowers(channel))!;
    res.json({ channel: await present(fresh, user) });
  }));

  app.delete('/api/channels/:id/follow', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    if (roleOf(channel, user.id) === 'owner') throw new HttpError(400, 'You own this channel, so you always follow it.');
    await follows().remove(`f_${channel.id}_${user.id}`);
    const fresh = (await recountFollowers(channel))!;
    res.json({ channel: await present(fresh, user, null) });
  }));

  app.patch('/api/channels/:id/notifications', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    const notify = req.body?.notify;
    if (notify !== 'all' && notify !== 'muted') throw new HttpError(400, 'Choose "all" or "muted".');
    const follow = await followOf(channel.id, user.id);
    if (!follow) throw new HttpError(400, 'Follow the channel first.');
    const fresh = await follows().update(follow.id, { notify });
    res.json({ channel: await present(channel, user, fresh) });
  }));

  app.post('/api/channels/:id/seen', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    const follow = await followOf(channel.id, user.id);
    if (follow) await follows().update(follow.id, { lastSeenAt: Date.now() });
    res.json({ ok: true });
  }));

  // ---------- updates (posts) ----------
  app.get('/api/channels/:id/posts', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    const role = roleOf(channel, user.id);
    if (channel.status === 'suspended' && !role && !team(user)) return res.json({ posts: [], hasMore: false, suspended: true });
    const before = Number(req.query.before) || 0;
    const page = await posts().find({ channelId: channel.id, state: 'live' }, {
      sort: { field: 'createdAt', direction: -1 }, limit: PAGE + 1, ...(before > 0 ? { range: { field: 'createdAt', lt: before } } : {})
    });
    const list = page.slice(0, PAGE);
    const mine = new Map<string, string>();
    if (list.length) {
      const mineList = await reactions().find({ channelId: channel.id, userId: user.id }, { range: { field: 'postCreatedAt', gt: list[list.length - 1].createdAt - 1, lt: list[0].createdAt + 1 } });
      for (const r of mineList) mine.set(r.postId, r.emoji);
    }
    res.json({
      posts: list.map(post => withRights(presentPost(post, mine.get(post.id) || null, role), post, channel, user)),
      hasMore: page.length > PAGE, ...(channel.status === 'suspended' ? { suspended: true } : {})
    });
  }));

  app.post('/api/channels/:id/posts', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner', 'admin'], 'Only the channel owner and admins can post updates.');
    needActive(channel);
    const text = cleanBlock(req.body?.text, MAX_POST);
    const media = cleanMedia(req.body?.media);
    if (!media) throw new HttpError(400, 'One of the files can\'t be used. Please upload it again.');
    if (!text && !media.length) throw new HttpError(400, 'Write something or add a photo, video or document.');
    const clientId = typeof req.body?.clientId === 'string' && CLIENT_ID.test(req.body.clientId) ? req.body.clientId : '';
    const id = clientId ? `cp_${crypto.createHash('sha256').update(`${channel.id}:${user.id}:${clientId}`).digest('hex').slice(0, 24)}` : newId('cp');
    if (clientId) {
      const existing = await posts().get(id);
      if (existing) return res.status(200).json({ post: withRights(presentPost(existing, null, roleOf(channel, user.id)), existing, channel, user) });
    }
    limit(`post:${channel.id}`, 50, DAY, 'This channel posted 50 updates today. Please try again tomorrow.');
    limit(`postburst:${user.id}`, 20, 60_000, 'You are posting very fast. Please wait a minute.');
    if (text) {
      const recent = await posts().find({ channelId: channel.id, state: 'live' }, { sort: { field: 'createdAt', direction: -1 }, limit: 3 });
      if (recent.some(p => p.text === text && Date.now() - p.createdAt < 10 * 60_000)) throw new HttpError(409, 'You just posted this update.');
    }
    const now = Date.now();
    const post: PostDoc = { id, createdAt: now, updatedAt: now, channelId: channel.id, authorId: user.id, text, media, reactions: {}, state: 'live' };
    try { await posts().insert(post); }
    catch (error) {
      if (!(error instanceof LearningConflictError)) throw error;
      const existing = (await posts().get(id))!;
      return res.status(200).json({ post: withRights(presentPost(existing, null, roleOf(channel, user.id)), existing, channel, user) });
    }
    const fresh = (await refreshLastPost(channel.id))!;
    res.status(201).json({ post: withRights(presentPost(post, null, roleOf(channel, user.id)), post, channel, user) });
    // Live to everyone following; a phone notification to followers who didn't mute it.
    void (async () => {
      const list = await tellFollowers(fresh, { type: 'channel_post', post: presentPost(post, null, null) });
      const toPush = list.filter(f => f.notify === 'all' && f.userId !== user.id && !db.isBlockedBetween(f.userId, fresh.ownerId)).map(f => f.userId);
      if (toPush.length) deps.pushTo(toPush, {
        kind: 'channel', title: fresh.name, body: previewOf(text, media) || 'New update',
        url: `/chat?tab=updates&channel=${encodeURIComponent(fresh.id)}`, tag: `channel-${fresh.id}`,
        ...(/^https:\/\//.test(fresh.photo) ? { icon: fresh.photo } : {})
      });
    })().catch(error => console.warn('[Channels] notify failed:', error instanceof Error ? error.message : error));
  }));

  const postOf = async (channel: ChannelDoc, rawId: unknown) => {
    const id = String(rawId || '');
    const post = ID_PATTERN.test(id) ? await posts().get(id) : null;
    if (!post || post.channelId !== channel.id || post.state !== 'live') throw new HttpError(404, 'Update not found');
    return post;
  };

  app.patch('/api/channels/:id/posts/:postId', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner', 'admin'], 'Only the channel owner and admins can edit updates.');
    needActive(channel);
    const post = await postOf(channel, req.params.postId);
    if (post.authorId !== user.id) throw new HttpError(403, 'You can only edit updates you posted.');
    const text = cleanBlock(req.body?.text, MAX_POST);
    if (!text && !post.media.length) throw new HttpError(400, 'An update can\'t be empty.');
    if (text === post.text) throw new HttpError(400, 'Nothing changed.');
    const fresh = (await posts().update(post.id, { text, editedAt: Date.now() }))!;
    await refreshLastPost(channel.id);
    void tellFollowers(channel, { type: 'channel_post_updated', post: presentPost(fresh, null, null) }).catch(() => {});
    res.json({ post: withRights(presentPost(fresh, null, roleOf(channel, user.id)), fresh, channel, user) });
  }));

  app.delete('/api/channels/:id/posts/:postId', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner', 'admin'], 'Only the channel owner and admins can delete updates.');
    const post = await postOf(channel, req.params.postId);
    if (post.authorId !== user.id && roleOf(channel, user.id) !== 'owner') throw new HttpError(403, 'Only the owner can delete updates posted by other admins.');
    // Deleted for everyone: the words and files are cleared, only the record that it existed stays.
    await posts().update(post.id, { state: 'deleted', deletedAt: Date.now(), text: '', media: [] });
    await refreshLastPost(channel.id);
    void tellFollowers(channel, { type: 'channel_post_deleted', postId: post.id }).catch(() => {});
    res.json({ ok: true });
  }));

  app.post('/api/channels/:id/posts/:postId/react', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needActive(channel);
    const post = await postOf(channel, req.params.postId);
    const emoji = req.body?.emoji ?? null;
    if (emoji !== null && !(CHANNEL_REACTIONS as readonly string[]).includes(emoji)) throw new HttpError(400, 'Choose one of the reactions.');
    if (!roleOf(channel, user.id) && !(await followOf(channel.id, user.id))) throw new HttpError(403, 'Follow the channel to react.');
    limit(`react:${user.id}`, 120, 60_000, 'Too many reactions. Please wait a little.');
    const id = `r_${post.id}_${user.id}`;
    const existing = await reactions().get(id);
    let mine: string | null = null;
    if (emoji === null || existing?.emoji === emoji) { if (existing) await reactions().remove(id); }
    else if (existing) { await reactions().update(id, { emoji }); mine = emoji; }
    else {
      const now = Date.now();
      try { await reactions().insert({ id, createdAt: now, updatedAt: now, postId: post.id, channelId: channel.id, userId: user.id, emoji, postCreatedAt: post.createdAt }); }
      catch (error) { if (!(error instanceof LearningConflictError)) throw error; await reactions().update(id, { emoji }); }
      mine = emoji;
    }
    const counts: Record<string, number> = {};
    for (const e of CHANNEL_REACTIONS) { const n = await reactions().count({ postId: post.id, emoji: e }); if (n) counts[e] = n; }
    await posts().update(post.id, { reactions: counts });
    void tellFollowers(channel, { type: 'channel_post_reactions', postId: post.id, reactions: counts }).catch(() => {});
    res.json({ reactions: counts, myReaction: mine });
  }));

  // ---------- admins ----------
  app.post('/api/channels/:id/admins', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner'], 'Only the channel owner can add admins.');
    needActive(channel);
    const targetId = String(req.body?.userId || '');
    const target = ID_PATTERN.test(targetId) ? db.getUserById(targetId) : undefined;
    if (!target || target.isBlocked) throw new HttpError(404, 'Person not found');
    if (target.id === user.id) throw new HttpError(400, 'You already own this channel.');
    if (channel.admins.includes(target.id)) throw new HttpError(400, 'They are already an admin.');
    if (channel.admins.length >= MAX_ADMINS) throw new HttpError(400, `A channel can have up to ${MAX_ADMINS} admins.`);
    if (db.isBlockedBetween(user.id, target.id)) throw new HttpError(400, 'You can\'t add this person.');
    if (!(await followOf(channel.id, target.id))) throw new HttpError(400, 'They need to follow the channel before you can make them an admin.');
    const fresh = (await channels().update(channel.id, { admins: [...channel.admins, target.id] }))!;
    deps.sendToUser(target.id, { type: 'channel_updated', channelId: channel.id });
    res.json({ channel: await present(fresh, user) });
  }));

  /** Owner only: find a follower by name (to make them an admin). Other people never see who follows. */
  app.get('/api/channels/:id/followers', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner'], 'Only the channel owner can see followers.');
    const q = cleanLine(req.query.q, 60).toLowerCase();
    const list = await follows().find({ channelId: channel.id }, { sort: { field: 'createdAt', direction: -1 }, limit: 5000 });
    const people = [];
    for (const f of list) {
      if (f.userId === channel.ownerId || channel.admins.includes(f.userId)) continue;
      const u = db.getUserById(f.userId);
      if (!u || u.isBlocked || db.isBlockedBetween(user.id, u.id)) continue;
      if (q && !String(u.name || '').toLowerCase().includes(q)) continue;
      people.push(person(u.id));
      if (people.length >= 30) break;
    }
    res.json({ people });
  }));

  /**
   * Channel insights (owner and admins): followers now and new in the last 7 / 30 days, updates posted, and
   * reactions in the last 7 days. Counted from the channel's own records (nothing extra is stored).
   */
  app.get('/api/channels/:id/insights', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    needRole(channel, user, ['owner', 'admin'], 'Only the channel owner and admins can see insights.');
    const now = Date.now();
    const week = now - 7 * 86_400_000;
    const month = now - 30 * 86_400_000;
    const [newFollowers7, newFollowers30, updates7, reactions7] = await Promise.all([
      follows().count({ channelId: channel.id }, { field: 'createdAt', gt: week }),
      follows().count({ channelId: channel.id }, { field: 'createdAt', gt: month }),
      posts().count({ channelId: channel.id, state: 'live' }, { field: 'createdAt', gt: week }),
      reactions().count({ channelId: channel.id }, { field: 'createdAt', gt: week })
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ followers: channel.followerCount, newFollowers7, newFollowers30, updates: channel.postCount, updates7, reactions7 });
  }));

  app.delete('/api/channels/:id/admins/:userId', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    const targetId = String(req.params.userId || '');
    const self = targetId === user.id;
    if (!self) needRole(channel, user, ['owner'], 'Only the channel owner can remove admins.');
    if (!channel.admins.includes(targetId)) throw new HttpError(400, 'They are not an admin.');
    const fresh = (await channels().update(channel.id, { admins: channel.admins.filter(id => id !== targetId) }))!;
    deps.sendToUser(targetId, { type: 'channel_updated', channelId: channel.id });
    res.json({ channel: await present(fresh, user) });
  }));

  // ---------- reports and moderation ----------
  // A person has at most one open report per channel / update: reporting again while it is open changes nothing.
  // After the team handled it, a new report about the same thing is a new record (history is never overwritten).
  app.post('/api/channels/:id/report', route(async (req, res, user) => {
    const channel = await visibleChannel(req.params.id, user);
    if (roleOf(channel, user.id)) throw new HttpError(400, 'You can\'t report your own channel.');
    const reason = String(req.body?.reason || '');
    if (!(REPORT_REASONS as readonly string[]).includes(reason)) throw new HttpError(400, 'Choose why you are reporting this.');
    const note = cleanBlock(req.body?.note, 500);
    const postId = req.body?.postId ? String(req.body.postId) : '';
    const post = postId ? await postOf(channel, postId) : null;
    if (await reports().findOne({ channelId: channel.id, postId: post?.id || '', reporterId: user.id, status: 'open' })) return res.json({ ok: true, already: true });
    limit(`report:${user.id}`, 10, HOUR, 'You sent many reports this hour. Please wait a little.');
    const now = Date.now();
    const snapshot = post ? `${post.text}${post.media.length ? ` [${post.media.map(m => m.kind).join(', ')}]` : ''}`.slice(0, 1000) : `${channel.name} — ${channel.description}`.slice(0, 1000);
    const base = `rep_${channel.id}_${post?.id || 'c'}_${user.id}`;
    const report: ReportDoc = { id: base, createdAt: now, updatedAt: now, channelId: channel.id, postId: post?.id || '', reporterId: user.id, reason, note, snapshot, status: 'open' };
    try { await reports().insert(report); }
    catch (error) {
      if (!(error instanceof LearningConflictError)) throw error;
      // The first report was handled already: this is a new one.
      try { await reports().insert({ ...report, id: `${base}_${now.toString(36)}` }); }
      catch (again) { if (again instanceof LearningConflictError) return res.json({ ok: true, already: true }); throw again; }
    }
    deps.notifyTeam(user, `Channel report (${reason}) · ${channel.name}${post ? ' · an update' : ''}${note ? ` · ${note}` : ''}`.slice(0, 700), channel.id);
    res.status(201).json({ ok: true });
  }));

  const requireTeam = (user: User) => { if (!team(user)) throw new HttpError(403, 'Only the Echat team can do this.'); };
  const REASON_LABELS: Record<string, string> = { spam: 'spam', scam: 'a scam', violence: 'violence', hate: 'hate speech', nudity: 'nudity', false_information: 'false information', impersonation: 'impersonation', other: 'breaking the rules' };

  /** Write one line of moderation history. */
  const logAction = async (admin: User, action: ModerationDoc['action'], channelId: string, postId: string, reportId: string, note: string) => {
    const now = Date.now();
    await moderation().insert({ id: newId('mod'), createdAt: now, updatedAt: now, adminId: admin.id, action, channelId, postId, reportId, note });
  };
  /**
   * Mark reports handled, and tell each reporter "reviewed" exactly once (never what was decided).
   */
  const closeReports = async (list: ReportDoc[], admin: User, outcome: ReportDoc['outcome'], channel: ChannelDoc | null) => {
    const now = Date.now();
    for (const report of list) {
      await reports().update(report.id, { status: 'closed', closedBy: admin.id, outcome, handledAt: now, ...(report.reporterNotifiedAt ? {} : { reporterNotifiedAt: now }) });
      if (!report.reporterNotifiedAt) {
        deps.notifyPerson(report.reporterId, admin.id, `Thanks for your report${channel ? ` about "${channel.name}"` : ''}. The Echat team has reviewed it.`, '/chat?tab=updates');
      }
    }
  };
  const reportById = async (raw: unknown) => {
    const id = String(raw || '');
    const report = /^[\w-]{1,200}$/.test(id) ? await reports().get(id) : null;
    if (!report) throw new HttpError(404, 'Report not found');
    return report;
  };
  /** A report as the team sees it: channel, owner, reporter, what was reported, decision and history. */
  const presentReport = async (r: ReportDoc, cache: Map<string, ChannelDoc | null>) => {
    if (!cache.has(r.channelId)) cache.set(r.channelId, await channels().get(r.channelId));
    const channel = cache.get(r.channelId) || null;
    const post = r.postId ? await posts().get(r.postId) : null;
    const history = await moderation().find({ reportId: r.id }, { sort: { field: 'createdAt', direction: -1 }, limit: 20 });
    return {
      id: r.id, channelId: r.channelId, createdAt: r.createdAt, reason: r.reason, note: r.note, snapshot: r.snapshot,
      kind: r.postId ? 'post' : 'channel', postId: r.postId,
      postState: r.postId ? (post?.state || 'deleted') : null,
      status: r.status === 'open' ? 'new' : 'handled', outcome: r.outcome || (r.status === 'closed' ? 'closed' : null),
      handledAt: r.handledAt || null, handledBy: r.closedBy ? person(r.closedBy) : null,
      reporter: person(r.reporterId),
      channel: {
        id: r.channelId, name: channel?.name || 'Removed channel', photo: channel?.photo || '',
        status: channel?.status || 'deleted', owner: channel ? person(channel.ownerId) : null,
        followerCount: channel?.followerCount || 0, warnings: channel?.warnings || 0
      },
      history: history.map(h => ({ id: h.id, action: h.action, note: h.note, at: h.createdAt, admin: person(h.adminId) }))
    };
  };

  // Reports for the team, newest first. ?filter=all | new | handled (default new; old ?status=open|closed still works).
  app.get('/api/admin/channels/reports', route(async (req, res, user) => {
    requireTeam(user);
    const wanted = String(req.query.filter || (req.query.status === 'closed' ? 'handled' : 'new'));
    const filter = wanted === 'new' ? { status: 'open' } : wanted === 'handled' ? { status: 'closed' } : {};
    const list = await reports().find(filter, { sort: { field: 'createdAt', direction: -1 }, limit: 200 });
    const cache = new Map<string, ChannelDoc | null>();
    const out = [];
    for (const r of list) out.push(await presentReport(r, cache));
    res.json({ reports: out, counts: { new: await reports().count({ status: 'open' }), handled: await reports().count({ status: 'closed' }) } });
  }));

  // The badge: how many reports wait for the team.
  app.get('/api/admin/channels/reports/count', route(async (_req, res, user) => {
    requireTeam(user);
    res.json({ new: await reports().count({ status: 'open' }) });
  }));

  // One decision on a report: { action: dismiss | delete_post | warn | suspend | remove, note? }
  app.post('/api/admin/channels/reports/:reportId/action', route(async (req, res, user) => {
    requireTeam(user);
    const report = await reportById(req.params.reportId);
    const action = String(req.body?.action || '') as ModerationAction;
    if (!(MODERATION_ACTIONS as readonly string[]).includes(action)) throw new HttpError(400, 'Choose an action.');
    const note = cleanBlock(req.body?.note, 500);
    limit(`moderate:${user.id}`, 120, HOUR, 'Too many moderation actions. Please wait a little.');
    const channel = await channels().get(report.channelId);
    const label = REASON_LABELS[report.reason] || 'breaking the rules';
    const channelLink = channel ? `/chat?tab=updates&channel=${encodeURIComponent(channel.id)}` : '/chat?tab=updates';

    if (action === 'dismiss') {
      if (report.status === 'closed') throw new HttpError(400, 'This report was already handled.');
      await logAction(user, 'dismiss', report.channelId, report.postId, report.id, note);
      await closeReports([report], user, 'dismiss', channel);
    } else {
      if (!channel || channel.status === 'deleted') throw new HttpError(400, 'This channel was already removed.');
      if (action === 'delete_post') {
        if (!report.postId) throw new HttpError(400, 'This report is about the channel, not an update.');
        const post = await posts().get(report.postId);
        if (!post || post.channelId !== channel.id || post.state === 'deleted') throw new HttpError(400, 'This update was already deleted.');
        // Deleted for everyone (the report keeps a copy of what it said, for the record).
        await posts().update(post.id, { state: 'deleted', deletedAt: Date.now(), text: '', media: [] });
        await refreshLastPost(channel.id);
        void tellFollowers(channel, { type: 'channel_post_deleted', postId: post.id }).catch(() => {});
        deps.notifyPerson(channel.ownerId, user.id, `The Echat team removed an update from your channel "${channel.name}" because it broke the Echat Chat rules (${label}).`, channelLink);
        await logAction(user, 'delete_post', channel.id, post.id, report.id, note);
        // Every open report about this update is answered by this decision.
        const same = await reports().find({ postId: post.id, status: 'open' });
        await closeReports(same.some(r => r.id === report.id) ? same : [report, ...same], user, 'delete_post', channel);
      } else if (action === 'warn') {
        const warnings = (channel.warnings || 0) + 1;
        await channels().update(channel.id, { warnings });
        deps.notifyPerson(channel.ownerId, user.id, `Official warning from the Echat team: your channel "${channel.name}" was reported for ${label}${report.postId ? ' in an update' : ''}. Please follow the Echat Chat rules, or the channel may be suspended.${note ? ` Note from the team: ${note}` : ''}`.slice(0, 700), channelLink);
        await logAction(user, 'warn', channel.id, report.postId, report.id, note);
        await closeReports([report], user, 'warn', channel);
      } else if (action === 'suspend') {
        if (channel.status === 'suspended') throw new HttpError(400, 'This channel is already suspended.');
        const fresh = (await channels().update(channel.id, { status: 'suspended', suspendedReason: note || label }))!;
        void tellFollowers(fresh, { type: 'channel_updated' }).catch(() => {});
        deps.notifyPerson(channel.ownerId, user.id, `Your channel "${channel.name}" was suspended by the Echat team for breaking the Echat Chat rules (${label}). Followers can't see its updates while it is suspended.`, channelLink);
        await logAction(user, 'suspend', channel.id, report.postId, report.id, note);
        await closeReports(await reports().find({ channelId: channel.id, status: 'open' }).then(list => list.some(r => r.id === report.id) ? list : [report, ...list]), user, 'suspend', channel);
      } else if (action === 'remove') {
        // Removed for good: nobody can open it any more; the records stay for the moderation history.
        await channels().update(channel.id, { status: 'deleted', deletedAt: Date.now(), removedBy: user.id });
        void tellFollowers(channel, { type: 'channel_deleted' }).catch(() => {});
        deps.notifyPerson(channel.ownerId, user.id, `Your channel "${channel.name}" was removed by the Echat team for breaking the Echat Chat rules (${label}).`, '/chat?tab=updates');
        await logAction(user, 'remove', channel.id, report.postId, report.id, note);
        await closeReports(await reports().find({ channelId: channel.id, status: 'open' }).then(list => list.some(r => r.id === report.id) ? list : [report, ...list]), user, 'remove', channel);
      }
    }
    const fresh = (await reports().get(report.id))!;
    res.json({ report: await presentReport(fresh, new Map()), new: await reports().count({ status: 'open' }) });
  }));

  // Older route (kept): close a report without a decision. Same history and reporter note.
  app.post('/api/admin/channels/reports/:reportId/close', route(async (req, res, user) => {
    requireTeam(user);
    const report = await reportById(req.params.reportId);
    if (report.status === 'open') {
      await logAction(user, 'close', report.channelId, report.postId, report.id, '');
      await closeReports([report], user, 'closed', await channels().get(report.channelId));
    }
    res.json({ ok: true });
  }));

  app.post('/api/admin/channels/:id/moderate', route(async (req, res, user) => {
    requireTeam(user);
    const id = String(req.params.id || '');
    const channel = ID_PATTERN.test(id) ? await channels().get(id) : null;
    if (!channel || channel.status === 'deleted') throw new HttpError(404, 'Channel not found');
    const action = req.body?.action;
    if (action !== 'suspend' && action !== 'restore') throw new HttpError(400, 'Choose suspend or restore.');
    const fresh = (await channels().update(channel.id, action === 'suspend'
      ? { status: 'suspended', suspendedReason: cleanLine(req.body?.reason, 200) }
      : { status: 'active', suspendedReason: '' }))!;
    void tellFollowers(fresh, { type: 'channel_updated' }).catch(() => {});
    await logAction(user, action, channel.id, '', '', cleanLine(req.body?.reason, 200));
    res.json({ ok: true, status: fresh.status });
  }));

  app.post('/api/admin/channels/:id/posts/:postId/moderate', route(async (req, res, user) => {
    requireTeam(user);
    const id = String(req.params.id || '');
    const channel = ID_PATTERN.test(id) ? await channels().get(id) : null;
    if (!channel || channel.status === 'deleted') throw new HttpError(404, 'Channel not found');
    const postId = String(req.params.postId || '');
    const post = ID_PATTERN.test(postId) ? await posts().get(postId) : null;
    if (!post || post.channelId !== channel.id || post.state === 'deleted') throw new HttpError(404, 'Update not found');
    const action = req.body?.action;
    if (action !== 'hide' && action !== 'restore') throw new HttpError(400, 'Choose hide or restore.');
    // Hidden updates keep their content so the team can restore them.
    await posts().update(post.id, action === 'hide' ? { state: 'hidden', hiddenAt: Date.now() } : { state: 'live' });
    await refreshLastPost(channel.id);
    void tellFollowers(channel, action === 'hide' ? { type: 'channel_post_deleted', postId: post.id } : { type: 'channel_updated' }).catch(() => {});
    await logAction(user, action === 'hide' ? 'hide_post' : 'restore_post', channel.id, post.id, '', '');
    res.json({ ok: true });
  }));
}
