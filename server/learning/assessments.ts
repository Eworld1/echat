import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Request, Response, Router } from 'express';
import { can, type CourseContext, type CourseRole, type LearningAction } from './permissions.js';
import { newId, type LearnDoc } from './store.js';
import { FileStorageError, type FileStorageStatus, type R2 } from './files.js';
import { cleanText, LearningHttpError, LearningInputError, type EchatUser, type LearningCtx } from './routes.js';
import { isAllowedFile, limitFor, receiveFile, safeFileName, type MaterialKind } from './materials.js';
import type { Course, CourseMember } from './courses.js';

/**
 * eChat Learning, Stage 4b: assignments (deadlines, submissions with text and files), grading with written
 * feedback, and quizzes (marked by the server). Students only ever see their own work and grades; correct
 * quiz answers never reach a learner before they have submitted.
 */
type Visibility = 'draft' | 'published' | 'deleted';
export interface Assignment extends LearnDoc {
  courseId: string; title: string; instructions: string; dueAt: number | null; maxPoints: number;
  allowLate: boolean; allowFiles: boolean; allowText: boolean; status: Visibility; createdBy: string; publishedAt: number | null;
}
interface SubmittedFile { id: string; key: string; fileName: string; mimeType: string; size: number; kind: MaterialKind }
export interface Submission extends LearnDoc {
  assignmentId: string; courseId: string; userId: string; text: string; files: SubmittedFile[];
  status: 'draft' | 'submitted' | 'graded'; submittedAt: number | null; late: boolean; submitCount: number;
}
export interface Grade extends LearnDoc {
  courseId: string; userId: string; kind: 'assignment' | 'quiz'; targetId: string; sourceId: string;
  points: number; maxPoints: number; feedback: string; gradedBy: string; gradedAt: number;
}
export interface Quiz extends LearnDoc {
  courseId: string; title: string; description: string; status: Visibility; dueAt: number | null;
  timeLimitMinutes: number | null; attemptsAllowed: number; showAnswers: 'never' | 'after_submit'; createdBy: string; publishedAt: number | null;
}
type QuestionType = 'single' | 'multiple' | 'true_false' | 'short';
export interface QuizQuestion extends LearnDoc {
  quizId: string; courseId: string; order: number; type: QuestionType; prompt: string;
  options: { id: string; text: string }[]; correct: string[]; points: number;
}
export interface QuizAttempt extends LearnDoc {
  quizId: string; courseId: string; userId: string; startedAt: number; submittedAt: number | null;
  answers: Record<string, string[]>; score: number; maxScore: number; status: 'in_progress' | 'submitted'; overtime: boolean;
}

const MAX_SUBMISSION_FILES = 5;

export interface AssessmentRouteKit {
  route: (handler: (req: Request, res: Response, ctx: LearningCtx) => Promise<unknown>) => (req: Request, res: Response) => Promise<unknown>;
  writeAudit: (ctx: LearningCtx, entry: { action: string; courseId?: string | null; targetId?: string | null; details?: string }) => Promise<void>;
  notify: (ctx: LearningCtx, userId: string, note: { kind: string; title: string; body?: string; link?: string }) => Promise<void>;
  lookupUser: (userId: string) => EchatUser | null;
  files: { r2: R2 | null; status: () => FileStorageStatus };
}

/** A date from the app (milliseconds) or nothing; must be a real date between 2020 and 2100. */
function readDate(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const time = Number(value);
  if (!Number.isFinite(time) || time < Date.UTC(2020, 0, 1) || time > Date.UTC(2100, 0, 1)) throw new LearningInputError('Choose a real date and time.');
  return Math.round(time);
}
function readInt(value: unknown, min: number, max: number, label: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new LearningInputError(`${label} must be a whole number from ${min} to ${max}.`);
  return number;
}
function readBool(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new LearningInputError(`${label} must be yes or no.`);
  return value;
}

/** Mark one answer: all correct options and nothing else (short answers: any accepted answer, ignoring case and spaces). */
export function markAnswer(question: Pick<QuizQuestion, 'type' | 'correct' | 'points'>, given: string[] | undefined): number {
  const answer = (given || []).map(item => String(item));
  if (question.type === 'short') {
    const norm = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    return answer.length === 1 && question.correct.some(accepted => norm(accepted) === norm(answer[0]) && norm(answer[0]) !== '') ? question.points : 0;
  }
  const wanted = new Set(question.correct);
  const chosen = new Set(answer);
  if (question.type !== 'multiple' && chosen.size !== 1) return 0;
  return chosen.size === wanted.size && [...chosen].every(item => wanted.has(item)) ? question.points : 0;
}

