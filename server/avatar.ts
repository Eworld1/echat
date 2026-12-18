/**
 * Generated placeholders (no stock photos, no external requests): a colored circle with the person's
 * or page's initials, and a soft gradient for covers. Shown only until the user picks a real image.
 */
const PALETTE = ['#2563EB', '#7C3AED', '#DB2777', '#EA580C', '#059669', '#0891B2', '#4F46E5', '#CA8A04'];

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

function toDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = Array.from(parts[0])[0] ?? '?';
  const last = parts.length > 1 ? Array.from(parts[parts.length - 1])[0] : '';
  return (first + last).toUpperCase();
}

/**
 * No generated avatars (no initials pictures, no AI / stock faces): a person without an uploaded photo
 * has an EMPTY avatar, and the app shows the Facebook-style grey person icon. Kept as a function so
 * older callers still compile.
 */
export function initialsAvatar(name: string): string {
  void name;
  return '';
}

/**
 * Stock / generated pictures that are NOT a real uploaded photo: demo stock portraits (Unsplash),
 * avatar generators (DiceBear, Pravatar, RandomUser, UI Avatars, RoboHash, ThisPersonDoesNotExist…)
 * and our old initials pictures. Treated as "no photo".
 */
const PLACEHOLDER_AVATAR = /^https?:\/\/([a-z0-9-]+\.)*(unsplash\.com|dicebear\.com|pravatar\.cc|randomuser\.me|ui-avatars\.com|robohash\.org|thispersondoesnotexist\.com|generated\.photos|picsum\.photos|placehold\.co|placeholder\.com|boringavatars\.com|avatars\.dicebear\.com)\//i;
export function isPlaceholderAvatar(url?: string | null): boolean {
  const value = String(url || '').trim();
  if (!value) return false;
  if (PLACEHOLDER_AVATAR.test(value)) return true;
  // Our old generated initials pictures (an SVG with letters in it).
  if (/^data:image\/svg\+xml/i.test(value)) return /%3Ctext|<text/i.test(value);
  return false;
}
/** The real uploaded photo, or '' (shown as the grey person icon). */
export const realAvatar = (url?: string | null): string => (isPlaceholderAvatar(url) ? '' : String(url || ''));

/** Privacy > Profile photo: 'public' (everyone), 'friends', or 'only_me' (nobody else). */
export type PhotoAudience = 'public' | 'friends' | 'only_me';
export const photoAudience = (user: { privacySettings?: { profilePhotoVisibility?: unknown } | null }): PhotoAudience => {
  const value = user.privacySettings?.profilePhotoVisibility;
  return value === 'friends' || value === 'only_me' ? value : 'public';
};
/**
 * The photo to COPY onto things other people see (posts, reels, stories, comments, live chat, listings).
 * A copy can't check who is looking, so it carries the photo only when everyone may see it.
 */
export const sharedAvatar = (user: { avatar?: string | null; privacySettings?: { profilePhotoVisibility?: unknown } | null }): string =>
  photoAudience(user) === 'public' ? realAvatar(user.avatar) : '';

export function gradientCover(seed: string): string {
  const h = hash(seed || 'echat');
  const a = PALETTE[h % PALETTE.length];
  const b = PALETTE[(h >> 3) % PALETTE.length];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/>` +
    `<stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="1200" height="400" fill="url(#g)"/></svg>`;
  return toDataUrl(svg);
}

/** True when the value is one of our generated placeholders (not a user-chosen photo). */
export function isGeneratedImage(url?: string): boolean {
  return !url || url.startsWith('data:image/svg+xml');
}
