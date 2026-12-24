import { PHOTO_ACCEPT } from '../services/photoUpload';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Copy, Flag, Images, Loader2, MessageCircle, MessageSquare, MoreHorizontal, Pencil, Pin, Plus, RefreshCw, Send, Share2, ThumbsUp, Trash2, User as UserIcon, Users, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, type PlaceKindPath } from '../services/api';
import { initialsAvatar } from '../utils/avatar';
import { UserAvatar } from './UserAvatar';
import { VerifiedBadge } from './VerifiedBadge';
import { ChatMediaViewer, type ChatMediaItem } from './ChatMediaViewer';
import { MAX_POST_IMAGES, PHOTO_MESSAGES, PostPhotosView, photoFileProblem, uploadPostPhoto } from './PostPhotos';
import { WaitingBadge } from './PostApproval';
import { OnTop } from './PlaceSettings';
import type { Comment, Group, GroupPost, PagePost, SharedPlacePost, User } from '../types';
import { echatConfirm } from './EchatDialog';
import { friendlyError } from '../services/friendlyError';
import { RichText } from './RichText';
import { SharesListModal } from './SharesListModal';
import { openUserProfile } from '../utils/profileNav';
import { playSound } from '../utils/sounds';
import { deleteNow, isDeleted, useDeletedVersion } from '../services/deleteQueue';
import { onCommentRefused, onCommentSaved, queueComment, serverCommentId, usePendingComments, type QueuedComment } from '../services/commentOutbox';

/**
 * One Group / Page post, like Facebook: Like / Comment / Share (counts, who liked), comments with replies,
 * comment likes, edit and delete, and the ⋯ menu (Edit Post for the person who posted, Delete for them or
 * the admin). Likes and comments change on screen at once and are saved in the background; if saving fails
 * they go back and a short message shows.
 */

type PlacePost = PagePost | GroupPost;
type LocalComment = Comment & { sending?: boolean };

interface PlacePostCardProps {
  kind: PlaceKindPath;
  placeId: string;
  placeName: string;
  placeAvatar?: string;
  placeVerified?: boolean;
  post: PlacePost;
  /** Page / group admin: may delete any post or comment (never edit someone else's post). */
  isAdmin: boolean;
  onChange: (post: PlacePost) => void;
  onRemoved: (postId: string) => void;
  /** Pinned at the top of the feed (one per Page / Group). */
  pinned?: boolean;
  /** Owner / admins: Pin / Unpin in the ⋯ menu. */
  canPin?: boolean;
  onPinChange?: (pinned: boolean) => void;
}

const GREEN = '#0B5C3F';
const when = (at: number) => {
  const diff = Date.now() - at;
  if (diff < 60_000) return 'Just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
};
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const photosOf = (post: { images?: string[]; mediaUrl?: string; mediaType?: string }) => (post.images?.length ? post.images : post.mediaUrl && post.mediaType !== 'video' ? [post.mediaUrl] : []);
export const placePostLink = (kind: PlaceKindPath, placeId: string, postId: string) =>
  `${window.location.origin}/${kind}?${kind === 'pages' ? 'page' : 'group'}=${encodeURIComponent(placeId)}&post=${encodeURIComponent(postId)}`;

let tempId = 0;

