/**
 * Echat Channels (Echat Chat > Updates). Talks to the server routes in server/channels.ts.
 * Only Echat Chat uses this; the main Echat app has no Channels.
 */
import { apiUrl } from './apiBase';
import { privateHeaders, readResponse } from './api';

export const CHANNEL_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏'] as const;
/** Live channel changes from the server (socket) are passed on as this window event. */
export const CHANNEL_EVENT = 'echat:channel-event';

export interface ChannelPerson { id: string; name: string; avatar: string }
export interface Channel {
  id: string; name: string; description: string; photo: string;
  followerCount: number; postCount: number; lastPostAt: number; lastPostPreview: string; createdAt: number;
  status: 'active' | 'suspended';
  role: 'owner' | 'admin' | null; following: boolean; notify: 'all' | 'muted'; unread: number;
  owner?: ChannelPerson; admins?: ChannelPerson[];
}
export interface ChannelMedia { url: string; kind: 'image' | 'video' | 'document'; name?: string; mimeType?: string; size?: number }
export interface ChannelPost {
  id: string; channelId: string; text: string; media: ChannelMedia[];
  reactions: Record<string, number>; myReaction: string | null; createdAt: number; editedAt?: number;
  author?: ChannelPerson; canEdit?: boolean; canDelete?: boolean;
}
/** A channel status: photo, video or text shared by a channel for 24 hours (separate from personal statuses). */
export interface ChannelStatus {
  id: string; channelId: string; kind: 'text' | 'image' | 'video';
  text: string; background: string; media: { url: string; kind: 'image' | 'video' } | null;
  createdAt: number; expiresAt: number; canDelete?: boolean;
}
export interface ChannelStatusGroup { channel: { id: string; name: string; photo: string; role: Channel['role'] }; statuses: ChannelStatus[] }
export type ChannelStatusInput = { kind: 'text'; text: string; background: string } | { kind: 'image' | 'video'; text: string; media: { url: string; kind: 'image' | 'video' } };
export interface ChannelEventDetail {
  type: 'channel_status' | 'channel_post' | 'channel_post_updated' | 'channel_post_deleted' | 'channel_post_reactions' | 'channel_updated' | 'channel_deleted';
  channelId: string; post?: ChannelPost; postId?: string; reactions?: Record<string, number>;
}
export const REPORT_REASONS: { id: string; label: string }[] = [
  { id: 'spam', label: 'Spam' },
  { id: 'scam', label: 'Scam or fraud' },
  { id: 'violence', label: 'Violence or threats' },
  { id: 'hate', label: 'Hate speech' },
  { id: 'nudity', label: 'Nudity or sexual content' },
  { id: 'false_information', label: 'False information' },
  { id: 'impersonation', label: 'Pretending to be someone else' },
  { id: 'other', label: 'Something else' }
];

async function channelCall<T>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', body?: Record<string, unknown>, fallback = 'Could not load channels. Please try again.'): Promise<T> {
  const res = await fetch(apiUrl(`/api/channels${path}`), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, fallback);
}
const at = (id: string) => `/${encodeURIComponent(id)}`;

