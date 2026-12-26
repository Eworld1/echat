/**
 * Echat Live moderators: the host chooses what each moderator may do. The server checks it every time
 * (serverless/live-routes/room.ts and server.ts); the app only shows the buttons a moderator may use.
 * Moderators added before permissions existed (no list saved) keep every permission.
 */
export const LIVE_MOD_PERMS = ['delete', 'timeout', 'block', 'pin', 'slowmode', 'filter'] as const;
export type LiveModPerm = typeof LIVE_MOD_PERMS[number];

export const LIVE_MOD_PERM_LABELS: Record<LiveModPerm, string> = {
  delete: 'Delete comments',
  timeout: 'Time out people',
  block: 'Block people',
  pin: 'Pin comments',
  slowmode: 'Slow mode',
  filter: 'Chat filters'
};

/** Only known permissions, each once. */
export function cleanModPerms(value: unknown): LiveModPerm[] {
  if (!Array.isArray(value)) return [...LIVE_MOD_PERMS];
  return LIVE_MOD_PERMS.filter(perm => value.includes(perm));
}

/** May this person do `perm` in this live? Host and Echat admins always; moderators as the host chose. */
export function liveModCan(input: { userIds: string[]; hostId: string; cohosts?: unknown; modPerms?: unknown; isAdmin?: boolean }, perm: LiveModPerm): boolean {
  if (input.isAdmin) return true;
  if (input.userIds.includes(input.hostId)) return true;
  const cohosts = Array.isArray(input.cohosts) ? input.cohosts as string[] : [];
  const mod = input.userIds.find(id => cohosts.includes(id));
  if (!mod) return false;
  const perms = (input.modPerms && typeof input.modPerms === 'object' ? (input.modPerms as Record<string, unknown>)[mod] : undefined);
  return perms === undefined ? true : Array.isArray(perms) && perms.includes(perm);
}
