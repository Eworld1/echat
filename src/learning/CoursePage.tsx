import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, BookOpen, Copy, KeyRound, Loader2, ShieldAlert, Trash2, UserMinus, Users } from 'lucide-react';
import { UserAvatar } from '../components/UserAvatar';
import { friendlyError } from '../services/friendlyError';
import { AssessmentsPanel } from './AssessmentsPanel';
import { ClassesPanel } from './ClassesPanel';
import { CourseForm } from './CourseForm';
import { LessonsPanel } from './LessonsPanel';
import { ProgressCard } from './ProgressCard';
import { LEVELS, ROLE_LABEL, learningApi, type CourseRole, type CourseView, type PersonView } from './learningApi';
import { goLearning } from './nav';
import { ErrorBox, GREEN, Notice, PageHeader, Spinner, StatusBadge, card, dangerButton, primaryButton, secondaryButton } from './ui';

type Member = PersonView & { role: CourseRole; joinedAt: number };

/** /learning/courses/:id: the course, and what this person may do with it (the server decides "can"). */
export const CoursePage: React.FC<{ courseId: string }> = ({ courseId }) => {
  const [course, setCourse] = useState<CourseView | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'' | 'leave' | 'delete'>('');
  const [members, setMembers] = useState<Member[] | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const { course: next } = await learningApi.course(courseId);
      setCourse(next);
      if (next.can.viewMembers) setMembers((await learningApi.members(courseId)).members); else setMembers(null);
    } catch (err) { setError(friendlyError(err, 'Could not open this course.')); }
  }, [courseId]);
  useEffect(() => { setCourse(null); void load(); }, [load]);

  /** Run an action; show a short notice when it worked, the reason when it didn't. */
  const act = async (key: string, run: () => Promise<unknown>, done = '') => {
    setBusy(key); setError(''); setNotice('');
    try { await run(); if (done) setNotice(done); }
    catch (err) { setError(friendlyError(err, 'Could not do that. Please try again.')); }
    finally { setBusy(''); setConfirm(''); }
  };
  const refreshFrom = (next: CourseView) => { setCourse(next); if (next.can.viewMembers) void learningApi.members(courseId).then(result => setMembers(result.members)).catch(() => {}); };

  if (!course) {
    return (
      <main className="ec-human mx-auto w-full max-w-3xl px-3 pb-24 pt-3 sm:px-4">
        <PageHeader title="Course" />
        {error ? <ErrorBox message={error} onRetry={() => void load()} /> : <Spinner />}
      </main>
    );
  }
  const levelLabel = LEVELS.find(([value]) => value === course.level)?.[1] || 'All levels';
  const link = `${window.location.origin}/learning/join?code=${encodeURIComponent(course.inviteCode || '')}`;

  return (
    <main className="ec-human mx-auto w-full max-w-3xl space-y-3 px-3 pb-24 pt-3 sm:space-y-4 sm:px-4" data-testid="course-page">
      <PageHeader title={course.title} />
      {course.status === 'suspended' && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-[#F3C7C2] bg-[#FDECEA] p-3 text-[14px] text-[#8B1E1E]">
          <ShieldAlert size={18} className="mt-0.5 shrink-0" />
          <span><b>eChat suspended this course.</b>{course.moderationReason ? ` Reason: ${course.moderationReason}` : ''} Learners can't open it until eChat restores it.</span>
        </div>
      )}
      <Notice text={notice} />
      {error && <ErrorBox message={error} />}

      {editing ? (
        <CourseForm course={course} onCancel={() => setEditing(false)} onSaved={next => { refreshFrom(next); setEditing(false); setNotice('Saved.'); }} />
      ) : (
        <section className={`${card} p-4 sm:p-5`} aria-label="About this course">
          <div className="flex items-start gap-3">
            <span className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-[#E7F1EC]" style={{ color: GREEN }}><BookOpen size={26} /></span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5"><h2 className="text-[19px] font-bold text-[#1A1A1A]">{course.title}</h2><StatusBadge course={course} /></div>
              {course.summary && <p className="mt-0.5 text-[15px] text-[#3A3B3C]">{course.summary}</p>}
              <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-[#65676B]">
                <span>{course.category}</span><span>{levelLabel}</span>
                <span className="inline-flex items-center gap-1"><Users size={13} />{course.memberCount} {course.memberCount === 1 ? 'member' : 'members'}</span>
                <span>{course.enrollment === 'open' ? 'Anyone can join' : 'Invite code only'}</span>
                {course.myRole && <span className="font-semibold" style={{ color: GREEN }}>You: {ROLE_LABEL[course.myRole]}</span>}
              </p>
            </div>
          </div>
          {course.description && <p className="mt-4 whitespace-pre-wrap text-[15px] leading-relaxed text-[#1A1A1A]">{course.description}</p>}

          <div className="mt-4 flex flex-wrap gap-2">
            {course.can.enroll && <button type="button" disabled={busy !== ''} onClick={() => void act('enroll', async () => refreshFrom((await learningApi.enroll(course.id)).course), 'You joined this course.')} className={primaryButton}>{busy === 'enroll' && <Loader2 size={15} className="animate-spin" />}Join course</button>}
            {course.can.edit && <button type="button" onClick={() => setEditing(true)} className={secondaryButton}>Edit</button>}
            {course.can.viewMembers && <button type="button" onClick={() => goLearning(`/learning/courses/${course.id}/report`)} className={secondaryButton} data-testid="open-report"><BarChart3 size={15} />Report</button>}
            {course.can.publish && course.status !== 'suspended' && (
              <button type="button" disabled={busy !== ''} onClick={() => void act('publish', async () => refreshFrom((await learningApi.setPublished(course.id, course.status !== 'published')).course), course.status === 'published' ? 'Course moved back to draft.' : 'Course published.')} className={course.status === 'published' ? secondaryButton : primaryButton}>
                {busy === 'publish' && <Loader2 size={15} className="animate-spin" />}{course.status === 'published' ? 'Unpublish' : 'Publish'}
              </button>
            )}
            {course.can.leave && confirm !== 'leave' && <button type="button" onClick={() => setConfirm('leave')} className={secondaryButton}>Leave course</button>}
            {course.can.delete && confirm !== 'delete' && <button type="button" onClick={() => setConfirm('delete')} className={dangerButton}><Trash2 size={15} />Delete course</button>}
          </div>
          {confirm && (
            <div role="alertdialog" aria-label={confirm === 'leave' ? 'Leave this course?' : 'Delete this course?'} className="mt-3 rounded-md bg-[#F7F8FA] p-3">
              <p className="text-[14px] font-semibold text-[#1A1A1A]">{confirm === 'leave' ? 'Leave this course? You can join again later.' : 'Delete this course for everyone? This can\'t be undone.'}</p>
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={() => setConfirm('')} className={secondaryButton}>Cancel</button>
                <button type="button" disabled={busy !== ''} className={dangerButton} onClick={() => void act(confirm, async () => {
                  if (confirm === 'leave') await learningApi.leave(course.id); else await learningApi.deleteCourse(course.id);
                  goLearning('/learning');
                })}>{busy === confirm && <Loader2 size={15} className="animate-spin" />}{confirm === 'leave' ? 'Leave' : 'Delete'}</button>
              </div>
            </div>
          )}
        </section>
      )}

      {course.myRole === 'learner' && <ProgressCard courseId={course.id} />}
      {course.myRole && <ClassesPanel courseId={course.id} />}
      {course.myRole && <LessonsPanel courseId={course.id} />}
      {course.myRole && <AssessmentsPanel courseId={course.id} />}

      {course.team && course.team.length > 0 && (
        <section className={`${card} p-4 sm:p-5`} aria-label="Teaching team" data-testid="course-team">
          <h3 className="mb-2 text-[16px] font-bold text-[#1A1A1A]">Teaching team</h3>
          <ul className="space-y-2">{course.team.map(person => (
            <li key={person.userId} className="flex items-center gap-3"><UserAvatar src={person.avatar} name={person.name} size={36} /><span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{person.name}</span><span className="text-[13px] text-[#65676B]">{ROLE_LABEL[person.role]}</span></li>
          ))}</ul>
        </section>
      )}

      {course.can.invite && (
        <section className={`${card} p-4 sm:p-5`} aria-label="Invite code" data-testid="course-invite">
          <h3 className="mb-2 flex items-center gap-2 text-[16px] font-bold text-[#1A1A1A]"><KeyRound size={17} />Invite code</h3>
          {course.inviteCode ? (
            <>
              <p className="text-[14px] text-[#65676B]">Share this code (or the link) with people you want in the course.{course.status !== 'published' ? ' It works once the course is published.' : ''}</p>
              <p className="my-3 text-center font-mono text-[26px] font-bold tracking-[0.15em] text-[#1A1A1A]" data-testid="invite-code">{course.inviteCode}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => void navigator.clipboard?.writeText(link).then(() => setNotice('Invite link copied.')).catch(() => setNotice(`Invite link: ${link}`))} className={secondaryButton}><Copy size={15} />Copy link</button>
                <button type="button" disabled={busy !== ''} onClick={() => void act('code', async () => refreshFrom((await learningApi.newInviteCode(course.id)).course), 'New code made. The old code no longer works.')} className={secondaryButton}>New code</button>
                <button type="button" disabled={busy !== ''} onClick={() => void act('code', async () => refreshFrom((await learningApi.newInviteCode(course.id, true)).course), 'Invite code turned off.')} className={secondaryButton}>Turn off code</button>
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-2"><p className="flex-1 text-[14px] text-[#65676B]">No invite code. Nobody can join with a code.</p>
              <button type="button" disabled={busy !== ''} onClick={() => void act('code', async () => refreshFrom((await learningApi.newInviteCode(course.id)).course), 'Invite code made.')} className={primaryButton}>Make a code</button></div>
          )}
        </section>
      )}

      {members && (
        <section className={`${card} p-4 sm:p-5`} aria-label="Members" data-testid="course-members">
          <h3 className="mb-2 text-[16px] font-bold text-[#1A1A1A]">Members ({members.length})</h3>
          <ul className="divide-y divide-[#E4E6EB]">{members.map(member => (
            <li key={member.userId} className="flex items-center gap-2 py-2.5 sm:gap-3" data-testid="member-row">
              <UserAvatar src={member.avatar} name={member.name} size={36} />
              <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{member.name}</span>
              {course.can.manageMembers ? (
                <select value={member.role} aria-label={`Role of ${member.name}`} disabled={busy !== ''} className="h-9 max-w-[45%] shrink-0 rounded-md border border-[#DADDE1] bg-white px-2 text-[14px] text-[#1A1A1A] outline-none focus:border-[#0B5C3F]"
                  onChange={event => { const role = event.target.value as CourseRole; void act(`role-${member.userId}`, async () => { await learningApi.setRole(course.id, member.userId, role); await load(); }, `${member.name} is now ${ROLE_LABEL[role].toLowerCase()}.`); }}>
                  {(Object.keys(ROLE_LABEL) as CourseRole[]).map(role => <option key={role} value={role}>{ROLE_LABEL[role]}</option>)}
                </select>
              ) : <span className="text-[13px] text-[#65676B]">{ROLE_LABEL[member.role]}</span>}
              {course.can.manageMembers && member.userId !== course.owner.userId && (
                <button type="button" aria-label={`Remove ${member.name}`} disabled={busy !== ''} onClick={() => void act(`remove-${member.userId}`, async () => { await learningApi.removeMember(course.id, member.userId); await load(); }, `${member.name} was removed.`)} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[#C62828] hover:bg-[#FDECEA]"><UserMinus size={17} /></button>
              )}
            </li>
          ))}</ul>
        </section>
      )}

      {course.can.moderate && (
        <section className="rounded-lg border border-[#F3C7C2] bg-white p-4 sm:p-5" aria-label="eChat moderation" data-testid="course-moderation">
          <h3 className="mb-1 flex items-center gap-2 text-[16px] font-bold text-[#1A1A1A]"><ShieldAlert size={17} />eChat moderation</h3>
          <p className="mb-2 text-[13px] text-[#65676B]">Only eChat admins see this. The course admins see the reason. Student work and grades stay private.</p>
          <textarea value={reason} onChange={event => setReason(event.target.value.slice(0, 300))} rows={2} placeholder="Reason (required to suspend or remove)" aria-label="Moderation reason" className="w-full rounded-md border border-[#DADDE1] p-3 text-[14px] outline-none focus:border-[#0B5C3F]" />
          <div className="mt-2 flex flex-wrap gap-2">
            {course.status === 'suspended'
              ? <button type="button" disabled={busy !== ''} onClick={() => void act('moderate', async () => { await learningApi.moderate(course.id, 'restore', reason); setReason(''); await load(); }, 'Course restored.')} className={secondaryButton}>Restore</button>
              : <button type="button" disabled={busy !== '' || reason.trim().length < 5} onClick={() => void act('moderate', async () => { await learningApi.moderate(course.id, 'suspend', reason); setReason(''); await load(); }, 'Course suspended.')} className={dangerButton}>Suspend</button>}
            <button type="button" disabled={busy !== '' || reason.trim().length < 5} onClick={() => void act('moderate', async () => { await learningApi.moderate(course.id, 'remove', reason); goLearning('/learning'); })} className={dangerButton}>Remove course</button>
          </div>
        </section>
      )}
    </main>
  );
};

export default CoursePage;
