/**
 * Echat Chat: Location and Poll messages (see server/chatCards.ts).
 *
 * Live location: while I share, this phone sends my position with the browser's own location watch,
 * at most every 15 seconds and only when I moved (or once a minute), and stops by itself when the
 * time runs out, when I tap Stop, or when the server says sharing ended. Phones pause web apps in the
 * background, so updates only arrive while Echat Chat is open: the card says so.
 */
import { apiUrl } from './apiBase';
import { invalidateApiReadCache, privateHeaders, readResponse } from './api';

export interface ChatLocation {
  lat?: number;
  lng?: number;
  name?: string;
  address?: string;
  source: 'current' | 'place' | 'pin' | 'live';
  live?: { status: 'live' | 'ended'; startedAt: number; expiresAt: number; updatedAt: number; accuracy?: number; endedAt?: number; endReason?: string };
}
export interface ChatPoll {
  id: string;
  question: string;
  options: { id: string; text: string; votes: number; voters?: string[] }[];
  multiple: boolean;
  anonymous: boolean;
  creatorId: string;
  totalVoters: number;
  mine: string[];
  status: 'open' | 'ended';
  endedAt?: number;
  /** Goes up with every change on the server: the newest results win. */
  rev?: number;
  /** Not anonymous only: each voter's name and photo (photo as their privacy allows me). */
  people?: Record<string, { name: string; avatar: string }>;
}

/**
 * My vote shown at once (before the server answers): counts, voters and the total move by my change only.
 * The server's answer then replaces it.
 */
export function withMyVote(poll: ChatPoll, next: string[], me?: { id: string; name: string; avatar?: string }): ChatPoll {
  const before = poll.mine || [];
  const had = before.length > 0, has = next.length > 0;
  const people = poll.anonymous || !me ? poll.people : { ...(poll.people || {}), [me.id]: { name: me.name, avatar: me.avatar || '' } };
  return {
    ...poll,
    mine: [...next],
    totalVoters: Math.max(0, poll.totalVoters + (has ? 1 : 0) - (had ? 1 : 0)),
    options: poll.options.map(option => {
      const was = before.includes(option.id), now = next.includes(option.id);
      if (was === now) return option;
      const voters = option.voters && me ? (now ? [...option.voters.filter(id => id !== me.id), me.id] : option.voters.filter(id => id !== me.id)) : option.voters;
      return { ...option, votes: Math.max(0, option.votes + (now ? 1 : -1)), ...(voters ? { voters } : {}) };
    }),
    ...(people ? { people } : {})
  };
}

/** Percent of the people who voted (single and multiple answer); 0 when nobody voted yet. */
export const pollPercent = (votes: number, totalVoters: number) => (totalVoters > 0 ? Math.round((votes / totalVoters) * 100) : 0);
export interface ChatContact {
  kind: 'echat' | 'phone';
  name: string;
  userId?: string;
  avatar?: string;
  phones?: string[];
  email?: string;
  gone?: boolean;
}
/** What is sent: an Echat account (the server fills in the rest), or a phone-book contact the person picked. */
export type ContactDraft = { kind: 'echat'; userId: string; name?: string } | { kind: 'phone'; name: string; phones: string[]; email?: string };
export interface PollDraft { question: string; options: string[]; multiple: boolean; anonymous: boolean }
export interface PlaceResult { lat: number; lng: number; name: string; address: string }
export interface LocationDraft { lat: number; lng: number; name?: string; address?: string; source: 'current' | 'place' | 'pin' | 'live'; minutes?: 15 | 60 | 480; accuracy?: number }
/** Where a card goes: a private chat (the other person's id) or a group. */
export interface CardChat { kind: 'dm' | 'group'; id: string }

