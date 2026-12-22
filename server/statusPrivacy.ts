/**
 * Echat Chat > Updates: Status privacy, close friends, resharing / forwarding statuses and sharing feed posts
 * to a status or an EWorld story.
 *
 * - The choices are saved on the account (user.statusPrivacy, private to the person: see sanitizeUser).
 * - Who may see a NEW status is worked out here, on the server, from those choices: My contacts (friends both
 *   ways, nobody blocked), My contacts except…, Only share with…, or Close friends. The list is saved on the
 *   status itself, so changing privacy later never changes statuses already shared (like WhatsApp).
 *   Firestore statuses are read only by people in that list (firestore.rules); server statuses
 *   (/api/stories) are checked on every request.
 * - Allow sharing: a status keeps the choice it was shared with. Reshare and forward go through this server,
 *   which checks the person can see the status right now and that sharing was allowed.
 * - Share to EWorld story: one status, shown in both places (no copy), so it can't loop or duplicate and it
 *   keeps exactly the same audience.
 */
import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { db } from './db.js';
import type { Post, StatusAudience, StatusPrivacy, Story, StoryPlacement, User } from './types.js';

export const MAX_STATUS_LIST = 2000;
const STORY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FORWARD_TARGETS = 5;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

export interface StatusDeps {
  getAuthUser(req: Request): User | null | undefined;
  firestore(): Firestore | null;
  /** The photo others may see on something this person shares ('' when their photo is not public). */
  shareablePhoto(user: User): string;
  /** Send a chat message as this person, through the normal send rules (blocked, who can message…). */
  sendAs(req: Request, target: { kind: 'dm' | 'group'; id: string }, body: Record<string, unknown>): Promise<{ status: number; json: unknown }>;
  /** A new server status: tell the people who may see it. */
  announce(story: Story): void;
}

export interface StatusView {
  audience: StatusAudience;
  except: string[];
  only: string[];
  closeFriends: string[];
  allowSharing: boolean;
  toEworld: boolean;
  onlyMe: boolean;
}

/** Firestore stories name people by their sign-in id (older accounts have a different one). */
export const fireId = (user: Pick<User, 'id' | 'firebaseUid'>) => user.firebaseUid || user.id;

/** My contacts: friends both ways, nobody blocked either way. */
export function contactsOf(user: User): User[] {
  const out: User[] = [];
  for (const id of new Set(user.friends || [])) {
    if (id === user.id) continue;
    const friend = db.getUserById(id);
    if (!friend || friend.isBlocked || !(friend.friends || []).includes(user.id) || db.isBlockedBetween(user.id, id)) continue;
    out.push(friend);
  }
  return out;
}

export function statusView(user: User): StatusView {
  const saved: StatusPrivacy = user.statusPrivacy || {};
  const audience: StatusAudience = saved.audience === 'except' || saved.audience === 'only' ? saved.audience : 'contacts';
  return {
    audience,
    except: Array.isArray(saved.except) ? saved.except : [],
    only: Array.isArray(saved.only) ? saved.only : [],
    closeFriends: Array.isArray(saved.closeFriends) ? saved.closeFriends : [],
    allowSharing: saved.allowSharing !== false,
    toEworld: saved.toEworld !== false,
    onlyMe: user.privacySettings?.statusVisibility === 'only_me'
  };
}

export type AudienceKind = StatusAudience | 'close_friends' | 'only_me';
/** Who may see a new status from this person (server ids, the person first). */
export function statusAudience(user: User, closeFriends: boolean): { kind: AudienceKind; people: User[] } {
  const view = statusView(user);
  if (view.onlyMe) return { kind: 'only_me', people: [user] };
  const contacts = contactsOf(user);
  if (closeFriends) {
    const chosen = new Set(view.closeFriends);
    return { kind: 'close_friends', people: [user, ...contacts.filter(person => chosen.has(person.id))] };
  }
  if (view.audience === 'except') {
    const hidden = new Set(view.except);
    return { kind: 'except', people: [user, ...contacts.filter(person => !hidden.has(person.id))] };
  }
  if (view.audience === 'only') {
    const chosen = new Set(view.only);
    return { kind: 'only', people: [user, ...contacts.filter(person => chosen.has(person.id))] };
  }
  return { kind: 'contacts', people: [user, ...contacts] };
}

