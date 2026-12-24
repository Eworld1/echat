/**
 * Echat Chat > Updates > ⋮ > Status privacy (like WhatsApp): who sees my new statuses, close friends,
 * allow sharing and "share to my EWorld story". Every choice is saved on the account at once (server checks
 * it); the server works out who sees each new status from it. Statuses already shared keep their audience.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Info, Search, Star, X } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { UserAvatar } from '../../components/UserAvatar';
import { friendlyError } from '../../services/friendlyError';
import { loadStatusPrivacy, saveStatusPrivacy, type StatusAudience, type StatusContact, type StatusPrivacy } from '../../services/statusPrivacy';

export const PRIVACY_NOTE = 'Changes to your privacy settings won’t affect statuses you shared already.';

export const Screen: React.FC<{ title: string; onBack: () => void; testId?: string; right?: React.ReactNode; children: React.ReactNode }> = ({ title, onBack, testId, right, children }) => (
  <div className="ec-human fixed inset-0 z-[120] flex flex-col bg-white md:left-auto md:w-[480px] md:border-l md:border-[#E4E6EB]" role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
    <header className="flex min-h-14 items-center gap-2 bg-white px-2 pt-[env(safe-area-inset-top)] border-b border-[#E4E6EB] text-[#1A1A1A]">
      <button type="button" onClick={onBack} aria-label="Back" className="grid h-10 w-10 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={22} /></button>
      <h2 className="min-w-0 flex-1 truncate text-[18px] font-bold">{title}</h2>
      {right}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
  </div>
);

const Toggle: React.FC<{ on: boolean; label: string; busy?: boolean; onChange: (on: boolean) => void; testId?: string }> = ({ on, label, busy, onChange, testId }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy} onClick={() => onChange(!on)} data-testid={testId}
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${on ? 'bg-[#0B5C3F]' : 'bg-[#BCC0C4]'}`}>
    <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition ${on ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
  </button>
);

/** Choose people from my contacts: search, tick several, untick, save. */
export const ContactPicker: React.FC<{ title: string; hint: string; contacts: StatusContact[]; initial: string[]; saveLabel?: string; requireOne?: boolean; onSave: (ids: string[]) => Promise<void>; onClose: () => void }> = ({ title, hint, contacts, initial, saveLabel = 'Done', requireOne, onSave, onClose }) => {
  useBackButton(true, onClose);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(initial));
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? contacts.filter(person => person.name.toLowerCase().includes(q)) : contacts;
  }, [contacts, query]);
  const LIMIT = 300;
  const toggle = (id: string) => setChosen(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const save = async () => {
    if (busy) return;
    if (requireOne && chosen.size === 0) { setError('Choose at least one contact.'); return; }
    setBusy(true); setError('');
    try { await onSave([...chosen]); onClose(); }
    catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); }
    finally { setBusy(false); }
  };
  const allShownChosen = shown.length > 0 && shown.every(person => chosen.has(person.id));
  return (
    <Screen title={title} onBack={onClose} testId="status-contact-picker" right={<span className="pr-2 text-[13px] font-semibold text-[#65676B]" data-testid="picker-count">{chosen.size} selected</span>}>
      <p className="px-4 pt-3 text-[13px] text-[#65676B]">{hint}</p>
      <label className="mx-4 my-3 flex h-10 items-center gap-2 rounded-full bg-[#F0F2F5] px-3">
        <Search size={17} className="text-[#65676B]" />
        <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search contacts" aria-label="Search contacts" data-testid="picker-search" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
        {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="grid h-7 w-7 place-items-center rounded-full hover:bg-white"><X size={15} /></button>}
      </label>
      {contacts.length === 0
        ? <p className="px-6 py-10 text-center text-[14px] text-[#65676B]" data-testid="picker-empty">You have no contacts yet. Add friends on Echat to choose people here.</p>
        : <>
          {shown.length > 1 && <button type="button" onClick={() => setChosen(current => { const next = new Set(current); shown.forEach(person => (allShownChosen ? next.delete(person.id) : next.add(person.id))); return next; })} className="mx-4 mb-1 text-[14px] font-semibold text-[#0B5C3F]">{allShownChosen ? 'Unselect all' : 'Select all'}{query ? ' found' : ''}</button>}
          <ul className="pb-28">
            {shown.slice(0, LIMIT).map(person => {
              const on = chosen.has(person.id);
              return <li key={person.id}>
                <button type="button" onClick={() => toggle(person.id)} aria-pressed={on} data-testid="picker-person" data-name={person.name} className="flex min-h-[60px] w-full items-center gap-3 px-4 py-2 text-left hover:bg-[#F0F2F5]">
                  <UserAvatar src={person.avatar} name={person.name} size={44} />
                  <span className="min-w-0 flex-1 truncate text-[16px] text-[#1A1A1A]">{person.name}</span>
                  <span className={`grid h-6 w-6 place-items-center rounded-full border-2 ${on ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-[#BCC0C4]'}`}>{on && <Check size={14} strokeWidth={3} />}</span>
                </button>
              </li>;
            })}
          </ul>
          {shown.length === 0 && <p className="px-6 py-6 text-center text-[14px] text-[#65676B]">No contacts match "{query.trim()}".</p>}
          {shown.length > LIMIT && <p className="px-6 pb-28 text-center text-[13px] text-[#65676B]">Showing {LIMIT} of {shown.length}. Search to find someone.</p>}
        </>}
      <div className="fixed inset-x-0 bottom-0 border-t border-[#E4E6EB] bg-white px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 md:left-auto md:w-[480px]">
        {error && <p role="alert" className="mb-2 text-[13px] font-semibold text-[#C62828]">{error}</p>}
        <button type="button" onClick={() => void save()} disabled={busy} data-testid="picker-save" className="h-11 w-full rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white hover:bg-[#094A33] disabled:opacity-60">{busy ? 'Saving…' : saveLabel}</button>
      </div>
    </Screen>
  );
};

