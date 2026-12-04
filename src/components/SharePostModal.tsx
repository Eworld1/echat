import React, { useState } from 'react';
import { X, Check } from 'lucide-react';
import { ShareAppsRow } from './ShareApps';
import { api } from '../services/api';
import { Post } from '../types';
import { useAuth } from '../context/AuthContext';
import { initialsAvatar } from '../utils/avatar';
import { echatCopyLink } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { useBackButton } from '../hooks/useBackButton';

interface SharePostModalProps {
  post: Post;
  onClose: () => void;
  /** Called after the post was re-shared to the user's timeline or sent to another app. */
  onShared: (sharesCount: number) => void;
}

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
  const countExternalShare = () => {
    api.sharePost(post.id).then(r => {
      const n = (r as { sharesCount?: number })?.sharesCount;
      if (typeof n === 'number') onShared(n);
    }).catch(() => {});
  };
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
      onShared(result.sharesCount ?? (post.sharesCount || 0) + 1);
      setDone(true);
      setTimeout(onClose, 1200);
    } catch (err) {
      setError(friendlyError(err, 'Could not share this post.'));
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
                <img src={user?.avatar || initialsAvatar(user?.name || '')} alt="" className="h-10 w-10 rounded-full object-cover" />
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
              <div className="rounded-lg border border-[#E4E6EB] bg-[#F7F8FA] p-2.5 text-[13px] text-[#65676B] line-clamp-2">
                <span className="font-semibold text-[#1A1A1A]">{authorName}: </span>{post.content || (post.mediaUrl ? 'Photo / video' : '')}
              </div>
              <div className="mt-3 flex justify-end">
                <button type="button" onClick={shareToTimeline} disabled={busy || done}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#0B5C3F] px-5 text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-60">
                  {done ? <><Check size={15} /> Shared</> : busy ? 'Sharing…' : 'Share now'}
                </button>
              </div>
              {error && <p className="mt-2 text-xs font-semibold text-[#C62828]">{error}</p>}
            </>
          ) : (
            <p className="text-sm text-[#65676B]">Only public posts can be shared to your Feed. This post is limited to its audience.</p>
          )}
        </div>

        {/* 2. Send with other apps */}
        <div className="mt-4 border-t border-[#E4E6EB] px-4 pt-3">
          <p className="mb-2 text-[17px] font-bold">Share to</p>
          {isPublic
            ? <ShareAppsRow url={url} text={text} subject={`${authorName} shared a post on eChat`} onShared={countExternalShare} />
            : <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-[#65676B]">This post is not public, so it can't be sent to other apps.</p>
                <button type="button" onClick={() => void copyLink()} className="whitespace-nowrap rounded-md bg-[#E4E6EB] px-3.5 py-2 text-xs font-semibold">{copied ? 'Copied' : 'Copy link'}</button>
              </div>}
        </div>
      </div>
    </div>
  );
};
