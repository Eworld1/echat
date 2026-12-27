import { useEffect, useState } from 'react';
import { privateHeaders, readResponse } from './api';
import { apiUrl } from './apiBase';

/**
 * Echat Live Connect (Echat Chat): go live from a 1-to-1 or group chat. The server decides who may watch
 * and gives each person a ticket for the live's LiveKit room: the broadcaster can send camera and
 * microphone, viewers can only watch (server/liveConnect.ts). Not a call: see services/conference for calls.
 */
/** menu: Chats ⋮ > Go live (not tied to a chat). */
export type LiveSourceRef = { kind: 'dm'; id: string } | { kind: 'group'; id: string } | { kind: 'menu'; id: '' };
/** Who can watch a ⋮ menu live. Private never reaches the server (a preview on this phone only). */
export type LiveAudience = 'friends' | 'link' | 'private';
export interface LivePerson { id: string; name: string; avatar: string }
export interface LiveInfo {
  id: string;
  title: string;
  host: LivePerson;
  startedAt: number;
  endedAt?: number;
  endReason?: 'ended' | 'host-lost' | 'host-left-group';
  source: { kind: 'group'; groupId: string; groupName: string } | { kind: 'dm'; partnerId: string } | { kind: 'menu' };
  /** ⋮ menu lives: friends, or link access. */
  audience?: 'friends' | 'link';
  /** Link access: people without an Echat account may watch too (watch and read comments only). */
  guestsAllowed?: boolean;
  /** Guests (no account) watching now. */
  guestsWatching?: number;
  includeChat: boolean;
  /** Viewers may invite their friends (the broadcaster allowed it). */
  allowShare?: boolean;
  /** People watching now (the broadcaster not counted). */
  watchingCount: number;
  /** The viewer on camera with the broadcaster now. */
  guest?: LivePerson | null;
  /** The broadcaster paused (camera + microphone off). */
  paused?: boolean;
}
export interface LiveComment { id: string; seq: number; clientId: string; userId: string; name: string; avatar: string; role: 'host' | 'viewer' | 'guest'; text: string; at: number }
export interface LiveCommentsPage { comments: LiveComment[]; deletedIds: string[]; pinned: LiveComment | null; lastSeq: number }
export interface LiveEntry extends Partial<LiveCommentsPage> { live: LiveInfo; url: string; ticket: string; role: 'host' | 'viewer'; allowedViewers?: number; /** How often the broadcaster's app checks in. */ aliveEveryMs?: number }
export interface LiveSummary { durationMs: number; viewersJoined: number; peakWatching: number; allowedViewers: number; comments?: number; reactions?: number; guests?: number; pausedMs?: number; /** Watched without an account. */ guestViewers?: number }
/** Guest news: asked on camera, said no / joined / left (to the broadcaster), taken off / off (to the guest). */
export interface LiveGuestNews { type: 'live_connect_guest'; liveId: string; status: 'asked' | 'declined' | 'joined' | 'left' | 'removed' | 'off'; host?: LivePerson; guest?: LivePerson }
export const LIVE_REACTIONS = ['❤️', '👍', '😂', '😮', '👏', '🔥'] as const;
/** One id per comment, made on the phone and reused on every retry (the server keeps it once). */
export const newCommentId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

async function call<T>(path: string, method: 'GET' | 'POST' | 'DELETE', body: Record<string, unknown> | undefined, fallback: string): Promise<T> {
  const res = await fetch(apiUrl(`/api/live-connect${path}`), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, fallback);
}
const at = (id: string, rest = '') => `/${encodeURIComponent(id)}${rest}`;

