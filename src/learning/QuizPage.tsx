import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, Plus, Trash2, X } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { learningApi, type QuestionInput, type QuestionType, type QuestionView, type QuizDetailView, type QuizResultView } from './learningApi';
import { goLearning } from './nav';
import { DraftBadge, DueText, ErrorBox, GREEN, Notice, PageHeader, Spinner, card, dangerButton, field, formatWhen, fromDateInput, primaryButton, secondaryButton, toDateInput } from './ui';

const textArea = 'w-full rounded-md border border-[#DADDE1] bg-white p-3 text-[15px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F]';
const TYPE_LABEL: Record<QuestionType, string> = { single: 'One right answer', multiple: 'Several right answers', true_false: 'True or false', short: 'Short written answer' };

/** /learning/courses/:id/quizzes/:qid — the team writes questions; learners take it and the server marks it. */
export const QuizPage: React.FC<{ courseId: string; quizId: string }> = ({ courseId, quizId }) => {
  const [view, setView] = useState<QuizDetailView | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<QuizResultView | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const back = `/learning/courses/${courseId}`;

  const load = useCallback(async () => {
    setError('');
    try { setView(await learningApi.quiz(courseId, quizId)); }
    catch (err) { setError(friendlyError(err, 'Could not open this quiz.')); }
  }, [courseId, quizId]);
  useEffect(() => { void load(); }, [load]);
  const act = async (key: string, run: () => Promise<unknown>, done = '') => {
    setBusy(key); setError(''); setNotice('');
    try { await run(); if (done) setNotice(done); }
    catch (err) { setError(friendlyError(err, 'Could not do that. Please try again.')); }
    finally { setBusy(''); }
  };

  if (!view) return <main className="ec-human mx-auto w-full max-w-3xl px-3 pb-24 pt-3 sm:px-4"><PageHeader title="Quiz" back={back} />{error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Spinner />}</main>;
  const { quiz } = view;
  const team = view.isTeam;

  return (
    <main className="ec-human mx-auto w-full max-w-3xl space-y-3 px-3 pb-24 pt-3 sm:space-y-4 sm:px-4" data-testid="quiz-page">
      <PageHeader title={quiz.title} back={back} />
      <Notice text={notice} />
      {error && <ErrorBox message={error} />}

      <section className={`${card} p-4 sm:p-5`} aria-label="About this quiz">
        <div className="flex flex-wrap items-center gap-1.5"><h2 className="text-[19px] font-bold text-[#1A1A1A]">{quiz.title}</h2>{quiz.status === 'draft' && <DraftBadge />}</div>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-[#65676B]">
          <span>{quiz.questionCount} {quiz.questionCount === 1 ? 'question' : 'questions'} · {quiz.maxScore} points</span><DueText dueAt={quiz.dueAt} />
          <span>{quiz.timeLimitMinutes ? `${quiz.timeLimitMinutes} minutes` : 'No time limit'}</span>
          <span>{quiz.attemptsAllowed} {quiz.attemptsAllowed === 1 ? 'attempt' : 'attempts'} (best counts)</span>
        </p>
        {quiz.description && <p className="mt-3 whitespace-pre-wrap text-[15px] text-[#1A1A1A]">{quiz.description}</p>}
        {view.canManage && (
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={busy !== ''} onClick={() => void act('publish', async () => { await learningApi.updateQuiz(courseId, quiz.id, { status: quiz.status === 'published' ? 'draft' : 'published' }); await load(); }, quiz.status === 'published' ? 'Moved back to draft.' : 'Published. Learners were told.')} className={quiz.status === 'published' ? secondaryButton : primaryButton}>
              {busy === 'publish' && <Loader2 size={15} className="animate-spin" />}{quiz.status === 'published' ? 'Unpublish' : 'Publish'}
            </button>
            {confirmDelete
              ? <span className="flex flex-wrap items-center gap-2 rounded-md bg-[#F7F8FA] p-2"><span className="text-[14px] font-semibold">Delete this quiz for everyone?</span>
                  <button type="button" onClick={() => setConfirmDelete(false)} className={secondaryButton}>Cancel</button>
                  <button type="button" disabled={busy !== ''} onClick={() => void act('delete', async () => { await learningApi.deleteQuiz(courseId, quiz.id); goLearning(back); })} className={dangerButton}>Delete</button></span>
              : <button type="button" onClick={() => setConfirmDelete(true)} className={dangerButton}><Trash2 size={15} />Delete</button>}
          </div>
        )}
      </section>

      {view.canManage && <QuizSettings view={view} onSaved={() => { setNotice('Saved.'); void load(); }} />}
      {view.canManage && <QuestionEditor view={view} courseId={courseId} onSaved={() => { setNotice('Questions saved.'); void load(); }} />}
      {team && <Results view={view} />}
      {!team && view.canTake && (result
        ? <ResultCard result={result} onDone={() => { setResult(null); void load(); }} />
        : <TakeQuiz key={view.openAttempt?.id || 'closed'} view={view} courseId={courseId} busy={busy} act={act} onStarted={load} onResult={next => { setResult(next); }} />)}
    </main>
  );
};

const QuizSettings: React.FC<{ view: QuizDetailView; onSaved: () => void }> = ({ view, onSaved }) => {
  const q = view.quiz;
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(q.title);
  const [description, setDescription] = useState(q.description);
  const [due, setDue] = useState(toDateInput(q.dueAt));
  const [limit, setLimit] = useState(q.timeLimitMinutes ? String(q.timeLimitMinutes) : '');
  const [tries, setTries] = useState(String(q.attemptsAllowed));
  const [showAnswers, setShowAnswers] = useState(q.showAnswers);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!open) return <button type="button" onClick={() => setOpen(true)} className={secondaryButton}>Quiz settings</button>;
  const save = async () => {
    setBusy(true); setError('');
    try { await learningApi.updateQuiz(q.courseId, q.id, { title, description, dueAt: fromDateInput(due), timeLimitMinutes: limit ? Number(limit) : null, attemptsAllowed: Number(tries), showAnswers }); setOpen(false); onSaved(); }
    catch (err) { setError(friendlyError(err, 'Could not save the quiz.')); } finally { setBusy(false); }
  };
  return (
    <form className={`${card} space-y-3 p-4 sm:p-5`} aria-label="Quiz settings" onSubmit={event => { event.preventDefault(); void save(); }}>
      {error && <ErrorBox message={error} />}
      <label className="block text-[14px] font-semibold">Title<input value={title} onChange={event => setTitle(event.target.value.slice(0, 150))} className={`${field} mt-1 font-normal`} /></label>
      <label className="block text-[14px] font-semibold">Description<textarea value={description} onChange={event => setDescription(event.target.value.slice(0, 2000))} rows={3} className={`${textArea} mt-1 font-normal`} /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-[14px] font-semibold">Closes (optional)<input type="datetime-local" value={due} onChange={event => setDue(event.target.value)} className={`${field} mt-1 font-normal`} /></label>
        <label className="block text-[14px] font-semibold">Time limit in minutes (empty = none)<input type="number" min={1} max={300} value={limit} onChange={event => setLimit(event.target.value)} className={`${field} mt-1 font-normal`} /></label>
        <label className="block text-[14px] font-semibold">Attempts allowed<input type="number" min={1} max={10} value={tries} onChange={event => setTries(event.target.value)} className={`${field} mt-1 font-normal`} /></label>
        <label className="block text-[14px] font-semibold">After handing in
          <select value={showAnswers} onChange={event => setShowAnswers(event.target.value as typeof showAnswers)} className={`${field} mt-1 font-normal`}>
            <option value="after_submit">Show the right answers</option><option value="never">Show only the score</option>
          </select>
        </label>
      </div>
      <div className="flex gap-2"><button type="button" onClick={() => setOpen(false)} className={secondaryButton}>Cancel</button><button type="submit" disabled={busy || title.trim().length < 2} className={primaryButton}>{busy && <Loader2 size={15} className="animate-spin" />}Save</button></div>
    </form>
  );
};

