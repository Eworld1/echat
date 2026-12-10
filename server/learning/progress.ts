import type { Request, Response, Router } from 'express';
import { can, type CourseContext, type CourseRole, type LearningAction } from './permissions.js';
import type { LearnDoc } from './store.js';
import { LearningHttpError, type EchatUser, type LearningCtx } from './routes.js';
import type { Course, CourseMember } from './courses.js';
import type { Lesson } from './materials.js';
import { averageOf, bestOnly, type Assignment, type Grade, type Quiz, type QuizAttempt, type Submission } from './assessments.js';
import type { ClassAttendance, LiveClass } from './classes.js';

/**
 * eChat Learning, Stage 6: progress and reports. Everything here is counted from what really happened
 * (lessons marked done, work handed in, quizzes taken, classes attended, grades) — nothing is estimated.
 * A learner sees only their own progress; the teaching team sees the course report.
 */
export interface LessonProgress extends LearnDoc { lessonId: string; courseId: string; userId: string; completedAt: number }

export interface ProgressFigures {
  percent: number | null; completed: boolean;
  lessons: { done: number; total: number }; assignments: { handedIn: number; late: number; total: number }; quizzes: { taken: number; total: number };
  classes: { attended: number; held: number }; attendanceRate: number | null; averageGrade: number | null; lastActiveAt: number | null;
}

export interface ProgressRouteKit {
  route: (handler: (req: Request, res: Response, ctx: LearningCtx) => Promise<unknown>) => (req: Request, res: Response) => Promise<unknown>;
  lookupUser: (userId: string) => EchatUser | null;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : null);
