import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bookmark, BookmarkCheck, CheckCircle2, Circle, Download, Eye, File, FileImage, FileSpreadsheet, FileText, FileVideo, Loader2, Music, Pencil, Plus, Presentation, Search, Trash2, Upload, X } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { learningApi, type LessonsView, type LessonView, type MaterialKind, type MaterialView } from './learningApi';
import { ErrorBox, GREEN, Notice, Spinner, card, dangerButton, field, primaryButton, secondaryButton } from './ui';

/**
 * Course page: lessons and lesson files. Learners see published lessons and can view, download (when
 * allowed) and bookmark files; the instructors also add lessons, upload files and manage them.
 */
export const KIND_ICON: Record<MaterialKind, React.ReactNode> = {
  pdf: <FileText size={20} />, document: <FileText size={20} />, presentation: <Presentation size={20} />, spreadsheet: <FileSpreadsheet size={20} />,
  video: <FileVideo size={20} />, audio: <Music size={20} />, image: <FileImage size={20} />, text: <File size={20} />
};
export const fileSize = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** Open a signed link: a new tab to view, or a download that stays on this page. */
export async function openSignedLink(getUrl: () => Promise<{ url: string }>, mode: 'view' | 'download') {
  const viewer = mode === 'view' ? window.open('', '_blank') : null; // opened during the tap, so it isn't blocked
  try {
    const { url } = await getUrl();
    if (mode === 'download') { const link = document.createElement('a'); link.href = url; link.rel = 'noopener'; document.body.appendChild(link); link.click(); link.remove(); }
    else if (viewer) viewer.location.href = url;
    else window.location.assign(url);
  } catch (error) { viewer?.close(); throw error; }
}
const openFile = (material: MaterialView, mode: 'view' | 'download') => openSignedLink(() => learningApi.materialLink(material.courseId, material.id, mode), mode);

export const MaterialRow: React.FC<{ material: MaterialView; canManage: boolean; onChanged: () => void; onMessage: (text: string, error?: boolean) => void }> = ({ material, canManage, onChanged, onMessage }) => {
  const [busy, setBusy] = useState('');
  const [bookmarked, setBookmarked] = useState(material.bookmarked);
  const run = async (key: string, action: () => Promise<unknown>, done = '') => {
    setBusy(key);
    try { await action(); if (done) onMessage(done); }
    catch (error) { onMessage(friendlyError(error, 'Could not do that. Please try again.'), true); }
    finally { setBusy(''); }
  };
  return (
    <li className="flex flex-wrap items-center gap-2 py-2.5 sm:flex-nowrap sm:gap-3" data-testid="material-row">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-[#E7F1EC]" style={{ color: GREEN }}>{KIND_ICON[material.kind]}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{material.title}</span>
        <span className="block text-[12px] text-[#65676B]">{material.kind.toUpperCase()} · {fileSize(material.size)}{!material.downloadable ? ' · View only' : ''}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <button type="button" disabled={busy !== ''} onClick={() => void run('view', () => openFile(material, 'view'))} aria-label={`View ${material.title}`} title="View" className="grid h-9 w-9 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]">{busy === 'view' ? <Loader2 size={17} className="animate-spin" /> : <Eye size={18} />}</button>
        {material.canDownload && <button type="button" disabled={busy !== ''} onClick={() => void run('download', () => openFile(material, 'download'))} aria-label={`Download ${material.title}`} title="Download" className="grid h-9 w-9 place-items-center rounded-full text-[#1A1A1A] hover:bg-[#F0F2F5]">{busy === 'download' ? <Loader2 size={17} className="animate-spin" /> : <Download size={18} />}</button>}
        <button type="button" disabled={busy !== ''} onClick={() => void run('bookmark', async () => { await learningApi.bookmark(material.courseId, material.id, !bookmarked); setBookmarked(!bookmarked); }, bookmarked ? 'Removed from saved.' : 'Saved.')} aria-label={bookmarked ? `Remove ${material.title} from saved` : `Save ${material.title}`} aria-pressed={bookmarked} title={bookmarked ? 'Saved' : 'Save'} className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]" style={{ color: bookmarked ? GREEN : '#1A1A1A' }}>{bookmarked ? <BookmarkCheck size={18} /> : <Bookmark size={18} />}</button>
        {canManage && <button type="button" disabled={busy !== ''} onClick={() => void run('dl', async () => { await learningApi.updateMaterial(material.courseId, material.id, { downloadable: !material.downloadable }); onChanged(); }, material.downloadable ? 'Downloads turned off for this file.' : 'Downloads turned on for this file.')} aria-label={material.downloadable ? `Turn off downloads for ${material.title}` : `Allow downloads for ${material.title}`} title={material.downloadable ? 'Turn off downloads' : 'Allow downloads'} className="h-9 rounded-full px-2 text-[12px] font-semibold text-[#65676B] hover:bg-[#F0F2F5]">{material.downloadable ? 'Downloads on' : 'Downloads off'}</button>}
        {canManage && <button type="button" disabled={busy !== ''} onClick={() => void run('delete', async () => { await learningApi.deleteMaterial(material.courseId, material.id); onChanged(); }, 'File deleted.')} aria-label={`Delete ${material.title}`} title="Delete" className="grid h-9 w-9 place-items-center rounded-full text-[#C62828] hover:bg-[#FDECEA]"><Trash2 size={17} /></button>}
      </span>
    </li>
  );
};

