import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Clock, Copy, RefreshCw, Share2, Shield, UserCheck, Users } from 'lucide-react';
import { api } from '../../services/api';
import { blockLiveViewer, timeoutLiveUser } from '../../services/liveDiscovery';
import { friendlyError } from '../../services/friendlyError';
import type { LivePeople, LiveStats } from '../../types';
import { UserAvatar } from '../UserAvatar';

/**
 * Host control panel pieces for Live Studio (main Echat only): the live's real numbers, who is watching,
 * who is banned or timed out, and the live's title / description / share link. Every number comes from
 * the server (GET /api/live/stats); nothing here is estimated.
 */

const compact = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(n);
/** 0 → "0s", 75 000 → "1m 15s", 5 400 000 → "1h 30m". */
export const watchText = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
};
const sinceText = (at: number, now: number) => { const m = Math.max(0, Math.floor((now - at) / 60_000)); return m < 1 ? 'just joined' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };

/** The live's numbers, refreshed every `everyMs` while `enabled` (the server counts them). */
export function useLiveStats(streamId: string, enabled: boolean, everyMs = 30_000) {
  const [stats, setStats] = useState<LiveStats | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    if (!streamId) return;
    void api.liveStats(streamId).then(result => { setStats(result.stats); setError(''); }).catch(err => setError(friendlyError(err, 'Could not load the live numbers')));
  }, [streamId]);
  useEffect(() => {
    if (!enabled || !streamId) return;
    load();
    if (!everyMs) return;
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') load(); }, everyMs);
    return () => window.clearInterval(timer);
  }, [enabled, streamId, everyMs, load]);
  return { stats, error, reload: load };
}

