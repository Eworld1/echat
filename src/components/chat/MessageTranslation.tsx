import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { CloudOff, Languages, Loader2, RotateCcw, X } from 'lucide-react';
import { useChatSettings } from '../../services/chatSettings';
import { marketCardOf } from '../../../server/messagePreview';
import { autoPauseLeft, cachedTranslation, canTranslate, isTemporary, languageName, loadLanguages, phoneLanguage, resumeTranslation, translateText, type TranslateError, type LanguagesInfo, type TranslateLanguage, type Translation } from '../../services/translation';

/**
 * Translation in Echat Chat only. The TranslateProvider is put around Echat Chat (MessengerApp); the main Echat
 * app never has it, so there nothing here shows. Without the provider every hook below does nothing.
 *  - useMessageTranslation: someone else's message shows its translation (auto-translate, or "Translate" from the
 *    message menu) with "Translated from French · Show original". The message itself is never changed.
 *  - DraftTranslatePanel: translate my message before I send it (I see it and choose "Use translation").
 */
interface TranslateState {
  enabled: boolean;
  /** My language (saved on the account), or the phone's language until I choose one. */
  target: string;
  auto: boolean;
  languages: TranslateLanguage[];
  /** Which services translate, in order ('mymemory', 'claude'…): named in the privacy note. */
  provider: string;
  providers: string[];
  /** Is the translation of this message shown? (my choice for it, else auto-translate) */
  shown(id: string): boolean;
  toggle(id: string): void;
}
const TranslateContext = createContext<TranslateState | null>(null);
export const useTranslateState = () => useContext(TranslateContext);

export const TranslateProvider: React.FC<{ uid: string; children: React.ReactNode }> = ({ uid, children }) => {
  const settings = useChatSettings(uid);
  const [info, setInfo] = useState<LanguagesInfo | null>(null);
  useEffect(() => {
    let alive = true;
    void loadLanguages().then(value => { if (alive) setInfo(value); }).catch(() => { /* offline: try again next start */ });
    return () => { alive = false; };
  }, [uid]);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const languages = useMemo(() => info?.enabled ? info.languages : [], [info]);
  const wanted = settings.translate?.language || phoneLanguage();
  const target = languages.some(item => item.code === wanted) ? wanted : 'en';
  const auto = Boolean(settings.translate?.auto);
  const shown = useCallback((id: string) => choices[id] ?? auto, [choices, auto]);
  const toggle = useCallback((id: string) => setChoices(current => ({ ...current, [id]: !(current[id] ?? auto) })), [auto]);
  const provider = info?.provider || '';
  const providers = useMemo(() => info?.providers || (info?.provider ? [info.provider] : []), [info]);
  const value = useMemo<TranslateState>(() => ({ enabled: languages.length > 0, target, auto, languages, provider, providers, shown, toggle }), [languages, target, auto, provider, providers, shown, toggle]);
  return <TranslateContext.Provider value={value}>{children}</TranslateContext.Provider>;
};

/** The words of a message that can be translated ('' for voice notes, photos without a caption, calls, deleted…). */
export function wordsOf(message: { text?: string; deletedForEveryone?: boolean; viewOnce?: unknown }): string {
  const text = message.text || '';
  if (message.deletedForEveryone || message.viewOnce || text === '[FILE]' || /^\[(VOICE|IMAGE|FILE|CALL)\]/.test(text) || text.startsWith('__echat_') || marketCardOf(text)) return '';
  return text;
}

type Status = { key: string; state: 'loading' } | { key: string; state: 'done'; value: Translation } | { key: string; state: 'error'; message: string };

/**
 * For one message: the text to show and the small "Translated from …" line. Does nothing for my own messages,
 * for messages without words (emoji, photos only) and outside Echat Chat.
 */
