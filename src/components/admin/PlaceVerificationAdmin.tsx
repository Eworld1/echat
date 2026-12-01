import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BadgeCheck, ExternalLink, RefreshCw, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { api, type PlaceTrashEntry } from '../../services/api';
import { ConfirmIdentityDialog, OnTop } from '../PlaceSettings';
import { initialsAvatar } from '../../utils/avatar';
import { VerifiedBadge } from '../VerifiedBadge';
import type { Group, Page, PlaceReport, User } from '../../types';
import { echatConfirm } from '../EchatDialog';

type Kind = 'pages' | 'groups';
type Place = Page | Group;
type Status = 'verified' | 'pending' | 'not_verified';

const dateText = (ms?: number) => (ms ? new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const statusOf = (place: Place): Status => place.isVerified ? 'verified' : place.verificationRequestedAt ? 'pending' : 'not_verified';
const STATUS_LABEL: Record<Status, string> = { verified: 'Verified', pending: 'Pending', not_verified: 'Not Verified' };
const STATUS_STYLE: Record<Status, string> = {
  verified: 'bg-[#E7F1EC] text-[#0B5C3F]',
  pending: 'bg-[#FFF4D6] text-[#7A5600]',
  not_verified: 'bg-[#F0F2F5] text-[#65676B]'
};
const countOf = (kind: Kind, place: Place) => kind === 'pages' ? (place as Page).followers?.length || 0 : (place as Group).members?.length || 0;

/** Admin Dashboard > Verification > Pages / Groups: give or remove the blue badge. Main admin only. */
export const PlaceVerificationAdmin: React.FC<{ kind: Kind; users: User[] }> = ({ kind, users }) => {
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const noun = kind === 'pages' ? 'Page' : 'Group';
  const [view, setView] = useState<'all' | 'reports' | 'trash'>('all');
  const [reports, setReports] = useState<PlaceReport[] | null>(null);
  const [trash, setTrash] = useState<PlaceTrashEntry[] | null>(null);
  const [acting, setActing] = useState<{ place: Place; mode: 'warn' | 'delete' } | null>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [reauthFor, setReauthFor] = useState<Place | null>(null);
  const singular = kind === 'pages' ? 'page' : 'group';
  const flash = (text: string) => { setNotice(text); window.setTimeout(() => setNotice(''), 4000); };
  const loadReports = useCallback(() => api.getPlaceReports().then(all => setReports(all.filter(item => item.kind === singular))).catch(() => setReports([])), [singular]);
  const loadTrash = useCallback(() => api.getPlaceTrash().then(all => setTrash(all.filter(item => item.kind === singular))).catch(err => { setTrash([]); setError(err instanceof Error ? err.message : 'Could not load Trash'); }), [singular]);
  useEffect(() => { void loadReports(); }, [loadReports]);
  useEffect(() => { if (view === 'trash') void loadTrash(); }, [view, loadTrash]);
  const openReports = (reports || []).filter(item => item.status === 'open');
  const reportCount = (placeId: string) => openReports.filter(item => item.placeId === placeId).length;

  const load = useCallback(async () => {
    setPlaces(null); setError('');
    try {
      const list: Place[] = kind === 'pages' ? await api.getPages() : await api.getGroups();
      // Pending first, then not verified, then verified (sorted once, so rows don't jump after Verify / Remove).
      const order: Record<Status, number> = { pending: 0, not_verified: 1, verified: 2 };
      setPlaces([...list].sort((a, b) => order[statusOf(a)] - order[statusOf(b)] || b.createdAt - a.createdAt));
    }
    catch (err) { setPlaces([]); setError(err instanceof Error ? err.message : `Could not load ${kind}.`); }
  }, [kind]);
  useEffect(() => { void load(); }, [load]);

  const ownerName = useCallback((place: Place) => place.ownerName || users.find(user => user.id === place.ownerId)?.name || 'Unknown', [users]);

  const shown = useMemo(() => {
    const text = query.trim().toLowerCase();
    return (places || []).filter(place => !text || place.name.toLowerCase().includes(text));
  }, [places, query]);

  /** Remove verification is a dangerous action: confirm, then "Confirm it's you". */
  const askRemove = async (place: Place) => {
    if (!(await echatConfirm({ title: 'Remove verification?', message: `The blue badge on ${place.name} disappears at once.`, confirmLabel: 'Remove', danger: true }))) return;
    setReauthFor(place);
  };
  const setVerified = async (place: Place, verified: boolean) => {
    if (busyId) return;
    setBusyId(place.id); setError('');
    try {
      const updated = await api.setPlaceVerified(kind, place.id, verified);
      setPlaces(current => (current || []).map(item => item.id === place.id ? { ...item, ...updated, posts: item.posts } as Place : item));
      setNotice(verified ? `${place.name} is now verified.` : `Verification removed from ${place.name}.`);
      window.setTimeout(() => setNotice(''), 4000);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save.'); }
    finally { setBusyId(''); }
  };

  const runAction = async () => {
    if (!acting || busyId) return;
    const { place, mode } = acting;
    if (mode === 'delete' && !reason) return;
    if (mode === 'warn' && !note.trim()) return;
    setBusyId(place.id); setError('');
    try {
      await api.moderatePlace(kind, place.id, mode, { reason, note: note.trim() });
      if (mode === 'delete') {
        setPlaces(current => (current || []).filter(item => item.id !== place.id));
        flash(`${place.name} was moved to Trash. You can restore it for 30 days.`);
      } else flash(`Warning sent to the owner of ${place.name}.`);
      setActing(null);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not do that.'); }
    finally { setBusyId(''); }
  };

  const restore = async (item: PlaceTrashEntry) => {
    setBusyId(item.id); setError('');
    try { await api.restorePlace(item.id); setTrash(current => (current || []).filter(entry => entry.id !== item.id)); void load(); flash(`${item.placeName} was restored.`); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not restore.'); }
    finally { setBusyId(''); }
  };

  const closeReport = async (report: PlaceReport) => {
    try { await api.closePlaceReport(report.id); setReports(current => (current || []).map(item => item.id === report.id ? { ...item, status: 'closed' } : item)); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not close the report.'); }
  };

  const openPlace = (place: Place) => {
    window.history.pushState({ echatApp: true }, '', kind === 'pages' ? `/pages?page=${encodeURIComponent(place.id)}` : `/groups?group=${encodeURIComponent(place.id)}`);
    window.dispatchEvent(new Event('echat:navigate'));
  };

  return (
    <div className="space-y-3">
      <div role="tablist" aria-label={`${noun}s`} className="flex gap-1 rounded-lg bg-[#F0F2F5] p-1">
        {([['all', `All ${noun}s`], ['reports', `Reports${openReports.length ? ` (${openReports.length})` : ''}`], ['trash', 'Trash']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)} className={`h-9 flex-1 rounded-md text-sm font-semibold ${view === id ? 'bg-white text-[#0B5C3F]' : 'text-[#65676B]'}`}>{label}</button>
        ))}
      </div>
      {view === 'reports' && (
        <ul className="space-y-2">
          {reports === null && <li className="py-6 text-center text-sm text-[#65676B]">Loading reports…</li>}
          {reports !== null && reports.length === 0 && <li className="rounded-md bg-[#F0F2F5] p-6 text-center text-sm text-[#65676B]">No reports.</li>}
          {(reports || []).map(report => (
            <li key={report.id} className={`rounded-lg border border-[#DADDE1] bg-white p-3 ${report.status === 'closed' ? 'opacity-60' : ''}`}>
              <p className="text-[15px] font-semibold text-[#1A1A1A]">{report.placeName}{report.targetUserName ? <span className="font-normal text-[#65676B]"> · about {report.targetUserName}</span> : null}</p>
              <p className="text-xs text-[#65676B]">{report.reason[0].toUpperCase()}{report.reason.slice(1)} · by {report.reporterName} · {dateText(report.createdAt)}</p>
              {report.note && <p className="mt-1 text-sm text-[#1A1A1A]">{report.note}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={() => { window.history.pushState({ echatApp: true }, '', kind === 'pages' ? `/pages?page=${encodeURIComponent(report.placeId)}` : `/groups?group=${encodeURIComponent(report.placeId)}`); window.dispatchEvent(new Event('echat:navigate')); }} className="flex h-9 items-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A]"><ExternalLink size={15} />View {noun}</button>
                {report.status === 'open' && <button type="button" onClick={() => void closeReport(report)} className="flex h-9 items-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A]">Close report</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {view === 'trash' && (
        <ul className="space-y-2">
          <li className="rounded-md bg-[#F0F2F5] p-3 text-[13px] text-[#65676B]">Deleted {noun}s stay here for 30 days. After that they are gone for good.</li>
          {trash === null && <li className="py-6 text-center text-sm text-[#65676B]">Loading Trash…</li>}
          {trash !== null && trash.length === 0 && <li className="p-4 text-center text-sm text-[#65676B]">Trash is empty.</li>}
          {(trash || []).map(item => {
            const daysLeft = Math.max(0, 30 - Math.floor((Date.now() - item.deletedAt) / 864e5));
            return (
              <li key={item.id} className="flex items-start gap-3 rounded-lg border border-[#DADDE1] bg-white p-3">
                <img src={item.avatar || initialsAvatar(item.placeName)} alt="" className="h-12 w-12 shrink-0 rounded-lg border border-[#DADDE1] object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold text-[#1A1A1A]">{item.placeName}</p>
                  <p className="text-xs text-[#65676B]">Owner: {item.ownerName} · Deleted {dateText(item.deletedAt)} for {item.reason}</p>
                  {item.note && <p className="text-xs text-[#65676B]">{item.note}</p>}
                  <p className="text-xs font-semibold text-[#1A1A1A]">{daysLeft} day{daysLeft === 1 ? '' : 's'} left to restore</p>
                </div>
                <button type="button" disabled={busyId === item.id} onClick={() => void restore(item)} className="flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-60"><RotateCcw size={15} />Restore</button>
              </li>
            );
          })}
        </ul>
      )}
      {view === 'all' && <>
      <div className="flex items-center gap-2">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full border border-transparent bg-[#F0F2F5] px-3.5 focus-within:border-[#0B5C3F] focus-within:bg-white">
          <Search size={16} className="shrink-0 text-[#65676B]" />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder={`Search ${kind} by name`} aria-label={`Search ${kind} by name`} className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
        </label>
        <button type="button" onClick={() => void load()} aria-label="Refresh" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#F0F2F5] text-[#65676B] hover:bg-[#E4E6EB]"><RefreshCw size={16} className={places === null ? 'animate-spin' : ''} /></button>
      </div>
      {error && <p role="alert" className="rounded-md bg-[#F0F2F5] p-3 text-sm font-semibold text-[#1A1A1A]">{error}</p>}
      {notice && <p role="status" className="rounded-md bg-[#E7F1EC] p-3 text-sm font-semibold text-[#0B5C3F]">{notice}</p>}
      {places === null && <p className="py-8 text-center text-sm text-[#65676B]">Loading {kind}…</p>}
      {places !== null && shown.length === 0 && <p className="rounded-md bg-[#F0F2F5] p-6 text-center text-sm text-[#65676B]">{query ? `No ${kind} called "${query}".` : `No ${kind} yet.`}</p>}
      <ul className="space-y-2">
        {shown.map(place => {
          const status = statusOf(place);
          return (
            <li key={place.id} className="rounded-lg border border-[#DADDE1] bg-white p-3">
              <div className="flex items-start gap-3">
                <img src={place.avatar || initialsAvatar(place.name)} alt="" className="h-14 w-14 shrink-0 rounded-lg border border-[#DADDE1] object-cover" />
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-center gap-1 text-[15px] font-semibold text-[#1A1A1A]">
                    <span className="truncate">{place.name}</span>
                    {place.isVerified && <VerifiedBadge size={16} title={`Verified ${noun}`} />}
                  </p>
                  <p className="truncate text-xs text-[#65676B]">{kind === 'pages' ? 'Owner' : 'Admin'}: {ownerName(place)}</p>
                  <p className="text-xs text-[#65676B]">{countOf(kind, place)} {kind === 'pages' ? (countOf(kind, place) === 1 ? 'follower' : 'followers') : (countOf(kind, place) === 1 ? 'member' : 'members')} · Created {dateText(place.createdAt)}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS_STYLE[status]}`}>{STATUS_LABEL[status]}</span>
                    {reportCount(place.id) > 0 && <span className="rounded-full bg-[#FDE7EA] px-2 py-0.5 text-[11px] font-bold text-[#B3123A]">{reportCount(place.id)} report{reportCount(place.id) === 1 ? '' : 's'}</span>}
                    {status === 'verified' && place.verifiedAt && <span className="text-[11px] text-[#65676B]">Verified by Admin on {dateText(place.verifiedAt)}</span>}
                    {status === 'pending' && <span className="text-[11px] text-[#65676B]">Asked on {dateText(place.verificationRequestedAt)}</span>}
                  </div>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:justify-end">
                {place.isVerified
                  ? <button type="button" disabled={busyId === place.id} onClick={() => askRemove(place)} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-[13px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60"><X size={15} />Remove Verification</button>
                  : <button type="button" disabled={busyId === place.id} onClick={() => void setVerified(place, true)} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-60"><BadgeCheck size={15} />Verify {noun}</button>}
                <button type="button" onClick={() => openPlace(place)} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB]"><ExternalLink size={15} />View {noun}</button>
                <button type="button" disabled={busyId === place.id} onClick={() => { setActing({ place, mode: 'warn' }); setNote(''); setReason(''); }} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB]"><AlertTriangle size={15} />Send Warning</button>
                <button type="button" disabled={busyId === place.id} onClick={() => { setActing({ place, mode: 'delete' }); setNote(''); setReason(''); }} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#E41E3F] px-3 text-[13px] font-semibold text-white hover:bg-[#C8102E]"><Trash2 size={15} />Delete {noun}</button>
              </div>
            </li>
          );
        })}
      </ul>
      </>}
      {acting && (
        <OnTop><div className="fixed inset-0 z-[140] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => setActing(null)}>
          <section role="dialog" aria-modal="true" aria-label={acting.mode === 'warn' ? 'Send warning' : `Delete ${noun}`} onClick={event => event.stopPropagation()} className="w-full max-w-md rounded-t-lg bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-lg">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-[17px] font-bold text-[#1A1A1A]">{acting.mode === 'warn' ? 'Send warning' : `Delete ${noun}`}</h2>
              <button type="button" onClick={() => setActing(null)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full bg-[#E4E6EB] text-[#65676B]"><X size={18} /></button>
            </div>
            <p className="text-sm text-[#65676B]">{acting.place.name} · owner {ownerName(acting.place)}</p>
            {acting.mode === 'delete' && <>
              <p className="mt-3 text-[15px] font-semibold text-[#1A1A1A]">Reason</p>
              <div role="radiogroup" aria-label="Reason" className="mt-1.5 flex flex-wrap gap-2">
                {([['spam', 'Spam'], ['scam', 'Scam'], ['fake', `Fake ${noun}`], ['hate', 'Hate Speech'], ['adult', 'Adult Content'], ['other', 'Other']] as const).map(([id, label]) => (
                  <button key={id} type="button" role="radio" aria-checked={reason === id} onClick={() => setReason(id)} className={`min-h-9 rounded-full border px-3.5 text-sm font-semibold ${reason === id ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] text-[#1A1A1A]'}`}>{label}</button>
                ))}
              </div>
            </>}
            <textarea value={note} onChange={event => setNote(event.target.value)} rows={3} maxLength={500} placeholder={acting.mode === 'warn' ? 'What must the owner fix?' : 'Note for the owner (optional)'} aria-label="Note" className="mt-3 w-full resize-none rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-3 text-[15px] outline-none focus:border-[#0B5C3F] focus:bg-white" />
            {acting.mode === 'delete' && <p className="mt-1 text-xs text-[#65676B]">The owner is told the reason. It goes to Trash for 30 days.</p>}
            <button type="button" disabled={Boolean(busyId) || (acting.mode === 'delete' ? !reason : !note.trim())} onClick={() => void runAction()}
              className={`mt-3 flex h-11 w-full items-center justify-center gap-1.5 rounded-md text-sm font-semibold text-white disabled:opacity-50 ${acting.mode === 'delete' ? 'bg-[#E41E3F] hover:bg-[#C8102E]' : 'bg-[#0B5C3F] hover:bg-[#094A33]'}`}>
              {acting.mode === 'warn' ? 'Send warning' : `Delete ${noun}`}
            </button>
          </section>
        </div></OnTop>
      )}
      {reauthFor && <ConfirmIdentityDialog action={`remove verification from ${reauthFor.name}`} onCancel={() => setReauthFor(null)} onConfirmed={() => { const place = reauthFor; setReauthFor(null); void setVerified(place, false); }} />}
    </div>
  );
};
