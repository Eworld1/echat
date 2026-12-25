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
 * screen is shown by ConferenceHost.
 *
 * Opening a call is instant, like a 1-to-1 call: beginConference shows the call screen at once
 * ("Connecting…") and does the slow parts behind it, all at the same time: asking the server for the call
 * (it makes the room, the ticket and rings the others), loading the group's members, and loading the call
 * screen's code. A second tap while a call is open does nothing. If it fails, the call screen says why.
 */
export interface ConferenceSession {
  /** This tap (a call closed while connecting is never opened later). */
  key: number;
  groupId: string;
  groupName: string;
  groupPhoto: string;
  kind: ConferenceKind;
  /** null while the call is being set up behind the open screen. */
  entry: ConferenceEntry | null;
  /** Setting up failed: shown on the call screen, which then closes. */
  error?: string;
  canEndForAll: boolean;
  members: { id: string; name: string; avatar?: string }[];
}
let session: ConferenceSession | null = null;
let nextKey = 1;
const sessionListeners = new Set<() => void>();
const changed = () => sessionListeners.forEach(fn => fn());
export const currentConference = () => session;
export function closeConference() { session = null; changed(); }
export function onConferenceSession(fn: () => void): () => void { sessionListeners.add(fn); return () => { sessionListeners.delete(fn); }; }
const update = (key: number, patch: Partial<ConferenceSession>) => { if (session?.key !== key) return false; session = { ...session, ...patch }; changed(); return true; };

/** The call screen's code (with LiveKit): loaded once, early (when a group chat opens), so a call opens at once. */
let screenCode: Promise<typeof import('../components/chat/conference/ConferenceScreen')> | null = null;
export function loadConferenceScreen() {
  if (!screenCode) screenCode = import('../components/chat/conference/ConferenceScreen').catch(error => { screenCode = null; throw error; });
  return screenCode;
}

export interface BeginConference {
  groupId: string;
  /** start = a new call (joins it if one is on); join = the call that is on; auto = whichever fits. */
  how: 'start' | 'join' | 'auto';
  kind: ConferenceKind;
  myId: string;
  /** What the chat already knows (shown at once); fetched in the background when missing. */
  groupName?: string;
  groupPhoto?: string;
  members?: { id: string; name: string; avatar?: string }[];
  admins?: string[];
}

/** Open the call screen now and set the call up behind it. false: a call is already open (nothing done). */
export function beginConference(input: BeginConference): boolean {
  if (session) return false;
  const key = nextKey++;
  const admins = input.admins || [];
  session = {
    key, groupId: input.groupId, groupName: input.groupName || 'Group call', groupPhoto: input.groupPhoto || '', kind: input.kind, entry: null,
    canEndForAll: input.how === 'start' || admins.includes(input.myId), members: input.members || []
  };
  changed();
  void loadConferenceScreen().catch(() => {});
  void (async () => {
    try {
      const how = input.how === 'auto' ? ((await conferenceApi.status(input.groupId)).conference ? 'join' : 'start') : input.how;
      const [entry, group] = await Promise.all([
        how === 'join' ? conferenceApi.join(input.groupId) : conferenceApi.start(input.groupId, input.kind),
        input.members ? Promise.resolve(null) : api.getChatGroup(input.groupId).catch(() => null)
      ]);
      const groupAdmins = group?.admins || admins;
      const shown = update(key, {
        entry, kind: entry.conference.kind,
        canEndForAll: entry.conference.startedBy === input.myId || groupAdmins.includes(input.myId),
        ...(group ? { groupName: group.name, groupPhoto: group.photo || '', members: group.members.map(member => ({ id: member.id, name: member.name, avatar: member.avatar })) } : {})
      });
      // Closed while it was connecting: don't leave a call ringing everyone with nobody in it.
      if (!shown) void (entry.started ? conferenceApi.end(input.groupId) : conferenceApi.leave(input.groupId)).catch(() => {});
    } catch (error) {
      const { friendlyError } = await import('./friendlyError');
      update(key, { error: friendlyError(error, 'Could not start the call. Please try again.') });
    }
  })();
  return true;
}

/** Call a group (or join its call when one is on) from anywhere, e.g. the Calls tab. */
export function callGroup(groupId: string, kind: ConferenceKind, myId: string): boolean {
  return beginConference({ groupId, how: 'auto', kind, myId });
}
