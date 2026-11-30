import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Images, Plus, X } from 'lucide-react';
import { uploadToCloudinary } from '../services/upload';
import { compressImage } from '../utils/image';
import { PostPhotoGrid } from './PostPhotoGrid';
import { ChatMediaViewer, type ChatMediaItem } from './ChatMediaViewer';

/**
 * Photos for Group and Page posts: pick up to 10 JPG / PNG / WEBP photos from the gallery,
 * see them as thumbnails (remove any one, add more), upload them all, and show them in the feed
 * as a Facebook-style grid that opens full screen.
 */
export const MAX_POST_IMAGES = 10;
export const MAX_POST_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const ALLOWED_EXT = /\.(jpe?g|png|webp)$/i;

export const PHOTO_MESSAGES = {
  tooLarge: 'Image too large, please choose a smaller image',
  tooMany: 'You can only select up to 10 images',
  wrongType: 'Only JPG, PNG or WEBP images',
  uploadFailed: 'Upload failed, try again'
} as const;

/** Same rules as posting: JPG / PNG / WEBP, 5 MB max. Returns the message to show, or ''. */
export function photoFileProblem(file: File): string {
  const okType = ALLOWED_TYPES.includes(file.type) || (!file.type && ALLOWED_EXT.test(file.name));
  if (!okType) return PHOTO_MESSAGES.wrongType;
  if (file.size > MAX_POST_IMAGE_BYTES) return PHOTO_MESSAGES.tooLarge;
  return '';
}

/** Uploads one photo (shrunk to 2048 px, sharp but fast) and returns its link. */
export async function uploadPostPhoto(file: File, folder: string): Promise<string> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error(PHOTO_MESSAGES.uploadFailed);
  try {
    const small = await compressImage(file, 2048, 0.86);
    return await uploadToCloudinary(small, { folder }).promise;
  } catch {
    throw new Error(PHOTO_MESSAGES.uploadFailed);
  }
}

export interface PickedPhoto { id: string; file: File; preview: string }

let nextId = 0;

/** State for one post composer's photos. */
export function usePostPhotos() {
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  const [message, setMessage] = useState('');
  const [uploading, setUploading] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const photosRef = useRef(photos);
  photosRef.current = photos;

  // Free the preview memory when the composer goes away.
  useEffect(() => () => photosRef.current.forEach(photo => URL.revokeObjectURL(photo.preview)), []);

  const open = useCallback(() => { setMessage(''); inputRef.current?.click(); }, []);

  const add = useCallback((list: FileList | File[] | null) => {
    const files = Array.from(list || []);
    if (!files.length) return;
    const notes = new Set<string>();
    const accepted: File[] = [];
    for (const file of files) {
      const okType = ALLOWED_TYPES.includes(file.type) || (!file.type && ALLOWED_EXT.test(file.name));
      if (!okType) { notes.add(PHOTO_MESSAGES.wrongType); continue; }
      if (file.size > MAX_POST_IMAGE_BYTES) { notes.add(PHOTO_MESSAGES.tooLarge); continue; }
      accepted.push(file);
    }
    const room = MAX_POST_IMAGES - photosRef.current.length;
    if (accepted.length > room) notes.add(PHOTO_MESSAGES.tooMany);
    const keep = accepted.slice(0, Math.max(0, room)).map(file => ({ id: `photo_${++nextId}`, file, preview: URL.createObjectURL(file) }));
    if (keep.length) setPhotos(current => [...current, ...keep]);
    setMessage([...notes][0] || '');
  }, []);

  const remove = useCallback((id: string) => {
    setPhotos(current => {
      const gone = current.find(photo => photo.id === id);
      if (gone) URL.revokeObjectURL(gone.preview);
      return current.filter(photo => photo.id !== id);
    });
    setMessage('');
  }, []);

  const clear = useCallback(() => {
    photosRef.current.forEach(photo => URL.revokeObjectURL(photo.preview));
    setPhotos([]);
    setMessage('');
    setUploading('');
  }, []);

  /** Uploads every photo (in order) and returns their links. Throws "Upload failed, try again". */
  const uploadAll = useCallback(async (folder: string): Promise<string[]> => {
    const list = photosRef.current;
    if (!list.length) return [];
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error(PHOTO_MESSAGES.uploadFailed);
    const urls: string[] = new Array(list.length);
    let done = 0;
    setUploading(`Uploading photos 0/${list.length}…`);
    try {
      // 3 at a time: fast on good networks, gentle on slow ones.
      let cursor = 0;
      const worker = async () => {
        while (cursor < list.length) {
          const index = cursor++;
          const small = await compressImage(list[index].file, 2048, 0.86);
          urls[index] = await uploadToCloudinary(small, { folder }).promise;
          done += 1;
          setUploading(`Uploading photos ${done}/${list.length}…`);
        }
      };
      await Promise.all([worker(), worker(), worker()].slice(0, Math.min(3, list.length)));
      return urls;
    } catch {
      throw new Error(PHOTO_MESSAGES.uploadFailed);
    } finally {
      setUploading('');
    }
  }, []);

  return { photos, message, setMessage, uploading, inputRef, open, add, remove, clear, uploadAll };
}

