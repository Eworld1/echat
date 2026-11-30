import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BadgeCheck, ExternalLink, RefreshCw, Search, X } from 'lucide-react';
import { api } from '../../services/api';
import { initialsAvatar } from '../../utils/avatar';
import { VerifiedBadge } from '../VerifiedBadge';
import type { Group, Page, User } from '../../types';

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

  const setVerified = async (place: Place, verified: boolean) => {
    if (busyId) return;
    if (!verified && !window.confirm(`Remove verification from ${place.name}? The blue badge disappears at once.`)) return;
    setBusyId(place.id); setError('');
    try {
      const updated = await api.setPlaceVerified(kind, place.id, verified);
      setPlaces(current => (current || []).map(item => item.id === place.id ? { ...item, ...updated, posts: item.posts } as Place : item));
      setNotice(verified ? `${place.name} is now verified.` : `Verification removed from ${place.name}.`);
      window.setTimeout(() => setNotice(''), 4000);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save.'); }
    finally { setBusyId(''); }
  };

  const view = (place: Place) => {
    window.history.pushState({ echatApp: true }, '', kind === 'pages' ? `/pages?page=${encodeURIComponent(place.id)}` : `/groups?group=${encodeURIComponent(place.id)}`);
    window.dispatchEvent(new Event('echat:navigate'));
  };

  return (
    <div className="space-y-3">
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
                    {status === 'verified' && place.verifiedAt && <span className="text-[11px] text-[#65676B]">Verified by Admin on {dateText(place.verifiedAt)}</span>}
                    {status === 'pending' && <span className="text-[11px] text-[#65676B]">Asked on {dateText(place.verificationRequestedAt)}</span>}
                  </div>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:flex sm:justify-end">
                {place.isVerified
                  ? <button type="button" disabled={busyId === place.id} onClick={() => void setVerified(place, false)} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 text-[13px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60"><X size={15} />Remove Verification</button>
                  : <button type="button" disabled={busyId === place.id} onClick={() => void setVerified(place, true)} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#0B5C3F] px-3 text-[13px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-60"><BadgeCheck size={15} />Verify {noun}</button>}
                <button type="button" onClick={() => view(place)} className="flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#F0F2F5] px-3 text-[13px] font-semibold text-[#1A1A1A] hover:bg-[#E4E6EB]"><ExternalLink size={15} />View {noun}</button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
