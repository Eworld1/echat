import React, { useEffect, useState } from 'react';
import { MessageCircle, Radio, ShoppingBag, Users } from 'lucide-react';
import { collection, getCountFromServer, query, where } from 'firebase/firestore';
import { db } from '../services/firebase';
import { useUnreadCounts } from '../services/unread';
import { useAuth } from '../context/AuthContext';

const HEADER_COUNTS_TTL_MS = 5 * 60 * 1000;
const headerCountsCache = new Map<string, { at: number; value: Promise<{ streams: number; listings: number; sold: number }> }>();
/** My Lives / listings / sold counts (aggregation queries: 1 read per 1,000 docs), cached 5 minutes. */
function headerCounts(uid: string) {
  const cached = headerCountsCache.get(uid);
  if (cached && Date.now() - cached.at < HEADER_COUNTS_TTL_MS) return cached.value;
  const count = (...parts: Parameters<typeof where>[]) => (name: string) =>
    getCountFromServer(query(collection(db, name), ...parts.map(part => where(...part)))).then(result => result.data().count).catch(() => 0);
  const value = Promise.all([
    count(['hostId', '==', uid])('liveStreams'),
    count(['sellerId', '==', uid])('echat_v2_market_listings'),
    count(['sellerId', '==', uid], ['status', '==', 'sold'])('echat_v2_market_listings')
  ]).then(([streams, listings, sold]) => ({ streams, listings, sold }));
  headerCountsCache.set(uid, { at: Date.now(), value });
  return value;
}

type Target = 'profile' | 'live' | 'messages' | 'marketplace';

interface Props {
  onGoLive: () => void;
  onOpen: (target: Target) => void;
}

interface Stat {
  key: Target;
  label: string;
  value: number | null;
  /** Second line; hidden when empty (e.g. the number is 0). */
  sub?: string;
  icon: React.ReactNode;
}

const greeting = () => {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
};

/** Top of the home feed: greeting, today's date, Go Live and four small counters. */
export const DashboardHeader: React.FC<Props> = ({ onGoLive, onOpen }) => {
  const { user } = useAuth();
  const uid = user?.id || '';
  const [streams, setStreams] = useState<number | null>(null);
  // Same live counter as the Messages badge, so the two can never disagree.
  const unread = useUnreadCounts(uid || null);
  const [sales, setSales] = useState<{ sold: number; active: number } | null>(null);

  useEffect(() => {
    if (!uid) return;
    let active = true;
    // Firestore stats: cheap count queries, cached for 5 minutes so reopening the feed costs nothing.
    void headerCounts(uid).then(counts => {
      if (!active) return;
      setStreams(counts.streams);
      setSales({ sold: counts.sold, active: Math.max(0, counts.listings - counts.sold) });
    });
    return () => { active = false; };
  }, [uid]);

  if (!user) return null;
  const firstName = (user.name || '').trim().split(/\s+/)[0] || 'friend';
  const today = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const friendCount = user.friends?.length || 0;
  const stats: Stat[] = [
    { key: 'profile', label: 'My Followers', value: friendCount, sub: friendCount ? (friendCount === 1 ? 'friend' : 'friends') : undefined, icon: <Users size={18} /> },
    { key: 'live', label: 'My Streams', value: streams, sub: streams ? 'times you went live' : undefined, icon: <Radio size={18} /> },
    { key: 'messages', label: 'My Messages', value: unread.messages, sub: unread.messages ? 'unread' : undefined, icon: <MessageCircle size={18} /> },
    { key: 'marketplace', label: 'Sales', value: sales?.sold ?? null, sub: sales && (sales.sold || sales.active) ? `sold · ${sales.active} active` : undefined, icon: <ShoppingBag size={18} /> }
  ];

  return (
    <section aria-label="Your dashboard" className="rounded-lg border border-[#DADDE1] bg-white dark:border-white/10 dark:bg-[#242526]">
      <div className="flex items-center justify-between gap-3 px-3 pt-3">
        <div className="min-w-0">
          <h1 className="truncate text-[17px] font-semibold text-[#1A1A1A] dark:text-white">{greeting()}, {firstName}</h1>
          <p className="text-xs text-[#65676B] dark:text-slate-400">{today}</p>
        </div>
        <button type="button" onClick={onGoLive} className="flex min-h-9 shrink-0 items-center gap-2 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold text-[#1A1A1A] transition-colors hover:bg-[#D8DADF] dark:bg-white/10 dark:text-white">
          <span className="h-2 w-2 rounded-full bg-[#E41E3F]" aria-hidden="true" />Go Live
        </button>
      </div>
      <div className="mt-2 grid grid-cols-4 border-t border-[#DADDE1] dark:border-white/10">
        {stats.map(stat => (
          <button key={stat.key} type="button" onClick={() => onOpen(stat.key)} title={stat.sub ? `${stat.label}: ${stat.value ?? ''} ${stat.sub}` : stat.label}
            className="flex min-w-0 flex-col items-center gap-0.5 px-1 py-2.5 text-center transition-colors hover:bg-[#F0F2F5] dark:hover:bg-white/5">
            <span className="text-[#65676B] dark:text-slate-400">{stat.icon}</span>
            <span className="text-base font-semibold leading-tight text-[#1A1A1A] dark:text-white">
              {stat.value === null ? <span className="inline-block h-4 w-6 animate-pulse rounded bg-[#E4E6EB] align-middle dark:bg-white/10" /> : stat.value.toLocaleString()}
            </span>
            <span className="w-full truncate text-[11px] text-[#65676B] dark:text-slate-400">{stat.label.replace(/^My /, '')}</span>
          </button>
        ))}
      </div>
    </section>
  );
};