type Editing = null | 'except' | 'only' | 'closeFriends';

export const StatusPrivacyScreen: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useBackButton(true, onClose);
  const [data, setData] = useState<(StatusPrivacy & { contacts: StatusContact[] }) | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [editing, setEditing] = useState<Editing>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoadError('');
    loadStatusPrivacy(controller.signal).then(setData).catch(err => { if (!controller.signal.aborted) setLoadError(friendlyError(err, 'Could not load your status privacy. Please try again.')); });
    return () => controller.abort();
  }, [attempt]);
  useEffect(() => { if (!saved) return; const timer = window.setTimeout(() => setSaved(''), 2000); return () => window.clearTimeout(timer); }, [saved]);

  const save = async (what: string, patch: Parameters<typeof saveStatusPrivacy>[0]) => {
    setBusy(what); setError('');
    try {
      const next = await saveStatusPrivacy(patch);
      setData(current => (current ? { ...current, ...next } : current));
      setSaved('Saved');
    } catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); throw err; }
    finally { setBusy(''); }
  };
  const choose = (audience: StatusAudience) => {
    if (!data || busy) return;
    // Like WhatsApp: picking a list option with nobody in it opens the list first.
    if (audience === 'only' && data.only.length === 0) { setEditing('only'); return; }
    if (audience === 'except' && data.except.length === 0) { setEditing('except'); return; }
    void save(`audience-${audience}`, { audience }).catch(() => undefined);
  };

  if (!data) {
    return <Screen title="Status privacy" onBack={onClose} testId="status-privacy">
      {loadError
        ? <div className="px-6 py-12 text-center"><p role="alert" className="text-[14px] text-[#C62828]">{loadError}</p><button type="button" onClick={() => setAttempt(n => n + 1)} data-testid="status-privacy-retry" className="mt-4 h-10 rounded-full bg-[#0B5C3F] px-6 text-[14px] font-bold text-white">Try again</button></div>
        : <p className="px-6 py-12 text-center text-[14px] text-[#65676B]" data-testid="status-privacy-loading">Loading…</p>}
    </Screen>;
  }
  const option = (value: StatusAudience, title: string, count?: number, editKey?: 'except' | 'only') => {
    const on = !data.onlyMe && data.audience === value;
    return (
      <div className="flex min-h-[60px] items-center gap-3 px-4">
        <button type="button" role="radio" aria-checked={on} onClick={() => choose(value)} disabled={Boolean(busy)} data-testid={`status-audience-${value}`} className="flex min-w-0 flex-1 items-center gap-4 py-2 text-left">
          <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 ${on ? 'border-[#0B5C3F]' : 'border-[#8A8D91]'}`}>{on && <span className="h-2.5 w-2.5 rounded-full bg-[#0B5C3F]" />}</span>
          <span className="min-w-0">
            <span className="block text-[16px] text-[#1A1A1A]">{title}</span>
            {count !== undefined && <span className="block text-[13px] text-[#65676B]" data-testid={`status-count-${value}`}>{value === 'except' ? `${count} excluded` : `${count} selected`}</span>}
          </span>
        </button>
        {editKey && <button type="button" onClick={() => setEditing(editKey)} data-testid={`status-edit-${editKey}`} className="h-9 rounded-full px-3 text-[14px] font-bold text-[#0B5C3F] hover:bg-[#E7F3EE]">Edit</button>}
      </div>
    );
  };
  return (
    <Screen title="Status privacy" onBack={onClose} testId="status-privacy" right={saved ? <span role="status" className="pr-3 text-[13px] font-semibold text-[#0B5C3F]">{saved}</span> : null}>
      {data.onlyMe && <p className="mx-4 mt-3 rounded-lg bg-[#FFF4E5] px-3 py-2 text-[13px] text-[#7A4B00]" data-testid="status-only-me">Security &amp; Privacy › Status is set to Only Me, so nobody sees your new statuses. Choosing an option below turns that off.</p>}
      <p className="px-4 pb-1 pt-4 text-[13px] font-bold text-[#0B5C3F]">Who can see my status updates</p>
      <div role="radiogroup" aria-label="Who can see my status updates">
        {option('contacts', 'My contacts')}
        {option('except', 'My contacts except…', data.except.length, 'except')}
        {option('only', 'Only share with…', data.only.length, 'only')}
      </div>

      <div className="mt-2 border-t border-[#E4E6EB] pt-2">
        <p className="px-4 pb-1 pt-2 text-[13px] font-bold text-[#0B5C3F]">Close friends</p>
        <button type="button" onClick={() => setEditing('closeFriends')} data-testid="status-edit-closeFriends" className="flex min-h-[60px] w-full items-center gap-4 px-4 py-2 text-left hover:bg-[#F0F2F5]">
          <span className="grid h-10 w-10 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]"><Star size={20} fill="currentColor" /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] text-[#1A1A1A]">Close friends</span>
            <span className="block text-[13px] text-[#65676B]" data-testid="status-count-closeFriends">{data.closeFriends.length ? `${data.closeFriends.length} ${data.closeFriends.length === 1 ? 'person' : 'people'}` : 'Include people'}</span>
          </span>
          <span className="text-[14px] font-bold text-[#0B5C3F]">{data.closeFriends.length ? 'Edit' : 'Add'}</span>
        </button>
        <p className="px-4 pb-2 text-[13px] text-[#65676B]">When you share a status, choose “Close friends” to show it only to them. It is marked with a green star.</p>
      </div>

      <div className="border-t border-[#E4E6EB] py-2">
        <p className="px-4 pb-1 pt-2 text-[13px] font-bold text-[#0B5C3F]">Allow sharing</p>
        <div className="flex min-h-[60px] items-center gap-4 px-4 py-2">
          <span className="min-w-0 flex-1 text-[15px] text-[#1A1A1A]">Let people who can see your status reshare and forward it.</span>
          <Toggle on={data.allowSharing} busy={busy === 'allowSharing'} label="Allow sharing" testId="status-allow-sharing" onChange={on => void save('allowSharing', { allowSharing: on }).catch(() => undefined)} />
        </div>
      </div>

      <div className="border-t border-[#E4E6EB] py-2">
        <p className="px-4 pb-1 pt-2 text-[13px] font-bold text-[#0B5C3F]">Share across apps</p>
        <div className="flex min-h-[60px] items-center gap-4 px-4 py-2">
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] text-[#1A1A1A]">EWorld Story</span>
            <span className="block text-[13px] text-[#65676B]">Automatically share my Echat Chat status to my EWorld story.</span>
          </span>
          <Toggle on={data.toEworld} busy={busy === 'toEworld'} label="Share to EWorld Story" testId="status-to-eworld" onChange={on => void save('toEworld', { toEworld: on }).catch(() => undefined)} />
        </div>
        <p className="px-4 pb-2 text-[13px] text-[#65676B]">It is the same status in both places, seen only by the people your status privacy allows.</p>
      </div>

      {error && <p role="alert" className="mx-4 my-2 text-[13px] font-semibold text-[#C62828]">{error}</p>}
      <p className="flex items-start gap-2 border-t border-[#E4E6EB] px-4 py-4 text-[13px] text-[#65676B]" data-testid="status-privacy-note"><Info size={16} className="mt-0.5 shrink-0" />{PRIVACY_NOTE}</p>

      {editing === 'except' && <ContactPicker title="My contacts except…" hint="These contacts won't see your new statuses." contacts={data.contacts} initial={data.except} saveLabel="Save"
        onSave={ids => save('except', { except: ids, audience: 'except' })} onClose={() => setEditing(null)} />}
      {editing === 'only' && <ContactPicker title="Only share with…" hint="Only these contacts will see your new statuses." contacts={data.contacts} initial={data.only} saveLabel="Save" requireOne
        onSave={ids => save('only', { only: ids, audience: 'only' })} onClose={() => setEditing(null)} />}
      {editing === 'closeFriends' && <ContactPicker title="Close friends" hint="Statuses you share with Close friends are shown only to these people." contacts={data.contacts} initial={data.closeFriends} saveLabel="Save"
        onSave={ids => save('closeFriends', { closeFriends: ids })} onClose={() => setEditing(null)} />}
    </Screen>
  );
};
