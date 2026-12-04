/**
 * Generated placeholders (no stock photos, no external requests): a colored circle with the person's
 * or page's initials, and a soft gradient for covers. Shown only until the user picks a real image.
 */
import { assetUrl } from '../services/apiBase';

function toDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** "Elvera Smith" → "ES" (first + last name); one name → its first 2 letters: "Elder" → "EL". */
export function initialsOf(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return Array.from(parts[0]).slice(0, 2).join('').toUpperCase();
  return (Array.from(parts[0])[0] + Array.from(parts[parts.length - 1])[0]).toUpperCase();
}

/**
 * Facebook-style default profile picture for people who have not uploaded a photo: light grey circle
 * (#D8DADF) with a white person (head + shoulders). The person shape is the standard Material Icons
 * "person" icon (not a drawing, not a face, no initials). PERMANENT: never generate faces / AI avatars.
 */
export const DEFAULT_AVATAR_BG = '#D8DADF';
export const PERSON_ICON_PATH = 'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z';
/** Bigger, lower person (shoulders reach the bottom edge), like Facebook's default picture. */
export const PERSON_ICON_TRANSFORM = 'translate(12 14.6) scale(1.2) translate(-12 -12)';
export const DEFAULT_AVATAR = toDataUrl(
  `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 24 24">` +
  `<rect width="24" height="24" fill="${DEFAULT_AVATAR_BG}"/>` +
  `<path fill="#FFFFFF" transform="${PERSON_ICON_TRANSFORM}" d="${PERSON_ICON_PATH}"/></svg>`
);

/** Kept for older callers: there are no initials pictures any more, only the grey person icon. */
export function initialsAvatar(name: string): string {
  void name;
  return DEFAULT_AVATAR;
}

/**
 * Stock / generated pictures that are NOT a real uploaded photo: demo stock portraits (Unsplash),
 * avatar generators (DiceBear, Pravatar, RandomUser, UI Avatars, RoboHash, ThisPersonDoesNotExist…)
 * and our old initials pictures. They are shown as the grey person icon.
 */
const PLACEHOLDER_AVATAR = /^https?:\/\/([a-z0-9-]+\.)*(unsplash\.com|dicebear\.com|pravatar\.cc|randomuser\.me|ui-avatars\.com|robohash\.org|thispersondoesnotexist\.com|generated\.photos|picsum\.photos|placehold\.co|placeholder\.com|boringavatars\.com)\//i;
export function isPlaceholderAvatar(url?: string | null): boolean {
  const value = String(url || '').trim();
  if (!value) return false;
  if (PLACEHOLDER_AVATAR.test(value)) return true;
  if (/^data:image\/svg\+xml/i.test(value)) return true; // generated SVGs (old initials, our default)
  return false;
}

/** Placeholder cover when someone has no cover photo: flat light grey, like Facebook (no gradient). */
export function gradientCover(seed: string): string {
  void seed;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400"><rect width="1200" height="400" fill="#DADDE1"/></svg>`;
  return toDataUrl(svg);
}

/** True when the value is one of our generated placeholders (not a user-chosen photo). */
export function isGeneratedImage(url?: string): boolean {
  return !url || url.startsWith('data:image/svg+xml');
}

/**
 * True when a profile-photo URL can actually load. Empty / "undefined" / temporary blob: URLs and
 * old Firebase Storage links (that bucket no longer exists) are treated as "no photo".
 */
export function isUsableAvatarUrl(url?: string | null): url is string {
  if (!url || typeof url !== 'string') return false;
  const value = url.trim();
  if (!value || value === 'undefined' || value === 'null') return false;
  if (isPlaceholderAvatar(value)) return false; // stock / generated → the grey person icon
  if (value.startsWith('data:image/')) return true;
  if (value.startsWith('blob:')) return false;
  if (/firebasestorage\.googleapis\.com|\.firebasestorage\.app\/|\.appspot\.com\/o\//i.test(value)) return false;
  return /^https?:\/\//i.test(value) || value.startsWith('/');
}

/**
 * Safety net for every profile picture in the app: when an avatar image fails to load, swap it for
 * the coloured initials circle right away (never a broken-image icon). Avatars are recognised by the
 * `data-avatar` attribute or the round `rounded-full` class; the name comes from data-name or alt.
 */
export function installAvatarFallback(): void {
  if (typeof document === 'undefined') return;
  document.addEventListener('error', event => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    if (img.src.startsWith('data:image/svg+xml')) return; // already the fallback
    if (img.dataset.avatar === undefined && !img.classList.contains('rounded-full')) return;
    // A relative /uploads/… photo (or one on an old Render address) lives on the current API server:
    // try that address once before giving up.
    const raw = img.getAttribute('src') || '';
    if (img.dataset.avatarRetried !== '1' && !raw.startsWith('//')) {
      const absolute = assetUrl(raw);
      if (absolute !== raw) { img.dataset.avatarRetried = '1'; img.src = absolute; return; }
    }
    img.removeAttribute('srcset');
    img.src = DEFAULT_AVATAR;
  }, true);
  // An avatar <img> that shows a stock / generated face (old saved copies): swap in the grey person icon.
  document.addEventListener('load', event => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement) || img.src === DEFAULT_AVATAR) return;
    if (img.dataset.avatar === undefined && !img.classList.contains('rounded-full')) return;
    if (!isPlaceholderAvatar(img.getAttribute('src'))) return;
    img.removeAttribute('srcset');
    img.src = DEFAULT_AVATAR;
  }, true);
}
