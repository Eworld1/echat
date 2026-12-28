/**
 * Echat Chat events: the Create / Edit event form and the event details screen (who is coming, Edit,
 * Cancel event, Add to calendar). Loaded only when someone opens them.
 */
import { queueEventEdit } from '../../services/outbox';
import { isTemporaryError } from '../../services/retry';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, Clock, ExternalLink, ImagePlus, Link2, Loader2, MapPin, Pencil, Trash2, X, XCircle } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { UserAvatar } from '../UserAvatar';
import { echatConfirm } from '../EchatDialog';
import { friendlyError } from '../../services/friendlyError';
import { isNetworkErrorText } from '../../services/connection';

/** The upload failed because of the connection (not a refused photo). */
const isConnectionError = (err: unknown) => { const status = (err as { status?: number } | null)?.status; const message = err instanceof Error ? err.message : String(err ?? ''); return !status && (isNetworkErrorText(message) || /internet|connection|offline|network/i.test(message)); };
import { assetUrl } from '../../services/apiBase';
import {
  EVENT_MAX_DESCRIPTION, EVENT_MAX_EXTRA, EVENT_MAX_PLACE, EVENT_MAX_TITLE, RSVP_LABEL, cancelEvent, editEvent, eventIcs, eventProblem, eventStatusNow,
  type ChatEvent, type EventDraft, type Rsvp
} from '../../services/chatCards';
import type { ChatCardsEnv } from './ChatCardBubbles';
import { RSVP_ICON, RsvpButtons, eventWhen, statusChip, type useEventState } from './EventCard';

