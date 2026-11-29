import type { DocumentReference, Firestore } from 'firebase-admin/firestore';

/**
 * Stories last 24 hours; who viewed them goes with them.
 * Deletes storyViews whose expiresAt has passed, plus older view documents (saved before expiresAt
 * existed) that belong to stories that have already expired. Runs on the Render server (admin SDK).
 */
const BATCH = 400;

async function deleteRefs(firestore: Firestore, refs: DocumentReference[]): Promise<number> {
  for (let i = 0; i < refs.length; i += BATCH) {
    const batch = firestore.batch();
    refs.slice(i, i + BATCH).forEach(ref => batch.delete(ref));
    await batch.commit();
  }
  return refs.length;
}

export async function deleteExpiredStoryViews(firestore: Firestore | null, now = Date.now()): Promise<number> {
  if (!firestore) return 0;
  let removed = 0;
  // 1. Views that carry their story's expiry time.
  for (let round = 0; round < 20; round++) {
    const snapshot = await firestore.collection('storyViews').where('expiresAt', '<=', now).limit(BATCH).get();
    if (snapshot.empty) break;
    removed += await deleteRefs(firestore, snapshot.docs.map(doc => doc.ref));
    if (snapshot.size < BATCH) break;
  }
  // 2. Older views (no expiresAt) of stories that have expired.
  const expired = await firestore.collection('stories').where('expiresAt', '<=', now).select().limit(500).get();
  const ids = expired.docs.map(doc => doc.id);
  for (let i = 0; i < ids.length; i += 30) {
    const views = await firestore.collection('storyViews').where('storyId', 'in', ids.slice(i, i + 30)).get();
    removed += await deleteRefs(firestore, views.docs.map(doc => doc.ref));
  }
  return removed;
}
