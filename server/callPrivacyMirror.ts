/**
 * Privacy > Calls in the Firestore rules. The phones start 1-to-1 calls by creating calls/{id} in Firestore,
 * and the rules can't read this server's settings, so the server keeps callPrivacy/{firebase id} up to date
 * for everyone who limits calls: their choice (friends / nobody), their contacts and the contacts they left out.
 * People who allow everyone have no document (no rule reads, no writes). Nobody can read these documents
 * (the rules deny all app access); only the rules' own get() and this server use them.
 */
import type { Firestore } from 'firebase-admin/firestore';
import type { User } from './types.js';

export interface CallPrivacyDeps {
  firestore: Firestore | null;
  getUser: (id: string) => User | undefined;
  privacyExcept: (user: User, setting: 'calls') => string[];
  isPaused?: () => boolean;
}

const fireId = (user: Pick<User, 'id' | 'firebaseUid'>) => user.firebaseUid || user.id;

/** What the rules need for this person (null = allows everyone: no document). */
export function callPrivacyDoc(user: User, deps: Pick<CallPrivacyDeps, 'getUser' | 'privacyExcept'>): { policy: 'friends' | 'nobody'; contacts: string[]; except: string[]; updatedAt: number } | null {
  const policy = user.privacySettings?.whoCanCallMe;
  if (policy !== 'friends' && policy !== 'nobody') return null;
  const ids = (list: string[]) => [...new Set(list.map(id => deps.getUser(id)).filter((person): person is User => Boolean(person)).map(fireId))];
  return {
    policy,
    contacts: policy === 'friends' ? ids(user.friends || []).slice(0, 5000) : [],
    except: policy === 'friends' ? ids(deps.privacyExcept(user, 'calls')).slice(0, 2000) : [],
    updatedAt: Date.now(),
  };
}

export function createCallPrivacyMirror(deps: CallPrivacyDeps) {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>();
  /** Last written state per person (so nothing is written twice for the same content). */
  const written = new Map<string, string>();

  const write = async (userId: string) => {
    const user = deps.getUser(userId);
    if (!user || !deps.firestore || deps.isPaused?.()) return;
    const doc = callPrivacyDoc(user, deps);
    const key = doc ? JSON.stringify({ ...doc, updatedAt: 0 }) : 'none';
    if (written.get(userId) === key) return;
    const ref = deps.firestore.collection('callPrivacy').doc(fireId(user));
    try {
      if (doc) await ref.set(doc);
      else if (written.has(userId) || user.privacySettings?.whoCanCallMe) await ref.delete();
      written.set(userId, key);
    } catch (error) {
      console.warn('[CallPrivacy] Could not update the rules copy:', error instanceof Error ? error.message : error);
    }
  };

  return {
    /** A person's call privacy or contacts changed: update their rules copy (soon, once). */
    touch(...userIds: string[]) {
      for (const userId of userIds) {
        if (!userId) continue;
        clearTimeout(waiting.get(userId));
        const timer = setTimeout(() => { waiting.delete(userId); void write(userId); }, 1500);
        (timer as { unref?: () => void }).unref?.();
        waiting.set(userId, timer);
      }
    },
    /** Once at start: everyone who limits calls gets their rules copy (usually a handful of people). */
    async backfill(users: User[]) {
      for (const user of users) if (callPrivacyDoc(user, deps)) await write(user.id);
    },
  };
}