export const liveConnectApi = {
  /** Lives I may watch now. */
  list: () => call<{ lives: LiveInfo[]; available: boolean }>('', 'GET', undefined, 'Could not check for lives'),
  start: (input: { source: LiveSourceRef; title: string; includeChat: boolean; friendIds: string[]; allowShare?: boolean; audience?: 'friends' | 'link'; guests?: boolean }) => call<LiveEntry>('', 'POST', input, 'Could not go live. Please try again.'),
  join: (id: string) => call<LiveEntry>(at(id, '/join'), 'POST', {}, 'Could not open the live. Please try again.'),
  leave: (id: string) => call<{ ok: boolean }>(at(id, '/leave'), 'POST', {}, 'Could not leave'),
  alive: (id: string, peakWatching: number) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/alive'), 'POST', { peakWatching }, 'Lost the live'),
  end: (id: string, peakWatching: number) => call<{ ok: boolean; live: LiveInfo; summary: LiveSummary }>(at(id, '/end'), 'POST', { peakWatching }, 'Could not end the live. Please try again.'),
  comments: (id: string, after: number) => call<LiveCommentsPage>(at(id, `/comments?after=${Math.max(0, after)}`), 'GET', undefined, 'Could not load comments'),
  comment: (id: string, clientId: string, text: string) => call<{ comment: LiveComment; repeated?: boolean }>(at(id, '/comments'), 'POST', { clientId, text }, 'Comment not sent. Tap to try again.'),
  deleteComment: (id: string, commentId: string) => call<{ ok: boolean }>(`${at(id, '/comments/')}${encodeURIComponent(commentId)}`, 'DELETE', undefined, 'Could not delete the comment.'),
  pin: (id: string, commentId: string | null) => call<{ pinned: LiveComment | null }>(at(id, '/pin'), 'POST', { commentId }, 'Could not pin the comment.'),
  react: (id: string, emoji: string) => call<{ ok: boolean }>(at(id, '/reactions'), 'POST', { emoji }, 'Reaction not sent'),
  removeViewer: (id: string, userId: string, block: boolean) => call<{ ok: boolean; live: LiveInfo }>(at(id, `/viewers/${encodeURIComponent(userId)}/remove`), 'POST', { block }, 'Could not remove this person.'),
  askGuest: (id: string, userId: string) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/guest/ask'), 'POST', { userId }, 'Could not send the invitation.'),
  answerGuest: (id: string, accept: boolean) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/guest/answer'), 'POST', { accept }, 'Could not answer. Please try again.'),
  leaveGuest: (id: string) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/guest/leave'), 'POST', {}, 'Could not go back to watching.'),
  removeGuest: (id: string) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/guest/remove'), 'POST', {}, 'Could not take them off camera.'),
  restoreGuest: (id: string) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/guest/restore'), 'POST', {}, 'Could not put you back on the live.'),
  pause: (id: string, paused: boolean) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/pause'), 'POST', { paused }, paused ? 'Could not pause. Please try again.' : 'Could not continue. Please try again.'),
  invite: (id: string, userIds: string[]) => call<{ invited: string[]; live: LiveInfo }>(at(id, '/invite'), 'POST', { userIds }, 'Could not send the invitation. Please try again.'),
  /** Link access: let people without an account watch, or not (off removes the guests watching now). */
  setGuests: (id: string, allowed: boolean) => call<{ ok: boolean; live: LiveInfo }>(at(id, '/guests'), 'POST', { allowed }, 'Could not change this. Please try again.'),
  report: (id: string, input: { reason: string; commentId?: string; userId?: string }) => call<{ ok: boolean }>(at(id, '/report'), 'POST', input, 'Could not send the report. Please try again.')
};

/** A live's share link: Echat Chat's own address. The id is long and random; the server checks every viewer. */
export const liveLink = (id: string) => `${window.location.origin}/chat/live/${encodeURIComponent(id)}`;
/** A live link inside a message or an address (…/chat/live/live_…). */
export const LIVE_LINK_PATTERN = /\/chat\/live\/(live_[0-9a-f]{20})(?![0-9a-z_-])/i;
/** What the link's page shows (also signed out, for Link access lives): never account ids. */
export interface PublicLive { title: string; host: { name: string; avatar: string }; startedAt: number; watchingCount: number; paused: boolean; audience: 'friends' | 'link' | 'chat'; /** People without an account may watch (the broadcaster allowed it). */ guestsAllowed?: boolean }
export async function publicLive(id: string): Promise<{ live: PublicLive; signedIn: boolean }> {
  let headers: HeadersInit = {};
  try { headers = await privateHeaders(); } catch { /* signed out */ }
  const res = await fetch(apiUrl(`/api/live-connect/public/${encodeURIComponent(id)}`), { headers, cache: 'no-store' });
  return readResponse(res, 'This live has ended or is not available.');
}

