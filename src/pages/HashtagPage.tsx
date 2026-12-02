import React, { useCallback, useEffect, useState } from 'react';
import { Hash, Loader2, Play } from 'lucide-react';
import { api } from '../services/api';
import { friendlyError } from '../services/friendlyError';
import { getReelsByHashtag, type Reel } from '../services/reels/reelsStore';
import { PostCard } from '../components/PostCard';
import type { Post } from '../types';

interface Props { tag: string; onViewProfile: (userId: string) => void }

const openReel = (id: string) => {
  window.history.pushState({ echatApp: true, tab: 'reels' }, '', `/reels?r=${encodeURIComponent(id)}`);
  window.dispatchEvent(new Event('echat:navigate'));
};

/** /hashtag/<tag>: every post and public reel with this #hashtag, newest first. */
export const HashtagPage: React.FC<Props> = ({ tag, onViewProfile }) => {
  const [posts, setPosts] = useState<Post[]>([]);
  const [reels, setReels] = useState<Reel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    const [postResult, reelResult] = await Promise.allSettled([api.getHashtagPosts(tag), getReelsByHashtag(tag)]);
    setPosts(postResult.status === 'fulfilled' ? postResult.value : []);
    setReels(reelResult.status === 'fulfilled' ? reelResult.value : []);
    if (postResult.status === 'rejected' && reelResult.status === 'rejected') setError(friendlyError(postResult.reason, 'Could not load these posts. Please try again.'));
    setLoading(false);
  }, [tag]);

  useEffect(() => { void load(); }, [load]);

  const total = posts.length + reels.length;
  return (
    <div className="ec-human space-y-3">
      <div className="flex items-center gap-3 rounded-lg border border-[#DADDE1] bg-white px-4 py-3 dark:border-[#3A3B3C] dark:bg-[#242526]">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#E7F3FF] ec-tag"><Hash size={24} /></span>
        <div className="min-w-0">
          <h1 className="ec-tag truncate text-2xl font-bold">#{tag}</h1>
          <p className="text-[13px] text-[#65676B] dark:text-[#B0B3B8]">
            {loading ? 'Loading…' : total ? `${posts.length} ${posts.length === 1 ? 'post' : 'posts'}${reels.length ? ` · ${reels.length} ${reels.length === 1 ? 'reel' : 'reels'}` : ''}` : 'No posts yet'}
          </p>
        </div>
      </div>

      {loading && <div className="flex justify-center py-10 text-[#65676B]"><Loader2 className="animate-spin" size={24} /></div>}

      {error && !loading && (
        <div className="rounded-lg border border-[#DADDE1] bg-white p-4 text-center dark:border-[#3A3B3C] dark:bg-[#242526]">
          <p className="text-sm text-[#1A1A1A] dark:text-[#E4E6EB]">{error}</p>
          <button type="button" onClick={() => void load()} className="mt-3 rounded-md bg-[#E4E6EB] px-4 py-2 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">Try again</button>
        </div>
      )}

      {!loading && !error && total === 0 && (
        <div className="rounded-lg border border-[#DADDE1] bg-white px-6 py-10 text-center dark:border-[#3A3B3C] dark:bg-[#242526]">
          <p className="font-semibold text-[#1A1A1A] dark:text-[#E4E6EB]">No posts with #{tag} yet</p>
          <p className="mt-1 text-sm text-[#65676B] dark:text-[#B0B3B8]">Write #{tag} in a post, comment or reel caption to be the first.</p>
        </div>
      )}

      {!loading && reels.length > 0 && (
        <section className="rounded-lg border border-[#DADDE1] bg-white p-3 dark:border-[#3A3B3C] dark:bg-[#242526]">
          <h2 className="mb-2 text-[17px] font-bold text-[#1A1A1A] dark:text-[#E4E6EB]">Reels</h2>
          <div className="grid grid-cols-3 gap-1.5">
            {reels.slice(0, 30).map(reel => (
              <button key={reel.id} type="button" onClick={() => openReel(reel.id)} aria-label={`Open reel by ${reel.creatorName}`} className="relative aspect-[9/16] overflow-hidden rounded-md bg-[#1A1A1A]">
                {reel.coverUrl && <img src={reel.coverUrl} alt="" loading="lazy" className="h-full w-full object-cover" />}
                <span className="absolute bottom-1 left-1 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-[11px] font-semibold text-white"><Play size={11} fill="currentColor" />{reel.views}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {!loading && posts.map(post => (
        <PostCard
          key={post.id}
          post={post}
          onPostUpdated={updated => setPosts(previous => previous.map(item => (item.id === updated.id ? updated : item)))}
          onPostDeleted={id => setPosts(previous => previous.filter(item => item.id !== id))}
          onViewProfile={onViewProfile}
        />
      ))}
    </div>
  );
};
