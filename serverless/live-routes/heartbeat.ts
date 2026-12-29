import type { ApiRequest, ApiResponse } from '../live.js';
import { syncViewersWithRoom } from '../live-viewers.js';
import { applyLiveCors, handleError, handleLiveOptions, hostLiveRef, lives, LIVE_POINTER_WRITE_MS, LIVE_STREAM_BEAT_WRITE_MS, LIVE_VIEWER_COUNT_WRITE_MS, sendJson, sweepStaleLives, verifyLiveUid, viewerCountUpdate } from '../live.js';

/**
 * POST /api/live/heartbeat { streamId } — sent by the host's app every 10 seconds while live.
 * Viewers show "host away" when the heartbeat is older than 90 s; the server ends the live after 3 minutes.
 * Answers 410 when this stream is no longer the host's live (ended elsewhere or timed out).
 *
 * Every write here is read again by every open app (lives/{hostId}) or every viewer (liveStreams/{id}), so the
 * records are only written when they need to be: lives/{hostId} at most every 15 s (with the viewer count),
 * the live's record every 60 s, or sooner when its viewer count changed.
 */
export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyLiveCors(req, res);
  if (handleLiveOptions(req, res)) return;
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed', code: 'method-not-allowed' });
  try {
    const uid = await verifyLiveUid(req);
    const body = typeof req.body === 'string' ? safeJson(req.body) : req.body;
    const streamId = typeof body?.streamId === 'string' ? body.streamId : '';
    if (!streamId) return sendJson(res, 400, { error: 'streamId is required.', code: 'stream-id-required' });
    const pointer = hostLiveRef(uid);
    const [current, stream, viewers] = await Promise.all([pointer.get(), lives.doc(streamId).get(), lives.doc(streamId).collection('viewers').count().get()]);
    const live = current.data();
    const record = stream.data();
    if (live?.status !== 'live' || live?.streamId !== streamId || record?.isActive !== true) {
      return sendJson(res, 410, { error: 'This live has ended.', code: 'live-ended' });
    }
    const now = Date.now();
    let count = viewers.data().count;
    // Every 15 s (with the lives/{hostId} write): drop viewers who left without saying so, add ones not yet counted.
    if (now - Number(live.updatedAt || 0) >= LIVE_POINTER_WRITE_MS && await syncViewersWithRoom(streamId, record, count)) {
      count = (await lives.doc(streamId).collection('viewers').count().get()).data().count;
    }
    const writes: Array<Promise<unknown>> = [];
    let wrote = false;
    if (now - Number(live.updatedAt || 0) >= LIVE_POINTER_WRITE_MS) {
      writes.push(pointer.update({ updatedAt: now, ...(Number(live.viewerCount || 0) !== count ? { viewerCount: count } : {}) }));
      wrote = true;
    }
    const counted = viewerCountUpdate(record, count);
    const countDue = counted && now - Number(record.viewersCountAt || 0) >= LIVE_VIEWER_COUNT_WRITE_MS;
    if (countDue || now - Number(record.heartbeatAt || 0) >= LIVE_STREAM_BEAT_WRITE_MS) {
      writes.push(stream.ref.update({ heartbeatAt: now, ...(countDue ? counted : {}) }));
    }
    await Promise.all(writes);
    await sweepStaleLives().catch(error => console.warn('[Vercel Live API] stale sweep failed', error instanceof Error ? error.message : error));
    return sendJson(res, 200, { success: true, updatedAt: wrote ? now : Number(live.updatedAt || now), viewersCount: count });
  } catch (error) {
    return handleError(res, error, 'heartbeat');
  }
}

function safeJson(value: string): Record<string, unknown> | null {
  try { return JSON.parse(value); } catch { return null; }
}
