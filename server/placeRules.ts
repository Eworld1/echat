import crypto from 'crypto';
import type { Group, Page, PlaceRole } from './types.js';

/**
 * Who may do what on a Page / Group (like Facebook):
 *  - Owner: everything (only the owner deletes it, transfers it, hides it, adds / removes admins).
 *  - Admin: post, approve, delete posts, manage members, change settings, add moderators / editors.
 *  - Moderator: approve posts, delete comments and posts, ban / mute members. No settings.
 *  - Editor (Pages): post as the page only.
 * The app developer (super admin) acts as an admin everywhere.
 */
export type Place = Page | Group;
export type Level = 'owner' | PlaceRole | 'none';

type UserLike = { id: string; role?: string } | null | undefined;
const isSuper = (user: UserLike) => Boolean(user && (user.role === 'developer' || user.role === 'super_admin'));

export function levelOf(place: Place, user: UserLike): Level {
  if (!user) return 'none';
  if (place.ownerId === user.id) return 'owner';
  const role = place.roles?.[user.id];
  if (role) return role;
  return isSuper(user) ? 'admin' : 'none';
}
/** Settings, member management, pin. */
export const canManage = (place: Place, user: UserLike) => ['owner', 'admin'].includes(levelOf(place, user));
/** Approve / decline / delete posts and comments, ban / mute, join requests. */
export const canModerateLevel = (place: Place, user: UserLike) => ['owner', 'admin', 'moderator'].includes(levelOf(place, user));
/** Post as the Page itself. */
export const canPostAsPage = (place: Place, user: UserLike) => ['owner', 'admin', 'editor'].includes(levelOf(place, user));
export const isOwner = (place: Place, user: UserLike) => Boolean(user && place.ownerId === user.id);

/** Blocked or banned people can't see, follow / join, like or comment. */
export const isShutOut = (place: Place, userId?: string | null) => Boolean(userId && ((place.blocked || []).includes(userId) || (place.banned || []).includes(userId)));
export function mutedUntil(place: Place, userId?: string | null): number {
  if (!userId) return 0;
  const until = place.muted?.[userId] || 0;
  return until > Date.now() ? until : 0;
}

// Words that are always blocked when the Profanity filter is ON (lower case, whole words).
const BAD_WORDS = [
  'fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'pussy', 'cunt', 'whore', 'slut', 'nigger', 'nigga', 'faggot', 'retard',
  // Krio
  'yu mama', 'yu mama pima', 'pima', 'kpako', 'yeyebo'
];
const BAD_RE = new RegExp(`(^|[^\\p{L}])(${BAD_WORDS.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|')})(?=$|[^\\p{L}])`, 'iu');
export const hasBadWords = (text: string) => BAD_RE.test(text || '');
const LINK_RE = /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|sl|io|me|co|info|biz|xyz|app|link|ly)\b/i;
export const hasLink = (text: string) => LINK_RE.test(text || '');

/** Content rules for a member's text (post or comment). Returns the message to show, or ''. */
export function contentProblem(place: Place, user: UserLike, text: string, kind: 'page' | 'group'): string {
  if (canModerateLevel(place, user)) return '';
  if (place.profanityFilter && hasBadWords(text)) return `Your text has words that are not allowed on this ${kind}.`;
  if (kind === 'group' && (place as Group).blockLinks && hasLink(text)) return 'Links are not allowed in this group.';
  return '';
}

/** Activity log line (kept: newest 500). Nobody can delete it. */
export function logActivity(place: Place, actor: { id: string; name?: string }, action: string, detail?: string) {
  const entry = { id: 'act_' + crypto.randomBytes(5).toString('hex'), actorId: actor.id, actorName: actor.name || 'Echat member', action, ...(detail ? { detail: detail.slice(0, 200) } : {}), at: Date.now() };
  place.activity = [entry, ...(place.activity || [])].slice(0, 500);
}

/** Short device name from the browser's user agent, e.g. "Android phone (Chrome)". */
export function deviceName(userAgent: string): string {
  const ua = userAgent || '';
  const os = /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad' : /Android/i.test(ua) ? 'Android phone' : /Windows/i.test(ua) ? 'Windows computer' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux computer' : 'a new device';
  const browser = /EdgA?\//i.test(ua) ? 'Edge' : /OPR\/|Opera/i.test(ua) ? 'Opera' : /SamsungBrowser/i.test(ua) ? 'Samsung Internet' : /Chrome\//i.test(ua) ? 'Chrome' : /Firefox\//i.test(ua) ? 'Firefox' : /Safari\//i.test(ua) ? 'Safari' : '';
  return browser ? `${os} (${browser})` : os;
}
