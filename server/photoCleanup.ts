import crypto from 'crypto';
import type { Firestore } from 'firebase-admin/firestore';

/**
 * Profile-picture housekeeping:
 *  - destroyCloudinaryImage: deletes a replaced profile/cover picture from Cloudinary to save space.
 *    Needs CLOUDINARY_API_KEY + CLOUDINARY_API_SECRET (+ CLOUDINARY_CLOUD_NAME), or CLOUDINARY_URL
 *    (cloudinary://KEY:SECRET@CLOUD). Without them it does nothing.
 *  - removeDuplicateProfilePhotoPosts: keeps only each person's newest "updated their profile picture"
 *    post in Firestore (older ones are left over from earlier picture changes).
 */

const env = (name: string) => (process.env[name] || '').trim();

function cloudinaryConfig(): { cloud: string; key: string; secret: string } | null {
  const url = env('CLOUDINARY_URL').match(/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/);
  if (url) return { key: url[1], secret: url[2], cloud: url[3] };
  const cloud = env('CLOUDINARY_CLOUD_NAME') || env('NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME') || env('VITE_CLOUDINARY_CLOUD_NAME');
  const key = env('CLOUDINARY_API_KEY');
  const secret = env('CLOUDINARY_API_SECRET');
  return cloud && key && secret ? { cloud, key, secret } : null;
}

export const cloudinaryDeleteConfigured = () => Boolean(cloudinaryConfig());

/** https://res.cloudinary.com/<cloud>/image/upload/<transforms>/v123/<public_id>.<ext> → public_id */
export function cloudinaryPublicId(url: string, cloud: string): string | null {
  const match = String(url || '').match(/^https:\/\/res\.cloudinary\.com\/([^/]+)\/image\/upload\/(.+)$/);
  if (!match || match[1] !== cloud) return null;
  const parts = match[2].split('?')[0].split('/');
  const version = parts.findIndex(part => /^v\d+$/.test(part));
  const rest = version >= 0 ? parts.slice(version + 1) : parts.filter(part => !/^[a-z]{1,3}_[^/]*(,[a-z]{1,3}_[^/]*)*$/.test(part));
  const id = rest.join('/').replace(/\.[a-z0-9]+$/i, '');
  return id ? decodeURIComponent(id) : null;
}

export async function destroyCloudinaryImage(url: string): Promise<boolean> {
  const config = cloudinaryConfig();
  if (!config) return false;
  const publicId = cloudinaryPublicId(url, config.cloud);
  if (!publicId) return false;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHash('sha1').update(`public_id=${publicId}&timestamp=${timestamp}${config.secret}`).digest('hex');
  const body = new URLSearchParams({ public_id: publicId, timestamp: String(timestamp), api_key: config.key, signature });
  try {
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloud)}/image/destroy`, { method: 'POST', body });
    const result = await response.json().catch(() => ({})) as { result?: string };
    console.log(`[Photos] Cloudinary delete ${publicId}: ${result.result || response.status}`);
    return result.result === 'ok';
  } catch (error) {
    console.warn('[Photos] Cloudinary delete failed:', error instanceof Error ? error.message : error);
    return false;
  }
}

export async function removeDuplicateProfilePhotoPosts(firestore: Firestore | null): Promise<number> {
  if (!firestore) return 0;
  const snapshot = await firestore.collection('posts').where('type', '==', 'profile_picture_update').get();
  const newest = new Map<string, { id: string; createdAt: number }>();
  const all = snapshot.docs.map(doc => ({ id: doc.id, userId: String(doc.get('userId') || ''), createdAt: Number(doc.get('createdAt')) || 0 }));
  for (const post of all) {
    const best = newest.get(post.userId);
    if (!best || post.createdAt > best.createdAt) newest.set(post.userId, post);
  }
  const extra = all.filter(post => newest.get(post.userId)?.id !== post.id);
  for (let i = 0; i < extra.length; i += 400) {
    const batch = firestore.batch();
    extra.slice(i, i + 400).forEach(post => batch.delete(firestore.collection('posts').doc(post.id)));
    await batch.commit();
  }
  return extra.length;
}
