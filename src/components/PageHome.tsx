import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Flag, Heart, MessageCircle, PenSquare, Send, Users } from 'lucide-react';
import type { Page, PagePost } from '../types';
import { api } from '../services/api';
import { initialsAvatar } from '../utils/avatar';
import { PlacePostCard } from './PlacePostCard';
import { PostPhotosButton, PostPhotosPreview, usePostPhotos } from './PostPhotos';
import { DraftBanner, PendingPostCards } from './PendingPosts';
import { startBackgroundPost } from '../services/backgroundPost';
import { PagePeopleSheet } from './PagePeopleSheet';
import { VerifiedBadge } from './VerifiedBadge';
import { friendlyError } from '../services/friendlyError';

const greeting = () => {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};

/**
 * Home while using eChat as a Page (switch identity, like Facebook): the Page's greeting and stats,
 * "Post as <Page>", and ONLY the posts this Page made. Nothing personal is shown here.
 */
export const PageHome: React.FC<{ page: Page; onGoLive: () => void; onOpenPage: (pageId: string) => void }> = ({ page: initial, onGoLive, onOpenPage }) => {
  const [page, setPage] = useState<Page>(initial);
  const [loading, setLoading] = useState(true);
  const [composerOpen, setComposerOpen] = useState(false);
  const [text, setText] = useState('');
  const [posting, setPosting] = useState(false);
  const [people, setPeople] = useState<'followers' | 'likes' | null>(null);
  const [note, setNote] = useState('');
  const photos = usePostPhotos();
  const textRef = useRef<HTMLTextAreaElement | null>(null);

  const load = useCallback(async () => {
    try {
      setPage(await api.getPage(initial.id));
    } catch {
      setPage(initial);
    } finally {
      setLoading(false);
    }
  }, [initial]);
  useEffect(() => { setLoading(true); setPage(initial); void load(); }, [initial.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!note) return; const timer = window.setTimeout(() => setNote(''), 3000); return () => window.clearTimeout(timer); }, [note]);
  useEffect(() => { if (composerOpen) textRef.current?.focus(); }, [composerOpen]);

  // Only the Page's own posts: approved, written as the Page (followers' posts on the Page stay on the Page).
  const posts = (page.posts || [])
    .filter(post => (post.status || 'approved') === 'approved' && !post.authorName)
    .sort((a, b) => Number(b.id === page.pinnedPostId) - Number(a.id === page.pinnedPostId) || b.createdAt - a.createdAt);
  const updatePosts = (fn: (list: PagePost[]) => PagePost[]) => setPage(current => ({ ...current, posts: fn(current.posts || []) }));

  const draftScope = `page:${page.id}`;
  const publish = async () => {
    if (posting || (!text.trim() && photos.photos.length === 0)) return;
    // With photos: post in the background like Facebook ("Posting…" card with progress), as the Page.
    if (photos.photos.length) {
      const content = text.trim();
      const pageId = page.id;
      const pageName = page.name;
      startBackgroundPost({
        scope: draftScope, text: content, files: photos.photos.map(photo => photo.file), folder: 'echat/pages',
        publish: images => api.createPagePost(pageId, { content, images }),
        onPosted: created => { updatePosts(list => [created, ...list.filter(item => item.id !== created.id)]); setNote(`Posted as ${pageName}`); }
      });
      setText('');
      photos.clear();
      setComposerOpen(false);
      return;
    }
    setPosting(true);
    try {
      const created = await api.createPagePost(page.id, { content: text.trim() });
      updatePosts(list => [created, ...list]);
      setText('');
      photos.clear();
      setComposerOpen(false);
      setNote(`Posted as ${page.name}`);
    } catch (error) {
      photos.setMessage(friendlyError(error, 'Could not publish the post. Try again.'));
    } finally {
      setPosting(false);
    }
  };

  const avatar = page.avatar || initialsAvatar(page.name);
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const stats = [
    { key: 'followers', label: 'Followers', value: page.followers?.length || 0, icon: <Users size={18} />, onClick: () => setPeople('followers') },
    { key: 'likes', label: 'Likes', value: page.likes?.length || 0, icon: <Heart size={18} />, onClick: () => setPeople('likes') },
    { key: 'posts', label: 'Posts', value: posts.length, icon: <FileText size={18} />, onClick: () => document.getElementById('page-home-posts')?.scrollIntoView({ behavior: 'smooth' }) },
    { key: 'messages', label: 'Messages', value: 0, icon: <MessageCircle size={18} />, onClick: () => setNote('Pages cannot receive messages yet.') }
  ];

  return (
    <div className="ec-human mx-auto max-w-[620px] space-y-3 pb-16">
      {/* Greeting as the Page */}
      <section aria-label={`${page.name} dashboard`} className="rounded-lg border border-[#DADDE1] bg-white">
        <div className="flex items-center gap-3 px-3 pt-3">
          <button type="button" onClick={() => onOpenPage(page.id)} aria-label={`Open ${page.name}`} className="shrink-0">
            <img src={avatar} alt="" className="h-11 w-11 rounded-lg object-cover" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="break-words text-[17px] font-semibold leading-tight text-[#1A1A1A]">
              {greeting()}, {page.name}
              {page.isVerified && <span className="ml-1 inline-block align-[-2px]"><VerifiedBadge size={15} title="Verified Page" /></span>}
            </h1>
            <p className="text-xs text-[#65676B]">{today}</p>
          </div>
          <button type="button" onClick={onGoLive} className="flex min-h-9 shrink-0 items-center gap-2 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">
            <span className="h-2 w-2 rounded-full bg-[#E41E3F]" aria-hidden="true" />Go Live
          </button>
        </div>
        <div className="mt-2 grid select-none grid-cols-4 border-t border-[#DADDE1] [-webkit-touch-callout:none]">
          {stats.map(stat => (
            <button key={stat.key} type="button" onClick={stat.onClick} className="flex min-w-0 flex-col items-center gap-0.5 px-1 py-2.5 text-center hover:bg-[#F0F2F5]">
              <span className="text-[#65676B]">{stat.icon}</span>
              <span className="text-base font-semibold leading-tight text-[#1A1A1A]">{stat.value.toLocaleString()}</span>
              <span className="w-full truncate text-[11px] text-[#65676B]">{stat.label}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Post as the Page */}
      <section className="rounded-lg border border-[#DADDE1] bg-white px-3 pb-3 pt-3">
        <div className="flex items-center gap-2">
          <img src={avatar} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" />
          {!composerOpen ? (
            <button type="button" onClick={() => setComposerOpen(true)} className="min-w-0 flex-1 truncate rounded-full bg-[#F0F2F5] px-4 py-2.5 text-left text-[15px] text-[#65676B] hover:bg-[#E4E6EB]">
              What's on your mind, {page.name}?
            </button>
          ) : (
            <p className="min-w-0 flex-1 truncate text-sm font-semibold text-[#1A1A1A]">Post as {page.name}</p>
          )}
        </div>
        {composerOpen ? (
          <div className="mt-3">
            <textarea ref={textRef} value={text} onChange={event => setText(event.target.value)} rows={3} maxLength={5000}
              placeholder={`What's on your mind, ${page.name}?`} aria-label={`Write a post as ${page.name}`}
              className="w-full resize-none rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-3 text-[15px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F] focus:bg-white" />
            <PostPhotosPreview state={photos} disabled={posting} />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <PostPhotosButton state={photos} disabled={posting} />
              <div className="flex gap-2">
                <button type="button" onClick={() => { setComposerOpen(false); setText(''); photos.clear(); }} disabled={posting} className="h-10 rounded-md bg-[#E4E6EB] px-4 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-50">Cancel</button>
                <button type="button" onClick={() => void publish()} disabled={posting || (!text.trim() && photos.photos.length === 0)}
                  className="inline-flex h-10 items-center gap-2 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-50">
                  <Send size={15} />{posting ? (photos.uploading ? 'Uploading…' : 'Posting…') : 'Post'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setComposerOpen(true)} className="mt-3 flex w-full items-center justify-center gap-2 rounded-md py-2 text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5]">
            <PenSquare size={17} className="text-[#0B5C3F]" />Post as {page.name}
          </button>
        )}
      </section>

      {note && <p role="status" className="rounded-md bg-[#1A1A1A] px-4 py-2.5 text-center text-sm font-semibold text-white">{note}</p>}

      <DraftBanner scope={draftScope} onContinue={draft => { setText(draft.text); photos.add(draft.files); setComposerOpen(true); }} />

      {/* Only this Page's posts */}
      <div id="page-home-posts" className="space-y-3">
        <PendingPostCards scope={draftScope} authorName={page.name} authorAvatar={avatar} />
        {loading && posts.length === 0 ? (
          <div className="rounded-lg border border-[#DADDE1] bg-white p-6 text-center text-sm text-[#65676B]" role="status">Loading {page.name}'s posts…</div>
        ) : posts.length === 0 ? (
          <div className="rounded-lg border border-[#DADDE1] bg-white px-6 py-8 text-center">
            <Flag size={30} className="mx-auto mb-2 text-[#BCC0C4]" />
            <p className="text-[17px] font-semibold text-[#1A1A1A]">{page.name} has not posted yet</p>
            <button type="button" onClick={() => { setComposerOpen(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33]">
              <PenSquare size={16} />Create first post as Page
            </button>
          </div>
        ) : posts.map(post => (
          <PlacePostCard key={post.id} kind="pages" placeId={page.id} placeName={page.name} placeAvatar={page.avatar} placeVerified={page.isVerified}
            post={post} isAdmin pinned={post.id === page.pinnedPostId} canPin
            onPinChange={pin => setPage(current => ({ ...current, pinnedPostId: pin ? post.id : undefined }))}
            onChange={next => updatePosts(list => list.map(item => item.id === next.id ? next as PagePost : item))}
            onRemoved={postId => updatePosts(list => list.filter(item => item.id !== postId))} />
        ))}
      </div>

      {people === 'followers' && <PagePeopleSheet title={`Followers (${page.followers?.length || 0})`} ids={page.followers || []} emptyText="No followers yet" onClose={() => setPeople(null)} />}
      {people === 'likes' && <PagePeopleSheet title="People who liked this Page" ids={page.likes || []} emptyText="No likes yet" onClose={() => setPeople(null)} />}
    </div>
  );
};
