import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Eye, Loader2, Paperclip, Trash2, X } from 'lucide-react';
import { UserAvatar } from '../components/UserAvatar';
import { friendlyError } from '../services/friendlyError';
import { KIND_ICON, fileSize, openSignedLink } from './LessonsPanel';
import { learningApi, type AssignmentDetailView, type PersonView, type SubmissionView } from './learningApi';
import { goLearning } from './nav';
import { DraftBadge, DueText, ErrorBox, GREEN, Notice, PageHeader, Spinner, card, dangerButton, field, formatWhen, fromDateInput, primaryButton, secondaryButton, toDateInput } from './ui';

const textArea = 'w-full rounded-md border border-[#DADDE1] bg-white p-3 text-[15px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F]';

/** /learning/courses/:id/assignments/:aid — learners hand in work here; the teaching team edits, reads and grades. */
export const AssignmentPage: React.FC<{ courseId: string; assignmentId: string }> = ({ courseId, assignmentId }) => {
  const [view, setView] = useState<AssignmentDetailView | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try { setView(await learningApi.assignment(courseId, assignmentId)); }
    catch (err) { setError(friendlyError(err, 'Could not open this assignment.')); }
  }, [courseId, assignmentId]);
  useEffect(() => { void load(); }, [load]);

  const act = async (key: string, run: () => Promise<unknown>, done = '') => {
    setBusy(key); setError(''); setNotice('');
    try { await run(); if (done) setNotice(done); }
    catch (err) { setError(friendlyError(err, 'Could not do that. Please try again.')); }
    finally { setBusy(''); }
  };
  const back = `/learning/courses/${courseId}`;

  if (!view) return <main className="ec-human mx-auto w-full max-w-3xl px-3 pb-24 pt-3 sm:px-4"><PageHeader title="Assignment" back={back} />{error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Spinner />}</main>;
  const { assignment } = view;

  return (
    <main className="ec-human mx-auto w-full max-w-3xl space-y-3 px-3 pb-24 pt-3 sm:space-y-4 sm:px-4" data-testid="assignment-page">
      <PageHeader title={assignment.title} back={back} />
      <Notice text={notice} />
      {error && <ErrorBox message={error} />}

      {editing ? (
        <AssignmentForm view={view} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); setNotice('Saved.'); void load(); }} />
      ) : (
        <section className={`${card} p-4 sm:p-5`} aria-label="About this assignment">
          <div className="flex flex-wrap items-center gap-1.5"><h2 className="text-[19px] font-bold text-[#1A1A1A]">{assignment.title}</h2>{assignment.status === 'draft' && <DraftBadge />}</div>
          <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-[#65676B]">
            <DueText dueAt={assignment.dueAt} /><span>{assignment.maxPoints} points</span>
            <span>{assignment.allowLate ? 'Late work accepted (marked late)' : 'No late work'}</span>
            <span>{[assignment.allowText && 'Written answer', assignment.allowFiles && 'Files'].filter(Boolean).join(' + ')}</span>
          </p>
          {assignment.instructions ? <p className="mt-3 whitespace-pre-wrap text-[15px] leading-relaxed text-[#1A1A1A]">{assignment.instructions}</p> : <p className="mt-3 text-[14px] text-[#65676B]">No instructions.</p>}
          {view.canManage && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => setEditing(true)} className={secondaryButton}>Edit</button>
              <button type="button" disabled={busy !== ''} onClick={() => void act('publish', async () => { await learningApi.updateAssignment(courseId, assignment.id, { status: assignment.status === 'published' ? 'draft' : 'published' }); await load(); }, assignment.status === 'published' ? 'Moved back to draft. Learners can\'t see it now.' : 'Published. Learners were told.')} className={assignment.status === 'published' ? secondaryButton : primaryButton}>
                {busy === 'publish' && <Loader2 size={15} className="animate-spin" />}{assignment.status === 'published' ? 'Unpublish' : 'Publish'}
              </button>
              {confirmDelete
                ? <span className="flex flex-wrap items-center gap-2 rounded-md bg-[#F7F8FA] p-2"><span className="text-[14px] font-semibold">Delete this assignment for everyone?</span>
                    <button type="button" onClick={() => setConfirmDelete(false)} className={secondaryButton}>Cancel</button>
                    <button type="button" disabled={busy !== ''} onClick={() => void act('delete', async () => { await learningApi.deleteAssignment(courseId, assignment.id); goLearning(back); })} className={dangerButton}>Delete</button></span>
                : <button type="button" onClick={() => setConfirmDelete(true)} className={dangerButton}><Trash2 size={15} />Delete</button>}
            </div>
          )}
        </section>
      )}

      {view.canSubmit && <MyWork view={view} courseId={courseId} onChanged={next => setView(current => current && { ...current, mine: next })} onMessage={(text, isError) => { if (isError) { setError(text); setNotice(''); } else { setNotice(text); setError(''); } }} />}
      {view.submissions && <Submissions view={view} courseId={courseId} onChanged={() => void load()} onMessage={(text, isError) => { if (isError) { setError(text); setNotice(''); } else { setNotice(text); setError(''); } }} />}
    </main>
  );
};

