/**
 * Reshare a status to my own status, or forward it to chats (people or groups). Both go through the server,
 * which checks I can still see the status and that its owner allowed sharing (services/statusPrivacy).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Forward, Loader2, Repeat2, Search, Users, X } from 'lucide-react';
import { api } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { friendlyError } from '../../services/friendlyError';
import { forwardStatus, newRequestId, reshareStatus, type ForwardTarget, type StatusSource } from '../../services/statusPrivacy';
import { UserAvatar } from '../UserAvatar';

const MAX_TARGETS = 5;

export const StatusShareActions: React.FC<{ source: StatusSource; id: string; isOwn: boolean; onDone: (message: string) => void }> = ({ source, id, isOwn, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);
  // One name per tap, kept while retrying: a retry after a lost answer never makes a second status.
  const reshareId = useRef(newRequestId());
  const reshare = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { await reshareStatus(source, id, reshareId.current); reshareId.current = newRequestId(); onDone('Reshared to your status'); }
    catch (err) { setError(friendlyError(err, 'Could not reshare. Please try again.')); }
    finally { setBusy(false); }
  };
  return (
    <div className="space-y-1" data-testid="status-share-actions">
      {!isOwn && <button type="button" onClick={() => void reshare()} disabled={busy} data-testid="status-reshare" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-semibold hover:bg-[#F0F2F5] disabled:opacity-60">
        <span className="grid h-10 w-10 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]">{busy ? <Loader2 size={18} className="animate-spin" /> : <Repeat2 size={19} />}</span>Reshare to my status
      </button>}
      <button type="button" onClick={() => setPicking(true)} disabled={busy} data-testid="status-forward" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-[15px] font-semibold hover:bg-[#F0F2F5] disabled:opacity-60">
        <span className="grid h-10 w-10 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]"><Forward size={19} /></span>Forward to chats
      </button>
      {error && <p role="alert" className="px-2 text-[13px] font-semibold text-[#C62828]">{error}</p>}
      {picking && <ForwardPicker source={source} id={id} onClose={() => setPicking(false)} onSent={message => { setPicking(false); onDone(message); }} />}
    </div>
  );
};

const ForwardPicker: React.FC<{ source: StatusSource; id: string; onClose: () => void; onSent: (message: string) => void }> = ({ source, id, onClose, onSent }) => {
  const { user } = useAuth();
  const [targets, setTargets] = useState<ForwardTarget[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [chosen, setChosen] = useState<ForwardTarget[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(newRequestId());
  useEffect(() => {
    let alive = true;
    Promise.all([api.getDmConversations(user?.id).catch(() => []), api.getChatGroups().catch(() => [])]).then(([chats, groups]) => {
      if (!alive) return;
      const people: ForwardTarget[] = chats.filter(chat => chat.user?.id && chat.user.id !== user?.id).map(chat => ({ kind: 'dm' as const, id: chat.user.id, name: chat.user.name || 'Echat user', avatar: chat.user.avatar || '' }));
      const known = new Set(people.map(item => item.id));
      const friends = (user?.friends || []).filter(friendId => !known.has(friendId));
      const groupRows: ForwardTarget[] = groups.map(row => ({ kind: 'group' as const, id: row.group.id, name: row.group.name || 'Group', avatar: row.group.photo || '' }));
      setTargets([...people, ...groupRows]);
      // Friends I never chatted with: names from the people list.
      if (friends.length) void api.getUsers().then(all => { if (alive) setTargets(current => [...(current || []), ...all.filter(person => friends.includes(person.id)).map(person => ({ kind: 'dm' as const, id: person.id, name: person.name || 'Echat user', avatar: person.avatar || '' }))]); }).catch(() => undefined);
    }).catch(err => { if (alive) setLoadError(friendlyError(err, 'Could not load your chats.')); });
    return () => { alive = false; };
  }, [user?.id, user?.friends]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (targets || []).filter(item => !q || item.name.toLowerCase().includes(q)).slice(0, 200);
  }, [targets, query]);
  const isChosen = (item: ForwardTarget) => chosen.some(row => row.kind === item.kind && row.id === item.id);
  const toggle = (item: ForwardTarget) => setChosen(current => isChosen(item) ? current.filter(row => !(row.kind === item.kind && row.id === item.id)) : current.length >= MAX_TARGETS ? current : [...current, item]);
  const send = async () => {
    if (!chosen.length || busy) return;
    setBusy(true); setError('');
    try {
      const result = await forwardStatus(source, id, chosen, requestId.current);
      const failed = result.results.filter(item => !item.ok);
      if (failed.length) { setError(`Not sent to ${failed.length}: ${failed[0].error || 'try again'}`); setChosen(current => current.filter(item => failed.some(row => row.id === item.id))); requestId.current = newRequestId(); return; }
      onSent(result.sent === 1 ? `Sent to ${chosen[0].name}` : `Sent to ${result.sent} chats`);
    } catch (err) { setError(friendlyError(err, 'Could not forward. Please try again.')); }
    finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[230] flex items-end justify-center bg-black/50 sm:items-center" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Forward status" data-testid="status-forward-picker" className="flex max-h-[85dvh] w-full max-w-md flex-col rounded-t-xl bg-white text-[#1A1A1A] sm:rounded-xl" onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-[#E4E6EB] px-4 py-3">
          <p className="text-[16px] font-bold">Forward to…</p>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={18} /></button>
        </div>
        <label className="mx-4 my-2 flex h-10 items-center gap-2 rounded-full bg-[#F0F2F5] px-3">
          <Search size={16} className="text-[#65676B]" />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search chats" aria-label="Search chats" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loadError && <p role="alert" className="px-4 py-6 text-center text-[14px] text-[#C62828]">{loadError}</p>}
          {!targets && !loadError && <p className="flex items-center justify-center gap-2 py-8 text-sm text-[#65676B]"><Loader2 size={16} className="animate-spin" />Loading chats…</p>}
          {targets && !shown.length && <p className="px-4 py-6 text-center text-[14px] text-[#65676B]">{query ? 'No chats match.' : 'No chats yet.'}</p>}
          {shown.map(item => {
            const on = isChosen(item);
            return <button key={`${item.kind}:${item.id}`} type="button" onClick={() => toggle(item)} aria-pressed={on} data-testid="forward-target" data-name={item.name} className="flex min-h-[56px] w-full items-center gap-3 px-4 py-1.5 text-left hover:bg-[#F0F2F5]">
              <UserAvatar src={item.avatar} name={item.name} size={40} />
              <span className="min-w-0 flex-1 truncate text-[15px]">{item.name}{item.kind === 'group' && <Users size={13} className="ml-1 inline text-[#65676B]" />}</span>
              <span className={`grid h-6 w-6 place-items-center rounded-full border-2 ${on ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-[#BCC0C4]'}`}>{on && <Check size={14} strokeWidth={3} />}</span>
            </button>;
          })}
        </div>
        <div className="border-t border-[#E4E6EB] px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
          {error && <p role="alert" className="mb-2 text-[13px] font-semibold text-[#C62828]">{error}</p>}
          <button type="button" onClick={() => void send()} disabled={!chosen.length || busy} data-testid="forward-send" className="h-11 w-full rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white disabled:opacity-50">{busy ? 'Sending…' : chosen.length ? `Send to ${chosen.length}` : `Choose up to ${MAX_TARGETS}`}</button>
        </div>
      </div>
    </div>
  );
};