/** Spreadsheet programs run cells starting with = + - @ as formulas: make them plain text. */
const csvCell = (value: unknown) => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function registerProgressRoutes(router: Router, kit: ProgressRouteKit) {
  const col = <T extends LearnDoc>(ctx: LearningCtx, name: Parameters<LearningCtx['store']['collection']>[0]) => ctx.store.collection<T>(name);
  const courses = (ctx: LearningCtx) => col<Course>(ctx, 'courses');
  const members = (ctx: LearningCtx) => col<CourseMember>(ctx, 'course_members');
  const done = (ctx: LearningCtx) => col<LessonProgress>(ctx, 'lesson_progress');

  async function access(ctx: LearningCtx, courseId: string) {
    const course = /^crs_[a-z0-9]{6,40}$/.test(courseId) ? await courses(ctx).get(courseId) : null;
    if (!course || course.status === 'deleted') throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    const member = await members(ctx).get(`${course.id}:${ctx.user.id}`);
    const role: CourseRole | null = member?.status === 'active' ? member.role : null;
    const context: CourseContext = { role, status: course.status };
    if (!can(ctx.actor, 'course.view', context)) throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    return { course, member, role, may: (action: LearningAction) => can(ctx.actor, action, context) };
  }

  /** Everything needed to count progress in one course (one read per collection, shared by all learners). */
  async function courseData(ctx: LearningCtx, courseId: string) {
    const [lessons, assignments, quizzes, classes, marks, submissions, attempts, grades, attendance] = await Promise.all([
      col<Lesson>(ctx, 'lessons').find({ courseId, status: 'published' }, { limit: 1000 }),
      col<Assignment>(ctx, 'assignments').find({ courseId, status: 'published' }, { limit: 1000 }),
      col<Quiz>(ctx, 'quizzes').find({ courseId, status: 'published' }, { limit: 1000 }),
      col<LiveClass>(ctx, 'classes').find({ courseId, status: 'ended' }, { limit: 1000 }),
      done(ctx).find({ courseId }, { limit: 100000 }),
      col<Submission>(ctx, 'submissions').find({ courseId }, { limit: 100000 }),
      col<QuizAttempt>(ctx, 'quiz_attempts').find({ courseId, status: 'submitted' }, { limit: 100000 }),
      col<Grade>(ctx, 'grades').find({ courseId }, { limit: 100000 }),
      col<ClassAttendance>(ctx, 'class_attendance').find({ courseId }, { limit: 100000 })
    ]);
    return { lessons, assignments, quizzes, classes, marks, submissions, attempts, grades, attendance };
  }
  type CourseData = Awaited<ReturnType<typeof courseData>>;

  function figuresFor(data: CourseData, userId: string, joinedAt: number): ProgressFigures {
    const lessonIds = new Set(data.lessons.map(item => item.id));
    const assignmentIds = new Set(data.assignments.map(item => item.id));
    const quizIds = new Set(data.quizzes.map(item => item.id));
    const myMarks = data.marks.filter(item => item.userId === userId && lessonIds.has(item.lessonId));
    const handedIn = data.submissions.filter(item => item.userId === userId && assignmentIds.has(item.assignmentId) && item.status !== 'draft');
    const myAttempts = data.attempts.filter(item => item.userId === userId && quizIds.has(item.quizId));
    const taken = new Set(myAttempts.map(item => item.quizId));
    // Classes still running after this person joined (classes that ended before they joined don't count against them).
    const held = data.classes.filter(item => (item.endedAt || item.startedAt || item.startsAt) >= joinedAt);
    const heldIds = new Set(held.map(item => item.id));
    const myAttendance = data.attendance.filter(item => item.userId === userId && heldIds.has(item.classId));
    const total = data.lessons.length + data.assignments.length + data.quizzes.length;
    const finished = myMarks.length + handedIn.length + taken.size;
    const percent = pct(finished, total);
    const times = [...myMarks.map(item => item.completedAt), ...handedIn.map(item => item.submittedAt || 0), ...myAttempts.map(item => item.submittedAt || 0), ...data.attendance.filter(item => item.userId === userId).map(item => item.lastJoinedAt)];
    return {
      percent, completed: total > 0 && finished >= total,
      lessons: { done: myMarks.length, total: data.lessons.length },
      assignments: { handedIn: handedIn.length, late: handedIn.filter(item => item.late).length, total: data.assignments.length },
      quizzes: { taken: taken.size, total: data.quizzes.length },
      classes: { attended: myAttendance.length, held: held.length }, attendanceRate: pct(myAttendance.length, held.length),
      averageGrade: averageOf(bestOnly(data.grades.filter(item => item.userId === userId))),
      lastActiveAt: times.length ? Math.max(...times) || null : null
    };
  }

  // A learner marks a published lesson as done (or not done).
  router.post('/courses/:id/lessons/:lid/done', kit.route(async (req, res, ctx) => {
    const { course, role } = await access(ctx, String(req.params.id));
    if (role !== 'learner') throw new LearningHttpError(403, 'forbidden', 'Only learners track lessons.');
    const lesson = await col<Lesson>(ctx, 'lessons').get(String(req.params.lid));
    if (!lesson || lesson.courseId !== course.id || lesson.status !== 'published') throw new LearningHttpError(404, 'not-found', 'This lesson was not found.');
    const id = `${lesson.id}:${ctx.user.id}`;
    if (req.body?.done === false) await done(ctx).remove(id);
    else if (!(await done(ctx).get(id))) {
      const now = Date.now();
      try { await done(ctx).insert({ id, lessonId: lesson.id, courseId: course.id, userId: ctx.user.id, completedAt: now, createdAt: now, updatedAt: now }); }
      catch { /* marked twice at once */ }
    }
    res.json({ done: req.body?.done !== false });
  }));

  // My own progress in one course.
  router.get('/courses/:id/progress', kit.route(async (req, res, ctx) => {
    const { course, member, role } = await access(ctx, String(req.params.id));
    if (role !== 'learner' || !member) return res.json({ progress: null });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ progress: figuresFor(await courseData(ctx, course.id), ctx.user.id, member.joinedAt) });
  }));

  async function buildReport(ctx: LearningCtx, course: Course) {
    const data = await courseData(ctx, course.id);
    const learners = await members(ctx).find({ courseId: course.id, status: 'active', role: 'learner' }, { limit: 5000 });
    const rows = learners.map(member => {
      const user = kit.lookupUser(member.userId);
      return { userId: member.userId, name: user?.name || 'eChat member', avatar: user?.avatar || '', joinedAt: member.joinedAt, ...figuresFor(data, member.userId, member.joinedAt) };
    }).sort((a, b) => a.name.localeCompare(b.name));
    const avg = (values: (number | null)[]) => { const real = values.filter((value): value is number => value !== null); return real.length ? Math.round(real.reduce((sum, value) => sum + value, 0) / real.length) : null; };
    const learnerIds = new Set(learners.map(member => member.userId));
    return {
      course: { id: course.id, title: course.title },
      summary: {
        learners: rows.length, completed: rows.filter(row => row.completed).length,
        averageProgress: avg(rows.map(row => row.percent)), averageGrade: avg(rows.map(row => row.averageGrade)), averageAttendance: avg(rows.map(row => row.attendanceRate)),
        lessons: data.lessons.length, assignments: data.assignments.length, quizzes: data.quizzes.length, classesHeld: data.classes.length
      },
      learners: rows,
      assignments: data.assignments.sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)).map(item => {
        const handed = data.submissions.filter(sub => sub.assignmentId === item.id && sub.status !== 'draft' && learnerIds.has(sub.userId));
        const marks = data.grades.filter(grade => grade.targetId === item.id && learnerIds.has(grade.userId));
        return { id: item.id, title: item.title, dueAt: item.dueAt, handedIn: handed.length, late: handed.filter(sub => sub.late).length, graded: marks.length, averageGrade: averageOf(marks), of: rows.length };
      }),
      quizzes: data.quizzes.map(item => {
        const best = bestOnly(data.grades.filter(grade => grade.targetId === item.id && learnerIds.has(grade.userId)));
        return { id: item.id, title: item.title, taken: best.length, averageScore: averageOf(best), of: rows.length };
      }),
      classes: data.classes.sort((a, b) => (b.startedAt || b.startsAt) - (a.startedAt || a.startsAt)).map(item => ({
        id: item.id, title: item.title, startedAt: item.startedAt || item.startsAt,
        attended: data.attendance.filter(row => row.classId === item.id && learnerIds.has(row.userId)).length,
        of: learners.filter(member => member.joinedAt <= (item.endedAt || item.startedAt || item.startsAt)).length
      }))
    };
  }

  router.get('/courses/:id/report', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('reports.view_course')) throw new LearningHttpError(403, 'forbidden', 'Only the teaching team can see the course report.');
    res.setHeader('Cache-Control', 'no-store');
    res.json(await buildReport(ctx, course));
  }));

  router.get('/courses/:id/report.csv', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('reports.view_course')) throw new LearningHttpError(403, 'forbidden', 'Only the teaching team can see the course report.');
    const report = await buildReport(ctx, course);
    const header = ['Learner', 'Joined', 'Progress %', 'Lessons done', 'Lessons', 'Assignments handed in', 'Late', 'Assignments', 'Quizzes taken', 'Quizzes', 'Classes attended', 'Classes held', 'Attendance %', 'Average grade %', 'Completed', 'Last active'];
    const day = (time: number | null) => (time ? new Date(time).toISOString().slice(0, 10) : '');
    const lines = [header, ...report.learners.map(row => [row.name, day(row.joinedAt), row.percent, row.lessons.done, row.lessons.total, row.assignments.handedIn, row.assignments.late, row.assignments.total, row.quizzes.taken, row.quizzes.total, row.classes.attended, row.classes.held, row.attendanceRate, row.averageGrade, row.completed ? 'Yes' : 'No', day(row.lastActiveAt)])];
    const safeName = course.title.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'course';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}-report.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(`\uFEFF${lines.map(line => line.map(csvCell).join(',')).join('\r\n')}\r\n`);
  }));

  /** For the dashboard: progress in each course where this person is a learner, plus totals. */
  async function summaryFor(ctx: LearningCtx, courseIds: string[]) {
    const byCourse: Record<string, ProgressFigures> = {};
    let attended = 0, held = 0;
    for (const courseId of courseIds.slice(0, 50)) {
      let allowed;
      try { allowed = await access(ctx, courseId); } catch { continue; }
      if (allowed.role !== 'learner' || !allowed.member || allowed.course.status !== 'published') continue;
      const figures = figuresFor(await courseData(ctx, courseId), ctx.user.id, allowed.member.joinedAt);
      byCourse[courseId] = figures;
      attended += figures.classes.attended; held += figures.classes.held;
    }
    const all = Object.values(byCourse);
    return { byCourse, completed: all.filter(item => item.completed).length, inProgress: all.filter(item => !item.completed).length, attendanceRate: pct(attended, held) };
  }
  /** Which published lessons this learner has marked done (for the lesson list). */
  async function doneLessons(ctx: LearningCtx, courseId: string) {
    return new Set((await done(ctx).find({ courseId, userId: ctx.user.id }, { limit: 2000 })).map(item => item.lessonId));
  }

  return { summaryFor, doneLessons };
}
