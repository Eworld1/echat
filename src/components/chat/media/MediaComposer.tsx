/**
 * Echat Chat: choose, check and send photos and videos (from the gallery or the camera).
 *
 * - Only the files the person picked are read (the phone's own picker; nothing else in the gallery).
 * - Big preview, a strip of thumbnails with the number picked, remove, change the order (arrows or drag),
 *   a caption for each photo / video, Edit (photos) and Trim (videos), add more, Send all as one message.
 * - From the camera: Retake opens the camera again.
 */
import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, ChevronLeft, ChevronRight, Crop, Play, Plus, RotateCcw, Scissors, SendHorizontal, Trash2, X } from 'lucide-react';
import { useBackButton } from '../../../hooks/useBackButton';
import { MAX_MEDIA_PICK, durationLabel, fileProblem, kindOfFile, probeMedia, sizeLabel, type OutgoingMedia } from '../../../services/mediaSend';

const PhotoEditor = lazy(() => import('./PhotoEditor').then(module => ({ default: module.PhotoEditor })));
const VideoTrimmer = lazy(() => import('./VideoTrimmer').then(module => ({ default: module.VideoTrimmer })));

interface Picked extends OutgoingMedia { previewUrl: string; edited?: boolean }
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

export const MediaComposer: React.FC<{
  files: File[];
  /** From the camera: shows Retake. */
  onRetake?: () => void;
  /** Known length of a camera video (MediaRecorder files often have none in their header). */
  cameraDuration?: number;
  recipientName?: string;
  /** View Once is on (Advanced Security): photos sent here can be opened once. */
  viewOnceOn?: boolean;
  onSend: (items: OutgoingMedia[]) => void;
  onClose: () => void;
}> = ({ files, onRetake, cameraDuration, recipientName, viewOnceOn = false, onSend, onClose }) => {
  useBackButton(true, onClose);
  const [items, setItems] = useState<Picked[]>([]);
  const [index, setIndex] = useState(0);
  const [problems, setProblems] = useState<string[]>([]);
  const [editing, setEditing] = useState<'photo' | 'video' | null>(null);
  const moreRef = useRef<HTMLInputElement>(null);
  const dragFrom = useRef<number | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => () => itemsRef.current.forEach(item => URL.revokeObjectURL(item.previewUrl)), []);

  const add = (list: File[]) => {
    const skipped: string[] = [];
    const room = MAX_MEDIA_PICK - itemsRef.current.length;
    const accepted: Picked[] = [];
    for (const file of list) {
      const kind = kindOfFile(file);
      if (kind === 'file') { skipped.push(`${file.name}: only photos and videos here. Use Document for other files.`); continue; }
      const problem = fileProblem(file);
      if (problem && !(kind === 'video' && file.size <= 300 * 1024 * 1024)) { skipped.push(problem); continue; }
      if (accepted.length >= room) { skipped.push(`You can send up to ${MAX_MEDIA_PICK} at a time.`); break; }
      accepted.push({ id: newId(), file, kind, previewUrl: URL.createObjectURL(file), ...(cameraDuration && list.length === 1 ? { duration: cameraDuration } : {}) });
    }
    if (accepted.length) {
      setItems(current => [...current, ...accepted]);
      // Lengths and sizes for the bubble (in the background; Send does not wait for them).
      accepted.forEach(item => void probeMedia(item.file).then(meta => setItems(current => current.map(entry => (entry.id === item.id ? { ...entry, ...(meta.width ? { width: meta.width, height: meta.height } : {}), ...(meta.duration && !entry.duration ? { duration: meta.duration } : {}) } : entry)))));
    }
    setProblems(skipped);
  };
  useEffect(() => { add(files); /* first files only */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (index >= items.length && items.length) setIndex(items.length - 1); }, [items.length, index]);

  const current = items[index];
  const update = (id: string, change: Partial<Picked>) => setItems(list => list.map(item => (item.id === id ? { ...item, ...change } : item)));
  const remove = (id: string) => {
    const gone = items.find(item => item.id === id);
    if (gone) URL.revokeObjectURL(gone.previewUrl);
    const next = items.filter(item => item.id !== id);
    setItems(next);
    if (!next.length) onClose();
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) return;
    setItems(list => { const next = [...list]; const [moved] = next.splice(from, 1); next.splice(to, 0, moved); return next; });
    setIndex(to);
  };
  const replaceFile = (file: File, duration?: number) => {
    if (!current) return;
    URL.revokeObjectURL(current.previewUrl);
    const id = current.id;
    // The edited copy has its own size (cropped / turned) and length (trimmed): measure it again.
    update(id, { file, previewUrl: URL.createObjectURL(file), edited: true, width: undefined, height: undefined, ...(duration ? { duration } : {}) });
    void probeMedia(file).then(meta => setItems(list => list.map(item => (item.id === id && item.file === file ? { ...item, ...(meta.width ? { width: meta.width, height: meta.height } : {}), ...(!duration && meta.duration ? { duration: meta.duration } : {}) } : item))));
    setEditing(null);
  };
  const tooBig = items.filter(item => fileProblem(item.file));
  const send = () => {
    if (!items.length || tooBig.length) return;
    onSend(items.map(({ id, file, kind, caption, duration, width, height }) => ({ id, file, kind, ...(caption?.trim() ? { caption: caption.trim() } : {}), ...(duration ? { duration } : {}), ...(width ? { width, height } : {}) })));
  };
  const label = useMemo(() => `${items.length} selected`, [items.length]);

  return createPortal(<div role="dialog" aria-modal="true" aria-label="Send photos and videos" data-testid="media-composer" className="fixed inset-0 z-[115] flex flex-col bg-[#0B0F0E] text-white">
    <div className="flex items-center gap-1 px-2 pt-[calc(env(safe-area-inset-top)+0.25rem)] pb-1">
      <button type="button" onClick={onClose} aria-label="Cancel" data-testid="media-cancel" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><X size={24} /></button>
      <div className="min-w-0 flex-1 px-1">
        <p className="truncate text-[15px] font-semibold" data-testid="media-count">{label}</p>
        {recipientName && <p className="truncate text-[12px] text-white/65">To {recipientName}</p>}
      </div>
      {onRetake && <button type="button" onClick={onRetake} data-testid="media-retake" className="flex h-10 items-center gap-1.5 rounded-full px-3 text-[14px] font-semibold hover:bg-white/10"><RotateCcw size={18} />Retake</button>}
      {current?.kind === 'image' && <button type="button" onClick={() => setEditing('photo')} aria-label="Edit photo" data-testid="media-edit" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><Crop size={21} /></button>}
      {current?.kind === 'video' && <button type="button" onClick={() => setEditing('video')} aria-label="Trim video" data-testid="media-trim" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><Scissors size={21} /></button>}
      {current && <button type="button" onClick={() => remove(current.id)} aria-label="Remove this one" data-testid="media-remove" className="grid h-11 w-11 place-items-center rounded-full hover:bg-white/10"><Trash2 size={21} /></button>}
    </div>

    <div className="relative flex min-h-0 flex-1 items-center justify-center px-2">
      {current && (current.kind === 'image'
        ? <img src={current.previewUrl} alt={`Preview ${index + 1}`} data-testid="media-preview" className="max-h-full max-w-full object-contain" />
        : <video key={current.previewUrl} src={current.previewUrl} controls playsInline preload="metadata" data-testid="media-preview" className="max-h-full max-w-full bg-black" />)}
      {items.length > 1 && <>
        <button type="button" onClick={() => setIndex(i => Math.max(0, i - 1))} disabled={index === 0} aria-label="Previous" className="absolute left-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/50 disabled:opacity-0"><ChevronLeft size={22} /></button>
        <button type="button" onClick={() => setIndex(i => Math.min(items.length - 1, i + 1))} disabled={index === items.length - 1} aria-label="Next" className="absolute right-2 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-black/50 disabled:opacity-0"><ChevronRight size={22} /></button>
      </>}
      {current && <span className="absolute left-3 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[12px]">{index + 1} / {items.length}{current.kind === 'video' && current.duration ? ` · ${durationLabel(current.duration)}` : ''} · {sizeLabel(current.file.size)}</span>}
    </div>

    {problems.length > 0 && <div role="alert" data-testid="media-problems" className="mx-3 mb-1 rounded-md bg-red-600/85 px-3 py-2 text-[13px]">{problems.slice(0, 3).map(text => <p key={text}>{text}</p>)}</div>}
    {current && fileProblem(current.file) && <p role="alert" className="mx-3 mb-1 rounded-md bg-amber-500/90 px-3 py-2 text-[13px] text-black">{fileProblem(current.file)}</p>}

    <div className="px-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)]">
      <div className="mb-2 flex gap-1.5 overflow-x-auto px-1 py-1" data-testid="media-strip" role="list">
        {items.map((item, at) => <div key={item.id} role="listitem" draggable onDragStart={() => { dragFrom.current = at; }} onDragOver={event => event.preventDefault()} onDrop={() => { if (dragFrom.current !== null) move(dragFrom.current, at); dragFrom.current = null; }}
          className={`relative h-14 w-14 shrink-0 overflow-hidden rounded-md ${at === index ? 'ring-2 ring-[#25A36F] ring-offset-1 ring-offset-black' : 'opacity-80'}`}>
          <button type="button" onClick={() => setIndex(at)} aria-label={`Show item ${at + 1}`} aria-current={at === index} data-testid="media-thumb" className="block h-full w-full">
            {item.kind === 'image' ? <img src={item.previewUrl} alt="" className="h-full w-full object-cover" /> : <><video src={item.previewUrl} muted preload="metadata" className="h-full w-full object-cover" /><Play size={16} className="absolute left-1 top-1 drop-shadow" fill="currentColor" /></>}
          </button>
          <span className="pointer-events-none absolute bottom-0.5 right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-[#0B5C3F] px-1 text-[10px] font-bold">{at + 1}</span>
        </div>)}
        {items.length < MAX_MEDIA_PICK && <button type="button" onClick={() => moreRef.current?.click()} aria-label="Add more" data-testid="media-add-more" className="grid h-14 w-14 shrink-0 place-items-center rounded-md border border-dashed border-white/40 hover:bg-white/10"><Plus size={22} /></button>}
      </div>
      {items.length > 1 && current && <div className="mb-2 flex items-center justify-center gap-2 text-[12.5px]">
        <button type="button" onClick={() => move(index, index - 1)} disabled={index === 0} data-testid="media-move-earlier" className="rounded-full bg-white/10 px-3 py-1 font-semibold hover:bg-white/20 disabled:opacity-40">Move earlier</button>
        <button type="button" onClick={() => move(index, index + 1)} disabled={index === items.length - 1} data-testid="media-move-later" className="rounded-full bg-white/10 px-3 py-1 font-semibold hover:bg-white/20 disabled:opacity-40">Move later</button>
      </div>}
      {viewOnceOn && items.some(item => item.kind === 'image') && <p role="note" data-testid="view-once-note" className="mx-1 mb-2 flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-[12.5px] text-white/85">
        <Eye size={15} strokeWidth={2.4} className="shrink-0" aria-hidden="true" />
        <span><b className="font-semibold">View once is on.</b> Photos you send can be opened once. Change it in Settings, Security &amp; Privacy, Advanced Security.</span>
      </p>}
      <div className="flex items-end gap-2">
        <textarea value={current?.caption || ''} onChange={event => current && update(current.id, { caption: event.target.value.slice(0, 1024) })} rows={1} dir="auto" placeholder="Add a caption…" aria-label="Add a caption" data-testid="media-caption"
          className="max-h-24 min-h-11 min-w-0 flex-1 resize-none rounded-3xl bg-white/12 px-4 py-2.5 text-[15px] text-white outline-none placeholder:text-white/55 focus:ring-2 focus:ring-[#25A36F]/60" />
        <button type="button" onClick={send} disabled={!items.length || tooBig.length > 0} aria-label={`Send ${items.length}`} data-testid="media-send" className="relative grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#0B5C3F] hover:bg-[#094A33] disabled:opacity-50">
          <SendHorizontal size={21} />
          {items.length > 1 && <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-white px-1 text-[11px] font-bold text-[#0B5C3F]">{items.length}</span>}
        </button>
      </div>
    </div>
    <input ref={moreRef} type="file" accept="image/*,video/*" multiple className="hidden" data-testid="media-more-input" onChange={event => { const list = Array.from(event.currentTarget.files || []); event.currentTarget.value = ''; if (list.length) { const at = items.length; add(list); setIndex(at); } }} />
    {editing && current && <Suspense fallback={<div className="fixed inset-0 z-[130] grid place-items-center bg-black text-sm text-white/70">Opening editor…</div>}>
      {editing === 'photo'
        ? <PhotoEditor file={current.file} onDone={file => replaceFile(file)} onCancel={() => setEditing(null)} />
        : <VideoTrimmer file={current.file} duration={current.duration} onDone={(file, duration) => replaceFile(file, duration)} onCancel={() => setEditing(null)} />}
    </Suspense>}
  </div>, document.body);
};

export default MediaComposer;
