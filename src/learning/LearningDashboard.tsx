import React, { useCallback, useEffect, useState } from 'react';
import { Bell, BookOpen, CalendarClock, CheckCircle2, ChevronRight, ClipboardList, FileText, GraduationCap, KeyRound, Loader2, Pencil, Plus, RefreshCw, Search, TrendingUp } from 'lucide-react';
import { goLearning } from './nav';
import { CourseCard, DueText } from './ui';
import { MaterialRow } from './LessonsPanel';
import { ClassStatusText } from './ClassesPanel';
import { useBackButton } from '../hooks/useBackButton';
import { UserAvatar } from '../components/UserAvatar';
import { friendlyError } from '../services/friendlyError';
import { learningApi, type LearningDashboardView } from './learningApi';

/**
 * eChat Learning: the dashboard (Stage 2). Everything shown comes from the eChat server; sections that
 * have nothing yet say so plainly. Courses, classes, assignments and materials fill in over the next stages.
 * Look: eChat's flat style (white cards on #F0F2F5, green #0B5C3F, Lucide icons), no gradients.
 */
const GREEN = '#0B5C3F';
const card = 'rounded-lg border border-[#DADDE1] bg-white';

const SectionCard: React.FC<{ icon: React.ReactNode; title: string; children: React.ReactNode; action?: React.ReactNode; testId: string }> = ({ icon, title, children, action, testId }) => (
  <section className={`${card} p-4 sm:p-5`} data-testid={testId} aria-label={title}>
    <div className="mb-3 flex items-center gap-2.5">
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#E7F1EC]" style={{ color: GREEN }}>{icon}</span>
      <h2 className="flex-1 text-[17px] font-bold text-[#1A1A1A]">{title}</h2>
      {action}
    </div>
    {children}
  </section>
);
const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="rounded-md bg-[#F7F8FA] px-3 py-4 text-center text-[14px] text-[#65676B]">{children}</p>;

const Stat: React.FC<{ label: string; value: number; icon: React.ReactNode }> = ({ label, value, icon }) => (
  <div className={`${card} flex items-center gap-3 p-3 sm:p-4`}>
    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#E7F1EC]" style={{ color: GREEN }}>{icon}</span>
    <span className="min-w-0">
      <span className="block text-[22px] font-bold leading-none text-[#1A1A1A]">{value}</span>
      <span className="mt-1 block text-[13px] leading-tight text-[#65676B]">{label}</span>
    </span>
  </div>
);