export function useMessageTranslation(id: string, text: string, isMine: boolean): { text: string; line: React.ReactNode } {
  const ctx = useContext(TranslateContext);
  const active = Boolean(ctx?.enabled && !isMine && canTranslate(text));
  const on = active && Boolean(ctx?.shown(id));
  const target = ctx?.target || 'en';
  const key = `${target}\n${text}`;
  const [status, setStatus] = useState<Status | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Automatic translation that failed for a moment tries again by itself once translation is back.
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!on) return;
    const hit = cachedTranslation(text, target);
    if (hit) { setStatus({ key, state: 'done', value: hit }); return; }
    let alive = true;
    setStatus({ key, state: 'loading' });
    // Automatic (not asked for this message, and not a Retry): waits quietly while translation is unavailable.
    const auto = Boolean(ctx?.auto) && attempt === 0;
    let later = 0;
    translateText(text, target, { auto })
      .then(value => { if (alive) setStatus({ key, state: 'done', value }); })
      .catch((error: TranslateError) => {
        if (!alive) return;
        setStatus({ key, state: 'error', message: error.message || 'Could not translate.' });
        if (auto && isTemporary(error.code)) later = window.setTimeout(() => setAgain(n => n + 1), autoPauseLeft() + 1500);
      });
    return () => { alive = false; window.clearTimeout(later); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ctx.auto is read once per attempt on purpose
  }, [on, text, target, key, attempt, again]);
  if (!on || !ctx) return { text, line: null };
  const current = status?.key === key ? status : { key, state: 'loading' as const };
  const lineClass = 'mb-0.5 flex flex-wrap items-center gap-x-1 text-[12px] leading-4 text-[#667781]';
  if (current.state === 'loading') {
    return { text, line: <span role="status" data-testid="translate-loading" className={lineClass}><Loader2 size={12} className="animate-spin" />Translating…</span> };
  }
  if (current.state === 'error') {
    // Small and grey (the original message stays as it is), with a Retry that asks again at once.
    return { text, line: <span role="status" data-testid="translate-error" className={lineClass}><CloudOff size={12} />{current.message}
      <button type="button" onClick={() => { resumeTranslation(); setAttempt(n => n + 1); }} data-testid="translate-retry" className="inline-flex items-center gap-0.5 font-semibold text-[#0B5C3F] underline-offset-2 hover:underline"><RotateCcw size={11} />Retry</button>
    </span> };
  }
  if (current.value.same) {
    // Already in my language: nothing to show when it was automatic; a short note when I asked.
    return { text, line: ctx.auto ? null : <span data-testid="translate-same" className={lineClass}><Languages size={12} />Already in {languageName(target)}</span> };
  }
  return {
    text: current.value.text,
    line: <span data-testid="translate-done" className={lineClass}>
      <Languages size={12} className="text-[#0B5C3F]" />Translated from {languageName(current.value.detected)}
      <span aria-hidden="true">·</span>
      <button type="button" onClick={() => ctx.toggle(id)} data-testid="translate-show-original" className="font-semibold text-[#0B5C3F] underline-offset-2 hover:underline">Show original</button>
    </span>
  };
}

/** The message menu's Translate item: only in Echat Chat, only for someone else's message with words. */
export function useTranslateAction(id: string | undefined, text: string, isMine: boolean): { label: string; run: () => void } | null {
  const ctx = useContext(TranslateContext);
  if (!ctx?.enabled || !id || isMine || !canTranslate(text)) return null;
  return { label: ctx.shown(id) ? 'Show original' : 'Translate', run: () => ctx.toggle(id) };
}

/** The service's public name, for notes shown to people. */
export const providerName = (id: string) => ({ google: 'Google Translate', mymemory: 'MyMemory', claude: 'Claude (Anthropic)', libretranslate: 'LibreTranslate' } as Record<string, string>)[id] || 'a translation service';

const DRAFT_LANGUAGE_KEY = 'echat_draft_translate_to';

