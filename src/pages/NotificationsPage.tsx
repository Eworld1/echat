import { NotificationText } from '../components/chat/ChatIcons';
import { avatarSrc } from '../components/UserAvatar';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, CheckCheck, Heart, Loader2, MessageCircle, MessageSquare, PhoneIncoming, Radio, ShoppingBag, UserCheck, UserPlus, Cake, Megaphone, Share2, AtSign, FileText } from 'lucide-react';
import { api, invalidateApiReadCache } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { setUnreadCounts, useUnreadCounts } from '../services/unread';

import type { Notification } from '../types';
import { cleanNotificationText } from '../../server/messagePreview';
import { groupNotifications, notificationTime } from '../utils/notificationGroups';

/**
 * Notifications tab: EVERYTHING in one place, newest first - messages, friend requests, accepted
 * requests, likes and comments on posts / profile pictures, Marketplace likes, Lives, birthdays.
 * Opening it clears the bell badge (message badges clear when that chat is opened).
 * New ones appear live (socket + the Firestore unread listener), no refresh needed.
 */

type Filter = 'all' | 'unread' | 'messages' | 'friends' | 'activity';

const ICONS: Partial<Record<Notification['type'], { icon: React.ReactNode; bg: string }>> = {
  message: { icon: <MessageSquare size={12} />, bg: 'bg-[#0B5C3F]' },
  friend_request: { icon: <UserPlus size={12} />, bg: 'bg-[#0B5C3F]' },
  friend_accept: { icon: <UserCheck size={12} />, bg: 'bg-[#0B5C3F]' },
  post_reaction: { icon: <Heart size={12} fill="currentColor" />, bg: 'bg-[#E41E3F]' },
  post_comment: { icon: <MessageCircle size={12} />, bg: 'bg-[#0B5C3F]' },
  post_tag: { icon: <AtSign size={12} />, bg: 'bg-[#65676B]' },
  post_share: { icon: <Share2 size={12} />, bg: 'bg-[#65676B]' },
  post_new: { icon: <FileText size={12} />, bg: 'bg-[#65676B]' },
  market_like: { icon: <ShoppingBag size={12} />, bg: 'bg-[#E8A317]' },
  live_stream: { icon: <Radio size={12} />, bg: 'bg-[#E41E3F]' },
  missed_call: { icon: <PhoneIncoming size={12} strokeWidth={2.5} />, bg: 'bg-[#E41E3F]' },
  call: { icon: <PhoneIncoming size={12} strokeWidth={2.5} />, bg: 'bg-[#E41E3F]' },
  birthday: { icon: <Cake size={12} />, bg: 'bg-[#E8A317]' },
  birthday_today: { icon: <Cake size={12} />, bg: 'bg-[#E8A317]' },
  birthday_reminder: { icon: <Cake size={12} />, bg: 'bg-[#E8A317]' },
  announcement: { icon: <Megaphone size={12} />, bg: 'bg-[#0B5C3F]' },
  page_follow: { icon: <UserPlus size={12} />, bg: 'bg-[#0B5C3F]' }
};

const FRIEND_TYPES = new Set(['friend_request', 'friend_accept', 'page_follow']);
const ACTIVITY_TYPES = new Set(['post_reaction', 'post_comment', 'post_tag', 'post_share', 'market_like']);

interface Props {
  onOpenChat: (userId: string) => void;
  onViewProfile: (userId: string) => void;
  onOpenFriends: () => void;
  onOpenPost: (postId: string, commentId?: string, openComments?: boolean) => void;
  onOpenLive: () => void;
  /** In-app path such as /marketplace/listing/<id> or /post/<id>. */
  onOpenPath: (path: string) => void;
}

