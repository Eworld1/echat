import type { User } from '../types';
import { openUserProfile } from './profileNav';

/**
 * #hashtags and @mentions, like Facebook / TikTok.
 * A mention is written as "@" + the person's name with a no-break space (U+00A0) between the words,
 * so "@Elder Kamara" looks normal but stays one blue mention everywhere (posts, comments, reels, stories).
 */
export const NBSP = '\u00A0';
const NAME_PART = "[\\p{L}\\p{N}_.'’-]+";
const TOKEN = new RegExp(`(#[\\p{L}\\p{N}_]{1,40})|@(${NAME_PART}(?:\\u00A0${NAME_PART})*)`, 'gu');

export type TextPart = { kind: 'text'; text: string } | { kind: 'hashtag'; text: string; tag: string } | { kind: 'mention'; text: string; name: string };

export const mentionText = (name: string) => `@${name.trim().replace(/\s+/g, NBSP)}`;
const normal = (name: string) => name.replace(/[\s\u00A0]+/g, ' ').trim().toLowerCase();

/** Splits text into plain text, #hashtags and @mentions. */
export function splitRichText(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const at = match.index ?? 0;
    const before = at > 0 ? text[at - 1] : '';
    // Not a tag when glued to a word (emails like a@b.com, words like C#).
    if (before && /[\p{L}\p{N}_@#]/u.test(before)) continue;
    let value = match[0];
    // A sentence ending right after a tag ("…with @Elder.") keeps its dot as text.
    if (match[2]) value = value.replace(/[.'’-]+$/u, '');
    if (value.length < 2) continue;
    if (match[1] && !/\p{L}/u.test(value)) continue; // "#1" is a number, not a hashtag
    if (at > last) parts.push({ kind: 'text', text: text.slice(last, at) });
    parts.push(match[1] ? { kind: 'hashtag', text: value, tag: value.slice(1).toLowerCase() } : { kind: 'mention', text: value, name: value.slice(1).replace(/\u00A0/g, ' ') });
    last = at + value.length;
  }
  if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) });
  return parts;
}

/** Names @mentioned in a text (normal spaces). */
export const mentionedNames = (text: string) => splitRichText(text || '').filter((part): part is Extract<TextPart, { kind: 'mention' }> => part.kind === 'mention').map(part => part.name);

// ----- people picked from the @ list on this device (so the server knows exactly who) -----
const picked = new Map<string, string>();
export function rememberMention(user: Pick<User, 'id' | 'name'>): void { picked.set(normal(user.name), user.id); }
/** Ids of the people picked from the @ list whose name is in this text. */
export function mentionIdsFor(text: string): string[] {
  return [...new Set(mentionedNames(text).map(name => picked.get(normal(name))).filter((id): id is string => Boolean(id)))];
}

// ----- the member list for the @ popup (loaded once) -----
let peopleCache: Promise<User[]> | null = null;
export function loadMentionPeople(load: () => Promise<User[]>): Promise<User[]> {
  if (!peopleCache) peopleCache = load().catch(() => { peopleCache = null; return []; });
  return peopleCache;
}

/** Open the profile of a mentioned person. `known` = mentions saved with the post / comment. */
export async function openMention(name: string, known: { id: string; name: string }[] = [], load?: () => Promise<User[]>): Promise<void> {
  const key = normal(name);
  const exact = known.find(person => normal(person.name) === key)?.id || picked.get(key);
  if (exact) { openUserProfile(exact); return; }
  const people = load ? await loadMentionPeople(load) : [];
  const match = people.find(person => normal(person.name) === key);
  if (match) { openUserProfile(match.id); return; }
  window.history.pushState({ echatApp: true, tab: 'search' }, '', `/search?q=${encodeURIComponent(name)}`);
  window.dispatchEvent(new Event('echat:navigate'));
}

/** Open the page with every post that has this #hashtag. */
export function openHashtag(tag: string): void {
  const clean = tag.replace(/^#/, '').toLowerCase();
  if (!clean) return;
  window.history.pushState({ echatApp: true, tab: 'hashtag' }, '', `/hashtag/${encodeURIComponent(clean)}`);
  window.dispatchEvent(new Event('echat:navigate'));
  window.scrollTo({ top: 0 });
}
