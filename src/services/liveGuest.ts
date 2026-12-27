import { apiUrl } from './apiBase';
import { readResponse } from './api';
import type { PublicLive } from './liveConnect';

/**
 * Watching a Link access live WITHOUT an Echat account (only when the broadcaster allowed it). The server
 * gives a watch-only ticket under a random guest name and a private key for this visit; comments are read
 * every few seconds (from the server's memory, no account ids). Guests can't comment or react.
 */
export interface GuestComment { id: string; seq: number; name: string; avatar: string; role: 'host' | 'viewer' | 'guest'; text: string; at: number }
export interface GuestEntry { url: string; ticket: string; key: string; live: PublicLive; comments: GuestComment[]; deletedIds: string[]; pinned: GuestComment | null; lastSeq: number }
export interface GuestPoll { live: PublicLive; comments: GuestComment[]; deletedIds: string[]; pinned: GuestComment | null; lastSeq: number }

const at = (id: string, rest: string) => apiUrl(`/api/live-connect/public/${encodeURIComponent(id)}${rest}`);
const json = { 'Content-Type': 'application/json' };

export const liveGuestApi = {
  watch: async (id: string): Promise<GuestEntry> => readResponse(await fetch(at(id, '/watch'), { method: 'POST', headers: json, body: '{}', cache: 'no-store' }), 'Could not open the live. Please try again.'),
  poll: async (id: string, key: string, after: number): Promise<GuestPoll> => readResponse(await fetch(at(id, `/comments?after=${Math.max(0, after)}`), { headers: { 'x-live-guest-key': key }, cache: 'no-store' }), 'Lost the live'),
  leave: (id: string, key: string) => fetch(at(id, '/leave'), { method: 'POST', headers: { ...json, 'x-live-guest-key': key }, body: '{}', keepalive: true }).catch(() => undefined)
};
