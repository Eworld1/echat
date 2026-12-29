import { creditWatchTime, lives, requireLiveKit } from './live.js';
import { RTMP_IDENTITY_PREFIX } from './rtmp-sync.js';

/** How often the host's heartbeat checks the viewer list against the people really in the LiveKit room. */
export const LIVE_VIEWER_SYNC_MS = 15_000;
/** A viewer is counted from "join" (before their video connects); they get this long to appear in the room. */
export const LIVE_VIEWER_JOIN_GRACE_MS = 45_000;
const LIVEKIT_TIMEOUT_MS = 4_000;

/**
 * The viewer count is the presence records liveStreams/{id}/viewers/{uid} (one per person: a second phone or a
 * reconnect never counts twice). The app adds one on "join" and removes it on "leave", but a phone that is
 * locked, loses signal or is killed never says "leave" (and LiveKit's webhook may not be set up). LiveKit knows
 * who is really in the room, so the host's heartbeat checks it:
 *  - a record whose person is no longer in the room (and joined more than 45 s ago) is removed (watch time kept);
 *  - a person in the room with no record (their "join" was lost, or they came back) gets one.
 * The host and streaming-software publishers are never viewers; with neither in the room nothing is changed
 * (an empty or starting room proves nothing). Costs nothing extra when the numbers agree
 * (LiveKit's list is compared with the count the heartbeat reads anyway). If LiveKit can't be asked, nothing
 * changes. Returns true when records were added or removed.
 */
export async function syncViewersWithRoom(streamId: string, live: Record<string, unknown>, counted: number): Promise<boolean> {
  const roomName = String(live.liveKitRoom || '');
  const hostId = String(live.hostId || '');
  if (!roomName || live.isActive !== true) return false;
  let inRoom: Map<string, string>;
  try {
    const participants = await Promise.race([
      requireLiveKit().rooms.listParticipants(roomName),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('LiveKit did not answer in time')), LIVEKIT_TIMEOUT_MS))
    ]);
    // No host (or streaming software) in the room: it is empty or still starting; the list proves nothing.
    if (!participants.some(person => person.identity === hostId || person.identity?.startsWith(RTMP_IDENTITY_PREFIX))) return false;
    inRoom = new Map(participants
      .filter(person => person.identity && person.identity !== hostId && !person.identity.startsWith(RTMP_IDENTITY_PREFIX))
      .map(person => [person.identity, person.name || 'Viewer']));
  } catch (error) {
    console.warn('[Vercel Live API] viewer check skipped (LiveKit room list)', error instanceof Error ? error.message : error);
    return false;
  }
  if (inRoom.size === counted) return false;
  const ref = lives.doc(streamId);
  const records = (await ref.collection('viewers').get()).docs;
  const now = Date.now();
  let changed = false;
  for (const record of records) {
    if (inRoom.has(record.id) || now - Number(record.get('joinedAt') || 0) < LIVE_VIEWER_JOIN_GRACE_MS) continue;
    await creditWatchTime(streamId, record.id, live, { remove: true });
    changed = true;
  }
  const recorded = new Set(records.map(record => record.id));
  for (const [uid, name] of inRoom) {
    if (recorded.has(uid)) continue;
    await ref.collection('viewers').doc(uid).set({ uid, name: name.slice(0, 120), joinedAt: now });
    const seen = ref.collection('seen').doc(uid);
    if (!(await seen.get()).exists) {
      const { FieldValue } = await import('firebase-admin/firestore');
      await seen.set({ at: now });
      await ref.update({ totalViews: FieldValue.increment(1) });
    }
    changed = true;
  }
  return changed;
}