export type PostPhotosState = ReturnType<typeof usePostPhotos>;

/** "Photos" button (opens the phone gallery, several photos at once). */
export const PostPhotosButton: React.FC<{ state: PostPhotosState; disabled?: boolean; className?: string }> = ({ state, disabled, className = '' }) => (
  <>
    <input ref={state.inputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden
      onChange={event => { state.add(event.target.files); event.target.value = ''; }} />
    <button type="button" onClick={state.open} disabled={disabled || state.photos.length >= MAX_POST_IMAGES}
      className={`inline-flex min-h-9 items-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A] transition hover:bg-[#E4E6EB] disabled:opacity-50 ${className}`}>
      <Images size={17} className="text-[#0B5C3F]" />
      Photos{state.photos.length ? ` (${state.photos.length}/${MAX_POST_IMAGES})` : ''}
    </button>
  </>
);

/** Thumbnails of the chosen photos (X to remove one, + to add more), plus any photo message. */
export const PostPhotosPreview: React.FC<{ state: PostPhotosState; disabled?: boolean }> = ({ state, disabled }) => {
  const { photos, message, uploading } = state;
  // Tap a thumbnail: see every chosen photo full screen, one by one ("2 / 10"), before posting.
  const [viewing, setViewing] = useState<number | null>(null);
  if (!photos.length && !message && !uploading) return null;
  const items: ChatMediaItem[] = photos.map((photo, index) => ({ id: photo.id, url: photo.preview, name: `Photo ${index + 1}`, mimeType: photo.file.type || 'image/jpeg', size: photo.file.size, kind: 'image' }));
  return (
    <div className="mt-2 space-y-1.5">
      {photos.length > 0 && (
        <ul className="grid grid-cols-4 gap-1.5 sm:grid-cols-5" aria-label="Selected photos">
          {photos.map((photo, index) => (
            <li key={photo.id} className="relative aspect-square overflow-hidden rounded-md border border-[#DADDE1] bg-[#F0F2F5]">
              <button type="button" onClick={() => setViewing(index)} aria-label={`View photo ${index + 1} of ${photos.length}`} className="block h-full w-full">
                <img src={photo.preview} alt={`Selected photo ${index + 1}`} className="h-full w-full object-cover" />
              </button>
              <button type="button" disabled={disabled} onClick={() => state.remove(photo.id)} aria-label={`Remove photo ${index + 1}`}
                className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-[#1A1A1A]/75 text-white hover:bg-[#1A1A1A] disabled:opacity-50">
                <X size={14} />
              </button>
            </li>
          ))}
          {photos.length < MAX_POST_IMAGES && (
            <li>
              <button type="button" disabled={disabled} onClick={state.open} aria-label="Add more photos"
                className="grid aspect-square w-full place-items-center rounded-md border border-dashed border-[#BCC0C4] bg-white text-[#65676B] hover:bg-[#F0F2F5] disabled:opacity-50">
                <span className="flex flex-col items-center gap-0.5 text-[11px] font-semibold"><Plus size={18} />Add</span>
              </button>
            </li>
          )}
        </ul>
      )}
      {uploading && <p role="status" className="text-xs font-semibold text-[#0B5C3F]">{uploading}</p>}
      {message && <p role="alert" className="text-xs font-semibold text-[#65676B]">{message}</p>}
      {viewing !== null && items[viewing] && <ChatMediaViewer previewOnly label="Photo preview" items={items} index={viewing} onIndexChange={setViewing} onClose={() => setViewing(null)} />}
    </div>
  );
};

/** Photos of a Group / Page post in the feed: grid like Facebook, tap = full screen with swipe. */
export const PostPhotosView: React.FC<{ images?: string[]; mediaUrl?: string; mediaType?: 'image' | 'video'; alt: string }> = ({ images, mediaUrl, mediaType, alt }) => {
  const [open, setOpen] = useState<number | null>(null);
  if (mediaType === 'video' && mediaUrl && !images?.length) {
    return <video src={mediaUrl} controls playsInline preload="metadata" className="max-h-[70vh] w-full rounded-md bg-black" />;
  }
  const urls = (images?.length ? images : mediaUrl ? [mediaUrl] : []).filter(Boolean).slice(0, MAX_POST_IMAGES);
  if (!urls.length) return null;
  const items: ChatMediaItem[] = urls.map((url, index) => ({ id: `${index}`, url, name: `Echat photo ${index + 1}.jpg`, mimeType: 'image/jpeg', size: 0, kind: 'image' }));
  return (
    <>
      <div className="-mx-4 overflow-hidden border-y border-[#E4E6EB]">
        <PostPhotoGrid urls={urls} altPrefix={alt} onSelect={setOpen} />
      </div>
      {open !== null && <ChatMediaViewer items={items} index={open} onIndexChange={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
};
