/**
 * Bell notifications for lives (camera AND streaming software), Facebook-style.
 * Watches Firestore lives/{hostUserId} (written by the live API). When a host goes live, ONE
 * notification per follower / friend (deduplicated by stream id) with a deep link /live/{hostId};
 * when the live ends, those notifications are updated to "Live ended".
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { Notification, User } from './types.js';
import { isQuotaError, type QuotaGuard } from './firestoreGuard.js';

export interface LiveNotifierDeps {
  /** The app's database (followers). */
  firestore: Firestore | null;
  /** Echat Live's database (lives/{hostId}, scheduledLives), where the Go Live functions write. */
  liveFirestore?: Firestore | null;
  lookupUser: (uid: string) => User | undefined;
  isBlockedBetween: (a: string, b: string) => boolean;
  getAllNotifications: () => Notification[];
  addNotification: (n: Omit<Notification, 'id' | 'createdAt'>) => Notification;
  save: () => void;
  push: (userId: string, notification: Notification) => void;
  /** Shared quota pause (see firestoreGuard): a quota error here also pauses background jobs. */
  guard?: QuotaGuard;
}

/** Only announce lives that started recently (a server restart must not re-announce old lives). */
const ANNOUNCE_WINDOW_MS = 15 * 60 * 1000;
/** A host who goes live again within this time (crash, restart) does not notify the same people again. */
const REPEAT_MS = 30 * 60 * 1000;

export function startLiveNotifier(deps: LiveNotifierDeps): () => void {
  const { firestore } = deps;
  if (!firestore) return () => {};
  const liveStore = deps.liveFirestore || firestore;
  const handled = new Map<string, string>(); // hostId -> "streamId:status"

  /** People who tapped "Notify me" on the scheduled live that became this live (the Go Live functions link it). */
  const remindersOf = async (hostUid: string, streamId: string): Promise<string[]> => {
    const scheduled = await liveStore.collection('scheduledLives').where('hostId', '==', hostUid).limit(40).get().catch(() => null);
    const linked = scheduled?.docs.find(item => item.get('streamId') === streamId);
    if (!linked) return [];
    const reminders = await linked.ref.collection('reminders').limit(1000).get().catch(() => null);
    return reminders?.docs.map(item => item.id) || [];
  };

  const audienceOf = async (hostUid: string, host: User | undefined, extra: string[], withFollowers: boolean): Promise<string[]> => {
    const ids = new Set<string>(extra);
    if (withFollowers) {
      const followers = await firestore.collection('followers').where('followingId', '==', hostUid).limit(1000).get().catch(() => null);
      for (const doc of followers?.docs || []) ids.add(String(doc.data().followerId || ''));
      for (const friendId of host?.friends || []) ids.add(friendId);
    }
    const out = new Set<string>();
    for (const id of ids) {
      const user = id ? deps.lookupUser(id) : undefined;
      if (!user || user.id === host?.id || id === hostUid) continue;
      if (host && deps.isBlockedBetween(host.id, user.id)) continue;
      out.add(user.id);
    }
    return [...out];
  };

  const announce = async (hostUid: string, data: Record<string, any>) => {
    const streamId = String(data.streamId || '');
    if (!streamId || Date.now() - Number(data.startedAt || 0) > ANNOUNCE_WINDOW_MS) return;
    const lives = deps.getAllNotifications().filter(n => n.type === 'live_stream');
    const already = new Set(lives.filter(n => n.targetId === streamId).map(n => n.userId));
    // Told about this host in the last 30 minutes (the same broadcast restarted): not again.
    const recently = new Set(lives.filter(n => n.actorId === hostUid && Date.now() - Number(n.createdAt || 0) < REPEAT_MS).map(n => n.userId));
    const host = deps.lookupUser(hostUid);
    const name = host?.name || String(data.hostName || 'Someone');
    const title = String(data.title || `${name} is Live on Echat!`);
    const reminded = await remindersOf(hostUid, streamId);
    // Unlisted lives: only people who asked to be notified.
    for (const userId of await audienceOf(hostUid, host, reminded, data.visibility !== 'unlisted')) {
      if (already.has(userId)) continue; // never twice for the same live
      if (recently.has(userId) && !reminded.includes(userId)) continue;
      const notification = deps.addNotification({
        userId,
        actorId: host?.id || hostUid,
        type: 'live_stream',
        targetId: streamId,
        link: `/live/${encodeURIComponent(hostUid)}`,
        message: `${name} is live: ${title}`,
        read: false
      });
      deps.push(userId, notification);
    }
  };

  const markEnded = (data: Record<string, any>) => {
    const streamId = String(data.streamId || '');
    let changed = false;
    for (const n of deps.getAllNotifications()) {
      if (n.type !== 'live_stream' || n.targetId !== streamId || n.message.startsWith('Live ended')) continue;
      n.message = `Live ended · ${n.message.replace(/ is live(:| with)/, ' was live$1')}`;
      changed = true;
    }
    if (changed) deps.save();
  };

  // A failed listener stays closed (Firestore never restarts it). Quota used up: listen again after the
  // daily reset; any other error: again after 5, 10, 20… minutes (max 1 hour). Never in a tight loop.
  let stop: () => void = () => {};
  let retry: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let closed = false;
  const listen = () => {
    retry = null;
    if (closed) return;
    stop = liveStore.collection('lives').onSnapshot(snapshot => {
      failures = 0;
      deps.guard?.reportOk();
      for (const change of snapshot.docChanges()) {
        const hostUid = change.doc.id;
        const data = change.doc.data();
        const key = `${data.streamId}:${data.status}`;
        if (handled.get(hostUid) === key) continue;
        handled.set(hostUid, key);
        if (data.status === 'live') void announce(hostUid, data).catch(error => console.warn('[Live notifier] announce failed', error instanceof Error ? error.message : error));
        else if (data.status === 'ended') markEnded(data);
      }
    }, error => {
      stop();
      const quota = isQuotaError(error);
      const at = quota && deps.guard ? deps.guard.reportQuota() : Date.now() + Math.min(5 * 60_000 * 2 ** failures, 60 * 60_000) + Math.round(Math.random() * 60_000);
      failures += 1;
      console.warn(`[Live notifier] Firestore listener failed${quota ? ' (daily read quota used up)' : ''}: listening again at ${new Date(at).toISOString()}.`, quota ? '' : error.message);
      retry = setTimeout(listen, Math.max(at - Date.now(), 1000));
      retry.unref?.();
    });
  };
  listen();
  return () => { closed = true; stop(); if (retry) clearTimeout(retry); };
}
