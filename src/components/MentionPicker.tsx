import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import type { User } from '../types';
import { initialsAvatar } from '../utils/avatar';
import { loadMentionPeople, mentionText, rememberMention } from '../utils/mentions';

type Field = HTMLInputElement | HTMLTextAreaElement;
const MAX_SHOWN = 6;
const NO_BREAK = '\u00A0';
const normal = (text: string) => text.replace(/[\s\u00A0]+/g, ' ').trim().toLowerCase();

/**
 * Type "@" in a post, comment, caption or story → a list of people pops up at once (friends first).
 * Typing more letters narrows it ("@Eld" → everyone with "Eld" in their name). Tapping a name puts
 * "@Name" in the text (shown blue once posted). Usage:
 *   const mention = useMentions(text, setText);
 *   <textarea ref={mention.ref} … onKeyDown={e => { if (mention.onKeyDown(e)) return; … }} />
 *   {mention.popup}
 */
export function useMentions<T extends Field>(value: string, setValue: (next: string) => void, existingRef?: React.RefObject<T | null>) {
  const ownRef = useRef<T | null>(null);
  const ref = (existingRef || ownRef) as React.RefObject<T | null>;
  const { user } = useAuth();
  const [people, setPeople] = useState<User[]>([]);
  const [query, setQuery] = useState<string | null>(null);
  const [anchor, setAnchor] = useState(0);
  const [active, setActive] = useState(0);
  const [box, setBox] = useState<DOMRect | null>(null);
  const pickedAt = useRef(-1);

  const check = useCallback(() => {
    const field = ref.current;
    if (!field || document.activeElement !== field) { setQuery(null); return; }
    const caret = field.selectionStart ?? field.value.length;
    const before = field.value.slice(0, caret);
    const match = before.match(/(?:^|[\s(])@([^\s@#\u00A0][^@#\n]{0,29}|)$/u);
    // Closed: no "@" being typed, a finished mention (has the no-break space), or 4+ words after "@".
    if (!match || match[1].includes(NO_BREAK) || match[1].trim().split(/\s+/).length > 3) { setQuery(null); return; }
    const start = caret - match[1].length - 1;
    if (pickedAt.current === start) { setQuery(null); return; } // the name just picked
    setAnchor(start);
    setQuery(match[1]);
    setBox(field.getBoundingClientRect());
  }, [ref]);

  useEffect(() => {
    if (pickedAt.current >= 0 && value[pickedAt.current] !== '@') pickedAt.current = -1;
    check();
  }, [value, check]);

  useEffect(() => {
    if (query === null || people.length) return;
    let alive = true;
    void loadMentionPeople(() => api.getUsers()).then(list => { if (alive) setPeople(list); });
    return () => { alive = false; };
  }, [query, people.length]);

  const shown = useMemo(() => {
    if (query === null) return [];
    const friends = new Set(user?.friends || []);
    const q = normal(query);
    return people
      .filter(person => person.id !== user?.id && !person.isBlocked && (!q || normal(person.name).includes(q)))
      .sort((a, b) => Number(friends.has(b.id)) - Number(friends.has(a.id)) || Number(normal(b.name).startsWith(q)) - Number(normal(a.name).startsWith(q)) || a.name.localeCompare(b.name))
      .slice(0, MAX_SHOWN);
  }, [people, query, user?.friends, user?.id]);

  useEffect(() => { setActive(0); }, [query]);

  const pick = useCallback((person: User) => {
    const field = ref.current;
    const caret = field?.selectionStart ?? value.length;
    const insert = `${mentionText(person.name)} `;
    const next = value.slice(0, anchor) + insert + value.slice(caret);
    rememberMention(person);
    pickedAt.current = anchor;
    setValue(next);
    setQuery(null);
    const at = anchor + insert.length;
    window.requestAnimationFrame(() => { if (field) { field.focus(); field.setSelectionRange(at, at); } });
  }, [anchor, ref, setValue, value]);

  /** Arrow keys / Enter / Escape while the list is open. Returns true when the key was used. */
  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (query === null || !shown.length) return false;
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => (index + 1) % shown.length); return true; }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => (index - 1 + shown.length) % shown.length); return true; }
    if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); pick(shown[Math.min(active, shown.length - 1)]); return true; }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setQuery(null); return true; }
    return false;
  }, [active, pick, query, shown]);

  // Follow the caret when the person clicks / moves inside the box, and close when they leave it.
  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    const later = () => window.setTimeout(check, 0);
    const blur = () => window.setTimeout(() => { if (document.activeElement !== field) setQuery(null); }, 150);
    field.addEventListener('click', later);
    field.addEventListener('keyup', later);
    field.addEventListener('focus', later);
    field.addEventListener('blur', blur);
    return () => { field.removeEventListener('click', later); field.removeEventListener('keyup', later); field.removeEventListener('focus', later); field.removeEventListener('blur', blur); };
  });

  useLayoutEffect(() => {
    if (query === null) return;
    const move = () => { if (ref.current) setBox(ref.current.getBoundingClientRect()); };
    window.addEventListener('resize', move);
    window.addEventListener('scroll', move, true);
    return () => { window.removeEventListener('resize', move); window.removeEventListener('scroll', move, true); };
  }, [query, ref]);

  const open = query !== null && shown.length > 0 && box !== null;
  let popup: React.ReactNode = null;
  if (open && box) {
    const width = Math.min(320, Math.max(240, box.width));
    const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
    const listHeight = shown.length * 52 + 8;
    const below = window.innerHeight - box.bottom > listHeight + 12 || box.top < listHeight + 12;
    const style: React.CSSProperties = below ? { left, width, top: box.bottom + 4 } : { left, width, bottom: window.innerHeight - box.top + 4 };
    popup = createPortal(
      <ul role="listbox" aria-label="Tag someone" className="fixed z-[10000] overflow-hidden rounded-xl border border-[#DADDE1] bg-white py-1 text-[#1A1A1A] shadow-lg" style={style}>
        {shown.map((person, index) => (
          <li key={person.id} role="option" aria-selected={index === active}>
            <button
              type="button"
              onMouseDown={event => event.preventDefault()}
              onClick={() => pick(person)}
              onMouseEnter={() => setActive(index)}
              className={`flex h-[52px] w-full items-center gap-3 px-3 text-left ${index === active ? 'bg-[#F0F2F5]' : 'bg-white'}`}
            >
              <img src={person.avatar || initialsAvatar(person.name)} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{person.name}</span>
                {user?.friends?.includes(person.id) && <span className="block text-xs text-[#65676B]">Friend</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>,
      document.body
    );
  }

  return { ref, onKeyDown, popup, open };
}
