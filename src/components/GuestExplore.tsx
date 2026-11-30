import React, { useEffect, useState } from 'react';
import { UserAvatar } from './UserAvatar';
import { Eye, Heart, Image as ImageIcon, Lock, MessageCircle, Moon, Radio, Share2, Sun, X } from 'lucide-react';
import { api } from '../services/api';
import { assetUrl } from '../services/apiBase';
import { listenLiveStreams } from '../services/liveDiscovery';
import { listenV2Listings, type V2MarketListing } from '../services/v2Market';
import { usePreferences } from '../context/PreferencesContext';
import { avatarSrc } from './UserAvatar';
import { VoicePlayer } from './VoicePost';
import type { LiveStream, Post } from '../types';

interface Props {
  onLogin: () => void;
  onSignUp: () => void;
}

/** Posts shown before the "Join eChat" banner. */
const POSTS_BEFORE_BANNER = 4;

const timeAgo = (ms: number) => {
  const minutes = Math.max(1, Math.round((Date.now() - ms) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};
const price = (value: number) => (value > 0 ? `Le ${Math.round(value).toLocaleString()}` : 'Free');
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

const CARD = 'rounded-lg border border-[#DADDE1] bg-white dark:border-[#3A3B3C] dark:bg-[#242526]';
const GREEN_BUTTON = 'min-h-10 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white transition hover:bg-[#094A33]';
const GREY_BUTTON = 'min-h-10 rounded-md bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A] transition hover:bg-[#D8DADF] dark:bg-[#3A3B3C] dark:text-[#E4E6EB]';

/** Small green "e" bubble + "eChat". */
const Logo: React.FC = () => (
  <span className="flex items-center gap-1.5" aria-label="eChat" role="img">
    <svg viewBox="0 0 44 44" className="h-8 w-8" aria-hidden="true">
      <path d="M10 4h24a8 8 0 0 1 8 8v14a8 8 0 0 1-8 8H18l-8 7v-7.4A8 8 0 0 1 2 26V12a8 8 0 0 1 8-8z" fill="#0B5C3F" />
      <text x="22" y="29" textAnchor="middle" fontFamily="Inter, ui-sans-serif, system-ui, sans-serif" fontSize="27" fontWeight="800" fill="#ffffff">e</text>
    </svg>
    <span className="text-xl font-bold text-[#0B5C3F] dark:text-[#6FCF97]">eChat</span>
  </span>
);

const postImage = (post: Post) => post.mediaType === 'image' ? (post.mediaUrls?.[0] || post.mediaUrl) : undefined;

/**
 * "Continue as guest": a read-only look at eChat: public posts and Marketplace only.
 * Stories, voice status and chat are for members (the server refuses /api/stories without a signed-in account),
 * so guests see a locked Stories row. Liking, commenting, chatting and posting ask the visitor to join.
 */
export const GuestExplore: React.FC<Props> = ({ onLogin, onSignUp }) => {
  const { resolvedTheme, setTheme } = usePreferences();
  const [posts, setPosts] = useState<Post[]>([]);
  const [postsLoading, setPostsLoading] = useState(true);
  const [postsError, setPostsError] = useState(false);
  const [lives, setLives] = useState<LiveStream[]>([]);
  const [listings, setListings] = useState<V2MarketListing[]>([]);
  const [prompt, setPrompt] = useState('');

  useEffect(() => {
    let active = true;
    api.getPostsPage()
      .then(page => { if (active) setPosts(page.posts.filter(post => post.privacy === 'public').slice(0, 12)); })
      .catch(() => { if (active) setPostsError(true); })
      .finally(() => { if (active) setPostsLoading(false); });
    const stopLives = listenLiveStreams(items => setLives(items.slice(0, 8)), () => setLives([]));
    const stopListings = listenV2Listings(items => setListings(items.filter(item => item.status !== 'sold' && item.photos?.length).slice(0, 6)), () => setListings([]));
    return () => { active = false; stopLives(); stopListings(); };
  }, []);

  const join = (reason: string) => () => setPrompt(reason);
  const dark = resolvedTheme === 'dark';

  const joinBanner = (
    <section aria-label="Join eChat" className="rounded-lg border border-[#CFE3D8] bg-[#E7F1EC] p-4 text-center dark:border-[#2F4A3D] dark:bg-[#1E2B25]">
      <h3 className="text-[17px] font-bold text-[#1A1A1A] dark:text-[#E4E6EB]">See more on eChat</h3>
      <p className="mt-1 text-sm text-[#1A1A1A] dark:text-[#B0B3B8]">Join free to see more posts, follow friends and family, and chat with them.</p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={onSignUp} className={GREEN_BUTTON}>Join eChat</button>
        <button type="button" onClick={onLogin} className="min-h-10 rounded-md bg-white px-4 text-sm font-semibold text-[#1A1A1A] transition hover:bg-[#F0F2F5] dark:bg-[#3A3B3C] dark:text-[#E4E6EB]">Log in</button>
      </div>
    </section>
  );

  return (
    <div className="ec-human min-h-dvh bg-[#F0F2F5] text-[#1A1A1A] dark:bg-[#18191A] dark:text-[#E4E6EB]">
      <header className="sticky top-0 z-30 border-b border-[#DADDE1] bg-white dark:border-[#3A3B3C] dark:bg-[#242526]">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4">
          <Logo />
          <span className="ml-1 hidden rounded-full bg-[#F0F2F5] px-2.5 py-1 text-xs font-semibold text-[#65676B] dark:bg-[#3A3B3C] dark:text-[#B0B3B8] sm:inline">Guest</span>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label={dark ? 'Light mode' : 'Dark mode'} className="grid h-10 w-10 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF] dark:bg-[#3A3B3C] dark:text-[#E4E6EB]">{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
            <button type="button" onClick={onLogin} className={`hidden sm:block ${GREY_BUTTON}`}>Log in</button>
            <button type="button" onClick={onSignUp} className={GREEN_BUTTON}>Join free</button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 px-3 pb-16 pt-4 sm:px-4">
        <section className={`${CARD} p-4`}>
          <h1 className="text-2xl font-bold">See what people are sharing on eChat</h1>
          <p className="mt-1 text-sm text-[#65676B] dark:text-[#B0B3B8]">You're looking as a guest. Create a free account to like, comment, chat and post.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={onSignUp} className={GREEN_BUTTON}>Create free account</button>
            <button type="button" onClick={onLogin} className={GREY_BUTTON}>I have an account</button>
          </div>
        </section>

        {/* Stories: members only */}
        <section aria-labelledby="guest-stories" className={`${CARD} p-3`}>
          <h2 id="guest-stories" className="mb-2 flex items-center gap-1.5 text-[17px] font-bold"><Lock size={16} className="text-[#65676B]" />Stories</h2>
          <div className="flex items-center gap-3">
            <div aria-hidden="true" className="flex shrink-0 gap-1.5">
              {[0, 1, 2].map(index => <span key={index} className="grid h-24 w-14 place-items-center rounded-md bg-[#E4E6EB] text-[#8A8D91] dark:bg-[#3A3B3C]"><Lock size={16} /></span>)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-semibold">Join eChat to see Stories</p>
              <p className="mt-0.5 text-[13px] text-[#65676B] dark:text-[#B0B3B8]">Stories and voice status from friends and family are for members only.</p>
              <button type="button" onClick={onSignUp} className={`mt-2 ${GREEN_BUTTON}`}>Join</button>
            </div>
          </div>
        </section>

        {/* Live now */}
        {lives.length > 0 && (
          <section aria-labelledby="guest-live">
            <h2 id="guest-live" className="mb-2 flex items-center gap-2 text-[17px] font-bold"><span className="h-2 w-2 rounded-full bg-[#E41E3F]" />Live now</h2>
            <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 [scrollbar-width:none] sm:-mx-4 sm:px-4">
              {lives.map(stream => (
                <button key={stream.id} type="button" onClick={join('Join eChat to watch live videos and chat with the host.')} className="relative aspect-[3/4] w-36 shrink-0 overflow-hidden rounded-lg bg-[#1A1A1A] text-left text-white">
                  <img src={avatarSrc(stream.hostAvatar, stream.hostName)} alt="" className="absolute inset-0 h-full w-full object-cover opacity-70" />
                  <span className="absolute left-2 top-2 rounded bg-[#E41E3F] px-1.5 py-0.5 text-[10px] font-bold">LIVE</span>
                  <span className="absolute right-2 top-2 flex items-center gap-1 rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-semibold"><Eye size={11} />{stream.viewersCount || 0}</span>
                  <span className="absolute inset-x-2 bottom-2 [text-shadow:0_1px_3px_rgba(0,0,0,.9)]"><b className="block truncate text-sm">{stream.hostName}</b><span className="block truncate text-[11px] text-white/85">{stream.title || 'Live now'}</span></span>
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          {/* Posts */}
          <section aria-labelledby="guest-posts" className="space-y-3">
            <h2 id="guest-posts" className="sr-only">Public posts</h2>
            <button type="button" onClick={join('Join eChat to share posts, photos and voice notes with your friends.')} className={`${CARD} flex w-full items-center gap-3 p-3 text-left`}>
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] dark:bg-[#3A3B3C]"><ImageIcon size={18} /></span>
              <span className="flex-1 rounded-full bg-[#F0F2F5] px-4 py-2.5 text-[15px] text-[#65676B] dark:bg-[#3A3B3C] dark:text-[#B0B3B8]">What's on your mind?</span>
            </button>

            {postsLoading && Array.from({ length: 2 }, (_, index) => <div key={index} className={`${CARD} h-56 animate-pulse`} />)}
            {!postsLoading && postsError && <p className={`${CARD} p-4 text-sm text-[#65676B]`}>Could not load posts. Check your connection and try again.</p>}
            {!postsLoading && !postsError && posts.length === 0 && <p className={`${CARD} p-4 text-sm text-[#65676B]`}>No public posts to show yet.</p>}

            {posts.map((post, index) => {
              const image = postImage(post);
              const name = post.author?.name || 'eChat member';
              const likes = post.reactions?.length || 0;
              const comments = post.comments?.length || 0;
              return (
                <React.Fragment key={post.id}>
                  <article className={`${CARD} overflow-hidden`}>
                    <header className="flex items-center gap-2.5 px-4 pt-3">
                      <UserAvatar src={post.author?.avatar} name={name} size={40} />
                      <div className="min-w-0"><p className="truncate text-[15px] font-semibold">{name}</p><p className="text-[13px] text-[#65676B] dark:text-[#B0B3B8]">{timeAgo(post.createdAt)} · Public</p></div>
                    </header>
                    {post.content && <p className="line-clamp-5 whitespace-pre-wrap break-words px-4 pt-2 text-[15px] leading-relaxed">{post.content}</p>}
                    {image && <img src={assetUrl(image)} alt="" loading="lazy" className="mt-3 max-h-[520px] w-full bg-[#F0F2F5] object-cover dark:bg-[#18191A]" />}
                    {post.mediaType === 'video' && post.mediaUrl && <video src={assetUrl(post.mediaUrl)} poster={post.thumbnailUrl ? assetUrl(post.thumbnailUrl) : undefined} controls playsInline preload="metadata" className="mt-3 max-h-[520px] w-full bg-black" />}
                    {post.mediaType === 'audio' && post.mediaUrl && <div className="px-4 pt-3"><VoicePlayer src={assetUrl(post.mediaUrl)} duration={post.mediaDuration} /></div>}
                    {(likes > 0 || comments > 0) && (
                      <p className="flex justify-between px-4 pt-2 text-[13px] text-[#65676B] dark:text-[#B0B3B8]"><span>{likes > 0 ? plural(likes, 'like') : ''}</span><span>{comments > 0 ? plural(comments, 'comment') : ''}</span></p>
                    )}
                    <div className="mx-3 mt-2 grid grid-cols-3 border-t border-[#E4E6EB] py-1 text-sm font-semibold text-[#65676B] dark:border-[#3A3B3C] dark:text-[#B0B3B8]">
                      <button type="button" onClick={join('Join eChat to like posts.')} className="flex min-h-10 items-center justify-center gap-2 rounded-md hover:bg-[#F0F2F5] dark:hover:bg-[#3A3B3C]"><Heart size={18} />Like</button>
                      <button type="button" onClick={join('Join eChat to comment on posts.')} className="flex min-h-10 items-center justify-center gap-2 rounded-md hover:bg-[#F0F2F5] dark:hover:bg-[#3A3B3C]"><MessageCircle size={18} />Comment</button>
                      <button type="button" onClick={join('Join eChat to share posts with your friends.')} className="flex min-h-10 items-center justify-center gap-2 rounded-md hover:bg-[#F0F2F5] dark:hover:bg-[#3A3B3C]"><Share2 size={18} />Share</button>
                    </div>
                  </article>
                  {index === POSTS_BEFORE_BANNER - 1 && posts.length > POSTS_BEFORE_BANNER && joinBanner}
                </React.Fragment>
              );
            })}
            {!postsLoading && posts.length > 0 && posts.length <= POSTS_BEFORE_BANNER && joinBanner}
          </section>

          {/* Marketplace */}
          <aside aria-labelledby="guest-market" className="space-y-2">
            <h2 id="guest-market" className="text-[17px] font-bold">Marketplace</h2>
            {listings.length > 0 ? (
              <div className="grid grid-cols-2 gap-2">
                {listings.map(item => (
                  <button key={item.id} type="button" onClick={join('Join eChat to message sellers and buy safely.')} className={`${CARD} overflow-hidden text-left`}>
                    <img src={assetUrl(item.photos[0])} alt="" loading="lazy" className="aspect-square w-full bg-[#F0F2F5] object-cover dark:bg-[#18191A]" />
                    <span className="block p-2"><b className="block text-sm font-semibold">{price(item.price)}</b><span className="block truncate text-[13px] text-[#65676B] dark:text-[#B0B3B8]">{item.title}</span></span>
                  </button>
                ))}
              </div>
            ) : <p className={`${CARD} p-4 text-sm text-[#65676B]`}>Items for sale will show here.</p>}
            <button type="button" onClick={join('Join eChat to go live and reach people across Sierra Leone.')} className="flex min-h-10 w-full items-center justify-center gap-2 rounded-md bg-[#E41E3F] text-sm font-semibold text-white transition hover:bg-[#C8102E]"><Radio size={17} />Go live</button>
          </aside>
        </div>
      </main>

      {prompt && (
        <div role="dialog" aria-modal="true" aria-label="Create Free Account to continue" className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4" onClick={() => setPrompt('')}>
          <div onClick={event => event.stopPropagation()} className="relative w-full max-w-sm rounded-t-lg bg-white p-5 text-center sm:rounded-lg dark:bg-[#242526]">
            <button type="button" onClick={() => setPrompt('')} aria-label="Close" className="absolute right-3 top-3 grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF] dark:bg-[#3A3B3C] dark:text-[#E4E6EB]"><X size={18} /></button>
            <div className="flex justify-center pt-2"><Logo /></div>
            <h3 className="mt-3 text-xl font-bold">Create Free Account to continue</h3>
            <p className="mt-1 text-sm text-[#65676B] dark:text-[#B0B3B8]">{prompt}</p>
            <button type="button" onClick={onSignUp} className="mt-4 min-h-11 w-full rounded-md bg-[#0B5C3F] text-[15px] font-semibold text-white transition hover:bg-[#094A33]">Join</button>
            <button type="button" onClick={onLogin} className="mt-2 min-h-11 w-full rounded-md text-sm font-semibold text-[#0B5C3F] hover:bg-[#F0F2F5] dark:text-[#6FCF97] dark:hover:bg-[#3A3B3C]">I already have an account</button>
          </div>
        </div>
      )}
    </div>
  );
};
