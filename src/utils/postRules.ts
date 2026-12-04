/**
 * Which actions a post offers, decided by its type (not by hiding buttons with CSS).
 * Profile picture posts ("[Name] updated their profile picture") get Like + Comment only, like Facebook:
 * no Share button, no Share icon, no share count, anywhere (Feed, Profile, viewers).
 * Normal posts keep Like + Comment + Share.
 */
export const PROFILE_PICTURE_POST_TYPES = ['profile_picture_update', 'profile_picture'] as const;

export const isProfilePicturePost = (post: { type?: string | null } | null | undefined): boolean =>
  Boolean(post?.type && (PROFILE_PICTURE_POST_TYPES as readonly string[]).includes(post.type));

export const canSharePost = (post: { type?: string | null } | null | undefined): boolean => !isProfilePicturePost(post);
