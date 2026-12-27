import type { ApiRequest, ApiResponse } from '../live.js';
import type { DocumentData } from 'firebase-admin/firestore';
import { applyLiveCors, computeLiveStats, firestore, handleError, handleLiveOptions, lives, sendJson, verifyLiveUser } from '../live.js';

/**
 * GET /api/live/stats?streamId=…[&people=1]
 * The host's real numbers for one live (views, viewers now, peak, watch time, comments, reactions, likes,
 * shares, new followers), counted on the server. Only the host (or an admin) may read them.
 * people=1 also lists who is watching now, who is banned from the host's lives and who is timed out here.
 */
const PEOPLE_MAX = 100;

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyLiveCors(req, res);
  if (handleLiveOptions(req, res)) return;
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed', code: 'method-not-allowed' });
  try {
    const { user } = await verifyLiveUser(req);
    const streamId = typeof req.query?.streamId === 'string' ? req.query.streamId.slice(0, 120) : '';
    if (!streamId) return sendJson(res, 400, { error: 'streamId is required.', code: 'stream-id-required' });
    const snapshot = await lives.doc(streamId).get();
    const live = snapshot.data();
    if (!snapshot.exists || !live) return sendJson(res, 404, { error: 'This live was not found.', code: 'live-not-found' });
    const hostId = String(live.hostId || '');
    const isAdmin = ['super_admin', 'admin', 'developer'].includes(user.role) || Boolean(user.isAdmin);
    if (hostId !== user.uid && !isAdmin) return sendJson(res, 403, { error: 'Only the host can see these numbers.', code: 'not-live-host' });

    // An ended live keeps its final numbers (saved when it ended); a live one is counted now.
    const stats = live.isActive !== true && live.stats ? live.stats : await computeLiveStats(streamId, live);
    if (req.query?.people !== '1') return sendJson(res, 200, { success: true, stats });
    return sendJson(res, 200, { success: true, stats, people: await peopleOf(streamId, hostId, live) });
  } catch (error) {
    return handleError(res, error, 'stats');
  }
}

async function peopleOf(streamId: string, hostId: string, live: DocumentData) {
  const now = Date.now();
  const ref = lives.doc(streamId);
  const [watching, banned, timeouts] = await Promise.all([
    live.isActive === true ? ref.collection('viewers').orderBy('joinedAt', 'desc').limit(PEOPLE_MAX).get().then(result => result.docs) : Promise.resolve([]),
    firestore.collection('blocks').where('blockerId', '==', hostId).where('source', '==', 'live').limit(PEOPLE_MAX).get().then(result => result.docs),
    firestore.collection('liveTimeouts').where('streamId', '==', streamId).limit(PEOPLE_MAX).get().then(result => result.docs)
  ]);
  const activeTimeouts = timeouts.map(item => item.data()).filter(item => Number(item.expiresAt) > now);
  const cohosts: string[] = Array.isArray(live.room?.cohosts) ? live.room.cohosts.slice(0, 50) : [];
  // Names for people we only know by id (banned, timed out, moderators): one batch read of their profiles.
  const ids = [...new Set([...banned.map(item => String(item.get('blockedId') || '')), ...activeTimeouts.map(item => String(item.userId || '')), ...cohosts].filter(Boolean))];
  const names = new Map<string, string>();
  for (let start = 0; start < ids.length; start += 100) {
    const profiles = await firestore.getAll(...ids.slice(start, start + 100).map(id => firestore.collection('users').doc(id)));
    profiles.forEach(profile => { if (profile.exists) names.set(profile.id, String(profile.get('name') || '')); });
  }
  const nameOf = (id: string) => names.get(id) || 'Echat user';
  return {
    watching: watching.map(item => ({ uid: item.id, name: String(item.get('name') || 'Viewer'), joinedAt: Number(item.get('joinedAt') || 0) })),
    banned: banned.map(item => ({ uid: String(item.get('blockedId') || ''), name: nameOf(String(item.get('blockedId') || '')), at: Number(item.get('createdAt') || 0) })).filter(item => item.uid),
    timedOut: activeTimeouts.map(item => ({ uid: String(item.userId || ''), name: nameOf(String(item.userId || '')), until: Number(item.expiresAt) })).filter(item => item.uid),
    moderators: cohosts.map(uid => ({ uid, name: nameOf(uid) }))
  };
}
