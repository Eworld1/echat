import React, { useState } from 'react';
import { Download, FileText, Loader2, Share2, X } from 'lucide-react';
import { useBackButton } from '../../hooks/useBackButton';
import { friendlyError } from '../../services/friendlyError';
import { buildChatExport, canSaveNatively, saveExport, shareExport, type ExportTarget } from '../../services/chatExport';

/**
 * Export chat (Echat Chat): choose Without media / Include media, then Save (Downloads/Echat in the Android app,
 * a download in a browser) or Share. The file is made on this phone from my own messages.
 */
export const ExportChatSheet: React.FC<{ me: { id: string; name: string }; target: ExportTarget; onClose: () => void }> = ({ me, target, onClose }) => {
  useBackButton(true, onClose, 'export-chat');
  const [includeMedia, setIncludeMedia] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'share'>('');
  const [count, setCount] = useState(0);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const run = async (how: 'save' | 'share') => {
    setBusy(how); setError(''); setDone(''); setCount(0);
    try {
      const file = await buildChatExport(me, target, includeMedia, setCount);
      if (!file.count) { setError('There are no messages to export in this chat.'); return; }
      if (how === 'save') setDone(`${await saveExport(file)} (${file.count} messages)`);
      else if (await shareExport(file)) setDone(`Ready to share (${file.count} messages).`);
      else setDone(`${await saveExport(file)} (${file.count} messages). This browser can't share files, so it was downloaded.`);
    } catch (err) { setError(friendlyError(err, 'Could not export this chat. Please try again.')); }
    finally { setBusy(''); }
  };
  return (
    <div className="fixed inset-0 z-[130] flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Export chat" data-testid="export-chat" onClick={event => event.stopPropagation()} className="w-full max-w-md rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[#1A1A1A] sm:rounded-2xl">
        <div className="flex items-center gap-2">
          <FileText size={20} className="text-[#0B5C3F]" />
          <h2 className="min-w-0 flex-1 truncate text-[17px] font-bold">Export chat: {target.name}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={18} /></button>
        </div>
        <p className="mt-1 text-[13px] text-[#65676B]">A text file of this chat, made on your phone. Anyone you share it with can read it.</p>
        <div role="radiogroup" aria-label="Media" className="mt-3 overflow-hidden rounded-xl border border-[#DADDE1]">
          {([[false, 'Without media', 'Photos, videos and files show as "omitted".'], [true, 'Include media', 'Links to photos, videos and files are written in. Anyone with a link can open that file.']] as const).map(([value, label, hint]) => (
            <button key={label} type="button" role="radio" aria-checked={includeMedia === value} data-choice={value ? 'media' : 'no-media'} onClick={() => setIncludeMedia(value)} disabled={Boolean(busy)} className="flex w-full items-start gap-3 border-b border-[#E4E6EB] px-3 py-3 text-left last:border-b-0 disabled:opacity-60">
              <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 ${includeMedia === value ? 'border-[#0B5C3F]' : 'border-[#8A8D91]'}`}>{includeMedia === value && <span className="h-2.5 w-2.5 rounded-full bg-[#0B5C3F]" />}</span>
              <span><span className="block text-[15px] font-semibold">{label}</span><span className="block text-[13px] text-[#65676B]">{hint}</span></span>
            </button>
          ))}
        </div>
        <p className="mt-2 text-[12px] text-[#8A8D91]">View-once photos and voice notes are never included. Deleted messages are left out.</p>
        {busy && <p className="mt-2 flex items-center gap-2 text-[13px] text-[#65676B]" role="status"><Loader2 size={15} className="animate-spin" />Reading messages… {count}</p>}
        {done && <p role="status" data-testid="export-done" className="mt-2 rounded-md bg-[#E7F1EC] px-3 py-2 text-[14px] font-semibold text-[#0B5C3F]">{done}</p>}
        {error && <p role="alert" className="mt-2 rounded-md bg-[#FDECEA] px-3 py-2 text-[14px] font-semibold text-[#C62828]">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => void run('save')} disabled={Boolean(busy)} data-testid="export-save" className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-[#0B5C3F] text-[15px] font-bold text-white disabled:opacity-60"><Download size={18} />{canSaveNatively() ? 'Save to phone' : 'Download'}</button>
          <button type="button" onClick={() => void run('share')} disabled={Boolean(busy)} data-testid="export-share" className="flex h-12 flex-1 items-center justify-center gap-2 rounded-full border border-[#0B5C3F] text-[15px] font-bold text-[#0B5C3F] disabled:opacity-60"><Share2 size={18} />Share</button>
        </div>
      </div>
    </div>
  );
};