/** Echat Chat events (server/chatEvents.ts). */
export type Rsvp = 'going' | 'maybe' | 'no';
export interface ChatEvent {
  id: string;
  title: string;
  description?: string;
  startAt: number;
  endAt?: number;
  location?: string;
  link?: string;
  imageUrl?: string;
  extra?: string;
  creatorId: string;
  createdAt: number;
  editedAt?: number;
  cancelledAt?: number;
  status: 'upcoming' | 'ongoing' | 'ended' | 'cancelled';
  counts: Record<Rsvp, number>;
  responses: Record<Rsvp, string[]>;
  mine: Rsvp | null;
  people: Record<string, { name: string; avatar: string }>;
  rev: number;
}
export interface EventDraft { title: string; description?: string; startAt: number; endAt?: number; location?: string; link?: string; imageUrl?: string; extra?: string }
export const EVENT_MAX_TITLE = 120;
export const EVENT_MAX_DESCRIPTION = 1500;
export const EVENT_MAX_EXTRA = 600;
export const EVENT_MAX_PLACE = 200;
export const RSVP_LABEL: Record<Rsvp, string> = { going: 'Going', maybe: 'Interested', no: 'Can\'t go' };
/** An event with no end time counts as running for 3 hours (the server uses the same rule). */
export const eventEndsAt = (event: Pick<ChatEvent, 'startAt' | 'endAt'>) => event.endAt || event.startAt + 3 * 60 * 60_000;
export function eventStatusNow(event: ChatEvent, now = Date.now()): ChatEvent['status'] {
  if (event.cancelledAt || event.status === 'cancelled') return 'cancelled';
  if (now < event.startAt) return 'upcoming';
  return now < eventEndsAt(event) ? 'ongoing' : 'ended';
}
/** My answer shown at once (the server's answer then replaces it). */
export function withMyRsvp(event: ChatEvent, next: Rsvp | null, me?: { id: string; name: string; avatar?: string }): ChatEvent {
  if (!me) return event;
  const responses: Record<Rsvp, string[]> = { going: event.responses.going.filter(id => id !== me.id), maybe: event.responses.maybe.filter(id => id !== me.id), no: event.responses.no.filter(id => id !== me.id) };
  if (next) responses[next] = [...responses[next], me.id];
  return {
    ...event,
    mine: next,
    responses,
    counts: { going: responses.going.length, maybe: responses.maybe.length, no: responses.no.length },
    people: event.people[me.id] ? event.people : { ...event.people, [me.id]: { name: me.name, avatar: me.avatar || '' } }
  };
}
export function eventProblem(draft: EventDraft, now = Date.now(), keepStart?: number): string {
  if (!draft.title.trim()) return 'Write the event name.';
  if (draft.title.trim().length > EVENT_MAX_TITLE) return `The event name can be up to ${EVENT_MAX_TITLE} characters.`;
  if (!Number.isFinite(draft.startAt) || draft.startAt <= 0) return 'Choose the date and start time.';
  if (draft.startAt !== keepStart && draft.startAt < now - 5 * 60_000) return 'The start time has already passed.';
  if (draft.endAt !== undefined && draft.endAt <= draft.startAt) return 'The end time must be after the start time.';
  if (draft.link && !/^(https?:\/\/)?[^\s/]+\.[^\s]+$/i.test(draft.link.trim())) return 'The meeting link is not a valid web address.';
  return '';
}
const icsTime = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsText = (value: string) => value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
/** "Add to calendar": a standard .ics file every phone and computer calendar opens (no account needed). */
export function eventIcs(event: ChatEvent): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//EWORLD//Echat Chat//EN', 'BEGIN:VEVENT', `UID:${event.id}@echat`, `DTSTAMP:${icsTime(Date.now())}`, `DTSTART:${icsTime(event.startAt)}`, `DTEND:${icsTime(eventEndsAt(event))}`, `SUMMARY:${icsText(event.title)}`];
  const about = [event.description, event.extra, event.link].filter(Boolean).join('\n\n');
  if (about) lines.push(`DESCRIPTION:${icsText(about)}`);
  if (event.location) lines.push(`LOCATION:${icsText(event.location)}`);
  if (event.link) lines.push(`URL:${event.link}`);
  if (event.cancelledAt) lines.push('STATUS:CANCELLED');
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}

export const POLL_MAX_QUESTION = 200;
export const POLL_MAX_OPTION = 100;
export const POLL_MAX_OPTIONS = 12;
export const LIVE_CHOICES: { minutes: 15 | 60 | 480; label: string }[] = [
  { minutes: 15, label: '15 minutes' },
  { minutes: 60, label: '1 hour' },
  { minutes: 480, label: '8 hours' }
];

const newClientId = () => `c${crypto.randomUUID().replace(/-/g, '').slice(0, 30)}`;

async function call<T>(path: string, method: 'GET' | 'POST' | 'PATCH', body: Record<string, unknown> | undefined, fallback: string): Promise<T> {
  const res = await fetch(apiUrl(path), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, fallback);
}