const pad = (n: number) => String(n).padStart(2, '0');
const dateValue = (time: number) => { const d = new Date(time); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeValue = (time: number) => { const d = new Date(time); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const at = (date: string, time: string) => (date && time ? new Date(`${date}T${time}`).getTime() : NaN);
const field = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-[15px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F] focus:ring-2 focus:ring-[#0B5C3F]/20';
const labelClass = 'block text-[13px] font-semibold text-[#54656F]';

/** Create (no `initial`) or edit an event. */
/**
 * `onSubmit` gets the photo itself (extra.photo) when it could not be uploaded yet because there is no
 * connection: a new event then waits in the message queue with its photo, and both go when back online.
 */
export const EventSheet: React.FC<{ initial?: ChatEvent; onSubmit: (draft: EventDraft, extra?: { photo?: File }) => Promise<void>; onClose: () => void }> = ({ initial, onSubmit, onClose }) => {
  useBackButton(true, onClose);
  const nextHour = useMemo(() => { const d = new Date(Date.now() + 60 * 60_000); d.setMinutes(0, 0, 0); return d.getTime(); }, []);
  const start0 = initial?.startAt ?? nextHour;
  const [title, setTitle] = useState(initial?.title || '');
  const [date, setDate] = useState(dateValue(start0));
  const [time, setTime] = useState(timeValue(start0));
  const [hasEnd, setHasEnd] = useState(Boolean(initial?.endAt));
  const [endDate, setEndDate] = useState(dateValue(initial?.endAt ?? start0 + 60 * 60_000));
  const [endTime, setEndTime] = useState(timeValue(initial?.endAt ?? start0 + 60 * 60_000));
  const [location, setLocation] = useState(initial?.location || '');
  const [link, setLink] = useState(initial?.link || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [extra, setExtra] = useState(initial?.extra || '');
  const [imageUrl, setImageUrl] = useState(initial?.imageUrl || '');
  const [imagePreview, setImagePreview] = useState('');
  /** A photo kept on this phone because there was no connection to upload it (goes with the event later). */
  const [waitingPhoto, setWaitingPhoto] = useState<File | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => { abortRef.current?.abort(); }, []);
  useEffect(() => () => { if (imagePreview) URL.revokeObjectURL(imagePreview); }, [imagePreview]);

  const draft = (): EventDraft => {
    const startAt = at(date, time);
    const endAt = hasEnd ? at(endDate, endTime) : undefined;
    return { title: title.trim(), startAt, ...(endAt !== undefined ? { endAt } : {}), ...(location.trim() ? { location: location.trim() } : {}), ...(link.trim() ? { link: link.trim() } : {}), ...(description.trim() ? { description: description.trim() } : {}), ...(extra.trim() ? { extra: extra.trim() } : {}), ...(imageUrl ? { imageUrl } : {}) };
  };
  const noConnection = (err?: unknown) => navigator.onLine === false || (err !== undefined && isConnectionError(err));
  const pickImage = async (file: File) => {
    setError(''); setWaitingPhoto(null); setImageUrl('');
    setImagePreview(URL.createObjectURL(file));
    // No connection: the photo stays on this phone and is uploaded with the event when the internet is back.
    if (noConnection()) { setWaitingPhoto(file); return; }
    const controller = new AbortController();
    abortRef.current = controller;
    setUploading(0);
    try {
      const { uploadPhoto } = await import('../../services/photoUpload');
      setImageUrl(await uploadPhoto(file, 'echat/chat', { onProgress: setUploading, signal: controller.signal }));
    } catch (err) {
      if ((err as { kind?: string })?.kind === 'cancelled') { setImagePreview(''); return; }
      if (noConnection(err)) { setWaitingPhoto(file); return; } // the connection dropped: kept, goes later
      setImagePreview(''); setError(friendlyError(err, 'The photo could not be uploaded. Please try again.'));
    }
    finally { setUploading(null); }
  };
  const removePhoto = () => { abortRef.current?.abort(); setImageUrl(''); setImagePreview(''); setWaitingPhoto(null); };
  const submit = async () => {
    const value = draft();
    const problem = eventProblem(value, Date.now(), initial?.startAt);
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      let photo = waitingPhoto;
      // Back online since the photo was picked: upload it now, so the event goes at once.
      if (photo && !noConnection()) {
        try { const { uploadPhoto } = await import('../../services/photoUpload'); value.imageUrl = await uploadPhoto(photo, 'echat/chat'); photo = null; }
        catch (err) { if (!noConnection(err)) throw err; }
      }
      await onSubmit(value, photo ? { photo } : undefined);
      onClose();
    }
    catch (err) { setError(friendlyError(err, 'Could not save the event. Please try again.')); }
    finally { setBusy(false); }
  };

  return <div className="fixed inset-0 z-[125] flex items-end justify-center bg-black/40 sm:items-center" role="presentation" onClick={onClose}>
    <form noValidate role="dialog" aria-label={initial ? 'Edit event' : 'Create event'} data-testid="event-sheet" onClick={event => event.stopPropagation()} onSubmit={event => { event.preventDefault(); void submit(); }}
      className="flex max-h-[94dvh] w-full max-w-lg flex-col rounded-t-xl bg-white sm:rounded-xl">
      <header className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
        <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full text-[#54656F] hover:bg-[#F0F2F5]"><X size={20} /></button>
        <span className="flex-1 text-[16px] font-bold text-[#1A1A1A]">{initial ? 'Edit event' : 'Create event'}</span>
        <button type="submit" disabled={busy || uploading !== null} data-testid="event-save" className="h-9 rounded-full bg-[#0B5C3F] px-4 text-[14px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-50">{busy ? 'Saving…' : initial ? 'Save' : 'Send'}</button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
        <div>
          <input type="file" ref={fileRef} accept="image/*" className="hidden" data-testid="event-image-input" onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) void pickImage(file); }} />
          {imagePreview || imageUrl
            ? <div className="relative overflow-hidden rounded-lg"><img src={imagePreview || assetUrl(imageUrl)} alt="Event" className="max-h-44 w-full object-cover" />
              {uploading !== null && <span className="absolute inset-0 grid place-items-center bg-black/40 text-sm font-semibold text-white">Uploading {uploading}%</span>}
              {waitingPhoto && <span data-testid="event-photo-waiting" className="absolute inset-x-0 bottom-0 bg-black/55 px-3 py-1.5 text-[12.5px] font-semibold text-white">Uploads when you're back online</span>}
              <button type="button" onClick={removePhoto} aria-label="Remove photo" className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-white"><X size={16} /></button></div>
            : <button type="button" onClick={() => fileRef.current?.click()} data-testid="event-image" className="flex h-24 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 text-[14px] font-semibold text-[#54656F] hover:bg-[#F7F8FA]"><ImagePlus size={20} />Add a photo (optional)</button>}
        </div>
        <label className={labelClass}>Event name
          <input value={title} onChange={event => setTitle(event.target.value.slice(0, EVENT_MAX_TITLE))} required placeholder="e.g. Family lunch" data-testid="event-title-input" className={field} dir="auto" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className={labelClass}>Date<input type="date" value={date} onChange={event => setDate(event.target.value)} required data-testid="event-date" className={field} /></label>
          <label className={labelClass}>Start time<input type="time" value={time} onChange={event => setTime(event.target.value)} required data-testid="event-time" className={field} /></label>
        </div>
        <label className="flex items-center gap-2 text-[14px] font-medium text-[#1A1A1A]"><input type="checkbox" checked={hasEnd} onChange={event => setHasEnd(event.target.checked)} data-testid="event-has-end" className="h-4 w-4 accent-[#0B5C3F]" />Add an end time</label>
        {hasEnd && <div className="grid grid-cols-2 gap-3">
          <label className={labelClass}>End date<input type="date" value={endDate} onChange={event => setEndDate(event.target.value)} data-testid="event-end-date" className={field} /></label>
          <label className={labelClass}>End time<input type="time" value={endTime} onChange={event => setEndTime(event.target.value)} data-testid="event-end-time" className={field} /></label>
        </div>}
        <label className={labelClass}>Place (optional)<input value={location} onChange={event => setLocation(event.target.value.slice(0, EVENT_MAX_PLACE))} placeholder="Address or venue" data-testid="event-location" className={field} dir="auto" /></label>
        <label className={labelClass}>Meeting link (optional)<input value={link} onChange={event => setLink(event.target.value.slice(0, 600))} inputMode="url" placeholder="https://…" data-testid="event-link" className={field} /></label>
        <label className={labelClass}>Description (optional)<textarea value={description} onChange={event => setDescription(event.target.value.slice(0, EVENT_MAX_DESCRIPTION))} rows={3} data-testid="event-description" className={`${field} resize-y`} dir="auto" /></label>
        <label className={labelClass}>More information (optional)<textarea value={extra} onChange={event => setExtra(event.target.value.slice(0, EVENT_MAX_EXTRA))} rows={2} placeholder="Dress code, what to bring…" data-testid="event-extra" className={`${field} resize-y`} dir="auto" /></label>
        {error && <p role="alert" data-testid="event-sheet-error" className="rounded-md bg-red-50 px-3 py-2 text-[13.5px] text-red-700">{error}</p>}
        {!initial && <p className="text-[12.5px] text-[#667781]">Everyone in this chat can answer Going, Interested or Can't go. You get a reminder 1 hour before it starts.</p>}
      </div>
    </form>
  </div>;
};

/** The event, full screen: everything about it, my answer, who answered what, and the creator's tools. */
export const EventDetails: React.FC<{ messageId: string; state: ReturnType<typeof useEventState>; env: ChatCardsEnv; onClose: () => void }> = ({ messageId, state, env, onClose }) => {
  useBackButton(true, onClose);
  const { event } = state;
  const [tab, setTab] = useState<Rsvp>('going');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = eventStatusNow(event);
  const mineToEdit = env.chatApp && event.creatorId === env.myId && status !== 'cancelled';
  const canCancel = env.chatApp && status !== 'cancelled' && status !== 'ended' && (event.creatorId === env.myId || Boolean(env.isChatAdmin));
  const canAnswer = env.chatApp && (status === 'upcoming' || status === 'ongoing');
  const nameOf = (id: string) => (id === env.myId ? 'You' : event.people[id]?.name || 'Echat user');

  const cancel = async () => {
    if (!(await echatConfirm({ title: 'Cancel this event?', message: 'Everyone in the chat is told. The event stays in the chat marked Cancelled, and nobody can answer any more.', confirmLabel: 'Cancel event', danger: true }))) return;
    setBusy(true); state.setError('');
    try { state.setConfirmed((await cancelEvent(messageId)).event); }
    catch (err) { state.setError(friendlyError(err, 'Could not cancel the event. Please try again.')); }
    finally { setBusy(false); }
  };
  const addToCalendar = () => {
    const blob = new Blob([eventIcs(event)], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${event.title.replace(/[^\w\s-]/g, '').trim().slice(0, 60) || 'event'}.ics`;
    document.body.appendChild(anchor); anchor.click(); anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  return <div role="dialog" aria-modal="true" aria-label="Event details" data-testid="event-details" className="fixed inset-0 z-[120] flex flex-col bg-white">
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-slate-200 px-2 pt-[env(safe-area-inset-top)]">
      <button type="button" onClick={onClose} aria-label="Close event" data-testid="event-details-close" className="grid h-10 w-10 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><X size={20} /></button>
      <span className="flex-1 text-[16px] font-semibold text-[#1A1A1A]">Event</span>
      {mineToEdit && <button type="button" onClick={() => setEditing(true)} data-testid="event-edit" className="flex h-9 items-center gap-1.5 rounded-full px-3 text-[14px] font-semibold text-[#0B5C3F] hover:bg-[#E7F1EC]"><Pencil size={16} />Edit</button>}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto pb-[calc(env(safe-area-inset-bottom)+1rem)]">
      {event.imageUrl && <img src={assetUrl(event.imageUrl)} alt="" className={`max-h-60 w-full object-cover ${status === 'cancelled' ? 'grayscale' : ''}`} />}
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-4">
        <div>
          {statusChip(status)}
          <h2 className={`mt-1 break-words text-[22px] font-bold leading-7 text-[#1A1A1A] ${status === 'cancelled' ? 'line-through decoration-[#C62828]/60' : ''}`} dir="auto" data-testid="event-details-title">{event.title}</h2>
          <p className="mt-1 text-[13px] text-[#667781]">Created by {nameOf(event.creatorId)}{event.editedAt ? ` · Edited ${new Date(event.editedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</p>
        </div>
        <ul className="space-y-2.5 text-[14.5px] text-[#1A1A1A]">
          <li className="flex items-start gap-3"><Clock size={19} className="mt-0.5 shrink-0 text-[#0B5C3F]" /><span data-testid="event-details-when">{eventWhen(event)}</span></li>
          {event.location && <li className="flex items-start gap-3"><MapPin size={19} className="mt-0.5 shrink-0 text-[#0B5C3F]" /><span className="min-w-0 flex-1 break-words" dir="auto">{event.location}<a href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(event.location)}`} target="_blank" rel="noopener noreferrer" className="ml-2 text-[13px] font-semibold text-[#0B5C3F] underline">Map</a></span></li>}
          {event.link && <li className="flex items-start gap-3"><Link2 size={19} className="mt-0.5 shrink-0 text-[#0B5C3F]" /><a href={event.link} target="_blank" rel="noopener noreferrer nofollow" data-testid="event-details-link" className="min-w-0 flex-1 break-all font-semibold text-[#0B5C3F] underline">{event.link}</a><ExternalLink size={15} className="mt-1 shrink-0 text-[#667781]" /></li>}
        </ul>
        {event.description && <p className="whitespace-pre-wrap break-words text-[15px] leading-6 text-[#1A1A1A]" dir="auto">{event.description}</p>}
        {event.extra && <div className="rounded-lg bg-[#F0F2F5] px-3 py-2.5"><p className="text-[12px] font-semibold uppercase tracking-wide text-[#54656F]">More information</p><p className="mt-1 whitespace-pre-wrap break-words text-[14px] text-[#1A1A1A]" dir="auto">{event.extra}</p></div>}
        {canAnswer && <div><p className="mb-2 text-[13px] font-semibold text-[#54656F]">Your answer</p><RsvpButtons event={event} disabled={!canAnswer} onChoose={state.choose} large /></div>}
        {state.error && <p role="alert" className="text-[13px] text-[#C62828]">{state.error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={addToCalendar} disabled={status === 'cancelled'} data-testid="event-calendar" className="flex h-10 items-center gap-2 rounded-full bg-[#F0F2F5] px-4 text-[14px] font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB] disabled:opacity-50"><CalendarPlus size={17} />Add to calendar</button>
          {canCancel && <button type="button" onClick={() => void cancel()} disabled={busy} data-testid="event-cancel" className="flex h-10 items-center gap-2 rounded-full bg-[#FDECEA] px-4 text-[14px] font-semibold text-[#C62828] hover:bg-[#FAD9D5] disabled:opacity-50">{busy ? <Loader2 size={17} className="animate-spin" /> : <XCircle size={17} />}Cancel event</button>}
        </div>
        <section aria-label="Answers">
          <div role="tablist" className="flex border-b border-slate-200">
            {(['going', 'maybe', 'no'] as const).map(answer => <button key={answer} type="button" role="tab" aria-selected={tab === answer} onClick={() => setTab(answer)} data-testid={`event-tab-${answer}`}
              className={`flex flex-1 items-center justify-center gap-1 border-b-[3px] py-2.5 text-[13.5px] font-semibold ${tab === answer ? 'border-[#0B5C3F] text-[#0B5C3F]' : 'border-transparent text-[#667781]'}`}>{RSVP_ICON[answer]}{RSVP_LABEL[answer]} · {event.counts[answer]}</button>)}
          </div>
          <ul className="divide-y divide-slate-100" data-testid="event-people">
            {event.responses[tab].length === 0 && <li className="py-6 text-center text-[13.5px] text-[#667781]">Nobody yet.</li>}
            {event.responses[tab].map(id => <li key={id} className="flex items-center gap-3 py-2.5" data-testid="event-person"><UserAvatar src={event.people[id]?.avatar} name={event.people[id]?.name || 'Echat user'} size={38} /><span className="min-w-0 flex-1 truncate text-[15px] text-[#1A1A1A]">{nameOf(id)}</span>{id === event.creatorId && <span className="text-[12px] font-semibold text-[#0B5C3F]">Organiser</span>}</li>)}
          </ul>
        </section>
        {status !== 'cancelled' && event.creatorId === env.myId && <p className="flex items-center gap-1.5 text-[12.5px] text-[#667781]"><Trash2 size={13} />To remove the event completely, delete its message from the chat.</p>}
      </div>
    </div>
    {editing && <EventSheet initial={event} onClose={() => setEditing(false)} onSubmit={async (draft, extra) => {
      // No connection (or a photo still to upload, or the connection drops on the way): the change waits in the
      // message queue and is saved when the internet is back (a repeat changes nothing). The card says so.
      const queueIt = () => { if (env.myId) void queueEventEdit({ uid: env.myId, messageId, title: draft.title, event: draft, ...(extra?.photo ? { photo: extra.photo } : {}) }); };
      if (extra?.photo || navigator.onLine === false) { queueIt(); return; }
      try { state.setConfirmed((await editEvent(messageId, draft)).event); }
      catch (err) { if (isTemporaryError(err)) { queueIt(); return; } throw err; }
    }} />}
  </div>;
};

