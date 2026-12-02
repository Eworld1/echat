import React, { useEffect, useState } from 'react';
import { Eye, Heart, MessageCircle, Users, FileText, Loader2 } from 'lucide-react';
import { api } from '../services/api';
import type { Post } from '../types';
import { ReelsViewer } from '../components/ReelsViewer';
import { ReelThumbnail } from '../components/ReelThumbnail';
import { CreatePostModal } from '../components/CreatePostModal';
import { LiveAnalyticsTable } from '../components/live/LiveReplay';
import { useAuth } from '../context/AuthContext';
import { friendlyError } from '../services/friendlyError';

const shortDate = (value?: string) => {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : value || '';
};

type DashboardData = { stats: { views: number; likes: number; comments: number; followers: number; posts: number }; viewsByDay: { date: string; views: number }[]; posts: Post[]; reels?: Post[] };

export const Dashboard: React.FC = () => {
  const { user } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [period, setPeriod] = useState<7 | 30>(7);
  const [contentTab, setContentTab] = useState<'posts' | 'reels'>('posts');
  const [selectedReelId, setSelectedReelId] = useState<string | null>(null);
  const [isCreateReelOpen, setIsCreateReelOpen] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true;
    const refresh = () => api.getDashboard().then(value => { if (mounted) setData(value); }).catch(err => { if (mounted) setError(friendlyError(err, 'Could not load dashboard')); });
    void refresh();
    return () => { mounted = false; };
  }, []);
  const days = data?.viewsByDay.slice(-period) || [];
  const maxViews = Math.max(1, ...days.map(day => day.views));
  const cards = [
    { label: 'Post views', value: data?.stats.views ?? 0, Icon: Eye },
    { label: 'Likes', value: data?.stats.likes ?? 0, Icon: Heart },
    { label: 'Comments', value: data?.stats.comments ?? 0, Icon: MessageCircle },
    { label: 'Followers', value: data?.stats.followers ?? 0, Icon: Users },
    { label: 'Posts', value: data?.stats.posts ?? 0, Icon: FileText }
  ];
  const selectedReel = data?.reels?.find(reel => reel.id === selectedReelId) || null;
  const updateReel = (updated: Post) => setData(current => current ? { ...current, reels: current.reels?.map(reel => reel.id === updated.id ? updated : reel) } : current);
  return <section className="ec-human mx-auto w-full max-w-[940px] space-y-3 pb-16">
    <header className="rounded-lg border border-[#DADDE1] bg-white px-4 py-3"><h1 className="text-2xl font-bold text-[#1A1A1A]">Creator dashboard</h1><p className="text-[13px] text-[#65676B]">How your posts and Reels are doing.</p></header>
    {error && <div className="rounded-lg border border-[#DADDE1] bg-white p-4 text-center text-sm text-[#1A1A1A]"><p>Could not load your dashboard. Check your connection and try again.</p><button type="button" onClick={() => { setError(''); api.getDashboard().then(setData).catch(err => setError(friendlyError(err, 'Could not load dashboard'))); }} className="mt-3 rounded-md bg-[#E4E6EB] px-4 py-2 text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">Try again</button></div>}
    {!data && !error && <div className="flex justify-center py-10 text-[#65676B]"><Loader2 className="animate-spin" size={24} /></div>}
    {data && <>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-5">{cards.map(({ label, value, Icon }) => <article key={label} className="rounded-lg border border-[#DADDE1] bg-white p-3 last:col-span-2 md:last:col-span-1"><div className="flex items-center gap-1.5 text-[#65676B]"><Icon size={15} /><span className="text-[13px]">{label}</span></div><p className="mt-1 text-2xl font-bold text-[#1A1A1A]">{value.toLocaleString()}</p></article>)}</div>
    <article className="rounded-lg border border-[#DADDE1] bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-[17px] font-bold text-[#1A1A1A]">Post views</h2><p className="text-[13px] text-[#65676B]">Views each day</p></div><div className="flex gap-1.5">{([7, 30] as const).map(value => <button key={value} type="button" onClick={() => setPeriod(value)} aria-pressed={period === value} className={`rounded-full px-3 py-1.5 text-[13px] font-semibold ${period === value ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-[#1A1A1A] hover:bg-[#E4E6EB]'}`}>Last {value} days</button>)}</div></div>
      <div className="mt-4 flex h-40 items-end gap-1 border-b border-[#DADDE1] pb-px">{days.map(day => <div key={day.date} title={`${shortDate(day.date)}: ${day.views} views`} className="flex h-full min-w-0 flex-1 flex-col justify-end"><div className="w-full rounded-t-sm bg-[#0B5C3F] hover:bg-[#094A33]" style={{ height: `${Math.max(day.views ? 5 : 1, day.views / maxViews * 100)}%` }} /></div>)}</div>
      <div className="mt-1.5 flex justify-between text-[11px] text-[#65676B]"><span>{shortDate(days[0]?.date)}</span><span>{shortDate(days.at(-1)?.date)}</span></div>
    </article>
    <article className="overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E4E6EB] px-4 py-3"><h2 className="text-[17px] font-bold text-[#1A1A1A]">Your content</h2><div className="ml-auto flex gap-1.5">{(['posts', 'reels'] as const).map(tab => <button key={tab} type="button" onClick={() => setContentTab(tab)} aria-pressed={contentTab === tab} className={`rounded-full px-3 py-1.5 text-[13px] font-semibold ${contentTab === tab ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#F0F2F5] text-[#1A1A1A] hover:bg-[#E4E6EB]'}`}>{tab === 'posts' ? 'Posts' : 'Reels'} · {tab === 'posts' ? data.posts.length : data.reels?.length || 0}</button>)}</div></div>
      {contentTab === 'posts' ? <div className="divide-y divide-[#E4E6EB]">{data.posts.map((post, index) => <PostRow key={post.id} post={post} top={index === 0 && (post.viewsCount || 0) > 0} />)}{!data.posts.length && <p className="p-8 text-center text-sm text-[#65676B]">When you post, each post and its views, likes and comments show here.</p>}</div> : <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-3">{data.reels?.map(reel => <ReelThumbnail key={reel.id} post={reel} onClick={() => setSelectedReelId(reel.id)} />)}{!data.reels?.length && <div className="col-span-full p-8 text-center"><p className="text-sm text-[#65676B]">No Reels yet</p><button type="button" onClick={() => setIsCreateReelOpen(true)} className="mt-3 min-h-10 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white hover:bg-[#094A33]">Create reel</button></div>}</div>}
    </article>
    </>}
    {user && <LiveAnalyticsTable host={{ id: user.id, name: user.name, avatar: user.avatar || '', friends: user.friends || [] }} />}
    {isCreateReelOpen && <CreatePostModal isOpen onClose={() => setIsCreateReelOpen(false)} onPostCreated={() => { void api.getDashboard().then(setData).catch(() => {}); }} forcePublic videoOnly title="Create a public Reel" />}
    {selectedReel && data?.reels && <ReelsViewer posts={data.reels} initialPostId={selectedReel.id} onClose={() => setSelectedReelId(null)} onPostUpdated={updateReel} onPostDeleted={() => { setSelectedReelId(null); void api.getDashboard().then(setData).catch(() => {}); }} onViewProfile={() => {}} />}
  </section>;
};

const PostRow: React.FC<{ post: Post; top: boolean }> = ({ post, top }) => <div className="flex items-center gap-3 px-4 py-3">
  {post.mediaUrl ? <img src={post.mediaUrl} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" /> : <div className="grid h-14 w-14 shrink-0 place-items-center rounded-md bg-[#F0F2F5]"><FileText size={20} className="text-[#65676B]" /></div>}
  <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2">{top && <span className="rounded-full bg-[#E7F1EC] px-2 py-0.5 text-[11px] font-semibold text-[#0B5C3F]">Most viewed</span>}<span className="text-xs text-[#65676B]">{new Date(post.createdAt).toLocaleDateString()}</span></div><p className="mt-0.5 truncate text-sm text-[#1A1A1A]">{post.content || 'Photo or video post'}</p></div>
  <div className="hidden shrink-0 grid-cols-3 gap-4 text-center sm:grid"><Metric icon={<Eye size={14} />} value={post.viewsCount || 0} label="Views" /><Metric icon={<Heart size={14} />} value={post.reactions.length} label="Likes" /><Metric icon={<MessageCircle size={14} />} value={post.comments.length} label="Comments" /></div>
  <div className="shrink-0 text-right text-sm font-semibold text-[#1A1A1A] sm:hidden">{post.viewsCount || 0}<span className="block text-[11px] font-normal text-[#65676B]">views</span></div>
</div>;

const Metric: React.FC<{ icon: React.ReactNode; value: number; label: string }> = ({ icon, value, label }) => <div className="min-w-14"><div className="flex items-center justify-center gap-1 text-sm text-[#1A1A1A]">{icon}<span>{value}</span></div><span className="text-[11px] text-[#65676B]">{label}</span></div>;