/** Send a location or a poll into a chat. Returns the saved message (shaped like any chat message). */
export async function sendChatCard<M>(chat: CardChat, card: { location: LocationDraft } | { poll: PollDraft } | { contact: ContactDraft } | { event: EventDraft }, options: { replyToId?: string; forwarded?: boolean; forwardOf?: string; /** From the message queue: the same id on every try (saved once). */ clientId?: string } = {}): Promise<M> {
  // The location travels as `sharedLocation` (the server's form checks treat `location` as a profile text field).
  const body = { ...('location' in card ? { sharedLocation: card.location } : 'poll' in card ? { poll: card.poll } : 'event' in card ? { event: card.event } : { contact: card.contact }), clientId: options.clientId || newClientId(), ...(options.replyToId ? { replyToId: options.replyToId } : {}), ...(options.forwarded ? { forwarded: true } : {}), ...(options.forwarded && options.forwardOf ? { forwardOf: options.forwardOf } : {}) };
  const path = chat.kind === 'group' ? `/api/chat-groups/${encodeURIComponent(chat.id)}/messages` : `/api/dm/${encodeURIComponent(chat.id)}`;
  const sent = await call<M>(path, 'POST', body, 'Could not send. Please try again.');
  if (chat.kind === 'dm') { invalidateApiReadCache('dm:conversations'); invalidateApiReadCache(`dm:conversation:${chat.id}`); }
  if (card && 'location' in card && card.location.source === 'live') {
    const id = (sent as { _id?: string })?._id;
    const live = (sent as { location?: ChatLocation })?.location?.live;
    if (id && live) startLiveSharing(id, live.expiresAt);
  }
  return sent;
}

export const votePoll = (messageId: string, optionIds: string[]) =>
  call<{ poll: ChatPoll }>(`/api/chat-cards/${encodeURIComponent(messageId)}/vote`, 'POST', { optionIds }, 'Could not save your vote. Please try again.');
export const rsvpEvent = (messageId: string, response: Rsvp | null) =>
  call<{ event: ChatEvent }>(`/api/chat-cards/${encodeURIComponent(messageId)}/rsvp`, 'POST', { response }, 'Could not save your answer. Please try again.');
export const editEvent = (messageId: string, event: EventDraft) =>
  call<{ event: ChatEvent }>(`/api/chat-cards/${encodeURIComponent(messageId)}/event`, 'PATCH', { event }, 'Could not save the event. Please try again.');
export const cancelEvent = (messageId: string) =>
  call<{ event: ChatEvent }>(`/api/chat-cards/${encodeURIComponent(messageId)}/cancel-event`, 'POST', {}, 'Could not cancel the event. Please try again.');
export const eventAsDraft = (event: ChatEvent): EventDraft => ({ title: event.title, startAt: event.startAt, ...(event.endAt ? { endAt: event.endAt } : {}), ...(event.description ? { description: event.description } : {}), ...(event.location ? { location: event.location } : {}), ...(event.link ? { link: event.link } : {}), ...(event.imageUrl ? { imageUrl: event.imageUrl } : {}), ...(event.extra ? { extra: event.extra } : {}) });
export const endPoll = (messageId: string) =>
  call<{ poll: ChatPoll }>(`/api/chat-cards/${encodeURIComponent(messageId)}/end-poll`, 'POST', {}, 'Could not end the poll. Please try again.');
export const searchPlaces = (q: string, near?: { lat: number; lng: number } | null) =>
  call<{ places: PlaceResult[] }>(`/api/places/search?q=${encodeURIComponent(q)}${near ? `&lat=${near.lat}&lng=${near.lng}` : ''}`, 'GET', undefined, 'Place search is not available right now.');
export const placeAt = (lat: number, lng: number) =>
  call<{ place: PlaceResult | null }>(`/api/places/reverse?lat=${lat}&lng=${lng}`, 'GET', undefined, 'Could not find this address.').then(data => data.place).catch(() => null);

/** A poll draft: what is wrong with it (or '' when it can be sent). */
export function pollProblem(draft: PollDraft): string {
  const question = draft.question.trim();
  if (!question) return 'Write the poll question.';
  if (question.length > POLL_MAX_QUESTION) return `The question can be up to ${POLL_MAX_QUESTION} characters.`;
  const options = draft.options.map(option => option.trim());
  if (options.length > POLL_MAX_OPTIONS) return `A poll can have up to ${POLL_MAX_OPTIONS} options.`;
  if (options.filter(Boolean).length < 2) return 'Add at least two options.';
  if (options.some(option => !option)) return 'Fill in or remove the empty option.';
  if (new Set(options.map(option => option.toLowerCase())).size !== options.length) return 'Two options are the same.';
  return '';
}

