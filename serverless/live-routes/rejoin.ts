import type { ApiRequest, ApiResponse } from '../live.js';
import { applyLiveCors, createRoomToken, handleError, handleLiveOptions, hostLiveRef, liveKitUrl, lives, sendJson, verifyLiveUser } from '../live.js';

/**
 * POST /api/live/rejoin { streamId }
 * The host's video connection dropped (network change, phone call, LiveKit restart) while the live is still on air:
 * a fresh ticket for the SAME room, so the broadcast continues instead of ending. Only the host of that live, and only
 * while lives/{hostId} still points at it — an ended live answers 410 so the app shows the summary instead.
 */
export default async function handler(req: ApiRequest, res: ApiResponse) {
  applyLiveCors(req, res);
  if (handleLiveOptions(req, res)) return;
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed', code: 'method-not-allowed' });
  try {
    const { user } = await verifyLiveUser(req);
    const body = typeof req.body === 'string' ? safeJson(req.body) : req.body;
    const streamId = typeof body?.streamId === 'string' ? body.streamId : '';
    if (!streamId) return sendJson(res, 400, { error: 'streamId is required.', code: 'stream-id-required' });
    const [pointer, stream] = await Promise.all([hostLiveRef(user.uid).get(), lives.doc(streamId).get()]);
    const live = pointer.data();
    const record = stream.data();
    if (!record || record.hostId !== user.uid) return sendJson(res, 403, { error: 'This is not your live.', code: 'not-live-host' });
    if (live?.status !== 'live' || live.streamId !== streamId || record.isActive !== true || !record.liveKitRoom || record.source === 'rtmp') {
      return sendJson(res, 410, { error: 'This live has ended.', code: 'live-ended' });
    }
    const liveKitToken = await createRoomToken(user, String(record.liveKitRoom), true);
    return sendJson(res, 200, { success: true, liveKitUrl, liveKitToken, roomName: record.liveKitRoom });
  } catch (error) {
    return handleError(res, error, 'rejoin');
  }
}

function safeJson(value: string): Record<string, unknown> | null {
  try { return JSON.parse(value); } catch { return null; }
}