/** Pick a file, name it, choose the lesson, upload with a progress bar (and cancel). */
const UploadDialog: React.FC<{ courseId: string; view: LessonsView; lessonId: string | null; onClose: () => void; onDone: (material: MaterialView) => void }> = ({ courseId, view, lessonId, onClose, onDone }) => {
  const input = useRef<HTMLInputElement | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [file, setFile] = useState<globalThis.File | null>(null);
  const [title, setTitle] = useState('');
  const [lesson, setLesson] = useState(lessonId || '');
  const [downloadable, setDownloadable] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const pick = (chosen: globalThis.File | undefined) => {
    if (!chosen) return;
    const extension = chosen.name.split('.').pop()?.toLowerCase() || '';
    if (!view.limits.extensions.includes(extension)) { setError(`This kind of file can't be uploaded. Allowed: ${view.limits.extensions.join(', ')}.`); return; }
    const limitMb = ['mp4', 'mov', 'webm'].includes(extension) ? view.limits.videoMb : view.limits.fileMb;
    if (chosen.size > limitMb * 1024 * 1024) { setError(`This file is too big. The limit is ${limitMb} MB.`); return; }
    setError(''); setFile(chosen); setTitle(chosen.name.replace(/\.[^.]+$/, ''));
  };
  const upload = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file) return;
    setError(''); setProgress(0);
    abort.current = new AbortController();
    try { onDone(await learningApi.uploadMaterial(courseId, file, { title: title.trim() || file.name, lessonId: lesson || null, downloadable, onProgress: setProgress, signal: abort.current.signal })); }
    catch (err) { if ((err as { code?: string }).code !== 'cancelled') setError(err instanceof Error ? err.message : 'The file could not be uploaded.'); setProgress(null); }
  };
  return (
    <div className="fixed inset-0 z-[9300] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" onClick={() => progress === null && onClose()}>
      <form role="dialog" aria-modal="true" aria-label="Upload a file" data-testid="upload-dialog" onSubmit={upload} onClick={event => event.stopPropagation()} className="w-full max-w-md space-y-3 rounded-t-2xl bg-white p-5 text-[#1A1A1A] sm:rounded-2xl">
        <div className="flex items-center gap-2"><h3 className="flex-1 text-[18px] font-bold">Upload a file</h3><button type="button" onClick={() => { abort.current?.abort(); onClose(); }} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={19} /></button></div>
        <input ref={input} type="file" className="hidden" data-testid="upload-input" accept={view.limits.extensions.map(item => `.${item}`).join(',')} onChange={event => { pick(event.target.files?.[0]); event.target.value = ''; }} />
        {file ? <p className="rounded-md bg-[#F7F8FA] px-3 py-2 text-[14px]"><b className="break-all">{file.name}</b> · {fileSize(file.size)}</p>
          : <button type="button" onClick={() => input.current?.click()} className={`${secondaryButton} w-full`}><Upload size={16} />Choose a file</button>}
        <p className="text-[12px] text-[#65676B]">PDF, Word, PowerPoint, Excel, text, images and audio up to {view.limits.fileMb} MB; videos (MP4, MOV, WebM) up to {view.limits.videoMb} MB.</p>
        {file && <>
          <label className="block text-[13px] font-semibold">Title<input value={title} onChange={event => setTitle(event.target.value)} maxLength={150} className={`${field} mt-1 font-normal`} /></label>
          <label className="block text-[13px] font-semibold">Lesson
            <select value={lesson} onChange={event => setLesson(event.target.value)} className={`${field} mt-1 font-normal`}>
              <option value="">Course files (not in a lesson)</option>
              {view.lessons.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={downloadable} onChange={event => setDownloadable(event.target.checked)} />Learners can download it (otherwise view only)</label>
        </>}
        {progress !== null && <div aria-label={`Uploading ${progress}%`} role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-[#E4E6EB]"><div className="h-full transition-all" style={{ width: `${progress}%`, backgroundColor: GREEN }} /></div>}
        {error && <p role="alert" className="text-[14px] font-semibold text-[#C62828]">{error}</p>}
        <div className="flex justify-end gap-2">
          {progress !== null ? <button type="button" onClick={() => abort.current?.abort()} className={secondaryButton}>Cancel upload</button> : <button type="button" onClick={onClose} className={secondaryButton}>Cancel</button>}
          <button type="submit" disabled={!file || progress !== null} className={primaryButton}>{progress !== null && <Loader2 size={15} className="animate-spin" />}{progress !== null ? `Uploading ${progress}%` : 'Upload'}</button>
        </div>
      </form>
    </div>
  );
};

const LessonCard: React.FC<{ courseId: string; lesson: LessonView; canManage: boolean; onChanged: () => void; onUpload: (lessonId: string) => void; onMessage: (text: string, error?: boolean) => void }> = ({ courseId, lesson, canManage, onChanged, onUpload, onMessage }) => {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(lesson.title);
  const [body, setBody] = useState(lesson.body);
  const [busy, setBusy] = useState('');
  const run = async (key: string, action: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await action(); onMessage(done); onChanged(); }
    catch (error) { onMessage(friendlyError(error, 'Could not do that. Please try again.'), true); }
    finally { setBusy(''); }
  };
  return (
    <article className={`${card} p-4`} data-testid="lesson-card" aria-label={`Lesson: ${lesson.title}`}>
      {editing ? (
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); void run('save', async () => { await learningApi.updateLesson(courseId, lesson.id, { title, body }); setEditing(false); }, 'Lesson saved.'); }}>
          <input value={title} onChange={event => setTitle(event.target.value)} maxLength={150} aria-label="Lesson title" className={field} />
          <textarea value={body} onChange={event => setBody(event.target.value)} rows={5} maxLength={20000} aria-label="Lesson text" className="w-full rounded-md border border-[#DADDE1] p-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setEditing(false)} className={secondaryButton}>Cancel</button><button type="submit" disabled={busy !== ''} className={primaryButton}>Save</button></div>
        </form>
      ) : (
        <>
          <div className="flex items-start gap-2">
            <h4 className="flex-1 text-[16px] font-bold text-[#1A1A1A]">{lesson.order}. {lesson.title}</h4>
            {lesson.status === 'draft' && <span className="rounded bg-[#FFF4E0] px-1.5 py-0.5 text-[11px] font-bold uppercase text-[#8A5300]">Draft</span>}
          </div>
          {lesson.body && <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-[#1A1A1A]">{lesson.body}</p>}
        </>
      )}
      {lesson.materials.length > 0 && <ul className="mt-2 divide-y divide-[#E4E6EB]">{lesson.materials.map(material => <MaterialRow key={material.id} material={material} canManage={canManage} onChanged={onChanged} onMessage={onMessage} />)}</ul>}
      {lesson.done !== undefined && (
        <button type="button" data-testid="lesson-done" aria-pressed={lesson.done} disabled={busy !== ''}
          onClick={() => void run('done', async () => { await learningApi.markLessonDone(courseId, lesson.id, !lesson.done); window.dispatchEvent(new Event('echat:learning-progress')); }, lesson.done ? 'Marked as not done.' : 'Lesson marked as done.')}
          className={`mt-3 ${lesson.done ? 'inline-flex h-10 items-center gap-2 rounded-md bg-[#E7F1EC] px-4 text-[14px] font-semibold text-[#0B5C3F]' : secondaryButton}`}>
          {lesson.done ? <CheckCircle2 size={16} /> : <Circle size={16} />}{lesson.done ? 'Done' : 'Mark as done'}
        </button>
      )}
      {canManage && !editing && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => onUpload(lesson.id)} className={secondaryButton}><Upload size={15} />Add file</button>
          <button type="button" onClick={() => setEditing(true)} className={secondaryButton}><Pencil size={15} />Edit</button>
          <button type="button" disabled={busy !== ''} onClick={() => void run('status', () => learningApi.updateLesson(courseId, lesson.id, { status: lesson.status === 'published' ? 'draft' : 'published' }), lesson.status === 'published' ? 'Lesson hidden from learners.' : 'Lesson published. Learners were told.')} className={lesson.status === 'published' ? secondaryButton : primaryButton}>{lesson.status === 'published' ? 'Unpublish' : 'Publish lesson'}</button>
          <button type="button" disabled={busy !== ''} onClick={() => void run('delete', () => learningApi.deleteLesson(courseId, lesson.id), 'Lesson deleted. Its files moved to Course files.')} className={dangerButton}><Trash2 size={15} />Delete</button>
        </div>
      )}
    </article>
  );
};

