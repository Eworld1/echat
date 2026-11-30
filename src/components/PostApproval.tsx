import React from 'react';
import { Check, Clock, X } from 'lucide-react';
import { UserAvatar } from './UserAvatar';
import { PostPhotosView } from './PostPhotos';

/** Post approval for Groups and Pages: settings switch, Pending Posts tab and the cards the admin approves. */

export const APPROVAL_MESSAGES = {
  waiting: 'Your post is waiting for admin approval',
  declined: 'Your post was declined by admin'
} as const;

/** ON / OFF switch shown in Group Settings and Page Settings (owner only). */
export const ApprovalToggle: React.FC<{ value: boolean; onChange: (value: boolean) => void; disabled?: boolean; place: 'group' | 'page' }> = ({ value, onChange, disabled, place }) => (
  <div className="flex items-start justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-3">
    <div className="min-w-0">
      <p className="text-sm font-semibold text-[#1A1A1A]">Post approval</p>
      <p className="mt-0.5 text-xs leading-relaxed text-[#65676B]">
        {value
          ? `ON: ${place === 'group' ? 'members’' : 'followers’'} posts wait for you to approve them. Your own posts go live at once.`
          : `OFF: ${place === 'group' ? 'members’' : 'followers’'} posts go live at once.`}
      </p>
    </div>
    <button type="button" role="switch" aria-checked={value} aria-label="Post approval" disabled={disabled} onClick={() => onChange(!value)}
      className={`relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60 ${value ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}>
      <span className={`absolute top-0.5 h-6 w-6 rounded-full bg-white transition-all ${value ? 'left-[22px]' : 'left-0.5'}`} />
      <span className="sr-only">{value ? 'On' : 'Off'}</span>
    </button>
  </div>
);

/** "Posts" | "Pending Posts (N)" tabs, only for the admin. */
export const ModerationTabs: React.FC<{ active: 'posts' | 'pending'; pendingCount: number; onChange: (tab: 'posts' | 'pending') => void }> = ({ active, pendingCount, onChange }) => (
  <div role="tablist" aria-label="Posts" className="flex gap-1 rounded-lg border border-[#DADDE1] bg-white p-1">
    {([['posts', 'Posts'], ['pending', 'Pending Posts']] as const).map(([id, label]) => (
      <button key={id} type="button" role="tab" aria-selected={active === id} onClick={() => onChange(id)}
        className={`flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-md text-sm font-semibold transition ${active === id ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'text-[#65676B] hover:bg-[#F0F2F5]'}`}>
        {label}
        {id === 'pending' && pendingCount > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-[#0B5C3F] px-1.5 text-[11px] font-bold text-white">{pendingCount}</span>}
      </button>
    ))}
  </div>
);

export interface PendingPostLike {
  id: string;
  authorName?: string;
  authorAvatar?: string;
  createdAt: number;
  content: string;
  images?: string[];
  mediaUrl?: string;
  mediaType?: 'image' | 'video';
}

const when = (at: number) => `${new Date(at).toLocaleDateString()} at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

/** One post waiting for approval: who, when, text and photos, with Approve / Decline. */
export const PendingPostCard: React.FC<{ post: PendingPostLike; busy?: boolean; onApprove: () => void; onDecline: () => void }> = ({ post, busy, onApprove, onDecline }) => (
  <article className="space-y-3 rounded-lg border border-[#DADDE1] bg-white p-4">
    <div className="flex items-center gap-3">
      <UserAvatar src={post.authorAvatar} name={post.authorName || 'Echat member'} size={40} />
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-[#1A1A1A]">{post.authorName || 'Echat member'}</p>
        <p className="text-[11px] text-[#65676B]">{when(post.createdAt)}</p>
      </div>
    </div>
    {post.content && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[#1A1A1A]">{post.content}</p>}
    <PostPhotosView images={post.images} mediaUrl={post.mediaUrl} mediaType={post.mediaType} alt={`Photo by ${post.authorName || 'Echat member'}`} />
    <div className="flex gap-2">
      <button type="button" disabled={busy} onClick={onApprove} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md bg-[#0B5C3F] text-sm font-semibold text-white hover:bg-[#094A33] disabled:opacity-60"><Check size={16} />Approve</button>
      <button type="button" disabled={busy} onClick={onDecline} className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md bg-[#E4E6EB] text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60"><X size={16} />Decline</button>
    </div>
  </article>
);

/** Shown on the poster's own post while it waits. */
export const WaitingBadge: React.FC = () => (
  <p className="flex items-center gap-1.5 rounded-md bg-[#F0F2F5] px-2.5 py-1.5 text-xs font-semibold text-[#65676B]"><Clock size={13} />{APPROVAL_MESSAGES.waiting}</p>
);