const AssignmentForm: React.FC<{ view: AssignmentDetailView; onCancel: () => void; onSaved: () => void }> = ({ view, onCancel, onSaved }) => {
  const a = view.assignment;
  const [title, setTitle] = useState(a.title);
  const [instructions, setInstructions] = useState(a.instructions);
  const [due, setDue] = useState(toDateInput(a.dueAt));
  const [points, setPoints] = useState(String(a.maxPoints));
  const [allowLate, setAllowLate] = useState(a.allowLate);
  const [allowText, setAllowText] = useState(a.allowText);
  const [allowFiles, setAllowFiles] = useState(a.allowFiles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try { await learningApi.updateAssignment(a.courseId, a.id, { title, instructions, dueAt: fromDateInput(due), maxPoints: Number(points), allowLate, allowText, allowFiles }); onSaved(); }
    catch (err) { setError(friendlyError(err, 'Could not save the assignment.')); setBusy(false); }
  };
  const check = (label: string, value: boolean, set: (v: boolean) => void) => (
    <label className="flex items-center gap-2 text-[14px] text-[#1A1A1A]"><input type="checkbox" checked={value} onChange={event => set(event.target.checked)} className="h-4 w-4 accent-[#0B5C3F]" />{label}</label>
  );
  return (
    <form className={`${card} space-y-3 p-4 sm:p-5`} aria-label="Edit assignment" onSubmit={event => { event.preventDefault(); void save(); }}>
      {error && <ErrorBox message={error} />}
      <label className="block text-[14px] font-semibold">Title<input value={title} onChange={event => setTitle(event.target.value.slice(0, 150))} className={`${field} mt-1 font-normal`} /></label>
      <label className="block text-[14px] font-semibold">Instructions<textarea value={instructions} onChange={event => setInstructions(event.target.value.slice(0, 10000))} rows={6} className={`${textArea} mt-1 font-normal`} /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[14px] font-semibold">Deadline (optional)<input type="datetime-local" value={due} onChange={event => setDue(event.target.value)} className={`${field} mt-1 font-normal`} /></label>
        <label className="block text-[14px] font-semibold">Points<input type="number" min={1} max={1000} value={points} onChange={event => setPoints(event.target.value)} className={`${field} mt-1 font-normal`} /></label>
      </div>
      <div className="space-y-2">
        {check('Accept late work (it is marked late)', allowLate, setAllowLate)}
        {check('Learners can write an answer', allowText, setAllowText)}
        {check('Learners can attach files', allowFiles, setAllowFiles)}
      </div>
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className={secondaryButton}>Cancel</button>
        <button type="submit" disabled={busy || title.trim().length < 2} className={primaryButton}>{busy && <Loader2 size={15} className="animate-spin" />}Save</button>
      </div>
    </form>
  );
};

type MessageFn = (text: string, isError?: boolean) => void;