export const LessonsPanel: React.FC<{ courseId: string }> = ({ courseId }) => {
  const [view, setView] = useState<LessonsView | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState({ text: '', error: false });
  const [uploadFor, setUploadFor] = useState<string | null | undefined>(undefined);
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MaterialView[] | null>(null);
  const load = useCallback(async () => {
    try { setView(await learningApi.lessons(courseId)); setError(''); }
    catch (err) { setError(friendlyError(err, 'Could not load the lessons.')); }
  }, [courseId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults(null); return; }
    const timer = window.setTimeout(() => { void learningApi.searchMaterials(courseId, q).then(result => setResults(result.materials)).catch(() => setResults([])); }, 300);
    return () => window.clearTimeout(timer);
  }, [query, courseId]);
  const say = (text: string, isError = false) => setMessage({ text, error: isError });

  if (!view) return error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Spinner label="Loading lessons" />;
  const empty = view.lessons.length === 0 && view.courseFiles.length === 0;
  return (
    <section className="space-y-3" aria-label="Lessons and files" data-testid="lessons-panel">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-[18px] font-bold text-[#1A1A1A]">Lessons</h3>
        {view.canManage && <button type="button" onClick={() => setAdding(true)} className={secondaryButton}><Plus size={15} />Add lesson</button>}
        {view.canManage && <button type="button" disabled={!view.filesAvailable} onClick={() => setUploadFor(null)} className={primaryButton}><Upload size={15} />Upload file</button>}
      </div>
      {view.canManage && !view.filesAvailable && <p role="status" className="rounded-md bg-[#FFF4E0] px-3 py-2 text-[13px] text-[#8A5300]">File uploads aren't available right now.</p>}
      {message.text && (message.error ? <p role="alert" className="rounded-md bg-[#FDECEA] px-3 py-2 text-[14px] font-semibold text-[#C62828]">{message.text}</p> : <Notice text={message.text} />)}
      {!empty && (
        <label className="relative block">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#65676B]" />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search files in this course" aria-label="Search files in this course" className={`${field} pl-9`} />
        </label>
      )}
      {adding && (
        <form className={`${card} space-y-2 p-4`} data-testid="lesson-form" onSubmit={event => { event.preventDefault(); void (async () => { try { await learningApi.createLesson(courseId, { title: newTitle, body: newBody }); setAdding(false); setNewTitle(''); setNewBody(''); say('Lesson added as a draft. Publish it when it is ready.'); await load(); } catch (err) { say(friendlyError(err, 'Could not add the lesson.'), true); } })(); }}>
          <input value={newTitle} onChange={event => setNewTitle(event.target.value)} maxLength={150} required placeholder="Lesson title" aria-label="Lesson title" className={field} />
          <textarea value={newBody} onChange={event => setNewBody(event.target.value)} rows={4} maxLength={20000} placeholder="What this lesson covers (optional)" aria-label="Lesson text" className="w-full rounded-md border border-[#DADDE1] p-3 text-[15px] outline-none focus:border-[#0B5C3F]" />
          <div className="flex justify-end gap-2"><button type="button" onClick={() => setAdding(false)} className={secondaryButton}>Cancel</button><button type="submit" className={primaryButton}>Add lesson</button></div>
        </form>
      )}
      {results ? (
        <div className={`${card} p-4`} data-testid="material-search">
          <p className="mb-1 text-[14px] font-semibold text-[#65676B]">{results.length ? `${results.length} file${results.length === 1 ? '' : 's'} found` : 'No files match.'}</p>
          <ul className="divide-y divide-[#E4E6EB]">{results.map(material => <MaterialRow key={material.id} material={material} canManage={view.canManage} onChanged={() => void load()} onMessage={say} />)}</ul>
        </div>
      ) : (
        <>
          {empty && !adding && <p className={`${card} p-5 text-center text-[14px] text-[#65676B]`}>{view.canManage ? 'No lessons yet. Add a lesson or upload a file to get started.' : 'No lessons yet.'}</p>}
          {view.lessons.map(lesson => <LessonCard key={`${lesson.id}-${lesson.updatedAt}`} courseId={courseId} lesson={lesson} canManage={view.canManage} onChanged={() => void load()} onUpload={id => setUploadFor(id)} onMessage={say} />)}
          {view.courseFiles.length > 0 && (
            <div className={`${card} p-4`} data-testid="course-files">
              <h4 className="text-[16px] font-bold text-[#1A1A1A]">Course files</h4>
              <ul className="mt-1 divide-y divide-[#E4E6EB]">{view.courseFiles.map(material => <MaterialRow key={material.id} material={material} canManage={view.canManage} onChanged={() => void load()} onMessage={say} />)}</ul>
            </div>
          )}
        </>
      )}
      {uploadFor !== undefined && <UploadDialog courseId={courseId} view={view} lessonId={uploadFor} onClose={() => setUploadFor(undefined)} onDone={material => { setUploadFor(undefined); say(`"${material.title}" uploaded.`); void load(); }} />}
    </section>
  );
};

export default LessonsPanel;
