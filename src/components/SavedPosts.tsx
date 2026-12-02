import { usePreferences } from '../context/PreferencesContext';
import React, { useCallback, useEffect, useState } from 'react';
import { Bookmark, Loader2 } from 'lucide-react';
import { api } from '../services/api';
import { Post } from '../types';
import { PostCard } from './PostCard';
import { friendlyError } from '../services/friendlyError';

interface SavedPostsProps {
  onViewProfile: (userId: string) => void;
}

export const SavedPosts: React.FC<SavedPostsProps> = ({ onViewProfile }) => {
  const [posts, setPosts] = useState<Post[]>([]);
  const { t } = usePreferences();
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setIsLoading(true);
    setError('');
    try {
      setPosts(await api.getSavedPosts());
    } catch (err) {
      setError(friendlyError(err, 'Could not load your saved posts.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="ec-human space-y-3">
      <div className="bg-white dark:bg-[#242526] rounded-lg border border-[#DADDE1] dark:border-[#3A3B3C] px-4 py-3">
        <h1 className="text-2xl font-bold text-[#1A1A1A] dark:text-[#E4E6EB]">Saved</h1>
        <p className="text-[13px] text-[#65676B] dark:text-[#B0B3B8] mt-0.5">
          {!isLoading && !error && posts.length > 0
            ? `${posts.length} ${posts.length === 1 ? 'post' : 'posts'} · Only you can see this.`
            : 'Posts you save show here. Only you can see this.'}
        </p>
      </div>

      {isLoading && (
        <div className="flex justify-center py-10 text-[#65676B]">
          <Loader2 className="animate-spin" size={24} />
        </div>
      )}

      {error && !isLoading && (
        <div className="bg-white dark:bg-[#242526] rounded-lg border border-[#DADDE1] dark:border-[#3A3B3C] p-4 text-center">
          <p className="text-sm text-[#1A1A1A] dark:text-[#E4E6EB]">Could not load your saved posts. Check your connection and try again.</p>
          <button onClick={load} className="mt-3 px-4 py-2 bg-[#E4E6EB] hover:bg-[#D8DADF] text-[#1A1A1A] rounded-md text-sm font-semibold transition">{t('try_again')}</button>
        </div>
      )}

      {!isLoading && !error && posts.length === 0 && (
        <div className="bg-white dark:bg-[#242526] rounded-lg border border-[#DADDE1] dark:border-[#3A3B3C] px-6 py-10 text-center">
          <div className="mx-auto mb-3 h-14 w-14 rounded-full bg-[#E7F1EC] text-[#0B5C3F] flex items-center justify-center">
            <Bookmark size={26} />
          </div>
          <p className="font-semibold text-[#1A1A1A] dark:text-[#E4E6EB]">{t('saved_nothing')}</p>
          <p className="text-sm text-[#65676B] dark:text-[#B0B3B8] mt-1">Tap the bookmark on any post to keep it here for later.</p>
        </div>
      )}

      {posts.map(post => (
        <PostCard
          key={post.id}
          post={post}
          onPostUpdated={updated => setPosts(prev => prev.map(p => (p.id === updated.id ? updated : p)))}
          onPostDeleted={id => setPosts(prev => prev.filter(p => p.id !== id))}
          onViewProfile={onViewProfile}
        />
      ))}
    </div>
  );
};
