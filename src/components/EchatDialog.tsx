import React, { useEffect, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Check, Copy } from 'lucide-react';
import { cleanMessage } from '../services/friendlyError';

/**
 * eChat's own pop-ups. The app never uses the browser's alert() / confirm() / prompt(), which show
 * "echat-ivory.vercel.app says". Use these instead:
 *   if (!(await echatConfirm({ title: 'Delete post?', message: '…', confirmLabel: 'Delete' }))) return;
 *   echatAlert('Could not send. Please try again.');
 *   echatCopyLink(url);
 * The box mounts itself on first use, so it works on every screen (main app and Messenger).
 */

interface ConfirmRequest { id: number; kind: 'confirm'; title: string; message: string; confirmLabel: string; cancelLabel: string; danger: boolean; resolve: (ok: boolean) => void }
interface CopyRequest { id: number; kind: 'copy'; title: string; link: string; resolve: (ok: boolean) => void }
type Request = ConfirmRequest | CopyRequest;

let root: Root | null = null;
let pushRequest: ((request: Request) => void) | null = null;
let showToast: ((message: string) => void) | null = null;
const waiting: Request[] = [];
let nextId = 0;
const waitingToasts: string[] = [];

function ensureHost() {
  if (root || typeof document === 'undefined') return;
  const container = document.createElement('div');
  container.id = 'echat-dialog-root';
  document.body.appendChild(container);
  root = createRoot(container);
  root.render(<DialogHost />);
}

export function echatConfirm(options: string | { title?: string; message: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }): Promise<boolean> {
  const value = typeof options === 'string' ? { message: options } : options;
  return new Promise(resolve => {
    const request: ConfirmRequest = {
      id: ++nextId,
      kind: 'confirm',
      title: value.title || 'Are you sure?',
      message: value.message,
      confirmLabel: value.confirmLabel || 'OK',
      cancelLabel: value.cancelLabel || 'Cancel',
      danger: Boolean(value.danger),
      resolve
    };
    ensureHost();
    if (pushRequest) pushRequest(request); else waiting.push(request);
  });
}

/** A short message at the bottom of the screen (disappears by itself). */
export function echatAlert(message: string) {
  if (!message) return;
  message = cleanMessage(message); // never show service names or server words
  ensureHost();
  if (showToast) showToast(message); else waitingToasts.push(message);
}

/** Shows a link with a Copy button (when the phone blocks automatic copying). */
export function echatCopyLink(link: string, title = 'Copy this link'): Promise<boolean> {
  return new Promise(resolve => {
    const request: CopyRequest = { id: ++nextId, kind: 'copy', title, link, resolve };
    ensureHost();
    if (pushRequest) pushRequest(request); else waiting.push(request);
  });
}

const DialogHost: React.FC = () => {
  const [queue, setQueue] = useState<Request[]>(() => waiting.splice(0));
  const [toast, setToast] = useState(() => waitingToasts.splice(0).pop() || '');
  const toastTimer = useRef(0);

  useEffect(() => {
    pushRequest = request => setQueue(current => [...current, request]);
    showToast = message => setToast(message);
    return () => { pushRequest = null; showToast = null; };
  }, []);

  useEffect(() => {
    if (!toast) return;
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 3500);
    return () => window.clearTimeout(toastTimer.current);
  }, [toast]);

  const current = queue[0];
  const finish = (ok: boolean) => {
    if (!current) return;
    current.resolve(ok);
    setQueue(list => list.slice(1));
  };

  return (
    <>
      {current && <DialogBox key={current.id} request={current} onDone={finish} />}
      {toast && (
        <p role="status" className="ec-human fixed bottom-[calc(env(safe-area-inset-bottom)+5rem)] left-1/2 z-[10060] max-w-[90vw] -translate-x-1/2 rounded-lg bg-[#1A1A1A] px-4 py-3 text-center text-sm font-semibold text-white">
          {toast}
        </p>
      )}
    </>
  );
};

const DialogBox: React.FC<{ request: Request; onDone: (ok: boolean) => void }> = ({ request, onDone }) => {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onDone(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);

  const copy = async () => {
    if (request.kind !== 'copy') return;
    try { await navigator.clipboard.writeText(request.link); setCopied(true); window.setTimeout(() => onDone(true), 700); }
    catch { /* text is selectable below: long-press to copy */ }
  };

  return (
    <div className="ec-human fixed inset-0 z-[10050] grid place-items-center bg-black/55 p-4" role="presentation" onClick={() => onDone(false)}>
      <section
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="echat-dialog-title"
        aria-describedby="echat-dialog-text"
        onClick={event => event.stopPropagation()}
        className="w-full max-w-sm overflow-hidden rounded-2xl bg-white text-[#1A1A1A] shadow-[0_8px_28px_rgba(0,0,0,0.25)]"
      >
        <header className="bg-[#0B5C3F] px-5 py-3.5">
          <h2 id="echat-dialog-title" className="text-base font-bold text-white">{request.title}</h2>
        </header>
        <div className="px-5 pb-5 pt-4">
          {request.kind === 'confirm'
            ? <p id="echat-dialog-text" className="whitespace-pre-line text-[15px] leading-6 text-[#3A3B3C]">{request.message}</p>
            : <p id="echat-dialog-text" className="select-all break-all rounded-lg bg-[#F0F2F5] px-3 py-2.5 text-sm text-[#1A1A1A]">{request.link}</p>}
          <div className="mt-5 flex gap-2">
            <button type="button" onClick={() => onDone(false)} className="h-11 flex-1 rounded-xl bg-[#E4E6EB] text-sm font-semibold text-[#1A1A1A] hover:bg-[#D8DADF]">
              {request.kind === 'confirm' ? request.cancelLabel : 'Close'}
            </button>
            {request.kind === 'confirm'
              ? <button ref={confirmRef} type="button" onClick={() => onDone(true)} className={`h-11 flex-1 rounded-xl text-sm font-semibold text-white outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F]/40 focus-visible:ring-offset-2 ${request.danger ? 'bg-[#C62828] hover:bg-[#AD2121]' : 'bg-[#0B5C3F] hover:bg-[#094A33]'}`}>
                  {request.confirmLabel}
                </button>
              : <button ref={confirmRef} type="button" onClick={copy} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0B5C3F] outline-none focus-visible:ring-2 focus-visible:ring-[#0B5C3F]/40 focus-visible:ring-offset-2 text-sm font-semibold text-white hover:bg-[#094A33]">
                  {copied ? <><Check size={16} />Copied</> : <><Copy size={16} />Copy</>}
                </button>}
          </div>
        </div>
      </section>
    </div>
  );
};