/** Copy of a poll for Forward: same question, options and settings, no votes (the server makes it new). */
export const pollAsDraft = (poll: ChatPoll): PollDraft => ({ question: poll.question, options: poll.options.map(option => option.text), multiple: poll.multiple, anonymous: poll.anonymous });

// ---------- Opening a place in a map app ----------
export const isApplePhone = () => typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
export const isAndroidPhone = () => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
export const googleMapsUrl = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
export const appleMapsUrl = (lat: number, lng: number, name?: string) => `https://maps.apple.com/?ll=${lat},${lng}&q=${encodeURIComponent(name || 'Shared location')}`;
export const geoUrl = (lat: number, lng: number, name?: string) => `geo:${lat},${lng}?q=${lat},${lng}${name ? `(${encodeURIComponent(name)})` : ''}`;

// ---------- The browser's location ----------
export type LocationProblem = 'denied' | 'unavailable' | 'timeout' | 'unsupported' | 'insecure';
export class LocationError extends Error { constructor(readonly problem: LocationProblem) { super(problem); } }

/** 'granted' | 'denied' | 'prompt' | 'unknown' (some browsers can't tell before asking). */
export async function locationPermission(): Promise<'granted' | 'denied' | 'prompt' | 'unknown'> {
  try {
    const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
    return status ? (status.state as 'granted' | 'denied' | 'prompt') : 'unknown';
  } catch { return 'unknown'; }
}

/** Ask the phone where I am. Only called after the person tapped a button (that is the permission request). */
export function currentPosition(): Promise<{ lat: number; lng: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (typeof window !== 'undefined' && !window.isSecureContext) { reject(new LocationError('insecure')); return; }
    if (!navigator.geolocation) { reject(new LocationError('unsupported')); return; }
    navigator.geolocation.getCurrentPosition(
      position => resolve({ lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy }),
      error => reject(new LocationError(error.code === 1 ? 'denied' : error.code === 3 ? 'timeout' : 'unavailable')),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 }
    );
  });
}

/** Plain words for each problem, with how to fix it on this kind of phone. */
export function locationHelp(problem: LocationProblem): { title: string; steps: string } {
  if (problem === 'denied') {
    const steps = isApplePhone()
      ? 'On iPhone: open Settings > Privacy & Security > Location Services, turn it on, then find Safari Websites (or your browser) and choose "While Using". Then come back and tap Try again.'
      : isAndroidPhone()
      ? 'On Android: tap the lock or settings icon next to the web address, open Permissions > Location and choose Allow. Also check that Location is on in the quick settings. Then tap Try again.'
      : 'Click the lock icon next to the web address, set Location to Allow, then tap Try again.';
    return { title: 'Location permission is off', steps };
  }
  if (problem === 'unavailable') return { title: 'Your location is not available', steps: 'Turn on Location (GPS) in your phone\'s settings, move near a window or outside, then tap Try again. You can also search for a place or drop a pin instead.' };
  if (problem === 'timeout') return { title: 'Finding your location took too long', steps: 'Check that Location (GPS) is on and tap Try again. You can also search for a place or drop a pin instead.' };
  if (problem === 'insecure') return { title: 'Location needs a secure page', steps: 'Open Echat Chat from its https address, then try again.' };
  return { title: 'This browser can\'t share location', steps: 'Use Chrome or Safari, or search for a place or drop a pin instead.' };
}

// ---------- Live location: my phone sends my position while I share ----------
const LIVE_KEY = 'echat_live_sharing';
const MIN_GAP_MS = 15_000;
const HEARTBEAT_MS = 60_000;
const MIN_MOVE_M = 15;
interface Watch { id: string; expiresAt: number; watchId: number | null; timer: number; last: { lat: number; lng: number; at: number } | null; sending: boolean; pending: { lat: number; lng: number; accuracy: number } | null; later: number }
const watches = new Map<string, Watch>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());

const readSaved = (): { id: string; expiresAt: number }[] => {
  try { return (JSON.parse(localStorage.getItem(LIVE_KEY) || '[]') as { id: string; expiresAt: number }[]).filter(row => row && typeof row.id === 'string' && row.expiresAt > Date.now()); }
  catch { return []; }
};
const writeSaved = () => {
  try { localStorage.setItem(LIVE_KEY, JSON.stringify([...watches.values()].map(watch => ({ id: watch.id, expiresAt: watch.expiresAt })))); } catch { /* storage blocked */ }
};
const metresBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
};

