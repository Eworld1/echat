/**
 * Who may do what in eChat Learning. Every protected route asks `can()`: one place, checked on the server.
 *
 * Roles belong to a course (someone can teach one course and study in another). eChat platform admins
 * are NOT teachers: they may suspend or remove a course (moderation) but can't open student work or grades.
 */
export const COURSE_ROLES = ['learner', 'teaching_assistant', 'instructor', 'course_admin'] as const;
export type CourseRole = (typeof COURSE_ROLES)[number];

export type LearningAction =
  | 'learning.use'
  | 'course.create'
  | 'course.view'
  | 'course.edit'
  | 'course.publish'
  | 'course.delete'
  | 'course.members.manage'
  | 'course.invite'
  | 'members.view_all'
  | 'course.moderate'
  | 'materials.view'
  | 'materials.manage'
  | 'assessments.manage'
  | 'class.join'
  | 'class.host'
  | 'submission.create'
  | 'submissions.view_all'
  | 'submissions.grade'
  | 'grades.view_own'
  | 'reports.view_course'
  | 'audit.view';

export interface Actor { userId: string; isPlatformAdmin: boolean }
export interface CourseContext { role: CourseRole | null; status?: 'draft' | 'published' | 'suspended' | 'deleted' }

const ROLE_ACTIONS: Record<CourseRole, LearningAction[]> = {
  learner: ['course.view', 'materials.view', 'class.join', 'submission.create', 'grades.view_own'],
  teaching_assistant: ['course.view', 'members.view_all', 'materials.view', 'class.join', 'class.host', 'submissions.view_all', 'submissions.grade', 'reports.view_course'],
  instructor: ['course.view', 'course.edit', 'course.invite', 'members.view_all', 'materials.view', 'materials.manage', 'assessments.manage', 'class.join', 'class.host', 'submissions.view_all', 'submissions.grade', 'reports.view_course'],
  course_admin: ['course.view', 'course.edit', 'course.publish', 'course.delete', 'course.members.manage', 'course.invite', 'members.view_all', 'materials.view', 'materials.manage', 'assessments.manage', 'class.join', 'class.host', 'submissions.view_all', 'submissions.grade', 'reports.view_course']
};

/** Learning-wide actions that don't depend on a course. */
const GLOBAL: Partial<Record<LearningAction, (actor: Actor) => boolean>> = {
  'learning.use': () => true,
  'course.create': () => true, // anyone may create a course; it stays a draft until published
  'audit.view': actor => actor.isPlatformAdmin
};

export function can(actor: Actor | null, action: LearningAction, course?: CourseContext): boolean {
  if (!actor) return false;
  const global = GLOBAL[action];
  if (global) return global(actor);
  if (action === 'course.moderate') return actor.isPlatformAdmin;
  if (!course) return false;
  // A suspended or deleted course is closed to everyone except its course admins (so they can see why) and moderation.
  if ((course.status === 'suspended' || course.status === 'deleted') && course.role !== 'course_admin') return false;
  if (!course.role) return false;
  // Learners only see a course once it is published; the teaching team works on drafts.
  if (course.status === 'draft' && course.role === 'learner') return false;
  return ROLE_ACTIONS[course.role].includes(action);
}
