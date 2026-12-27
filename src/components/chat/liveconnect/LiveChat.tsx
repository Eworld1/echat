import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Flag, Heart, Pin, PinOff, SendHorizontal, Trash2, UserMinus, UserX, X } from 'lucide-react';
import { LIVE_CONNECT_EVENT, LIVE_REACTIONS, liveConnectApi, newCommentId, type LiveComment, type LiveCommentsPage } from '../../../services/liveConnect';
import { RECONNECTED_EVENT } from '../../../services/connection';
import { friendlyError } from '../../../services/friendlyError';
import { UserAvatar } from '../../UserAvatar';
import { fadeStyle, recentComments, useCommentFade } from './commentFade';

/**
 * Echat Live Connect: live comments and reactions.
 * - A comment shows at once on my phone, is sent once (its id is made here and reused on every retry, so the
 *   server never keeps it twice), and stays as "Not sent · Tap to try again" if the network drops.
 * - After a network drop (or the app coming back), the phone asks for every comment it missed.
 * - Reactions float up the right side; everyone watching sees them (sent out in small batches).
 */
interface Pending { clientId: string; text: string; at: number; failed: boolean }
interface News { type: string; liveId?: string; comment?: LiveComment; commentId?: string; pinned?: LiveComment | null; counts?: Record<string, number> }
export interface Floater { key: number; emoji: string; left: number; delay: number }

export function useLiveComments(liveId: string, initial: Partial<LiveCommentsPage> | undefined, myId: string) {
  const [comments, setComments] = useState<LiveComment[]>(() => initial?.comments || []);
  const [pinned, setPinned] = useState<LiveComment | null>(initial?.pinned || null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const lastSeq = useRef(initial?.lastSeq || Math.max(0, ...(initial?.comments || []).map(item => item.seq)));
  const myTaps = useRef<Record<string, number>>({});
  const floatKey = useRef(1);

  const merge = useCallback((incoming: LiveComment[], deletedIds: string[] = []) => {
    if (!incoming.length && !deletedIds.length) return;
    const gone = new Set(deletedIds);
    setComments(current => {
      const byId = new Map(current.map(item => [item.id, item]));
      for (const item of incoming) byId.set(item.id, item);
      return [...byId.values()].filter(item => !gone.has(item.id)).sort((a, b) => a.seq - b.seq).slice(-300);
    });
    // Mine arrived from the server: the "sending" copy goes.
    const mine = new Set(incoming.filter(item => item.userId === myId).map(item => item.clientId));
    if (mine.size) setPending(current => current.filter(item => !mine.has(item.clientId)));
    for (const item of incoming) lastSeq.current = Math.max(lastSeq.current, item.seq);
  }, [myId]);

  /** Everything missed since the last comment this phone has. */
  const catchUp = useCallback(async () => {
    try {
      const page = await liveConnectApi.comments(liveId, lastSeq.current);
      merge(page.comments, page.deletedIds);
      setPinned(page.pinned);
    } catch { /* still offline: the next reconnect tries again */ }
  }, [liveId, merge]);

  const float = useCallback((emoji: string, count: number) => {
    const made: Floater[] = Array.from({ length: Math.min(count, 6) }, (_, index) => ({ key: floatKey.current++, emoji, left: Math.round(Math.random() * 36), delay: index * 140 }));
    setFloaters(current => [...current, ...made].slice(-40));
    window.setTimeout(() => setFloaters(current => current.filter(item => !made.includes(item))), 2600 + made.length * 140);
  }, []);

  useEffect(() => {
    const onNews = (event: Event) => {
      const news = (event as CustomEvent<News>).detail;
      if (!news || news.liveId !== liveId) return;
      if (news.type === 'live_connect_comment' && news.comment) {
        if (news.comment.seq > lastSeq.current + 1) void catchUp(); // something was missed in between
        merge([news.comment]);
      } else if (news.type === 'live_connect_comment_deleted' && news.commentId) {
        merge([], [news.commentId]);
        setPinned(news.pinned ?? null);
      } else if (news.type === 'live_connect_pinned') setPinned(news.pinned ?? null);
      else if (news.type === 'live_connect_reactions' && news.counts) {
        for (const [emoji, count] of Object.entries(news.counts)) {
          // My own taps already floated on my phone.
          const own = Math.min(count, myTaps.current[emoji] || 0);
          myTaps.current[emoji] = (myTaps.current[emoji] || 0) - own;
          if (count - own > 0) float(emoji, count - own);
        }
      }
    };
    const onBack = () => { void catchUp(); retryAll(); };
    const onVisible = () => { if (!document.hidden) onBack(); };
    window.addEventListener(LIVE_CONNECT_EVENT, onNews);
    window.addEventListener(RECONNECTED_EVENT, onBack);
    window.addEventListener('online', onBack);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener(LIVE_CONNECT_EVENT, onNews);
      window.removeEventListener(RECONNECTED_EVENT, onBack);
      window.removeEventListener('online', onBack);
      document.removeEventListener('visibilitychange', onVisible);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveId, catchUp, merge, float]);

  const sendPending = useCallback(async (item: Pending) => {
    setPending(current => current.map(p => (p.clientId === item.clientId ? { ...p, failed: false } : p)));
    try {
      const saved = await liveConnectApi.comment(liveId, item.clientId, item.text);
      merge([saved.comment]);
      return '';
    } catch (error) {
      const status = Number((error as { status?: number })?.status);
      // Refused for good (too fast, empty): drop it with the reason. Network: keep it to try again.
      if (status === 400 || status === 429 || status === 403 || status === 404) {
        setPending(current => current.filter(p => p.clientId !== item.clientId));
        return friendlyError(error, 'Comment not sent.');
      }
      setPending(current => current.map(p => (p.clientId === item.clientId ? { ...p, failed: true } : p)));
      return '';
    }
  }, [liveId, merge]);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const retryAll = () => { for (const item of pendingRef.current) if (item.failed) void sendPending(item); };

  const send = useCallback((text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!clean) return Promise.resolve('');
    const item: Pending = { clientId: newCommentId(), text: clean, at: Date.now(), failed: false };
    setPending(current => [...current, item]);
    return sendPending(item);
  }, [sendPending]);

  const react = useCallback((emoji: string) => {
    myTaps.current[emoji] = (myTaps.current[emoji] || 0) + 1;
    float(emoji, 1);
    void liveConnectApi.react(liveId, emoji).catch(() => { myTaps.current[emoji] = Math.max(0, (myTaps.current[emoji] || 0) - 1); });
  }, [liveId, float]);

  return { comments, pinned, pending, floaters, send, retry: sendPending, react, catchUp, setPinned, removeLocal: (id: string) => merge([], [id]) };
}

