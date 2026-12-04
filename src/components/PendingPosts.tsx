import { MicIcon } from './chat/ChatIcons';
import React, { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { cancelPost, discardPost, hasPendingPost, retryPost, useAllPendingPosts, usePendingPosts } from '../services/backgroundPost';
import { clearDraft, loadDraft, type PostDraft } from '../services/postDraft';

/**
 * Facebook-style "Posting…" card at the top of the feed while the post uploads in the background:
 * real percentage + bar, "Keep E-Chat open", X to cancel. Failure: "Posting failed - Tap to Retry" in red.
 * The card is replaced by the real post only after the server saved it.
 */
export const PendingPostCards: React.FC<{ scope: string; authorName: string; authorAvatar: string }> = ({ scope, authorName, authorAvatar }) => {
  const pending = usePendingPosts(scope);
  if (!pending.length) return null;
  return (
    <div className="space-y-3">
      {pending.map(post => post.phase === 'cancelled' ? (
        <p key={post.id} role="status" data-testid="post-cancelled" className="ec-human rounded-lg border border-[#DADDE1] bg-white px-4 py-3 text-sm font-semibold text-[#1A1A1A]">Post cancelled</p>
      ) : (
        <article key={post.id} aria-label="Post being published" data-testid="pending-post" data-phase={post.phase} className="ec-human rounded-lg border border-[#DADDE1] bg-white p-4">
          <header className="flex items-center gap-2">
            <img src={authorAvatar} alt="" className="h-9 w-9 rounded-full object-cover" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-[#1A1A1A]">{authorName}</p>
              {post.phase === 'failed'
                ? <p className="text-xs font-semibold text-[#C62828]">Not posted</p>
                : <p className="text-xs text-[#65676B]" data-testid="pending-status">
                    <span className="font-semibold text-[#1A1A1A]">{post.phase === 'publishing' ? 'Posting… saving' : `Posting…${post.hasMedia ? ` ${post.percent}%` : ''}`}</span>
                    {post.phase === 'uploading' && (post.hasMedia && post.percent >= 95 ? <span>{' · Finishing upload'}</span> : post.stage ? <span>{` · ${post.stage}`}</span> : null)}
                    <span className="block">Keep E-Chat open</span>
                  </p>}
            </div>
            {post.phase === 'uploading' && <button type="button" onClick={() => cancelPost(post.id)} aria-label="Cancel post" title="Cancel" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF]"><X size={18} /></button>}
          </header>
          {post.text && <p className="mt-2 whitespace-pre-wrap break-words text-[15px] text-[#1A1A1A]">{post.text}</p>}
          {post.previews.length > 0 && <div className={`mt-2 grid gap-1 ${post.previews.length > 1 ? 'grid-cols-2' : ''}`}>
            {post.previews.slice(0, 4).map((url, index) => {
              const look = `max-h-72 w-full rounded-md object-cover ${post.phase === 'failed' ? '' : 'opacity-60'}`;
              const kind = post.previewKinds?.[index] || 'image';
              return kind === 'video' ? <video key={url} src={url} muted playsInline preload="metadata" className={look} />
                : kind === 'audio' ? <p key={url} className="flex items-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 py-2 text-sm text-[#65676B]"><MicIcon size={15} />Voice post</p>
                : <img key={url} src={url} alt="" className={look} />;
            })}
          </div>}
          {post.phase !== 'failed'
            ? <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#E4E6EB]" role="progressbar" aria-label="Posting progress" aria-valuenow={post.hasMedia ? post.percent : undefined} aria-valuemin={0} aria-valuemax={100}>
                <div className={`h-full rounded-full bg-[#0B5C3F] transition-all ${post.hasMedia || post.phase === 'publishing' ? '' : 'animate-pulse'}`} style={{ width: `${post.hasMedia || post.phase === 'publishing' ? post.percent : 35}%` }} />
              </div>
            : <div className="mt-3" role="alert">
                <button type="button" onClick={() => retryPost(post.id)} data-testid="retry-post" className="flex w-full items-center justify-center gap-1.5 rounded-md bg-[#FDECEA] px-3 py-2.5 text-sm font-bold text-[#C62828] hover:bg-[#FAD8D4]"><RotateCcw size={15} />Posting failed - Tap to Retry</button>
                {post.error && <p className="mt-1.5 text-xs text-[#65676B]">{post.error}</p>}
                <button type="button" onClick={() => discardPost(post.id)} className="mt-2 h-8 rounded-md bg-[#E4E6EB] px-3 text-xs font-semibold text-[#1A1A1A]">Discard post</button>
              </div>}
        </article>
      ))}
    </div>
  );
};

/** "You have an unsaved post — Continue / Discard" (after a cancel, a failure or a closed app). */
export const DraftBanner: React.FC<{ scope: string; onContinue: (draft: PostDraft) => void }> = ({ scope, onContinue }) => {
  const [draft, setDraft] = useState<PostDraft | null>(null);
  const pending = usePendingPosts(scope);
  useEffect(() => {
    if (pending.length) { setDraft(null); return; }
    let alive = true;
    void loadDraft(scope).then(value => { if (alive && !hasPendingPost(scope)) setDraft(value); });
    return () => { alive = false; };
  }, [scope, pending.length]);
  if (!draft) return null;
  return (
    <div role="status" className="ec-human flex flex-wrap items-center gap-2 rounded-lg border border-[#DADDE1] bg-white p-3 text-sm text-[#1A1A1A]">
      <span className="min-w-0 flex-1">You have an unsaved post{draft.files.length ? ` with ${draft.files.length} ${draft.files.length === 1 ? 'photo' : 'photos'}` : ''}.</span>
      <button type="button" onClick={() => { const value = draft; setDraft(null); onContinue(value); }} className="h-9 rounded-md bg-[#0B5C3F] px-4 font-semibold text-white">Continue</button>
      <button type="button" onClick={() => { setDraft(null); void clearDraft(scope); }} aria-label="Discard unsaved post" className="flex h-9 items-center gap-1 rounded-md bg-[#E4E6EB] px-3 font-semibold"><X size={14} />Discard</button>
    </div>
  );
};

/** Thin "Posting…" bar at the very top of the screen while any post uploads. Never blocks scrolling. */
export const PostingTopBar: React.FC = () => {
  const pending = useAllPendingPosts().filter(post => post.phase === 'uploading' || post.phase === 'publishing');
  if (!pending.length) return null;
  const media = pending.filter(post => post.hasMedia);
  const percent = media.length ? Math.round(media.reduce((sum, post) => sum + post.percent, 0) / media.length) : 0;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[9000]" role="status" aria-live="polite">
      <div className="h-[3px] bg-[#E4E6EB]"><div className="h-full bg-[#0B5C3F] transition-all duration-500" style={{ width: `${Math.max(8, percent)}%` }} /></div>
      <p className="mx-auto mt-1 w-fit rounded-full bg-[#1A1A1A]/80 px-3 py-1 text-xs font-semibold text-white">{`Posting…${media.length ? ` ${percent}%` : ''} · Keep E-Chat open`}</p>
    </div>
  );
};