export function registerAssessmentRoutes(router: Router, kit: AssessmentRouteKit) {
  const col = <T extends LearnDoc>(ctx: LearningCtx, name: Parameters<LearningCtx['store']['collection']>[0]) => ctx.store.collection<T>(name);
  const courses = (ctx: LearningCtx) => col<Course>(ctx, 'courses');
  const members = (ctx: LearningCtx) => col<CourseMember>(ctx, 'course_members');
  const assignments = (ctx: LearningCtx) => col<Assignment>(ctx, 'assignments');
  const submissions = (ctx: LearningCtx) => col<Submission>(ctx, 'submissions');
  const grades = (ctx: LearningCtx) => col<Grade>(ctx, 'grades');
  const quizzes = (ctx: LearningCtx) => col<Quiz>(ctx, 'quizzes');
  const questions = (ctx: LearningCtx) => col<QuizQuestion>(ctx, 'quiz_questions');
  const attempts = (ctx: LearningCtx) => col<QuizAttempt>(ctx, 'quiz_attempts');

  async function access(ctx: LearningCtx, courseId: string) {
    const course = /^crs_[a-z0-9]{6,40}$/.test(courseId) ? await courses(ctx).get(courseId) : null;
    if (!course || course.status === 'deleted') throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    const member = await members(ctx).get(`${course.id}:${ctx.user.id}`);
    const role: CourseRole | null = member?.status === 'active' ? member.role : null;
    const context: CourseContext = { role, status: course.status };
    if (!can(ctx.actor, 'course.view', context)) throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    return { course, role, may: (action: LearningAction) => can(ctx.actor, action, context) };
  }
  const deny = (what = 'do that') => new LearningHttpError(403, 'forbidden', `You don't have permission to ${what} in this course.`);
  const notFound = (what: string) => new LearningHttpError(404, 'not-found', `This ${what} was not found.`);
  const person = (userId: string) => { const user = kit.lookupUser(userId); return { userId, name: user?.name || 'eChat member', avatar: user?.avatar || '' }; };
  const r2Ready = () => { if (!kit.files.r2) throw new LearningHttpError(503, 'files-unavailable', 'File uploads aren\'t available right now. Please try again later.'); return kit.files.r2; };

  async function loadAssignment(ctx: LearningCtx, courseId: string, assignmentId: string) {
    const allowed = await access(ctx, courseId);
    const assignment = await assignments(ctx).get(assignmentId);
    if (!assignment || assignment.courseId !== allowed.course.id || assignment.status === 'deleted') throw notFound('assignment');
    if (assignment.status === 'draft' && !allowed.may('assessments.manage') && !allowed.may('submissions.grade')) throw notFound('assignment');
    return { ...allowed, assignment };
  }
  const assignmentOut = (assignment: Assignment) => ({
    id: assignment.id, courseId: assignment.courseId, title: assignment.title, instructions: assignment.instructions, dueAt: assignment.dueAt,
    maxPoints: assignment.maxPoints, allowLate: assignment.allowLate, allowFiles: assignment.allowFiles, allowText: assignment.allowText,
    status: assignment.status, publishedAt: assignment.publishedAt, createdAt: assignment.createdAt
  });
  const submissionOut = (submission: Submission | null, grade: Grade | null) => submission ? {
    id: submission.id, userId: submission.userId, text: submission.text, status: submission.status, submittedAt: submission.submittedAt, late: submission.late,
    files: submission.files.map(file => ({ id: file.id, fileName: file.fileName, size: file.size, kind: file.kind })),
    grade: grade ? { points: grade.points, maxPoints: grade.maxPoints, feedback: grade.feedback, gradedAt: grade.gradedAt, gradedBy: person(grade.gradedBy).name } : null
  } : null;
  const gradeFor = async (ctx: LearningCtx, sourceId: string) => (await grades(ctx).findOne({ sourceId })) || null;
  const pastDue = (assignment: Pick<Assignment, 'dueAt'>) => Boolean(assignment.dueAt && Date.now() > assignment.dueAt);

  // ================= assignments (teaching team) =================
  function readAssignment(body: Record<string, unknown>, partial: boolean) {
    const out: Partial<Assignment> = {};
    const title = cleanText(body.title, 150);
    if (title !== null) { if (title.length < 2) throw new LearningInputError('Give the assignment a title.'); out.title = title; }
    else if (!partial) throw new LearningInputError('Give the assignment a title.');
    const instructions = cleanText(body.instructions, 10000, true);
    if (instructions !== null) out.instructions = instructions;
    const dueAt = readDate(body.dueAt); if (dueAt !== undefined) out.dueAt = dueAt;
    const maxPoints = readInt(body.maxPoints, 1, 1000, 'Points'); if (maxPoints !== undefined) out.maxPoints = maxPoints;
    const allowLate = readBool(body.allowLate, 'Late work'); if (allowLate !== undefined) out.allowLate = allowLate;
    const allowFiles = readBool(body.allowFiles, 'File answers'); if (allowFiles !== undefined) out.allowFiles = allowFiles;
    const allowText = readBool(body.allowText, 'Written answers'); if (allowText !== undefined) out.allowText = allowText;
    return out;
  }

  router.get('/courses/:id/assignments', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    const team = may('assessments.manage') || may('submissions.grade');
    const list = (await assignments(ctx).find({ courseId: course.id }, { limit: 500 }))
      .filter(item => item.status === 'published' || (team && item.status === 'draft'))
      .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.createdAt - b.createdAt);
    const out = [];
    for (const assignment of list) {
      if (team) {
        const all = await submissions(ctx).find({ assignmentId: assignment.id }, { limit: 5000 });
        const handedIn = all.filter(item => item.status !== 'draft');
        out.push({ ...assignmentOut(assignment), counts: { submitted: handedIn.length, graded: handedIn.filter(item => item.status === 'graded').length } });
      } else {
        const mine = await submissions(ctx).get(`${assignment.id}:${ctx.user.id}`);
        out.push({ ...assignmentOut(assignment), mine: submissionOut(mine, mine ? await gradeFor(ctx, mine.id) : null) });
      }
    }
    res.json({ assignments: out, canManage: may('assessments.manage'), canGrade: may('submissions.grade'), canSubmit: may('submission.create') });
  }));

  router.post('/courses/:id/assignments', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('assessments.manage')) throw deny('create assignments');
    const input = readAssignment((req.body || {}) as Record<string, unknown>, false);
    const now = Date.now();
    const assignment: Assignment = {
      id: newId('asg').toLowerCase(), courseId: course.id, title: input.title!, instructions: input.instructions || '', dueAt: input.dueAt ?? null, maxPoints: input.maxPoints ?? 100,
      allowLate: input.allowLate ?? true, allowFiles: input.allowFiles ?? true, allowText: input.allowText ?? true, status: 'draft', createdBy: ctx.user.id, publishedAt: null, createdAt: now, updatedAt: now
    };
    if (!assignment.allowFiles && !assignment.allowText) throw new LearningInputError('Allow written answers, files, or both.');
    await assignments(ctx).insert(assignment);
    await kit.writeAudit(ctx, { action: 'assignment.create', courseId: course.id, targetId: assignment.id });
    res.status(201).json({ assignment: assignmentOut(assignment) });
  }));

  router.patch('/courses/:id/assignments/:aid', kit.route(async (req, res, ctx) => {
    const { course, may, assignment } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    if (!may('assessments.manage')) throw deny('change assignments');
    const changes = readAssignment((req.body || {}) as Record<string, unknown>, true);
    let published = false;
    if (req.body?.status !== undefined) {
      if (req.body.status !== 'draft' && req.body.status !== 'published') throw new LearningInputError('Status must be draft or published.');
      changes.status = req.body.status;
      if (req.body.status === 'published' && assignment.status !== 'published') { changes.publishedAt = Date.now(); published = true; }
    }
    if (!Object.keys(changes).length) throw new LearningInputError('Nothing to save.');
    if ((changes.allowFiles ?? assignment.allowFiles) === false && (changes.allowText ?? assignment.allowText) === false) throw new LearningInputError('Allow written answers, files, or both.');
    const updated = await assignments(ctx).update(assignment.id, changes);
    await kit.writeAudit(ctx, { action: published ? 'assignment.publish' : 'assignment.edit', courseId: course.id, targetId: assignment.id });
    if (published && course.status === 'published') {
      const due = updated!.dueAt ? ` · due ${new Date(updated!.dueAt).toUTCString().slice(0, 22)} GMT` : '';
      for (const learner of await members(ctx).find({ courseId: course.id, status: 'active', role: 'learner' }, { limit: 2000 })) {
        await kit.notify(ctx, learner.userId, { kind: 'assignment', title: `New assignment in ${course.title}: ${updated!.title}`, body: due.slice(3), link: `/learning/courses/${course.id}/assignments/${assignment.id}` });
      }
    }
    res.json({ assignment: assignmentOut(updated!) });
  }));

  router.delete('/courses/:id/assignments/:aid', kit.route(async (req, res, ctx) => {
    const { course, may, assignment } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    if (!may('assessments.manage')) throw deny('delete assignments');
    await assignments(ctx).update(assignment.id, { status: 'deleted' });
    await kit.writeAudit(ctx, { action: 'assignment.delete', courseId: course.id, targetId: assignment.id });
    res.json({ deleted: true });
  }));

  // ================= one assignment: details + my work / everyone's work =================
  router.get('/courses/:id/assignments/:aid', kit.route(async (req, res, ctx) => {
    const { may, assignment } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    const team = may('submissions.view_all');
    const base = { assignment: assignmentOut(assignment), pastDue: pastDue(assignment), canManage: may('assessments.manage'), canGrade: may('submissions.grade'), canSubmit: may('submission.create'), maxFiles: MAX_SUBMISSION_FILES };
    if (team) {
      const handedIn = (await submissions(ctx).find({ assignmentId: assignment.id }, { limit: 5000 })).filter(item => item.status !== 'draft');
      const out = [];
      for (const item of handedIn.sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0))) out.push({ ...submissionOut(item, await gradeFor(ctx, item.id)), student: person(item.userId) });
      return res.json({ ...base, submissions: out });
    }
    const mine = await submissions(ctx).get(`${assignment.id}:${ctx.user.id}`);
    res.json({ ...base, mine: submissionOut(mine, mine ? await gradeFor(ctx, mine.id) : null) });
  }));

  /** The learner's own submission record (created as a draft the first time they add something). */
  async function myDraft(ctx: LearningCtx, assignment: Assignment) {
    const id = `${assignment.id}:${ctx.user.id}`;
    const existing = await submissions(ctx).get(id);
    if (existing) return existing;
    const now = Date.now();
    const draft: Submission = { id, assignmentId: assignment.id, courseId: assignment.courseId, userId: ctx.user.id, text: '', files: [], status: 'draft', submittedAt: null, late: false, submitCount: 0, createdAt: now, updatedAt: now };
    try { await submissions(ctx).insert(draft); } catch { return (await submissions(ctx).get(id))!; }
    return draft;
  }
  function canStillHandIn(assignment: Assignment, submission: Submission | null) {
    if (submission?.status === 'graded') throw new LearningHttpError(409, 'already-graded', 'This work was already graded, so it can\'t be changed.');
    if (pastDue(assignment) && !assignment.allowLate) throw new LearningHttpError(409, 'deadline-passed', 'The deadline has passed and this assignment doesn\'t accept late work.');
  }

  router.post('/courses/:id/assignments/:aid/files', kit.route(async (req, res, ctx) => {
    const { may, assignment, course } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    if (!may('submission.create')) { req.resume(); throw deny('hand in work'); }
    if (!assignment.allowFiles) { req.resume(); throw new LearningInputError('This assignment only takes written answers.'); }
    const r2 = r2Ready();
    try { canStillHandIn(assignment, await submissions(ctx).get(`${assignment.id}:${ctx.user.id}`)); } catch (error) { req.resume(); throw error; }
    const draft = await myDraft(ctx, assignment);
    if (draft.files.length >= MAX_SUBMISSION_FILES) { req.resume(); throw new LearningInputError(`You can attach up to ${MAX_SUBMISSION_FILES} files.`); }
    const { name: fileName } = safeFileName(req.query.fileName);
    if (!isAllowedFile(fileName)) { req.resume(); throw new LearningInputError('This kind of file can\'t be uploaded.'); }
    const received = await receiveFile(req, fileName, limitFor(fileName));
    try {
      const file: SubmittedFile = { id: newId('sfl').toLowerCase(), key: `courses/${course.id}/submissions/${assignment.id}/${ctx.user.id}/${crypto.randomUUID()}.${received.type.extension}`, fileName, mimeType: received.type.mime, size: received.size, kind: received.type.kind };
      try { await r2.putFile(file.key, received.tmp, received.size, received.type.mime); }
      catch (error) {
        console.error('[Learning] submission upload failed', JSON.stringify({ requestId: ctx.requestId, courseId: course.id, status: error instanceof FileStorageError ? error.status : 'error' }));
        throw new LearningHttpError(503, 'files-unavailable', 'The file couldn\'t be saved right now. Please try again in a minute.');
      }
      const updated = await submissions(ctx).update(draft.id, { files: [...draft.files, file] });
      res.status(201).json({ mine: submissionOut(updated, null) });
    } finally { fs.rm(received.tmp, { force: true }, () => {}); }
  }));

  router.delete('/courses/:id/assignments/:aid/files/:fileId', kit.route(async (req, res, ctx) => {
    const { may, assignment } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    if (!may('submission.create')) throw deny('hand in work');
    const draft = await submissions(ctx).get(`${assignment.id}:${ctx.user.id}`);
    const file = draft?.files.find(item => item.id === req.params.fileId);
    if (!draft || !file) throw notFound('file');
    canStillHandIn(assignment, draft);
    const updated = await submissions(ctx).update(draft.id, { files: draft.files.filter(item => item.id !== file.id) });
    await kit.files.r2?.remove(file.key).catch(() => {});
    res.json({ mine: submissionOut(updated, null) });
  }));

  router.post('/courses/:id/assignments/:aid/submit', kit.route(async (req, res, ctx) => {
    const { may, assignment, course } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    if (!may('submission.create')) throw deny('hand in work');
    const draft = await myDraft(ctx, assignment);
    canStillHandIn(assignment, draft);
    const text = assignment.allowText ? cleanText(req.body?.text, 20000, true) ?? draft.text : '';
    if (!text && draft.files.length === 0) throw new LearningInputError('Write your answer or attach a file first.');
    const late = pastDue(assignment);
    const updated = await submissions(ctx).update(draft.id, { text, status: 'submitted', submittedAt: Date.now(), late, submitCount: draft.submitCount + 1 });
    const team = (await members(ctx).find({ courseId: course.id, status: 'active' }, { limit: 200 })).filter(member => member.role === 'instructor' || member.role === 'course_admin');
    if (draft.submitCount === 0) for (const teacher of team.slice(0, 10)) await kit.notify(ctx, teacher.userId, { kind: 'submission', title: `${ctx.user.name} handed in ${assignment.title}${late ? ' (late)' : ''}`, link: `/learning/courses/${course.id}/assignments/${assignment.id}` });
    res.json({ mine: submissionOut(updated, null) });
  }));

  // A submitted file: the student who handed it in, or the teaching team. A signed link for 5 minutes.
  router.get('/courses/:id/assignments/:aid/submissions/:userId/files/:fileId', kit.route(async (req, res, ctx) => {
    const { may, assignment } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    const ownerId = String(req.params.userId);
    if (ownerId !== ctx.user.id && !may('submissions.view_all')) throw notFound('file');
    const submission = await submissions(ctx).get(`${assignment.id}:${ownerId}`);
    const file = submission?.files.find(item => item.id === req.params.fileId);
    if (!submission || !file || (ownerId !== ctx.user.id && submission.status === 'draft')) throw notFound('file');
    const url = await r2Ready().signedUrl(file.key, { seconds: 300, filename: file.fileName, inline: req.query.mode !== 'download', contentType: file.mimeType });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ url, expiresInSeconds: 300 });
  }));

  // ================= grading =================
  router.post('/courses/:id/assignments/:aid/submissions/:userId/grade', kit.route(async (req, res, ctx) => {
    const { may, assignment, course } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    if (!may('submissions.grade')) throw deny('grade work');
    const submission = await submissions(ctx).get(`${assignment.id}:${String(req.params.userId)}`);
    if (!submission || submission.status === 'draft') throw notFound('submission');
    if (submission.userId === ctx.user.id) throw new LearningHttpError(403, 'own-work', 'You can\'t grade your own work.');
    const points = Number(req.body?.points);
    if (!Number.isFinite(points) || points < 0 || points > assignment.maxPoints || Math.round(points * 10) !== points * 10) throw new LearningInputError(`Points must be between 0 and ${assignment.maxPoints} (one decimal place at most).`);
    const feedback = cleanText(req.body?.feedback, 5000, true) || '';
    const now = Date.now();
    const existing = await gradeFor(ctx, submission.id);
    const grade: Grade = existing
      ? (await grades(ctx).update(existing.id, { points, maxPoints: assignment.maxPoints, feedback, gradedBy: ctx.user.id, gradedAt: now }))!
      : await grades(ctx).insert({ id: newId('grd').toLowerCase(), courseId: course.id, userId: submission.userId, kind: 'assignment', targetId: assignment.id, sourceId: submission.id, points, maxPoints: assignment.maxPoints, feedback, gradedBy: ctx.user.id, gradedAt: now, createdAt: now, updatedAt: now });
    await submissions(ctx).update(submission.id, { status: 'graded' });
    await kit.writeAudit(ctx, { action: existing ? 'grade.change' : 'grade.create', courseId: course.id, targetId: submission.id, details: `${points}/${assignment.maxPoints}` });
    await kit.notify(ctx, submission.userId, { kind: 'grade', title: `${assignment.title} was graded: ${points}/${assignment.maxPoints}`, link: `/learning/courses/${course.id}/assignments/${assignment.id}` });
    res.json({ submission: { ...submissionOut({ ...submission, status: 'graded' }, grade), student: person(submission.userId) } });
  }));

  // Hand work back for changes (the grade is removed, the student can hand in again).
  router.post('/courses/:id/assignments/:aid/submissions/:userId/return', kit.route(async (req, res, ctx) => {
    const { may, assignment, course } = await loadAssignment(ctx, String(req.params.id), String(req.params.aid));
    if (!may('submissions.grade')) throw deny('grade work');
    const submission = await submissions(ctx).get(`${assignment.id}:${String(req.params.userId)}`);
    if (!submission || submission.status === 'draft') throw notFound('submission');
    const existing = await gradeFor(ctx, submission.id);
    if (existing) await grades(ctx).remove(existing.id);
    await submissions(ctx).update(submission.id, { status: 'draft' });
    const note = cleanText(req.body?.note, 500) || '';
    await kit.writeAudit(ctx, { action: 'submission.return', courseId: course.id, targetId: submission.id });
    await kit.notify(ctx, submission.userId, { kind: 'returned', title: `${assignment.title} was handed back for changes`, body: note, link: `/learning/courses/${course.id}/assignments/${assignment.id}` });
    res.json({ returned: true });
  }));

  // ================= quizzes =================
  async function loadQuiz(ctx: LearningCtx, courseId: string, quizId: string) {
    const allowed = await access(ctx, courseId);
    const quiz = await quizzes(ctx).get(quizId);
    if (!quiz || quiz.courseId !== allowed.course.id || quiz.status === 'deleted') throw notFound('quiz');
    const team = allowed.may('assessments.manage') || allowed.may('submissions.grade');
    if (quiz.status === 'draft' && !team) throw notFound('quiz');
    return { ...allowed, quiz, team };
  }
  const quizOut = (quiz: Quiz, questionCount: number, maxScore: number) => ({
    id: quiz.id, courseId: quiz.courseId, title: quiz.title, description: quiz.description, status: quiz.status, dueAt: quiz.dueAt,
    timeLimitMinutes: quiz.timeLimitMinutes, attemptsAllowed: quiz.attemptsAllowed, showAnswers: quiz.showAnswers, questionCount, maxScore, publishedAt: quiz.publishedAt
  });
  const questionsOf = async (ctx: LearningCtx, quizId: string) => (await questions(ctx).find({ quizId }, { sort: { field: 'order', direction: 1 }, limit: 200 }));
  /** What a learner may see of a question: never which answers are right. */
  const publicQuestion = (question: QuizQuestion) => ({ id: question.id, order: question.order, type: question.type, prompt: question.prompt, options: question.options, points: question.points });
  const fullQuestion = (question: QuizQuestion) => ({ ...publicQuestion(question), correct: question.correct });
  function readQuiz(body: Record<string, unknown>, partial: boolean) {
    const out: Partial<Quiz> = {};
    const title = cleanText(body.title, 150);
    if (title !== null) { if (title.length < 2) throw new LearningInputError('Give the quiz a title.'); out.title = title; }
    else if (!partial) throw new LearningInputError('Give the quiz a title.');
    const description = cleanText(body.description, 2000, true); if (description !== null) out.description = description;
    const dueAt = readDate(body.dueAt); if (dueAt !== undefined) out.dueAt = dueAt;
    if (body.timeLimitMinutes !== undefined) out.timeLimitMinutes = body.timeLimitMinutes === null ? null : readInt(body.timeLimitMinutes, 1, 300, 'Time limit')!;
    const tries = readInt(body.attemptsAllowed, 1, 10, 'Attempts'); if (tries !== undefined) out.attemptsAllowed = tries;
    if (body.showAnswers !== undefined) { if (body.showAnswers !== 'never' && body.showAnswers !== 'after_submit') throw new LearningInputError('Show answers: never, or after submitting.'); out.showAnswers = body.showAnswers; }
    return out;
  }
  function readQuestion(value: unknown, order: number) {
    if (!value || typeof value !== 'object') throw new LearningInputError('Each question needs a type and a prompt.');
    const body = value as Record<string, unknown>;
    const type = body.type as QuestionType;
    if (!['single', 'multiple', 'true_false', 'short'].includes(type)) throw new LearningInputError('Question type must be single choice, multiple choice, true/false or short answer.');
    const prompt = cleanText(body.prompt, 1000, true);
    if (!prompt) throw new LearningInputError(`Question ${order}: write the question.`);
    const points = readInt(body.points ?? 1, 1, 100, `Question ${order} points`)!;
    let options: { id: string; text: string }[] = [];
    let correct: string[] = [];
    if (type === 'true_false') {
      options = [{ id: 'true', text: 'True' }, { id: 'false', text: 'False' }];
      if (body.correct !== 'true' && body.correct !== 'false' && !(Array.isArray(body.correct) && ['true', 'false'].includes(String(body.correct[0])))) throw new LearningInputError(`Question ${order}: choose whether True or False is right.`);
      correct = [Array.isArray(body.correct) ? String(body.correct[0]) : String(body.correct)];
    } else if (type === 'short') {
      const accepted = (Array.isArray(body.correct) ? body.correct : [body.correct]).map(item => cleanText(String(item ?? ''), 200) || '').filter(Boolean).slice(0, 10);
      if (!accepted.length) throw new LearningInputError(`Question ${order}: add at least one accepted answer.`);
      correct = accepted;
    } else {
      const raw = Array.isArray(body.options) ? body.options : [];
      if (raw.length < 2 || raw.length > 8) throw new LearningInputError(`Question ${order}: give 2 to 8 answer options.`);
      options = raw.map((option, index) => {
        const text = cleanText(typeof option === 'object' && option ? (option as { text?: unknown }).text : option, 300);
        if (!text) throw new LearningInputError(`Question ${order}: every option needs text.`);
        return { id: `o${index + 1}`, text };
      });
      const marks = (Array.isArray(body.correct) ? body.correct : []).map(item => String(item));
      correct = [...new Set(marks)].filter(id => options.some(option => option.id === id));
      if (!correct.length) throw new LearningInputError(`Question ${order}: mark the right answer.`);
      if (type === 'single' && correct.length !== 1) throw new LearningInputError(`Question ${order}: a single-choice question has exactly one right answer.`);
    }
    return { type, prompt, points, options, correct };
  }

  router.get('/courses/:id/quizzes', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    const team = may('assessments.manage') || may('submissions.grade');
    const list = (await quizzes(ctx).find({ courseId: course.id }, { limit: 500 })).filter(item => item.status === 'published' || (team && item.status === 'draft'))
      .sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.createdAt - b.createdAt);
    const out = [];
    for (const quiz of list) {
      const qs = await questionsOf(ctx, quiz.id);
      const base = quizOut(quiz, qs.length, qs.reduce((sum, q) => sum + q.points, 0));
      if (team) out.push({ ...base, attemptCount: await attempts(ctx).count({ quizId: quiz.id, status: 'submitted' }) });
      else {
        const mine = (await attempts(ctx).find({ quizId: quiz.id, userId: ctx.user.id }, { limit: 20 })).filter(item => item.status === 'submitted');
        out.push({ ...base, myAttempts: mine.length, bestScore: mine.length ? Math.max(...mine.map(item => item.score)) : null });
      }
    }
    res.json({ quizzes: out, canManage: may('assessments.manage'), canTake: may('submission.create') });
  }));

  router.post('/courses/:id/quizzes', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('assessments.manage')) throw deny('create quizzes');
    const input = readQuiz((req.body || {}) as Record<string, unknown>, false);
    const now = Date.now();
    const quiz: Quiz = { id: newId('qiz').toLowerCase(), courseId: course.id, title: input.title!, description: input.description || '', status: 'draft', dueAt: input.dueAt ?? null, timeLimitMinutes: input.timeLimitMinutes ?? null, attemptsAllowed: input.attemptsAllowed ?? 1, showAnswers: input.showAnswers ?? 'after_submit', createdBy: ctx.user.id, publishedAt: null, createdAt: now, updatedAt: now };
    await quizzes(ctx).insert(quiz);
    await kit.writeAudit(ctx, { action: 'quiz.create', courseId: course.id, targetId: quiz.id });
    res.status(201).json({ quiz: quizOut(quiz, 0, 0) });
  }));

  router.get('/courses/:id/quizzes/:qid', kit.route(async (req, res, ctx) => {
    const { quiz, team, may } = await loadQuiz(ctx, String(req.params.id), String(req.params.qid));
    const qs = await questionsOf(ctx, quiz.id);
    const base = { quiz: quizOut(quiz, qs.length, qs.reduce((sum, q) => sum + q.points, 0)), canManage: may('assessments.manage'), canTake: may('submission.create'), isTeam: team };
    if (team) {
      const all = (await attempts(ctx).find({ quizId: quiz.id, status: 'submitted' }, { limit: 5000 })).sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0));
      return res.json({ ...base, questions: qs.map(fullQuestion), attempts: all.map(item => ({ id: item.id, student: person(item.userId), score: item.score, maxScore: item.maxScore, submittedAt: item.submittedAt, overtime: item.overtime })) });
    }
    const mine = (await attempts(ctx).find({ quizId: quiz.id, userId: ctx.user.id }, { sort: { field: 'startedAt', direction: 1 }, limit: 20 }));
    const open = mine.find(item => item.status === 'in_progress') || null;
    res.json({
      ...base,
      // Questions only while an attempt is open, and never the right answers.
      questions: open ? qs.map(publicQuestion) : [],
      openAttempt: open ? { id: open.id, startedAt: open.startedAt, endsAt: quiz.timeLimitMinutes ? open.startedAt + quiz.timeLimitMinutes * 60_000 : null, answers: open.answers } : null,
      attempts: mine.filter(item => item.status === 'submitted').map(item => ({ id: item.id, score: item.score, maxScore: item.maxScore, submittedAt: item.submittedAt })),
      attemptsLeft: Math.max(0, quiz.attemptsAllowed - mine.filter(item => item.status === 'submitted').length)
    });
  }));

  router.patch('/courses/:id/quizzes/:qid', kit.route(async (req, res, ctx) => {
    const { course, may, quiz } = await loadQuiz(ctx, String(req.params.id), String(req.params.qid));
    if (!may('assessments.manage')) throw deny('change quizzes');
    const changes = readQuiz((req.body || {}) as Record<string, unknown>, true);
    let published = false;
    if (req.body?.status !== undefined) {
      if (req.body.status !== 'draft' && req.body.status !== 'published') throw new LearningInputError('Status must be draft or published.');
      if (req.body.status === 'published' && (await questionsOf(ctx, quiz.id)).length === 0) throw new LearningInputError('Add at least one question before publishing.');
      changes.status = req.body.status;
      if (req.body.status === 'published' && quiz.status !== 'published') { changes.publishedAt = Date.now(); published = true; }
    }
    if (!Object.keys(changes).length) throw new LearningInputError('Nothing to save.');
    const updated = await quizzes(ctx).update(quiz.id, changes);
    await kit.writeAudit(ctx, { action: published ? 'quiz.publish' : 'quiz.edit', courseId: course.id, targetId: quiz.id });
    if (published && course.status === 'published') for (const learner of await members(ctx).find({ courseId: course.id, status: 'active', role: 'learner' }, { limit: 2000 })) await kit.notify(ctx, learner.userId, { kind: 'quiz', title: `New quiz in ${course.title}: ${updated!.title}`, link: `/learning/courses/${course.id}/quizzes/${quiz.id}` });
    const qs = await questionsOf(ctx, quiz.id);
    res.json({ quiz: quizOut(updated!, qs.length, qs.reduce((sum, q) => sum + q.points, 0)) });
  }));

  router.delete('/courses/:id/quizzes/:qid', kit.route(async (req, res, ctx) => {
    const { course, may, quiz } = await loadQuiz(ctx, String(req.params.id), String(req.params.qid));
    if (!may('assessments.manage')) throw deny('delete quizzes');
    await quizzes(ctx).update(quiz.id, { status: 'deleted' });
    await kit.writeAudit(ctx, { action: 'quiz.delete', courseId: course.id, targetId: quiz.id });
    res.json({ deleted: true });
  }));

  // Replace all the questions at once (only while nobody has taken the quiz, so marks stay fair).
  router.put('/courses/:id/quizzes/:qid/questions', kit.route(async (req, res, ctx) => {
    const { course, may, quiz } = await loadQuiz(ctx, String(req.params.id), String(req.params.qid));
    if (!may('assessments.manage')) throw deny('change quizzes');
    if (await attempts(ctx).count({ quizId: quiz.id }) > 0) throw new LearningHttpError(409, 'quiz-taken', 'People have already taken this quiz, so its questions can\'t change. Make a new quiz instead.');
    const raw = Array.isArray(req.body?.questions) ? req.body.questions as unknown[] : null;
    if (!raw || raw.length === 0 || raw.length > 100) throw new LearningInputError('Add 1 to 100 questions.');
    const parsed = raw.map((item, index) => readQuestion(item, index + 1));
    for (const old of await questionsOf(ctx, quiz.id)) await questions(ctx).remove(old.id);
    const now = Date.now();
    const saved: QuizQuestion[] = [];
    for (const [index, item] of parsed.entries()) saved.push(await questions(ctx).insert({ id: newId('qqn').toLowerCase(), quizId: quiz.id, courseId: course.id, order: index + 1, ...item, createdAt: now, updatedAt: now }));
    await kit.writeAudit(ctx, { action: 'quiz.questions', courseId: course.id, targetId: quiz.id, details: `${saved.length} questions` });
    res.json({ questions: saved.map(fullQuestion) });
  }));

  router.post('/courses/:id/quizzes/:qid/attempts', kit.route(async (req, res, ctx) => {
    const { may, quiz } = await loadQuiz(ctx, String(req.params.id), String(req.params.qid));
    if (!may('submission.create')) throw deny('take quizzes');
    if (quiz.status !== 'published') throw notFound('quiz');
    if (quiz.dueAt && Date.now() > quiz.dueAt) throw new LearningHttpError(409, 'quiz-closed', 'This quiz has closed.');
    const mine = await attempts(ctx).find({ quizId: quiz.id, userId: ctx.user.id }, { limit: 20 });
    const open = mine.find(item => item.status === 'in_progress');
    if (open) return res.json({ attemptId: open.id, resumed: true });
    if (mine.filter(item => item.status === 'submitted').length >= quiz.attemptsAllowed) throw new LearningHttpError(409, 'no-attempts-left', 'You have used all your attempts for this quiz.');
    const now = Date.now();
    const attempt: QuizAttempt = { id: newId('att').toLowerCase(), quizId: quiz.id, courseId: quiz.courseId, userId: ctx.user.id, startedAt: now, submittedAt: null, answers: {}, score: 0, maxScore: 0, status: 'in_progress', overtime: false, createdAt: now, updatedAt: now };
    await attempts(ctx).insert(attempt);
    res.status(201).json({ attemptId: attempt.id, resumed: false });
  }));

  router.post('/courses/:id/quizzes/:qid/attempts/:attemptId/submit', kit.route(async (req, res, ctx) => {
    const { quiz, course } = await loadQuiz(ctx, String(req.params.id), String(req.params.qid));
    const attempt = await attempts(ctx).get(String(req.params.attemptId));
    if (!attempt || attempt.quizId !== quiz.id || attempt.userId !== ctx.user.id) throw notFound('attempt');
    if (attempt.status === 'submitted') throw new LearningHttpError(409, 'already-submitted', 'This attempt was already submitted.');
    const qs = await questionsOf(ctx, quiz.id);
    const rawAnswers = req.body?.answers && typeof req.body.answers === 'object' ? req.body.answers as Record<string, unknown> : {};
    const answers: Record<string, string[]> = {};
    for (const question of qs) {
      const value = rawAnswers[question.id];
      const list = (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map(item => String(item).slice(0, 300)).slice(0, 8);
      answers[question.id] = list;
    }
    const score = qs.reduce((sum, question) => sum + markAnswer(question, answers[question.id]), 0);
    const maxScore = qs.reduce((sum, question) => sum + question.points, 0);
    // A minute of grace for slow networks; later answers still count but the teacher sees "overtime".
    const overtime = Boolean(quiz.timeLimitMinutes && Date.now() > attempt.startedAt + quiz.timeLimitMinutes * 60_000 + 60_000);
    const now = Date.now();
    await attempts(ctx).update(attempt.id, { answers, score, maxScore, status: 'submitted', submittedAt: now, overtime });
    await grades(ctx).insert({ id: newId('grd').toLowerCase(), courseId: course.id, userId: ctx.user.id, kind: 'quiz', targetId: quiz.id, sourceId: attempt.id, points: score, maxPoints: maxScore, feedback: '', gradedBy: 'auto', gradedAt: now, createdAt: now, updatedAt: now });
    res.json({
      score, maxScore, overtime,
      ...(quiz.showAnswers === 'after_submit' ? { review: qs.map(question => ({ ...fullQuestion(question), given: answers[question.id], earned: markAnswer(question, answers[question.id]) })) } : {})
    });
  }));

  // ================= grades =================
  router.get('/courses/:id/grades', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    const titles = new Map<string, string>();
    for (const item of await assignments(ctx).find({ courseId: course.id }, { limit: 500 })) titles.set(item.id, item.title);
    for (const item of await quizzes(ctx).find({ courseId: course.id }, { limit: 500 })) titles.set(item.id, item.title);
    const shape = (grade: Grade) => ({ kind: grade.kind, targetId: grade.targetId, title: titles.get(grade.targetId) || '(deleted)', points: grade.points, maxPoints: grade.maxPoints, feedback: grade.feedback, gradedAt: grade.gradedAt });
    if (!may('submissions.view_all')) {
      // Learners: only their own grades. For quizzes, the best attempt counts.
      const mine = await grades(ctx).find({ courseId: course.id, userId: ctx.user.id }, { limit: 2000 });
      return res.json({ grades: bestOnly(mine).map(shape), average: averageOf(bestOnly(mine)) });
    }
    const all = await grades(ctx).find({ courseId: course.id }, { limit: 50000 });
    const learners = (await members(ctx).find({ courseId: course.id, status: 'active', role: 'learner' }, { limit: 5000 }));
    res.json({
      columns: [...titles.entries()].map(([id, title]) => ({ id, title })),
      students: learners.map(learner => { const theirs = bestOnly(all.filter(grade => grade.userId === learner.userId)); return { ...person(learner.userId), grades: theirs.map(shape), average: averageOf(theirs) }; })
    });
  }));

  /** Pending work for the dashboard: published assignments in this person's courses (as a learner) not handed in yet. */
  async function pendingFor(ctx: LearningCtx, courseIds: string[]) {
    const out: { id: string; courseId: string; courseTitle: string; title: string; dueAt: number | null; late: boolean; kind: 'assignment' | 'quiz' }[] = [];
    for (const courseId of courseIds.slice(0, 50)) {
      let allowed;
      try { allowed = await access(ctx, courseId); } catch { continue; }
      if (allowed.role !== 'learner' || allowed.course.status !== 'published') continue;
      for (const assignment of await assignments(ctx).find({ courseId, status: 'published' }, { limit: 200 })) {
        const mine = await submissions(ctx).get(`${assignment.id}:${ctx.user.id}`);
        if (mine && mine.status !== 'draft') continue;
        if (pastDue(assignment) && !assignment.allowLate) continue;
        out.push({ id: assignment.id, courseId, courseTitle: allowed.course.title, title: assignment.title, dueAt: assignment.dueAt, late: pastDue(assignment), kind: 'assignment' });
      }
      for (const quiz of await quizzes(ctx).find({ courseId, status: 'published' }, { limit: 200 })) {
        if (quiz.dueAt && Date.now() > quiz.dueAt) continue;
        if (await attempts(ctx).count({ quizId: quiz.id, userId: ctx.user.id, status: 'submitted' }) > 0) continue;
        out.push({ id: quiz.id, courseId, courseTitle: allowed.course.title, title: quiz.title, dueAt: quiz.dueAt, late: false, kind: 'quiz' });
      }
    }
    return out.sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity));
  }
  async function averageGradeFor(ctx: LearningCtx) {
    return averageOf(bestOnly(await grades(ctx).find({ userId: ctx.user.id }, { limit: 5000 })));
  }

  return { pendingFor, averageGradeFor };
}

/** For quizzes keep each person's best attempt; assignments have one grade each. */
export function bestOnly(list: Grade[]): Grade[] {
  const best = new Map<string, Grade>();
  for (const grade of list) {
    const key = `${grade.userId}:${grade.targetId}`;
    const current = best.get(key);
    if (!current || grade.points / grade.maxPoints > current.points / current.maxPoints) best.set(key, grade);
  }
  return [...best.values()].sort((a, b) => a.gradedAt - b.gradedAt);
}
/** Average percentage (each piece of work counts the same), or null when there is nothing yet. */
export function averageOf(list: Grade[]): number | null {
  const scored = list.filter(grade => grade.maxPoints > 0);
  return scored.length ? Math.round(scored.reduce((sum, grade) => sum + (grade.points / grade.maxPoints) * 100, 0) / scored.length) : null;
}
