import { MicIcon } from './chat/ChatIcons';
import React, { useEffect, useRef, useState } from 'react';
import { Globe, Lock, MoreHorizontal, Trash2, Users, X } from 'lucide-react';
import { discardPost, hasPendingPost, usePendingPosts } from '../services/backgroundPost';
import { clearDraft, loadDraft, type PostDraft } from '../services/postDraft';

/**
 * A new post at the top of the feed straight after Post, while it is saved in the background: it looks
 * like the finished post (name, "Just now", words, photos / video from the phone). No percentage, no
 * "Posting…", no retry button: the outbox keeps trying by itself. ⋯ > Delete removes it at once.
 * hideIds: posts already in the list (the saved copy arrived first), so the same post never shows twice.
 */
export const PendingPostCards: React.FC<{ scope: string; authorName: string; authorAvatar: string; hideIds?: ReadonlySet<string> }> = ({ scope, authorName, authorAvatar, hideIds }) => {
  const pending = usePendingPosts(scope).filter(post => !hideIds?.has(post.serverId));
  if (!pending.length) return null;
  return (
    <div className="space-y-3">
      {pending.map(post => <PendingCard key={post.id} id={post.id} text={post.text} previews={post.previews} previewKinds={post.previewKinds} privacy={post.privacy} authorName={authorName} authorAvatar={authorAvatar} />)}
    </div>
  );
};

const PendingCard: React.FC<{ id: string; text: string; previews: string[]; previewKinds: ('image' | 'video' | 'audio')[]; privacy: string; authorName: string; authorAvatar: string }> = ({ id, text, previews, previewKinds, privacy, authorName, authorAvatar }) => {
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setMenu(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);
  return (
    <article aria-label={`Post by ${authorName}`} data-testid="pending-post" data-post-id={id} className="ec-human rounded-lg border border-[#DADDE1] bg-white">
      <header className="flex items-start justify-between gap-2 px-4 pb-2 pt-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <img src={authorAvatar} alt="" className="h-10 w-10 rounded-full object-cover" />
          <div className="min-w-0">
            <p className="truncate text-[15px] font-semibold leading-5 text-[#050505]">{authorName}</p>
            <p className="flex items-center gap-1 text-[13px] leading-4 text-[#65676B]">Just now <span aria-hidden="true">·</span>{privacy === 'only_me' ? <Lock size={12} aria-label="Only me" /> : privacy === 'friends' ? <Users size={12} aria-label="Friends" /> : <Globe size={12} aria-label="Public" />}</p>
          </div>
        </div>
        <div ref={box} className="relative">
          <button type="button" onClick={() => setMenu(open => !open)} aria-label="Post options" aria-expanded={menu} className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><MoreHorizontal size={20} /></button>
          {menu && (
            <div role="menu" className="absolute right-0 top-10 z-20 w-48 rounded-lg border border-[#DADDE1] bg-white p-1 shadow-lg">
              <button type="button" role="menuitem" data-testid="pending-post-delete" onClick={() => { setMenu(false); discardPost(id); }} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5]"><Trash2 size={16} />Delete post</button>
            </div>
          )}
        </div>
      </header>
      {text && <p className="whitespace-pre-wrap break-words px-4 pb-3 text-[15px] text-[#050505]">{text}</p>}
      {previews.length > 0 && <div className={`grid gap-0.5 ${previews.length > 1 ? 'grid-cols-2' : ''}`}>
        {previews.slice(0, 4).map((url, index) => {
          const kind = previewKinds[index] || 'image';
          return kind === 'video' ? <video key={url} src={url} muted playsInline controls preload="metadata" className="max-h-[480px] w-full bg-black object-contain" />
            : kind === 'audio' ? <p key={url} className="mx-4 mb-3 flex items-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 py-2 text-sm text-[#65676B]"><MicIcon size={15} />Voice post</p>
            : <img key={url} src={url} alt="" className="max-h-[480px] w-full object-cover" />;
        })}
      </div>}
      <div className="h-2" />
    </article>
  );
};

/** "You have an unsaved post — Continue / Discard" (a post the server refused, or an older draft). */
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
