import { shareableAvatar } from '../../services/myPrivacy';
import React, { useEffect, useRef, useState } from 'react';
import { collection, doc, getDocs, onSnapshot, query, where } from 'firebase/firestore';
import { BarChart3, Download, Film, Play, Radio, Trash2, X } from 'lucide-react';
import { db, liveDb } from '../../services/firebase';
import { api } from '../../services/api';
import { cloudinaryVideoPoster } from '../../services/upload';
import { createReel, DEFAULT_EDIT, MAX_REEL_SECONDS } from '../../services/reels/reelsStore';
import { formatLeones } from '../../config/liveMoney';
import type { LiveRecord, LiveReplay, User } from '../../types';
import { LiveConfirm } from './LiveConfirm';
import { UserAvatar } from '../UserAvatar';
import { friendlyError } from '../../services/friendlyError';
import { LiveStatsGrid, useLiveStats, watchText } from './LiveHostPanel';

const durationText = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const compact = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : String(n);
/** Cloudinary download link (saves the file instead of playing it). */
const downloadUrl = (url: string) => url.replace('/video/upload/', '/video/upload/fl_attachment/');
export const replayThumb = (live: Pick<LiveRecord, 'thumbnailUrl' | 'replay'>) => live.replay?.thumbnailUrl || live.thumbnailUrl || cloudinaryVideoPoster(live.replay?.pieces?.[0]?.url || '');

export function useLiveRecord(streamId: string): LiveRecord | null {
  const [live, setLive] = useState<LiveRecord | null>(null);
  useEffect(() => {
    if (!streamId) { setLive(null); return; }
    return onSnapshot(doc(liveDb, 'liveStreams', streamId), snapshot => setLive(snapshot.exists() ? { ...(snapshot.data() as Omit<LiveRecord, 'id'>), id: snapshot.id } : null), () => {});
  }, [streamId]);
  return live;
}

/* --------------------------------------------------- replay player */
/** Plays the 3-minute pieces one after another, like one video. */
export const ReplayPlayer: React.FC<{ live: LiveRecord; onClose: () => void }> = ({ live, onClose }) => {
  const pieces = live.replay?.pieces || [];
  const [index, setIndex] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const counted = useRef(false);
  useEffect(() => {
    if (counted.current) return;
    counted.current = true;
    void api.liveRoomAction(live.id, 'replay-view').catch(() => {});
  }, [live.id]);
  useEffect(() => { const el = videoRef.current; if (el && index > 0) void el.play().catch(() => {}); }, [index]);
  const before = pieces.slice(0, index).reduce((sum, piece) => sum + piece.durationMs, 0);
  return (
    <div className="fixed inset-0 z-[10003] flex flex-col bg-black text-white" role="dialog" aria-label="Live replay">
      <header className="flex items-center gap-3 p-3">
        <UserAvatar src={live.hostAvatar} name={live.hostName || 'Host'} size={36} />
        <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{live.title}</p><p className="truncate text-xs text-white/70">{live.hostName ? `${live.hostName} · ` : ''}Live replay · {durationText(live.replay?.durationMs || 0)}{pieces.length > 1 ? ` · Part ${index + 1} of ${pieces.length}` : ''}</p></div>
        <button type="button" onClick={onClose} aria-label="Close replay" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white/10"><X size={20} /></button>
      </header>
      {/* What happened in the live (the server's final numbers when it has them) and its description. */}
      <div className="px-3 pb-2 text-xs text-white/70" data-testid="replay-info">
        <p>
          {live.startedAt ? `Live on ${new Date(live.startedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}` : 'Past live'}
          {` · ${compact(Number(live.stats?.totalViews ?? live.totalViews ?? 0))} watched live · ${compact(Number(live.replay?.views || 0))} replay views`}
          {live.stats ? ` · peak ${compact(live.stats.peakViewers)} · ${compact(live.stats.comments)} comments` : ''}
        </p>
        {live.description && <p className="mt-1 line-clamp-3 whitespace-pre-line text-white/80">{live.description}</p>}
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {pieces.length ? <video ref={videoRef} key={pieces[index].url} src={pieces[index].url} poster={index === 0 ? replayThumb(live) : undefined} controls autoPlay playsInline className="max-h-full w-full max-w-5xl bg-black" onEnded={() => setIndex(value => value + 1 < pieces.length ? value + 1 : value)} />
          : <p className="text-sm text-white/70">This replay is not available.</p>}
      </div>
      {pieces.length > 1 && <div className="flex gap-1.5 overflow-x-auto p-3" aria-label="Replay parts">
        {pieces.map((piece, i) => <button key={piece.url} type="button" onClick={() => setIndex(i)} aria-pressed={i === index} className={`h-9 shrink-0 rounded-md px-3 text-xs font-semibold ${i === index ? 'bg-white text-[#1A1A1A]' : 'bg-white/10'}`}>{durationText(pieces.slice(0, i).reduce((sum, p) => sum + p.durationMs, 0))}</button>)}
      </div>}
      <p className="sr-only">Playing from {durationText(before)}</p>
    </div>
  );
};

