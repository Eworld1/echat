/**
 * Echat Chat statuses, WhatsApp style: the segmented status ring, "27m ago" times, and the status row at the top
 * of the Chats list that collapses into small circles in the header while the list scrolls.
 * The statuses themselves come from StoriesBar (renderChat): one status system, the same viewer and flows.
 */
import React from 'react';
import { createPortal } from 'react-dom';
import { Plus } from 'lucide-react';
import { StoriesBar, type ChatStatusApi, type StoryGroup } from '../../components/StoriesBar';
import { UserAvatar } from '../../components/UserAvatar';

export const STATUS_GREEN = '#0B5C3F';
const SEEN_GREY = '#BCC0C4';

/** "Just now", "27m ago", "4h ago", "Yesterday" (statuses last 24 hours, so never older). */
export function statusAgo(time: number, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 3 || new Date(time).toDateString() === new Date(now).toDateString()) return `${hours}h ago`;
  return 'Yesterday';
}

export const firstName = (name: string | undefined) => (name || '').trim().split(/\s+/)[0] || 'Echat user';

/**
 * Ring around a status photo: one segment per status update (like WhatsApp), green = not seen yet,
 * grey = seen. `seen` has one entry per status, oldest first.
 */
export const StatusRing: React.FC<{ seen: boolean[]; size: number; stroke?: number; children: React.ReactNode; testId?: string }> = ({ seen, size, stroke = 2.5, children, testId }) => {
  const count = Math.max(1, Math.min(seen.length, 40));
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  const gap = count > 1 ? Math.min(5, length / count / 3) : 0;
  const segment = length / count - gap;
  return (
    <span className="relative block shrink-0" style={{ width: size, height: size }} data-testid={testId} data-segments={count} data-unseen={seen.filter(value => !value).length}>
      <svg width={size} height={size} className="absolute inset-0 -rotate-90" aria-hidden="true">
        {Array.from({ length: count }, (_, index) => (
          <circle key={index} cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={seen[index] ? SEEN_GREY : STATUS_GREEN} strokeWidth={stroke}
            strokeDasharray={`${segment} ${length - segment}`} strokeDashoffset={-(index * (length / count)) - gap / 2} />
        ))}
      </svg>
      <span className="absolute overflow-hidden rounded-full bg-white" style={{ inset: stroke + 1.5 }}>{children}</span>
    </span>
  );
};

/** Small green + on a photo ("add a status"). */
export const PlusBadge: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <span aria-hidden="true" className="absolute -bottom-0.5 -right-0.5 grid place-items-center rounded-full border-2 border-white text-white" style={{ width: size, height: size, background: STATUS_GREEN }}>
    <Plus size={Math.round(size * 0.62)} strokeWidth={3.2} />
  </span>
);

const groupSeen = (api: ChatStatusApi, group: StoryGroup) => group.stories.map(api.isSeen);

/**
 * Chats page: My status + friends with active statuses (big circles, first names). The row sits inside the chat
 * list's scroll box; while the list scrolls up it shrinks and fades (CSS, from --ec-status-p), and up to three
 * small overlapping circles take the place of the "Chats" title in the header (rendered into `headerSlot`).
 */
const ChatsStatusRow: React.FC<{ api: ChatStatusApi; headerSlot: HTMLElement | null; onOpenUpdates: () => void }> = ({ api, headerSlot, onOpenUpdates }) => {
  const own = api.ownGroup;
  const friends = api.otherGroups;
  const mini = (friends.length ? friends.slice(0, 3) : own ? [own] : []).map(group => ({ id: group.authorId, name: group.authorName, avatar: group.authorAvatar, seen: groupSeen(api, group).every(Boolean) }));
  if (!mini.length) mini.push({ id: api.me.id, name: api.me.name, avatar: api.me.avatar, seen: true });
  return (
    <>
      <div data-status-row data-testid="chats-status-row" className="-mx-3 overflow-hidden">
        <div role="list" aria-label="Status" className="ec-status-row flex gap-2 overflow-x-auto overscroll-x-contain px-3 pb-2 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <button type="button" role="listitem" onClick={() => (own ? api.open(own.authorId) : api.createMenu())} data-testid="chats-my-status" aria-label={own ? 'My status: view your status updates' : 'My status: add a status update'}
            className="flex w-[72px] shrink-0 flex-col items-center gap-1 rounded-xl py-1 active:bg-[#F0F2F5]">
            <span className="relative">
              {own
                ? <StatusRing seen={own.stories.map(() => false)} size={64}><UserAvatar src={api.me.avatar} name={api.me.name} size={56} /></StatusRing>
                : <span className="block p-1"><UserAvatar src={api.me.avatar} name={api.me.name} size={56} /></span>}
              <PlusBadge />
            </span>
            <span className="ec-status-name w-full truncate text-center text-[12px] font-medium text-[#1A1A1A]">My status</span>
          </button>
          {friends.map(group => {
            const seen = groupSeen(api, group);
            return (
              <button key={group.authorId} type="button" role="listitem" onClick={() => api.open(group.authorId)} data-testid="chats-status-friend" data-seen={seen.every(Boolean) ? 'true' : 'false'}
                aria-label={`${group.authorName || 'Echat user'}'s status${seen.every(Boolean) ? ', seen' : ', not seen'}`}
                className="flex w-[72px] shrink-0 flex-col items-center gap-1 rounded-xl py-1 active:bg-[#F0F2F5]">
                <StatusRing seen={seen} size={64}><UserAvatar src={group.authorAvatar} name={group.authorName || 'Echat user'} size={56} /></StatusRing>
                <span className="ec-status-name w-full truncate text-center text-[12px] font-medium text-[#1A1A1A]">{firstName(group.authorName)}</span>
              </button>
            );
          })}
        </div>
      </div>
      {headerSlot && createPortal(
        <button type="button" onClick={onOpenUpdates} aria-label="Open status updates" data-testid="chats-status-mini" className="ec-status-mini flex h-10 items-center rounded-full px-1">
          {mini.map((person, index) => (
            <span key={person.id} className={`block rounded-full bg-white ${index ? '-ml-2.5' : ''}`} style={{ zIndex: 3 - index }}>
              <StatusRing seen={[person.seen]} size={32} stroke={2}><UserAvatar src={person.avatar} name={person.name || 'Echat user'} size={25} /></StatusRing>
            </span>
          ))}
        </button>, headerSlot)}
    </>
  );
};

/** The status row for the Chats list (lazy-loaded with StoriesBar). Tapping a status opens the same viewer. */
export const ChatsStatus: React.FC<{ headerSlot: HTMLElement | null; onOpenUpdates: () => void }> = ({ headerSlot, onOpenUpdates }) => (
  <StoriesBar surface="chat" linkStories={false} renderChat={api => <ChatsStatusRow api={api} headerSlot={headerSlot} onOpenUpdates={onOpenUpdates} />} />
);