const ago = (at: number, now: number) => {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
};

/**
 * The comments over the video (newest at the bottom), with the pending ones of this phone.
 * They fade away after 8 quiet seconds and come back with the next comment (display only, see commentFade.ts).
 */
export const LiveCommentList: React.FC<{
  comments: LiveComment[]; pending: Pending[]; myId: string; myName: string; myAvatar: string; now: number;
  onOpen: (comment: LiveComment) => void; onRetry: (item: Pending) => void;
}> = ({ comments, pending, myId, myName, myAvatar, now, onOpen, onRetry }) => {
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const fade = useCommentFade(comments.length ? comments[comments.length - 1].seq : 0, pending.length, pending.some(item => item.failed));
  const shown = recentComments(comments, fade.fromSeq);
  useEffect(() => { const el = box.current; if (el && atBottom.current) el.scrollTop = el.scrollHeight; }, [shown.length, pending.length]);
  return (
    <div ref={box} onScroll={event => { const el = event.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      {...fade.handlers} style={fadeStyle(fade.faded)} data-faded={fade.faded ? 'true' : 'false'}
      className="pointer-events-auto max-h-[34dvh] space-y-1.5 overflow-y-auto overscroll-contain pr-1 [scrollbar-width:none]" data-testid="live-comments" aria-live="polite">
      {shown.map(comment => (
        <button key={comment.id} type="button" onClick={() => onOpen(comment)} data-testid="live-comment" data-comment-id={comment.id} className="flex w-fit max-w-full items-start gap-2 rounded-lg bg-black/45 px-2.5 py-1.5 text-left">
          <UserAvatar src={comment.avatar} name={comment.name} size={26} />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 text-[12.5px] leading-tight">
              <span className="truncate font-semibold">{comment.userId === myId ? 'You' : comment.name}</span>
              {comment.role === 'host' && <span className="rounded-[4px] bg-[#0B5C3F] px-1 text-[10px] font-bold leading-[15px]" data-testid="live-comment-host">Host</span>}
              {comment.role === 'guest' && <span className="rounded-[4px] bg-white/25 px-1 text-[10px] font-bold leading-[15px]">Guest</span>}
              <span className="shrink-0 text-white/60">{ago(comment.at, now)}</span>
            </span>
            <span className="block break-words text-[14px] leading-snug" data-testid="live-comment-text">{comment.text}</span>
          </span>
        </button>
      ))}
      {pending.map(item => (
        <button key={item.clientId} type="button" onClick={() => item.failed && onRetry(item)} data-testid="live-comment-pending" data-failed={item.failed ? 'true' : 'false'} className={`flex w-fit max-w-full items-start gap-2 rounded-lg bg-black/45 px-2.5 py-1.5 text-left ${item.failed ? '' : 'opacity-70'}`}>
          <UserAvatar src={myAvatar} name={myName} size={26} />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 text-[12.5px] leading-tight"><span className="font-semibold">You</span><span className={item.failed ? 'text-[#FF8A8A]' : 'text-white/60'}>{item.failed ? 'Not sent · Tap to try again' : 'Sending…'}</span></span>
            <span className="block break-words text-[14px] leading-snug">{item.text}</span>
          </span>
        </button>
      ))}
    </div>
  );
};

/** Comment box + reactions button (viewers and broadcaster). */
export const LiveComposer: React.FC<{ onSend: (text: string) => Promise<string>; onReact: (emoji: string) => void; onNote: (note: string) => void }> = ({ onSend, onReact, onNote }) => {
  const [text, setText] = useState('');
  const [reacting, setReacting] = useState(false);
  const submit = async () => {
    const value = text;
    if (!value.trim()) return;
    setText('');
    const problem = await onSend(value);
    if (problem) onNote(problem);
  };
  return (
    <div className="relative flex items-center gap-2">
      {reacting && (
        <div className="absolute bottom-12 right-0 flex gap-1 rounded-full bg-black/70 px-2 py-1.5" data-testid="live-reaction-row" role="group" aria-label="Reactions">
          {LIVE_REACTIONS.map(emoji => <button key={emoji} type="button" onClick={() => onReact(emoji)} aria-label={`React ${emoji}`} data-testid="live-reaction" className="grid h-10 w-10 place-items-center rounded-full text-[24px] active:scale-90">{emoji}</button>)}
        </div>
      )}
      <form onSubmit={event => { event.preventDefault(); void submit(); }} className="flex h-11 min-w-0 flex-1 items-center rounded-full border border-white/25 bg-black/45 pl-4 pr-1">
        <input value={text} onChange={event => setText(event.target.value.slice(0, 300))} placeholder="Add a comment…" aria-label="Add a comment" data-testid="live-comment-input" enterKeyHint="send" className="min-w-0 flex-1 bg-transparent text-[15px] text-white placeholder:text-white/60 outline-none" />
        {text.trim() && <button type="submit" aria-label="Send comment" data-testid="live-comment-send" className="grid h-9 w-9 place-items-center rounded-full bg-[#0B5C3F]"><SendHorizontal size={17} /></button>}
      </form>
      <button type="button" onClick={() => setReacting(open => !open)} aria-label="Reactions" aria-expanded={reacting} data-testid="live-react" className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${reacting ? 'bg-white text-[#E41E3F]' : 'bg-black/45 text-white'}`}><Heart size={21} fill={reacting ? 'currentColor' : 'none'} /></button>
    </div>
  );
};

/** Reactions rising up the right side, then fading. */
export const LiveFloaters: React.FC<{ floaters: Floater[] }> = ({ floaters }) => (
  <div className="pointer-events-none absolute bottom-28 right-3 z-10 h-[46dvh] w-16" aria-hidden="true" data-testid="live-floaters">
    <style>{'@keyframes ec-live-float{0%{transform:translateY(0) scale(.7);opacity:0}12%{opacity:1;transform:translateY(-20px) scale(1)}100%{transform:translateY(-42dvh) scale(1.05);opacity:0}}'}</style>
    {floaters.map(item => <span key={item.key} data-testid="live-floater" className="absolute bottom-0 text-[28px]" style={{ left: item.left, animation: `ec-live-float 2.4s ease-out ${item.delay}ms both` }}>{item.emoji}</span>)}
  </div>
);

/** The pinned comment, under the top bar. */
export const LivePinned: React.FC<{ pinned: LiveComment; canUnpin: boolean; onUnpin: () => void }> = ({ pinned, canUnpin, onUnpin }) => (
  <div className="flex items-start gap-2 rounded-lg bg-black/60 px-3 py-2 text-[13.5px]" data-testid="live-pinned">
    <Pin size={15} className="mt-0.5 shrink-0 text-white/80" aria-label="Pinned" />
    <span className="min-w-0 flex-1"><span className="font-semibold">{pinned.name}</span> <span className="break-words">{pinned.text}</span></span>
    {canUnpin && <button type="button" onClick={onUnpin} aria-label="Unpin" data-testid="live-unpin" className="-my-1 grid h-7 w-7 shrink-0 place-items-center rounded-full hover:bg-white/10"><PinOff size={15} /></button>}
  </div>
);

const REASONS = ['Nudity or sexual content', 'Violence or threats', 'Hate or harassment', 'Spam or scam', 'Something else'];

/** Report the live / a comment / a viewer: choose a reason, sent to the Echat team. */
export const LiveReportSheet: React.FC<{ title: string; onClose: () => void; onSend: (reason: string) => Promise<void> }> = ({ title, onClose, onSend }) => {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  return (
    <Sheet title={title} onClose={onClose}>
      <p className="px-2 pb-2 text-[14px] text-[#65676B]">The Echat team will look at it. They won't know who reported.</p>
      {REASONS.map(reason => (
        <button key={reason} type="button" disabled={Boolean(busy)} data-testid="live-report-reason" onClick={async () => { setBusy(reason); setError(''); try { await onSend(reason); } catch (e) { setError(friendlyError(e, 'Could not send the report.')); setBusy(''); } }} className="flex min-h-12 w-full items-center rounded-lg px-3 text-left text-[15px] font-medium text-[#1A1A1A] hover:bg-[#F0F2F5] disabled:opacity-60">{busy === reason ? 'Sending…' : reason}</button>
      ))}
      {error && <p className="px-2 pt-2 text-[14px] text-[#C62828]" role="alert">{error}</p>}
    </Sheet>
  );
};

/** What can be done with a comment (depends on who I am). */
export const LiveCommentActions: React.FC<{
  comment: LiveComment; myId: string; isHost: boolean; pinnedId?: string;
  onClose: () => void; onPin: (on: boolean) => void; onDelete: () => void; onRemove: (block: boolean) => void; onReport: () => void;
}> = ({ comment, myId, isHost, pinnedId, onClose, onPin, onDelete, onRemove, onReport }) => {
  const mine = comment.userId === myId;
  const row = 'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium hover:bg-[#F0F2F5]';
  return (
    <Sheet title={mine ? 'Your comment' : comment.name} onClose={onClose}>
      <p className="px-2 pb-2 text-[14px] text-[#65676B] [overflow-wrap:anywhere]">{comment.text}</p>
      {isHost && (pinnedId === comment.id
        ? <button type="button" onClick={() => onPin(false)} data-testid="live-action-unpin" className={`${row} text-[#1A1A1A]`}><PinOff size={19} />Unpin</button>
        : <button type="button" onClick={() => onPin(true)} data-testid="live-action-pin" className={`${row} text-[#1A1A1A]`}><Pin size={19} />Pin comment</button>)}
      {(mine || isHost) && <button type="button" onClick={onDelete} data-testid="live-action-delete" className={`${row} text-[#C62828]`}><Trash2 size={19} />Delete comment</button>}
      {isHost && !mine && <>
        <button type="button" onClick={() => onRemove(false)} data-testid="live-action-remove" className={`${row} text-[#1A1A1A]`}><UserMinus size={19} />Remove {comment.name.split(' ')[0]} from this live</button>
        <button type="button" onClick={() => onRemove(true)} data-testid="live-action-block" className={`${row} text-[#C62828]`}><UserX size={19} />Remove and block</button>
      </>}
      {!mine && <button type="button" onClick={onReport} data-testid="live-action-report" className={`${row} text-[#1A1A1A]`}><Flag size={19} />Report comment</button>}
    </Sheet>
  );
};

/** White bottom sheet over the live (menus, lists, confirmations). */
export const Sheet: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-[310] flex items-end justify-center bg-black/50 sm:items-center" onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()} className="max-h-[80vh] w-full max-w-md overflow-y-auto rounded-t-xl bg-white p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:rounded-xl">
      <div className="mb-1 flex items-center justify-between px-2"><h2 className="text-[17px] font-semibold text-[#1A1A1A]">{title}</h2><button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]"><X size={18} /></button></div>
      {children}
    </div>
  </div>
);

