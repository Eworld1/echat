import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Send, ShieldQuestion, Sparkles, ThumbsDown, ThumbsUp } from 'lucide-react';
import { api } from '../../services/api';
import { useBackButton } from '../../hooks/useBackButton';

type Msg = { key: string; role: 'user' | 'ai'; text: string; id?: string; feedback?: 'up' | 'down' | null; askedAdmin?: boolean; past?: boolean };

const QUICK = ['How to Go Live?', 'How to Sell?', 'Write a Caption', 'How to Post?', 'How to Change Profile Pic?'];
const QUICK_QUESTION: Record<string, string> = {
  'Write a Caption': 'Write a short caption for my photo with friends at Lumley Beach.',
  'How to Change Profile Pic?': 'How do I change my profile picture?'
};

export const AiAvatar: React.FC<{ size?: number }> = ({ size = 40 }) => (
  <span className="grid shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white" style={{ width: size, height: size }} aria-hidden="true">
    <Sparkles size={Math.round(size * 0.48)} strokeWidth={2.2} />
  </span>
);

/** Ask eChat AI: a WhatsApp-style chat with the eChat helper (answers come from /api/ask-echat). */
export const AskEchatChat: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useBackButton(true, onClose, 'ask-echat');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState(false);
  const [loadingPast, setLoadingPast] = useState(true);
  const [copiedKey, setCopiedKey] = useState('');
  const [toast, setToast] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let alive = true;
    void api.askEchat<{ items: Array<{ id: string; question: string; answer: string; feedback: 'up' | 'down' | null }> }>('history', {}, 'GET').then(result => {
      if (!alive) return;
      const past = [...result.items].reverse().flatMap(item => [
        { key: `pq-${item.id}`, role: 'user' as const, text: item.question, past: true },
        { key: `pa-${item.id}`, role: 'ai' as const, text: item.answer, id: item.id, feedback: item.feedback, past: true }
      ]);
      setMessages(current => [...past, ...current]);
    }).catch(() => {}).finally(() => { if (alive) setLoadingPast(false); });
    return () => { alive = false; };
  }, []);
  useEffect(() => { listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' }); }, [messages.length, typing]);
  useEffect(() => { if (!toast) return; const timer = window.setTimeout(() => setToast(''), 2200); return () => window.clearTimeout(timer); }, [toast]);

  const ask = async (raw: string) => {
    const question = raw.trim().slice(0, 500);
    if (!question || typing) return;
    setDraft('');
    const stamp = `${Date.now()}`;
    setMessages(current => [...current, { key: `q-${stamp}`, role: 'user', text: question }]);
    setTyping(true);
    try {
      const result = await api.askEchat<{ id: string; answer: string }>('ask', { question });
      setMessages(current => [...current, { key: `a-${stamp}`, role: 'ai', text: result.answer, id: result.id, feedback: null }]);
    } catch (error) {
      // Show the server's own friendly notes (daily limit, wait 5 s, resting); never technical errors.
      const note = error instanceof Error && /limit|wait small|resting/i.test(error.message) ? error.message : 'Ask eChat no fit answer now. Check your internet and try again small.';
      if (!(error instanceof Error && /limit|wait small|resting/i.test(error.message))) console.error('[Ask eChat]', error);
      setMessages(current => [...current, { key: `e-${stamp}`, role: 'ai', text: note }]);
    } finally {
      setTyping(false);
      inputRef.current?.focus();
    }
  };
  const feedback = (msg: Msg, value: 'up' | 'down') => {
    if (!msg.id) return;
    setMessages(current => current.map(item => item.key === msg.key ? { ...item, feedback: value } : item));
    void api.askEchat('feedback', { id: msg.id, value }).catch(() => {});
    setToast(value === 'up' ? 'Thanks! Glad e help.' : 'Thanks. We go do better.');
  };
  const copy = async (msg: Msg) => {
    try { await navigator.clipboard.writeText(msg.text); setCopiedKey(msg.key); window.setTimeout(() => setCopiedKey(''), 1500); } catch { setToast('Could not copy'); }
  };
  const askAdmin = (msg: Msg) => {
    if (!msg.id || msg.askedAdmin) return;
    setMessages(current => current.map(item => item.key === msg.key ? { ...item, askedAdmin: true } : item));
    void api.askEchat('ask-admin', { id: msg.id }).then(() => setToast('Sent to eChat Admin')).catch(() => setToast('Could not send to Admin'));
  };
  const firstNew = messages.findIndex(msg => !msg.past);
  const hasPast = messages.some(msg => msg.past);

  return (
    <div className="ec-human fixed inset-0 z-[70] flex flex-col bg-[#F0F2F5] text-[#1A1A1A]" role="dialog" aria-label="Ask eChat AI">
      <header className="flex items-center gap-3 bg-white px-2 py-2.5 shadow-[0_1px_0_#DADDE1]">
        <button type="button" onClick={onClose} aria-label="Close Ask eChat" className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-[#F0F2F5]"><ArrowLeft size={22} /></button>
        <AiAvatar size={40} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] font-semibold">Ask eChat AI</h2>
          <p className="truncate text-xs text-[#65676B]"><span className="text-[#0B5C3F]">Online • Replies instantly</span> · Your eChat Helper</p>
        </div>
      </header>

      <nav aria-label="Quick questions" className="flex gap-2 overflow-x-auto bg-white px-3 pb-2.5 pt-1 [scrollbar-width:none]">
        {QUICK.map(label => <button key={label} type="button" disabled={typing} onClick={() => void ask(QUICK_QUESTION[label] || label)} className="h-9 shrink-0 rounded-full border border-[#DADDE1] bg-white px-3.5 text-sm font-semibold text-[#0B5C3F] hover:bg-[#E7F1EC] disabled:opacity-50">{label}</button>)}
      </nav>

      <div ref={listRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-4" aria-live="polite">
        {loadingPast && <p className="text-center text-xs text-[#65676B]">Loading your past chats…</p>}
        {hasPast && <p className="mx-auto w-fit rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#65676B]">Your past Ask eChat chats</p>}
        {!loadingPast && !messages.length && <div className="mx-auto mt-6 max-w-sm rounded-lg bg-white p-4 text-center">
          <div className="mx-auto w-fit"><AiAvatar size={48} /></div>
          <p className="mt-2 font-semibold">Kushe! I am Ask eChat.</p>
          <p className="mt-1 text-sm text-[#65676B]">I help you use eChat, write captions and bios, and price things you want to sell. Tap a question above or type yours.</p>
        </div>}
        {messages.map((msg, index) => (
          <React.Fragment key={msg.key}>
            {hasPast && index === firstNew && <p className="mx-auto w-fit rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#65676B]">Today</p>}
            {msg.role === 'user' ? (
              <div className="flex justify-end"><p className="max-w-[82%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[#0B5C3F] px-3.5 py-2 text-[15px] text-white">{msg.text}</p></div>
            ) : (
              <div className="flex items-start gap-2">
                <span className="mt-1"><AiAvatar size={28} /></span>
                <div className="max-w-[82%]">
                  <div className="rounded-2xl rounded-bl-md bg-white px-3.5 py-2 shadow-[0_1px_0_#DADDE1]">
                    <p className="text-[11px] font-semibold text-[#0B5C3F]">Ask eChat AI</p>
                    <p className="whitespace-pre-wrap break-words text-[15px] leading-snug">{msg.text}</p>
                  </div>
                  {msg.id && <div className="mt-1 flex flex-wrap gap-1" aria-label="Answer actions">
                    <button type="button" onClick={() => feedback(msg, 'up')} aria-pressed={msg.feedback === 'up'} className={`flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-semibold ${msg.feedback === 'up' ? 'bg-[#0B5C3F] text-white' : 'bg-white text-[#65676B]'}`}><ThumbsUp size={12} />Helpful</button>
                    <button type="button" onClick={() => feedback(msg, 'down')} aria-pressed={msg.feedback === 'down'} className={`flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-semibold ${msg.feedback === 'down' ? 'bg-[#1A1A1A] text-white' : 'bg-white text-[#65676B]'}`}><ThumbsDown size={12} />Not helpful</button>
                    <button type="button" onClick={() => void copy(msg)} className="flex h-7 items-center gap-1 rounded-full bg-white px-2.5 text-xs font-semibold text-[#65676B]">{copiedKey === msg.key ? <Check size={12} /> : <Copy size={12} />}{copiedKey === msg.key ? 'Copied' : 'Copy'}</button>
                    <button type="button" onClick={() => askAdmin(msg)} disabled={msg.askedAdmin} className="flex h-7 items-center gap-1 rounded-full bg-white px-2.5 text-xs font-semibold text-[#65676B] disabled:opacity-60"><ShieldQuestion size={12} />{msg.askedAdmin ? 'Sent to Admin' : 'Ask Admin'}</button>
                  </div>}
                </div>
              </div>
            )}
          </React.Fragment>
        ))}
        {typing && <div className="flex items-end gap-2" role="status"><AiAvatar size={28} /><p className="rounded-2xl rounded-bl-md bg-white px-3.5 py-2 text-sm italic text-[#65676B]">Ask eChat is typing…</p></div>}
      </div>

      <form onSubmit={event => { event.preventDefault(); void ask(draft); }} className="flex items-center gap-2 bg-white p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-1px_0_#DADDE1]">
        <input ref={inputRef} value={draft} onChange={event => setDraft(event.target.value.slice(0, 500))} placeholder="Ask eChat anything..." aria-label="Ask eChat anything" className="h-11 min-w-0 flex-1 rounded-full bg-[#F0F2F5] px-4 text-[15px] outline-none focus:ring-2 focus:ring-[#0B5C3F]/30" />
        <button type="submit" disabled={!draft.trim() || typing} aria-label="Send" className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#0B5C3F] text-white disabled:opacity-40"><Send size={18} /></button>
      </form>
      {toast && <p role="status" className="fixed bottom-20 left-1/2 z-[71] -translate-x-1/2 rounded-lg bg-[#1A1A1A] px-4 py-2.5 text-sm font-semibold text-white">{toast}</p>}
    </div>
  );
};