/** Live news from the server (socket): a live I may watch started / changed / ended. */
export const LIVE_CONNECT_EVENT = 'echat:live-connect';
export interface LiveConnectNews { type: 'live_connect_started' | 'live_connect_updated' | 'live_connect_ended'; live: LiveInfo; summary?: LiveSummary; removed?: boolean; invitedBy?: LivePerson }

/** Which chat a live shows in, from my side: the group, or my 1-to-1 chat with the broadcaster (or partner, for my own). */
export function liveBelongsTo(live: LiveInfo, chat: LiveSourceRef, myId: string): boolean {
  if (chat.kind === 'group') return live.source.kind === 'group' && live.source.groupId === chat.id;
  // My chat with someone who is live (any live I may watch: also a group live I was invited to as a friend).
  if (live.host.id !== myId) return live.host.id === chat.id;
  return live.source.kind === 'dm' && live.source.partnerId === chat.id;
}

/** Every live I may watch now (for LIVE marks in the Chats list), kept current by the server's messages. */
export function useLivesICanWatch(enabled: boolean): LiveInfo[] {
  const [lives, setLives] = useState<LiveInfo[]>([]);
  useEffect(() => {
    if (!enabled) { setLives([]); return; }
    let alive = true;
    const load = () => void liveConnectApi.list().then(result => { if (alive) setLives(result.lives); }).catch(() => {});
    load();
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<LiveConnectNews>).detail;
      if (!news?.live || !String(news.type).match(/^live_connect_(started|updated|ended)$/)) return;
      setLives(current => news.type === 'live_connect_ended' ? current.filter(item => item.id !== news.live.id) : [news.live, ...current.filter(item => item.id !== news.live.id)]);
    };
    window.addEventListener(LIVE_CONNECT_EVENT, onNews);
    window.addEventListener('online', load);
    return () => { alive = false; window.removeEventListener(LIVE_CONNECT_EVENT, onNews); window.removeEventListener('online', load); };
  }, [enabled]);
  return lives;
}

/** The live on in this chat (for the LIVE bar), kept current by the server's messages. */
export function useChatLive(chat: LiveSourceRef | null, myId: string | undefined): LiveInfo | null {
  const [live, setLive] = useState<LiveInfo | null>(null);
  const key = chat ? `${chat.kind}:${chat.id}` : '';
  useEffect(() => {
    setLive(null);
    if (!chat || !myId) return;
    let alive = true;
    void liveConnectApi.list().then(result => { if (alive) setLive(result.lives.find(item => liveBelongsTo(item, chat, myId)) || null); }).catch(() => {});
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<LiveConnectNews>).detail;
      if (!news?.live || !liveBelongsTo(news.live, chat, myId)) return;
      setLive(news.type === 'live_connect_ended' ? null : news.live);
    };
    window.addEventListener(LIVE_CONNECT_EVENT, onNews);
    return () => { alive = false; window.removeEventListener(LIVE_CONNECT_EVENT, onNews); };
  }, [key, myId]); // eslint-disable-line react-hooks/exhaustive-deps
  return live;
}

// ---------------- the one live on this phone (screen shown by LiveConnectHost) ----------------
export interface LivePickPerson { id: string; name: string; avatar?: string }
export type LiveConnectSession =
  /** Choosing title + who can watch. */
  | { stage: 'setup'; key: number; source: LiveSourceRef; chatName: string; chatPeople: LivePickPerson[]; friends: LivePickPerson[]; friendIds: string[] }
  /** Chats ⋮ > Go live: camera preview, title, Friends / Link access / Private. */
  | { stage: 'menu-setup'; key: number }
  /** Live (as broadcaster or viewer). entry null while connecting. start: the camera and microphone as chosen in the preview. */
  | { stage: 'live'; key: number; role: 'host' | 'viewer'; entry: LiveEntry | null; error?: string; chatName: string; start?: LiveStartChoice }
  /** The broadcaster's summary after ending. */
  | { stage: 'summary'; key: number; live: LiveInfo; summary: LiveSummary }
  /** A viewer's "live ended" screen. */
  | { stage: 'ended'; key: number; live: LiveInfo; reason: string };