type Draft = { type: QuestionType; prompt: string; points: string; options: string[]; correct: string[]; accepted: string };
const toDraft = (q: QuestionView): Draft => ({
  type: q.type, prompt: q.prompt, points: String(q.points),
  options: q.type === 'single' || q.type === 'multiple' ? q.options.map(o => o.text) : ['', ''],
  correct: q.type === 'short' ? [] : q.type === 'true_false' ? (q.correct || []) : (q.correct || []).map(id => String(Number(id.slice(1)) - 1)),
  accepted: q.type === 'short' ? (q.correct || []).join('\n') : ''
});
const blank = (): Draft => ({ type: 'single', prompt: '', points: '1', options: ['', ''], correct: [], accepted: '' });

const QuestionEditor: React.FC<{ view: QuizDetailView; courseId: string; onSaved: () => void }> = ({ view, courseId, onSaved }) => {
  const [drafts, setDrafts] = useState<Draft[]>(() => view.questions.length ? view.questions.map(toDraft) : [blank()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = view.attempts.length > 0;
  const change = (index: number, next: Partial<Draft>) => setDrafts(list => list.map((item, i) => (i === index ? { ...item, ...next } : item)));
  const save = async () => {
    setBusy(true); setError('');
    const questions: QuestionInput[] = drafts.map(d => ({
      type: d.type, prompt: d.prompt, points: Number(d.points) || 1,
      ...(d.type === 'single' || d.type === 'multiple' ? { options: d.options, correct: d.correct.map(i => `o${Number(i) + 1}`) } : {}),
      ...(d.type === 'true_false' ? { correct: d.correct } : {}),
      ...(d.type === 'short' ? { correct: d.accepted.split('\n').map(x => x.trim()).filter(Boolean) } : {})
    })) as QuestionInput[];
    try { await learningApi.saveQuestions(courseId, view.quiz.id, questions); onSaved(); }
    catch (err) { setError(friendlyError(err, 'Could not save the questions.')); } finally { setBusy(false); }
  };
  if (locked) {
    return (
      <section className={`${card} p-4 sm:p-5`} aria-label="Questions">
        <h3 className="mb-1 text-[16px] font-bold">Questions</h3>
        <p className="mb-3 text-[13px] text-[#65676B]">People have taken this quiz, so the questions can't change (marks stay fair).</p>
        <ol className="list-decimal space-y-2 pl-5 text-[15px]">{view.questions.map(q => <li key={q.id}>{q.prompt} <span className="text-[13px] text-[#65676B]">({q.points} pt)</span></li>)}</ol>
      </section>
    );
  }
  return (
    <section className={`${card} space-y-4 p-4 sm:p-5`} aria-label="Questions" data-testid="question-editor">
      <h3 className="text-[16px] font-bold">Questions</h3>
      {error && <ErrorBox message={error} />}
      {drafts.map((d, index) => (
        <div key={index} className="space-y-2 rounded-md border border-[#E4E6EB] p-3" data-testid="question-draft">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14px] font-bold">Question {index + 1}</span>
            <select value={d.type} aria-label={`Question ${index + 1} type`} onChange={event => change(index, { type: event.target.value as QuestionType, correct: [] })} className="h-9 rounded-md border border-[#DADDE1] bg-white px-2 text-[14px]">
              {(Object.keys(TYPE_LABEL) as QuestionType[]).map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
            <label className="flex items-center gap-1 text-[14px]">Points<input type="number" min={1} max={100} value={d.points} onChange={event => change(index, { points: event.target.value })} className="h-9 w-16 rounded-md border border-[#DADDE1] px-2" /></label>
            <span className="flex-1" />
            {drafts.length > 1 && <button type="button" aria-label={`Remove question ${index + 1}`} onClick={() => setDrafts(list => list.filter((_, i) => i !== index))} className="grid h-9 w-9 place-items-center rounded-full text-[#C62828] hover:bg-[#FDECEA]"><Trash2 size={16} /></button>}
          </div>
          <textarea value={d.prompt} onChange={event => change(index, { prompt: event.target.value.slice(0, 1000) })} rows={2} aria-label={`Question ${index + 1}`} placeholder="Write the question" className={textArea} />
          {(d.type === 'single' || d.type === 'multiple') && (
            <div className="space-y-1.5">
              <p className="text-[13px] text-[#65676B]">Tick the right {d.type === 'single' ? 'answer' : 'answers'}.</p>
              {d.options.map((option, oi) => (
                <div key={oi} className="flex items-center gap-2">
                  <input type={d.type === 'single' ? 'radio' : 'checkbox'} name={`correct-${index}`} aria-label={`Option ${oi + 1} is right`} checked={d.correct.includes(String(oi))} className="h-4 w-4 accent-[#0B5C3F]"
                    onChange={event => change(index, { correct: d.type === 'single' ? [String(oi)] : event.target.checked ? [...d.correct, String(oi)] : d.correct.filter(c => c !== String(oi)) })} />
                  <input value={option} aria-label={`Option ${oi + 1}`} placeholder={`Option ${oi + 1}`} onChange={event => change(index, { options: d.options.map((o, i) => (i === oi ? event.target.value.slice(0, 300) : o)) })} className="h-10 flex-1 rounded-md border border-[#DADDE1] px-3 text-[14px]" />
                  {d.options.length > 2 && <button type="button" aria-label={`Remove option ${oi + 1}`} onClick={() => change(index, { options: d.options.filter((_, i) => i !== oi), correct: d.correct.filter(c => c !== String(oi)).map(c => (Number(c) > oi ? String(Number(c) - 1) : c)) })} className="grid h-8 w-8 place-items-center rounded-full hover:bg-[#F0F2F5]"><X size={15} /></button>}
                </div>
              ))}
              {d.options.length < 8 && <button type="button" onClick={() => change(index, { options: [...d.options, ''] })} className="text-[14px] font-semibold" style={{ color: GREEN }}>+ Add option</button>}
            </div>
          )}
          {d.type === 'true_false' && (
            <div className="flex gap-4 text-[14px]">
              {['true', 'false'].map(value => <label key={value} className="flex items-center gap-1.5"><input type="radio" name={`tf-${index}`} checked={d.correct[0] === value} onChange={() => change(index, { correct: [value] })} className="h-4 w-4 accent-[#0B5C3F]" />{value === 'true' ? 'True is right' : 'False is right'}</label>)}
            </div>
          )}
          {d.type === 'short' && (
            <label className="block text-[13px] text-[#65676B]">Accepted answers, one per line (capital letters and extra spaces don't matter)
              <textarea value={d.accepted} onChange={event => change(index, { accepted: event.target.value.slice(0, 2000) })} rows={2} aria-label={`Question ${index + 1} accepted answers`} className={`${textArea} mt-1`} />
            </label>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {drafts.length < 100 && <button type="button" onClick={() => setDrafts(list => [...list, blank()])} className={secondaryButton}><Plus size={15} />Add question</button>}
        <button type="button" disabled={busy} onClick={() => void save()} className={primaryButton}>{busy && <Loader2 size={15} className="animate-spin" />}Save questions</button>
      </div>
    </section>
  );
};

const Results: React.FC<{ view: QuizDetailView }> = ({ view }) => (
  <section className={`${card} p-4 sm:p-5`} aria-label="Results" data-testid="quiz-results">
    <h3 className="mb-2 text-[16px] font-bold">Results ({view.attempts.length})</h3>
    {view.attempts.length === 0 ? <p className="text-[14px] text-[#65676B]">Nobody has taken this quiz yet.</p> : (
      <ul className="divide-y divide-[#E4E6EB]">{view.attempts.map(item => (
        <li key={item.id} className="flex items-center gap-2 py-2 text-[14px]">
          <span className="min-w-0 flex-1 truncate font-semibold">{item.student?.name}</span>
          <span className="text-[#65676B]">{item.submittedAt ? formatWhen(item.submittedAt) : ''}{item.overtime ? ' · Over time' : ''}</span>
          <span className="w-16 text-right font-bold" style={{ color: GREEN }}>{item.score}/{item.maxScore}</span>
        </li>
      ))}</ul>
    )}
  </section>
);

const TakeQuiz: React.FC<{ view: QuizDetailView; courseId: string; busy: string; act: (key: string, run: () => Promise<unknown>, done?: string) => Promise<void>; onStarted: () => Promise<void>; onResult: (result: QuizResultView) => void }> = ({ view, courseId, busy, act, onStarted, onResult }) => {
  const open = view.openAttempt || null;
  const [answers, setAnswers] = useState<Record<string, string[]>>(open?.answers || {});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!open?.endsAt) return; const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, [open?.endsAt]);
  const closed = Boolean(view.quiz.dueAt && Date.now() > view.quiz.dueAt);
  const left = view.attemptsLeft ?? 0;
  const best = view.attempts.length ? Math.max(...view.attempts.map(item => item.score)) : null;

  if (!open) {
    return (
      <section className={`${card} p-4 sm:p-5`} aria-label="Take the quiz" data-testid="take-quiz">
        {best !== null && <p className="mb-2 text-[15px]">Your best score: <b style={{ color: GREEN }} data-testid="best-score">{best}/{view.quiz.maxScore}</b></p>}
        {view.attempts.length > 0 && <ul className="mb-3 text-[13px] text-[#65676B]">{view.attempts.map((item, i) => <li key={item.id}>Attempt {i + 1}: {item.score}/{item.maxScore}{item.submittedAt ? ` · ${formatWhen(item.submittedAt)}` : ''}</li>)}</ul>}
        {closed ? <p className="text-[14px] font-semibold text-[#C62828]">This quiz has closed.</p>
          : left > 0 ? <button type="button" disabled={busy !== ''} onClick={() => void act('start', async () => { await learningApi.startAttempt(courseId, view.quiz.id); await onStarted(); })} className={primaryButton} data-testid="start-quiz">
              {busy === 'start' && <Loader2 size={15} className="animate-spin" />}{view.attempts.length ? `Try again (${left} left)` : 'Start quiz'}</button>
          : <p className="text-[14px] text-[#65676B]">You have used all your attempts.</p>}
      </section>
    );
  }
  const remaining = open.endsAt ? Math.max(0, open.endsAt - now) : null;
  const set = (question: QuestionView, value: string, checked = true) => setAnswers(current => {
    const list = current[question.id] || [];
    if (question.type === 'multiple') return { ...current, [question.id]: checked ? [...new Set([...list, value])] : list.filter(item => item !== value) };
    return { ...current, [question.id]: value ? [value] : [] };
  });
  return (
    <form className={`${card} space-y-4 p-4 sm:p-5`} aria-label="Quiz questions" data-testid="quiz-form" onSubmit={event => { event.preventDefault(); void act('submit', async () => onResult(await learningApi.submitAttempt(courseId, view.quiz.id, open.id, answers))); }}>
      {remaining !== null && <p className={`text-[14px] font-bold ${remaining < 60_000 ? 'text-[#C62828]' : ''}`} role="timer">Time left: {Math.floor(remaining / 60000)}:{String(Math.floor((remaining % 60000) / 1000)).padStart(2, '0')}</p>}
      {view.questions.map((question, index) => (
        <fieldset key={question.id} className="space-y-1.5" data-testid="quiz-question">
          <legend className="mb-1 text-[15px] font-semibold">{index + 1}. {question.prompt} <span className="text-[13px] font-normal text-[#65676B]">({question.points} pt)</span></legend>
          {question.type === 'short'
            ? <input value={(answers[question.id] || [''])[0] || ''} onChange={event => set(question, event.target.value.slice(0, 300))} aria-label={`Answer ${index + 1}`} className={field} />
            : question.options.map(option => (
              <label key={option.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[15px] hover:bg-[#F7F8FA]">
                <input type={question.type === 'multiple' ? 'checkbox' : 'radio'} name={question.id} checked={(answers[question.id] || []).includes(option.id)} onChange={event => set(question, option.id, event.target.checked)} className="h-4 w-4 accent-[#0B5C3F]" />{option.text}
              </label>
            ))}
        </fieldset>
      ))}
      <button type="submit" disabled={busy !== ''} className={primaryButton} data-testid="submit-quiz">{busy === 'submit' && <Loader2 size={15} className="animate-spin" />}Hand in quiz</button>
    </form>
  );
};

const ResultCard: React.FC<{ result: QuizResultView; onDone: () => void }> = ({ result, onDone }) => (
  <section className={`${card} p-4 sm:p-5`} aria-label="Your result" data-testid="quiz-result">
    <p className="text-[15px]">Your score</p>
    <p className="text-[28px] font-bold" style={{ color: GREEN }} data-testid="quiz-score">{result.score}/{result.maxScore}</p>
    {result.overtime && <p className="text-[13px] text-[#8A5300]">Handed in after the time limit. Your teacher can see this.</p>}
    {result.review && <ol className="mt-3 space-y-3">{result.review.map((q, i) => (
      <li key={q.id} className="rounded-md bg-[#F7F8FA] p-3 text-[14px]">
        <p className="flex items-start gap-1.5 font-semibold">{q.earned > 0 ? <Check size={17} className="mt-0.5 shrink-0 text-[#0B5C3F]" /> : <X size={17} className="mt-0.5 shrink-0 text-[#C62828]" />}{i + 1}. {q.prompt}</p>
        <p className="mt-1 text-[#3A3B3C]">Your answer: {answerText(q, q.given) || '(none)'}</p>
        {q.earned === 0 && <p className="text-[#0B5C3F]">Right answer: {answerText(q, q.correct || [])}</p>}
      </li>
    ))}</ol>}
    <button type="button" onClick={onDone} className={`${secondaryButton} mt-4`}>Done</button>
  </section>
);
const answerText = (q: QuestionView, ids: string[]) => q.type === 'short' ? ids.join(' / ') : ids.map(id => q.options.find(o => o.id === id)?.text || id).join(', ');

export default QuizPage;
