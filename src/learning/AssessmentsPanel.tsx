import React, { useCallback, useEffect, useState } from 'react';
import { ChevronRight, ClipboardList, GraduationCap, ListChecks, Loader2, Plus } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { learningApi, type AssignmentsView, type QuizzesView } from './learningApi';
import { goLearning } from './nav';
import { DraftBadge, DueText, ErrorBox, GREEN, card, field, primaryButton, secondaryButton } from './ui';

/** On the course page: assignments and quizzes, with "add" for the teaching team and a link to grades. */
export const AssessmentsPanel: React.FC<{ courseId: string }> = ({ courseId }) => {
  const [work, setWork] = useState<AssignmentsView | null>(null);
  const [quizzes, setQuizzes] = useState<QuizzesView | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState<'' | 'assignment' | 'quiz'>('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError('');
    try {
      const [a, q] = await Promise.all([learningApi.assignments(courseId), learningApi.quizzes(courseId)]);
      setWork(a); setQuizzes(q);
    } catch (err) { setError(friendlyError(err, 'Could not load the assignments.')); }
  }, [courseId]);
  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    setBusy(true); setError('');
    try {
      if (adding === 'assignment') {
        const { assignment } = await learningApi.createAssignment(courseId, { title });
        goLearning(`/learning/courses/${courseId}/assignments/${assignment.id}`);
      } else {
        const { quiz } = await learningApi.createQuiz(courseId, { title });
        goLearning(`/learning/courses/${courseId}/quizzes/${quiz.id}`);
      }
    } catch (err) { setError(friendlyError(err, 'Could not add it. Please try again.')); setBusy(false); }
  };

  if (!work || !quizzes) return <section className={`${card} p-4 sm:p-5`} aria-label="Assignments and quizzes">{error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Loader2 size={20} className="mx-auto animate-spin text-[#65676B]" />}</section>;
  const canManage = work.canManage;
  const empty = work.assignments.length === 0 && quizzes.quizzes.length === 0;

  return (
    <section className={`${card} p-4 sm:p-5`} aria-label="Assignments and quizzes" data-testid="assessments-panel">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="flex flex-1 items-center gap-2 text-[16px] font-bold text-[#1A1A1A]"><ClipboardList size={17} />Assignments and quizzes</h3>
        <button type="button" onClick={() => goLearning(`/learning/courses/${courseId}/grades`)} className={secondaryButton}><GraduationCap size={15} />{work.canGrade ? 'Gradebook' : 'My grades'}</button>
      </div>
      {error && <ErrorBox message={error} />}
      {empty && <p className="py-3 text-[14px] text-[#65676B]">{canManage ? 'No assignments or quizzes yet. Add one below.' : 'No assignments or quizzes yet.'}</p>}

      <ul className="divide-y divide-[#E4E6EB]">
        {work.assignments.map(item => (
          <li key={item.id}>
            <button type="button" data-testid="assignment-row" onClick={() => goLearning(`/learning/courses/${courseId}/assignments/${item.id}`)} className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-[#F7F8FA]">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#E7F1EC]" style={{ color: GREEN }}><ClipboardList size={19} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5"><span className="text-[15px] font-semibold text-[#1A1A1A]">{item.title}</span>{item.status === 'draft' && <DraftBadge />}</span>
                <span className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-[#65676B]">
                  <DueText dueAt={item.dueAt} /><span>{item.maxPoints} points</span>
                  {item.counts && <span>{item.counts.submitted} handed in · {item.counts.graded} graded</span>}
                  {item.mine !== undefined && <span className="font-semibold" style={{ color: GREEN }}>{statusLabel(item.mine)}</span>}
                </span>
              </span>
              <ChevronRight size={18} className="shrink-0 text-[#65676B]" />
            </button>
          </li>
        ))}
        {quizzes.quizzes.map(item => (
          <li key={item.id}>
            <button type="button" data-testid="quiz-row" onClick={() => goLearning(`/learning/courses/${courseId}/quizzes/${item.id}`)} className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-[#F7F8FA]">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[#E7F1EC]" style={{ color: GREEN }}><ListChecks size={19} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5"><span className="text-[15px] font-semibold text-[#1A1A1A]">{item.title}</span>{item.status === 'draft' && <DraftBadge />}</span>
                <span className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-[#65676B]">
                  <span>Quiz · {item.questionCount} {item.questionCount === 1 ? 'question' : 'questions'}</span><DueText dueAt={item.dueAt} />
                  {item.attemptCount !== undefined && <span>{item.attemptCount} taken</span>}
                  {item.bestScore !== undefined && item.bestScore !== null && <span className="font-semibold" style={{ color: GREEN }}>Best: {item.bestScore}/{item.maxScore}</span>}
                </span>
              </span>
              <ChevronRight size={18} className="shrink-0 text-[#65676B]" />
            </button>
          </li>
        ))}
      </ul>

      {canManage && (adding ? (
        <form className="mt-3 space-y-2 rounded-md bg-[#F7F8FA] p-3" onSubmit={event => { event.preventDefault(); void create(); }}>
          <label className="block text-[14px] font-semibold text-[#1A1A1A]" htmlFor="new-assessment-title">{adding === 'assignment' ? 'Assignment title' : 'Quiz title'}</label>
          <input id="new-assessment-title" autoFocus value={title} onChange={event => setTitle(event.target.value.slice(0, 150))} className={field} />
          <div className="flex gap-2">
            <button type="button" onClick={() => { setAdding(''); setTitle(''); }} className={secondaryButton}>Cancel</button>
            <button type="submit" disabled={busy || title.trim().length < 2} className={primaryButton}>{busy && <Loader2 size={15} className="animate-spin" />}Add</button>
          </div>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => setAdding('assignment')} className={secondaryButton}><Plus size={15} />Add assignment</button>
          <button type="button" onClick={() => setAdding('quiz')} className={secondaryButton}><Plus size={15} />Add quiz</button>
        </div>
      ))}
    </section>
  );
};

function statusLabel(mine: AssignmentsView['assignments'][number]['mine']) {
  if (!mine || mine.status === 'draft') return 'Not handed in';
  if (mine.status === 'graded' && mine.grade) return `Graded: ${mine.grade.points}/${mine.grade.maxPoints}`;
  return mine.late ? 'Handed in late' : 'Handed in';
}

export default AssessmentsPanel;
