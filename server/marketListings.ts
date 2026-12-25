import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import { isQuotaError, type QuotaGuard } from './firestoreGuard.js';

/**
 * Marketplace listings, read from Firestore ONCE by the server instead of by every phone.
 *
 * Before: each phone opening Marketplace listened to up to 500 listings itself (and the desktop right
 * column / search fetched 100 each time), so Firestore reads grew with every person and every visit.
 * Now: one server listener keeps the whole collection in memory (every listing read once when the
 * server starts, then only changes), and phones get the list from the server.
 *
 * Changes are announced to open apps (debounced; a view counter going up is not announced), so new,
 * edited and sold listings still show without a refresh. If Firestore refuses (daily limit used up), the
 * last list stays in memory and the listener starts again after the reset (firestoreGuard).
 */
export interface MarketListingsMirror {
  /** Listings for this viewer, newest/boosted first: everything except other sellers' hidden ones. */
  list(viewerIds: string[]): Record<string, unknown>[];
  /** True once the first full list arrived (false while starting or when Firestore refused at start). */
  ready(): boolean;
  version(): number;
  /** A write the server just made (create / edit / boost / delete): in the list at once, without waiting for Firestore. */
  apply(id: string, data: DocumentData | null): void;
  stop(): void;
}

const LISTINGS = 'echat_v2_market_listings';
const MAX_SENT = 500;
const rank = (item: DocumentData) => Math.max(Number(item.createdAt) || 0, Number(item.bumpedAt) || 0);
/** Fields whose change alone isn't worth telling every open app about. */
const QUIET_FIELDS = new Set(['views', 'updatedAt']);

function onlyQuietChange(before: DocumentData | undefined, after: DocumentData): boolean {
  if (!before) return false;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (QUIET_FIELDS.has(key)) continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) return false;
  }
  return true;
}

export function startMarketListingsMirror(deps: {
  firestore: Firestore | null;
  guard: QuotaGuard;
  announce: (version: number) => void;
  log?: Pick<Console, 'info' | 'warn'>;
  announceDelayMs?: number;
}): MarketListingsMirror {
  const log = deps.log || console;
  const items = new Map<string, DocumentData>();
  let isReady = false;
  let version = 0;
  let stop: () => void = () => {};
  let retry: ReturnType<typeof setTimeout> | null = null;
  let announceTimer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let closed = false;

  const announceSoon = () => {
    if (announceTimer) return;
    announceTimer = setTimeout(() => { announceTimer = null; deps.announce(version); }, deps.announceDelayMs ?? 3000);
    announceTimer.unref?.();
  };

  const listen = () => {
    retry = null;
    if (closed || !deps.firestore) return;
    stop = deps.firestore.collection(LISTINGS).onSnapshot(snapshot => {
      failures = 0;
      deps.guard.reportOk();
      let worthTelling = !isReady;
      for (const change of snapshot.docChanges()) {
        const id = change.doc.id;
        if (change.type === 'removed') { items.delete(id); worthTelling = true; continue; }
        const data = change.doc.data();
        if (!onlyQuietChange(items.get(id), data)) worthTelling = true;
        items.set(id, data);
      }
      const first = !isReady;
      isReady = true;
      version += 1;
      if (first) log.info(`[Market] Listings in memory: ${items.size} (one Firestore read each; phones read from the server).`);
      if (worthTelling && !first) announceSoon();
    }, error => {
      stop();
      const quota = isQuotaError(error);
      const at = quota ? deps.guard.reportQuota() : Date.now() + Math.min(60_000 * 2 ** failures, 30 * 60_000) + Math.round(Math.random() * 30_000);
      failures += 1;
      log.warn(`[Market] Listings listener stopped${quota ? ' (Firestore daily read limit used up)' : ''}; the last list stays. Listening again at ${new Date(at).toISOString()}.`);
      retry = setTimeout(listen, Math.max(at - Date.now(), 1000));
      retry.unref?.();
    });
  };
  listen();

  return {
    list(viewerIds) {
      const mine = new Set(viewerIds.filter(Boolean));
      return [...items.entries()]
        .filter(([, data]) => data.status !== 'hidden' || mine.has(String(data.sellerId || '')))
        .sort((a, b) => rank(b[1]) - rank(a[1]))
        .slice(0, MAX_SENT)
        .map(([id, data]) => ({ id, ...data }));
    },
    ready: () => isReady,
    version: () => version,
    apply(id, data) {
      if (data) items.set(id, { ...(items.get(id) || {}), ...data });
      else items.delete(id);
      version += 1;
      announceSoon();
    },
    stop() {
      closed = true;
      stop();
      if (retry) clearTimeout(retry);
      if (announceTimer) clearTimeout(announceTimer);
    }
  };
}