/** A learner's own work: write, attach, hand in; then the grade and feedback. */
const MyWork: React.FC<{ view: AssignmentDetailView; courseId: string; onChanged: (mine: SubmissionView) => void; onMessage: MessageFn }> = ({ view, courseId, onChanged, onMessage }) => {
  const { assignment } = view;
  const mine = view.mine || null;
  const [text, setText] = useState(mine?.text || '');
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const cancel = useRef<AbortController | null>(null);
  const graded = mine?.status === 'graded';
  const closed = view.pastDue && !assignment.allowLate;
  const editable = !graded && !closed;

  const upload = async (file: File | undefined) => {
    if (!file) return;
    cancel.current = new AbortController();
    setBusy('upload'); setProgress(0);
    try { onChanged(await learningApi.uploadSubmissionFile(courseId, assignment.id, file, { onProgress: setProgress, signal: cancel.current.signal })); onMessage(`${file.name} attached.`); }
    catch (err) { if ((err as { code?: string }).code !== 'cancelled') onMessage(friendlyError(err, 'The file could not be uploaded.'), true); }
    finally { setBusy(''); setProgress(null); cancel.current = null; }
  };
  const run = async (key: string, action: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await action(); onMessage(done); } catch (err) { onMessage(friendlyError(err, 'Could not do that. Please try again.'), true); } finally { setBusy(''); }
  };

  return (
    <section className={`${card} p-4 sm:p-5`} aria-label="Your work" data-testid="my-work">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-[16px] font-bold text-[#1A1A1A]">Your work</h3>
        <span className="text-[13px] font-semibold" style={{ color: GREEN }} data-testid="my-work-status">
          {!mine || mine.status === 'draft' ? 'Not handed in' : graded ? 'Graded' : `Handed in ${mine.submittedAt ? formatWhen(mine.submittedAt) : ''}${mine.late ? ' (late)' : ''}`}
        </span>
      </div>

      {graded && mine?.grade && (
        <div className="mb-3 rounded-md bg-[#E7F1EC] p-3" data-testid="my-grade">
          <p className="text-[22px] font-bold" style={{ color: GREEN }}>{mine.grade.points}/{mine.grade.maxPoints}</p>
          {mine.grade.feedback ? <p className="mt-1 whitespace-pre-wrap text-[14px] text-[#1A1A1A]"><b>Feedback from {mine.grade.gradedBy}:</b> {mine.grade.feedback}</p> : <p className="mt-1 text-[13px] text-[#3A3B3C]">Graded by {mine.grade.gradedBy}.</p>}
        </div>
      )}
      {closed && !graded && <p className="mb-3 rounded-md bg-[#FDECEA] p-3 text-[14px] font-semibold text-[#C62828]">The deadline has passed and this assignment doesn't accept late work.</p>}
      {!closed && view.pastDue && !graded && <p className="mb-3 rounded-md bg-[#FFF4E0] p-3 text-[14px] text-[#8A5300]">The deadline has passed. You can still hand in, but it will be marked late.</p>}

      {assignment.allowText && (editable
        ? <label className="block text-[14px] font-semibold">Your answer<textarea value={text} onChange={event => setText(event.target.value.slice(0, 20000))} rows={6} data-testid="answer-text" className={`${textArea} mt-1 font-normal`} placeholder="Write your answer here" /></label>
        : mine?.text ? <p className="whitespace-pre-wrap rounded-md bg-[#F7F8FA] p-3 text-[15px]">{mine.text}</p> : null)}

      {assignment.allowFiles && (
        <div className="mt-3">
          {mine && mine.files.length > 0 && <ul className="mb-2 divide-y divide-[#E4E6EB]" data-testid="my-files">{mine.files.map(file => (
            <FileLine key={file.id} file={file} open={mode => openSignedLink(() => learningApi.submissionFileLink(courseId, assignment.id, mine.userId, file.id, mode), mode).catch(err => onMessage(friendlyError(err, 'Could not open the file.'), true))}
              onRemove={editable ? () => void run(`rm-${file.id}`, async () => onChanged((await learningApi.removeSubmissionFile(courseId, assignment.id, file.id)).mine), 'File removed.') : undefined} busy={busy !== ''} />
          ))}</ul>}
          {editable && (progress !== null ? (
            <div className="flex items-center gap-2" role="status">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-[#E4E6EB]"><div className="h-full" style={{ width: `${progress}%`, background: GREEN }} /></div>
              <span className="w-10 text-right text-[13px] font-semibold">{progress}%</span>
              <button type="button" aria-label="Cancel upload" onClick={() => cancel.current?.abort()} className="grid h-8 w-8 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={16} /></button>
            </div>
          ) : (mine?.files.length || 0) < view.maxFiles && (
            <>
              <input ref={picker} type="file" className="hidden" data-testid="submission-file-input" onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }} />
              <button type="button" disabled={busy !== ''} onClick={() => picker.current?.click()} className={secondaryButton}><Paperclip size={15} />Attach a file</button>
            </>
          ))}
        </div>
      )}

      {editable && (
        <button type="button" data-testid="hand-in" disabled={busy !== '' || (!text.trim() && !(mine?.files.length))} onClick={() => void run('submit', async () => onChanged((await learningApi.submit(courseId, assignment.id, text)).mine), 'Your work was handed in.')} className={`${primaryButton} mt-4`}>
          {busy === 'submit' && <Loader2 size={15} className="animate-spin" />}{mine && mine.status === 'submitted' ? 'Hand in again' : 'Hand in'}
        </button>
      )}
    </section>
  );
};

