import { PostDetail } from './pages/PostDetail';
import { MonimeReturn } from './components/payments/PaymentPieces';
import { AvatarViewerHost } from './components/AvatarViewer';
import { NATIVE_OPEN_EVENT, clearPendingNotificationUrl, takePendingNotificationUrl } from './services/nativePush';
import { inAndroidApp } from './services/nativeApp';
import { OPEN_PROFILE_EVENT } from './utils/profileNav';
import { PushPermissionPrompt } from './components/PushNotifications';
import { PermissionsWelcome } from './components/AppPermissions';
import { NotificationsPage } from './pages/NotificationsPage';
import { badgeLabel, useUnreadCounts } from './services/unread';
import React, { Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider, useSocket } from './context/SocketContext';
import { ChatSettingsSync } from './components/chat/ChatSettingsSync';
import { TwoStepGate } from './components/security/TwoStepGate';
import { AppLockGate } from './components/security/AppLockGate';
import { EmailReminder } from './components/email/EmailReminder';
import { ContentShield } from './components/security/ContentShield';
import { PinRequestHost } from './components/security/PinRequestHost';
import { User, LiveStream } from './types';
import { api, invalidateApiReadCache } from './services/api';
import { Navbar } from './components/Navbar';
import { LeftSidebar } from './components/LeftSidebar';
import { RightSidebar } from './components/RightSidebar';
import { ChatDrawer } from './components/ChatDrawer';
import { CallScreen } from './components/CallScreen.tsx';
import { InstallAppBanner } from './components/InstallAppBanner';
import { OpenMessengerPrompt, shouldAskOpenMessenger } from './components/OpenMessengerPrompt';
import { SplashScreen } from './components/SplashScreen';
import { LoadingScreen } from './components/LoadingScreen';
import { useReconnectKey } from './services/connection';
// TEMP DISABLED FOR V2 ROLLBACK: import { UpgradePrompt } from './components/UpgradePrompt';
import type { AppView } from './components/Navbar';
import { runTopBackAction, useBackButton } from './hooks/useBackButton';
import { useHideOnScroll } from './hooks/useHideOnScroll';
import { ECHAT_V2_ENABLED } from './config/featureFlags';
// TEMP DISABLED FOR V2 ROLLBACK: import { EchatV2App } from './components/EchatV2App';
// TEMP DISABLED FOR V2 ROLLBACK: import { EchatV2Boundary } from './components/EchatV2Boundary';
import type { V2MarketListing } from './services/v2Market';
import { Film, Home, Menu, MessageSquare, ShoppingBag } from 'lucide-react';
import { resumeOutbox } from './services/backgroundPost';
import { resumeDeletes } from './services/deleteQueue';
import { resumeComments } from './services/commentOutbox';
import { resumeMediaOutbox } from './services/mediaOutbox';
import { lazyPage } from './utils/lazyPage';

const GuestExplore = lazyPage(() => import('./components/GuestExplore').then(module => ({ default: module.GuestExplore })));
const DesktopLanding = lazyPage(() => import('./components/DesktopLanding').then(module => ({ default: module.DesktopLanding })));
const AuthModal = lazyPage(() => import('./components/AuthModal').then(module => ({ default: module.AuthModal })));
const HashtagPage = lazyPage(() => import('./pages/HashtagPage').then(module => ({ default: module.HashtagPage })));
const AdminDashboard = lazyPage(() => import('./components/AdminDashboard').then(module => ({ default: module.AdminDashboard })));
const Events = lazyPage(() => import('./pages/Events').then(module => ({ default: module.Events })));
const Feed = lazyPage(() => import('./components/Feed').then(module => ({ default: module.Feed })));
const FriendsView = lazyPage(() => import('./components/FriendsView').then(module => ({ default: module.FriendsView })));
const GoLiveModal = lazyPage(() => import('./components/GoLiveModal').then(module => ({ default: module.GoLiveModal })));
const Groups = lazyPage(() => import('./pages/Groups').then(module => ({ default: module.Groups })));
const Jobs = lazyPage(() => import('./pages/Jobs').then(module => ({ default: module.Jobs })));
const Games = lazyPage(() => import('./pages/Games').then(module => ({ default: module.Games })));
const Wallet = lazyPage(() => import('./pages/Wallet').then(module => ({ default: module.Wallet })));
const AdminWallet = lazyPage(() => import('./pages/AdminWallet').then(module => ({ default: module.AdminWallet })));
const MyTickets = lazyPage(() => import('./pages/MyTickets').then(module => ({ default: module.MyTickets })));
const LiveDiscoveryFeed = lazyPage(() => import('./components/LiveDiscoveryFeed').then(module => ({ default: module.LiveDiscoveryFeed })));
const AskEchatChat = lazyPage(() => import('./components/askechat/AskEchatChat').then(module => ({ default: module.AskEchatChat })));
const LiveViewerModal = lazyPage(() => import('./components/LiveViewerModal').then(module => ({ default: module.LiveViewerModal })));
const LearningRoute = lazyPage(() => import('./learning/LearningRoute').then(module => ({ default: module.LearningRoute })));
const MessagesPage = lazyPage(() => import('./pages/MessagesPage').then(module => ({ default: module.MessagesPage })));
const Pages = lazyPage(() => import('./pages/Pages').then(module => ({ default: module.Pages })));
const ProfileView = lazyPage(() => import('./components/ProfileView').then(module => ({ default: module.ProfileView })));
const Reels = lazyPage(() => import('./pages/Reels').then(module => ({ default: module.Reels })));
const SavedPosts = lazyPage(() => import('./components/SavedPosts').then(module => ({ default: module.SavedPosts })));
const SearchPage = lazyPage(() => import('./pages/SearchPage').then(module => ({ default: module.SearchPage })));
const MyVerification = lazyPage(() => import('./pages/MyVerification').then(module => ({ default: module.MyVerification })));
const Settings = lazyPage(() => import('./pages/Settings').then(module => ({ default: module.Settings })));
const Dashboard = lazyPage(() => import('./pages/Dashboard').then(module => ({ default: module.Dashboard })));
const V2Market = lazyPage(() => import('./pages/v2/V2Market').then(module => ({ default: module.V2Market })));
const V2MarketOrders = lazyPage(() => import('./pages/v2/V2MarketOrders').then(module => ({ default: module.V2MarketOrders })));

