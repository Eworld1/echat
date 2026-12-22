/**
 * Echat Chat > Chats > (+) New chat, iPhone style: search, then New group · New channel · New status · Find
 * people on Echat, your recent chats, and all your contacts A–Z. Each action opens the existing feature
 * (the same New group sheet, the Channels tab's New channel, the Updates tab's Create story, Echat Friends).
 */
import React, { useMemo, useState } from 'react';
import { ChevronRight, CircleDashed, Radio, Search, UserPlus, Users, X } from 'lucide-react';
import { UserAvatar } from '../../components/UserAvatar';
import { newChatAction } from '../../services/statusPrivacy';

export interface NewChatPerson { id: string; name: string; avatar?: string }

const Action: React.FC<{ icon: React.ElementType; label: string; text?: string; onClick: () => void; testId?: string }> = ({ icon: Icon, label, text, onClick, testId }) => (
  <button type="button" onClick={onClick} data-testid={testId} className="flex min-h-[56px] w-full items-center gap-3 px-4 text-left transition-colors active:bg-[#E4E6EB] hover:bg-[#F0F2F5]">
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F3EE] text-[#0B5C3F]"><Icon size={20} strokeWidth={2.2} /></span>
    <span className="min-w-0 flex-1 border-b border-[#F0F2F5] py-3">
      <span className="block text-[16px] font-semibold text-[#1A1A1A]">{label}</span>
      {text && <span className="block text-[12.5px] text-[#65676B]">{text}</span>}
    </span>
    <ChevronRight size={18} className="text-[#BCC0C4]" />
  </button>
);

const PersonRow: React.FC<{ person: NewChatPerson; onPick: () => void; testId?: string }> = ({ person, onPick, testId }) => (
  <button type="button" onClick={onPick} data-testid={testId} className="flex min-h-[60px] w-full items-center gap-3 px-4 text-left transition-colors active:bg-[#E4E6EB] hover:bg-[#F0F2F5]">
    <UserAvatar src={person.avatar} name={person.name} size={42} />
    <span className="min-w-0 flex-1 truncate border-b border-[#F0F2F5] py-4 text-[16px] text-[#1A1A1A]">{person.name}</span>
  </button>
);

export const NewChatScreen: React.FC<{
  contacts: NewChatPerson[];
  /** My friends: listed first, A–Z (everyone else on Echat below them). */
  friendIds: string[];
  recent: NewChatPerson[];
  loading: boolean;
  onPick: (person: NewChatPerson) => void;
  onNewGroup: () => void;
  onClose: () => void;
}> = ({ contacts, friendIds, recent, loading, onPick, onNewGroup, onClose }) => {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const found = useMemo(() => (q ? contacts.filter(person => (person.name || '').toLowerCase().includes(q)) : contacts), [contacts, q]);
  const friendSet = useMemo(() => new Set(friendIds), [friendIds]);
  const friends = useMemo(() => found.filter(person => friendSet.has(person.id)), [found, friendSet]);
  const others = useMemo(() => found.filter(person => !friendSet.has(person.id)).sort((a, b) => (a.name || '').localeCompare(b.name || '')).slice(0, 100), [found, friendSet]);
  // Friends A–Z, under their first letter (like the iPhone contacts list).
  const sections = useMemo(() => {
    const map = new Map<string, NewChatPerson[]>();
    for (const person of [...friends].sort((a, b) => (a.name || '').localeCompare(b.name || ''))) {
      const letter = /^[a-z]/i.test(person.name || '') ? person.name[0].toUpperCase() : '#';
      map.set(letter, [...(map.get(letter) || []), person]);
    }
    return [...map.entries()];
  }, [friends]);
  const act = (action: 'channel' | 'status' | 'find-people') => { onClose(); newChatAction(action); };
  return (
    <div className="flex min-h-full flex-col" data-testid="new-chat-screen">
      <div className="sticky top-0 z-10 bg-white px-4 pb-2 pt-[max(8px,env(safe-area-inset-top))]">
        <div className="flex items-center justify-between py-1">
          <button type="button" onClick={onClose} aria-label="Back to chats" data-testid="new-chat-cancel" className="text-[16px] font-semibold text-[#0B5C3F]">Cancel</button>
          <h2 className="text-[17px] font-bold text-[#1A1A1A]">New chat</h2>
          <span className="w-14" />
        </div>
        <label className="mt-1 flex h-10 items-center gap-2 rounded-xl bg-[#F0F2F5] px-3">
          <Search size={17} className="text-[#65676B]" />
          <input value={query} onChange={event => setQuery(event.target.value)} type="search" placeholder="Search name" aria-label="Search contacts" data-testid="new-chat-search" className="min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-[#65676B]" />
          {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="grid h-6 w-6 place-items-center rounded-full bg-[#BCC0C4] text-white"><X size={13} /></button>}
        </label>
      </div>
      {!q && <div className="mx-3 mt-1 overflow-hidden rounded-2xl bg-white ring-1 ring-[#E4E6EB]">
        <Action icon={Users} label="New group" onClick={onNewGroup} testId="new-group" />
        <Action icon={Radio} label="New channel" text="Share updates with your followers" onClick={() => act('channel')} testId="new-chat-channel" />
        <Action icon={CircleDashed} label="New status" text="Photo, video, voice or text for 24 hours" onClick={() => act('status')} testId="new-chat-status" />
        <Action icon={UserPlus} label="Find people on Echat" text="Add friends to chat with them here" onClick={() => act('find-people')} testId="new-chat-find-people" />
      </div>}
      {!q && recent.length > 0 && <>
        <p className="px-4 pb-1 pt-5 text-[13px] font-semibold uppercase tracking-wide text-[#65676B]">Recent chats</p>
        <div data-testid="new-chat-recent">{recent.slice(0, 5).map(person => <PersonRow key={person.id} person={person} onPick={() => onPick(person)} />)}</div>
      </>}
      <p className="px-4 pb-1 pt-5 text-[13px] font-semibold uppercase tracking-wide text-[#65676B]">{q ? 'Your friends' : 'Your friends on Echat'}</p>
      {loading && <p className="px-4 py-6 text-center text-sm text-[#65676B]">Loading contacts…</p>}
      {!loading && contacts.length === 0 && <p className="px-6 py-8 text-center text-[14px] text-[#65676B]">No contacts yet. Tap “Find people on Echat” to add friends.</p>}
      {!loading && contacts.length > 0 && found.length === 0 && <p className="px-6 py-6 text-center text-[14px] text-[#65676B]">No one matches “{query.trim()}”.</p>}
      {!loading && contacts.length > 0 && friends.length === 0 && found.length > 0 && !q && <p className="px-6 py-3 text-center text-[13px] text-[#65676B]">No friends yet. You can still message the people below.</p>}
      {sections.map(([letter, people]) => <div key={letter}>
        <p className="bg-[#F7F8FA] px-4 py-0.5 text-[13px] font-bold text-[#0B5C3F]">{letter}</p>
        {people.map(person => <PersonRow key={person.id} person={person} onPick={() => onPick(person)} testId="new-chat-contact" />)}
      </div>)}
      {others.length > 0 && <>
        <p className="px-4 pb-1 pt-5 text-[13px] font-semibold uppercase tracking-wide text-[#65676B]">More people on Echat</p>
        {others.map(person => <PersonRow key={person.id} person={person} onPick={() => onPick(person)} testId="new-chat-person" />)}
      </>}
      <div className="h-24" />
    </div>
  );
};