const ProfileCard: React.FC<{ view: LearningDashboardView; onSaved: (view: LearningDashboardView) => void }> = ({ view, onSaved }) => {
  const [editing, setEditing] = useState(false);
  const [headline, setHeadline] = useState(view.profile.headline);
  const [bio, setBio] = useState(view.profile.bio);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useBackButton(editing, () => setEditing(false), 'learning-profile-edit');
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try {
      const { profile } = await learningApi.saveProfile({ headline, bio });
      onSaved({ ...view, profile });
      setEditing(false); setNotice('Saved.');
    } catch (err) { setError(friendlyError(err, 'Could not save. Please try again.')); }
    finally { setBusy(false); }
  };
  return (
    <section className={`${card} p-4 sm:p-5`} data-testid="learning-profile" aria-label="Your learning profile">
      <div className="flex items-start gap-3">
        <UserAvatar src={view.profile.avatar} name={view.profile.name} size={56} />
        <div className="min-w-0 flex-1">
          <p className="break-words text-[17px] font-bold text-[#1A1A1A]">{view.profile.name}</p>
          <p className="text-[14px] text-[#65676B]">{view.profile.headline || 'Add a headline, e.g. "Learning web design"'}</p>
        </div>
        {!editing && <button type="button" onClick={() => { setEditing(true); setNotice(''); setHeadline(view.profile.headline); setBio(view.profile.bio); }} aria-label="Edit learning profile" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#F0F2F5] text-[#1A1A1A] hover:bg-[#E4E6EB]"><Pencil size={16} /></button>}
      </div>
      {!editing && view.profile.bio && <p className="mt-3 whitespace-pre-wrap text-[14px] text-[#3A3B3C]">{view.profile.bio}</p>}
      {notice && <p role="status" className="mt-3 text-[13px] font-semibold" style={{ color: GREEN }}>{notice}</p>}
      {editing && (
        <form onSubmit={save} className="mt-4 space-y-3">
          <label className="block text-[13px] font-semibold text-[#1A1A1A]">Headline
            <input value={headline} onChange={event => setHeadline(event.target.value)} maxLength={80} placeholder="e.g. Learning web design" className="mt-1 h-11 w-full rounded-md border border-[#DADDE1] px-3 text-[15px] font-normal outline-none focus:border-[#0B5C3F]" />
          </label>
          <label className="block text-[13px] font-semibold text-[#1A1A1A]">About you
            <textarea value={bio} onChange={event => setBio(event.target.value)} maxLength={500} rows={3} placeholder="What you are learning or teaching" className="mt-1 w-full rounded-md border border-[#DADDE1] p-3 text-[15px] font-normal outline-none focus:border-[#0B5C3F]" />
          </label>
          {error && <p role="alert" className="text-[13px] font-semibold text-[#C62828]">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} className="h-10 rounded-md bg-[#E4E6EB] px-4 text-[14px] font-semibold text-[#1A1A1A]">Cancel</button>
            <button type="submit" disabled={busy} className="inline-flex h-10 items-center gap-2 rounded-md px-4 text-[14px] font-semibold text-white disabled:opacity-60" style={{ backgroundColor: GREEN }}>{busy && <Loader2 size={15} className="animate-spin" />}Save</button>
          </div>
        </form>
      )}
    </section>
  );
};

