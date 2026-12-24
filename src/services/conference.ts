import { api } from './api';

/**
 * Echat Conference (Echat Chat groups): group voice / video calls through LiveKit. The server checks the
 * person is in the group and gives a short ticket for that one call room (server/conference.ts).
 */
export type ConferenceKind = 'audio' | 'video';
export interface ConferenceInfo {
  id: string;
  groupId: string;
  kind: ConferenceKind;
  startedBy: string;
  startedAt: number;
  endedAt?: number;
  /** People in the call now. */
  inCall: string[];
}
export interface ConferenceEntry { conference: ConferenceInfo; url: string; ticket: string; started?: boolean }

const path = (groupId: string, rest = '') => `/${encodeURIComponent(groupId)}/conference${rest}`;

export const conferenceApi = {
  /** Is there a call in this group now (and can calls be made at all)? */
  status: (groupId: string) => api.groupCall<{ conference: ConferenceInfo | null; available: boolean }>(path(groupId), 'GET', undefined, 'Could not check the call'),
  /** Start a call (joins it when one is already on). */
  start: (groupId: string, kind: ConferenceKind) => api.groupCall<ConferenceEntry>(path(groupId), 'POST', { kind }, 'Could not start the call. Please try again.'),
  join: (groupId: string) => api.groupCall<ConferenceEntry>(path(groupId, '/join'), 'POST', {}, 'Could not join the call. Please try again.'),
  /** declined: said no to the ring without joining. */
  leave: (groupId: string, declined = false) => api.groupCall<{ ok: boolean }>(path(groupId, '/leave'), 'POST', { declined }, 'Could not leave the call'),
  /** Ring members who are not in the call (none given: everyone not in it). */
  ring: (groupId: string, userIds?: string[]) => api.groupCall<{ rung: string[] }>(path(groupId, '/ring'), 'POST', userIds ? { userIds } : {}, 'Could not ring'),
  end: (groupId: string) => api.groupCall<{ ok: boolean }>(path(groupId, '/end'), 'POST', {}, 'Could not end the call')
};

/** Live news from the server (socket): a call started / changed / ended in one of my groups. */
export const CONFERENCE_EVENT = 'echat:conference';
export interface ConferenceNews {
  type: 'conference_started' | 'conference_updated' | 'conference_ended';
  groupId: string;
  groupName?: string;
  groupPhoto?: string;
  from?: { id: string; name: string; avatar: string };
  conference: ConferenceInfo;
  reason?: string;
  /** Rung again by someone in the call. */
  again?: boolean;
}

/**
 * The one group call on this phone (Echat Chat keeps it going while you move between chats). The call
 * screen is shown by ConferenceHost; a group chat or the ring screen opens a call with openConference.
 */
export interface ConferenceSession {
  groupId: string;
  groupName: string;
  entry: ConferenceEntry;
  canEndForAll: boolean;
  members: { id: string; name: string; avatar?: string }[];
}
let session: ConferenceSession | null = null;
const sessionListeners = new Set<() => void>();
export const currentConference = () => session;
export function openConference(next: ConferenceSession) { session = next; sessionListeners.forEach(fn => fn()); }
export function closeConference() { session = null; sessionListeners.forEach(fn => fn()); }
export function onConferenceSession(fn: () => void): () => void { sessionListeners.add(fn); return () => { sessionListeners.delete(fn); }; }
/** A note after a call closed ("The call ended"), shown by the group chat if it is open. */
export const CONFERENCE_CLOSED_EVENT = 'echat:conference-closed';

/**
 * Call a group (or join its call when one is on) from anywhere, e.g. the Calls tab: the call screen opens
 * through ConferenceHost. Throws a friendly error when it can't.
 */
export async function callGroup(groupId: string, kind: ConferenceKind, myId: string): Promise<void> {
  if (currentConference()) throw new Error('You are already in a call.');
  const status = await conferenceApi.status(groupId);
  const entry = status.conference ? await conferenceApi.join(groupId) : await conferenceApi.start(groupId, kind);
  const group = await api.getChatGroup(groupId);
  openConference({
    groupId: group.id, groupName: group.name, entry,
    canEndForAll: entry.conference.startedBy === myId || group.admins.includes(myId),
    members: group.members.map(member => ({ id: member.id, name: member.name, avatar: member.avatar }))
  });
}