export const channelsApi = {
  async mine(): Promise<Channel[]> {
    const list = (await channelCall<{ channels: Channel[] }>('/mine')).channels || [];
    rememberManagedChannels(list);
    return list;
  },
  async discover(q = ''): Promise<Channel[]> { return (await channelCall<{ channels: Channel[] }>(`/discover${q ? `?q=${encodeURIComponent(q)}` : ''}`)).channels || []; },
  async get(id: string): Promise<Channel> { return (await channelCall<{ channel: Channel }>(at(id))).channel; },
  async create(input: { name: string; description: string; photo?: string }): Promise<Channel> {
    return (await channelCall<{ channel: Channel }>('', 'POST', input, 'Could not make the channel. Please try again.')).channel;
  },
  async update(id: string, change: Partial<Pick<Channel, 'name' | 'description' | 'photo'>>): Promise<Channel> {
    return (await channelCall<{ channel: Channel }>(at(id), 'PATCH', change, 'Could not save. Please try again.')).channel;
  },
  async remove(id: string): Promise<void> { await channelCall(at(id), 'DELETE', undefined, 'Could not delete the channel. Please try again.'); },
  async follow(id: string): Promise<Channel> { return (await channelCall<{ channel: Channel }>(`${at(id)}/follow`, 'POST', {}, 'Could not follow. Please try again.')).channel; },
  async unfollow(id: string): Promise<Channel> { return (await channelCall<{ channel: Channel }>(`${at(id)}/follow`, 'DELETE', undefined, 'Could not unfollow. Please try again.')).channel; },
  async setNotify(id: string, notify: 'all' | 'muted'): Promise<Channel> {
    return (await channelCall<{ channel: Channel }>(`${at(id)}/notifications`, 'PATCH', { notify }, 'Could not save. Please try again.')).channel;
  },
  async seen(id: string): Promise<void> { await channelCall(`${at(id)}/seen`, 'POST', {}); },
  /** Owner / admins: followers and activity of the last days. */
  async insights(id: string): Promise<ChannelInsights> { return channelCall<ChannelInsights>(`${at(id)}/insights`, 'GET', undefined, 'Could not load insights. Please try again.'); },
  async posts(id: string, before?: number): Promise<{ posts: ChannelPost[]; hasMore: boolean; suspended?: boolean }> {
    const data = await channelCall<{ posts: ChannelPost[]; hasMore?: boolean; suspended?: boolean }>(`${at(id)}/posts${before ? `?before=${before}` : ''}`, 'GET', undefined, 'Could not load updates. Please try again.');
    return { posts: data.posts || [], hasMore: data.hasMore === true, suspended: data.suspended === true };
  },
  async post(id: string, input: { text: string; media: ChannelMedia[]; clientId: string }): Promise<ChannelPost> {
    return (await channelCall<{ post: ChannelPost }>(`${at(id)}/posts`, 'POST', input as unknown as Record<string, unknown>, 'Could not post the update. Please try again.')).post;
  },
  async editPost(id: string, postId: string, text: string): Promise<ChannelPost> {
    return (await channelCall<{ post: ChannelPost }>(`${at(id)}/posts${at(postId)}`, 'PATCH', { text }, 'Could not save the change. Please try again.')).post;
  },
  async deletePost(id: string, postId: string): Promise<void> { await channelCall(`${at(id)}/posts${at(postId)}`, 'DELETE', undefined, 'Could not delete the update. Please try again.'); },
  async react(id: string, postId: string, emoji: string | null): Promise<{ reactions: Record<string, number>; myReaction: string | null }> {
    return channelCall(`${at(id)}/posts${at(postId)}/react`, 'POST', { emoji }, 'Could not react. Please try again.');
  },
  async followers(id: string, q: string): Promise<ChannelPerson[]> {
    return (await channelCall<{ people: ChannelPerson[] }>(`${at(id)}/followers?q=${encodeURIComponent(q)}`)).people || [];
  },
  async addAdmin(id: string, userId: string): Promise<Channel> { return (await channelCall<{ channel: Channel }>(`${at(id)}/admins`, 'POST', { userId }, 'Could not add the admin. Please try again.')).channel; },
  async removeAdmin(id: string, userId: string): Promise<Channel> { return (await channelCall<{ channel: Channel }>(`${at(id)}/admins${at(userId)}`, 'DELETE', undefined, 'Could not remove the admin. Please try again.')).channel; },
  /** Active channel statuses from channels I follow or run (expired ones are never sent). */
  async statuses(): Promise<ChannelStatusGroup[]> { return (await channelCall<{ channels: ChannelStatusGroup[] }>('/statuses', 'GET', undefined, 'Could not load channel statuses.')).channels || []; },
  async addStatus(id: string, input: ChannelStatusInput & { clientId: string }): Promise<ChannelStatus> {
    return (await channelCall<{ status: ChannelStatus }>(`${at(id)}/statuses`, 'POST', input as unknown as Record<string, unknown>, 'Could not share the channel status. Please try again.')).status;
  },
  async deleteStatus(id: string, statusId: string): Promise<void> { await channelCall(`${at(id)}/statuses${at(statusId)}`, 'DELETE', undefined, 'Could not delete the status. Please try again.'); },
  async report(id: string, reason: string, note: string, postId?: string): Promise<{ already?: boolean }> {
    return channelCall(`${at(id)}/report`, 'POST', { reason, note, ...(postId ? { postId } : {}) }, 'Could not send the report. Please try again.');
  }
};