export const LearningDashboard: React.FC = () => {
  const [view, setView] = useState<LearningDashboardView | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { setView(await learningApi.dashboard()); }
    catch (err) { setError(friendlyError(err, 'Could not load eChat Learning. Please try again.')); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const markAllRead = async () => {
    if (!view) return;
    try { await learningApi.markNotificationsRead(); setView({ ...view, unreadNotifications: 0, notifications: view.notifications.map(item => ({ ...item, read: true })) }); }
    catch (err) { setError(friendlyError(err, 'Could not update notifications.')); }
  };

  return (
    <main className="ec-human mx-auto w-full max-w-6xl px-3 pb-24 pt-3 sm:px-4 lg:pt-5" data-testid="learning-dashboard">
      <header className="mb-4 flex items-center gap-3">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full text-white" style={{ backgroundColor: GREEN }}><GraduationCap size={26} /></span>
        <div className="min-w-0 flex-1">
          <h1 className="text-[24px] font-bold leading-tight text-[#1A1A1A]">Learning</h1>
          <p className="text-[14px] text-[#65676B]">Your courses, classes and progress in one place.</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} aria-label="Refresh" className="grid h-10 w-10 place-items-center rounded-full bg-white text-[#1A1A1A] ring-1 ring-[#DADDE1] hover:bg-[#F0F2F5] disabled:opacity-60"><RefreshCw size={18} className={loading ? 'animate-spin' : ''} /></button>
      </header>
      <nav className="mb-4 flex flex-wrap gap-2" aria-label="Learning actions" data-testid="learning-actions">
        <button type="button" onClick={() => goLearning('/learning/courses')} className="inline-flex h-10 items-center gap-2 rounded-md bg-white px-4 text-[14px] font-semibold text-[#1A1A1A] ring-1 ring-[#DADDE1] hover:bg-[#F0F2F5]"><Search size={16} />Browse courses</button>
        <button type="button" onClick={() => goLearning('/learning/join')} className="inline-flex h-10 items-center gap-2 rounded-md bg-white px-4 text-[14px] font-semibold text-[#1A1A1A] ring-1 ring-[#DADDE1] hover:bg-[#F0F2F5]"><KeyRound size={16} />Join with a code</button>
        {view?.canCreateCourse && <button type="button" onClick={() => goLearning('/learning/courses/new')} className="inline-flex h-10 items-center gap-2 rounded-md px-4 text-[14px] font-semibold text-white" style={{ backgroundColor: GREEN }}><Plus size={16} />Create course</button>}
      </nav>

      {!view && loading && (
        <div aria-busy="true" aria-label="Loading" className="space-y-3" data-testid="learning-loading">
          <div className="grid grid-cols-2 gap-3 2xl:grid-cols-4">{[0, 1, 2, 3].map(i => <div key={i} className={`${card} h-[76px] animate-pulse bg-[#F7F8FA]`} />)}</div>
          <div className={`${card} h-40 animate-pulse bg-[#F7F8FA]`} />
        </div>
      )}
      {error && (
        <div role="alert" className={`${card} mb-3 flex flex-wrap items-center gap-3 p-4`} data-testid="learning-error">
          <p className="flex-1 text-[14px] font-semibold text-[#C62828]">{error}</p>
          <button type="button" onClick={() => void load()} className="h-9 rounded-md px-4 text-[14px] font-semibold text-white" style={{ backgroundColor: GREEN }}>Try again</button>
        </div>
      )}

      {view && (
        <div className="space-y-3 sm:space-y-4">
          <div className="grid grid-cols-2 gap-3 2xl:grid-cols-4" data-testid="learning-overview">
            <Stat label="Your courses" value={view.overview.enrolledCourses} icon={<BookOpen size={20} />} />
            <Stat label="Upcoming classes" value={view.overview.upcomingClasses} icon={<CalendarClock size={20} />} />
            <Stat label="Assignments due" value={view.overview.pendingAssignments} icon={<ClipboardList size={20} />} />
            <Stat label="Completed courses" value={view.overview.completedCourses} icon={<CheckCircle2 size={20} />} />
          </div>
          <div className="grid gap-3 sm:gap-4 2xl:grid-cols-3">
            <div className="space-y-3 sm:space-y-4 2xl:col-span-2">
              <SectionCard testId="learning-courses" icon={<BookOpen size={18} />} title="Your courses">
                {view.enrolledCourses.length ? <div className="space-y-2.5">{view.enrolledCourses.map(course => <CourseCard key={course.id} course={course} />)}</div> : <Empty>You're not in any courses yet. Browse courses or join one with a code.</Empty>}
              </SectionCard>
              <SectionCard testId="learning-classes" icon={<CalendarClock size={18} />} title="Upcoming classes">
                {view.upcomingClasses.length ? (
                  <ul className="divide-y divide-[#E4E6EB]" data-testid="upcoming-classes">{view.upcomingClasses.map(item => (
                    <li key={item.id}>
                      <button type="button" onClick={() => goLearning(`/learning/courses/${item.courseId}/classes/${item.id}`)} className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-[#F7F8FA]">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{item.title}</span>
                          <span className="flex flex-wrap items-center gap-x-2 text-[13px] text-[#65676B]">{item.courseTitle} · <ClassStatusText item={item} /></span>
                        </span>
                        <ChevronRight size={18} className="shrink-0 text-[#65676B]" />
                      </button>
                    </li>
                  ))}</ul>
                ) : <Empty>No classes scheduled.</Empty>}
              </SectionCard>
              <SectionCard testId="learning-assignments" icon={<ClipboardList size={18} />} title="Assignments due">
                {view.pendingAssignments.length ? (
                  <ul className="divide-y divide-[#E4E6EB]" data-testid="pending-work">{view.pendingAssignments.map(item => (
                    <li key={item.id}>
                      <button type="button" onClick={() => goLearning(`/learning/courses/${item.courseId}/${item.kind === 'quiz' ? 'quizzes' : 'assignments'}/${item.id}`)} className="flex w-full items-center gap-3 py-2.5 text-left hover:bg-[#F7F8FA]">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold text-[#1A1A1A]">{item.title}{item.kind === 'quiz' ? ' (quiz)' : ''}</span>
                          <span className="block text-[13px] text-[#65676B]">{item.courseTitle} · <DueText dueAt={item.dueAt} /></span>
                        </span>
                        <ChevronRight size={18} className="shrink-0 text-[#65676B]" />
                      </button>
                    </li>
                  ))}</ul>
                ) : <Empty>Nothing due. You're all caught up.</Empty>}
              </SectionCard>
              <SectionCard testId="learning-materials" icon={<FileText size={18} />} title="Recent materials">
                {view.recentMaterials.length ? (
                  <ul className="divide-y divide-[#E4E6EB]">{view.recentMaterials.map(material => <MaterialRow key={material.id} material={material} canManage={false} onChanged={() => void load()} onMessage={() => {}} />)}</ul>
                ) : <Empty>New lesson files will show here.</Empty>}
                {view.savedMaterials.length > 0 && <>
                  <h3 className="mb-1 mt-4 text-[14px] font-bold text-[#65676B]" id="saved-files">Saved files</h3>
                  <ul className="divide-y divide-[#E4E6EB]" aria-labelledby="saved-files" data-testid="saved-materials">{view.savedMaterials.map(material => <MaterialRow key={`saved-${material.id}`} material={material} canManage={false} onChanged={() => void load()} onMessage={() => {}} />)}</ul>
                </>}
              </SectionCard>
            </div>
            <div className="space-y-3 sm:space-y-4">
              <ProfileCard view={view} onSaved={setView} />
              <SectionCard testId="learning-progress" icon={<TrendingUp size={18} />} title="Your progress">
                <dl className="grid grid-cols-2 gap-2 text-[14px]">
                  <div className="rounded-md bg-[#F7F8FA] p-3"><dt className="text-[#65676B]">In progress</dt><dd className="text-[18px] font-bold text-[#1A1A1A]">{view.progress.coursesInProgress}</dd></div>
                  <div className="rounded-md bg-[#F7F8FA] p-3"><dt className="text-[#65676B]">Completed</dt><dd className="text-[18px] font-bold text-[#1A1A1A]">{view.progress.coursesCompleted}</dd></div>
                  <div className="rounded-md bg-[#F7F8FA] p-3"><dt className="text-[#65676B]">Average grade</dt><dd className="text-[18px] font-bold text-[#1A1A1A]">{view.progress.averageGrade === null ? '–' : `${view.progress.averageGrade}%`}</dd></div>
                  <div className="rounded-md bg-[#F7F8FA] p-3"><dt className="text-[#65676B]">Attendance</dt><dd className="text-[18px] font-bold text-[#1A1A1A]">{view.progress.attendanceRate === null ? '–' : `${view.progress.attendanceRate}%`}</dd></div>
                </dl>
              </SectionCard>
              <SectionCard testId="learning-notifications" icon={<Bell size={18} />} title="Notifications"
                action={view.unreadNotifications > 0 ? <button type="button" onClick={() => void markAllRead()} className="text-[13px] font-semibold" style={{ color: GREEN }}>Mark all read</button> : undefined}>
                {view.notifications.length === 0 ? <Empty>No learning notifications.</Empty> : (
                  <ul className="divide-y divide-[#E4E6EB]">
                    {view.notifications.map(item => (
                      <li key={item.id} className="py-2.5">
                        <p className={`text-[14px] ${item.read ? 'text-[#3A3B3C]' : 'font-semibold text-[#1A1A1A]'}`}>{item.title}</p>
                        {item.body && <p className="text-[13px] text-[#65676B]">{item.body}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};

export default LearningDashboard;
