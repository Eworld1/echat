/**
 * My own Privacy choices that the app needs when it SAVES something other people will see:
 * - Profile photo: copies of my photo (on stories, reels, comments, live chat) are left empty unless
 *   everyone may see my photo. The server checks every profile it sends; this keeps new copies clean too.
 * - Status: my new 24-hour stories go to my friends, or to no one (Only Me).
 * Kept up to date by AuthContext from the signed-in account.
 */
let mine: { id: string; photo: string; status: string } | null = null;

export function rememberMyPrivacy(user: { id: string; firebaseUid?: string; privacySettings?: Record<string, unknown> | null } | null): void {
  if (!user) { mine = null; return; }
  const p = user.privacySettings || {};
  mine = { id: user.id, photo: String(p.profilePhotoVisibility || 'public'), status: String(p.statusVisibility || 'friends') };
}

/** The photo to copy onto something others see: '' while my profile photo is not shown to everyone. */
export function shareableAvatar(avatar: string | null | undefined): string {
  if (mine && mine.photo !== 'public') return '';
  return String(avatar || '');
}

/** Privacy > Status is "Only Me". */
export const statusOnlyMe = (): boolean => Boolean(mine && mine.status === 'only_me');