/** The channels I run (owner / admin, active), remembered on this phone (id, name, photo only) so a channel
 * status can be written with no connection. Per account; refreshed every time the list loads. */
export type ManagedChannel = Pick<Channel, 'id' | 'name' | 'photo'>;
const managedKey = () => `echat_managed_channels:${typeof localStorage !== 'undefined' ? localStorage.getItem('echat_user_id') || '' : ''}`;
export function rememberManagedChannels(list: Channel[]) {
  try { localStorage.setItem(managedKey(), JSON.stringify(list.filter(item => (item.role === 'owner' || item.role === 'admin') && item.status === 'active').slice(0, 50).map(({ id, name, photo }) => ({ id, name, photo })))); } catch { /* storage unavailable */ }
}
export function rememberedManagedChannels(): ManagedChannel[] | null {
  try { const list = JSON.parse(localStorage.getItem(managedKey()) || 'null'); return Array.isArray(list) ? list.filter(item => item && typeof item.id === 'string') : null; } catch { return null; }
}

export const newChannelClientId = () => `ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/* ---------- Echat team: channel reports (Echat Chat > Settings > Channel reports) ---------- */
export type ModerationAction = 'dismiss' | 'delete_post' | 'warn' | 'suspend' | 'remove';
export interface ChannelReport {
  id: string; createdAt: number; reason: string; note: string; snapshot: string;
  kind: 'post' | 'channel'; postId: string; postState: 'live' | 'hidden' | 'deleted' | null;
  status: 'new' | 'handled'; outcome: ModerationAction | 'closed' | null;
  handledAt: number | null; handledBy: ChannelPerson | null;
  reporter: ChannelPerson;
  channel: { id: string; name: string; photo: string; status: 'active' | 'suspended' | 'deleted'; owner: ChannelPerson | null; followerCount: number; warnings: number };
  history: { id: string; action: string; note: string; at: number; admin: ChannelPerson }[];
}
export type ReportFilter = 'all' | 'new' | 'handled';

/** Echat team accounts (the server checks again on every request). */
export const isEchatTeam = (user?: { role?: string; isAdmin?: boolean } | null) => Boolean(user && (['developer', 'super_admin', 'admin'].includes(String(user.role)) || user.isAdmin === true));

async function adminCall<T>(path: string, method: 'GET' | 'POST' = 'GET', body?: Record<string, unknown>, fallback = 'Could not load reports. Please try again.'): Promise<T> {
  const res = await fetch(apiUrl(`/api/admin/channels${path}`), { method, headers: await privateHeaders(), cache: 'no-store', ...(body ? { body: JSON.stringify(body) } : {}) });
  return readResponse<T>(res, fallback);
}
export const channelReportsApi = {
  async list(filter: ReportFilter): Promise<{ reports: ChannelReport[]; counts: { new: number; handled: number } }> {
    const data = await adminCall<{ reports: ChannelReport[]; counts: { new: number; handled: number } }>(`/reports?filter=${filter}`);
    return { reports: data.reports || [], counts: data.counts || { new: 0, handled: 0 } };
  },
  async count(): Promise<number> { return Number((await adminCall<{ new: number }>('/reports/count')).new) || 0; },
  async act(reportId: string, action: ModerationAction, note = ''): Promise<{ report: ChannelReport; new: number }> {
    return adminCall(`/reports/${encodeURIComponent(reportId)}/action`, 'POST', { action, note }, 'Could not do this. Please try again.');
  }
};

export interface ChannelInsights { followers: number; newFollowers7: number; newFollowers30: number; updates: number; updates7: number; reactions7: number }
/** The link that opens a channel in Echat Chat (people who don't follow it yet can follow from there). */
export const channelLink = (id: string) => `${window.location.origin}/chat?channel=${encodeURIComponent(id)}`;
