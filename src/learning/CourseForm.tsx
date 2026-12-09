import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { CATEGORIES, LEVELS, learningApi, type CourseInput, type CourseView } from './learningApi';
import { goLearning } from './nav';
import { card, field, PageHeader, primaryButton, secondaryButton } from './ui';

/** Create a course (/learning/courses/new) or edit one (inside the course page). */
export const CourseForm: React.FC<{ course?: CourseView; onSaved?: (course: CourseView) => void; onCancel?: () => void }> = ({ course, onSaved, onCancel }) => {
  const [input, setInput] = useState<Required<CourseInput>>({
    title: course?.title || '', summary: course?.summary || '', description: course?.description || '',
    category: course?.category || 'Technology', level: course?.level || 'all', listed: course?.listed ?? true, enrollment: course?.enrollment || 'open'
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = <K extends keyof CourseInput>(key: K, value: Required<CourseInput>[K]) => setInput(current => ({ ...current, [key]: value }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (input.title.trim().length < 3) { setError('Give the course a title (at least 3 characters).'); return; }
    setBusy(true); setError('');
    try {
      const saved = course ? await learningApi.updateCourse(course.id, input) : await learningApi.createCourse(input);
      if (onSaved) onSaved(saved.course);
      else goLearning(`/learning/courses/${saved.course.id}`);
    } catch (err) { setError(friendlyError(err, 'Could not save the course. Please try again.')); }
    finally { setBusy(false); }
  };

  const form = (
    <form onSubmit={submit} className={`${card} space-y-4 p-4 sm:p-5`} data-testid="course-form">
      <label className="block text-[13px] font-semibold text-[#1A1A1A]">Course title
        <input value={input.title} onChange={event => set('title', event.target.value)} maxLength={120} required placeholder="e.g. Introduction to Web Design" className={`${field} mt-1 font-normal`} />
      </label>
      <label className="block text-[13px] font-semibold text-[#1A1A1A]">Short summary
        <input value={input.summary} onChange={event => set('summary', event.target.value)} maxLength={200} placeholder="One sentence people see in Browse" className={`${field} mt-1 font-normal`} />
      </label>
      <label className="block text-[13px] font-semibold text-[#1A1A1A]">Description
        <textarea value={input.description} onChange={event => set('description', event.target.value)} maxLength={5000} rows={5} placeholder="What learners will learn, what they need, how the course runs" className="mt-1 w-full rounded-md border border-[#DADDE1] p-3 text-[15px] font-normal outline-none focus:border-[#0B5C3F]" />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-[13px] font-semibold text-[#1A1A1A]">Category
          <select value={input.category} onChange={event => set('category', event.target.value)} className={`${field} mt-1 font-normal`}>{CATEGORIES.map(item => <option key={item}>{item}</option>)}</select>
        </label>
        <label className="block text-[13px] font-semibold text-[#1A1A1A]">Level
          <select value={input.level} onChange={event => set('level', event.target.value)} className={`${field} mt-1 font-normal`}>{LEVELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        </label>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-[13px] font-semibold text-[#1A1A1A]">Who can join</legend>
        <label className="flex items-start gap-2 text-[14px]"><input type="radio" name="enrollment" checked={input.enrollment === 'open'} onChange={() => set('enrollment', 'open')} className="mt-1" /><span><b>Anyone</b>: people join with one tap</span></label>
        <label className="flex items-start gap-2 text-[14px]"><input type="radio" name="enrollment" checked={input.enrollment === 'code'} onChange={() => set('enrollment', 'code')} className="mt-1" /><span><b>Only with the invite code</b>: you share the code</span></label>
      </fieldset>
      <label className="flex items-start gap-2 text-[14px]"><input type="checkbox" checked={input.listed} onChange={event => set('listed', event.target.checked)} className="mt-1" /><span>Show this course in <b>Browse courses</b> once it is published</span></label>
      {error && <p role="alert" className="text-[14px] font-semibold text-[#C62828]">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => (onCancel ? onCancel() : goLearning('/learning'))} className={secondaryButton}>Cancel</button>
        <button type="submit" disabled={busy} className={primaryButton}>{busy && <Loader2 size={15} className="animate-spin" />}{course ? 'Save changes' : 'Create course'}</button>
      </div>
      {!course && <p className="text-[13px] text-[#65676B]">Your course starts as a draft. Only you can see it until you publish it.</p>}
    </form>
  );
  if (course) return form;
  return <main className="ec-human mx-auto w-full max-w-2xl px-3 pb-24 pt-3 sm:px-4"><PageHeader title="Create a course" />{form}</main>;
};

export default CourseForm;