/* ---------------------------------------------------- after the live */
export interface ReplayProgress { phase: 'idle' | 'saving' | 'done' | 'failed' | 'unavailable'; percent: number; message?: string }

export const LiveEndSummary: React.FC<{
  streamId: string;
  host: Pick<User, 'id' | 'name' | 'avatar' | 'friends'>;
  progress?: ReplayProgress;
  fallback?: { durationSec: number; comments: number; newFollowers: number };
  onRetryUpload?: () => void;
  onClose: () => void;
  onMessage: (text: string) => void;
  /** Analytics page: an older live, opened from the table. */
  archived?: boolean;
}> = ({ streamId, host, progress, fallback, onRetryUpload, onClose, onMessage, archived }) => {
  const live = useLiveRecord(streamId);
  const [playing, setPlaying] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const replay: LiveReplay | undefined = live?.replay;
  const saving = progress?.phase === 'saving';
  // The server's final numbers (saved when the live ended; counted on request for lives before that existed).
  const counted = useLiveStats(streamId, Boolean(live) && live?.isActive !== true && !live?.stats, 0);
  const finalStats = live?.stats || counted.stats;
  const durationSec = finalStats?.durationSec || live?.summary?.durationSec || fallback?.durationSec || (live?.endedAt && live.startedAt ? Math.round((live.endedAt - live.startedAt) / 1000) : 0);
  const stats: Array<[string, string]> = [
    ['Total views', compact(Number(live?.totalViews || 0))],
    ['Peak viewers', compact(Number(live?.peakViewers || 0))],
    ['Duration', durationText(durationSec * 1000)],
    ['New followers', compact(Number(live?.summary?.newFollowers ?? fallback?.newFollowers ?? 0))],
    ['Total earnings', formatLeones(Number(live?.room?.earnings || 0))],
    ['Chat messages', compact(Number(live?.summary?.comments ?? fallback?.comments ?? 0))]
  ];
  // While the replay uploads, closing the tab would lose it: ask the browser to warn.
  useEffect(() => {
    if (!saving) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saving]);

  const deleteReplay = async () => {
    setBusy(true);
    try { await api.liveRoomAction(streamId, 'replay-delete'); onMessage('Replay deleted'); }
    catch (error) { onMessage(friendlyError(error, 'Could not delete the replay')); }
    finally { setBusy(false); setConfirmDelete(false); }
  };
  const shareAsReel = async () => {
    const first = replay?.pieces?.[0];
    if (!first) return;
    setBusy(true);
    try {
      const seconds = Math.min(MAX_REEL_SECONDS, Math.max(1, Math.round(first.durationMs / 1000)));
      await createReel({
        ...DEFAULT_EDIT, trimStart: 0, trimEnd: seconds,
        mediaType: 'video', mediaUrl: first.url, coverUrl: replayThumb(live!),
        caption: `From my live: ${live?.title || ''}`.slice(0, 2200), hashtags: ['live'], location: '',
        taggedUserIds: [], taggedNames: [], audience: 'public', allowedViewers: Array.from(new Set([host.id, ...(host.friends || [])])).slice(0, 2000),
        duration: seconds, creatorId: host.id, creatorName: host.name, creatorAvatar: shareableAvatar(host.avatar), isStoryAlso: false, duetOf: null, remixOf: ''
      });
      onMessage(`Shared to Reels (first ${seconds} seconds)`);
    } catch (error) { onMessage(friendlyError(error, 'Could not share to Reels')); }
    finally { setBusy(false); }
  };
  const close = () => { if (saving) { onMessage('Please wait — your replay is still saving.'); return; } onClose(); };

  return (
    <div className="ec-human fixed inset-0 z-[10002] overflow-y-auto bg-[#F0F2F5] text-[#1A1A1A]" role="dialog" aria-label="Live summary">
      <div className="mx-auto max-w-2xl p-4 sm:py-8">
        <header className="flex items-start gap-3">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-white"><Radio size={22} className="text-[#E41E3F]" /></span>
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-bold">{archived ? 'Live analytics' : 'Live Ended'}</h2>
            <p className="truncate text-sm text-[#65676B]">{live?.title || 'Your live'}{live?.startedAt ? ` · ${new Date(live.startedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}</p>
          </div>
          <button type="button" onClick={close} aria-label="Close summary" className="grid h-10 w-10 place-items-center rounded-full hover:bg-white"><X size={20} /></button>
        </header>

        {finalStats ? <section className="mt-4" aria-label="Live results">
          <LiveStatsGrid stats={finalStats} wide extra={[['Duration', durationText(durationSec * 1000)], ['Total earnings', formatLeones(Number(live?.room?.earnings || 0))]]} />
        </section>
        : <section className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Live results">
          {stats.map(([label, value]) => <div key={label} className="rounded-lg border border-[#DADDE1] bg-white p-3"><p className="text-xs text-[#65676B]">{label}</p><p className="mt-0.5 text-xl font-bold">{value}</p></div>)}
        </section>}

        <section className="mt-4 rounded-lg border border-[#DADDE1] bg-white p-4" aria-label="Replay">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Film size={16} />Replay</h3>
          {saving ? <div className="mt-3" role="status">
            <p className="text-sm font-semibold">Saving your replay… Please keep Echat open — {progress!.percent}% uploaded</p>
            <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-[#F0F2F5]"><div className="h-full rounded-full bg-[#0B5C3F] transition-all" style={{ width: `${progress!.percent}%` }} /></div>
            {progress!.message && <p className="mt-1.5 text-xs text-[#65676B]">{progress!.message}</p>}
          </div>
          : progress?.phase === 'failed' ? <div className="mt-3 rounded-lg bg-[#FFF4E5] p-3 text-sm">
            <p>{progress.message || 'The replay could not upload.'} The video is still on this phone.</p>
            {onRetryUpload && <button type="button" onClick={onRetryUpload} className="mt-2 h-9 rounded-lg bg-[#0B5C3F] px-4 text-sm font-semibold text-white">Try upload again</button>}
          </div>
          : replay?.status === 'ready' && replay.pieces?.length ? <>
            <div className="mt-3 flex gap-3">
              <button type="button" onClick={() => setPlaying(true)} className="relative aspect-video w-40 shrink-0 overflow-hidden rounded-md bg-[#1A1A1A]" aria-label="Play replay">
                {replayThumb(live!) && <img src={replayThumb(live!)} alt="" className="h-full w-full object-cover" />}
                <span className="absolute inset-0 grid place-items-center"><span className="grid h-10 w-10 place-items-center rounded-full bg-black/60"><Play size={18} fill="white" className="text-white" /></span></span>
                <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">{durationText(replay.durationMs || 0)}</span>
              </button>
              <div className="text-sm"><p className="font-semibold">Saved to your profile as a Past Live</p><p className="text-[#65676B]">{compact(replay.views || 0)} replay views · {replay.pieces.length} {replay.pieces.length === 1 ? 'part' : 'parts'}</p></div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => setPlaying(true)} className="flex h-10 items-center gap-1.5 rounded-lg bg-[#0B5C3F] px-4 text-sm font-semibold text-white"><Play size={15} />View Replay</button>
              {replay.pieces.length === 1
                ? <a href={downloadUrl(replay.pieces[0].url)} className="flex h-10 items-center gap-1.5 rounded-lg bg-[#E4E6EB] px-4 text-sm font-semibold"><Download size={15} />Download Replay</a>
                : <details className="relative"><summary className="flex h-10 cursor-pointer list-none items-center gap-1.5 rounded-lg bg-[#E4E6EB] px-4 text-sm font-semibold"><Download size={15} />Download Replay</summary>
                    <div className="absolute z-10 mt-1 w-48 rounded-lg border border-[#DADDE1] bg-white p-1.5">{replay.pieces.map((piece, i) => <a key={piece.url} href={downloadUrl(piece.url)} className="block rounded-md px-3 py-2 text-sm hover:bg-[#F0F2F5]">Part {i + 1} ({durationText(piece.durationMs)})</a>)}</div>
                  </details>}
              <button type="button" disabled={busy} onClick={() => void shareAsReel()} className="flex h-10 items-center gap-1.5 rounded-lg bg-[#E4E6EB] px-4 text-sm font-semibold disabled:opacity-50"><Film size={15} />Share Replay to Feed as Reel</button>
              <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)} className="flex h-10 items-center gap-1.5 rounded-lg bg-[#E4E6EB] px-4 text-sm font-semibold disabled:opacity-50"><Trash2 size={15} />Delete Replay</button>
            </div>
          </>
          : <p className="mt-2 text-sm text-[#65676B]">{progress?.phase === 'unavailable' ? progress.message : replay?.status === 'deleted' ? 'You deleted this replay.' : replay?.reason || (live?.source === 'rtmp' ? 'Replay not available for OBS lives yet.' : 'No replay was saved for this live.')}</p>}
        </section>

        {!archived && <button type="button" onClick={close} disabled={saving} className="mt-4 h-11 w-full rounded-lg bg-[#0B5C3F] text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving replay…' : 'Done'}</button>}
      </div>
      {playing && live && <ReplayPlayer live={live} onClose={() => setPlaying(false)} />}
      <LiveConfirm open={confirmDelete} title="Delete replay?" text="People will no longer see this Past Live on your profile." confirmLabel="Delete" busy={busy} onConfirm={() => void deleteReplay()} onCancel={() => setConfirmDelete(false)} />
    </div>
  );
};

/* -------------------------------------------- Past Lives (profile) */
export function usePastLives(hostId: string, includePrivate: boolean): LiveRecord[] | null {
  const [items, setItems] = useState<LiveRecord[] | null>(null);
  useEffect(() => {
    if (!hostId) { setItems([]); return; }
    let alive = true;
    void getDocs(query(collection(liveDb, 'liveStreams'), where('hostId', '==', hostId))).then(snapshot => {
      if (!alive) return;
      setItems(snapshot.docs.map(item => ({ ...(item.data() as Omit<LiveRecord, 'id'>), id: item.id }))
        .filter(live => !live.isActive && (includePrivate || (live.replay?.status === 'ready' && (live.visibility || 'public') === 'public')))
        .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)));
    }).catch(() => { if (alive) setItems([]); });
    return () => { alive = false; };
  }, [hostId, includePrivate]);
  return items;
}

export const PastLives: React.FC<{ hostId: string }> = ({ hostId }) => {
  const lives = usePastLives(hostId, false);
  const [playing, setPlaying] = useState<LiveRecord | null>(null);
  if (!lives?.length) return null;
  return (
    <section aria-label="Past lives" className="mb-3 rounded-lg border border-[#DADDE1] bg-white p-3 dark:border-white/10 dark:bg-[#242526]">
      <h3 className="mb-2 text-[15px] font-semibold text-[#1A1A1A] dark:text-white">Past Lives</h3>
      <div className="flex gap-3 overflow-x-auto pb-1">
        {lives.slice(0, 12).map(live => <button key={live.id} type="button" onClick={() => setPlaying(live)} className="w-44 shrink-0 text-left">
          <span className="relative block aspect-video overflow-hidden rounded-md bg-[#1A1A1A]">
            {replayThumb(live) && <img src={replayThumb(live)} alt="" loading="lazy" className="h-full w-full object-cover" />}
            <span className="absolute left-1.5 top-1.5 rounded bg-[#1A1A1A]/80 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">Past Live</span>
            <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1 text-[10px] font-semibold text-white">{durationText(live.replay?.durationMs || 0)}</span>
          </span>
          <span className="mt-1 line-clamp-2 block text-sm font-semibold text-[#1A1A1A] dark:text-white">{live.title}</span>
          <span className="block text-xs text-[#65676B]">{compact(Number(live.totalViews || 0) + Number(live.replay?.views || 0))} views · {new Date(live.startedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
        </button>)}
      </div>
      {playing && <ReplayPlayer live={playing} onClose={() => setPlaying(null)} />}
    </section>
  );
};

/* ------------------------------------ Analytics: all past lives table */
export const LiveAnalyticsTable: React.FC<{ host: Pick<User, 'id' | 'name' | 'avatar' | 'friends'> }> = ({ host }) => {
  const lives = usePastLives(host.id, true);
  const [openId, setOpenId] = useState('');
  const [toast, setToast] = useState('');
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 2500); return () => window.clearTimeout(timer); }, [toast]);
  return (
    <section aria-label="Live analytics" className="rounded-lg border border-[#DADDE1] bg-white p-4">
      <h2 className="flex items-center gap-2 text-base font-semibold"><BarChart3 size={18} />Your lives</h2>
      {lives === null ? <p className="mt-3 text-sm text-[#65676B]">Loading…</p> : lives.length === 0 ? <p className="mt-3 text-sm text-[#65676B]">No past lives yet. Your lives show here after they end.</p> : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead><tr className="border-b border-[#E4E6EB] text-xs text-[#65676B]"><th className="py-2 pr-3 font-semibold">Date</th><th className="py-2 pr-3 font-semibold">Title</th><th className="py-2 pr-3 text-right font-semibold">Views</th><th className="py-2 pr-3 text-right font-semibold">Peak</th><th className="py-2 pr-3 text-right font-semibold">Watch time</th><th className="py-2 pr-3 text-right font-semibold">Earnings</th><th className="py-2" /></tr></thead>
            <tbody>
              {lives.map(live => <tr key={live.id} className="border-b border-[#F0F2F5] last:border-0">
                <td className="whitespace-nowrap py-2.5 pr-3 text-[#65676B]">{new Date(live.startedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td className="max-w-[220px] truncate py-2.5 pr-3 font-semibold">{live.title || 'Untitled live'}{live.replay?.status === 'ready' && <span className="ml-1.5 rounded bg-[#E7F1EC] px-1.5 py-0.5 text-[10px] font-bold text-[#0B5C3F]">Replay</span>}</td>
                <td className="py-2.5 pr-3 text-right">{compact(Number(live.totalViews || 0))}</td>
                <td className="py-2.5 pr-3 text-right">{compact(Number(live.peakViewers || 0))}</td>
                <td className="whitespace-nowrap py-2.5 pr-3 text-right">{typeof live.stats?.watchMs === 'number' ? watchText(live.stats.watchMs) : '—'}</td>
                <td className="whitespace-nowrap py-2.5 pr-3 text-right">{formatLeones(Number(live.room?.earnings || 0))}</td>
                <td className="py-2.5 text-right"><button type="button" onClick={() => setOpenId(live.id)} className="h-8 whitespace-nowrap rounded-md bg-[#E4E6EB] px-3 text-xs font-semibold">View Analytics</button></td>
              </tr>)}
            </tbody>
          </table>
        </div>
      )}
      {openId && <LiveEndSummary streamId={openId} host={host} archived onClose={() => setOpenId('')} onMessage={setToast} />}
      {toast && <p role="status" className="fixed bottom-6 left-1/2 z-[10004] -translate-x-1/2 rounded-lg bg-[#1A1A1A] px-4 py-3 text-sm font-semibold text-white">{toast}</p>}
    </section>
  );
};