/** Translate my message before sending: pick a language, see the translation, then use it or keep mine. */
export const DraftTranslatePanel: React.FC<{ text: string; onUse: (text: string) => void; onClose: () => void }> = ({ text, onUse, onClose }) => {
  const ctx = useContext(TranslateContext);
  const [to, setTo] = useState<string>(() => { try { return localStorage.getItem(DRAFT_LANGUAGE_KEY) || ''; } catch { return ''; } });
  const [status, setStatus] = useState<Status | null>(null);
  const [attempt, setAttempt] = useState(0);
  const languages = ctx?.languages || [];
  const key = `${to}\n${text}`;
  useEffect(() => {
    if (!to || !canTranslate(text)) return;
    let alive = true;
    // Still typing: wait until the words stop changing, so every letter does not ask the server again.
    const timer = window.setTimeout(() => {
      setStatus({ key, state: 'loading' });
      // The person may write in any language: the server finds out which one.
      translateText(text, to)
        .then(value => { if (alive) setStatus({ key, state: 'done', value }); })
        .catch((error: Error) => { if (alive) setStatus({ key, state: 'error', message: error.message || 'Could not translate.' }); });
    }, cachedTranslation(text, to) || attempt ? 0 : 600);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [to, text, key, attempt]);
  if (!ctx?.enabled) return null;
  const pick = (code: string) => { setTo(code); try { localStorage.setItem(DRAFT_LANGUAGE_KEY, code); } catch { /* private mode */ } };
  const current = status?.key === key ? status : null;
  return (
    <div data-testid="draft-translate" className="mb-2 rounded-lg border border-[#DADDE1] bg-white p-2.5">
      <div className="mb-2 flex items-center gap-2">
        <Languages size={17} className="text-[#0B5C3F]" />
        <span className="min-w-0 flex-1 text-[13px] font-bold text-[#1A1A1A]">Translate my message to</span>
        <button type="button" onClick={onClose} aria-label="Close translation" className="grid h-8 w-8 place-items-center rounded-full text-[#65676B] hover:bg-[#F0F2F5]"><X size={16} /></button>
      </div>
      <div role="radiogroup" aria-label="Language" className="flex flex-wrap gap-1.5">
        {languages.map(item => (
          <button key={item.code} type="button" role="radio" aria-checked={to === item.code} onClick={() => pick(item.code)} data-language={item.code}
            className={`min-h-9 rounded-full border px-3 text-[13px] font-semibold ${to === item.code ? 'border-[#0B5C3F] bg-[#E7F1EC] text-[#0B5C3F]' : 'border-[#DADDE1] text-[#1A1A1A] hover:bg-[#F0F2F5]'}`}>
            {item.name}{item.beta ? ' (beta)' : ''}
          </button>
        ))}
      </div>
      {!canTranslate(text) && <p className="mt-2 text-[12px] text-[#65676B]">Write some words first.</p>}
      {to && canTranslate(text) && !current && <p role="status" className="mt-2 flex items-center gap-1.5 text-[13px] text-[#65676B]"><Loader2 size={14} className="animate-spin" />Translating…</p>}
      {current?.state === 'loading' &&<p role="status" className="mt-2 flex items-center gap-1.5 text-[13px] text-[#65676B]"><Loader2 size={14} className="animate-spin" />Translating…</p>}
      {current?.state === 'error' && <p role="status" data-testid="draft-translate-error" className="mt-2 flex flex-wrap items-center gap-1.5 text-[13px] text-[#65676B]"><CloudOff size={14} />{current.message} You can still send your own message.
        <button type="button" onClick={() => { resumeTranslation(); setAttempt(n => n + 1); }} data-testid="draft-translate-retry" className="inline-flex items-center gap-1 font-semibold text-[#0B5C3F] underline-offset-2 hover:underline"><RotateCcw size={13} />Retry</button>
      </p>}
      {current?.state === 'done' && (current.value.same
        ? <p className="mt-2 text-[13px] text-[#65676B]" data-testid="draft-translate-same">Your message is already in {languageName(to)}.</p>
        : <>
          <p data-testid="draft-translate-result" className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-[#F0F2F5] px-2.5 py-2 text-[14px] text-[#111B21]" dir={languages.find(item => item.code === to)?.rtl ? 'rtl' : 'auto'} lang={to}>{current.value.text}</p>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="min-h-9 rounded-full px-3 text-[13px] font-semibold text-[#65676B] hover:bg-[#F0F2F5]">Keep mine</button>
            <button type="button" onClick={() => onUse(current.value.text)} data-testid="draft-translate-use" className="min-h-9 rounded-full bg-[#0B5C3F] px-4 text-[13px] font-bold text-white hover:bg-[#094A33]">Use translation</button>
          </div>
        </>)}
      <p className="mt-2 text-[11px] leading-snug text-[#8A8D91]">Machine translation. Check it before you send.</p>
    </div>
  );
};
