import React, { useEffect, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { cancelPost, discardPost, hasPendingPost, retryPost, usePendingPosts } from '../services/backgroundPost';
import { clearDraft, loadDraft, type PostDraft } from '../services/postDraft';

/** "Posting…" cards at the top of a feed: grey photos + progress, Cancel; on failure the real reason + Retry. */
export const PendingPostCards: React.FC<{ scope: string; authorName: string; authorAvatar: string }> = ({ scope, authorName, authorAvatar }) => {
  const pending = usePendingPosts(scope);
  if (!pending.length) return null;
  return (
    <div className="space-y-3">
      {pending.map(post => (
        <article key={post.id} aria-label="Post being published" className="ec-human rounded-lg border border-[#DADDE1] bg-white p-4">
          <header className="flex items-center gap-2">
            <img src={authorAvatar} alt="" className="h-9 w-9 rounded-full object-cover" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-[#1A1A1A]">{authorName}</p>
              <p className="text-xs text-[#65676B]">{post.phase === 'failed' ? 'Not posted' : post.phase === 'publishing' ? 'Publishing…' : `Posting… ${post.percent}%`}</p>
            </div>
            {post.phase !== 'failed' && <button type="button" onClick={() => cancelPost(post.id)} className="h-8 rounded-md bg-[#E4E6EB] px-3 text-xs font-semibold text-[#1A1A1A]">Cancel</button>}
          </header>
          {post.text && <p className="mt-2 whitespace-pre-wrap break-words text-[15px] text-[#1A1A1A]">{post.text}</p>}
          <div className={`mt-2 grid gap-1 ${post.previews.length > 1 ? 'grid-cols-2' : ''}`}>
            {post.previews.slice(0, 4).map(url => <img key={url} src={url} alt="" className={`max-h-72 w-full rounded-md object-cover ${post.phase === 'failed' ? '' : 'opacity-50 grayscale'}`} />)}
          </div>
          {post.phase !== 'failed'
            ? <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-[#E4E6EB]" role="progressbar" aria-valuenow={post.percent} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-[#0B5C3F] transition-all" style={{ width: `${post.percent}%` }} /></div>
            : <div className="mt-3 rounded-md bg-[#FFF4E5] p-3 text-sm text-[#1A1A1A]" role="alert">
                <p>{post.error}</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={() => retryPost(post.id)} className="flex h-9 items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-sm font-semibold text-white"><RotateCcw size={14} />Retry</button>
                  <button type="button" onClick={() => discardPost(post.id)} className="h-9 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold">Discard</button>
                </div>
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
