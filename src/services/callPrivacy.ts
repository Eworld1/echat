/**
 * Privacy > Calls on the phone being called: a call from someone who may not call me (Everyone / My contacts /
 * My contacts except… / Nobody) never rings. The server decides (it knows my contacts and choices right now);
 * if it can't be reached within a few seconds, my own saved settings decide.
 */
import { apiUrl } from './apiBase';
import { privateHeaders } from './api';
import type { User } from '../types';

/** ring = normal; silence = allowed but not a contact and Silence unknown callers is on; privacy = not allowed. */
export type RingVerdict = 'ring' | 'silence' | 'privacy';

/** My own saved settings (the fallback when the server doesn't answer). */
export function callAllowedLocally(me: Pick<User, 'friends'> & { privacySettings?: unknown }, callerId: string): boolean {
  const privacy = (me.privacySettings || {}) as { whoCanCallMe?: string; except?: { calls?: unknown } };
  const policy = privacy.whoCanCallMe || 'everyone';
  if (policy === 'nobody') return false;
  if (policy === 'friends') {
    const left = Array.isArray(privacy.except?.calls) ? privacy.except.calls as string[] : [];
    return (me.friends || []).includes(callerId) && !left.includes(callerId);
  }
  return true;
}

/** Silence unknown callers (my own saved setting): on, and the caller is not my contact. */
export function callSilencedLocally(me: Pick<User, 'friends'> & { privacySettings?: unknown }, callerId: string): boolean {
  const privacy = (me.privacySettings || {}) as { silenceUnknown?: boolean };
  return privacy.silenceUnknown === true && !(me.friends || []).includes(callerId);
}

export async function screenIncomingCall(me: Pick<User, 'friends'> & { privacySettings?: unknown }, callerId: string): Promise<RingVerdict> {
  try {
    const res = await fetch(apiUrl(`/api/calls/allowed/${encodeURIComponent(callerId)}`), { headers: await privateHeaders(), cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const data = await res.json() as { allowed?: boolean; silence?: boolean };
      if (typeof data.allowed === 'boolean') return !data.allowed ? 'privacy' : data.silence ? 'silence' : 'ring';
    }
  } catch { /* offline or slow: decide with my own settings */ }
  if (!callAllowedLocally(me, callerId)) return 'privacy';
  return callSilencedLocally(me, callerId) ? 'silence' : 'ring';
}
