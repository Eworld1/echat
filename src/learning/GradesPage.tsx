import React, { useCallback, useEffect, useState } from 'react';
import { UserAvatar } from '../components/UserAvatar';
import { friendlyError } from '../services/friendlyError';
import { learningApi, type GradeRowView, type GradesView } from './learningApi';
import { ErrorBox, GREEN, PageHeader, Spinner, card, formatWhen } from './ui';

/** /learning/courses/:id/grades — a learner sees only their own grades; the teaching team sees the gradebook. */
export const GradesPage: React.FC<{ courseId: string }> = ({ courseId }) => {
  const [view, setView] = useState<GradesView | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try { setView(await learningApi.grades(courseId)); } catch (err) { setError(friendlyError(err, 'Could not load the grades.')); }
  }, [courseId]);
  useEffect(() => { void load(); }, [load]);
  const back = `/learning/courses/${courseId}`;
  const team = Boolean(view?.students);

  return (
    <main className="ec-human mx-auto w-full max-w-4xl space-y-3 px-3 pb-24 pt-3 sm:px-4" data-testid="grades-page">
      <PageHeader title={view ? (team ? 'Gradebook' : 'My grades') : 'Grades'} back={back} />
      {!view ? (error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Spinner />) : team ? (
        <section className={`${card} overflow-x-auto p-0`} aria-label="Gradebook">
          {view.students!.length === 0 ? <p className="p-4 text-[14px] text-[#65676B]">No learners in this course yet.</p> : (
            <table className="w-full min-w-[480px] text-left text-[14px]" data-testid="gradebook">
              <thead className="bg-[#F7F8FA] text-[13px] text-[#65676B]">
                <tr><th className="p-3 font-semibold">Learner</th>{view.columns!.map(col => <th key={col.id} className="p-3 font-semibold">{col.title}</th>)}<th className="p-3 font-semibold">Average</th></tr>
              </thead>
              <tbody className="divide-y divide-[#E4E6EB]">{view.students!.map(student => (
                <tr key={student.userId}>
                  <td className="p-3"><span className="flex items-center gap-2"><UserAvatar src={student.avatar} name={student.name} size={28} /><span className="font-semibold">{student.name}</span></span></td>
                  {view.columns!.map(col => { const g = student.grades.find(item => item.targetId === col.id); return <td key={col.id} className="p-3">{g ? `${g.points}/${g.maxPoints}` : <span className="text-[#8A8D91]">–</span>}</td>; })}
                  <td className="p-3 font-bold" style={{ color: GREEN }}>{student.average === null ? '–' : `${student.average}%`}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
      ) : (
        <>
          <section className={`${card} p-4 sm:p-5`} aria-label="Average">
            <p className="text-[14px] text-[#65676B]">Your average in this course</p>
            <p className="text-[28px] font-bold" style={{ color: GREEN }} data-testid="my-average">{view.average === null || view.average === undefined ? '–' : `${view.average}%`}</p>
            <p className="text-[12px] text-[#65676B]">Only you and the teaching team can see your grades.</p>
          </section>
          <section className={`${card} p-4 sm:p-5`} aria-label="Grades">
            {view.grades!.length === 0 ? <p className="text-[14px] text-[#65676B]">No grades yet.</p> : (
              <ul className="divide-y divide-[#E4E6EB]" data-testid="my-grades">{view.grades!.map((g: GradeRowView) => (
                <li key={`${g.kind}-${g.targetId}`} className="py-2.5">
                  <div className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{g.title}</span><span className="text-[15px] font-bold" style={{ color: GREEN }}>{g.points}/{g.maxPoints}</span></div>
                  <p className="text-[12px] text-[#65676B]">{g.kind === 'quiz' ? 'Quiz (best attempt)' : 'Assignment'} · {formatWhen(g.gradedAt)}</p>
                  {g.feedback && <p className="mt-1 whitespace-pre-wrap text-[14px] text-[#3A3B3C]">{g.feedback}</p>}
                </li>
              ))}</ul>
            )}
          </section>
        </>
      )}
    </main>
  );
};

export default GradesPage;