export const NotificationsPage: React.FC<Props> = ({ onOpenChat, onViewProfile, onOpenFriends, onOpenPost, onOpenLive, onOpenPath }) => {
  const { user } = useAuth();
  const { onNotification } = useSocket();
  const unread = useUnreadCounts(user?.id);
  const [items, setItems] = useState<Notification[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    invalidateApiReadCache('notifications');
    try { setItems(await api.getNotifications()); setError(''); }
    catch { setError('Could not load notifications. Check your connection and try again.'); setItems(current => current ?? []); }
  }, []);

  // First load, then clear the bell badge (Facebook style: opening the list clears the red number, but each
  // notification stays highlighted as new until it is tapped). Messages stay unread until that chat is opened.
  useEffect(() => {
    if (!user?.id) return;
    void load().then(() => api.markNotificationsRead({ exceptMessages: true, seenOnly: true }).catch(() => {}));
    setUnreadCounts({ notifications: 0 });
  }, [user?.id, load]);

  // Live: new ones slide in from the socket; when the Firestore unread counter moves, refresh the list.
  useEffect(() => onNotification(n => {
    if (!n?.id) return;
    setItems(current => [n, ...(current || []).filter(item => item.id !== n.id)]);
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (items) void load(); }, [unread.messages]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => (items || [])
    .filter(n => filter === 'all' ? true : filter === 'unread' ? !n.read : filter === 'messages' ? n.type === 'message' || n.type === 'missed_call' : filter === 'friends' ? FRIEND_TYPES.has(n.type) : ACTIVITY_TYPES.has(n.type))
    .sort((a, b) => b.createdAt - a.createdAt), [items, filter]);
  // Today / Yesterday / This week / Earlier, newest first inside each (never mixed).
  const sections = useMemo(() => groupNotifications(shown), [shown]);

  /**
   * Facebook style: a like opens THAT post, a comment opens the post at THAT comment (highlighted),
   * a message opens the chat, follows / friends open the person; never just the top of Home.
   * The tapped notification stays read (here and on the server).
   */
  const open = (n: Notification) => {
    setItems(current => (current || []).map(item => item.id === n.id ? { ...item, read: true } : item));
    if (!n.read) void api.markNotificationsRead({ ids: [n.id] }).catch(() => {});
    switch (n.type) {
      case 'message': case 'missed_call': case 'call': return onOpenChat(n.actorId);
      case 'post_comment': if (n.targetId) return onOpenPost(n.targetId, n.commentId || '', true); break;
      case 'post_reaction': case 'post_share': case 'post_new': if (n.targetId && !n.link) return onOpenPost(n.targetId, '', false); break;
      case 'post_tag': if (n.targetId && !n.link) return onOpenPost(n.targetId, n.commentId || '', Boolean(n.commentId)); break;
      case 'friend_request': return onOpenFriends();
      case 'friend_accept': case 'birthday': case 'birthday_today': case 'birthday_reminder': case 'page_follow': return onViewProfile(n.actorId);
      case 'live_stream': if (!n.link) return onOpenLive(); break;
    }
    if (n.link) return onOpenPath(n.link);
    if (n.targetId && n.type.startsWith('post')) return onOpenPost(n.targetId, n.commentId || '', Boolean(n.commentId));
    // Anything else (announcements…): the person it is about, never just Home.
    if (n.actorId) return onViewProfile(n.actorId);
  };

  const markAll = async () => {
    setItems(current => (current || []).map(item => item.type === 'message' ? item : { ...item, read: true }));
    setUnreadCounts({ notifications: 0 });
    await api.markNotificationsRead({ exceptMessages: true }).catch(() => {});
  };

  const chips: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' }, { id: 'unread', label: 'Unread' }, { id: 'messages', label: `Messages${unread.messages ? ` · ${unread.messages}` : ''}` },
    { id: 'friends', label: 'Friends' }, { id: 'activity', label: 'Likes & comments' }
  ];

  return (
    <div className="ec-human mx-auto w-full max-w-[640px] pb-16 max-sm:pb-0">
      {/* One white page (Facebook style): on phones edge to edge under the top bar, on bigger screens one box.
          Title, filters and the list share it instead of sitting in two floating cards. */}
      <div className="bg-white max-sm:-mx-2 max-sm:-mb-4 max-sm:-mt-4 max-sm:min-h-[calc(100dvh-56px-var(--ec-nav-space))] sm:min-h-[60vh] sm:overflow-hidden sm:rounded-lg sm:border sm:border-[#DADDE1] dark:bg-[#242526] sm:dark:border-white/10">
      <div className="border-b border-[#E4E6EB] px-3 pb-2 pt-3 sm:px-4 sm:pt-4 dark:border-white/10">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold text-[#1A1A1A] dark:text-white">Notifications</h1>
          <button type="button" onClick={() => void markAll()} className="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-semibold text-[#0B5C3F] hover:bg-[#F0F2F5] dark:text-[#6fcf9f] dark:hover:bg-white/10"><CheckCheck size={16} />Mark all as read</button>
        </div>
        <div className="mt-2 flex gap-1 overflow-x-auto [scrollbar-width:none]">
          {chips.map(chip => (
            <button key={chip.id} type="button" onClick={() => setFilter(chip.id)} className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold transition ${filter === chip.id ? 'bg-[#E7F1EC] text-[#0B5C3F] dark:bg-[#0B5C3F]/30 dark:text-[#8CC7AA]' : 'text-[#65676B] hover:bg-[#F0F2F5] dark:text-slate-300 dark:hover:bg-white/10'}`}>{chip.label}</button>
          ))}
        </div>
      </div>

      <div>
        {items === null ? (
          <div className="flex items-center justify-center gap-2 p-10 text-sm text-[#65676B]"><Loader2 size={18} className="animate-spin" />Loading…</div>
        ) : shown.length === 0 ? (
          <div className="p-10 text-center">
            <span className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-full bg-[#F0F2F5] text-[#65676B] dark:bg-white/10"><Bell size={26} /></span>
            <p className="font-semibold text-[#1A1A1A] dark:text-white">{filter === 'unread' ? 'You\'re all caught up' : 'No notifications yet'}</p>
            <p className="mt-1 text-sm text-[#65676B]">Messages, friend requests, likes and comments will show here.</p>
          </div>
        ) : (
          <div>
            {sections.map(group => (
              <section key={group.section} aria-labelledby={`ntf-${group.section}`} data-testid={`notif-section-${group.section}`}>
                <h2 id={`ntf-${group.section}`} className="px-4 pb-1 pt-4 text-[17px] font-bold text-[#1A1A1A] dark:text-white">{group.section}</h2>
                <ul role="list">
                  {group.items.map(n => {
                    const look = ICONS[n.type] || { icon: <Bell size={12} />, bg: 'bg-[#65676B]' };
                    const name = n.actor?.name || 'Echat';
                    return (
                      <li key={n.id}>
                        <button type="button" onClick={() => open(n)} data-unread={n.read ? undefined : 'true'} className={`flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-[#F0F2F5] dark:hover:bg-white/5 ${n.read ? '' : 'ec-unread-row'}`}>
                          <span className="relative shrink-0">
                            <img src={avatarSrc(n.actor?.avatar, name)} data-avatar="" alt="" className="h-14 w-14 rounded-full object-cover" />
                            <span className={`absolute -bottom-1 -right-1 grid h-6 w-6 place-items-center rounded-full text-white ring-2 ring-white dark:ring-[#242526] ${look.bg}`}>{look.icon}</span>
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className={`block text-[14px] leading-snug ${n.read ? 'text-[#65676B] dark:text-slate-300' : 'font-semibold text-[#1A1A1A] dark:text-white'}`}><NotificationText text={cleanNotificationText(n.message)} /></span>
                            <span className={`mt-0.5 block text-xs ${n.read ? 'text-[#65676B]' : 'font-semibold text-[#0B5C3F] dark:text-[#6fcf9f]'}`}>{notificationTime(n.createdAt)}</span>
                          </span>
                          {!n.read && <span className="mt-2 h-3 w-3 shrink-0 rounded-full ec-unread-dot" role="img" aria-label="New" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
        {error && <p role="alert" className="border-t border-[#E4E6EB] p-3 text-center text-sm font-semibold text-red-600">{error} <button type="button" onClick={() => void load()} className="ml-1 underline">Try again</button></p>}
      </div>
      </div>
    </div>
  );
};
