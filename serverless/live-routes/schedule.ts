import { randomUUID } from 'node:crypto';
import type { ApiRequest, ApiResponse } from '../live.js';
import { applyLiveCors, canStartLive, firestore, handleError, handleLiveOptions, readLiveSetup, sendJson, verifyLiveUser, LIVE_CATEGORY_VALUES, LIVE_LOCATION_VALUES } from '../live.js';

/**
 * Scheduled lives (Go Live → Schedule for later), stored in scheduledLives/{id}.
 *   POST   /api/live/schedule            create (host)
 *   GET    /api/live/schedule?hostId=…   upcoming lives of a host: public ones for everyone, all of them for the host
 *   DELETE /api/live/schedule?id=…       cancel (host)
 * The profile shows the next one with a countdown.
 */
const MAX_AHEAD_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

const query = (req: ApiRequest, key: string) => {
  const value = req.query?.[key];
  if (typeof value === 'string') return value;
  try { return new URL(req.url || '', 'http://local').searchParams.get(key) || ''; } catch { return ''; }
};

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyLiveCors(req, res);
  if (handleLiveOptions(req, res)) return;
  try {
    const collection = firestore.collection('scheduledLives');
    if (req.method === 'GET') {
      const hostId = query(req, 'hostId').slice(0, 128);
      if (!hostId) return sendJson(res, 400, { error: 'hostId is required' });
      let viewerId = '';
      try { viewerId = (await verifyLiveUser(req)).user.uid; } catch { /* signed out: public only */ }
      const snapshot = await collection.where('hostId', '==', hostId).limit(20).get();
      const now = Date.now();
      const items = snapshot.docs.map(item => ({ id: item.id, ...item.data() } as Record<string, unknown> & { status?: string; scheduledFor?: number; visibility?: string }))
        .filter(item => item.status === 'scheduled' && Number(item.scheduledFor) > now - 60 * 60 * 1000)
        .filter(item => viewerId === hostId || item.visibility === 'public')
        .sort((a, b) => Number(a.scheduledFor) - Number(b.scheduledFor));
      return sendJson(res, 200, { scheduled: items });
    }

    const { user } = await verifyLiveUser(req);
    if (req.method === 'DELETE') {
      const id = query(req, 'id').slice(0, 128);
      const ref = collection.doc(id);
      const doc = id ? await ref.get() : null;
      if (!doc?.exists || doc.data()?.hostId !== user.uid) return sendJson(res, 404, { error: 'Scheduled live not found' });
      await ref.update({ status: 'cancelled', cancelledAt: Date.now() });
      return sendJson(res, 200, { success: true });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed', code: 'method-not-allowed' });
    if (!canStartLive(user)) return sendJson(res, 403, { error: 'You cannot go live yet, so you cannot schedule a live.', code: 'live-access-denied' });
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 120) : '';
    if (!title) return sendJson(res, 400, { error: 'Add a title for your live.' });
    const scheduledFor = Number(req.body?.scheduledFor);
    if (!Number.isFinite(scheduledFor) || scheduledFor < Date.now() + 60_000) return sendJson(res, 400, { error: 'Choose a time at least 1 minute from now.' });
    if (scheduledFor > Date.now() + MAX_AHEAD_MS) return sendJson(res, 400, { error: 'You can schedule up to 60 days ahead.' });
    const upcoming = await collection.where('hostId', '==', user.uid).where('status', '==', 'scheduled').limit(25).get();
    if (upcoming.size >= 20) return sendJson(res, 400, { error: 'You already have 20 scheduled lives.' });
    const id = `sched_${randomUUID()}`;
    const item = {
      id,
      hostId: user.uid,
      hostName: user.name,
      hostAvatar: user.avatar,
      title,
      category: LIVE_CATEGORY_VALUES.includes(req.body?.category) ? req.body.category : 'Other',
      location: LIVE_LOCATION_VALUES.includes(req.body?.location) ? req.body.location : '',
      ...readLiveSetup(req.body),
      scheduledFor,
      status: 'scheduled',
      createdAt: Date.now()
    };
    await collection.doc(id).set(item);
    return sendJson(res, 201, { success: true, scheduled: item });
  } catch (error) {
    return handleError(res, error, 'schedule');
  }
}