const PlacePostCardBody: React.FC<PlacePostCardProps> = ({ kind, placeId, placeName, placeAvatar, placeVerified, post, isAdmin, onChange, onRemoved, pinned = false, canPin = false, onPinChange }) => {
  const { user, activePage } = useAuth();
  const uid = user?.id || '';
  // Using Echat as a Page: likes are the Page's (the server checks I manage it).
  const likerId = activePage?.id || uid;
  const [p, setP] = useState<PlacePost>(post);
  const [comments, setComments] = useState<LocalComment[]>(post.comments || []);
  // Take the parent's copy only when it really changed elsewhere (not our own change coming back).
  const ownCommit = useRef<PlacePost | null>(null);
  useEffect(() => {
    if (post === ownCommit.current) return;
    setP(post);
    setComments(post.comments || []);
  }, [post]);
  const latest = useRef(p);
  latest.current = p;

  const [notice, setNotice] = useState('');
  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(current => (current === text ? '' : current)), 3500); };
  const [menuOpen, setMenuOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [sharesListOpen, setSharesListOpen] = useState(false);
  const [likersOpen, setLikersOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const pending = p.status === 'pending';
  const isMine = p.authorId === uid;
  const pageIdentity = kind === 'pages' && !p.authorName; // the owner posted as the page
  const authorName = pageIdentity ? placeName : (p.authorName || 'Echat member');
  const authorAvatar = pageIdentity ? (placeAvatar || initialsAvatar(placeName)) : (p.authorAvatar || '');
  const likes = p.likes || [];
  const liked = likes.includes(likerId);
  const commentCount = comments.length;
  const shares = p.sharesCount || 0;

  const commit = (next: PlacePost) => { ownCommit.current = next; latest.current = next; setP(next); onChange(next); };

  /* ---- Like: instant on screen, saved after; goes back if saving fails ---- */
  const likeSeq = useRef(0);
  const toggleLike = () => {
    if (!uid || pending) return;
    const want = !liked;
    if (want) playSound('like_pop');
    const before = latest.current.likes || [];
    commit({ ...latest.current, likes: want ? [...before.filter(id => id !== likerId), likerId] : before.filter(id => id !== likerId) });
    const seq = ++likeSeq.current;
    api.likePlacePost(kind, placeId, p.id, want).then(result => {
      if (seq === likeSeq.current) commit({ ...latest.current, likes: result.likes });
    }).catch(() => {
      if (seq !== likeSeq.current) return;
      commit({ ...latest.current, likes: before });
      flash('Like failed, try again');
    });
  };

  const openComments = () => {
    setCommentsOpen(true);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const syncComments = (next: LocalComment[]) => {
    setComments(next);
    commit({ ...latest.current, comments: next.filter(comment => !comment.sending) });
  };
  const commentsRef = useRef(comments);
  commentsRef.current = comments;

  /** Pin moves it to the top at once (the old pin comes off); goes back if saving fails. */
  const togglePin = async () => {
    setMenuOpen(false);
    const want = !pinned;
    onPinChange?.(want);
    try { await api.pinPlacePost(kind, placeId, p.id, want); flash(want ? 'Post pinned' : 'Post unpinned'); }
    catch (e) { onPinChange?.(!want); flash(friendlyError(e, 'Could not pin the post')); }
  };

  // Instant delete (services/deleteQueue): gone at once, deleted on the server in the background.
  const deletePost = () => {
    setMenuOpen(false);
    deleteNow({ kind: 'placePost', place: kind, placeId, id: p.id });
    onRemoved(p.id);
  };

  return (
    <article id={`post-${p.id}`} className="rounded-lg border border-[#DADDE1] bg-white">
      {pinned && <p className="flex items-center gap-1.5 border-b border-[#E4E6EB] px-4 py-2 text-[13px] font-semibold text-[#0B5C3F]"><Pin size={14} className="fill-[#0B5C3F]" />Pinned Post</p>}
      {/* header */}
      <div className="flex items-start gap-3 px-4 pt-3">
        {pageIdentity
          ? <img src={authorAvatar} alt="" className="h-10 w-10 shrink-0 rounded-md border border-[#DADDE1] object-cover" />
          : <UserAvatar src={authorAvatar} name={authorName} size={40} />}
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-1 text-[15px] font-semibold text-[#1A1A1A]">
            <span className="truncate">{authorName}</span>
            {pageIdentity && placeVerified && <VerifiedBadge size={14} title="Verified Page" />}
          </p>
          <p className="text-xs text-[#65676B]">{when(p.createdAt)}{p.editedAt ? ' · Edited' : ''}</p>
        </div>
        {(isMine || isAdmin || (canPin && !pending)) && (
          <div className="relative">
            <button type="button" onClick={() => setMenuOpen(open => !open)} aria-label="Post options" aria-expanded={menuOpen} className="grid h-9 w-9 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><MoreHorizontal size={20} /></button>
            {menuOpen && <>
              <button type="button" aria-label="Close menu" onClick={() => setMenuOpen(false)} className="fixed inset-0 z-10 cursor-default" />
              <div role="menu" className="absolute right-0 top-10 z-20 w-44 overflow-hidden rounded-lg border border-[#DADDE1] bg-white py-1 text-sm font-semibold text-[#1A1A1A]">
                {canPin && !pending && <button type="button" role="menuitem" onClick={() => void togglePin()} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[#F0F2F5]"><Pin size={16} />{pinned ? 'Unpin Post' : 'Pin Post'}</button>}
                {isMine && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setEditOpen(true); }} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[#F0F2F5]"><Pencil size={16} />Edit Post</button>}
                {(isMine || isAdmin) && <button type="button" role="menuitem" onClick={() => void deletePost()} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left text-[#E41E3F] hover:bg-[#F0F2F5]"><Trash2 size={16} />Delete Post</button>}
              </div>
            </>}
          </div>
        )}
      </div>

      {/* body */}
      {p.content && <p className="whitespace-pre-wrap break-words px-4 pt-2 text-[15px] leading-relaxed text-[#1A1A1A]"><RichText text={p.content} /></p>}
      {p.sharedFrom && <SharedFromBox shared={p.sharedFrom} />}
      <div className="px-4 pt-2"><PostPhotosView images={p.images} mediaUrl={p.mediaUrl} mediaType={p.mediaType} alt={`Photo by ${authorName}`} /></div>
      {pending && <div className="px-4 pt-2"><WaitingBadge /></div>}

      {!pending && <>
        {/* counts */}
        {(likes.length > 0 || commentCount > 0 || shares > 0) && (
          <div className="flex items-center justify-between gap-2 px-4 pt-2 text-[13px] text-[#65676B]">
            <button type="button" disabled={!likes.length} onClick={() => setLikersOpen(true)} className="flex items-center gap-1 hover:underline disabled:no-underline">
              {likes.length > 0 && <span className="grid h-[18px] w-[18px] place-items-center rounded-full" style={{ background: GREEN }}><ThumbsUp size={10} fill="white" color="white" /></span>}
              {likes.length > 0 ? plural(likes.length, 'Like') : ''}
            </button>
            <span className="flex items-center gap-1">
              {commentCount > 0 && <button type="button" onClick={() => setCommentsOpen(open => !open)} className="hover:underline">{plural(commentCount, 'Comment')}</button>}
              {commentCount > 0 && shares > 0 && <span aria-hidden="true">•</span>}
              {shares > 0 && <button type="button" onClick={() => setSharesListOpen(true)} aria-label={`${plural(shares, 'Share')}. See who shared`} className="hover:underline">{plural(shares, 'Share')}</button>}
            </span>
          </div>
        )}

        {/* actions */}
        <div className="mx-4 mt-2 grid grid-cols-3 border-t border-[#E4E6EB] py-1">
          <button type="button" onClick={toggleLike} aria-pressed={liked} className={`flex h-10 items-center justify-center gap-1.5 rounded-md text-sm font-semibold hover:bg-[#F0F2F5] ${liked ? 'text-[#0B5C3F]' : 'text-[#65676B]'}`}>
            <ThumbsUp size={19} fill={liked ? GREEN : 'none'} color={liked ? GREEN : 'currentColor'} />Like
          </button>
          <button type="button" onClick={openComments} className="flex h-10 items-center justify-center gap-1.5 rounded-md text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5]"><MessageCircle size={19} />Comment</button>
          <button type="button" onClick={() => setShareOpen(true)} className="flex h-10 items-center justify-center gap-1.5 rounded-md text-sm font-semibold text-[#65676B] hover:bg-[#F0F2F5]"><Share2 size={19} />Share</button>
        </div>
      </>}

      {notice && <p role="status" className="mx-4 mb-2 rounded-md bg-[#F0F2F5] px-3 py-2 text-xs font-semibold text-[#1A1A1A]">{notice}</p>}

      {!pending && commentsOpen && (
        <CommentsBlock
          kind={kind} placeId={placeId} postId={p.id} postOwnerId={p.authorId} isAdmin={isAdmin} me={user}
          comments={comments} commentsRef={commentsRef} onComments={syncComments} inputRef={inputRef} flash={flash}
        />
      )}
      {pending || commentsOpen ? <div className="h-3" /> : <div className="h-1" />}

      {likersOpen && <LikersSheet kind={kind} placeId={placeId} postId={p.id} count={likes.length} onClose={() => setLikersOpen(false)} />}
      {shareOpen && (
        <ShareSheet kind={kind} placeId={placeId} post={p} onClose={() => setShareOpen(false)}
          onShared={(message) => { setShareOpen(false); flash(message); }}
          onCountSet={count => commit({ ...latest.current, sharesCount: count })} />
      )}
      {sharesListOpen && <SharesListModal load={() => api.getPlacePostShares(kind, placeId, p.id)} onClose={() => setSharesListOpen(false)} onViewProfile={openUserProfile} />}
      {editOpen && (
        <EditPostModal kind={kind} placeId={placeId} post={p} onClose={() => setEditOpen(false)}
          onSaved={saved => { setEditOpen(false); commit({ ...latest.current, ...saved, comments: latest.current.comments }); flash(saved.status === 'pending' ? 'Your post is waiting for admin approval' : 'Post updated'); }} />
      )}
    </article>
  );
};

/* ------------------------------------------------------------------ shared from */

export const SharedFromBox: React.FC<{ shared: SharedPlacePost }> = ({ shared }) => (
  <div className="mx-4 mt-2 overflow-hidden rounded-lg border border-[#DADDE1]">
    <p className="flex items-center gap-1.5 border-b border-[#E4E6EB] bg-[#F0F2F5] px-3 py-1.5 text-xs font-semibold text-[#65676B]">
      {shared.kind === 'page' ? <Flag size={13} /> : <Users size={13} />}Shared from {shared.placeName}
    </p>
    <div className="flex items-center gap-2 px-3 pt-2.5">
      <UserAvatar src={shared.authorAvatar} name={shared.authorName} size={28} />
      <div className="min-w-0"><p className="truncate text-[13px] font-semibold text-[#1A1A1A]">{shared.authorName}</p><p className="text-[11px] text-[#65676B]">{when(shared.createdAt)}</p></div>
    </div>
    {shared.content && <p className="whitespace-pre-wrap break-words px-3 pt-2 text-sm text-[#1A1A1A]"><RichText text={shared.content} /></p>}
    <div className="px-3 pb-3 pt-2">{shared.images.length > 0 && <PostPhotosView images={shared.images} alt={`Photo by ${shared.authorName}`} />}</div>
  </div>
);

/* ------------------------------------------------------------------ comments */

const CommentsBlock: React.FC<{
  kind: PlaceKindPath; placeId: string; postId: string; postOwnerId: string; isAdmin: boolean; me: User | null;
  comments: LocalComment[]; commentsRef: React.MutableRefObject<LocalComment[]>; onComments: (next: LocalComment[]) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>; flash: (text: string) => void;
}> = ({ kind, placeId, postId, postOwnerId, isAdmin, me, comments, commentsRef, onComments, inputRef, flash }) => {
  const uid = me?.id || '';
  // Page mode: comments and comment likes are written as the Page.
  const { activePage } = useAuth();
  const likerId = activePage?.id || uid;
  const shownAs = activePage ? { name: activePage.name, avatar: activePage.avatar || '' } : { name: me?.name || 'You', avatar: me?.avatar || '' };
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState<LocalComment | null>(null);
  const [editingId, setEditingId] = useState('');
  const [editText, setEditText] = useState('');
  const deletedVersion = useDeletedVersion();
  const pendingQueued = usePendingComments({ kind: 'place', place: kind, placeId, postId }, uid);
  const shown = useMemo(() => {
    const saved = comments.filter(comment => !isDeleted('placeComment', comment.id) && !(comment.parentId && isDeleted('placeComment', comment.parentId)));
    // My comments still being saved show at once ("Just now"); once the saved copy (same id) is here, only it shows.
    const waiting: LocalComment[] = pendingQueued.filter(item => !saved.some(comment => comment.id === serverCommentId(item))).map(item => ({ id: serverCommentId(item), postId, authorId: item.author.id, author: item.author, content: item.text, createdAt: item.createdAt, likes: [], ...(item.rootId ? { parentId: item.rootId } : {}), sending: true }));
    return [...saved, ...waiting];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comments, deletedVersion, pendingQueued, postId]);
  const top = useMemo(() => shown.filter(comment => !comment.parentId).sort((a, b) => a.createdAt - b.createdAt), [shown]);
  const repliesOf = (id: string) => shown.filter(comment => comment.parentId === id).sort((a, b) => a.createdAt - b.createdAt);

  /** Send: the comment shows at once, then saves; if saving fails it goes and the text comes back. */
  const send = () => {
    const body = text.trim();
    if (!body || !me) return;
    const parentId = replyTo ? (replyTo.parentId || replyTo.id) : undefined;
    // Saved once in the background (services/commentOutbox): one id per comment, retried quietly until saved.
    queueComment({ userId: uid, target: { kind: 'place', place: kind, placeId, postId }, text: body, parentId, rootId: parentId, author: { id: uid, name: shownAs.name, avatar: shownAs.avatar } });
    setText(''); setReplyTo(null);
  };
  useEffect(() => {
    const mine = (item: QueuedComment) => item.target.kind === 'place' && item.target.place === kind && item.target.placeId === placeId && item.target.postId === postId;
    const stopSaved = onCommentSaved((item, result) => {
      const saved = result as Comment | null;
      if (!mine(item) || !saved?.id) return;
      onComments([...commentsRef.current.filter(comment => comment.id !== saved.id), saved]);
    });
    // Refused for good (muted, not a member…): the words go back in the box, nothing is lost.
    const stopRefused = onCommentRefused((item, error) => {
      if (!mine(item)) return;
      setText(current => current || item.text);
      flash(friendlyError(error, 'Comment failed, try again'));
    });
    return () => { stopSaved(); stopRefused(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, placeId, postId]);

  const toggleLike = (comment: LocalComment) => {
    if (comment.sending || !uid) return;
    const want = !comment.likes?.includes(likerId);
    if (want) playSound('like_pop');
    const before = comment.likes || [];
    const patch = (likes: string[]) => onComments(commentsRef.current.map(item => item.id === comment.id ? { ...item, likes } : item));
    patch(want ? [...before, likerId] : before.filter(id => id !== likerId));
    api.likePlaceComment(kind, placeId, postId, comment.id, want).then(result => patch(result.likes)).catch(() => { patch(before); flash('Like failed, try again'); });
  };

  const saveEdit = (comment: LocalComment) => {
    const body = editText.trim();
    if (!body || body === comment.content) { setEditingId(''); return; }
    const before = comment;
    onComments(commentsRef.current.map(item => item.id === comment.id ? { ...item, content: body, editedAt: Date.now() } : item));
    setEditingId('');
    api.editPlaceComment(kind, placeId, postId, comment.id, body).catch(() => {
      onComments(commentsRef.current.map(item => item.id === comment.id ? before : item));
      flash('Could not save the comment, try again');
    });
  };

  const remove = (comment: LocalComment) => {
    onComments(commentsRef.current.filter(item => item.id !== comment.id && item.parentId !== comment.id));
    deleteNow({ kind: 'placeComment', place: kind, placeId, postId, id: comment.id });
  };

  const row = (comment: LocalComment, reply = false) => {
    const mine = comment.authorId === uid;
    const canDelete = mine || postOwnerId === uid || isAdmin;
    const name = comment.author?.name || 'Echat member';
    const likeCount = comment.likes?.length || 0;
    const iLike = Boolean(likerId && comment.likes?.includes(likerId));
    return (
      <div key={comment.id} className={`flex gap-2 ${reply ? 'ml-10 mt-2' : 'mt-3'}`}>
        <UserAvatar src={comment.author?.avatar} name={name} size={reply ? 26 : 32} />
        <div className="min-w-0 flex-1">
          {editingId === comment.id ? (
            <div className="rounded-lg bg-[#F0F2F5] p-2">
              <textarea autoFocus value={editText} onChange={event => setEditText(event.target.value)} rows={2} maxLength={2000} aria-label="Edit comment" className="w-full resize-none rounded-md border border-[#DADDE1] bg-white p-2 text-sm outline-none focus:border-[#0B5C3F]" />
              <div className="mt-1 flex justify-end gap-2 text-xs font-semibold">
                <button type="button" onClick={() => setEditingId('')} className="rounded-md px-2.5 py-1.5 text-[#65676B] hover:bg-[#E4E6EB]">Cancel</button>
                <button type="button" onClick={() => saveEdit(comment)} className="rounded-md bg-[#0B5C3F] px-3 py-1.5 text-white hover:bg-[#094A33]">Save</button>
              </div>
            </div>
          ) : (
            <div className={`inline-block max-w-full rounded-2xl bg-[#F0F2F5] px-3 py-2 ${comment.sending ? 'opacity-70' : ''}`}>
              <p className="text-[13px] font-semibold text-[#1A1A1A]">{name}</p>
              <p className="whitespace-pre-wrap break-words text-sm text-[#1A1A1A]"><RichText text={comment.content} /></p>
            </div>
          )}
          {editingId !== comment.id && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 px-2 text-xs text-[#65676B]">
              <span>{comment.sending ? 'Just now' : when(comment.createdAt)}{comment.editedAt ? ' · Edited' : ''}</span>
              {!comment.sending && <>
                <button type="button" onClick={() => toggleLike(comment)} aria-pressed={iLike} className={`font-semibold hover:underline ${iLike ? 'text-[#0B5C3F]' : ''}`}>Like{likeCount ? ` · ${likeCount}` : ''}</button>
                <button type="button" onClick={() => { setReplyTo(comment); setText(''); window.setTimeout(() => inputRef.current?.focus(), 0); }} className="font-semibold hover:underline">Reply</button>
                {mine && <button type="button" onClick={() => { setEditingId(comment.id); setEditText(comment.content); }} className="font-semibold hover:underline">Edit</button>}
                {canDelete && <button type="button" onClick={() => remove(comment)} className="font-semibold hover:underline">Delete</button>}
              </>}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="border-t border-[#E4E6EB] px-4 pb-1">
      {top.length === 0 && <p className="pt-3 text-center text-[13px] text-[#65676B]">No comments yet. Be the first.</p>}
      {top.map(comment => <React.Fragment key={comment.id}>{row(comment)}{repliesOf(comment.id).map(reply => row(reply, true))}</React.Fragment>)}
      <div className="mt-3">
        {replyTo && (
          <p className="mb-1 flex items-center justify-between rounded-md bg-[#F0F2F5] px-2.5 py-1 text-xs text-[#65676B]">
            <span className="truncate">Replying to <strong className="text-[#1A1A1A]">{replyTo.author?.name || 'comment'}</strong></span>
            <button type="button" onClick={() => setReplyTo(null)} aria-label="Cancel reply" className="ml-2 grid h-6 w-6 place-items-center rounded-full hover:bg-[#E4E6EB]"><X size={13} /></button>
          </p>
        )}
        <div className="flex items-end gap-2">
          <UserAvatar src={shownAs.avatar} name={shownAs.name} size={32} />
          <div className="flex min-w-0 flex-1 items-end rounded-2xl border border-transparent bg-[#F0F2F5] pl-3 pr-1 focus-within:border-[#0B5C3F] focus-within:bg-white">
            <textarea ref={inputRef} value={text} onChange={event => setText(event.target.value)} rows={1} maxLength={2000}
              onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } }}
              placeholder={replyTo ? 'Write a reply…' : 'Write a comment…'} aria-label={replyTo ? 'Write a reply' : 'Write a comment'}
              className="max-h-28 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-2 text-sm outline-none" />
            <button type="button" onClick={send} disabled={!text.trim()} aria-label="Send comment" className="mb-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#0B5C3F] hover:bg-[#E7F1EC] disabled:text-[#BCC0C4]"><Send size={17} /></button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ who liked */

const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <OnTop><div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()} className="flex max-h-[80dvh] w-full max-w-md flex-col overflow-hidden rounded-t-lg bg-white sm:rounded-lg">
      <header className="flex items-center justify-between border-b border-[#E4E6EB] px-4 py-3">
        <h2 className="text-[17px] font-bold text-[#1A1A1A]">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF]"><X size={18} /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(0.75rem,env(safe-area-inset-bottom))]">{children}</div>
    </section>
  </div></OnTop>
);

const LikersSheet: React.FC<{ kind: PlaceKindPath; placeId: string; postId: string; count: number; onClose: () => void }> = ({ kind, placeId, postId, count, onClose }) => {
  const [people, setPeople] = useState<{ id: string; name: string; avatar: string }[] | null>(null);
  useEffect(() => { api.getPlacePostLikers(kind, placeId, postId).then(setPeople).catch(() => setPeople([])); }, [kind, placeId, postId]);
  return (
    <Sheet title={plural(count, 'Like')} onClose={onClose}>
      {people === null ? <p className="flex items-center justify-center gap-2 py-8 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading…</p>
        : people.length === 0 ? <p className="py-8 text-center text-sm text-[#65676B]">No likes yet.</p>
        : <ul>{people.map(person => (
          <li key={person.id} className="flex items-center gap-3 px-4 py-2.5">
            <span className="relative"><UserAvatar src={person.avatar} name={person.name} size={40} /><span className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full border-2 border-white" style={{ background: GREEN }}><ThumbsUp size={8} fill="white" color="white" /></span></span>
            <span className="truncate text-[15px] font-semibold text-[#1A1A1A]">{person.name}</span>
          </li>
        ))}</ul>}
    </Sheet>
  );
};

/* ------------------------------------------------------------------ share */

const ShareSheet: React.FC<{ kind: PlaceKindPath; placeId: string; post: PlacePost; onClose: () => void; onShared: (message: string) => void; onCountSet: (count: number) => void }> = ({ kind, placeId, post, onClose, onShared, onCountSet }) => {
  const { user, myPages } = useAuth();
  const [step, setStep] = useState<'menu' | 'page' | 'group' | 'chat'>('menu');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [friends, setFriends] = useState<User[] | null>(null);
  const link = placePostLink(kind, placeId, post.id);

  useEffect(() => {
    if (step === 'group' && groups === null) api.getGroups().then(all => setGroups(all.filter(group => group.members.includes(user?.id || '')))).catch(() => setGroups([]));
    if (step === 'chat' && friends === null) {
      const ids = new Set(user?.friends || []);
      api.getUsers().then(all => setFriends(all.filter(person => ids.has(person.id)).slice(0, 100))).catch(() => setFriends([]));
    }
  }, [step, groups, friends, user]);

  /** The count changes only after the share is saved (the server's real number). Chat / Copy link: not counted. */
  const share = async (to: 'profile' | 'page' | 'group' | 'chat' | 'link', targetId?: string, label = '') => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (to === 'link') await navigator.clipboard?.writeText(link).catch(() => {});
      const result = await api.sharePlacePost(kind, placeId, post.id, { to, ...(targetId && to !== 'chat' ? { targetId } : {}), ...(text.trim() ? { text: text.trim() } : {}) });
      if (result.counted && typeof result.sharesCount === 'number') onCountSet(result.sharesCount);
      onShared(to === 'link' ? 'Link copied' : to === 'profile' ? 'Shared to your profile' : `Shared to ${label}`);
    } catch {
      setError('Sharing failed, try again');
    } finally { setBusy(false); }
  };

  const sendToFriend = async (friend: User) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await api.sendDm(friend.id, `${text.trim() ? `${text.trim()}\n` : ''}${link}`);
      onShared(`Sent to ${friend.name}`);
    } catch {
      setError('Sending failed, try again');
    } finally { setBusy(false); }
  };

  const option = (icon: React.ReactNode, label: string, onClick: () => void) => (
    <button type="button" disabled={busy} onClick={onClick} className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#F0F2F5] disabled:opacity-60">
      <span className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB]">{icon}</span>{label}
    </button>
  );
  const back = <button type="button" onClick={() => setStep('menu')} className="flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-[#0B5C3F]"><ArrowLeft size={15} />Back</button>;

  return (
    <Sheet title="Share post" onClose={onClose}>
      <div className="px-4 pt-3">
        <textarea value={text} onChange={event => setText(event.target.value)} rows={2} maxLength={2000} placeholder="Say something about this (optional)" aria-label="Say something about this"
          className="w-full resize-none rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-2.5 text-sm outline-none focus:border-[#0B5C3F] focus:bg-white" />
      </div>
      {error && <p role="alert" className="mx-4 mt-1 rounded-md bg-[#F0F2F5] px-3 py-2 text-xs font-semibold text-[#1A1A1A]">{error}</p>}
      {step === 'menu' && <div className="py-1">
        {option(<UserIcon size={18} />, 'Share to my profile', () => void share('profile'))}
        {option(<Flag size={18} />, 'Share to my Page', () => setStep('page'))}
        {option(<Users size={18} />, 'Share to a Group', () => setStep('group'))}
        {option(<MessageSquare size={18} />, 'Send in Chat', () => setStep('chat'))}
        {option(<Copy size={18} />, 'Copy link', () => void share('link'))}
      </div>}
      {step === 'page' && <div>{back}{myPages.length === 0 ? <p className="px-4 pb-4 text-sm text-[#65676B]">You don't have a Page yet.</p> : myPages.map(page => option(<img src={page.avatar || initialsAvatar(page.name)} alt="" className="h-9 w-9 rounded-full object-cover" />, page.name, () => void share('page', page.id, page.name)))}</div>}
      {step === 'group' && <div>{back}{groups === null ? <p className="px-4 pb-4 text-sm text-[#65676B]">Loading…</p> : groups.length === 0 ? <p className="px-4 pb-4 text-sm text-[#65676B]">Join a group first.</p> : groups.map(group => option(<img src={group.avatar || initialsAvatar(group.name)} alt="" className="h-9 w-9 rounded-full object-cover" />, group.name, () => void share('group', group.id, group.name)))}</div>}
      {step === 'chat' && <div>{back}{friends === null ? <p className="px-4 pb-4 text-sm text-[#65676B]">Loading…</p> : friends.length === 0 ? <p className="px-4 pb-4 text-sm text-[#65676B]">No friends to send to yet.</p> : friends.map(friend => option(<UserAvatar src={friend.avatar} name={friend.name} size={36} />, friend.name, () => void sendToFriend(friend)))}</div>}
    </Sheet>
  );
};

/* ------------------------------------------------------------------ edit post */

type EditPhoto = { key: string; url: string; file?: File };

const EditPostModal: React.FC<{ kind: PlaceKindPath; placeId: string; post: PlacePost; onClose: () => void; onSaved: (post: PlacePost) => void }> = ({ kind, placeId, post, onClose, onSaved }) => {
  const [content, setContent] = useState(post.content || '');
  const [photos, setPhotos] = useState<EditPhoto[]>(() => photosOf(post).map((url, index) => ({ key: `old_${index}`, url })));
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState('');
  const [viewing, setViewing] = useState<number | null>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceIndex = useRef(-1);
  const created = useRef<string[]>([]);
  useEffect(() => () => created.current.forEach(url => URL.revokeObjectURL(url)), []);

  const fromFile = (file: File): EditPhoto | null => {
    const problem = photoFileProblem(file);
    if (problem) { setMessage(problem); return null; }
    const url = URL.createObjectURL(file);
    created.current.push(url);
    return { key: `new_${++tempId}`, url, file };
  };

  const add = (files: FileList | null) => {
    setMessage('');
    const list = Array.from(files || []);
    const room = MAX_POST_IMAGES - photos.length;
    if (list.length > room) setMessage(PHOTO_MESSAGES.tooMany);
    const next = list.slice(0, Math.max(0, room)).map(fromFile).filter(Boolean) as EditPhoto[];
    if (next.length) setPhotos(current => [...current, ...next]);
  };
  const replace = (files: FileList | null) => {
    setMessage('');
    const file = files?.[0];
    const index = replaceIndex.current;
    if (!file || index < 0) return;
    const photo = fromFile(file);
    if (photo) setPhotos(current => current.map((item, i) => (i === index ? photo : item)));
  };
  const removeAt = async (index: number) => {
    if (!(await echatConfirm({ title: 'Remove picture?', message: 'This picture will be taken out of your post.', confirmLabel: 'Remove', danger: true }))) return;
    setPhotos(current => current.filter((_, i) => i !== index));
  };
  const move = (index: number, by: -1 | 1) => setPhotos(current => {
    const target = index + by;
    if (target < 0 || target >= current.length) return current;
    const next = [...current];
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  const save = async () => {
    if (saving) return;
    if (!content.trim() && photos.length === 0 && !(post.mediaType === 'video' && post.mediaUrl)) { setMessage('Write something or add a photo.'); return; }
    setMessage('');
    try {
      const newOnes = photos.filter(photo => photo.file);
      let done = 0;
      const urls: string[] = [];
      for (const photo of photos) {
        if (photo.file) {
          setSaving(`Uploading photos ${done}/${newOnes.length}…`);
          urls.push(await uploadPostPhoto(photo.file, kind === 'pages' ? 'echat/pages' : 'echat/groups'));
          done += 1;
        } else urls.push(photo.url);
      }
      setSaving('Saving…');
      const saved = await api.editPlacePost(kind, placeId, post.id, { content: content.trim(), images: urls });
      onSaved(saved);
    } catch (e) {
      setMessage(friendlyError(e, 'Something went wrong. Please try again in 1 minute.'));
      setSaving('');
    }
  };

  const items: ChatMediaItem[] = photos.map((photo, index) => ({ id: photo.key, url: photo.url, name: `Photo ${index + 1}`, mimeType: 'image/jpeg', size: 0, kind: 'image' }));
  const small = 'grid h-7 w-7 place-items-center rounded-full bg-white/90 text-[#1A1A1A] shadow-sm hover:bg-white disabled:opacity-40';

  return (
    <OnTop>
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => { if (!saving) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-label="Edit post" onClick={event => event.stopPropagation()} className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-lg bg-white sm:rounded-lg">
        <header className="flex items-center justify-between border-b border-[#E4E6EB] px-4 py-3">
          <h2 className="text-[17px] font-bold text-[#1A1A1A]">Edit Post</h2>
          <button type="button" disabled={Boolean(saving)} onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B] hover:bg-[#D8DADF]"><X size={18} /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <textarea value={content} onChange={event => setContent(event.target.value)} rows={4} maxLength={5000} aria-label="Post text" placeholder="Write something…"
            className="w-full resize-none rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-3 text-[15px] outline-none focus:border-[#0B5C3F] focus:bg-white" />
          <div>
            <p className="mb-1.5 text-xs font-semibold text-[#65676B]">Photos ({photos.length}/{MAX_POST_IMAGES}) · tap a photo to see it</p>
            <ul className="grid grid-cols-3 gap-2" aria-label="Post photos">
              {photos.map((photo, index) => (
                <li key={photo.key} className="relative aspect-square overflow-hidden rounded-md border border-[#DADDE1] bg-[#F0F2F5]">
                  <button type="button" onClick={() => setViewing(index)} aria-label={`View photo ${index + 1}`} className="block h-full w-full"><img src={photo.url} alt={`Photo ${index + 1}`} className="h-full w-full object-cover" /></button>
                  <span className="absolute left-1 top-1 rounded bg-[#1A1A1A]/70 px-1.5 text-[11px] font-semibold text-white">{index + 1}</span>
                  <button type="button" onClick={() => removeAt(index)} aria-label={`Remove photo ${index + 1}`} className={`absolute right-1 top-1 ${small}`}><X size={14} /></button>
                  <div className="absolute inset-x-1 bottom-1 flex justify-between">
                    <button type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`Move photo ${index + 1} left`} className={small}><ArrowLeft size={13} /></button>
                    <button type="button" onClick={() => { replaceIndex.current = index; replaceInput.current?.click(); }} aria-label={`Change photo ${index + 1}`} className={small}><RefreshCw size={13} /></button>
                    <button type="button" disabled={index === photos.length - 1} onClick={() => move(index, 1)} aria-label={`Move photo ${index + 1} right`} className={small}><ArrowRight size={13} /></button>
                  </div>
                </li>
              ))}
              {photos.length < MAX_POST_IMAGES && (
                <li><button type="button" onClick={() => addInput.current?.click()} aria-label="Add photos" className="grid aspect-square w-full place-items-center rounded-md border border-dashed border-[#BCC0C4] text-[#65676B] hover:bg-[#F0F2F5]"><span className="flex flex-col items-center gap-0.5 text-xs font-semibold"><Plus size={20} />Add</span></button></li>
              )}
            </ul>
            <input ref={addInput} type="file" accept={PHOTO_ACCEPT} multiple hidden onChange={event => { add(event.target.files); event.target.value = ''; }} />
            <input ref={replaceInput} type="file" accept={PHOTO_ACCEPT} hidden onChange={event => { replace(event.target.files); event.target.value = ''; }} />
          </div>
          {message && <p role="alert" className="rounded-md bg-[#F0F2F5] px-3 py-2 text-xs font-semibold text-[#1A1A1A]">{message}</p>}
        </div>
        <footer className="flex items-center justify-between gap-2 border-t border-[#E4E6EB] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button type="button" onClick={() => addInput.current?.click()} disabled={Boolean(saving) || photos.length >= MAX_POST_IMAGES} className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 text-sm font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB] disabled:opacity-50"><Images size={17} className="text-[#0B5C3F]" />Photos</button>
          <button type="button" onClick={() => void save()} disabled={Boolean(saving)} className="inline-flex h-10 min-w-[110px] items-center justify-center gap-1.5 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-70">{saving ? <><Loader2 size={16} className="animate-spin" />{saving}</> : 'Save'}</button>
        </footer>
      </section>
      {viewing !== null && items[viewing] && <ChatMediaViewer previewOnly label="Photo preview" items={items} index={viewing} onIndexChange={setViewing} onClose={() => setViewing(null)} />}
    </div>
    </OnTop>
  );
};

/** A Group / Page post deleted on this phone (or still being deleted in the background) never shows. */
export const PlacePostCard: React.FC<PlacePostCardProps> = props => {
  useDeletedVersion();
  return isDeleted('placePost', props.post.id) ? null : <PlacePostCardBody {...props} />;
};
