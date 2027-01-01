/**
 * Privacy > Calls on the phone being called: a call from someone who may not call me (Everyone / My contacts /
 * My contacts except… / Nobody) never rings. The server decides (it knows my contacts and choices right now);
 * if it can't be reached within a few seconds, my own saved settings decide.
 */
import { apiUrl } from './apiBase';
import { privateHeaders } from './api';
import type { User } from '../types';

export type RingVerdict = 'ring' | 'privacy';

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

export async function screenIncomingCall(me: Pick<User, 'friends'> & { privacySettings?: unknown }, callerId: string): Promise<RingVerdict> {
  try {
    const res = await fetch(apiUrl(`/api/calls/allowed/${encodeURIComponent(callerId)}`), { headers: await privateHeaders(), cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (res.ok) {
      const data = await res.json() as { allowed?: boolean };
      if (typeof data.allowed === 'boolean') return data.allowed ? 'ring' : 'privacy';
    }
  } catch { /* offline or slow: decide with my own settings */ }
  return callAllowedLocally(me, callerId) ? 'ring' : 'privacy';
}
