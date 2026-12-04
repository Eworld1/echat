import React, { useState } from 'react';
import { X, Check } from 'lucide-react';
import { ShareAppsRow } from './ShareApps';
import { api } from '../services/api';
import { Post } from '../types';
import { useAuth } from '../context/AuthContext';
import { avatarSrc } from './UserAvatar';
import { assetUrl } from '../services/apiBase';
import { echatCopyLink } from './EchatDialog';
import { useBackButton } from '../hooks/useBackButton';

interface SharePostModalProps {
  post: Post;
  onClose: () => void;
  /** Called ONLY after the new shared post is saved on the user's timeline (never for other apps). */
  onShared: (sharesCount: number, sharedPost: Post) => void;
}

/** Fired after a share is saved, with the new post: Home puts it at the top at once (no refresh needed). */
export const POST_SHARED_EVENT = 'echat:post-shared';

export function postPermalink(postId: string): string {
  // /post/<id> shows a rich preview (image + title) when pasted in WhatsApp, Facebook… (see api/preview.ts).
  return `${window.location.origin}/post/${encodeURIComponent(postId)}`;
}

export const SharePostModal: React.FC<SharePostModalProps> = ({ post, onClose, onShared }) => {
  useBackButton(true, onClose);
  const { user } = useAuth();
  const [comment, setComment] = useState('');
  const [privacy, setPrivacy] = useState<'public' | 'friends' | 'only_me'>('public');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState(false);

  const isPublic = post.privacy === 'public';
  const canReshare = isPublic || post.authorId === user?.id;
  const url = postPermalink(post.id);
  const authorName = post.author?.name || 'Echat user';
  const text = `${authorName} on Echat: ${(post.content || '').slice(0, 120)}`.trim();
  // The real original (sharing a share shares the original, like Facebook): its photo, text, author and time.
  const original = post.sharedPostId && post.sharedPost ? post.sharedPost : { id: post.id, content: post.content, mediaUrl: post.mediaUrl, mediaType: post.mediaType, createdAt: post.createdAt, author: { id: post.authorId, name: authorName, avatar: post.author?.avatar || '' } };
  const originalPhoto = original.mediaUrl && original.mediaType !== 'audio' ? assetUrl(original.mediaUrl) : '';
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(url); } catch { void echatCopyLink(url); }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const shareToTimeline = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await api.sharePost(post.id, { toTimeline: true, comment, privacy });
      // Only a post that was really saved counts: no saved post = failed (no count, nothing shown).
      if (!result?.post?.id || typeof result.sharesCount !== 'number') throw new Error('not saved');
      onShared(result.sharesCount, result.post);
      setDone(true);
      setTimeout(onClose, 900);
    } catch {
      setError('Sharing failed, try again');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Share post" className="ec-human max-h-[92dvh] w-full max-w-[520px] overflow-y-auto rounded-t-2xl bg-white pb-[max(1rem,env(safe-area-inset-bottom))] text-[#1A1A1A] sm:rounded-2xl" onClick={ev => ev.stopPropagation()}>
        <div className="sticky top-0 z-10 bg-white pt-2">
          <div className="mx-auto h-1 w-9 rounded-full bg-[#CED0D4] sm:hidden" aria-hidden="true" />
          <div className="relative flex items-center justify-center border-b border-[#E4E6EB] px-4 py-3">
            <h3 className="text-[17px] font-bold">Share</h3>
            <button type="button" onClick={onClose} aria-label="Close" className="absolute right-3 grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF]"><X size={20} /></button>
          </div>
        </div>

        {/* 1. Share to your Feed (like Facebook) */}
        <div className="px-4 pt-4">
          {canReshare ? (
            <>
              <div className="flex items-center gap-2.5">
                <img src={avatarSrc(user?.avatar, user?.name || '')} data-avatar="" alt="" className="h-10 w-10 rounded-full object-cover" />
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-semibold">{user?.name || 'You'}</p>
                  <select value={privacy} onChange={ev => setPrivacy(ev.target.value as 'public' | 'friends' | 'only_me')} aria-label="Who can see it"
                    className="mt-0.5 rounded-md bg-[#E4E6EB] px-2 py-1 text-xs font-semibold">
                    <option value="public">Public</option>
                    <option value="friends">Friends</option>
                    <option value="only_me">Only me</option>
                  </select>
                </div>
              </div>
              <textarea value={comment} onChange={ev => setComment(ev.target.value)} rows={2} placeholder="Say something about this..."
                className="mt-3 w-full resize-none bg-transparent text-[16px] outline-none placeholder:text-[#65676B]" />
              {/* The original post, as it will show inside your shared post. */}
              <div data-testid="share-preview" className="overflow-hidden rounded-lg border border-[#DADDE1]">
                {originalPhoto && (original.mediaType === 'video'
                  ? <video src={originalPhoto} muted playsInline preload="metadata" className="block max-h-48 w-full bg-black object-cover" />
                  : <img src={originalPhoto} alt="" className="block max-h-48 w-full object-cover" />)}
                <div className="flex items-center gap-2 px-3 pt-2.5">
                  <img src={avatarSrc(original.author?.avatar, original.author?.name || 'eChat user')} data-avatar="" alt="" className="h-8 w-8 rounded-full object-cover" />
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-semibold">{original.author?.name || 'eChat user'}</p>
                    <p className="text-[11px] text-[#65676B]">{new Date(original.createdAt).toLocaleDateString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
                  </div>
                </div>
                <p className="line-clamp-3 whitespace-pre-wrap break-words px-3 pb-2.5 pt-1.5 text-[13px] text-[#1A1A1A]">{original.content || (original.mediaUrl ? (original.mediaType === 'video' ? 'Video' : original.mediaType === 'audio' ? 'Voice note' : 'Photo') : '')}</p>
              </div>
              <div className="mt-3 flex justify-end">
                <button type="button" onClick={shareToTimeline} disabled={busy || done}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#0B5C3F] px-5 text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-60">
                  {done ? <><Check size={15} /> Shared</> : busy ? 'Sharing…' : 'Share now'}
                </button>
              </div>
              {done && <p role="status" className="mt-2 text-right text-xs font-semibold text-[#0B5C3F]">Shared to your timeline</p>}
              {error && <p role="alert" className="mt-2 text-right text-sm font-semibold text-[#C62828]">{error}</p>}
            </>
          ) : (
            <p className="text-sm text-[#65676B]">Only public posts can be shared to your Feed. This post is limited to its audience.</p>
          )}
        </div>

        {/* 2. Send with other apps */}
        <div className="mt-4 border-t border-[#E4E6EB] px-4 pt-3">
          <p className="text-[17px] font-bold">Share to other apps</p>
          <p className="mb-2 text-xs text-[#65676B]">Send a link outside eChat</p>
          {isPublic
            ? <ShareAppsRow url={url} text={text} subject={`${authorName} shared a post on eChat`} />
            : <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-[#65676B]">This post is not public, so it can't be sent to other apps.</p>
                <button type="button" onClick={() => void copyLink()} className="whitespace-nowrap rounded-md bg-[#E4E6EB] px-3.5 py-2 text-xs font-semibold">{copied ? 'Copied' : 'Copy link'}</button>
              </div>}
        </div>
      </div>
    </div>
  );
};