/** Invite friends to watch (the broadcaster, or a viewer when the broadcaster allowed it). */
export const LiveInviteSheet: React.FC<{ liveId: string; friendIds: string[]; onClose: () => void; onDone: (count: number) => void }> = ({ liveId, friendIds, onClose, onDone }) => {
  const [people, setPeople] = useState<{ id: string; name: string; avatar?: string }[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const wanted = new Set(friendIds);
    void import('../../../services/api').then(({ api }) => api.getUsers()).then(users => {
      if (alive) setPeople(users.filter(user => wanted.has(user.id)).map(user => ({ id: user.id, name: user.name, avatar: user.avatar })).sort((a, b) => a.name.localeCompare(b.name)));
    }).catch(() => { if (alive) setPeople([]); });
    return () => { alive = false; };
  }, [friendIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = async () => {
    setBusy(true); setError('');
    try { onDone((await liveConnectApi.invite(liveId, [...picked])).invited.length); }
    catch (e) { setError(friendlyError(e, 'Could not send the invitation.')); setBusy(false); }
  };
  return (
    <Sheet title="Invite friends to watch" onClose={onClose}>
      {people === null
        ? <p className="px-2 py-4 text-[14px] text-[#65676B]">Loading your friends…</p>
        : people.length === 0
          ? <p className="px-2 py-4 text-[14px] text-[#65676B]">Friends you add on Echat show here.</p>
          : <ul data-testid="live-invite-list">{people.map(person => (
            <li key={person.id}>
              <button type="button" role="checkbox" aria-checked={picked.has(person.id)} onClick={() => setPicked(current => { const next = new Set(current); if (next.has(person.id)) next.delete(person.id); else next.add(person.id); return next; })} data-testid="live-invite-person" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-[#F0F2F5]">
                <UserAvatar src={person.avatar} name={person.name} size={36} />
                <span className="min-w-0 flex-1 truncate text-[15px] text-[#1A1A1A]">{person.name}</span>
                <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${picked.has(person.id) ? 'border-transparent bg-[#0B5C3F] text-white' : 'border-[#BCC0C4]'}`}>{picked.has(person.id) && <Check size={14} strokeWidth={3} />}</span>
              </button>
            </li>
          ))}</ul>}
      {error && <p className="px-2 pt-2 text-[14px] text-[#C62828]" role="alert">{error}</p>}
      <button type="button" onClick={() => void send()} disabled={!picked.size || busy} data-testid="live-invite-send" className="mt-3 h-12 w-full rounded-lg bg-[#0B5C3F] text-[16px] font-semibold text-white disabled:opacity-50">{busy ? 'Sending…' : picked.size ? `Invite ${picked.size}` : 'Choose friends'}</button>
    </Sheet>
  );
};