/** One phone bottom-bar tab, Facebook style: the open tab is green with a bolder icon; a grey flash when pressed. */
function BottomTab({ label, icon: Icon, active, onClick, badge = 0, ariaLabel, expanded }: { label: string; icon: typeof Home; active: boolean; onClick: () => void; badge?: number; ariaLabel?: string; expanded?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-label={ariaLabel} aria-current={active && expanded === undefined ? 'page' : undefined} aria-expanded={expanded}
      className={`flex min-w-0 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors duration-150 active:bg-[#F0F2F5] dark:active:bg-white/10 max-[359px]:text-[10px] max-[359px]:tracking-tight ${active ? 'text-[#0B5C3F] dark:text-[#6fcf9f]' : 'text-[#65676B] dark:text-slate-400'}`}>
      <span className="relative">
        <Icon size={22} strokeWidth={active ? 2.6 : 2} />
        {badge > 0 && <span className="absolute -right-2.5 -top-2 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-white dark:ring-[#242526]">{badgeLabel(badge)}</span>}
      </span>
      <span>{label}</span>
    </button>
  );
}

/** Signed-out people on a computer see the landing page first. Phones, the Android app and shared links do not. */
const showDesktopLanding = () => ['/', '/home'].includes(window.location.pathname) && !/[?&](post|source)=/.test(window.location.search) &&
  window.matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)').matches;

/** How wide the middle column is on a computer (Facebook: a narrow feed, wide pages for everything else). */
const pageWidth = (view: string) => {
  if (view === 'feed' || view === 'hashtag' || view === 'saved') return 'max-w-[680px] 2xl:max-w-[760px]';
  if (view === 'notifications') return 'max-w-[760px]';
  if (view === 'messages') return 'max-w-none';
  return 'max-w-[1180px]';
};

const classicRoutes: Record<string, AppView> = { '/home':'feed','/feed':'feed','/reels':'reels','/friends':'friends','/messages':'messages','/profile':'profile','/admin':'admin','/live':'live','/go-live':'live','/pages':'pages','/groups':'groups','/jobs':'jobs','/events':'events','/my-tickets':'myTickets','/wallet':'wallet','/games':'games','/saved':'saved','/settings':'settings','/dashboard':'dashboard','/market':'marketplace','/marketplace':'marketplace','/orders':'orders','/my-orders':'orders','/search':'search','/notifications':'notifications','/verification':'verification','/learning':'learning' };

