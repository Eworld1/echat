import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Loader2, Plus, Video } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { learningApi, type ClassView, type ClassesView } from './learningApi';
import { goLearning } from './nav';
import { ErrorBox, GREEN, card, field, formatWhen, fromDateInput, primaryButton, secondaryButton, toDateInput } from './ui';

export const ClassStatusText: React.FC<{ item: ClassView }> = ({ item }) => {
  if (item.status === 'live') return <span className="inline-flex items-center gap-1 rounded bg-[#FDECEA] px-1.5 py-0.5 text-[11px] font-bold uppercase text-[#C62828]">Live now</span>;
  if (item.status === 'cancelled') return <span className="text-[13px] font-semibold text-[#C62828]">Cancelled</span>;
  if (item.status === 'ended') return <span className="text-[13px] text-[#65676B]">Ended{item.attended ? ' · You attended' : ''}</span>;
  return <span className="text-[13px] text-[#65676B]">{formatWhen(item.startsAt)} · {item.durationMinutes} min</span>;
};

/** On the course page: live classes (live now, coming up, past), with scheduling for the teaching team. */
export const ClassesPanel: React.FC<{ courseId: string }> = ({ courseId }) => {
  const [view, setView] = useState<ClassesView | null>(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState(false);
  const [title, setTitle] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [duration, setDuration] = useState('60');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    setError('');
    try { setView(await learningApi.classes(courseId)); } catch (err) { setError(friendlyError(err, 'Could not load the classes.')); }
  }, [courseId]);
  useEffect(() => { void load(); }, [load]);

  const schedule = async (now: boolean) => {
    setBusy(now ? 'now' : 'later'); setError('');
    try {
      const when = now ? Date.now() : fromDateInput(startsAt);
      if (!when) throw new Error('Choose when the class starts.');
      const { class: created } = await learningApi.scheduleClass(courseId, { title, startsAt: when, durationMinutes: Number(duration) });
      if (now) await learningApi.startClass(courseId, created.id);
      goLearning(`/learning/courses/${courseId}/classes/${created.id}`);
    } catch (err) { setError(friendlyError(err, 'Could not schedule the class.')); setBusy(''); }
  };

  if (!view) return <section className={`${card} p-4 sm:p-5`} aria-label="Live classes">{error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Loader2 size={20} className="mx-auto animate-spin text-[#65676B]" />}</section>;
  const upcoming = view.classes.filter(item => item.status === 'live' || item.status === 'scheduled');
  const past = view.classes.filter(item => item.status === 'ended' || item.status === 'cancelled').slice(0, 5);

  const row = (item: ClassView) => (
    <li key={item.id}>
      <button type="button" data-testid="class-row" onClick={() => goLearning(`/learning/courses/${courseId}/classes/${item.id}`)} className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-[#F7F8FA]">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#E7F1EC]" style={{ color: item.status === 'live' ? '#C62828' : GREEN }}><Video size={19} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{item.title}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2"><ClassStatusText item={item} />{item.attendeeCount !== undefined && item.status !== 'scheduled' && <span className="text-[13px] text-[#65676B]">{item.attendeeCount} attended</span>}</span>
        </span>
        <ChevronRight size={18} className="shrink-0 text-[#65676B]" />
      </button>
    </li>
  );

  return (
    <section className={`${card} p-4 sm:p-5`} aria-label="Live classes" data-testid="classes-panel">
      <h3 className="mb-2 flex items-center gap-2 text-[16px] font-bold text-[#1A1A1A]"><Video size={17} />Live classes</h3>
      {error && <ErrorBox message={error} />}
      {!view.available && <p className="mb-2 rounded-md bg-[#FFF4E0] p-3 text-[14px] text-[#8A5300]">Live classes aren't available right now.</p>}
      {upcoming.length === 0 && <p className="py-2 text-[14px] text-[#65676B]">No classes coming up.</p>}
      <ul className="divide-y divide-[#E4E6EB]">{upcoming.map(row)}</ul>
      {past.length > 0 && <><h4 className="mb-1 mt-3 text-[13px] font-bold text-[#65676B]">Past classes</h4><ul className="divide-y divide-[#E4E6EB]">{past.map(row)}</ul></>}

      {view.canHost && view.available && (form ? (
        <form className="mt-3 space-y-2 rounded-md bg-[#F7F8FA] p-3" aria-label="Schedule a class" onSubmit={event => { event.preventDefault(); void schedule(false); }}>
          <label className="block text-[14px] font-semibold">Title<input value={title} onChange={event => setTitle(event.target.value.slice(0, 150))} className={`${field} mt-1 font-normal`} placeholder="e.g. Week 3: Photosynthesis" /></label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block text-[14px] font-semibold">Starts<input type="datetime-local" value={startsAt} min={toDateInput(Date.now())} onChange={event => setStartsAt(event.target.value)} className={`${field} mt-1 font-normal`} /></label>
            <label className="block text-[14px] font-semibold">Length
              <select value={duration} onChange={event => setDuration(event.target.value)} className={`${field} mt-1 font-normal`}>
                {[30, 45, 60, 90, 120, 180].map(minutes => <option key={minutes} value={minutes}>{minutes < 60 ? `${minutes} minutes` : `${minutes / 60} hour${minutes > 60 ? 's' : ''}`}</option>)}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setForm(false)} className={secondaryButton}>Cancel</button>
            <button type="submit" disabled={busy !== '' || title.trim().length < 2 || !startsAt} className={secondaryButton}>{busy === 'later' && <Loader2 size={15} className="animate-spin" />}Schedule</button>
            <button type="button" disabled={busy !== '' || title.trim().length < 2} onClick={() => void schedule(true)} className={primaryButton}>{busy === 'now' && <Loader2 size={15} className="animate-spin" />}Start now</button>
          </div>
        </form>
      ) : <button type="button" onClick={() => setForm(true)} className={`${secondaryButton} mt-3`}><Plus size={15} />New class</button>)}
    </section>
  );
};

export default ClassesPanel;