const FileLine: React.FC<{ file: SubmissionView['files'][number]; open: (mode: 'view' | 'download') => void; onRemove?: () => void; busy?: boolean }> = ({ file, open, onRemove, busy }) => (
  <li className="flex items-center gap-2 py-2">
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-[#E7F1EC]" style={{ color: GREEN }}>{KIND_ICON[file.kind]}</span>
    <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{file.fileName}</span><span className="block text-[12px] text-[#65676B]">{fileSize(file.size)}</span></span>
    <button type="button" aria-label={`Open ${file.fileName}`} onClick={() => open('view')} className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><Eye size={17} /></button>
    <button type="button" aria-label={`Download ${file.fileName}`} onClick={() => open('download')} className="grid h-9 w-9 place-items-center rounded-full hover:bg-[#F0F2F5]"><Download size={17} /></button>
    {onRemove && <button type="button" aria-label={`Remove ${file.fileName}`} disabled={busy} onClick={onRemove} className="grid h-9 w-9 place-items-center rounded-full text-[#C62828] hover:bg-[#FDECEA]"><Trash2 size={17} /></button>}
  </li>
);

/** The teaching team: everyone's handed-in work, with a grade + feedback form each. */
const Submissions: React.FC<{ view: AssignmentDetailView; courseId: string; onChanged: () => void; onMessage: MessageFn }> = ({ view, courseId, onChanged, onMessage }) => {
  const list = view.submissions || [];
  return (
    <section className={`${card} p-4 sm:p-5`} aria-label="Handed-in work" data-testid="submissions">
      <h3 className="mb-2 text-[16px] font-bold text-[#1A1A1A]">Handed in ({list.length})</h3>
      {list.length === 0 && <p className="text-[14px] text-[#65676B]">Nobody has handed in work yet.</p>}
      <ul className="space-y-3">{list.map(item => <SubmissionCard key={item.id} item={item} view={view} courseId={courseId} onChanged={onChanged} onMessage={onMessage} />)}</ul>
    </section>
  );
};

const SubmissionCard: React.FC<{ item: SubmissionView & { student: PersonView }; view: AssignmentDetailView; courseId: string; onChanged: () => void; onMessage: MessageFn }> = ({ item, view, courseId, onChanged, onMessage }) => {
  const max = view.assignment.maxPoints;
  const [points, setPoints] = useState(item.grade ? String(item.grade.points) : '');
  const [feedback, setFeedback] = useState(item.grade?.feedback || '');
  const [busy, setBusy] = useState('');
  const run = async (key: string, action: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await action(); onMessage(done); onChanged(); } catch (err) { onMessage(friendlyError(err, 'Could not do that. Please try again.'), true); } finally { setBusy(''); }
  };
  const valid = points !== '' && Number(points) >= 0 && Number(points) <= max;
  return (
    <li className="rounded-md border border-[#E4E6EB] p-3" data-testid="submission-card">
      <div className="flex items-center gap-2">
        <UserAvatar src={item.student.avatar} name={item.student.name} size={34} />
        <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold">{item.student.name}</span>
          <span className="block text-[12px] text-[#65676B]">{item.submittedAt ? formatWhen(item.submittedAt) : ''}{item.late ? ' · Late' : ''}{item.grade ? ` · Graded ${item.grade.points}/${item.grade.maxPoints}` : ''}</span></span>
      </div>
      {item.text && <p className="mt-2 whitespace-pre-wrap rounded-md bg-[#F7F8FA] p-3 text-[14px]">{item.text}</p>}
      {item.files.length > 0 && <ul className="mt-1 divide-y divide-[#E4E6EB]">{item.files.map(file => (
        <FileLine key={file.id} file={file} open={mode => openSignedLink(() => learningApi.submissionFileLink(courseId, view.assignment.id, item.userId, file.id, mode), mode).catch(err => onMessage(friendlyError(err, 'Could not open the file.'), true))} />
      ))}</ul>}
      {view.canGrade && (
        <form className="mt-3 space-y-2" onSubmit={event => { event.preventDefault(); if (valid) void run('grade', () => learningApi.grade(courseId, view.assignment.id, item.userId, Number(points), feedback), `Grade saved. ${item.student.name} was told.`); }}>
          <div className="flex items-center gap-2">
            <label className="text-[14px] font-semibold" htmlFor={`pts-${item.id}`}>Points</label>
            <input id={`pts-${item.id}`} type="number" min={0} max={max} step={0.5} value={points} onChange={event => setPoints(event.target.value)} className={`${field} w-24`} />
            <span className="text-[14px] text-[#65676B]">/ {max}</span>
          </div>
          <textarea value={feedback} onChange={event => setFeedback(event.target.value.slice(0, 5000))} rows={3} aria-label={`Feedback for ${item.student.name}`} placeholder="Feedback (optional)" className={textArea} />
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy !== '' || !valid} className={primaryButton}>{busy === 'grade' && <Loader2 size={15} className="animate-spin" />}{item.grade ? 'Update grade' : 'Save grade'}</button>
            <button type="button" disabled={busy !== ''} onClick={() => void run('return', () => learningApi.returnWork(courseId, view.assignment.id, item.userId, feedback), `Handed back to ${item.student.name} for changes.`)} className={secondaryButton}>Hand back for changes</button>
          </div>
        </form>
      )}
    </li>
  );
};

export default AssignmentPage;
