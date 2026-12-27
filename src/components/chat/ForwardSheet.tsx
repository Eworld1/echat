import React, { useMemo, useState } from 'react';
import { Bookmark, Check, Loader2, Search, Send, X } from 'lucide-react';
import { UserAvatar } from '../UserAvatar';
import { useBackButton } from '../../hooks/useBackButton';
import type { User } from '../../types';

const MAX_TARGETS = 5;

/** Echat Chat: my own chat for notes, photos, files and forwarded messages. */
export const SELF_CHAT_NAME = 'You (Message yourself)';
/** Its picture: a green circle with a bookmark (so it never looks like a chat with someone). */
export const SelfChatAvatar: React.FC<{ size?: number }> = ({ size = 44 }) => (
  <span data-testid="self-chat-avatar" aria-hidden="true" className="grid shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white" style={{ width: size, height: size }}>
    <Bookmark size={Math.round(size * 0.45)} strokeWidth={2.4} />
  </span>
);

/**
 * Forward (WhatsApp style): choose up to 5 chats or friends, then Send. Each gets its own copy, marked
 * "Forwarded". `onSend` sends to one person and throws if that send fails.
 */
export const ForwardSheet: React.FC<{
  preview: string;
  people: User[];
  onSend: (person: User) => Promise<void>;
  onClose: () => void;
  /** Echat Chat: me, shown first as "You (Message yourself)". */
  self?: User;
  /** Over a full-screen live: above it. */
  onTop?: boolean;
  /** The sheet's title (default "Forward to…"). */
  title?: string;
}> = ({ preview, people, onSend, onClose, self, onTop, title = 'Forward to…' }) => {
  useBackButton(true, onClose);
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<User[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ sent: number; failed: string[] } | null>(null);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const others = people.filter(person => person.id !== self?.id && (!q || (person.name || '').toLowerCase().includes(q))).slice(0, 60);
    const selfMatches = self && (!q || SELF_CHAT_NAME.toLowerCase().includes(q) || (self.name || '').toLowerCase().includes(q));
    return selfMatches ? [self, ...others] : others;
  }, [people, query, self]);
  const nameOf = (person: User) => (person.id === self?.id ? SELF_CHAT_NAME : person.name);
  const toggle = (person: User) => setChosen(current => current.some(item => item.id === person.id)
    ? current.filter(item => item.id !== person.id)
    : current.length >= MAX_TARGETS ? current : [...current, person]);
  const send = async () => {
    if (!chosen.length || busy) return;
    setBusy(true);
    let sent = 0;
    const failed: string[] = [];
    for (const person of chosen) {
      try { await onSend(person); sent += 1; } catch { failed.push(nameOf(person)); }
    }
    setBusy(false);
    setResult({ sent, failed });
    if (!failed.length) window.setTimeout(onClose, 900);
  };
  return (
    <div className={`fixed inset-0 ${onTop ? 'z-[340]' : 'z-[125]'} flex items-end justify-center bg-black/40 sm:items-center`} onClick={onClose} role="presentation">
      <section role="dialog" aria-modal="true" aria-label="Forward message" data-testid="forward-sheet" onClick={event => event.stopPropagation()} className="flex max-h-[85dvh] w-full max-w-md flex-col rounded-t-xl bg-white pb-[env(safe-area-inset-bottom)] sm:rounded-xl">
        <header className="flex items-center gap-2 border-b border-[#E4E6EB] px-4 py-3">
          <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={20} /></button>
        </header>
        <p className="truncate px-4 pt-2 text-[13px] text-[#65676B]">{preview}</p>
        <label className="mx-3 my-2 flex h-10 items-center gap-2 rounded-full bg-[#F0F2F5] px-3">
          <Search size={17} className="text-[#65676B]" />
          <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search chats and friends" aria-label="Search chats and friends" className="min-w-0 flex-1 bg-transparent text-[15px] outline-none" />
        </label>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2">
          {shown.length === 0 && <li className="px-3 py-6 text-center text-[14px] text-[#65676B]">No chats or friends found.</li>}
          {shown.map(person => {
            const on = chosen.some(item => item.id === person.id);
            return (
              <li key={person.id}>
                <button type="button" onClick={() => toggle(person)} aria-pressed={on} data-testid={person.id === self?.id ? 'forward-self' : 'forward-person'} className="flex min-h-[60px] w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-[#F0F2F5]">
                  {person.id === self?.id ? <SelfChatAvatar size={44} /> : <UserAvatar src={person.avatar} name={person.name} size={44} />}
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[#1A1A1A]">{nameOf(person)}</span>
                  <span className={`grid h-6 w-6 place-items-center rounded-full border-2 ${on ? 'border-[#0B5C3F] bg-[#0B5C3F] text-white' : 'border-[#BCC0C4]'}`}>{on && <Check size={14} strokeWidth={3} />}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <footer className="flex items-center gap-3 border-t border-[#E4E6EB] px-4 py-3">
          <p className="min-w-0 flex-1 truncate text-[14px] text-[#65676B]">
            {result ? (result.failed.length ? `Not sent to ${result.failed.join(', ')}. Check your internet and try again.` : `Sent to ${result.sent} ${result.sent === 1 ? 'chat' : 'chats'}.`)
              : chosen.length ? chosen.map(person => (person.id === self?.id ? 'You' : person.name.split(' ')[0])).join(', ') : `Choose up to ${MAX_TARGETS}`}
          </p>
          <button type="button" onClick={() => void send()} disabled={!chosen.length || busy} aria-label="Send" data-testid="forward-send" className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white disabled:opacity-50">
            {busy ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />}
          </button>
        </footer>
      </section>
    </div>
  );
};
