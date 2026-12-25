import type { DocumentReference, Firestore } from 'firebase-admin/firestore';

/**
 * Stories last 24 hours; who viewed them goes with them. Runs on the Render server (admin SDK).
 *
 * Reads are kept small, because the Firestore free tier has a daily read limit:
 *  1. storyViews whose expiresAt has passed: read in small pages, and only those (each one read is
 *     deleted straight away, so nothing is read twice).
 *  2. Older view documents (saved before views carried expiresAt) belong to stories that have expired.
 *     Expired stories stay in Firestore, so this step keeps a bookmark (meta/storyViewCleanup.checkedUpTo):
 *     each run only looks at stories that expired after the bookmark, a few at a time. The old version
 *     re-read the same 500 expired stories every 30 minutes, all day, which used up much of the quota.
 */
const PAGE = 200;
const MAX_VIEW_PAGES = 5;
const STORY_PAGE = 60;
const IN_LIMIT = 30;
const BOOKMARK = { collection: 'meta', doc: 'storyViewCleanup' } as const;

async function deleteRefs(firestore: Firestore, refs: DocumentReference[]): Promise<number> {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = firestore.batch();
    refs.slice(i, i + 400).forEach(ref => batch.delete(ref));
    await batch.commit();
  }
  return refs.length;
}

/** Bookmark kept in memory too, so a running server reads it from Firestore only once. */
let knownCheckedUpTo: number | null = null;
export function resetStoryCleanupMemory(): void { knownCheckedUpTo = null; }

export async function deleteExpiredStoryViews(firestore: Firestore | null, now = Date.now()): Promise<number> {
  if (!firestore) return 0;
  let removed = 0;
  // 1. Views that carry their story's expiry time.
  for (let page = 0; page < MAX_VIEW_PAGES; page++) {
    const snapshot = await firestore.collection('storyViews').where('expiresAt', '<=', now).limit(PAGE).get();
    if (snapshot.empty) break;
    removed += await deleteRefs(firestore, snapshot.docs.map(doc => doc.ref));
    if (snapshot.size < PAGE) break;
  }

  // 2. Older views (no expiresAt) of stories that expired since the last run.
  const bookmarkRef = firestore.collection(BOOKMARK.collection).doc(BOOKMARK.doc);
  if (knownCheckedUpTo === null) {
    const saved = await bookmarkRef.get();
    knownCheckedUpTo = Number(saved.exists ? saved.get('checkedUpTo') : 0) || 0;
  }
  const from = knownCheckedUpTo;
  const expired = await firestore.collection('stories')
    .where('expiresAt', '>', from).where('expiresAt', '<=', now)
    .orderBy('expiresAt', 'asc').select('expiresAt').limit(STORY_PAGE).get();
  const stories = expired.docs.map(doc => ({ id: doc.id, expiresAt: Number(doc.get('expiresAt')) || 0 }));
  for (let i = 0; i < stories.length; i += IN_LIMIT) {
    const views = await firestore.collection('storyViews').where('storyId', 'in', stories.slice(i, i + IN_LIMIT).map(story => story.id)).get();
    removed += await deleteRefs(firestore, views.docs.map(doc => doc.ref));
  }
  // Whole page done: the next run starts after the last story checked. Fewer than a page: all caught up.
  const next = stories.length === STORY_PAGE ? stories[stories.length - 1].expiresAt : now;
  if (next > from) {
    await bookmarkRef.set({ checkedUpTo: next, updatedAt: now }, { merge: true });
    knownCheckedUpTo = next;
  }
  return removed;
}