/** Stop sending (this phone only; the server is told separately by stopLiveSharing). */
function dropWatch(id: string) {
  const watch = watches.get(id);
  if (!watch) return;
  if (watch.watchId !== null) navigator.geolocation?.clearWatch(watch.watchId);
  window.clearTimeout(watch.timer);
  window.clearTimeout(watch.later);
  watches.delete(id);
  writeSaved();
  changed();
}

async function sendPosition(watch: Watch, position: { lat: number; lng: number; accuracy: number }) {
  if (!watches.has(watch.id)) return;
  const now = Date.now();
  const last = watch.last;
  // Too soon (or still sending): keep the newest spot and send it when the wait is over, so the last move is never lost.
  if (watch.sending || (last && now - last.at < MIN_GAP_MS)) {
    const moved = !last || !Number.isFinite(last.lat) || metresBetween(last, position) >= MIN_MOVE_M;
    if (!moved) return;
    watch.pending = position;
    window.clearTimeout(watch.later);
    const wait = Math.max(1000, (last ? last.at + MIN_GAP_MS : now) - now + 50);
    watch.later = window.setTimeout(() => { const next = watch.pending; watch.pending = null; if (next) void sendPosition(watch, next); }, wait);
    return;
  }
  if (last && now - last.at < HEARTBEAT_MS && metresBetween(last, position) < MIN_MOVE_M) return;
  watch.sending = true;
  try {
    const res = await fetch(apiUrl(`/api/chat-cards/${encodeURIComponent(watch.id)}/live`), { method: 'POST', headers: await privateHeaders(), body: JSON.stringify({ lat: position.lat, lng: position.lng, accuracy: position.accuracy }) });
    if (res.status === 410 || res.status === 404 || res.status === 403) { dropWatch(watch.id); return; }
    if (res.ok) watch.last = { lat: position.lat, lng: position.lng, at: now };
  } catch { /* offline: the next position tries again */ }
  finally { watch.sending = false; }
}

/** Start (or resume after reopening the app) sending my live location for this message. */
export function startLiveSharing(id: string, expiresAt: number) {
  if (watches.has(id) || expiresAt <= Date.now() || typeof navigator === 'undefined' || !navigator.geolocation) return;
  const watch: Watch = { id, expiresAt, watchId: null, timer: 0, last: { lat: NaN, lng: NaN, at: Date.now() }, sending: false, pending: null, later: 0 };
  watch.timer = window.setTimeout(() => dropWatch(id), Math.min(expiresAt - Date.now(), 2 ** 31 - 1));
  watch.watchId = navigator.geolocation.watchPosition(
    position => void sendPosition(watch, { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy }),
    error => { if (error.code === 1) dropWatch(id); },
    { enableHighAccuracy: true, maximumAge: 10_000, timeout: 60_000 }
  );
  watches.set(id, watch);
  writeSaved();
  changed();
}

/** Stop sharing now: this phone stops sending and the server ends the session for everyone. */
export async function stopLiveSharing(id: string) {
  dropWatch(id);
  await call(`/api/chat-cards/${encodeURIComponent(id)}/stop-live`, 'POST', {}, 'Could not stop sharing. Please try again.');
}

/** Sharing ended elsewhere (time ran out, stopped on another phone): stop the watch here too. */
export const forgetLiveSharing = (id: string) => dropWatch(id);
export const isSendingLive = (id: string) => watches.has(id);
export function onLiveSharingChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

/** Opening Echat Chat again: carry on with sharing that has not ended yet (only if location is still allowed). */
export async function resumeLiveSharing() {
  const saved = readSaved();
  if (!saved.length) { try { localStorage.removeItem(LIVE_KEY); } catch { /* storage blocked */ } return; }
  if ((await locationPermission()) === 'denied') return;
  saved.forEach(row => startLiveSharing(row.id, row.expiresAt));
}
/** Logging out: never keep sending a position for the account that left. */
export function stopAllLiveWatches() {
  [...watches.keys()].forEach(dropWatch);
  try { localStorage.removeItem(LIVE_KEY); } catch { /* storage blocked */ }
}