let session: LiveConnectSession | null = null;
let nextKey = 1;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(fn => fn());
export const currentLiveSession = () => session;
export function onLiveSession(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function closeLiveSession() { session = null; changed(); }
export function setLiveSession(next: LiveConnectSession | null) { session = next; changed(); }
export const newLiveKey = () => nextKey++;

/** The live screen's code (with LiveKit): loaded once, early. */
let screenCode: Promise<typeof import('../components/chat/liveconnect/LiveConnectScreen')> | null = null;
export function loadLiveScreen() {
  if (!screenCode) screenCode = import('../components/chat/liveconnect/LiveConnectScreen').catch(error => { screenCode = null; throw error; });
  return screenCode;
}

/** The camera and microphone the broadcaster chose in the preview (carried into the live). */
export interface LiveStartChoice { facing: 'user' | 'environment'; mic: boolean; cam: boolean }

/** Chats ⋮ > Go live: the preview screen. false when a live is already open on this phone. */
export function openMenuGoLive(): boolean {
  if (session && session.stage === 'live') return false;
  session = { stage: 'menu-setup', key: newLiveKey() };
  changed();
  void loadLiveScreen().catch(() => {});
  return true;
}

/** "Go live" from a chat: opens the setup sheet. false when a live is already open on this phone. */
/** friends: the ones already known on this phone; friendIds: all my friends (names looked up by the sheet when missing). */
export function openGoLive(input: { source: LiveSourceRef; chatName: string; chatPeople: LivePickPerson[]; friends: LivePickPerson[]; friendIds: string[] }): boolean {
  if (session && session.stage === 'live') return false;
  session = { stage: 'setup', key: newLiveKey(), ...input };
  changed();
  void loadLiveScreen().catch(() => {});
  return true;
}

/** Start broadcasting (from the setup sheet): the live screen opens at once, connecting behind it. */
export function startLive(input: { source: LiveSourceRef; chatName: string; title: string; includeChat: boolean; friendIds: string[]; allowShare?: boolean; audience?: 'friends' | 'link'; guests?: boolean; start?: LiveStartChoice }) {
  const key = newLiveKey();
  session = { stage: 'live', key, role: 'host', entry: null, chatName: input.chatName, ...(input.start ? { start: input.start } : {}) };
  changed();
  void (async () => {
    try {
      const entry = await liveConnectApi.start({ source: input.source, title: input.title, includeChat: input.includeChat, friendIds: input.friendIds, allowShare: input.allowShare === true, ...(input.audience ? { audience: input.audience } : {}), ...(input.guests ? { guests: true } : {}) });
      if (session?.key === key) { session = { ...session, entry } as LiveConnectSession; changed(); }
      else void liveConnectApi.end(entry.live.id, 0).catch(() => {}); // closed while connecting: don't leave it on
    } catch (error) {
      const { friendlyError } = await import('./friendlyError');
      if (session?.key === key && session.stage === 'live') { session = { ...session, error: friendlyError(error, 'Could not go live. Please try again.') }; changed(); }
    }
  })();
}

/** Watch a live (from the LIVE bar in a chat). */
export function watchLive(liveId: string, chatName: string): boolean {
  if (session && session.stage === 'live') return false;
  const key = newLiveKey();
  session = { stage: 'live', key, role: 'viewer', entry: null, chatName };
  changed();
  void loadLiveScreen().catch(() => {});
  void (async () => {
    try {
      const entry = await liveConnectApi.join(liveId);
      if (session?.key === key) { session = { ...session, entry } as LiveConnectSession; changed(); }
      else void liveConnectApi.leave(liveId).catch(() => {});
    } catch (error) {
      const { friendlyError } = await import('./friendlyError');
      if (session?.key === key && session.stage === 'live') { session = { ...session, error: friendlyError(error, 'Could not open the live. Please try again.') }; changed(); }
    }
  })();
  return true;
}
