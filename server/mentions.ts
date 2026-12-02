/**
 * @mentions and #hashtags in text. The app writes a mention as "@" + the person's name, with a
 * no-break space (U+00A0) between the words of the name, so "@Elder Kamara" stays one mention.
 */

const NAME_PART = "[\\p{L}\\p{N}_.'’-]+";
/** "@Name" not preceded by a letter/number (so emails like a@b.com are not mentions). */
export const MENTION_PATTERN = new RegExp(`(^|[^\\p{L}\\p{N}_@])@(${NAME_PART}(?:\\u00A0${NAME_PART})*)`, 'gu');

export const normalizeName = (name: string) => name.replace(/[\s\u00A0]+/g, ' ').trim().toLowerCase();

/** The names @mentioned in a text, lower case, with normal spaces. */
export function mentionedNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of String(text || '').matchAll(MENTION_PATTERN)) names.add(normalizeName(match[2].replace(/[.'’-]+$/u, '')));
  return names;
}

interface Person { id: string; name: string }

/**
 * Who is really mentioned: ids the app sent whose name is in the text, plus any typed name that
 * matches exactly one member. Never the author, at most 20.
 */
export function resolveMentions<U extends Person>(text: string, requestedIds: unknown, authorId: string, findById: (id: string) => U | undefined | null, allUsers: () => U[], allowed: (user: U) => boolean): Person[] {
  const names = mentionedNames(text);
  if (!names.size) return [];
  const found = new Map<string, Person>();
  const wanted = Array.isArray(requestedIds) ? [...new Set(requestedIds.filter((id): id is string => typeof id === 'string'))].slice(0, 30) : [];
  for (const id of wanted) {
    const user = findById(id);
    if (user && user.id !== authorId && names.has(normalizeName(user.name)) && allowed(user)) found.set(user.id, { id: user.id, name: user.name });
  }
  const covered = new Set([...found.values()].map(person => normalizeName(person.name)));
  const left = [...names].filter(name => !covered.has(name));
  if (left.length) {
    const users = allUsers();
    for (const name of left) {
      const same = users.filter(user => normalizeName(user.name) === name);
      if (same.length === 1 && same[0].id !== authorId && allowed(same[0])) found.set(same[0].id, { id: same[0].id, name: same[0].name });
    }
  }
  return [...found.values()].slice(0, 20);
}

/** True when the text has this #hashtag (any letter case). */
export function hasHashtag(text: string, tag: string): boolean {
  const clean = tag.replace(/^#/, '').toLowerCase();
  if (!clean) return false;
  for (const match of String(text || '').matchAll(/#([\p{L}\p{N}_]{1,40})/gu)) if (match[1].toLowerCase() === clean) return true;
  return false;
}