// ---------- Contacts ----------
/** A shared contact again, for Forward (an Echat account goes by its id, so its privacy rules still apply). */
export const contactAsDraft = (contact: ChatContact): ContactDraft | null =>
  contact.kind === 'echat' ? (contact.userId ? { kind: 'echat', userId: contact.userId } : null)
    : contact.phones?.length ? { kind: 'phone', name: contact.name, phones: contact.phones, ...(contact.email ? { email: contact.email } : {}) } : null;

const vcardText = (value: string) => value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
/** A vCard (.vcf) any phone's Contacts app can open. Echat accounts get their Echat link instead of a number. */
export function contactVcard(contact: ChatContact): string {
  const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${vcardText(contact.name)}`, `N:${vcardText(contact.name)};;;;`];
  (contact.phones || []).forEach(phone => lines.push(`TEL;TYPE=CELL:${phone.replace(/[^\d+]/g, '')}`));
  if (contact.email) lines.push(`EMAIL:${vcardText(contact.email)}`);
  if (contact.kind === 'echat' && contact.userId) lines.push(`URL:${window.location.origin}/profile/${encodeURIComponent(contact.userId)}`, 'NOTE:Echat account');
  lines.push('END:VCARD');
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Save Contact: the phone's share sheet with the .vcf file where it can (Android, iPhone), else the file is
 * downloaded. Returns what happened, so the app can say what to do next.
 */
export async function saveContactCard(contact: ChatContact): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const name = `${contact.name.replace(/[^\w\s-]/g, '').trim().slice(0, 40) || 'contact'}.vcf`;
  const file = new File([contactVcard(contact)], name, { type: 'text/vcard' });
  const nav = navigator as Navigator & { canShare?: (data: { files: File[] }) => boolean };
  if (nav.canShare?.({ files: [file] }) && navigator.share) {
    try { await navigator.share({ files: [file], title: contact.name }); return 'shared'; }
    catch (error) { if ((error as Error).name === 'AbortError') return 'cancelled'; }
  }
  const url = URL.createObjectURL(file);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return 'downloaded';
}

/** Invite someone who is not on Echat: the phone's share sheet, else the invitation is copied. */
export async function inviteToEchat(name: string): Promise<'shared' | 'copied' | 'cancelled' | 'failed'> {
  const url = `${window.location.origin}/chat`;
  const text = `Hi ${name.split(' ')[0] || ''}, join me on Echat Chat: ${url}`.replace('Hi ,', 'Hi,');
  if (navigator.share) {
    try { await navigator.share({ title: 'Join me on Echat', text, url }); return 'shared'; }
    catch (error) { if ((error as Error).name === 'AbortError') return 'cancelled'; }
  }
  try { await navigator.clipboard.writeText(text); return 'copied'; } catch { return 'failed'; }
}

/** The phone's own contact picker (Chrome on Android). Other browsers: false (no pretending). */
export const phoneContactsSupported = () => typeof navigator !== 'undefined' && 'contacts' in navigator && typeof window !== 'undefined' && 'ContactsManager' in window;
export type PhonePickProblem = 'denied' | 'unsupported' | 'failed';
export class PhonePickError extends Error { constructor(readonly problem: PhonePickProblem) { super(problem); } }
/** Opens the picker. Only the contacts the person ticks come back; the rest of the address book never leaves the phone. */
export async function pickPhoneContacts(): Promise<{ name: string; phones: string[]; email?: string }[]> {
  if (!phoneContactsSupported()) throw new PhonePickError('unsupported');
  const contacts = (navigator as Navigator & { contacts: { select(props: string[], options: { multiple: boolean }): Promise<{ name?: string[]; tel?: string[]; email?: string[] }[]> } }).contacts;
  try {
    const picked = await contacts.select(['name', 'tel', 'email'], { multiple: true });
    return picked.map(item => ({ name: (item.name?.[0] || '').trim(), phones: [...new Set((item.tel || []).map(phone => phone.trim()).filter(Boolean))].slice(0, 3), ...(item.email?.[0] ? { email: item.email[0] } : {}) }))
      .filter(item => item.phones.length > 0);
  } catch (error) {
    const name = (error as Error).name;
    throw new PhonePickError(name === 'SecurityError' || name === 'NotAllowedError' ? 'denied' : 'failed');
  }
}
export const phoneDigits = (value: string) => value.replace(/\D/g, '');
export const validPhone = (value: string) => { const digits = phoneDigits(value); return digits.length >= 5 && digits.length <= 15; };