/** Tiles with the real numbers. `live` adds "now" wording; ended lives show the final numbers. */
export const LiveStatsGrid: React.FC<{ stats: LiveStats | null; error?: string; live?: boolean; wide?: boolean; extra?: Array<[string, string]> }> = ({ stats, error, live, wide, extra = [] }) => {
  if (!stats) return <p className="rounded-lg border border-[#DADDE1] bg-white p-3 text-sm text-[#65676B]" role="status">{error || 'Counting…'}</p>;
  const tiles: Array<[string, string, string]> = [
    ['Total views', compact(stats.totalViews), 'Different people who watched'],
    ['Peak viewers', compact(stats.peakViewers), 'Most watching at the same time'],
    ['Watch time', stats.watchMs === null ? 'Not recorded' : watchText(stats.watchMs), stats.watchMs === null ? 'This live started before watch time was recorded' : 'All viewers together'],
    ['Average watch time', stats.avgWatchMs === null ? 'Not recorded' : watchText(stats.avgWatchMs), 'Per viewer'],
    ['Comments', compact(stats.comments), stats.heldComments ? `${stats.heldComments} held by your blocked words` : 'Chat messages'],
    ['Reactions', compact(stats.reactions), 'Hearts and emoji taps'],
    ['Likes', compact(stats.likes), ''],
    ['Shares', compact(stats.shares), 'Viewers who shared'],
    ['New followers', stats.newFollowers === null ? 'Not available' : compact(stats.newFollowers), stats.newFollowers === null ? 'Could not be counted right now' : 'Followed during the live'],
    ...extra.map(([label, value]) => [label, value, ''] as [string, string, string])
  ];
  const interactions = stats.comments + stats.likes + stats.shares;
  return (
    <div data-testid="live-stats">
      <div className={`grid grid-cols-2 gap-3 ${wide ? 'sm:grid-cols-3' : ''}`}>
        {tiles.map(([label, value, hint]) => (
          <div key={label} className="rounded-lg border border-[#DADDE1] bg-white p-3" data-testid="live-stat" data-label={label}>
            <p className="text-xs text-[#65676B]">{label}</p>
            <p className="mt-0.5 text-xl font-bold text-[#1A1A1A]" data-testid="live-stat-value">{value}</p>
            {hint && <p className="mt-0.5 text-[11px] leading-tight text-[#8A8D91]">{hint}</p>}
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-[#65676B]">
        Engagement: {compact(interactions)} {interactions === 1 ? 'comment, like or share' : 'comments, likes and shares'} from {compact(stats.totalViews)} {stats.totalViews === 1 ? 'viewer' : 'viewers'}.
        {live ? ` Updated ${new Date(stats.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}.` : ''}
      </p>
    </div>
  );
};

/* ------------------------------------------------------------------------- people */
type PeopleTab = 'watching' | 'banned' | 'timedOut';

export const LivePeopleCard: React.FC<{
  streamId: string;
  hostId: string;
  cohosts: string[];
  onMessage: (text: string) => void;
}> = ({ streamId, hostId, cohosts, onMessage }) => {
  const [tab, setTab] = useState<PeopleTab>('watching');
  const [people, setPeople] = useState<LivePeople | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [openId, setOpenId] = useState('');
  const [now, setNow] = useState(Date.now());
  const load = useCallback(() => {
    void api.liveStats(streamId, true).then(result => { setPeople(result.people || null); setError(''); setNow(Date.now()); })
      .catch(err => setError(friendlyError(err, 'Could not load the people list')));
  }, [streamId]);
  useEffect(() => {
    load();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const run = async (key: string, done: string, work: () => Promise<unknown>) => {
    setBusy(key); setOpenId('');
    try { await work(); onMessage(done); load(); }
    catch (err) { onMessage(friendlyError(err, 'Could not do that')); }
    finally { setBusy(''); }
  };
  const lists: Array<[PeopleTab, string, number]> = [
    ['watching', 'Watching', people?.watching.length || 0],
    ['banned', 'Banned', people?.banned.length || 0],
    ['timedOut', 'Timed out', people?.timedOut.length || 0]
  ];
  const btn = 'flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold disabled:opacity-50';

  return (
    <section className="rounded-lg border border-[#DADDE1] bg-white p-4" aria-label="People" data-testid="live-people">
      <header className="mb-3 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[#1A1A1A]"><Users size={15} />People</h3>
        <button type="button" onClick={load} aria-label="Refresh people" className="grid h-8 w-8 place-items-center rounded-full hover:bg-[#F0F2F5]"><RefreshCw size={14} /></button>
      </header>
      <div className="flex gap-1.5" role="tablist" aria-label="People lists">
        {lists.map(([id, label, count]) => <button key={id} type="button" role="tab" aria-selected={tab === id} data-testid={`people-tab-${id}`} onClick={() => setTab(id)} className={`h-8 rounded-full px-3 text-xs font-semibold ${tab === id ? 'bg-[#0B5C3F] text-white' : 'bg-[#F0F2F5] text-[#1A1A1A]'}`}>{label} {people ? count : ''}</button>)}
      </div>
      {error && <p className="mt-2 text-xs text-[#B3261E]">{error}</p>}
      {!people ? <p className="mt-3 text-sm text-[#65676B]">Loading…</p> : <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto" data-testid={`people-list-${tab}`}>
        {tab === 'watching' && (people.watching.length === 0 ? <li className="py-3 text-sm text-[#65676B]">Nobody is watching right now.</li> : people.watching.map(person => {
          const isMod = cohosts.includes(person.uid);
          return (
            <li key={person.uid} className="rounded-md" data-testid="people-row">
              <button type="button" onClick={() => setOpenId(id => id === person.uid ? '' : person.uid)} aria-expanded={openId === person.uid} className="flex w-full items-center gap-2 rounded-md p-1.5 text-left text-sm hover:bg-[#F0F2F5]">
                <UserAvatar name={person.name} size={28} />
                <span className="min-w-0 flex-1 truncate font-semibold">{person.name}{isMod && <span className="ml-1.5 text-xs font-normal text-[#65676B]">Moderator</span>}</span>
                <span className="shrink-0 text-xs text-[#65676B]">{sinceText(person.joinedAt, now)}</span>
              </button>
              {openId === person.uid && <div className="flex flex-wrap gap-1.5 px-1.5 pb-2">
                <button type="button" disabled={Boolean(busy)} className={btn} onClick={() => void run(person.uid, isMod ? 'Moderator removed' : `${person.name} is now a moderator`, () => api.liveRoomAction(streamId, isMod ? 'cohost-remove' : 'cohost-add', { userId: person.uid }))}><Shield size={13} />{isMod ? 'Remove moderator' : 'Make moderator'}</button>
                <button type="button" disabled={Boolean(busy)} className={btn} onClick={() => void run(person.uid, `${person.name} can't chat for 5 minutes`, () => timeoutLiveUser(streamId, hostId, person.uid, 5))}><Clock size={13} />Timeout 5 min</button>
                <button type="button" disabled={Boolean(busy)} className={`${btn} text-[#B3261E]`} onClick={() => void run(person.uid, `${person.name} is banned`, () => blockLiveViewer(streamId, person.uid))}><Ban size={13} />Ban</button>
              </div>}
            </li>
          );
        }))}
        {tab === 'banned' && (people.banned.length === 0 ? <li className="py-3 text-sm text-[#65676B]">Nobody is banned from your lives.</li> : people.banned.map(person => (
          <li key={person.uid} className="flex items-center gap-2 p-1.5 text-sm" data-testid="people-row">
            <UserAvatar name={person.name} size={28} />
            <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{person.name}</span>{person.at > 0 && <span className="text-xs text-[#65676B]">Banned {new Date(person.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>}</span>
            <button type="button" disabled={busy === person.uid} className={btn} onClick={() => void run(person.uid, `${person.name} can comment again`, () => api.liveRoomAction(streamId, 'unban', { userId: person.uid }))}><UserCheck size={13} />Unban</button>
          </li>
        )))}
        {tab === 'timedOut' && (people.timedOut.length === 0 ? <li className="py-3 text-sm text-[#65676B]">Nobody is timed out.</li> : people.timedOut.map(person => (
          <li key={person.uid} className="flex items-center gap-2 p-1.5 text-sm" data-testid="people-row">
            <UserAvatar name={person.name} size={28} />
            <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{person.name}</span><span className="text-xs text-[#65676B]">Until {new Date(person.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></span>
            <button type="button" disabled={busy === person.uid} className={btn} onClick={() => void run(person.uid, `${person.name} can chat again`, () => api.liveRoomAction(streamId, 'timeout-clear', { userId: person.uid }))}><Clock size={13} />End timeout</button>
          </li>
        )))}
      </ul>}
      <p className="mt-2 text-[11px] text-[#8A8D91]">Banned people cannot comment on any of your lives. Shows up to 100 people per list.</p>
    </section>
  );
};

/* ------------------------------------------------------------------------ details + share */
export const LiveDetailsCard: React.FC<{
  streamId: string;
  hostId: string;
  title: string;
  description: string;
  onMessage: (text: string) => void;
}> = ({ streamId, hostId, title, description, onMessage }) => {
  const [draftTitle, setDraftTitle] = useState(title);
  const [draftDescription, setDraftDescription] = useState(description);
  const [saving, setSaving] = useState(false);
  // Follow the saved values (another device, or after saving) unless the host is typing something different.
  useEffect(() => { setDraftTitle(title); }, [title]);
  useEffect(() => { setDraftDescription(description); }, [description]);
  const changed = draftTitle.trim() !== title || draftDescription.trim() !== description;
  const link = `${window.location.origin}/live/${encodeURIComponent(hostId)}`;
  const save = async () => {
    setSaving(true);
    try { await api.liveRoomAction(streamId, 'details', { title: draftTitle, description: draftDescription }); onMessage('Live details saved'); }
    catch (error) { onMessage(friendlyError(error, 'Could not save the live details')); }
    finally { setSaving(false); }
  };
  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: title || 'Live on Echat', url: link });
      else { await navigator.clipboard.writeText(link); onMessage('Link copied'); }
    } catch { /* share sheet closed */ }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(link); onMessage('Link copied'); } catch { onMessage('Could not copy. Hold the link to copy it.'); } };
  return (
    <section className="rounded-lg border border-[#DADDE1] bg-white p-4" aria-label="Live details" data-testid="live-details">
      <h3 className="mb-3 text-sm font-semibold text-[#1A1A1A]">Live details</h3>
      <form onSubmit={event => { event.preventDefault(); if (changed && draftTitle.trim()) void save(); }} className="space-y-2">
        <label className="block text-xs text-[#65676B]">Title
          <input value={draftTitle} onChange={event => setDraftTitle(event.target.value.slice(0, 120))} aria-label="Live title" data-testid="live-details-title" className="mt-1 h-10 w-full rounded-md bg-[#F0F2F5] px-3 text-sm text-[#1A1A1A] outline-none" />
        </label>
        <label className="block text-xs text-[#65676B]">Description
          <textarea value={draftDescription} onChange={event => setDraftDescription(event.target.value.slice(0, 2000))} rows={3} aria-label="Live description" className="mt-1 w-full resize-none rounded-md bg-[#F0F2F5] px-3 py-2 text-sm text-[#1A1A1A] outline-none" />
        </label>
        <button type="submit" disabled={saving || !changed || !draftTitle.trim()} data-testid="live-details-save" className="h-9 rounded-md bg-[#0B5C3F] px-4 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
      </form>
      <div className="mt-4 border-t border-[#E4E6EB] pt-3">
        <p className="text-sm">Share your live</p>
        <p className="mt-0.5 truncate text-xs text-[#65676B]" data-testid="live-share-link">{link}</p>
        <div className="mt-2 flex gap-2">
          <button type="button" onClick={() => void share()} className="flex h-9 items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold"><Share2 size={14} />Share</button>
          <button type="button" onClick={() => void copy()} className="flex h-9 items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold"><Copy size={14} />Copy link</button>
        </div>
      </div>
    </section>
  );
};
