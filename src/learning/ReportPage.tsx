import React, { useCallback, useEffect, useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { UserAvatar } from '../components/UserAvatar';
import { friendlyError } from '../services/friendlyError';
import { learningApi, type ReportView } from './learningApi';
import { ProgressBar } from './ProgressCard';
import { ErrorBox, GREEN, PageHeader, Spinner, card, formatWhen, secondaryButton } from './ui';

const show = (value: number | null) => (value === null ? '–' : `${value}%`);

/** /learning/courses/:id/report — the teaching team's course report: every learner, every piece of work. */
export const ReportPage: React.FC<{ courseId: string }> = ({ courseId }) => {
  const [report, setReport] = useState<ReportView | null>(null);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const load = useCallback(async () => {
    setError('');
    try { setReport(await learningApi.report(courseId)); } catch (err) { setError(friendlyError(err, 'Could not load the report.')); }
  }, [courseId]);
  useEffect(() => { void load(); }, [load]);
  const back = `/learning/courses/${courseId}`;
  const download = async () => {
    setDownloading(true); setError('');
    try { await learningApi.downloadReport(courseId); } catch (err) { setError(friendlyError(err, 'Could not download the report.')); } finally { setDownloading(false); }
  };

  if (!report) return <main className="ec-human mx-auto w-full max-w-5xl px-3 pb-24 pt-3 sm:px-4"><PageHeader title="Course report" back={back} />{error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Spinner />}</main>;
  const { summary } = report;
  const stat = (label: string, value: string) => <div className="rounded-md bg-[#F7F8FA] p-3"><dt className="text-[13px] text-[#65676B]">{label}</dt><dd className="text-[20px] font-bold text-[#1A1A1A]">{value}</dd></div>;

  return (
    <main className="ec-human mx-auto w-full max-w-5xl space-y-3 px-3 pb-24 pt-3 sm:space-y-4 sm:px-4" data-testid="report-page">
      <PageHeader title="Course report" back={back}>
        <button type="button" disabled={downloading} onClick={() => void download()} className={secondaryButton} data-testid="download-report">{downloading ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}<span className="hidden sm:inline">Download</span></button>
      </PageHeader>
      {error && <ErrorBox message={error} />}
      <section className={`${card} p-4 sm:p-5`} aria-label="Summary">
        <h2 className="mb-3 text-[17px] font-bold">{report.course.title}</h2>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" data-testid="report-summary">
          {stat('Learners', String(summary.learners))}
          {stat('Completed', String(summary.completed))}
          {stat('Average progress', show(summary.averageProgress))}
          {stat('Average grade', show(summary.averageGrade))}
          {stat('Average attendance', show(summary.averageAttendance))}
        </dl>
        <p className="mt-3 text-[13px] text-[#65676B]">Counted from {summary.lessons} published lessons, {summary.assignments} assignments, {summary.quizzes} quizzes and {summary.classesHeld} live classes. Only the teaching team can see this.</p>
      </section>

      <section className={`${card} overflow-x-auto p-0`} aria-label="Learners">
        <h3 className="px-4 pt-4 text-[16px] font-bold">Learners</h3>
        {report.learners.length === 0 ? <p className="p-4 text-[14px] text-[#65676B]">No learners yet.</p> : (
          <table className="mt-2 w-full min-w-[720px] text-left text-[14px]" data-testid="report-learners">
            <thead className="bg-[#F7F8FA] text-[13px] text-[#65676B]"><tr>
              <th className="p-3 font-semibold">Learner</th><th className="p-3 font-semibold">Progress</th><th className="p-3 font-semibold">Lessons</th><th className="p-3 font-semibold">Assignments</th><th className="p-3 font-semibold">Quizzes</th><th className="p-3 font-semibold">Attendance</th><th className="p-3 font-semibold">Grade</th><th className="p-3 font-semibold">Last active</th>
            </tr></thead>
            <tbody className="divide-y divide-[#E4E6EB]">{report.learners.map(row => (
              <tr key={row.userId}>
                <td className="p-3"><span className="flex items-center gap-2"><UserAvatar src={row.avatar} name={row.name} size={28} /><span className="font-semibold">{row.name}</span></span></td>
                <td className="w-36 p-3"><span className="mb-1 block font-semibold" style={{ color: GREEN }}>{row.completed ? 'Completed' : show(row.percent)}</span><ProgressBar percent={row.completed ? 100 : row.percent} label={`${row.name}'s progress`} /></td>
                <td className="p-3">{row.lessons.done}/{row.lessons.total}</td>
                <td className="p-3">{row.assignments.handedIn}/{row.assignments.total}{row.assignments.late ? <span className="text-[#C62828]"> · {row.assignments.late} late</span> : null}</td>
                <td className="p-3">{row.quizzes.taken}/{row.quizzes.total}</td>
                <td className="p-3">{row.classes.held ? `${row.classes.attended}/${row.classes.held}` : '–'}</td>
                <td className="p-3 font-semibold">{show(row.averageGrade)}</td>
                <td className="p-3 text-[#65676B]">{row.lastActiveAt ? formatWhen(row.lastActiveAt) : 'Not yet'}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>

      <div className="grid gap-3 sm:gap-4 lg:grid-cols-3">
        <section className={`${card} p-4`} aria-label="Assignments">
          <h3 className="mb-2 text-[16px] font-bold">Assignments</h3>
          {report.assignments.length === 0 ? <p className="text-[14px] text-[#65676B]">None published.</p> : <ul className="divide-y divide-[#E4E6EB]">{report.assignments.map(item => (
            <li key={item.id} className="py-2 text-[14px]"><span className="block font-semibold">{item.title}</span><span className="text-[#65676B]">{item.handedIn}/{item.of} handed in{item.late ? ` · ${item.late} late` : ''} · {item.graded} graded · avg {show(item.averageGrade)}</span></li>
          ))}</ul>}
        </section>
        <section className={`${card} p-4`} aria-label="Quizzes">
          <h3 className="mb-2 text-[16px] font-bold">Quizzes</h3>
          {report.quizzes.length === 0 ? <p className="text-[14px] text-[#65676B]">None published.</p> : <ul className="divide-y divide-[#E4E6EB]">{report.quizzes.map(item => (
            <li key={item.id} className="py-2 text-[14px]"><span className="block font-semibold">{item.title}</span><span className="text-[#65676B]">{item.taken}/{item.of} taken · avg {show(item.averageScore)}</span></li>
          ))}</ul>}
        </section>
        <section className={`${card} p-4`} aria-label="Live classes">
          <h3 className="mb-2 text-[16px] font-bold">Live classes</h3>
          {report.classes.length === 0 ? <p className="text-[14px] text-[#65676B]">None held yet.</p> : <ul className="divide-y divide-[#E4E6EB]">{report.classes.map(item => (
            <li key={item.id} className="py-2 text-[14px]"><span className="block font-semibold">{item.title}</span><span className="text-[#65676B]">{formatWhen(item.startedAt)} · {item.attended}/{item.of} attended</span></li>
          ))}</ul>}
        </section>
      </div>
    </main>
  );
};

export default ReportPage;
