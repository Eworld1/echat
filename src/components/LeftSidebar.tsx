import { GraduationCap } from 'lucide-react';
import { useLearningAccess } from '../learning/useLearningAccess';
import type { AppView } from './Navbar';
import { UserAvatar } from './UserAvatar';
import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { usePreferences } from '../context/PreferencesContext';
import { useActiveLives } from '../services/liveDiscovery';
import { initialsAvatar } from '../utils/avatar';
import {
  BarChart3, Bookmark, Briefcase, Calendar, ChevronDown, Film, Flag, Gamepad2, Home, MessageCircle, MessagesSquare, Package, Radio,
  Settings, ShoppingBag, Sparkles, Ticket, User as UserIcon, Users, Users2, Wallet, X, UserCog } from 'lucide-react';

interface LeftSidebarProps {
  currentView: string;
  onNavigate: (view: AppView, targetProfileId?: string) => void;
  onOpenMessenger: () => void;
  /** Big "Go Live" button. Falls back to the Live page. */
  onGoLive?: () => void;
  mobileDrawer?: boolean;
  onClose?: () => void;
}

interface NavItem { id: string; label: string; icon: React.ReactNode; action: () => void; active: boolean; badge?: number; liveDot?: number; subtitle?: string; isNew?: boolean; greenIcon?: boolean }

const MORE_KEY = 'echat_sidebar_more_open';
let shortcutsCache: { id: string; name: string; avatar: string; kind: 'group' | 'page' }[] | null = null;

