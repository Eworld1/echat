/**
 * Call notifications (so a 1-to-1 call reaches the person when Echat is closed; the phones only ring while it
 * is open). Pure: which notification, if any, for this change of a call.
 * - A new ringing call: "Incoming voice call" with sound, or for Silence unknown callers a quiet "Silenced call".
 * - Its ringing notification was sent and nobody answered: "Missed call" replaces it (same tag). Silenced calls
 *   stay quiet (no second notification).
 * Privacy > Calls (who may call) is checked before this by the caller of this function.
 */
import type { PushPayload } from './push.js';
import type { CallLog } from './types.js';

export function callNotification(log: CallLog, previous: CallLog | undefined, caller: { name: string; icon?: string }, ringWasPushed: boolean, now = Date.now()): { payload: Omit<PushPayload, 'badge'>; ringing: boolean } | null {
  if (log.group || log.conference || !log.receiverId) return null;
  const kind = log.callType === 'video' ? 'video' : 'voice';
  const tag = `call-${log.id}`;
  const icon = caller.icon;
  if (log.status === 'ringing' && !previous && !ringWasPushed && now - log.startedAt < 60_000) {
    return log.silenced
      ? { ringing: true, payload: { kind: 'call', quiet: true, title: 'Silenced call', body: `${caller.name} called you. Calls from people who aren't your contacts don't ring.`, url: '/chat?tab=calls', tag, icon } }
      : { ringing: true, payload: { kind: 'call', title: `Incoming ${kind} call`, body: `${caller.name} is calling you. Open Echat to answer.`, url: '/chat', tag, icon } };
  }
  if (ringWasPushed && !log.silenced && (log.status === 'missed' || log.status === 'cancelled') && previous?.status === 'ringing') {
    return { ringing: false, payload: { kind: 'call', title: `Missed ${kind} call`, body: `${caller.name} called you.`, url: '/chat?tab=calls', tag, icon } };
  }
  return null;
}
