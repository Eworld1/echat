/**
 * The last posts / people this phone showed, kept on the phone (per signed-in person). Pages show them at
 * once while fresh data loads, so a slow or busy server (for example during an update) never shows an
 * empty feed or makes friends "disappear". Fresh data always replaces it as soon as it arrives.
 */
const PREFIX = 'echat_last_';
/** Keep the copy small: phones have little storage and slow data. */
const MAX_CHARS = 400_000;

const keyFor = (name: string, userId: string) => `${PREFIX}${name}_${userId}`;

export function readLastSeen<T>(name: string, userId: string | undefined | null): T[] {
  if (!userId || typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(keyFor(name, userId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch {
    return [];
  }
}

export function saveLastSeen<T>(name: string, userId: string | undefined | null, items: T[], limit: number): void {
  if (!userId || typeof window === 'undefined' || !Array.isArray(items) || items.length === 0) return;
  try {
    let list = items.slice(0, limit);
    let raw = JSON.stringify(list);
    // Too big (many long comments)? Keep fewer items rather than nothing.
    while (raw.length > MAX_CHARS && list.length > 1) {
      list = list.slice(0, Math.ceil(list.length / 2));
      raw = JSON.stringify(list);
    }
    if (raw.length <= MAX_CHARS) window.localStorage.setItem(keyFor(name, userId), raw);
  } catch {
    /* storage full or private mode: the page still works, just without the saved copy */
  }
}
