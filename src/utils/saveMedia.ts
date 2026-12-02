import { apiUrl } from '../services/apiBase';

/**
 * Save a photo / video to the phone quietly, like Facebook's "Save": no browser tab, no link, no file
 * host name. The file is fetched in the background (through the eChat server if this network blocks the
 * photo host) and saved as "eChat_20261202_143005.jpg". On Android it shows in Gallery / Photos.
 */
const isPhone = () => /android|iphone|ipad|ipod/i.test(navigator.userAgent);

/** The short message to show after saving. */
export const savedMessage = () => (isPhone() ? 'Saved to Gallery' : 'Saved to Downloads');

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav' };

function fileName(type: string, index = 0): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `eChat_${stamp}${index ? `_${index + 1}` : ''}.${EXT[type] || (type.startsWith('video/') ? 'mp4' : 'jpg')}`;
}

async function fetchBlob(url: string): Promise<Blob> {
  if (url.startsWith('blob:') || url.startsWith('data:')) return (await fetch(url)).blob();
  try {
    const direct = await fetch(url, { mode: 'cors', credentials: 'omit' });
    if (direct.ok) return await direct.blob();
  } catch { /* blocked on this network: go through eChat */ }
  const userId = (() => { try { return localStorage.getItem('echat_user_id') || ''; } catch { return ''; } })();
  const viaServer = await fetch(apiUrl(`/api/media/download?url=${encodeURIComponent(new URL(url, window.location.origin).href)}`), { headers: userId ? { 'x-user-id': userId } : {} });
  if (!viaServer.ok) throw new Error('Could not save. Please check your internet and try again.');
  return viaServer.blob();
}

/** Save one photo / video. Throws a plain, friendly message if it can't. */
export async function saveMediaToDevice(url: string, index = 0, name?: string): Promise<void> {
  let blob: Blob;
  try { blob = await fetchBlob(url); }
  catch (error) {
    console.warn('[eChat save] could not fetch media', error);
    throw new Error(navigator.onLine === false ? 'No internet. Please try again when you are online.' : 'Could not save. Please check your internet and try again.');
  }
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = /^(image|video|audio)\//.test(blob.type) || !name ? fileName(blob.type, index) : name;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
}

/** Share the photo / video itself (not a link) with WhatsApp etc. Returns false if the person closed the sheet. */
export async function shareMediaFile(url: string, title = 'eChat'): Promise<boolean> {
  const blob = await fetchBlob(url).catch(() => { throw new Error('Could not share. Please check your internet and try again.'); });
  const file = new File([blob], fileName(blob.type), { type: blob.type || 'image/jpeg' });
  if (!navigator.share || (navigator.canShare && !navigator.canShare({ files: [file] }))) throw new Error('Sharing photos is not available here. Tap Save instead.');
  try { await navigator.share({ files: [file], title }); return true; }
  catch (error) { if ((error as { name?: string })?.name === 'AbortError') return false; throw new Error('Could not share. Please try again.'); }
}