/** Where a new status shows. From Echat Chat: Updates, and the EWorld story too when that switch is on. */
export function placementsFor(user: User, surface: 'chat' | 'eworld' | 'eworld_only'): StoryPlacement[] | undefined {
  if (surface === 'eworld_only') return ['eworld'];
  if (surface === 'eworld') return undefined; // EWorld stories show in Echat Chat Updates too, as before
  const view = statusView(user);
  return view.toEworld && !view.onlyMe ? ['chat', 'eworld'] : ['chat'];
}

/** Can this person see this server status now? Older statuses (no saved list) keep the old rule. */
export function canSeeServerStory(story: Story, viewer: User | null | undefined): boolean {
  if (!viewer) return false;
  if (story.authorId === viewer.id) return true;
  if (story.expiresAt <= Date.now()) return false;
  const author = db.getUserById(story.authorId);
  if (!author || db.isBlockedBetween(author.id, viewer.id)) return false;
  // Security & Privacy > Status: Only Me is the off switch: it hides every status, old ones too (as before).
  if (author.privacySettings?.statusVisibility === 'only_me') return false;
  if (Array.isArray(story.allowedViewers)) return story.allowedViewers.includes(viewer.id);
  return (author.friends || []).includes(viewer.id) && (viewer.friends || []).includes(author.id);
}

/** A status (either kind) as the server needs it to check a reshare / forward. */
interface Original {
  source: 'firestore' | 'server';
  id: string;
  ownerId: string;
  ownerName: string;
  allowSharing: boolean;
  kind: 'image' | 'video' | 'text' | 'voice';
  mediaUrl: string;
  mediaUrls: string[];
  mediaTypes: ('image' | 'video')[];
  coverUrl: string;
  text: string;
  background: string;
  audioUrl: string;
  duration: number;
  firestoreData?: Record<string, unknown>;
}

const str = (value: unknown, max = 2000) => (typeof value === 'string' ? value.slice(0, max) : '');
const httpsUrl = (value: unknown) => { const url = str(value); return /^https:\/\/[^\s]+$/i.test(url) || /^\/uploads\/[^\s]+$/.test(url) ? url : ''; };

