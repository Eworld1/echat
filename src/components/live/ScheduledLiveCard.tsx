import React, { useEffect, useState } from 'react';
import { Bell, BellRing, Calendar, Radio, Share2, X } from 'lucide-react';
import { api, type ScheduledLive } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { UserAvatar } from '../UserAvatar';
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

/** Share an upcoming live: the host's profile shows the countdown (and the live itself once it starts). */
export async function shareScheduledLive(item: Pick<ScheduledLive, 'hostId' | 'hostName' | 'title' | 'scheduledFor'>): Promise<string> {
  const url = `${window.location.origin}/profile/${encodeURIComponent(item.hostId)}`;
  const when = new Date(item.scheduledFor).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const text = `${item.hostName || 'Live'} goes live on Echat ${when}: ${item.title}`;
  try {
    if (navigator.share) { await navigator.share({ title: item.title, text, url }); return ''; }
    await navigator.clipboard.writeText(`${text} ${url}`);
    return 'Link copied';
  } catch { return ''; } // share sheet closed
}

/** "Notify me" for one scheduled live (signed-in viewers; the server keeps the list). */
export const RemindButton: React.FC<{ item: ScheduledLive; onMessage: (text: string) => void; onChange?: (on: boolean) => void }> = ({ item, onMessage, onChange }) => {
  const [on, setOn] = useState(Boolean(item.reminded));
  const [busy, setBusy] = useState(false);
  useEffect(() => { setOn(Boolean(item.reminded)); }, [item.reminded]);
  const toggle = async () => {
    setBusy(true);
    try {
      await api.remindScheduledLive(item.id, !on);
      setOn(!on); onChange?.(!on);
      onMessage(!on ? "We'll notify you when it starts" : 'Reminder off');
    } catch (error) { onMessage(friendlyError(error, 'Could not update your reminder')); }
    finally { setBusy(false); }
  };
  return (
    <button type="button" onClick={() => void toggle()} disabled={busy} aria-pressed={on} data-testid="live-remind"
      className={`flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-semibold disabled:opacity-50 ${on ? 'bg-[#E7F1EC] text-[#0B5C3F]' : 'bg-[#0B5C3F] text-white'}`}>
      {on ? <BellRing size={15} /> : <Bell size={15} />}{on ? 'Reminder on' : 'Notify me'}
    </button>
  );
};

/** Profile: the host's next scheduled live with a countdown (the host can cancel it). */
export const ScheduledLiveCard: React.FC<{ hostId: string; isOwn: boolean }> = ({ hostId, isOwn }) => {
  const [items, setItems] = useState<ScheduledLive[]>([]);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [problem, setProblem] = useState('');
  const [note, setNote] = useState('');
  const { user } = useAuth();
  useEffect(() => { if (!note) return; const timer = window.setTimeout(() => setNote(''), 2500); return () => window.clearTimeout(timer); }, [note]);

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
          {isOwn && typeof next.reminders === 'number' && <p className="mt-1 text-xs text-[#65676B]" data-testid="live-reminder-count">{next.reminders === 1 ? '1 person' : `${next.reminders} people`} will be notified when you go live, plus your followers.</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {!isOwn && user && <RemindButton item={next} onMessage={setNote} />}
            {next.visibility !== 'private' && <button type="button" onClick={() => void shareScheduledLive(next).then(text => text && setNote(text))} className="flex h-9 items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-sm font-semibold text-[#1A1A1A]"><Share2 size={15} />Share</button>}
          </div>
          {note && <p role="status" className="mt-1.5 text-xs font-semibold text-[#0B5C3F]">{note}</p>}
        </div>
        {isOwn && <button type="button" onClick={() => setConfirmOpen(true)} disabled={busy} aria-label="Cancel scheduled live" className="grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-[#F0F2F5] disabled:opacity-50"><X size={16} /></button>}
      </div>
      {problem && <p role="alert" className="mx-3 mb-3 rounded-lg bg-[#FFF4E5] px-3 py-2 text-sm text-[#1A1A1A]">{problem}</p>}
      <LiveConfirm open={confirmOpen} title="Cancel scheduled live?" text="Your followers will no longer see the countdown." confirmLabel="Cancel live" busy={busy} onConfirm={() => void cancel()} onCancel={() => setConfirmOpen(false)} />
    </section>
  );
};

/** Live page: public lives coming up in the next 14 days (people you blocked, or who blocked you, are left out). */
export const UpcomingLives: React.FC<{ hiddenHostIds?: string[]; onOpenProfile?: (hostId: string) => void }> = ({ hiddenHostIds = [], onOpenProfile }) => {
  const { user } = useAuth();
  const [items, setItems] = useState<ScheduledLive[]>([]);
  const [reminded, setReminded] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState('');
  useEffect(() => {
    let alive = true;
    void api.getUpcomingLives().then(list => { if (alive) setItems(list); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  useEffect(() => { if (!note) return; const timer = window.setTimeout(() => setNote(''), 2500); return () => window.clearTimeout(timer); }, [note]);
  // Whether I already asked: the per-host list says so (only for the few shown).
  const shown = items.filter(item => !hiddenHostIds.includes(item.hostId)).slice(0, 10);
  const shownKey = shown.map(item => item.id).join(',');
  useEffect(() => {
    if (!user?.id || !shownKey) return;
    let alive = true;
    const hosts = [...new Set(shown.map(item => item.hostId).filter(id => id !== user.id))];
    void Promise.all(hosts.map(id => api.getScheduledLives(id).catch(() => [] as ScheduledLive[]))).then(lists => {
      if (alive) setReminded(Object.fromEntries(lists.flat().map(item => [item.id, Boolean(item.reminded)])));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, shownKey]);
  if (!shown.length) return null;
  return (
    <section aria-label="Upcoming lives" className="rounded-lg border border-[#DADDE1] bg-white p-3" data-testid="upcoming-lives">
      <h2 className="mb-2 flex items-center gap-2 text-[15px] font-semibold text-[#1A1A1A]"><Calendar size={16} />Upcoming lives</h2>
      <ul className="space-y-2">
        {shown.map(item => (
          <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-md bg-[#F7F8FA] p-2" data-testid="upcoming-live">
            <button type="button" onClick={() => onOpenProfile?.(item.hostId)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <UserAvatar src={item.hostAvatar} name={item.hostName} size={40} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-[#1A1A1A]">{item.title}</span>
                <span className="block truncate text-xs text-[#65676B]">{item.hostName} · {new Date(item.scheduledFor).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
              </span>
            </button>
            <div className="flex gap-2">
              {user && item.hostId !== user.id && <RemindButton item={{ ...item, reminded: reminded[item.id] }} onMessage={setNote} onChange={on => setReminded(map => ({ ...map, [item.id]: on }))} />}
              <button type="button" onClick={() => void shareScheduledLive(item).then(text => text && setNote(text))} aria-label={`Share ${item.title}`} className="grid h-9 w-9 place-items-center rounded-md bg-[#E4E6EB]"><Share2 size={15} /></button>
            </div>
          </li>
        ))}
      </ul>
      {note && <p role="status" className="mt-2 text-xs font-semibold text-[#0B5C3F]">{note}</p>}
    </section>
  );
};
