import { useEffect, useState } from 'react';
import { PhotoUploadError, uploadPhotos, type PhotoErrorKind } from './photoUpload';
import { clearDraft, saveDraft } from './postDraft';
import { friendlyError } from './friendlyError';
import { playSound } from '../utils/sounds';
import { shouldSendSmall } from './lowData';
export { shouldSendSmall };

/**
 * Facebook-style posting: after Post, the composer closes at once and the post shows at the top of
 * the feed as "Posting… 45%" with its photos / video while they upload in the background (scrolling,
 * other posts and other tabs keep working). The percentage is always the REAL upload progress.
 * Only when the server has saved the post does the card become the real post; a failure shows
 * "Posting failed - Tap to Retry". Text + photos are kept as a draft on the phone until it is saved,
 * so a failure or a closed app never loses them. Cancel (X) stops it and deletes the draft.
 */
export interface PendingPost {
  id: string;
  scope: string;
  text: string;
  previews: string[];
  /** What each preview is (photo, video or voice), so the card can show it right. */
  previewKinds: ('image' | 'video' | 'audio')[];
  /** Has photos / video / voice to upload (text-only posts show no percentage). */
  hasMedia: boolean;
  percent: number;
  /** What is happening now: "Preparing video", "Uploading". */
  stage?: string;
  phase: 'uploading' | 'publishing' | 'failed' | 'cancelled';
  error?: string;
  errorKind?: PhotoErrorKind | 'publish';
}

type Upload = (signal: AbortSignal, onProgress: (percent: number) => void, onStage: (stage: string) => void) => Promise<string[]>;

interface Job<T> extends PendingPost {
  files: File[];
  folder: string;
  /** Own uploader (voice, video). Default: the photo uploader. No files = text post, nothing to upload. */
  upload?: Upload;
  publish: (urls: string[]) => Promise<T>;
  onPosted: (post: T) => void;
  controller: AbortController;
}

const jobs = new Map<string, Job<unknown>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const snapshot = (scope: string | null): PendingPost[] => [...jobs.values()].filter(job => scope === null || job.scope === scope).map(({ id, scope: s, text, previews, previewKinds, hasMedia, percent, stage, phase, error, errorKind }) => ({ id, scope: s, text, previews, previewKinds, hasMedia, percent, stage, phase, error, errorKind }));
let counter = 0;
// Read the live phase (Cancel can change it while an upload is still running).
const isCancelled = (job: PendingPost) => (job.phase as PendingPost['phase']) === 'cancelled';

/** The server answered: only a post with an id was really saved. Anything else is a failure, never a fake success. */
function savedPost<T>(post: T): T {
  const id = (post as { id?: unknown } | null)?.id;
  if (typeof id !== 'string' || !id) throw new Error('Your post was not saved. Please try again.');
  return post;
}

async function run(job: Job<unknown>) {
  job.controller = new AbortController();
  job.phase = 'uploading'; job.error = undefined; job.errorKind = undefined; job.percent = 0; job.stage = job.hasMedia ? 'Uploading' : undefined; emit();
  try {
    // Real progress only: it never goes backwards and only reaches 100 % once the files are all uploaded.
    const onProgress = (percent: number) => { if (!jobs.has(job.id)) return; job.percent = Math.max(job.percent, Math.min(99, Math.round(percent))); emit(); };
    const onStage = (stage: string) => { if (!jobs.has(job.id)) return; job.stage = stage; emit(); };
    const urls = job.upload ? await job.upload(job.controller.signal, onProgress, onStage)
      : job.files.length ? await uploadPhotos(job.files, job.folder, { signal: job.controller.signal, onProgress })
      : [];
    if (!jobs.has(job.id) || job.controller.signal.aborted) return; // cancelled while finishing
    job.phase = 'publishing'; job.percent = 100; job.stage = undefined; emit();
    const post = savedPost(await job.publish(urls));
    if (!jobs.has(job.id)) return;
    // (Cancel is hidden while saving, so a saved post is always shown.)
    jobs.delete(job.id);
    emit();
    void clearDraft(job.scope);
    job.previews.forEach(url => URL.revokeObjectURL(url));
    job.onPosted(post);
    playSound('post_done');
  } catch (error) {
    if (!jobs.has(job.id) || isCancelled(job)) return;
    if (error instanceof PhotoUploadError && error.kind === 'cancelled') return; // cancel() already handled it
    if ((error as { name?: string })?.name === 'AbortError' && job.controller.signal.aborted) return;
    console.error('Upload error:', error);
    job.phase = 'failed';
    job.errorKind = error instanceof PhotoUploadError ? error.kind : 'publish';
    job.error = friendlyError(error, 'Something went wrong. Please try again in 1 minute.');
    emit();
  }
}

/** Start posting in the background. Returns the job id. */
export function startBackgroundPost<T>(input: { scope: string; text: string; files: File[]; folder: string; publish: (urls: string[]) => Promise<T>; onPosted: (post: T) => void; upload?: Upload }): string {
  const id = `pending_${Date.now()}_${++counter}`;
  const kindOf = (file: File): 'image' | 'video' | 'audio' => file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'image';
  const job: Job<T> = { ...input, id, previews: input.files.map(file => URL.createObjectURL(file)), previewKinds: input.files.map(kindOf), hasMedia: input.files.length > 0, percent: 0, phase: 'uploading', controller: new AbortController() };
  jobs.set(id, job as Job<unknown>);
  void saveDraft(input.scope, input.text, input.files); // safe on the phone before anything is sent
  emit();
  void run(job as Job<unknown>);
  return id;
}

export function retryPost(id: string) { const job = jobs.get(id); if (job && job.phase === 'failed') void run(job); }

/** X: stop uploading and delete the draft. The card shows "Post cancelled" for a moment, then goes. */
export function cancelPost(id: string) {
  const job = jobs.get(id);
  if (!job || job.phase === 'cancelled') return;
  job.phase = 'cancelled';
  job.controller.abort();
  job.previews.forEach(url => URL.revokeObjectURL(url));
  job.previews = [];
  void clearDraft(job.scope);
  emit();
  window.setTimeout(() => { if (jobs.get(id)?.phase === 'cancelled') { jobs.delete(id); emit(); } }, 3500);
}

/** Throw a failed post away completely (draft too). */
export function discardPost(id: string) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  job.controller.abort();
  job.previews.forEach(url => URL.revokeObjectURL(url));
  void clearDraft(job.scope);
  emit();
}

export const hasPendingPost = (scope: string) => [...jobs.values()].some(job => job.scope === scope && job.phase !== 'cancelled');

/** Every post being sent, on any page (for the thin "Posting…" bar at the top). */
export function useAllPendingPosts(): PendingPost[] {
  const [list, setList] = useState(() => snapshot(null));
  useEffect(() => {
    const update = () => setList(snapshot(null));
    update();
    listeners.add(update);
    return () => { listeners.delete(update); };
  }, []);
  return list;
}

export function usePendingPosts(scope: string): PendingPost[] {
  const [list, setList] = useState(() => snapshot(scope));
  useEffect(() => {
    const update = () => setList(snapshot(scope));
    update();
    listeners.add(update);
    return () => { listeners.delete(update); };
  }, [scope]);
  return list;
}

/** Leaving the page while a post is uploading would lose it: ask the browser to warn. */
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', event => {
    if ([...jobs.values()].some(job => job.phase === 'uploading' || job.phase === 'publishing')) { event.preventDefault(); event.returnValue = ''; }
  });
}
