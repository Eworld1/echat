import React, { useCallback, useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { friendlyError } from '../services/friendlyError';
import { CATEGORIES, learningApi, type CourseView } from './learningApi';
import { CourseCard, ErrorBox, PageHeader, Spinner, card, field } from './ui';

/** /learning/courses: published courses that are listed, with search and categories. */
export const BrowseCourses: React.FC = () => {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [courses, setCourses] = useState<CourseView[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try { setCourses((await learningApi.browse(query, category)).courses); }
    catch (err) { setError(friendlyError(err, 'Could not load courses. Please try again.')); }
  }, [query, category]);
  useEffect(() => { setCourses(null); void load(); }, [load]);
  useEffect(() => { const timer = window.setTimeout(() => setQuery(q.trim()), 350); return () => window.clearTimeout(timer); }, [q]);

  const chip = (value: string, label: string) => (
    <button key={label} type="button" onClick={() => setCategory(value)} aria-pressed={category === value}
      className={`h-9 shrink-0 rounded-full px-3.5 text-[14px] font-semibold ${category === value ? 'bg-[#0B5C3F] text-white' : 'bg-white text-[#1A1A1A] ring-1 ring-[#DADDE1] hover:bg-[#F0F2F5]'}`}>{label}</button>
  );
  return (
    <main className="ec-human mx-auto w-full max-w-3xl px-3 pb-24 pt-3 sm:px-4" data-testid="learning-browse">
      <PageHeader title="Browse courses" />
      <label className="relative mb-3 block">
        <Search size={17} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#65676B]" />
        <input type="search" value={q} onChange={event => setQ(event.target.value)} placeholder="Search courses" aria-label="Search courses" className={`${field} pl-10`} />
      </label>
      <div className="-mx-3 mb-4 flex gap-2 overflow-x-auto px-3 pb-1">{[chip('', 'All'), ...CATEGORIES.map(item => chip(item, item))]}</div>
      {error ? <ErrorBox message={error} onRetry={() => void load()} />
        : courses === null ? <Spinner />
        : courses.length === 0 ? <p className={`${card} p-6 text-center text-[14px] text-[#65676B]`}>{query || category ? 'No courses match.' : 'No courses yet. Check back soon.'}</p>
        : <div className="space-y-2.5">{courses.map(course => <CourseCard key={course.id} course={course} />)}</div>}
    </main>
  );
};

export default BrowseCourses;
