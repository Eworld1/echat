import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, TrendingUp } from 'lucide-react';
import { learningApi, type ProgressView } from './learningApi';
import { GREEN, card } from './ui';

export const ProgressBar: React.FC<{ percent: number | null; label: string }> = ({ percent, label }) => (
  <div className="h-2 w-full overflow-hidden rounded-full bg-[#E4E6EB]" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? 0}>
    <div className="h-full rounded-full" style={{ width: `${percent ?? 0}%`, background: GREEN }} />
  </div>
);

/** On the course page, for learners: how far they are, counted from what they really did. */
export const ProgressCard: React.FC<{ courseId: string }> = ({ courseId }) => {
  const [progress, setProgress] = useState<ProgressView | null | undefined>(undefined);
  const load = useCallback(async () => { try { setProgress((await learningApi.progress(courseId)).progress); } catch { setProgress(null); } }, [courseId]);
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener('echat:learning-progress', again);
    return () => window.removeEventListener('echat:learning-progress', again);
  }, [load]);
  if (!progress) return null;
  const row = (label: string, value: string) => <div className="flex justify-between gap-2 py-1.5 text-[14px]"><dt className="text-[#65676B]">{label}</dt><dd className="font-semibold text-[#1A1A1A]">{value}</dd></div>;
  return (
    <section className={`${card} p-4 sm:p-5`} aria-label="Your progress" data-testid="course-progress">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="flex flex-1 items-center gap-2 text-[16px] font-bold text-[#1A1A1A]"><TrendingUp size={17} />Your progress</h3>
        {progress.completed
          ? <span className="inline-flex items-center gap-1 text-[14px] font-bold" style={{ color: GREEN }}><CheckCircle2 size={16} />Completed</span>
          : <span className="text-[18px] font-bold" style={{ color: GREEN }} data-testid="progress-percent">{progress.percent === null ? '–' : `${progress.percent}%`}</span>}
      </div>
      <ProgressBar percent={progress.completed ? 100 : progress.percent} label="Course progress" />
      {progress.percent === null && <p className="mt-2 text-[13px] text-[#65676B]">Nothing to complete yet. Progress starts when the teacher publishes lessons, assignments or quizzes.</p>}
      <dl className="mt-3 divide-y divide-[#E4E6EB]">
        {row('Lessons done', `${progress.lessons.done} of ${progress.lessons.total}`)}
        {row('Assignments handed in', `${progress.assignments.handedIn} of ${progress.assignments.total}${progress.assignments.late ? ` (${progress.assignments.late} late)` : ''}`)}
        {row('Quizzes taken', `${progress.quizzes.taken} of ${progress.quizzes.total}`)}
        {row('Live classes attended', progress.classes.held ? `${progress.classes.attended} of ${progress.classes.held} (${progress.attendanceRate}%)` : 'None held yet')}
        {row('Average grade', progress.averageGrade === null ? '–' : `${progress.averageGrade}%`)}
      </dl>
    </section>
  );
};

export default ProgressCard;
