import React, { useEffect, useState } from 'react';
import { Loader2, UserCheck, UserPlus, Users, X } from 'lucide-react';
import { UserAvatar } from './UserAvatar';
import { resolvePeople, type Person } from './ConnectionsModal';
import { followCreator, listenFollowingIds, unfollowCreator } from '../services/liveDiscovery';
import { useAuth } from '../context/AuthContext';
import { useBackButton } from '../hooks/useBackButton';
import { friendlyError } from '../services/friendlyError';

/**
 * "Followers (3)" / "People who liked this Page": a bottom sheet on phones, a box on bigger screens.
 * Each person has a Follow / Following button (same follow as on profiles).
 */
export const PagePeopleSheet: React.FC<{ title: string; ids: string[]; emptyText: string; onClose: () => void }> = ({ title, ids, emptyText, onClose }) => {
  const { user: me } = useAuth();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [myFollowing, setMyFollowing] = useState<string[]>([]);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState('');
  const [notice, setNotice] = useState('');

  useBackButton(true, onClose, 'page-people');
  useEffect(() => {
    let alive = true;
    void resolvePeople(ids, []).then(list => { if (alive) setPeople(list); }).catch(() => { if (alive) setPeople([]); });
    return () => { alive = false; };
  }, [ids.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => (me?.id ? listenFollowingIds(me.id, setMyFollowing) : undefined), [me?.id]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = overflow; window.removeEventListener('keydown', onKey); };
  }, [onClose]);
  useEffect(() => { if (!notice) return; const timer = window.setTimeout(() => setNotice(''), 3500); return () => window.clearTimeout(timer); }, [notice]);

  const iFollow = (id: string) => (id in pending ? pending[id] : myFollowing.includes(id));
  const setFollow = async (person: Person, follow: boolean) => {
    if (!me || busyId) return;
    setBusyId(person.id);
    setPending(current => ({ ...current, [person.id]: follow }));
    try {
      if (follow) await followCreator(me.id, person.id);
      else await unfollowCreator(me.id, person.id);
    } catch (error) {
      setPending(current => ({ ...current, [person.id]: !follow }));
      setNotice(friendlyError(error, 'Could not update. Please try again.'));
    } finally { setBusyId(''); }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-end justify-center bg-black/50 sm:items-center sm:p-6" onClick={onClose} role="presentation">
      <section role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}
        className="flex max-h-[85dvh] w-full flex-col rounded-t-lg bg-white text-[#1A1A1A] sm:max-h-[min(640px,85vh)] sm:max-w-[480px] sm:rounded-lg">
        <header className="flex items-center gap-2 border-b border-[#E4E6EB] px-4 py-3">
          <h2 className="min-w-0 flex-1 truncate text-lg font-bold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-10 w-10 place-items-center rounded-full bg-[#F0F2F5] hover:bg-[#E4E6EB]"><X size={20} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-[calc(env(safe-area-inset-bottom)+12px)] pt-1">
          {people === null ? (
            <div className="grid place-items-center py-12 text-[#65676B]" role="status"><Loader2 size={24} className="animate-spin" /><span className="mt-2 text-sm">Loading…</span></div>
          ) : people.length === 0 ? (
            <div className="grid place-items-center px-6 py-12 text-center text-[#65676B]"><Users size={32} className="mb-2 text-[#BCC0C4]" /><p className="text-sm font-semibold">{emptyText}</p></div>
          ) : (
            <ul className="divide-y divide-[#F0F2F5]">
              {people.map(person => {
                const following = iFollow(person.id);
                return (
                  <li key={person.id} className="flex items-center gap-3 px-2 py-2.5">
                    <UserAvatar src={person.avatar} name={person.name} size={44} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{person.name}</span>
                      {person.subtitle && <span className="block truncate text-xs text-[#65676B]">{person.subtitle}</span>}
                    </span>
                    {me && person.id !== me.id && (
                      <button type="button" disabled={busyId === person.id} onClick={() => void setFollow(person, !following)} aria-pressed={following}
                        className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] font-semibold disabled:opacity-60 ${following ? 'bg-[#E4E6EB] text-[#1A1A1A] hover:bg-[#D8DADF]' : 'bg-[#0B5C3F] text-white hover:bg-[#094A33]'}`}>
                        {busyId === person.id ? <Loader2 size={14} className="animate-spin" /> : following ? <UserCheck size={15} /> : <UserPlus size={15} />}
                        {following ? 'Following' : 'Follow'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {notice && <p role="status" className="mx-3 mb-3 rounded-md bg-[#1A1A1A] px-4 py-2.5 text-center text-[13px] font-semibold text-white">{notice}</p>}
      </section>
    </div>
  );
};