export function MainApp() {
  const { user, isDeveloper, isLoading } = useAuth();
  const unread = useUnreadCounts(user?.id);
  const canAdmin = Boolean(user && (user.role === 'admin' || user.role === 'super_admin' || isDeveloper || (user as User & {isAdmin?:boolean}).isAdmin));
  const { onLiveStarted, onLiveStopped, onLiveStreamUpdated } = useSocket();
  const [splashElapsed, setSplashElapsed] = useState(false);
  // ?group=<id> / ?page=<id> in the address: notification and push links open that group or page.
  const [routeSearch, setRouteSearch] = useState(() => window.location.search);
  const [hashtagTag, setHashtagTag] = useState('');
  const linkParam = (name: string): string | null => new URLSearchParams(routeSearch).get(name);
  const [splashHidden, setSplashHidden] = useState(false);
  // Splash (logo only) for at most ~1.5 s, then straight to the app; nothing waits for the network.
  // (the page's own splash already showed while the code loaded, so the total stays under ~1.5 s).
  useEffect(() => { const timer = window.setTimeout(() => setSplashElapsed(true), 700); return () => window.clearTimeout(timer); }, []);
  // Posts not saved yet (closed app, refresh, no network): carry on in the background, same ids, no copies.
  useEffect(() => { if (user?.id) { void resumeOutbox(user.id); resumeDeletes(user.id); resumeComments(user.id); void resumeMediaOutbox(user.id); } }, [user?.id]);
  useEffect(() => { if (!splashElapsed || isLoading) return; const timer = window.setTimeout(() => setSplashHidden(true), 200); return () => window.clearTimeout(timer); }, [splashElapsed, isLoading]);

  const [currentView, setCurrentView] = useState<AppView>('feed');
  const [marketRoute, setMarketRoute] = useState<string>('/marketplace');
  /** Post screen (notification / push / link): the post, and the comment to highlight. */
  const [postView, setPostView] = useState<{ id: string; commentId: string; openComments: boolean } | null>(null);
  // Marketplace back stack: each page inside Marketplace is pushed ON TOP of the page it was opened from
  // (with that page's scroll position). Back pops it. Only the Home tab goes to Home.
  const marketRouteRef = useRef(marketRoute); marketRouteRef.current = marketRoute;
  const marketStackRef = useRef<Array<{ route: string; scrollY: number }>>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileUserId, setProfileUserId] = useState<string | null>(null);
  const [activeDmUserId, setActiveDmUserId] = useState<string | null>(null);
  // Signed-out screens: login form, sign-up form, or the read-only guest preview.
  const [guestScreen, setGuestScreen] = useState<'landing' | 'login' | 'register' | 'explore'>(() => showDesktopLanding() ? 'landing' : 'login');
  // Bumps after a lost connection comes back: the current page remounts and loads fresh data.
  const reconnectKey = useReconnectKey();
  const [isMessengerDrawerOpen, setIsMessengerDrawerOpen] = useState(false);
  const [messengerPromptOpen, setMessengerPromptOpen] = useState(false);
  const currentViewRef = useRef(currentView);
  const previousViewRef = useRef<AppView>('feed');
  /** True once a tap has added a back-stop history entry since the last Back press. */
  const guardFromTapRef = useRef(false);
  const initialAuthResolved = useRef(false);
  const previousLoggedIn = useRef(false);
  const handleProfileMenuChange = useCallback(() => {}, []);
  currentViewRef.current = currentView;
  // Reels opened from Home (a feed Reel card, or the Reels tab): Home stays mounted, hidden, so coming back
  // shows the same posts at the same place with no reload (Facebook). lastFeedY = where Home was scrolled.
  const [feedKept, setFeedKept] = useState(false);
  const feedKeptRef = useRef(false); feedKeptRef.current = feedKept;
  const lastFeedY = useRef(0);
  useEffect(() => {
    const onScroll = () => { if (currentViewRef.current === 'feed') lastFeedY.current = window.scrollY; };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const lastViewRef = useRef(currentView);
  useEffect(() => {
    const before = lastViewRef.current;
    lastViewRef.current = currentView;
    if (currentView === 'reels' && before === 'feed') { setFeedKept(true); return; }
    if (currentView === 'feed' && before === 'reels' && feedKeptRef.current) {
      const y = lastFeedY.current;
      [0, 60, 200].forEach(delay => window.setTimeout(() => { if (currentViewRef.current === 'feed') window.scrollTo({ top: y }); }, delay));
    }
    if (currentView !== 'reels') setFeedKept(false);
  }, [currentView]);
  /** Going Home -> Reels or Reels -> kept Home: no jump to the top (Home keeps its own place). */
  const keepsFeedPlace = (from: AppView, to: AppView) => (from === 'feed' && to === 'reels') || (from === 'reels' && to === 'feed' && feedKeptRef.current);
  useEffect(() => {
    const syncRoute = (event?: Event) => {
      // Phone Back is decided only by the Back handler below (Marketplace stack, Home…). Reacting here too
      // re-drew the page first, so the handler read the wrong current page and Back went to the wrong place.
      if (event?.type === 'popstate') return;
      setRouteSearch(window.location.search);
      // /post/<id>[?comment=<id>] (notifications, push, shared links): that exact post on its own screen.
      const postLink = window.location.pathname.match(/^\/post\/([^/]+)\/?$/);
      if (postLink) {
        let id = postLink[1];
        try { id = decodeURIComponent(id); } catch { /* keep raw */ }
        const comment = new URLSearchParams(window.location.search).get('comment') || '';
        setPostView({ id, commentId: comment, openComments: Boolean(comment) });
        setCurrentView('post');
        return;
      }
      // Shared links: /u/<id> → that person's profile.
      const shared = window.location.pathname.match(/^\/u\/([^/]+)\/?$/);
      if (shared) {
        const id = encodeURIComponent(decodeURIComponent(shared[1]));
        window.history.replaceState({ echatApp: true, tab: 'profile' }, '', `/profile?user=${id}`);
      }
      const path = window.location.pathname;
      if ((path.startsWith('/v2/') || path === '/v2') && !ECHAT_V2_ENABLED) {
        // TEMP DISABLED FOR V2 ROLLBACK: restore V2 paths here when ECHAT_V2_ENABLED is turned back on.
        window.history.replaceState({ echatApp: true, tab: 'feed' }, '', `/home${window.location.search}`);
        setCurrentView('feed');
        return;
      }
      if (path === '/go-live') {
        window.history.replaceState({ echatApp: true, tab: 'live' }, '', `/live${window.location.search}`);
      }
      if (path === '/' || path.startsWith('/classic')) {
        window.history.replaceState({ echatApp: true, tab: 'feed' }, '', `/home${window.location.search}`);
        setCurrentView('feed');
        return;
      }
      const route = path === '/admin/wallet' || path === '/admin/wallet/' ? 'adminWallet' : path.startsWith('/admin/') ? 'admin' : path.startsWith('/live/') ? 'feed' : path.startsWith('/learning/') ? 'learning' : path.startsWith('/marketplace/') ? 'marketplace' : path.startsWith('/events/') ? 'events' : path.startsWith('/games/') ? 'games' : path.startsWith('/hashtag/') ? 'hashtag' : classicRoutes[path];
      if (route) {
        if (route === 'marketplace') setMarketRoute(path);
        if (route === 'hashtag') { try { setHashtagTag(decodeURIComponent(path.slice('/hashtag/'.length)).replace(/^#/, '').toLowerCase()); } catch { setHashtagTag(''); } }
        if (route === 'admin' && !isLoading && !canAdmin) {
          window.history.replaceState({ echatApp: true, tab: 'feed' }, '', '/home');
          setCurrentView('feed');
          return;
        }
        setCurrentView(route);
        if (route === 'profile') setProfileUserId(new URLSearchParams(window.location.search).get('user') || user?.id || null);
        if (path.startsWith('/live/')) {
          // /live/<hostId or streamId>: open that host's CURRENT live (the viewer shows Live Ended if it's over).
          const liveId = decodeURIComponent(path.slice('/live/'.length));
          void api.getCurrentLive(liveId).then(result => {
            // Not on air any more → open the player anyway: it follows lives/{hostId} and shows "Live Ended".
            setActiveViewerStream(result.live || { id: liveId, hostId: liveId, hostName: '', hostAvatar: '', hostEmail: '', title: '', viewersCount: 0, reactionsCount: 0, startedAt: 0, isActive: false, comments: [], liveKitRoom: 'ended' });
          }).catch(() => {});
        }
      }
    };
    syncRoute();
    window.addEventListener('echat:navigate', syncRoute);
    window.addEventListener('popstate', syncRoute);
    return () => { window.removeEventListener('echat:navigate', syncRoute); window.removeEventListener('popstate', syncRoute); };
  }, [user?.id, canAdmin, isLoading]);
  // Push notification taps: /messages?chat=<id> opens that chat; the service worker sends
  // "echat:open" when Echat is already open, so the right screen shows without a reload.
  useEffect(() => {
    if (!user) return;
    const openChatFromUrl = () => {
      const search = new URLSearchParams(window.location.search);
      const chat = search.get('chat');
      if (window.location.pathname !== '/messages' || !chat) return;
      search.delete('chat');
      const rest = search.toString();
      window.history.replaceState({ echatApp: true, tab: 'messages' }, '', `/messages${rest ? `?${rest}` : ''}`);
      // Opened from a link / notification: always load this chat fresh.
      invalidateApiReadCache(`dm:conversation:${chat}`, user.id);
      invalidateApiReadCache('dm:conversations', user.id);
      // Reset first so the same chat opens again even after going back to the list.
      setActiveDmUserId(null);
      window.setTimeout(() => setActiveDmUserId(chat), 0);
      setCurrentView('messages');
    };
    const onWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'echat:open' || typeof event.data.url !== 'string') return;
      const target = new URL(event.data.url, window.location.origin);
      if (target.origin !== window.location.origin) return;
      const tab = target.pathname === '/messages' ? 'messages' : target.pathname.replace(/^\//, '') || 'feed';
      window.history.pushState({ echatApp: true, tab }, '', `${target.pathname}${target.search}`);
      window.dispatchEvent(new Event('echat:navigate'));
      openChatFromUrl();
    };
    // Calls: "Chat" during a call and "back to Chat" after it ends.
    const onOpenChat = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (typeof id !== 'string' || !id) return;
      window.history.pushState({ echatApp: true, tab: 'messages' }, '', `/messages?chat=${encodeURIComponent(id)}`);
      window.dispatchEvent(new Event('echat:navigate'));
      openChatFromUrl();
    };
    openChatFromUrl();
    // In-app links (Marketplace "Message seller", offers, notifications) push /messages?chat=<id>.
    window.addEventListener('echat:navigate', openChatFromUrl);
    window.addEventListener('echat:open-chat', onOpenChat);
    navigator.serviceWorker?.addEventListener('message', onWorkerMessage);
    // Echat Android app: a tapped native notification opens its page the same way (also one that started the app).
    const onNativeOpen = (event: Event) => { clearPendingNotificationUrl(); onWorkerMessage({ data: { type: 'echat:open', url: (event as CustomEvent<string>).detail } } as MessageEvent); };
    window.addEventListener(NATIVE_OPEN_EVENT, onNativeOpen);
    const pendingOpen = takePendingNotificationUrl();
    if (pendingOpen) onWorkerMessage({ data: { type: 'echat:open', url: pendingOpen } } as MessageEvent);
    return () => { window.removeEventListener('echat:navigate', openChatFromUrl); window.removeEventListener('echat:open-chat', onOpenChat); navigator.serviceWorker?.removeEventListener('message', onWorkerMessage); window.removeEventListener(NATIVE_OPEN_EVENT, onNativeOpen); };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back closes the Menu drawer / Messenger prompt first (never leaves the screen behind them).
  useBackButton(mobileMenuOpen, () => setMobileMenuOpen(false), 'menu-drawer');
  useBackButton(messengerPromptOpen, () => setMessengerPromptOpen(false), 'messenger-prompt');
  useBackButton(isMessengerDrawerOpen, () => setIsMessengerDrawerOpen(false), 'messenger-drawer');
  useEffect(() => {
    if (isLoading) return;
    if (initialAuthResolved.current && user && !previousLoggedIn.current && (window.location.pathname === '/' || window.location.pathname.startsWith('/v2/'))) {
      window.history.replaceState({ echatApp: true, tab: 'feed' }, '', '/home');
      setCurrentView('feed');
    }
    previousLoggedIn.current = Boolean(user);
    initialAuthResolved.current = true;
  }, [isLoading, user?.id]);

  // Live streaming states
  const [, setCurrentLiveStream] = useState<LiveStream | null>(null);
  const [isGoLiveOpen, setIsGoLiveOpen] = useState(false);
  // Ask Echat AI opens from the hamburger menu only (no floating button on Home).
  const [askEchatOpen, setAskEchatOpen] = useState(false);
  useEffect(() => {
    const open = () => { setMobileMenuOpen(false); setAskEchatOpen(true); };
    window.addEventListener('echat:ask-echat', open);
    return () => window.removeEventListener('echat:ask-echat', open);
  }, []);
  const [activeViewerStream, setActiveViewerStream] = useState<LiveStream | null>(null);

  // Only administrators can open /admin and /admin/wallet. Everyone else sees "403 · Admins only"
  // (the Echat server and database rules refuse their admin requests too).
  const adminDenied = !isLoading && (currentView === 'admin' || currentView === 'adminWallet') && !canAdmin;

  // Load and listen for active live streams
  useEffect(() => {
    const refreshLive = () => api.getCurrentLive().then(res => {
      setCurrentLiveStream(res.live);
      setActiveViewerStream(current => current && res.live?.id === current.id ? res.live : current && !res.live ? null : current);
    }).catch(() => {});
    void refreshLive();

    const unsubStart = onLiveStarted((stream) => {
      invalidateApiReadCache('live:current');
      setCurrentLiveStream(stream);
    });

    const unsubStop = onLiveStopped((streamId) => {
      invalidateApiReadCache('live:current');
      setCurrentLiveStream(null);
      setActiveViewerStream(prev => prev?.id === streamId ? null : prev);
    });

    const unsubUpdate = onLiveStreamUpdated((stream) => {
      invalidateApiReadCache('live:current');
      setCurrentLiveStream(stream);
      setActiveViewerStream(prev => prev?.id === stream.id ? stream : prev);
    });

    return () => {
      unsubStart();
      unsubStop();
      unsubUpdate();
    };
  }, [onLiveStarted, onLiveStopped, onLiveStreamUpdated]);

  const handleNavigate = (
    view: AppView,
    targetProfileId?: string,
    targetPostId?: string,
    targetRoute?: string
  ) => {
    if (view === 'admin' && !canAdmin) return;
    // "Go to this post" (notifications, search, links): the post's own screen, never the top of Home.
    if (targetPostId) { openPostRef.current(targetPostId); return; }
    if (view !== currentView) previousViewRef.current = currentView;
    const routeByView:Record<AppView,string>={feed:'/home',live:'/live',reels:'/reels',friends:'/friends',messages:'/messages',admin:'/admin',profile:'/profile',pages:'/pages',groups:'/groups',jobs:'/jobs',events:'/events',wallet:'/wallet',games:'/games',adminWallet:'/admin/wallet',myTickets:'/my-tickets',settings:'/settings',saved:'/saved',dashboard:'/dashboard',marketplace:'/marketplace',orders:'/orders',search:'/search',notifications:'/notifications',verification:'/verification',hashtag:'/hashtag',post:'/post',learning:'/learning'};
    const routePath=view==='marketplace' ? (targetRoute?.startsWith('/marketplace/') ? targetRoute : '/marketplace') : routeByView[view];
    if(view==='marketplace'){
      const stack=marketStackRef.current;
      const from=marketRouteRef.current;
      if(currentView!=='marketplace'&&currentView!=='orders')stack.length=0; // a fresh visit starts a fresh stack
      else if(routePath==='/marketplace')stack.length=0; // the list itself is the bottom of the stack
      else if(stack.length&&stack[stack.length-1].route===routePath)stack.pop(); // a link back to the page underneath
      else if(currentView==='marketplace'&&from!==routePath)stack.push({route:from,scrollY:window.scrollY});
      setMarketRoute(routePath);
      marketRouteRef.current=routePath;
    }
    // Profiles get a shareable address (/profile?user=<id>); other pages drop it.
    const search = new URLSearchParams(window.location.search);
    search.delete('user');
    if (view === 'profile' && targetProfileId) search.set('user', targetProfileId);
    const query = search.toString();
    window.history.pushState({ echatApp: true, tab: view, profileId: targetProfileId || null }, '', `${routePath}${query ? `?${query}` : ''}`);
    // Lets pages with sub-routes (Events: /events/:id …) follow sidebar/menu navigation.
    window.dispatchEvent(new Event('echat:pathchange'));
    setIsMessengerDrawerOpen(false);
    setIsGoLiveOpen(false);
    setActiveViewerStream(null);
    setCurrentView(view);
    if (view === 'profile') {
      setProfileUserId(targetProfileId || user?.id || null);
    }
    if (targetPostId) {
      setTimeout(() => {
        const el = document.getElementById(`post-${targetPostId}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('ring-4', 'ring-blue-500/70', 'ring-offset-2', 'shadow-lg');
          setTimeout(() => {
            el.classList.remove('ring-4', 'ring-blue-500/70', 'ring-offset-2', 'shadow-lg');
          }, 4000);
        }
      }, 350);
    } else if (!keepsFeedPlace(currentView, view)) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  /** Marketplace Back (phone Back and the on-screen arrow): show the page underneath, never Home. */
  const marketBack = () => {
    const stack = marketStackRef.current;
    const current = marketRouteRef.current;
    const below = stack.pop() || (current !== '/marketplace' ? { route: '/marketplace', scrollY: 0 } : null);
    setCurrentView('marketplace');
    currentViewRef.current = 'marketplace';
    if (!below) { window.history.pushState({ echatApp: true, tab: 'marketplace' }, '', '/marketplace'); return; } // on the list: stay
    setMarketRoute(below.route);
    marketRouteRef.current = below.route;
    window.history.pushState({ echatApp: true, tab: 'marketplace' }, '', below.route);
    // Same place in the list: restore the scroll once the list has drawn again.
    [0, 80, 250, 600].forEach(delay => window.setTimeout(() => window.scrollTo({ top: below.scrollY }), delay));
  };
  const marketBackRef = useRef(marketBack); marketBackRef.current = marketBack;
  /** Open one post on its own screen (scrolled to / highlighting a comment when given). */
  const openPost = (postId: string, commentId = '', openComments = false) => {
    if (!postId) return;
    if (currentViewRef.current !== 'post') previousViewRef.current = currentViewRef.current;
    setPostView({ id: postId, commentId, openComments: openComments || Boolean(commentId) });
    window.history.pushState({ echatApp: true, tab: 'post' }, '', `/post/${encodeURIComponent(postId)}${commentId ? `?comment=${encodeURIComponent(commentId)}` : ''}`);
    setCurrentView('post');
    currentViewRef.current = 'post';
  };
  const openPostRef = useRef(openPost); openPostRef.current = openPost;
  /** Back from the Post screen: the page it was opened from (Notifications…), Home only if nothing else. */
  const closePost = () => {
    const previous = previousViewRef.current && previousViewRef.current !== 'post' ? previousViewRef.current : 'feed';
    setPostView(null);
    setCurrentView(previous);
    currentViewRef.current = previous;
    previousViewRef.current = 'feed';
    const routes: Partial<Record<AppView, string>> = { notifications: '/notifications', feed: '/home', profile: '/profile', marketplace: marketRouteRef.current, search: '/search', saved: '/saved', hashtag: window.location.pathname };
    window.history.pushState({ echatApp: true, tab: previous }, '', routes[previous] || '/home');
  };
  const closePostRef = useRef(closePost); closePostRef.current = closePost;
  useEffect(() => {
    const onOpen = (event: Event) => { const detail = (event as CustomEvent<{ postId: string; commentId?: string; openComments?: boolean }>).detail; if (detail?.postId) openPostRef.current(detail.postId, detail.commentId || '', Boolean(detail.openComments)); };
    window.addEventListener('echat:open-post', onOpen);
    return () => window.removeEventListener('echat:open-post', onOpen);
  }, []);
  const navigateMarket = (route: string) => {
    if (route === '/orders' || route === '/my-orders' || route === '/marketplace/orders') {
      handleNavigate('orders');
      return;
    }
    handleNavigate('marketplace', undefined, undefined, route);
  };
  const handleMobileSidebarNavigate = (view: AppView, targetProfileId?: string) => {
    setMobileMenuOpen(false);
    handleNavigate(view, targetProfileId);
  };

  // Tapping a name/photo anywhere (feed, comments, messages, stories) opens that profile.
  const navigateRef = useRef(handleNavigate);
  navigateRef.current = handleNavigate;
  useEffect(() => {
    const open = (event: Event) => {
      const userId = (event as CustomEvent<string>).detail;
      if (userId) navigateRef.current('profile', userId);
    };
    window.addEventListener(OPEN_PROFILE_EVENT, open);
    return () => window.removeEventListener(OPEN_PROFILE_EVENT, open);
  }, []);

  // The address of the screen on show, kept after every render: when Back only closes something on top
  // (a chat, a sheet, a photo), the browser has already stepped back to an older address, so put this one back.
  const shownUrlRef = useRef('');
  useEffect(() => { shownUrlRef.current = `${window.location.pathname}${window.location.search}`; });
  useEffect(() => {
    if (!window.history.state?.echatApp) window.history.pushState({ echatApp: true, tab: currentViewRef.current }, '', `${window.location.pathname}${window.location.search}`);
    const handlePopState = () => {
      guardFromTapRef.current = false;
      const shownUrl = shownUrlRef.current || `${window.location.pathname}${window.location.search}`;
      if (runTopBackAction()) {
        window.history.pushState({ echatApp: true, tab: currentViewRef.current }, '', shownUrl);
        return;
      }
      if (stepBack()) return;
      // Already on Home: Back does nothing (no toast, the app never closes). Put the back-stop entry back.
      window.history.pushState({ echatApp: true, tab: 'feed' }, '', `${window.location.pathname}${window.location.search}`);
    };
    // One step back from the page on show (not Home): true when it moved somewhere.
    const stepBack = (): boolean => {
      const view = currentViewRef.current;
      // Post screen: back to where it was opened from (Notifications, Profile…).
      if (view === 'post') { closePostRef.current(); return true; }
      // Inside Marketplace (and its Orders page), Back goes to the Marketplace page underneath, never Home.
      if (view === 'marketplace' || view === 'orders') {
        if (view === 'orders') {
          setCurrentView('marketplace');
          currentViewRef.current = 'marketplace';
          window.history.pushState({ echatApp: true, tab: 'marketplace' }, '', marketRouteRef.current);
          return true;
        }
        marketBackRef.current();
        return true;
      }
      if (view === 'profile' && profileUserId && profileUserId !== user?.id && previousViewRef.current !== 'profile') {
        const previous = previousViewRef.current;
        setProfileUserId(null);
        setCurrentView(previous);
        currentViewRef.current = previous;
        window.history.pushState({ echatApp: true, tab: previous }, '', `${window.location.pathname}${window.location.search}`);
        return true;
      }
      if (view !== 'feed') {
        setProfileUserId(null);
        setCurrentView('feed');
        currentViewRef.current = 'feed';
        previousViewRef.current = 'feed';
        window.history.pushState({ echatApp: true, tab: 'feed' }, '', `${window.location.pathname}${window.location.search}`);
        if (!keepsFeedPlace(view, 'feed')) window.scrollTo({ top: 0, behavior: 'smooth' });
        return true;
      }
      return false;
    };
    // Android app (Capacitor) only: the phone's Back button asks here first. Close what's on top, else go one
    // step back (Messages -> Home), and only on Home does the app close ('exit'). The website never uses this.
    const androidApp = inAndroidApp();
    const nativeBack = (): 'handled' | 'exit' => {
      if (runTopBackAction()) return 'handled';
      return stepBack() ? 'handled' : 'exit';
    };
    if (androidApp) (window as unknown as { echatNativeBack?: () => string }).echatNativeBack = nativeBack;
    /*
     * Chrome may skip history entries that were added without a tap (it treats them as "back traps").
     * So after a Back press, the next tap anywhere adds one fresh back-stop entry; that one is never
     * skipped, so pressing Back on Home can't leave the app.
     */
    const armFromTap = () => {
      if (guardFromTapRef.current) return;
      guardFromTapRef.current = true;
      window.history.pushState({ echatApp: true, tab: currentViewRef.current }, '', `${window.location.pathname}${window.location.search}`);
    };
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('pointerdown', armFromTap, true);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('pointerdown', armFromTap, true);
      if (androidApp) delete (window as unknown as { echatNativeBack?: () => string }).echatNativeBack;
    };
  }, [profileUserId, user?.id]);

  // Someone opened a shared link like https://your-site/?post=post_abc123
  useEffect(() => {
    if (!user) return;
    const postId = new URLSearchParams(window.location.search).get('post');
    if (!postId) return;
    window.history.replaceState({ echatApp: true, tab: 'feed' }, '', window.location.pathname);
    const timer = setTimeout(() => openPostRef.current(postId), 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Messages tab: offer Echat Messenger first (until "Stay Here" is chosen in this session).
  const openMessagesTab = () => {
    if (currentView !== 'messages' && shouldAskOpenMessenger()) { setMessengerPromptOpen(true); return; }
    handleNavigate('messages');
  };
  const handleOpenDm = (partner: User) => {
    setActiveDmUserId(partner.id);
    handleNavigate('messages');
  };
  // Every private chat opens the full Messages screen (reply, edit, delete, voice preview, clear chat,
  // typing indicator), instead of the older floating window that has none of those.
  const handleOpenChat = (partner: User) => handleOpenDm(partner);
  const closeGoLive = () => {
    setIsGoLiveOpen(false);
  };

  // Which bottom tab is active (same rules as each tab's own highlight); -1 = none of the five.
  const activeBottomTab = mobileMenuOpen ? 4 : currentView === 'feed' ? 0 : currentView === 'reels' ? 1 : currentView === 'marketplace' || currentView === 'orders' ? 2 : currentView === 'messages' ? 3 : -1;
  // Facebook-style: the bottom bar slides away while scrolling down the page and comes back on scrolling up
  // (always shown near the top, on every new page, and while the menu is open).
  const bottomBarHidden = useHideOnScroll({ resetKey: `${currentView}|${marketRoute}|${profileUserId || ''}`, disabled: mobileMenuOpen });

  if (!splashHidden) return <SplashScreen leaving={splashElapsed && !isLoading} />;

  // Still signing in (first time on this phone, no saved profile yet): the same plain splash, no text.
  if (isLoading) return <LoadingScreen />;

  if (!user) {
    return (
      <Suspense fallback={<SplashScreen />}>
        {guestScreen === 'landing'
          ? <DesktopLanding onOpenWeb={() => setGuestScreen('login')} onSignUp={() => setGuestScreen('register')} />
          : guestScreen === 'explore'
          ? <GuestExplore key={reconnectKey} onLogin={() => setGuestScreen('login')} onSignUp={() => setGuestScreen('register')} />
          : <AuthModal key={guestScreen} isOpen={true} initialMode={guestScreen === 'register' ? 'register' : 'login'} onContinueAsGuest={() => setGuestScreen('explore')} />}
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<LoadingScreen />}>
    <div className="echat-classic ec-shell-human min-h-screen flex flex-col text-slate-900 selection:bg-blue-600 selection:text-white">
      {/* Top Navbar */}
      <InstallAppBanner />
      {/* Back from Monime: "I Have Paid" for the payment just started */}
      <MonimeReturn />
      {/* TEMP DISABLED FOR V2 ROLLBACK: {splashHidden && <UpgradePrompt />} */}

      <Navbar
        currentView={currentView}
        onNavigate={handleNavigate}
        onOpenMessenger={openMessagesTab}
        onOpenMenu={() => setMobileMenuOpen(true)}
        onProfileMenuChange={handleProfileMenuChange}
      />

      {mobileMenuOpen && <>
        <button type="button" aria-label="Close navigation menu" onClick={() => setMobileMenuOpen(false)} className="fixed inset-0 z-[80] bg-black/55" />
        <LeftSidebar currentView={currentView} onNavigate={handleMobileSidebarNavigate} onOpenMessenger={() => { setMobileMenuOpen(false); openMessagesTab(); }} onGoLive={() => { setMobileMenuOpen(false); setIsGoLiveOpen(true); }} mobileDrawer onClose={() => setMobileMenuOpen(false)} />
      </>}


      {/* Main Layout Container */}
      {/* Facebook desktop layout: left menu pinned left, right column pinned right, the page in the middle. */}
      <div className="flex w-full flex-1 justify-between gap-0 pb-[var(--ec-nav-space)] min-[769px]:pb-0">
        {/* Left Sidebar (Desktop) */}
        <LeftSidebar
          currentView={currentView}
          onNavigate={handleNavigate}
          onOpenMessenger={openMessagesTab}
          onGoLive={() => setIsGoLiveOpen(true)}
        />

        {/* Central Stage */}
        <main className={`box-border mx-auto w-full min-w-0 flex-1 px-2 py-4 sm:px-4 lg:px-6 ${pageWidth(currentView)}`}>
          {/* TEMP DISABLED FOR V2 ROLLBACK: V2 route renderer remains in EchatV2App.tsx for reactivation. */}
          {(currentView === 'feed' || feedKept) && (
            <div className={currentView === 'feed' ? 'contents' : 'hidden'} data-testid="feed-holder">
            <Feed
              onOpenChat={handleOpenChat}
              onViewProfile={(uid) => handleNavigate('profile', uid)}
              onOpenGoLive={() => setIsGoLiveOpen(true)}
              onWatchLive={stream => setActiveViewerStream(stream)}
              onOpenSection={target => target === 'marketplace' ? navigateMarket('/marketplace/mine') : handleNavigate(target === 'live' ? 'live' : target === 'messages' ? 'messages' : 'feed')}
              onOpenPage={pageId => {
                window.history.pushState({ echatApp: true, tab: 'pages' }, '', `/pages?page=${encodeURIComponent(pageId)}`);
                window.dispatchEvent(new Event('echat:navigate'));
              }}
            />
            </div>
          )}

          {currentView === 'search' && <SearchPage onViewProfile={uid => handleNavigate('profile', uid)} onOpenListing={id => navigateMarket(`/marketplace/listing/${id}`)} onNavigate={view => handleNavigate(view)} />}

          {currentView === 'messages' && <MessagesPage initialUserId={activeDmUserId} onViewProfile={uid => handleNavigate('profile', uid)} />}

          {currentView === 'live' && <LiveDiscoveryFeed onBack={() => handleNavigate('feed')} onOpenGoLive={() => setIsGoLiveOpen(true)} onWatchLive={stream => setActiveViewerStream(stream)} onViewProfile={uid => handleNavigate('profile', uid)} />}

          {currentView === 'reels' && <Reels onViewProfile={uid => handleNavigate('profile', uid)} onBack={() => handleNavigate('feed')} />}

          {currentView === 'friends' && (
            <FriendsView
              onOpenChat={handleOpenDm}
              onViewProfile={(uid) => handleNavigate('profile', uid)}
            />
          )}

          {currentView === 'profile' && profileUserId && (
            <ProfileView
              userId={profileUserId}
              onOpenChat={handleOpenDm}
              onViewProfile={(uid) => handleNavigate('profile', uid)}
            />
          )}

          {currentView === 'pages' && (
            <Pages key={linkParam('page') || 'pages'} initialPageId={linkParam('page')} onNavigateBack={() => handleNavigate('feed')} onOpenChat={handleOpenChat} />
          )}

          {currentView === 'groups' && <Groups key={linkParam('group') || 'groups'} initialGroupId={linkParam('group') || undefined} />}

          {currentView === 'jobs' && <Jobs />}

          {currentView === 'learning' && <LearningRoute />}

          {currentView === 'events' && <Events />}

          {currentView === 'myTickets' && <MyTickets />}

          {currentView === 'wallet' && <div className="ec-human"><Wallet /></div>}

          {currentView === 'games' && <Games />}

          {currentView === 'adminWallet' && canAdmin && <div className="ec-human"><AdminWallet /></div>}
          {adminDenied && (
            <section role="alert" className="ec-human mx-auto mt-6 max-w-md rounded-lg border border-[#DADDE1] bg-white p-6 text-center text-[#1A1A1A]">
              <p className="text-sm font-semibold text-[#65676B]">403</p>
              <h1 className="mt-1 text-xl font-bold">This page is for Echat admins only</h1>
              <p className="mt-2 text-[15px] text-[#65676B]">You don't have permission to open it.</p>
              <button type="button" onClick={() => handleNavigate('feed')} className="mt-5 h-11 w-full rounded-lg bg-[#0B5C3F] text-[15px] font-semibold text-white hover:bg-[#094A33]">Go to Home</button>
            </section>
          )}

          {currentView === 'dashboard' && <Dashboard />}

          {currentView === 'verification' && <div className="ec-human"><MyVerification /></div>}

          {currentView === 'settings' && (
            <div className="ec-human"><Settings onNavigateHome={() => handleNavigate('feed')} /></div>
          )}

          {currentView === 'post' && postView && <PostDetail key={`${postView.id}:${postView.commentId}`} postId={postView.id} commentId={postView.commentId} openComments={postView.openComments} onBack={closePost} onViewProfile={uid => handleNavigate('profile', uid)} />}

          {currentView === 'notifications' && (
            <NotificationsPage
              onOpenChat={id => handleOpenDm({ id } as User)}
              onViewProfile={id => handleNavigate('profile', id)}
              onOpenFriends={() => handleNavigate('friends')}
              onOpenPost={(id, commentId, openComments) => openPost(id, commentId, openComments)}
              onOpenLive={() => handleNavigate('live')}
              onOpenPath={path => {
                // Live notification: open the player for THAT live straight away (Live Ended if it's over).
                const live = path.match(/^\/live\/([^/?#]+)/);
                if (live) {
                  const liveId = decodeURIComponent(live[1]);
                  invalidateApiReadCache(`live:current:${liveId}`);
                  void api.getCurrentLive(liveId).then(result => setActiveViewerStream(result.live || { id: liveId, hostId: liveId, hostName: '', hostAvatar: '', hostEmail: '', title: '', viewersCount: 0, reactionsCount: 0, startedAt: 0, isActive: false, comments: [], liveKitRoom: 'ended' })).catch(() => {});
                  return;
                }
                if (path.startsWith('/marketplace/')) { navigateMarket(path); return; }
                const post = path.match(/^\/post\/([^/?#]+)/);
                if (post) { openPost(decodeURIComponent(post[1]), new URLSearchParams(path.split('?')[1] || '').get('comment') || '', true); return; }
                window.history.pushState({ echatApp: true }, '', path);
                window.dispatchEvent(new Event('echat:navigate'));
              }}
            />
          )}

          {currentView === 'hashtag' && hashtagTag && (
            <Suspense fallback={null}><HashtagPage key={hashtagTag} tag={hashtagTag} onViewProfile={uid => handleNavigate('profile', uid)} /></Suspense>
          )}

          {currentView === 'saved' && (
            <SavedPosts onViewProfile={(uid) => handleNavigate('profile', uid)} />
          )}

          {currentView === 'marketplace' && <div className="ec-human"><V2Market route={marketRoute} onNavigate={navigateMarket} onBack={marketBack} onChat={(_listing: V2MarketListing, partner: User) => handleOpenChat(partner)} onViewProfile={uid => handleNavigate('profile', uid)} /></div>}
          {currentView === 'orders' && <div className="ec-human"><V2MarketOrders onChat={(_listing: V2MarketListing, partner: User) => handleOpenChat(partner)} onShop={() => handleNavigate('marketplace')} /></div>}

          {currentView === 'admin' && canAdmin && (
            <AdminDashboard
              onViewProfile={(uid) => handleNavigate('profile', uid)}
            />
          )}
        </main>

        {/* Right Contacts Sidebar (Desktop XL) */}
        {<div className="hidden min-[1100px]:block"><RightSidebar onOpenChat={handleOpenChat} onViewProfile={uid => handleNavigate('profile', uid)} onWatchLive={stream => setActiveViewerStream(stream)} onOpenLive={() => handleNavigate('live')} /></div>}
      </div>

      {/* Phone bottom bar (Facebook style): flat white, full width, a thin line on top. A short green line
          slides (CSS transform) to whichever tab is really open; on other pages it is hidden. */}
      <nav aria-label="Mobile navigation" data-testid="bottom-nav" data-hidden={bottomBarHidden || undefined} className="ec-human ec-bottom-bar fixed inset-x-0 bottom-0 z-40 border-t border-[#DADDE1] bg-white pb-[env(safe-area-inset-bottom)] min-[769px]:hidden dark:border-white/10 dark:bg-[#242526]"
        style={bottomBarHidden ? { transform: 'translateY(100%)', opacity: 0, pointerEvents: 'none' } : { transform: 'translateY(0)', opacity: 1, pointerEvents: 'auto' }}>
        <div className="relative mx-auto grid h-14 max-w-[600px] grid-cols-5">
          <span aria-hidden="true" data-testid="bottom-nav-pill" className="ec-nav-pill pointer-events-none absolute left-0 top-0 flex w-1/5 justify-center"
            style={{ transform: `translateX(${Math.max(activeBottomTab, 0) * 100}%)`, opacity: activeBottomTab < 0 ? 0 : 1 }}>
            <span className="block h-[3px] w-12 rounded-b-full bg-[#0B5C3F] dark:bg-[#6fcf9f]" />
          </span>
          <BottomTab label="Home" icon={Home} active={!mobileMenuOpen && currentView === 'feed'} onClick={() => handleNavigate('feed')} />
          <BottomTab label="Reels" icon={Film} active={!mobileMenuOpen && currentView === 'reels'} onClick={() => handleNavigate('reels')} />
          <BottomTab label="Marketplace" icon={ShoppingBag} active={!mobileMenuOpen && (currentView === 'marketplace' || currentView === 'orders')} onClick={() => navigateMarket('/marketplace')} />
          <BottomTab label="Messages" icon={MessageSquare} active={!mobileMenuOpen && currentView === 'messages'} onClick={openMessagesTab} badge={unread.messages} ariaLabel={unread.messages ? `Messages, ${unread.messages} unread` : 'Messages'} />
          <BottomTab label="Menu" icon={Menu} active={mobileMenuOpen} onClick={() => setMobileMenuOpen(true)} expanded={mobileMenuOpen} />
        </div>
      </nav>


      {/* Slide-out Messenger Drawer */}
      {isMessengerDrawerOpen && <ChatDrawer
          isOpen
          onClose={() => setIsMessengerDrawerOpen(false)}
          onSelectUser={handleOpenChat}
        />}


      {/* "Turn on notifications?" after login (push works with Echat closed) */}
      <PushPermissionPrompt userId={user?.id ?? null} />
      <PermissionsWelcome userId={user?.id ?? null} />
      {/* Home already shows the "Posting…" card in the feed; other pages get the thin bar. */}

      {/* Full-screen profile picture viewer (tap any avatar) */}
      <AvatarViewerHost
        onViewProfile={uid => handleNavigate('profile', uid)}
        onSendMessage={target => handleOpenDm({ id: target.userId, name: target.name, avatar: target.avatar || '' } as User)}
      />

      {messengerPromptOpen && <OpenMessengerPrompt onClose={() => setMessengerPromptOpen(false)} onStay={() => { setMessengerPromptOpen(false); handleNavigate('messages'); }} />}

      {/* Shared WebRTC Video / Audio Call Screen */}
      <CallScreen />

      {askEchatOpen && user && <AskEchatChat onClose={() => setAskEchatOpen(false)} />}

      {/* Go Live Studio Modal */}
      {isGoLiveOpen && <GoLiveModal
          isOpen
          onClose={closeGoLive}
          onStreamStarted={(stream) => {
            setCurrentLiveStream(stream);
          }}
          onStreamEnded={() => {
            setCurrentLiveStream(null);
          }}
        />}

      {/* Live Stream Audience Viewer Modal */}
      {activeViewerStream && (
        <LiveViewerModal
          stream={activeViewerStream}
          onClose={() => {
            setActiveViewerStream(null);
            if (window.location.pathname.startsWith('/live/')) {
              window.history.replaceState({ echatApp: true, tab: 'feed' }, '', '/home');
              window.dispatchEvent(new Event('echat:navigate'));
            }
          }}
        />
      )}
    </div>
    </Suspense>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <SocketProvider>
        <ChatSettingsSync />
        <TwoStepGate />
        <AppLockGate />
        <PinRequestHost />
        <ContentShield />
        <EmailReminder />
        <MainApp />
      </SocketProvider>
    </AuthProvider>
  );
}
