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
}
