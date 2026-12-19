/**
 * Call history (Echat Chat > Calls).
 *
 * The phones connect 1-to-1 calls through a Firestore document, calls/{id}: the caller creates it
 * ("ringing"), the receiver answers or declines it, whoever hangs up writes the end and the duration.
 * This file turns that document into one saved call row (MongoDB, through the server store), keyed by the
 * same id, so a call is saved once however often it is reported.
 *
 * The server always reads the document itself (Firebase Admin): a phone only says "call X changed", it
 * can never write call history directly, and only the caller or the receiver of call X can ask.
 */
import type { CallLog } from './types.js';

/** What the phones write in calls/{id} (only the fields call history needs). */
export interface FirestoreCallDoc {
  callerId?: unknown;
  receiverId?: unknown;
  callerName?: unknown;
  receiverName?: unknown;
  type?: unknown;
  callType?: unknown;
  status?: unknown;
  reason?: unknown;
  createdAt?: unknown;
  answeredAt?: unknown;
  endedAt?: unknown;
  endedBy?: unknown;
  duration?: unknown;
}

/** A call still "ringing" this long after it started was never answered (the caller's phone went away). */
export const RING_GIVE_UP_MS = 2 * 60 * 1000;

const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
const text = (value: unknown, max = 80): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);

/**
 * One Firestore call document → one call row. Returns null when the document is not a valid 1-to-1 call.
 * Nothing is invented: no end time or duration unless the phones saved one.
 */
export function callLogFromDoc(id: string, data: FirestoreCallDoc, now = Date.now()): CallLog | null {
  const callerId = text(data.callerId, 128);
  const receiverId = text(data.receiverId, 128);
  const startedAt = num(data.createdAt);
  if (!callerId || !receiverId || callerId === receiverId || !startedAt) return null;
  const callType: CallLog['callType'] = (data.type ?? data.callType) === 'audio' ? 'audio' : 'video';
  const reason = text(data.reason, 40);
  const answeredAt = num(data.answeredAt);
  const endedAt = num(data.endedAt);
  const savedDuration = typeof data.duration === 'number' && Number.isFinite(data.duration) && data.duration >= 0 ? Math.round(data.duration) : undefined;

  let status: CallLog['status'];
  let duration: number | undefined;
  switch (data.status) {
    case 'answered':
      if (endedAt && savedDuration === 0) status = 'failed'; // answered, but the call never connected
      else {
        status = 'answered';
        if (endedAt && savedDuration && savedDuration > 0) duration = savedDuration;
      }
      break;
    case 'declined':
      // The receiver said no; "no_permission" = their microphone / camera could not be used.
      status = reason === 'no_permission' ? 'failed' : 'rejected';
      break;
    case 'missed':
      status = reason === 'cancelled' ? 'cancelled' : reason === 'failed' ? 'failed' : 'missed';
      break;
    case 'ringing':
      // Ended by the receiver while still ringing: their phone tried to answer but could not connect.
      if (endedAt && data.endedBy === receiverId) status = 'failed';
      // Still ringing long after it started: the caller's phone closed or lost its connection. Nobody answered.
      else status = endedAt || now - startedAt > RING_GIVE_UP_MS ? 'missed' : 'ringing';
      break;
    default:
      return null;
  }

  const log: CallLog = { id, callerId, receiverId, callType, startedAt, status };
  if (answeredAt) log.answeredAt = answeredAt;
  if (endedAt) log.endedAt = endedAt;
  if (duration !== undefined) log.duration = duration;
  if (reason) log.reason = reason;
  const callerName = text(data.callerName);
  const receiverName = text(data.receiverName);
  if (callerName) log.callerName = callerName;
  if (receiverName) log.receiverName = receiverName;
  return log;
}

/** Older rows used "declined": shown as rejected. */
export const publicCallStatus = (status: CallLog['status']): Exclude<CallLog['status'], 'declined'> => (status === 'declined' ? 'rejected' : status);

/** A row that may still change (ringing, or answered and not ended yet): worth reading again. */
export const callStillOpen = (log: CallLog): boolean => !log.group && (log.status === 'ringing' || (log.status === 'answered' && !log.endedAt));

/** Chat item the caller's phone adds when nobody answered ("Missed video call" in the chat). */
const MISSED_CHAT_TEXT = /^__echat_missed_call__:(audio|video)$/;
/** A chat item and a saved call this close in time are the same call. */
const SAME_CALL_MS = 3 * 60 * 1000;

/**
 * Old "Missed … call" chat items with no saved call behind them (safety net after the Firestore import):
 * one missed call each, at the chat item's own time (the moment the call stopped ringing). Their ids come
 * from the chat item, so they are never added twice; a chat item that matches a saved call (same two
 * people, same type, within 3 minutes) is skipped. No duration, no answer time: nothing is guessed.
 */
export function missedCallsFromChat(
  messages: { id: string; senderId: string; receiverId: string; text?: string; createdAt: number }[],
  saved: CallLog[]
): CallLog[] {
  const found: CallLog[] = [];
  for (const message of messages) {
    const match = MISSED_CHAT_TEXT.exec(message.text || '');
    if (!match || !message.senderId || !message.receiverId || !(message.createdAt > 0)) continue;
    const callType: CallLog['callType'] = match[1] === 'audio' ? 'audio' : 'video';
    const same = saved.some(log => log.callerId === message.senderId && log.receiverId === message.receiverId && log.callType === callType
      && Math.abs((log.endedAt || log.startedAt) - message.createdAt) <= SAME_CALL_MS);
    if (same) continue;
    found.push({ id: `chatmissed_${message.id}`, callerId: message.senderId, receiverId: message.receiverId, callType, startedAt: message.createdAt, status: 'missed', reason: 'from_chat' });
  }
  return found;
}

/**
 * A group call as one person sees it: did I join (and for how long), miss it, or decline it?
 * `live` = the call is still going on the server. Times come from the live-call server only.
 */
export function groupCallFor(log: CallLog, viewerId: string, live: boolean): { status: Exclude<CallLog['status'], 'declined'>; duration: number | null } | null {
  const me = log.group?.participants.find(person => person.id === viewerId);
  if (!me) return null;
  if (me.joinedAt) {
    const end = me.leftAt || log.endedAt;
    return { status: 'answered', duration: end && end >= me.joinedAt ? Math.round((end - me.joinedAt) / 1000) : null };
  }
  if (me.outcome === 'declined') return { status: 'rejected', duration: null };
  if (me.outcome === 'invited' && live) return { status: 'ringing', duration: null };
  return { status: 'missed', duration: null }; // no answer, busy, or the call ended while it rang
}
