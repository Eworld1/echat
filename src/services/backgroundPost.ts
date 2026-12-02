import { useEffect, useState } from 'react';
import { PhotoUploadError, uploadPhotos, type PhotoErrorKind } from './photoUpload';
import { clearDraft, saveDraft } from './postDraft';
import { friendlyError } from './friendlyError';
import { playSound } from '../utils/sounds';
import { shouldSendSmall } from './lowData';
export { shouldSendSmall };

/**
 * Facebook-style posting: after Post, the composer closes at once and the post shows at the top of
 * the feed as "Posting…" with its photos and a progress bar while the photos upload in the background.
 * Text + photos are saved as a draft first, so a failure, a closed app or Cancel never loses them.
 */
export interface PendingPost {
  id: string;
  scope: string;
  text: string;
  previews: string[];
  /** What each preview is (photo, video or voice), so the card can show it right. */
  previewKinds: ('image' | 'video' | 'audio')[];
  percent: number;
  phase: 'uploading' | 'publishing' | 'failed';
  error?: string;
  errorKind?: PhotoErrorKind | 'publish';
}

interface Job<T> extends PendingPost {
  files: File[];
  folder: string;
  /** Own uploader (voice, video). Default: the photo uploader. No files = text post, nothing to upload. */
  upload?: (signal: AbortSignal, onProgress: (percent: number) => void) => Promise<string[]>;
  publish: (urls: string[]) => Promise<T>;
  onPosted: (post: T) => void;
  controller: AbortController;
}

const jobs = new Map<string, Job<unknown>>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const snapshot = (scope: string | null): PendingPost[] => [...jobs.values()].filter(job => scope === null || job.scope === scope).map(({ id, scope: s, text, previews, previewKinds, percent, phase, error, errorKind }) => ({ id, scope: s, text, previews, previewKinds, percent, phase, error, errorKind }));
let counter = 0;

async function run(job: Job<unknown>) {
  job.controller = new AbortController();
  job.phase = 'uploading'; job.error = undefined; job.errorKind = undefined; job.percent = 0; emit();
  let creep = 0;
  try {
    const onProgress = (percent: number) => { job.percent = Math.max(job.percent, Math.min(99, Math.round(percent))); emit(); };
    // Uploads that can't report progress (voice, video) still move forward gently, never past 90 %.
    creep = window.setInterval(() => { if (job.phase === 'uploading' && job.percent < 90) { job.percent += Math.max(1, Math.round((90 - job.percent) * 0.04)); emit(); } }, 700);
    job.controller.signal.addEventListener('abort', () => window.clearInterval(creep));
    const urls = job.upload ? await job.upload(job.controller.signal, onProgress)
      : job.files.length ? await uploadPhotos(job.files, job.folder, { signal: job.controller.signal, onProgress })
      : [];
    if (!jobs.has(job.id)) return; // cancelled while finishing
    window.clearInterval(creep);
    job.phase = 'publishing'; job.percent = 100; emit();
    const post = await job.publish(urls);
    jobs.delete(job.id);
    emit();
    void clearDraft(job.scope);
    job.previews.forEach(url => URL.revokeObjectURL(url));
    job.onPosted(post);
    playSound('post_done');
  } catch (error) {
    window.clearInterval(creep);
    if (!jobs.has(job.id)) return;
    if (error instanceof PhotoUploadError && error.kind === 'cancelled') return; // cancel() already removed it
    if ((error as { name?: string })?.name === 'AbortError') return;
    console.error('Upload error:', error);
    job.phase = 'failed';
    job.errorKind = error instanceof PhotoUploadError ? error.kind : 'publish';
    job.error = friendlyError(error, 'Something went wrong. Please try again in 1 minute.');
    emit();
  }
}

/** Start posting in the background. Returns the job id. */
export function startBackgroundPost<T>(input: { scope: string; text: string; files: File[]; folder: string; publish: (urls: string[]) => Promise<T>; onPosted: (post: T) => void; upload?: Job<T>['upload'] }): string {
  const id = `pending_${Date.now()}_${++counter}`;
  const kindOf = (file: File): 'image' | 'video' | 'audio' => file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'image';
  const job: Job<T> = { ...input, id, previews: input.files.map(file => URL.createObjectURL(file)), previewKinds: input.files.map(kindOf), percent: 0, phase: 'uploading', controller: new AbortController() };
  jobs.set(id, job as Job<unknown>);
  void saveDraft(input.scope, input.text, input.files); // safe on the phone before anything is sent
  emit();
  void run(job as Job<unknown>);
  return id;
}

export function retryPost(id: string) { const job = jobs.get(id); if (job) void run(job); }

/** Stop uploading. The text and photos stay saved as a draft ("Continue" brings them back). */
export function cancelPost(id: string) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  job.controller.abort();
  job.previews.forEach(url => URL.revokeObjectURL(url));
  emit();
}

/** Throw the post away completely (draft too). */
export function discardPost(id: string) {
  const job = jobs.get(id);
  cancelPost(id);
  if (job) void clearDraft(job.scope);
}

export const hasPendingPost = (scope: string) => [...jobs.values()].some(job => job.scope === scope);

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
    if ([...jobs.values()].some(job => job.phase !== 'failed')) { event.preventDefault(); event.returnValue = ''; }
  });
}
