import React, { useEffect, useState } from 'react';
import { ArrowLeft, FileX2, Loader2 } from 'lucide-react';
import { api } from '../services/api';
import type { Post } from '../types';
import { PostCard } from '../components/PostCard';
import { ProfilePhotoPostCard } from '../components/ProfilePhotoPostCard';
import { listenProfilePhotoPost, type ProfilePhotoPost } from '../services/profilePhotoPosts';
import { friendlyError } from '../services/friendlyError';

/**
 * One post on its own screen (Facebook style): opened from a notification, a push or a shared link.
 * Comment notifications open the comments and highlight that exact comment.
 * A deleted post says "This post is no longer available" (it never just drops you on Home).
 */
export const PostDetail: React.FC<{
  postId: string;
  commentId?: string;
  openComments?: boolean;
  onBack: () => void;
  onViewProfile: (userId: string) => void;
}> = ({ postId, commentId = '', openComments = false, onBack, onViewProfile }) => {
  const isProfilePhoto = postId.startsWith('pp_');
  const [post, setPost] = useState<Post | null>(null);
  const [photoPost, setPhotoPost] = useState<ProfilePhotoPost | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'gone' | 'error'>('loading');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    window.scrollTo({ top: 0 });
    setState('loading'); setPost(null); setPhotoPost(null);
    // Profile picture posts live in Firestore and update live.
    if (isProfilePhoto) return listenProfilePhotoPost(postId, item => { setPhotoPost(item); setState(item ? 'ready' : 'gone'); });
    let alive = true;
    api.getPost(postId)
      .then(item => { if (alive) { setPost(item); setState('ready'); } })
      .catch(err => {
        if (!alive) return;
        if ((err as { code?: string })?.code === 'post-unavailable') setState('gone');
        else { setError(friendlyError(err, 'Could not open this post. Please try again.')); setState('error'); }
      });
    return () => { alive = false; };
  }, [postId, isProfilePhoto, retry]);

  return (
    <div className="mx-auto w-full max-w-[680px] space-y-3 pb-16" data-testid="post-detail">
      <button type="button" onClick={onBack} className="flex min-h-10 items-center gap-2 rounded-md px-2 text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB] dark:text-white dark:hover:bg-white/10">
        <ArrowLeft size={20} />Back
      </button>
      {state === 'loading' && <div className="grid place-items-center rounded-lg bg-white p-10 dark:bg-[#242526]"><Loader2 size={26} className="animate-spin text-[#65676B]" /></div>}
      {state === 'gone' && (
        <div role="status" className="rounded-lg bg-white p-8 text-center dark:bg-[#242526]">
          <FileX2 size={40} className="mx-auto text-[#65676B]" />
          <p className="mt-3 text-[17px] font-bold text-[#1A1A1A] dark:text-white">This post is no longer available</p>
          <p className="mt-1 text-sm text-[#65676B]">It may have been deleted, or only some people can see it.</p>
          <button type="button" onClick={onBack} className="mt-4 min-h-10 rounded-md bg-[#E4E6EB] px-4 text-[15px] font-semibold text-[#1A1A1A]">Go back</button>
        </div>
      )}
      {state === 'error' && (
        <div role="alert" className="rounded-lg bg-white p-8 text-center dark:bg-[#242526]">
          <p className="text-[15px] font-semibold text-[#1A1A1A] dark:text-white">{error}</p>
          <button type="button" onClick={() => setRetry(value => value + 1)} className="mt-4 min-h-10 rounded-md bg-[#0B5C3F] px-4 text-[15px] font-semibold text-white">Try again</button>
        </div>
      )}
      {state === 'ready' && post && (
        <PostCard post={post} detailMode focusCommentId={commentId} openComments={openComments || Boolean(commentId)}
          onPostUpdated={setPost} onPostDeleted={() => { setPost(null); setState('gone'); }} onViewProfile={onViewProfile} />
      )}
      {state === 'ready' && photoPost && <ProfilePhotoPostCard post={photoPost} onViewProfile={onViewProfile} />}
    </div>
  );
};