class StatusError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Find a status this person can see right now, or throw "not available". */
async function findOriginal(deps: StatusDeps, viewer: User, source: unknown, id: unknown): Promise<Original> {
  const storyId = str(id, 200);
  if (!/^[\w-]{1,200}$/.test(storyId)) throw new StatusError(404, 'This status is no longer available.');
  if (source === 'server') {
    const story = db.getStoryById(storyId);
    if (!story || !canSeeServerStory(story, viewer) || story.expiresAt <= Date.now()) throw new StatusError(404, 'This status is no longer available.');
    const owner = db.getUserById(story.authorId);
    return {
      source: 'server', id: story.id, ownerId: story.authorId, ownerName: owner?.name || 'Echat user', allowSharing: story.allowSharing !== false,
      kind: story.type, mediaUrl: httpsUrl(story.mediaUrl), mediaUrls: [], mediaTypes: [], coverUrl: '', text: str(story.text, 2200),
      background: str(story.backgroundGradient, 300), audioUrl: '', duration: 0
    };
  }
  if (source !== 'firestore') throw new StatusError(400, 'Unknown status.');
  const firestore = deps.firestore();
  if (!firestore) throw new StatusError(503, 'Statuses are not available right now. Please try again.');
  const snapshot = await firestore.collection('stories').doc(storyId).get();
  const data = snapshot.exists ? snapshot.data() as Record<string, unknown> : null;
  const viewers = Array.isArray(data?.allowedViewers) ? data!.allowedViewers as string[] : [];
  const ownerFireId = str(data?.userId, 200);
  const owner = db.getUserById(ownerFireId) || db.getUserByFirebaseUid(ownerFireId);
  const mine = ownerFireId === fireId(viewer) || ownerFireId === viewer.id;
  if (!data || Number(data.expiresAt || 0) <= Date.now() || data.isActive === false) throw new StatusError(404, 'This status is no longer available.');
  if (!mine && (!viewers.includes(fireId(viewer)) && !viewers.includes(viewer.id))) throw new StatusError(404, 'This status is no longer available.');
  if (!mine && owner && db.isBlockedBetween(owner.id, viewer.id)) throw new StatusError(404, 'This status is no longer available.');
  const voice = data.type === 'voice' && httpsUrl(data.audioUrl);
  const mediaUrls = Array.isArray(data.mediaUrls) ? (data.mediaUrls as unknown[]).map(httpsUrl).filter(Boolean).slice(0, 10) : [];
  const mediaTypes = Array.isArray(data.mediaTypes) ? (data.mediaTypes as unknown[]).map(type => (type === 'video' ? 'video' : 'image') as 'image' | 'video').slice(0, 10) : [];
  return {
    source: 'firestore', id: storyId, ownerId: owner?.id || ownerFireId, ownerName: owner?.name || str(data.userName, 120) || 'Echat user',
    allowSharing: data.allowSharing !== false, kind: voice ? 'voice' : data.mediaType === 'video' ? 'video' : 'image',
    mediaUrl: httpsUrl(data.mediaUrl), mediaUrls, mediaTypes, coverUrl: httpsUrl(data.coverUrl), text: str(data.caption, 2200), background: str(data.backgroundColor, 20),
    audioUrl: voice ? httpsUrl(data.audioUrl) : '', duration: Number(data.duration || 0), firestoreData: data
  };
}

/** A post anyone could share: public, and the author's own Posts setting doesn't limit it. */
function shareablePost(post: Post, viewer: User): string {
  if (!db.canViewPost(post, viewer.id)) return 'This post is no longer available.';
  if (['profile_picture_update', 'profile_picture'].includes(String((post as { type?: unknown }).type || ''))) return 'Profile picture posts cannot be shared.';
  if (post.authorId === viewer.id) return post.privacy === 'only_me' ? 'This post is set to Only me. Change who can see it before sharing it.' : '';
  if (post.privacy !== 'public') return 'Only public posts can be shared to a status or story.';
  const author = db.getUserById(post.authorId);
  const ceiling = post.isReel || post.type === 'reel' ? author?.privacySettings?.reelsAudience : author?.privacySettings?.postVisibility;
  if (!post.pageId && (ceiling === 'friends' || ceiling === 'only_me')) return 'Only public posts can be shared to a status or story.';
  return '';
}

function postPhotos(post: Post): string[] {
  const list: string[] = [];
  const images = post.images;
  if (Array.isArray(images)) for (const item of images) list.push(typeof item === 'string' ? item : item?.url || '');
  else if (typeof images === 'string') list.push(images);
  if (!list.length && post.mediaUrl && post.mediaType !== 'video' && post.mediaType !== 'audio') list.push(post.mediaUrl);
  if (!list.length && post.image) list.push(post.image);
  return list.map(httpsUrl).filter(Boolean).slice(0, 10);
}

/** A new server status as its owner gets it from /api/stories (without the audience list or retry key). */
function ownServerStory(story: Story) {
  const { allowedViewers: _list, requestKey: _key, ...shown } = story;
  void _list; void _key;
  const author = db.getUserById(story.authorId);
  return { ...shown, viewers: [], author: author ? db.sanitizeUser(author, story.authorId) : { name: 'Echat user', avatar: '' } };
}

const EDIT_DEFAULTS = { trimStart: 0, trimEnd: 0, speed: 1, filter: 'normal', overlays: [], musicVolume: 0.8, originalVolume: 1, soundId: '', soundName: '', soundArtist: '', soundUrl: '', effects: [] };

