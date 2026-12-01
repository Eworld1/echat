// TEMP DISABLED FOR V2 ROLLBACK: set true to restore the existing V2 route entry.
export const ECHAT_V2_ENABLED = false;
export const ECHAT_V2_DEFAULT = 'classic' as const;
export const ECHAT_CLASSIC_ENABLED = true;

export const GO_LIVE = {
  enabledFor: 'admins_and_approved_users',
  developerRoles: ['developer', 'admin', 'super_admin', 'owner'] as const,
  message: 'Ask an admin for Go Live access. You can go live as soon as you are approved.'
} as const;


type GoLiveUser = { role?: string; isAdmin?: boolean; isDeveloper?: boolean; liveAccess?: string; isBlocked?: boolean };
/** Go Live rule: admins always, everyone else only after an admin approves them. Account age does not matter. */
export function getGoLiveEligibility(user: GoLiveUser) {
  const developer = Boolean(user.isDeveloper || user.isAdmin || GO_LIVE.developerRoles.some(role => role === user.role));
  const blocked = Boolean(user.isBlocked || user.liveAccess === 'blocked');
  const approved = user.liveAccess === 'approved';
  return { developer, approved, blocked, canGoLive: developer || (!blocked && approved) };
}
