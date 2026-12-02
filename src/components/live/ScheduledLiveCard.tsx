import React, { useEffect, useState } from 'react';
import { Calendar, Radio, X } from 'lucide-react';
import { api, type ScheduledLive } from '../../services/api';
import { LiveConfirm } from './LiveConfirm';
import { friendlyError } from '../../services/friendlyError';

const countdown = (ms: number) => {
  if (ms <= 0) return 'Starting soon';
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days) return `${days}d ${hours}h ${minutes}m`;
  if (hours) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
};

/** Profile: the host's next scheduled live with a countdown (the host can cancel it). */
export const ScheduledLiveCard: React.FC<{ hostId: string; isOwn: boolean }> = ({ hostId, isOwn }) => {
  const [items, setItems] = useState<ScheduledLive[]>([]);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let alive = true;
    setItems([]);
    void api.getScheduledLives(hostId).then(list => { if (alive) setItems(list); }).catch(() => {});
    return () => { alive = false; };
  }, [hostId]);
  const next = items[0];
  const nextId = next?.id || '';
  useEffect(() => {
    if (!nextId) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [nextId]);
  if (!next) return null;

  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      await api.cancelScheduledLive(next.id);
      setItems(list => list.filter(item => item.id !== next.id));
    } catch (error) {
      setProblem(friendlyError(error, 'Could not cancel it.'));
    } finally {
      setBusy(false);
      setConfirmOpen(false);
    }
  };

  return (
    <section aria-label="Upcoming live" className="mb-3 overflow-hidden rounded-lg border border-[#DADDE1] bg-white dark:border-white/10 dark:bg-[#242526]">
      <div className="flex gap-3 p-3">
        <div className="relative aspect-video w-36 shrink-0 overflow-hidden rounded-md bg-[#F0F2F5] sm:w-44">
          {next.thumbnailUrl ? <img src={next.thumbnailUrl} alt="" className="h-full w-full object-cover" /> : <span className="grid h-full w-full place-items-center text-[#65676B]"><Radio size={24} /></span>}
          <span className="absolute left-1.5 top-1.5 rounded bg-[#1A1A1A] px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">Upcoming</span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-[#E41E3F]">Live in {countdown(next.scheduledFor - now)}</p>
          <h3 className="mt-0.5 line-clamp-2 break-words text-[15px] font-semibold text-[#1A1A1A] dark:text-white">{next.title}</h3>
          <p className="mt-1 flex items-center gap-1 text-xs text-[#65676B] dark:text-slate-400"><Calendar size={13} />{new Date(next.scheduledFor).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {next.category}</p>
          {isOwn && next.visibility !== 'public' && <p className="mt-1 text-xs text-[#65676B]">Only you see this ({next.visibility}).</p>}
        </div>
        {isOwn && <button type="button" onClick={() => setConfirmOpen(true)} disabled={busy} aria-label="Cancel scheduled live" className="grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-[#F0F2F5] disabled:opacity-50"><X size={16} /></button>}
      </div>
      {problem && <p role="alert" className="mx-3 mb-3 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm text-[#1A1A1A]">{problem}</p>}
      <LiveConfirm open={confirmOpen} title="Cancel scheduled live?" text="Your followers will no longer see the countdown." confirmLabel="Cancel live" busy={busy} onConfirm={() => void cancel()} onCancel={() => setConfirmOpen(false)} />
    </section>
  );
};