export const LeftSidebar: React.FC<LeftSidebarProps> = ({ currentView, onNavigate, onOpenMessenger, onGoLive, mobileDrawer = false, onClose }) => {
  const { user, activePage } = useAuth();
  const learningOn = useLearningAccess() === true;
  const { t } = usePreferences();
  const [moreOpen, setMoreOpen] = useState(() => { try { return localStorage.getItem(MORE_KEY) === '1'; } catch { return false; } });
  // Red LIVE dot on "Live Streams" as soon as anyone is live (shared realtime listener, starts at login).
  const liveNow = useActiveLives(Boolean(user));
  // "Your shortcuts": my Groups and the Pages I run or follow (loaded once, like Facebook's list).
  const [shortcuts, setShortcuts] = useState<{ id: string; name: string; avatar: string; kind: 'group' | 'page' }[] | null>(null);
  useEffect(() => {
    if (!user?.id) return;
    if (shortcutsCache) { setShortcuts(shortcutsCache); return; }
    let alive = true;
    void Promise.allSettled([api.getGroups(), api.getPages()]).then(([groups, pages]) => {
      const mine = [
        ...(groups.status === 'fulfilled' ? groups.value : []).filter(group => group.ownerId === user.id || group.members?.includes(user.id)).map(group => ({ id: group.id, name: group.name, avatar: group.avatar || group.cover || '', kind: 'group' as const })),
        ...(pages.status === 'fulfilled' ? pages.value : []).filter(page => page.ownerId === user.id || page.followers?.includes(user.id)).map(page => ({ id: page.id, name: page.name, avatar: page.avatar || '', kind: 'page' as const }))
      ].slice(0, 12);
      shortcutsCache = mine;
      if (alive) setShortcuts(mine);
    });
    return () => { alive = false; };
  }, [user?.id]);
  if (!user) return null;
  const openShortcut = (item: { id: string; kind: 'group' | 'page' }) => {
    onClose?.();
    const path = item.kind === 'group' ? `/groups?group=${encodeURIComponent(item.id)}` : `/pages?page=${encodeURIComponent(item.id)}`;
    window.history.pushState({ echatApp: true, tab: item.kind === 'group' ? 'groups' : 'pages' }, '', path);
    window.dispatchEvent(new Event('echat:navigate'));
  };

  const toggleMore = () => setMoreOpen(open => {
    try { localStorage.setItem(MORE_KEY, open ? '0' : '1'); } catch { /* ignore */ }
    return !open;
  });

  // Facebook order: the everyday places first, the rest under "See more".
  const primary: NavItem[] = [
    { id: 'feed', label: 'Feeds', icon: <Home size={20} />, action: () => onNavigate('feed'), active: currentView === 'feed' },
    { id: 'friends', label: 'Friends', icon: <Users size={20} />, action: () => onNavigate('friends'), active: currentView === 'friends', badge: user.friendRequestsReceived?.length || 0 },
    { id: 'saved', label: t('saved_posts'), icon: <Bookmark size={20} />, action: () => onNavigate('saved'), active: currentView === 'saved' },
    { id: 'groups', label: t('groups'), icon: <Users2 size={20} />, action: () => onNavigate('groups'), active: currentView === 'groups' },
    { id: 'reels', label: 'Watch', subtitle: 'Reels and videos', icon: <Film size={20} />, action: () => onNavigate('reels'), active: currentView === 'reels' },
    { id: 'marketplace', label: 'Marketplace', icon: <ShoppingBag size={20} />, action: () => onNavigate('marketplace'), active: currentView === 'marketplace' },
    // eChat Learning: shown only when it is switched on for this person (LEARNING_ENABLED on the server).
    ...(learningOn ? [{ id: 'learning', label: 'Learning', subtitle: 'Courses and classes', icon: <GraduationCap size={20} />, action: () => onNavigate('learning'), active: currentView === 'learning' }] : []),
    { id: 'events', label: t('events'), icon: <Calendar size={20} />, action: () => onNavigate('events'), active: currentView === 'events' },
    { id: 'live', label: 'Live Streams', icon: <Radio size={20} />, action: () => onNavigate('live'), active: currentView === 'live', liveDot: liveNow?.length || 0 },
    { id: 'messages', label: 'Messages', icon: <MessageCircle size={20} />, action: onOpenMessenger, active: currentView === 'messages' },
    { id: 'pages', label: t('pages'), icon: <Flag size={20} />, action: () => onNavigate('pages'), active: currentView === 'pages' }
  ];
  const more: NavItem[] = [
    { id: 'ask-echat', label: 'Ask eChat AI', icon: <Sparkles size={18} />, action: () => { onClose?.(); window.setTimeout(() => window.dispatchEvent(new Event('echat:ask-echat')), 0); }, active: false },
    { id: 'messenger', label: 'eChat Messenger', icon: <MessagesSquare size={18} />, action: () => { window.location.href = '/messenger?from=echat'; }, active: false },
    { id: 'jobs', label: 'Jobs', icon: <Briefcase size={18} />, action: () => onNavigate('jobs'), active: currentView === 'jobs' },
    { id: 'wallet', label: 'Wallet', icon: <Wallet size={18} />, action: () => onNavigate('wallet'), active: currentView === 'wallet' || currentView === 'adminWallet' },
    { id: 'games', label: 'Games', icon: <Gamepad2 size={18} />, action: () => onNavigate('games'), active: currentView === 'games' },
    { id: 'tickets', label: 'My Tickets', icon: <Ticket size={18} />, action: () => onNavigate('myTickets'), active: currentView === 'myTickets' },
    { id: 'orders', label: 'My Orders', icon: <Package size={18} />, action: () => onNavigate('orders'), active: currentView === 'orders' },
    { id: 'dashboard', label: 'Creator dashboard', icon: <BarChart3 size={18} />, action: () => onNavigate('dashboard'), active: currentView === 'dashboard' },
    { id: 'settings', label: 'Settings & Privacy', icon: <Settings size={18} />, action: () => onNavigate('settings'), active: currentView === 'settings' }
  ];
  const moreActive = more.some(item => item.active);

  // Facebook-style rows: flat, the open page in light green with a green bar.
  const primaryButton = (item: NavItem) => (
    <button key={item.id} type="button" onClick={item.action} aria-current={item.active ? 'page' : undefined} data-nav={item.id}
      className={`relative flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] transition-colors ${item.active
        ? 'bg-[#E7F1EC] font-semibold text-[#0B5C3F] dark:bg-white/10 dark:text-white'
        : 'font-medium text-[#1A1A1A] hover:bg-[#E4E6EB] dark:text-slate-200 dark:hover:bg-white/5'}`}>
      {item.active && <span aria-hidden="true" className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r bg-[#0B5C3F]" />}
      <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${item.active || item.greenIcon ? 'bg-[#0B5C3F] text-white' : 'bg-[#E4E6EB] text-[#1A1A1A] dark:bg-white/10 dark:text-slate-200'}`}>{item.icon}</span>
      {item.subtitle
        ? <span className="min-w-0 flex-1 py-1"><span className="block truncate font-semibold text-[#1A1A1A] dark:text-white">{item.label}</span><span className="block truncate text-xs font-normal text-[#65676B] dark:text-slate-400">{item.subtitle}</span></span>
        : <span className="flex-1 truncate">{item.label}</span>}
      {item.isNew && <span className="rounded-full bg-[#0B5C3F] px-2 py-0.5 text-[10px] font-bold uppercase text-white">New</span>}
      {Boolean(item.badge) && <span className="rounded-full bg-[#E41E3F] px-2 py-0.5 text-[11px] font-bold text-white">{item.badge}</span>}
      {Boolean(item.liveDot) && <span className="flex items-center gap-1 rounded bg-[#E41E3F] px-1.5 py-0.5 text-[10px] font-bold uppercase text-white" aria-label={`${item.liveDot} live now`}><span className="h-1.5 w-1.5 rounded-full bg-white" />{item.liveDot}</span>}
    </button>
  );

  const content = (
    <>
      {activePage ? (
        // Using eChat as a Page: the Page, never the personal profile.
        <button type="button" onClick={() => { window.history.pushState({ echatApp: true, tab: 'pages' }, '', `/pages?page=${encodeURIComponent(activePage.id)}`); window.dispatchEvent(new Event('echat:navigate')); onClose?.(); }} className="mb-1 flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors hover:bg-[#E4E6EB] dark:hover:bg-white/5">
          <img src={activePage.avatar || initialsAvatar(activePage.name)} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" />
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold text-[#1A1A1A] dark:text-white">{activePage.name}</span>
            <span className="block truncate text-xs text-[#65676B] dark:text-slate-400">Your Page</span>
          </span>
        </button>
      ) : (
        <button type="button" onClick={() => onNavigate('profile', user.id)} className="mb-1 flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors hover:bg-[#E4E6EB] dark:hover:bg-white/5">
          <UserAvatar src={user.avatar} name={user.name} size={36} />
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold text-[#1A1A1A] dark:text-white">{user.name}</span>
            <span className="block truncate text-xs text-[#65676B] dark:text-slate-400">Your profile</span>
          </span>
        </button>
      )}

      {/* Phones: the header has no profile photo, so the account menu (switch to a Page, settings, log out) is here. */}
      {mobileDrawer && <button type="button" onClick={() => { onClose?.(); window.setTimeout(() => window.dispatchEvent(new Event('echat:open-account-menu')), 50); }} className="mb-1 flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-semibold text-[#1A1A1A] transition-colors hover:bg-[#E4E6EB] dark:text-white dark:hover:bg-white/5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E4E6EB] dark:bg-white/10"><UserCog size={19} /></span>Account, Pages &amp; log out
      </button>}

      <nav aria-label="Main" className="space-y-0.5">{primary.map(primaryButton)}</nav>

      <button type="button" onClick={onGoLive || (() => onNavigate('live'))} className="mt-3 flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-[#DADDE1] bg-white text-[15px] font-semibold text-[#1A1A1A] transition-colors hover:bg-[#F0F2F5] dark:border-white/15 dark:bg-transparent dark:text-white dark:hover:bg-white/5">
        <span className="h-2.5 w-2.5 rounded-full bg-[#E41E3F]" aria-hidden="true" />
        Go Live
      </button>

      <div className="mt-3 border-t border-[#DADDE1] pt-2 dark:border-white/10">
        <button type="button" onClick={toggleMore} aria-expanded={moreOpen || moreActive} className="flex min-h-10 w-full items-center justify-between rounded-lg px-2 text-[15px] font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB] dark:text-slate-200 dark:hover:bg-white/5">
          {moreOpen || moreActive ? 'See less' : 'See more'} <ChevronDown size={18} className={`text-[#65676B] transition ${moreOpen || moreActive ? 'rotate-180' : ''}`} />
        </button>
        {(moreOpen || moreActive) && (
          <div className="mt-0.5 grid grid-cols-1 gap-0.5">
            {more.map(item => (
              <button key={item.id} type="button" onClick={item.action} aria-current={item.active ? 'page' : undefined}
                className={`flex min-h-10 items-center gap-3 rounded-lg px-2 text-left text-[15px] transition-colors ${item.active ? 'bg-[#E7F1EC] font-semibold text-[#0B5C3F] dark:bg-white/10 dark:text-white' : 'font-medium text-[#1A1A1A] hover:bg-[#E4E6EB] dark:text-slate-200 dark:hover:bg-white/5'}`}>
                <span className={item.active ? 'text-[#0B5C3F] dark:text-white' : 'text-[#65676B] dark:text-slate-400'}>{item.icon}</span>{item.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Your shortcuts: my Groups and Pages */}
      <div className="mt-2 border-t border-[#DADDE1] pt-3 dark:border-white/10">
        <h2 className="px-2 pb-1 text-[17px] font-semibold text-[#65676B] dark:text-slate-300">Your shortcuts</h2>
        {shortcuts === null
          ? <div className="space-y-2 px-2 py-1" aria-label="Loading shortcuts">{[0, 1, 2].map(i => <div key={i} className="flex items-center gap-3"><span className="h-9 w-9 rounded-lg bg-[#E4E6EB]" /><span className="h-3 w-32 rounded bg-[#E4E6EB]" /></div>)}</div>
          : shortcuts.length === 0
            ? <div className="space-y-0.5">
                <button type="button" onClick={() => onNavigate('groups')} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#E4E6EB] dark:text-slate-200 dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#E4E6EB] text-[#1A1A1A]"><Users2 size={19} /></span>Join or create a Group</button>
                <button type="button" onClick={() => onNavigate('pages')} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#E4E6EB] dark:text-slate-200 dark:hover:bg-white/5"><span className="grid h-9 w-9 place-items-center rounded-lg bg-[#E4E6EB] text-[#1A1A1A]"><Flag size={19} /></span>Find Pages to follow</button>
              </div>
            : <div className="space-y-0.5">
                {shortcuts.map(item => (
                  <button key={`${item.kind}-${item.id}`} type="button" onClick={() => openShortcut(item)} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#E4E6EB] dark:text-slate-200 dark:hover:bg-white/5">
                    <img src={item.avatar || initialsAvatar(item.name)} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" />
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    <span className="text-xs text-[#65676B]">{item.kind === 'group' ? 'Group' : 'Page'}</span>
                  </button>
                ))}
              </div>}
      </div>

      <p className="mt-4 px-2 text-xs leading-5 text-[#65676B]">
        <a href="/privacy" className="hover:underline">Privacy</a> · <a href="/terms" className="hover:underline">Terms</a> · <a href="/delete-account" className="hover:underline">Delete account</a> · eChat © {new Date().getFullYear()}
      </p>
    </>
  );

  if (mobileDrawer) {
    return (
      <aside role="dialog" aria-modal="true" aria-label="Navigation menu" className="ec-human fixed inset-y-0 left-0 z-[90] flex w-[min(86vw,340px)] flex-col overflow-y-auto border-r border-[#DADDE1] bg-white px-2 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-[calc(env(safe-area-inset-top)+0.5rem)] animate-in slide-in-from-left duration-200 dark:border-white/10 dark:bg-[#242526]">
        <div className="mb-2 flex items-center justify-between px-1 py-1">
          <span className="text-2xl font-bold tracking-tight text-[#0B5C3F] dark:text-white">eChat</span>
          <button type="button" onClick={onClose} aria-label="Close navigation menu" className="grid h-10 w-10 place-items-center rounded-full bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF] dark:bg-white/10 dark:text-white"><X size={20} /></button>
        </div>
        {content}
      </aside>
    );
  }

  return (
    <aside aria-label="Menu" className="ec-human sticky top-16 hidden h-[calc(100vh-64px)] w-[260px] shrink-0 select-none overflow-y-auto px-2 pb-6 pt-4 [scrollbar-width:thin] min-[1025px]:block xl:w-[300px] 2xl:w-[360px]">
      {content}
    </aside>
  );
};