export function registerStatusRoutes(app: Express, deps: StatusDeps) {
  const authed = (req: Request, res: Response): User | null => {
    const user = deps.getAuthUser(req);
    if (!user) { res.status(401).json({ error: 'Please log in again.' }); return null; }
    return user;
  };
  const fail = (res: Response, error: unknown, what: string) => {
    if (error instanceof StatusError) return res.status(error.status).json({ error: error.message });
    console.error(`[Status] ${what} failed:`, (error as Error)?.message);
    return res.status(503).json({ error: 'Something went wrong. Please try again.' });
  };
  /** Same person, same request id = same new status (a retry after a lost answer never makes two). */
  const requestKey = (user: User, raw: unknown, what: string) => {
    const id = str(raw, 64);
    if (!REQUEST_ID.test(id)) throw new StatusError(400, 'Please try again.');
    return crypto.createHash('sha256').update(`${user.id}:${what}:${id}`).digest('hex').slice(0, 28);
  };
  const audienceFields = (user: User, closeFriends: boolean) => {
    const { kind, people } = statusAudience(user, closeFriends);
    return { kind, serverIds: people.map(person => person.id).slice(0, MAX_STATUS_LIST + 1), fireIds: [...new Set(people.map(fireId))].slice(0, MAX_STATUS_LIST + 1) };
  };

  /** A new Firestore story written by the server (shared post, reshare). Same id twice = the first one. */
  const writeFirestoreStory = async (id: string, fields: Record<string, unknown>) => {
    const firestore = deps.firestore();
    if (!firestore) throw new StatusError(503, 'Statuses are not available right now. Please try again.');
    const ref = firestore.collection('stories').doc(id);
    try { await ref.create(fields); }
    catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code !== 6 && code !== 'already-exists' && !/already exists/i.test(String((error as Error)?.message))) throw error;
    }
    return id;
  };

  // ---------- Settings ----------
  app.get('/api/status-privacy', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const contacts = contactsOf(user).map(person => ({ id: person.id, name: person.name || 'Echat user', avatar: db.sanitizeUser(person, user.id).avatar || '' }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const known = new Set(contacts.map(person => person.id));
    const view = statusView(user);
    res.setHeader('Cache-Control', 'no-store');
    // Lists only name people who are still contacts (a removed friend drops out of every list).
    res.json({ ...view, except: view.except.filter(id => known.has(id)), only: view.only.filter(id => known.has(id)), closeFriends: view.closeFriends.filter(id => known.has(id)), contacts });
  });

  app.put('/api/status-privacy', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const body = (req.body || {}) as Record<string, unknown>;
    const known = new Set(contactsOf(user).map(person => person.id));
    const next: StatusPrivacy = { ...(user.statusPrivacy || {}) };
    const list = (value: unknown, label: string): string[] => {
      if (!Array.isArray(value)) throw new StatusError(400, `${label}: choose people from your contacts.`);
      const ids = [...new Set(value.map(item => String(item || '')))].filter(Boolean);
      if (ids.length > MAX_STATUS_LIST) throw new StatusError(400, `${label}: choose up to ${MAX_STATUS_LIST} people.`);
      if (ids.some(id => !known.has(id))) throw new StatusError(400, `${label}: choose people from your contacts.`);
      return ids;
    };
    try {
      if ('audience' in body) {
        if (!['contacts', 'except', 'only'].includes(String(body.audience))) throw new StatusError(400, 'Choose who can see your status.');
        next.audience = body.audience as StatusAudience;
      }
      if ('except' in body) next.except = list(body.except, 'My contacts except');
      if ('only' in body) next.only = list(body.only, 'Only share with');
      if ('closeFriends' in body) next.closeFriends = list(body.closeFriends, 'Close friends');
      if ('allowSharing' in body) { if (typeof body.allowSharing !== 'boolean') throw new StatusError(400, 'Choose on or off.'); next.allowSharing = body.allowSharing; }
      if ('toEworld' in body) { if (typeof body.toEworld !== 'boolean') throw new StatusError(400, 'Choose on or off.'); next.toEworld = body.toEworld; }
      if (next.audience === 'only' && !(next.only || []).some(id => known.has(id)) && ('audience' in body || 'only' in body)) throw new StatusError(400, 'Choose at least one contact to share with.');
    } catch (error) { return fail(res, error, 'privacy save'); }
    next.updatedAt = Date.now();
    // Picking who can see my status here turns off Security & Privacy > Status: Only Me.
    const privacySettings = 'audience' in body && user.privacySettings?.statusVisibility === 'only_me'
      ? { ...(user.privacySettings || {}), statusVisibility: 'friends' } : user.privacySettings;
    const updated = db.updateUser(user.id, { statusPrivacy: next, ...(privacySettings !== user.privacySettings ? { privacySettings } : {}) });
    if (!updated) return res.status(503).json({ error: 'Could not save. Please try again.' });
    const view = statusView(updated);
    res.json({ ...view, except: view.except.filter(id => known.has(id)), only: view.only.filter(id => known.has(id)), closeFriends: view.closeFriends.filter(id => known.has(id)) });
  });

  /** The audience a new status gets (the composer saves it on the status). */
  app.get('/api/status-audience', (req, res) => {
    const user = authed(req, res); if (!user) return;
    const surface = req.query.surface === 'chat' ? 'chat' : 'eworld';
    const close = req.query.closeFriends === '1';
    const { kind, fireIds } = audienceFields(user, close);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ audience: kind, closeFriends: close && kind === 'close_friends', viewers: fireIds, allowSharing: statusView(user).allowSharing, placements: placementsFor(user, surface) || null });
  });

  // ---------- Reshare to my status ----------
  app.post('/api/statuses/reshare', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const key = requestKey(user, req.body?.requestId, 'reshare');
      const original = await findOriginal(deps, user, req.body?.source, req.body?.id);
      if (original.ownerId === user.id || original.ownerId === fireId(user)) throw new StatusError(400, 'This is your own status.');
      if (!original.allowSharing) throw new StatusError(403, 'This status can\'t be reshared.');
      const closeFriends = req.body?.closeFriends === true;
      const { kind, serverIds, fireIds } = audienceFields(user, closeFriends);
      const placements = placementsFor(user, 'chat');
      const resharedFrom = { storyId: original.id, userId: original.ownerId, userName: original.ownerName };
      const allowSharing = statusView(user).allowSharing;
      const now = Date.now();
      if (original.kind === 'text') {
        const story = db.addStory({ id: `story_rs${key.slice(0, 14)}`, authorId: user.id, type: 'text', text: original.text, backgroundGradient: original.background, viewers: [], createdAt: now, expiresAt: now + STORY_TTL_MS, allowedViewers: serverIds, placements, closeFriends: kind === 'close_friends', allowSharing, audience: kind, resharedFrom, requestKey: `rs:${key}` });
        deps.announce(story);
        return res.status(201).json({ source: 'server', id: story.id, story: ownServerStory(story) });
      }
      const data = original.firestoreData || {};
      const fields: Record<string, unknown> = {
        ...EDIT_DEFAULTS,
        ...(original.source === 'firestore' ? Object.fromEntries(Object.keys(EDIT_DEFAULTS).map(field => [field, data[field] ?? (EDIT_DEFAULTS as Record<string, unknown>)[field]])) : {}),
        userId: fireId(user), userName: user.name || 'Echat user', userAvatar: deps.shareablePhoto(user),
        mediaUrl: original.kind === 'voice' ? (original.coverUrl || original.audioUrl) : original.mediaUrl,
        mediaType: original.kind === 'video' ? 'video' : 'image', coverUrl: original.coverUrl,
        stickers: [], allowedViewers: fireIds, views: 0, createdAt: now, expiresAt: now + STORY_TTL_MS, fromReelId: '',
        caption: original.text, hashtags: [], likesCount: 0, commentsCount: 0, savesCount: 0, sharesCount: 0,
        ...(original.mediaUrls.length ? { mediaUrls: original.mediaUrls, mediaTypes: original.mediaTypes } : {}),
        ...(original.kind === 'voice' ? { type: 'voice', audioUrl: original.audioUrl, duration: original.duration, backgroundColor: /^#[0-9a-f]{6}$/i.test(original.background) ? original.background : '#0B5C3F', waveform: Array.isArray(data.waveform) ? (data.waveform as unknown[]).slice(0, 64) : [] } : {}),
        ...(data.musicUrl ? { musicUrl: data.musicUrl, musicTitle: data.musicTitle || '', musicArtist: data.musicArtist || '' } : {}),
        statusAudience: kind, closeFriends: kind === 'close_friends', allowSharing, resharedFrom, ...(placements ? { placements } : {})
      };
      if (!fields.mediaUrl) throw new StatusError(400, 'This status can\'t be reshared.');
      const id = await writeFirestoreStory(`rs_${key}`, fields);
      // The new status goes back with the answer, so the phone shows it at once (no wait for Firestore).
      res.status(201).json({ source: 'firestore', id, story: { ...fields, id } });
    } catch (error) { fail(res, error, 'reshare'); }
  });

  // ---------- Forward a status to chats ----------
  app.post('/api/statuses/forward', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const original = await findOriginal(deps, user, req.body?.source, req.body?.id);
      const mine = original.ownerId === user.id || original.ownerId === fireId(user);
      if (!mine && !original.allowSharing) throw new StatusError(403, 'This status can\'t be forwarded.');
      const raw = Array.isArray(req.body?.to) ? req.body.to as unknown[] : [];
      const targets = raw.map(item => item && typeof item === 'object' ? item as Record<string, unknown> : {})
        .map(item => ({ kind: item.kind === 'group' ? 'group' as const : 'dm' as const, id: str(item.id, 128) }))
        .filter(item => /^[\w-]{1,128}$/.test(item.id));
      if (!targets.length) throw new StatusError(400, 'Choose who to send it to.');
      if (targets.length > MAX_FORWARD_TARGETS) throw new StatusError(400, `Forward to up to ${MAX_FORWARD_TARGETS} chats at a time.`);
      const label = mine ? 'My status' : `Status from ${original.ownerName}`;
      const caption = [label, original.text].filter(Boolean).join('\n').slice(0, 1900);
      const media = original.kind === 'voice'
        ? [{ url: original.audioUrl, name: 'Voice status.webm', mimeType: 'audio/webm', size: 0, ...(original.duration ? { duration: original.duration } : {}) }]
        : original.kind === 'text' ? []
          : (original.mediaUrls.length ? original.mediaUrls.map((url, index) => ({ url, type: original.mediaTypes[index] || 'image' })) : [{ url: original.mediaUrl, type: original.kind }])
            .filter(item => item.url)
            .map((item, index) => ({ url: item.url, name: item.type === 'video' ? `Status video ${index + 1}.mp4` : `Status photo ${index + 1}.jpg`, mimeType: item.type === 'video' ? 'video/mp4' : 'image/jpeg', size: 0 }));
      const requestId = str(req.body?.requestId, 64);
      const results: { kind: string; id: string; ok: boolean; error?: string }[] = [];
      for (const [index, target] of targets.entries()) {
        const clientId = REQUEST_ID.test(requestId) ? `${requestId.slice(0, 50)}f${index}` : undefined;
        const body = { text: caption, ...(media.length ? { attachments: media } : {}), ...(clientId ? { clientId } : {}) };
        const answer = await deps.sendAs(req, target, body).catch(() => ({ status: 503, json: { error: 'Could not send. Please try again.' } }));
        const ok = answer.status < 300;
        results.push({ ...target, ok, ...(ok ? {} : { error: String((answer.json as { error?: unknown })?.error || 'Could not send.') }) });
      }
      // Counted as a share on the status (Firestore statuses keep a share count).
      const sent = results.filter(item => item.ok).length;
      if (sent && original.source === 'firestore') {
        const firestore = deps.firestore();
        const { FieldValue } = await import('firebase-admin/firestore');
        void firestore?.collection('stories').doc(original.id).update({ sharesCount: FieldValue.increment(sent) }).catch(() => null);
      }
      res.status(sent ? 200 : 400).json({ sent, results, ...(sent ? {} : { error: results[0]?.error || 'Could not send.' }) });
    } catch (error) { fail(res, error, 'forward'); }
  });

  // ---------- Share a feed post to my Echat Chat status or my EWorld story ----------
  app.post('/api/statuses/share-post', async (req, res) => {
    const user = authed(req, res); if (!user) return;
    try {
      const target = req.body?.target === 'eworld' ? 'eworld' : req.body?.target === 'chat' ? 'chat' : '';
      if (!target) throw new StatusError(400, 'Choose where to share it.');
      const key = requestKey(user, req.body?.requestId, `post-${target}`);
      const post = db.getPostById(str(req.body?.postId, 200));
      if (!post) throw new StatusError(404, 'This post is no longer available.');
      // Sharing a share shares the original (like the Feed): both must be shareable.
      const root = post.sharedPostId ? db.getPostById(post.sharedPostId) : post;
      if (!root) throw new StatusError(404, 'The original post is no longer available.');
      for (const item of new Set([post, root])) { const why = shareablePost(item, user); if (why) throw new StatusError(403, why); }
      if (root.mediaType === 'audio') throw new StatusError(400, 'Voice posts can\'t be shared to a status yet.');
      // eslint-disable-next-line no-control-regex
      const caption = str(req.body?.caption, 700).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
      const author = db.getUserById(root.authorId);
      const sharedPost = { postId: root.id, authorId: root.authorId, authorName: author?.name || 'Echat user' };
      const { kind, serverIds, fireIds } = audienceFields(user, false);
      const placements = placementsFor(user, target === 'eworld' ? 'eworld_only' : 'chat');
      const allowSharing = statusView(user).allowSharing;
      const photos = postPhotos(root);
      const video = root.mediaType === 'video' ? httpsUrl(root.mediaUrl) : '';
      const words = [caption, (root.content || '').trim()].filter(Boolean).join('\n\n').slice(0, 2200);
      const now = Date.now();
      if (!video && !photos.length) {
        if (!words) throw new StatusError(400, 'This post has nothing to share.');
        const story = db.addStory({ id: `story_sp${key.slice(0, 14)}`, authorId: user.id, type: 'text', text: words.slice(0, 700), backgroundGradient: '#0B5C3F', viewers: [], createdAt: now, expiresAt: now + STORY_TTL_MS, allowedViewers: serverIds, placements, closeFriends: false, allowSharing, audience: kind, sharedPost, requestKey: `sp:${key}` });
        deps.announce(story);
        return res.status(201).json({ source: 'server', id: story.id, story: ownServerStory(story) });
      }
      const fields: Record<string, unknown> = {
        ...EDIT_DEFAULTS,
        userId: fireId(user), userName: user.name || 'Echat user', userAvatar: deps.shareablePhoto(user),
        mediaUrl: video || photos[0], mediaType: video ? 'video' : 'image', coverUrl: video ? httpsUrl(root.thumbnailUrl) : '',
        ...(!video && photos.length ? { mediaUrls: photos, mediaTypes: photos.map(() => 'image') } : {}),
        stickers: [], allowedViewers: fireIds, views: 0, createdAt: now, expiresAt: now + STORY_TTL_MS, fromReelId: '',
        caption: words, hashtags: [], likesCount: 0, commentsCount: 0, savesCount: 0, sharesCount: 0,
        statusAudience: kind, closeFriends: false, allowSharing, sharedPost, ...(placements ? { placements } : {})
      };
      const id = await writeFirestoreStory(`sp_${key}`, fields);
      // The new status goes back with the answer, so the phone shows it at once (no wait for Firestore).
      res.status(201).json({ source: 'firestore', id, story: { ...fields, id } });
    } catch (error) { fail(res, error, 'share post'); }
  });
}
