import React from 'react';
import { ArrowLeft, BookOpen, Loader2, Users } from 'lucide-react';
import { useBackButton } from '../hooks/useBackButton';
import { goLearning } from './nav';
import { ROLE_LABEL, type CourseView } from './learningApi';

/** eChat Learning building blocks, in eChat's flat style (white cards on #F0F2F5, green #0B5C3F). */
export const GREEN = '#0B5C3F';
export const card = 'rounded-lg border border-[#DADDE1] bg-white';
export const field = 'h-11 w-full rounded-md border border-[#DADDE1] bg-white px-3 text-[15px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F]';
export const primaryButton = 'inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#0B5C3F] px-4 text-[14px] font-semibold text-white hover:bg-[#094A33] disabled:opacity-60';
export const secondaryButton = 'inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#E4E6EB] px-4 text-[14px] font-semibold text-[#1A1A1A] hover:bg-[#D8DADF] disabled:opacity-60';
export const dangerButton = 'inline-flex h-10 items-center justify-center gap-2 rounded-md bg-[#FDECEA] px-4 text-[14px] font-semibold text-[#C62828] hover:bg-[#F9D9D5] disabled:opacity-60';

export const Spinner: React.FC<{ label?: string }> = ({ label = 'Loading' }) => (
  <p className="py-12 text-center text-[#65676B]" aria-busy="true" aria-label={label}><Loader2 size={22} className="mx-auto animate-spin" /></p>
);
export const ErrorBox: React.FC<{ message: string; onRetry?: () => void }> = ({ message, onRetry }) => (
  <div role="alert" className={`${card} flex flex-wrap items-center gap-3 p-4`}>
    <p className="flex-1 text-[14px] font-semibold text-[#C62828]">{message}</p>
    {onRetry && <button type="button" onClick={onRetry} className={primaryButton}>Try again</button>}
  </div>
);
/** Dates for deadlines: the phone's own time zone in the picker, milliseconds on the server. */
export const toDateInput = (time: number | null) => {
  if (!time) return '';
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
export const fromDateInput = (value: string): number | null => { const time = value ? new Date(value).getTime() : NaN; return Number.isFinite(time) ? time : null; };
export const formatWhen = (time: number) => new Date(time).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const DueText: React.FC<{ dueAt: number | null }> = ({ dueAt }) => {
  if (!dueAt) return <span>No deadline</span>;
  const past = Date.now() > dueAt;
  return <span className={past ? 'font-semibold text-[#C62828]' : ''}>{past ? 'Was due' : 'Due'} {formatWhen(dueAt)}</span>;
};
export const DraftBadge: React.FC = () => <span className="rounded bg-[#FFF4E0] px-1.5 py-0.5 text-[11px] font-bold uppercase text-[#8A5300]">Draft</span>;

export const Notice: React.FC<{ text: string }> = ({ text }) => text ? <p role="status" className="rounded-md bg-[#E7F1EC] px-3 py-2 text-[14px] font-semibold" style={{ color: GREEN }}>{text}</p> : null;

/** Page title with a back arrow (the phone's Back button does the same). */
export const PageHeader: React.FC<{ title: string; back?: string; children?: React.ReactNode }> = ({ title, back = '/learning', children }) => {
  useBackButton(true, () => goLearning(back), `learning-${title}`);
  return (
    <header className="mb-4 flex items-center gap-2">
      <button type="button" onClick={() => goLearning(back)} aria-label="Back" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-[#1A1A1A] ring-1 ring-[#DADDE1] hover:bg-[#F0F2F5]"><ArrowLeft size={19} /></button>
      <h1 className="min-w-0 flex-1 truncate text-[22px] font-bold text-[#1A1A1A]">{title}</h1>
      {children}
    </header>
  );
};

export const StatusBadge: React.FC<{ course: CourseView }> = ({ course }) => {
  if (course.status === 'published') return null;
  const style = course.status === 'suspended' ? 'bg-[#FDECEA] text-[#C62828]' : 'bg-[#FFF4E0] text-[#8A5300]';
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold uppercase ${style}`}>{course.status === 'draft' ? 'Draft' : 'Suspended'}</span>;
};

export const CourseCard: React.FC<{ course: CourseView }> = ({ course }) => (
  <button type="button" onClick={() => goLearning(`/learning/courses/${course.id}`)} data-testid="course-card" className={`${card} flex w-full items-start gap-3 p-3 text-left hover:bg-[#F7F8FA] sm:p-4`}>
    <span className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-[#E7F1EC]" style={{ color: GREEN }}><BookOpen size={22} /></span>
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-center gap-1.5"><span className="text-[16px] font-bold text-[#1A1A1A]">{course.title}</span><StatusBadge course={course} /></span>
      {course.summary && <span className="mt-0.5 block text-[14px] text-[#3A3B3C]">{course.summary}</span>}
      <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[#65676B]">
        <span>{course.category}</span>
        <span className="inline-flex items-center gap-1"><Users size={13} />{course.memberCount}</span>
        <span>By {course.owner.name}</span>
        {course.myRole && <span className="font-semibold" style={{ color: GREEN }}>{ROLE_LABEL[course.myRole]}</span>}
      </span>
      {typeof course.myProgress === 'number' && (
        <span className="mt-2 flex items-center gap-2" data-testid="course-card-progress">
          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#E4E6EB]" role="progressbar" aria-label={`${course.title} progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={course.myProgress}><span className="block h-full rounded-full" style={{ width: `${course.myProgress}%`, background: GREEN }} /></span>
          <span className="text-[12px] font-semibold text-[#65676B]">{course.myProgress}%</span>
        </span>
      )}
    </span>
  </button>
);
