import crypto from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { can, COURSE_ROLES, type CourseContext, type CourseRole, type LearningAction } from './permissions.js';
import { LearningConflictError, newId, type LearnDoc } from './store.js';
import { cleanText, LearningHttpError, LearningInputError, type EchatUser, type LearningCtx } from './routes.js';

/**
 * eChat Learning, Stage 3: courses, joining (open courses or an invite code), members and their roles,
 * and moderation by eChat platform admins. Every action goes through can() (permissions.ts).
 */
export const CATEGORIES = ['Technology', 'Business', 'Languages', 'Science', 'Mathematics', 'Arts & Design', 'Health', 'Education', 'Personal growth', 'Other'] as const;
export const LEVELS = ['beginner', 'intermediate', 'advanced', 'all'] as const;
type CourseStatus = 'draft' | 'published' | 'suspended' | 'deleted';

export interface Course extends LearnDoc {
  title: string;
  titleLower: string;
  summary: string;
  description: string;
  category: (typeof CATEGORIES)[number];
  level: (typeof LEVELS)[number];
  status: CourseStatus;
  /** Shown in Browse courses (otherwise only reachable with the invite code). */
  listed: boolean;
  /** 'open': anyone can join a published, listed course. 'code': only with the invite code. */
  enrollment: 'open' | 'code';
  ownerId: string;
  memberCount: number;
  /** Invite code: a keyed hash to find the course, and an encrypted copy the teaching team can see again. */
  inviteCodeHash: string | null;
  inviteCodeSealed: string | null;
  publishedAt: number | null;
  /** Moderation (eChat platform admins). */
  statusBeforeSuspend: CourseStatus | null;
  moderationReason: string;
}
export interface CourseMember extends LearnDoc {
  courseId: string;
  userId: string;
  role: CourseRole;
  status: 'active' | 'left' | 'removed';
  joinedAt: number;
  addedBy: string;
}

export interface CourseRouteKit {
  route: (handler: (req: Request, res: Response, ctx: LearningCtx) => Promise<unknown>) => (req: Request, res: Response) => Promise<unknown>;
  writeAudit: (ctx: LearningCtx, entry: { action: string; courseId?: string | null; targetId?: string | null; details?: string }) => Promise<void>;
  notify: (ctx: LearningCtx, userId: string, note: { kind: string; title: string; body?: string; link?: string }) => Promise<void>;
  lookupUser: (userId: string) => EchatUser | null;
  inviteSecret: string;
}

// ---------- invite codes: 8 easy-to-read characters, e.g. "KQ7M-3XPA" ----------
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newInviteCode = () => Array.from(crypto.randomBytes(8), byte => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
export const normalizeInviteCode = (value: unknown) => (typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
const formatCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

function codeTools(secret: string) {
  const key = crypto.createHash('sha256').update(`echat-learning-invite:${secret}`).digest();
  return {
    hash: (code: string) => crypto.createHmac('sha256', key).update(code).digest('hex'),
    seal(code: string) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
      return [iv, cipher.getAuthTag(), data].map(part => part.toString('base64')).join('.');
    },
    open(sealed: string | null) {
      if (!sealed) return '';
      try {
        const [iv, tag, data] = sealed.split('.').map(part => Buffer.from(part, 'base64'));
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      } catch { return ''; }
    }
  };
}

/** Course fields from a request; `partial` for edits. Unknown fields are ignored. */
function readCourseInput(body: Record<string, unknown>, partial: boolean) {
  const out: Partial<Pick<Course, 'title' | 'summary' | 'description' | 'category' | 'level' | 'listed' | 'enrollment'>> = {};
  const title = cleanText(body.title, 120);
  if (title !== null) { if (title.length < 3) throw new LearningInputError('Give the course a title (at least 3 characters).'); out.title = title; }
  else if (!partial) throw new LearningInputError('Give the course a title (at least 3 characters).');
  const summary = cleanText(body.summary, 200);
  if (summary !== null) out.summary = summary;
  const description = cleanText(body.description, 5000, true);
  if (description !== null) out.description = description;
  if (body.category !== undefined) {
    if (!CATEGORIES.includes(body.category as Course['category'])) throw new LearningInputError('Choose a category from the list.');
    out.category = body.category as Course['category'];
  } else if (!partial) out.category = 'Other';
  if (body.level !== undefined) {
    if (!LEVELS.includes(body.level as Course['level'])) throw new LearningInputError('Choose a level from the list.');
    out.level = body.level as Course['level'];
  } else if (!partial) out.level = 'all';
  if (body.listed !== undefined) { if (typeof body.listed !== 'boolean') throw new LearningInputError('Listed must be yes or no.'); out.listed = body.listed; }
  else if (!partial) out.listed = true;
  if (body.enrollment !== undefined) {
    if (body.enrollment !== 'open' && body.enrollment !== 'code') throw new LearningInputError('Choose who can join: anyone, or only with the invite code.');
    out.enrollment = body.enrollment;
  } else if (!partial) out.enrollment = 'open';
  return out;
}

export function registerCourseRoutes(router: Router, kit: CourseRouteKit) {
  const codes = codeTools(kit.inviteSecret);
  const courses = (ctx: LearningCtx) => ctx.store.collection<Course>('courses');
  const members = (ctx: LearningCtx) => ctx.store.collection<CourseMember>('course_members');
  const memberId = (courseId: string, userId: string) => `${courseId}:${userId}`;
  const joinLimit = new Map<string, number[]>();

  async function membership(ctx: LearningCtx, courseId: string) {
    const member = await members(ctx).get(memberId(courseId, ctx.user.id));
    return member && member.status === 'active' ? member : null;
  }
  /** The course and what this person may do with it. Missing / not allowed both answer 404 (no peeking). */
  async function load(ctx: LearningCtx, courseId: string, action: LearningAction) {
    const course = typeof courseId === 'string' && /^crs_[a-z0-9]{6,40}$/.test(courseId) ? await courses(ctx).get(courseId) : null;
    if (!course || course.status === 'deleted') throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    const member = await membership(ctx, course.id);
    const context: CourseContext = { role: member?.role ?? null, status: course.status };
    // Someone who can't see the course gets "not found" for every action, so hidden courses stay hidden.
    const visible = can(ctx.actor, 'course.view', context) || (course.status === 'published' && course.listed) || can(ctx.actor, 'course.moderate');
    if (!visible) throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    return { course, member, context, allowed: can(ctx.actor, action, context) };
  }
  const deny = () => new LearningHttpError(403, 'forbidden', 'You don\'t have permission to do that in this course.');

  async function refreshCount(ctx: LearningCtx, courseId: string) {
    const memberCount = await members(ctx).count({ courseId, status: 'active' });
    await courses(ctx).update(courseId, { memberCount });
    return memberCount;
  }
  async function activeAdmins(ctx: LearningCtx, courseId: string) {
    return members(ctx).count({ courseId, status: 'active', role: 'course_admin' });
  }
  const person = (userId: string) => { const user = kit.lookupUser(userId); return { userId, name: user?.name || 'eChat member', avatar: user?.avatar || '' }; };

  async function teamOf(ctx: LearningCtx, courseId: string) {
    const team = (await members(ctx).find({ courseId, status: 'active' }, { limit: 500 })).filter(member => member.role !== 'learner');
    const order: Record<CourseRole, number> = { course_admin: 0, instructor: 1, teaching_assistant: 2, learner: 3 };
    return team.sort((a, b) => order[a.role] - order[b.role] || a.joinedAt - b.joinedAt).map(member => ({ ...person(member.userId), role: member.role }));
  }

  /** What anyone allowed to see the course gets; the teaching team also gets the invite code. */
  async function courseOut(ctx: LearningCtx, course: Course, member: CourseMember | null, withTeam = false) {
    const context: CourseContext = { role: member?.role ?? null, status: course.status };
    const allowed = (action: LearningAction) => can(ctx.actor, action, context);
    return {
      id: course.id, title: course.title, summary: course.summary, description: course.description, category: course.category, level: course.level,
      status: course.status, listed: course.listed, enrollment: course.enrollment, memberCount: course.memberCount,
      createdAt: course.createdAt, publishedAt: course.publishedAt, owner: person(course.ownerId),
      myRole: member?.role ?? null,
      ...(withTeam ? { team: await teamOf(ctx, course.id) } : {}),
      inviteCode: allowed('course.invite') && course.inviteCodeSealed ? formatCode(codes.open(course.inviteCodeSealed)) : null,
      moderationReason: course.status === 'suspended' && (member?.role === 'course_admin' || ctx.actor.isPlatformAdmin) ? course.moderationReason : '',
      can: {
        edit: allowed('course.edit'), publish: allowed('course.publish'), delete: allowed('course.delete'), manageMembers: allowed('course.members.manage'),
        invite: allowed('course.invite'), viewMembers: allowed('members.view_all'), moderate: can(ctx.actor, 'course.moderate'),
        enroll: !member && course.status === 'published' && course.listed && course.enrollment === 'open',
        leave: Boolean(member)
      }
    };
  }

  async function listMyCourses(ctx: LearningCtx) {
    const mine = await members(ctx).find({ userId: ctx.user.id, status: 'active' }, { sort: { field: 'joinedAt', direction: -1 }, limit: 200 });
    const out = [];
    for (const member of mine) {
      const course = await courses(ctx).get(member.courseId);
      if (!course || course.status === 'deleted') continue;
      if (!can(ctx.actor, 'course.view', { role: member.role, status: course.status })) continue; // e.g. a draft for a learner
      out.push(await courseOut(ctx, course, member));
    }
    return out;
  }

  async function addMember(ctx: LearningCtx, course: Course, role: CourseRole, addedBy: string) {
    const id = memberId(course.id, ctx.user.id);
    const existing = await members(ctx).get(id);
    if (existing?.status === 'active') return existing;
    if (existing?.status === 'removed') throw new LearningHttpError(403, 'removed', 'You were removed from this course. Ask the course admin to let you back in.');
    const now = Date.now();
    let member: CourseMember;
    if (existing) member = (await members(ctx).update(id, { status: 'active', role, joinedAt: now, addedBy }))!;
    else {
      try { member = await members(ctx).insert({ id, courseId: course.id, userId: ctx.user.id, role, status: 'active', joinedAt: now, addedBy, createdAt: now, updatedAt: now }); }
      catch (error) { if (error instanceof LearningConflictError) return (await members(ctx).get(id))!; throw error; } // joined twice at once
    }
    await refreshCount(ctx, course.id);
    return member;
  }

  // ----- browse and my courses -----
  router.get('/courses', kit.route(async (req, res, ctx) => {
    const category = typeof req.query.category === 'string' && CATEGORIES.includes(req.query.category as Course['category']) ? req.query.category : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : '';
    const filter: Record<string, string | boolean> = { status: 'published', listed: true, ...(category ? { category } : {}) };
    const found = await courses(ctx).find(filter, { sort: { field: 'publishedAt', direction: -1 }, limit: 60, ...(q ? { contains: { field: 'titleLower', text: q.toLowerCase() } } : {}) });
    const out = [];
    for (const course of found) out.push(await courseOut(ctx, course, await membership(ctx, course.id)));
    res.json({ courses: out, categories: CATEGORIES });
  }));
  router.get('/courses/mine', kit.route(async (_req, res, ctx) => { res.json({ courses: await listMyCourses(ctx) }); }));

  // ----- create, view, edit, publish, delete -----
  router.post('/courses', kit.route(async (req, res, ctx) => {
    if (!can(ctx.actor, 'course.create')) throw deny();
    const input = readCourseInput((req.body || {}) as Record<string, unknown>, false);
    const mineToday = (await courses(ctx).find({ ownerId: ctx.user.id }, { sort: { field: 'createdAt', direction: -1 }, limit: 10 })).filter(course => Date.now() - course.createdAt < 86_400_000);
    if (mineToday.length >= 10) throw new LearningHttpError(429, 'rate-limited', 'You can create up to 10 courses a day.');
    const now = Date.now();
    const code = newInviteCode();
    const course: Course = {
      id: newId('crs').toLowerCase(), title: input.title!, titleLower: input.title!.toLowerCase(), summary: input.summary || '', description: input.description || '',
      category: input.category!, level: input.level!, status: 'draft', listed: input.listed!, enrollment: input.enrollment!, ownerId: ctx.user.id, memberCount: 0,
      inviteCodeHash: codes.hash(code), inviteCodeSealed: codes.seal(code), publishedAt: null, statusBeforeSuspend: null, moderationReason: '', createdAt: now, updatedAt: now
    };
    await courses(ctx).insert(course);
    const member = await addMember(ctx, course, 'course_admin', ctx.user.id);
    await kit.writeAudit(ctx, { action: 'course.create', courseId: course.id });
    res.status(201).json({ course: await courseOut(ctx, (await courses(ctx).get(course.id))!, member, true) });
  }));

  router.get('/courses/:id', kit.route(async (req, res, ctx) => {
    // load() already answers "not found" to anyone who may not see it (drafts are never public).
    const { course, member } = await load(ctx, String(req.params.id), 'course.view');
    res.json({ course: await courseOut(ctx, course, member, true) });
  }));

  router.patch('/courses/:id', kit.route(async (req, res, ctx) => {
    const { course, member, allowed } = await load(ctx, String(req.params.id), 'course.edit');
    if (!allowed) throw deny();
    const input = readCourseInput((req.body || {}) as Record<string, unknown>, true);
    if (!Object.keys(input).length) throw new LearningInputError('Nothing to save.');
    const updated = await courses(ctx).update(course.id, { ...input, ...(input.title ? { titleLower: input.title.toLowerCase() } : {}) });
    await kit.writeAudit(ctx, { action: 'course.edit', courseId: course.id, details: Object.keys(input).join(', ') });
    res.json({ course: await courseOut(ctx, updated!, member, true) });
  }));

  router.post('/courses/:id/:action(publish|unpublish)', kit.route(async (req, res, ctx) => {
    const { course, member, allowed } = await load(ctx, String(req.params.id), 'course.publish');
    if (!allowed) throw deny();
    if (course.status === 'suspended') throw new LearningHttpError(409, 'suspended', 'This course was suspended by eChat. It can\'t be published.');
    const publish = req.params.action === 'publish';
    const updated = await courses(ctx).update(course.id, publish ? { status: 'published', publishedAt: course.publishedAt || Date.now() } : { status: 'draft' });
    await kit.writeAudit(ctx, { action: publish ? 'course.publish' : 'course.unpublish', courseId: course.id });
    res.json({ course: await courseOut(ctx, updated!, member, true) });
  }));

  router.delete('/courses/:id', kit.route(async (req, res, ctx) => {
    const { course, allowed } = await load(ctx, String(req.params.id), 'course.delete');
    if (!allowed) throw deny();
    await courses(ctx).update(course.id, { status: 'deleted', inviteCodeHash: null, inviteCodeSealed: null });
    await kit.writeAudit(ctx, { action: 'course.delete', courseId: course.id });
    res.json({ deleted: true });
  }));

  // ----- invite code -----
  router.post('/courses/:id/invite-code', kit.route(async (req, res, ctx) => {
    const { course, member, allowed } = await load(ctx, String(req.params.id), 'course.invite');
    if (!allowed) throw deny();
    const off = req.body?.disable === true;
    const code = newInviteCode();
    const updated = await courses(ctx).update(course.id, off ? { inviteCodeHash: null, inviteCodeSealed: null } : { inviteCodeHash: codes.hash(code), inviteCodeSealed: codes.seal(code) });
    await kit.writeAudit(ctx, { action: off ? 'course.invite_code.disable' : 'course.invite_code.new', courseId: course.id });
    res.json({ course: await courseOut(ctx, updated!, member, true) });
  }));

  // ----- joining and leaving -----
  router.post('/courses/:id/enroll', kit.route(async (req, res, ctx) => {
    const { course, member } = await load(ctx, String(req.params.id), 'course.view');
    if (member) return res.json({ course: await courseOut(ctx, course, member, true) });
    if (!(course.status === 'published' && course.listed && course.enrollment === 'open')) throw new LearningHttpError(403, 'code-required', 'You need an invite code to join this course.');
    const joined = await addMember(ctx, course, 'learner', ctx.user.id);
    res.json({ course: await courseOut(ctx, (await courses(ctx).get(course.id))!, joined, true) });
  }));

  router.post('/join', kit.route(async (req, res, ctx) => {
    const now = Date.now();
    const tries = (joinLimit.get(ctx.user.id) || []).filter(at => now - at < 3_600_000);
    if (tries.length >= 20) throw new LearningHttpError(429, 'rate-limited', 'Too many invite codes tried. Please wait an hour.');
    joinLimit.set(ctx.user.id, [...tries, now]);
    const code = normalizeInviteCode(req.body?.code);
    if (code.length !== 8) throw new LearningInputError('Enter the 8-character invite code.');
    const course = await courses(ctx).findOne({ inviteCodeHash: codes.hash(code) });
    if (!course || course.status !== 'published') throw new LearningHttpError(404, 'bad-code', 'That invite code doesn\'t match an open course. Check it and try again.');
    joinLimit.set(ctx.user.id, tries); // a right code doesn't count against the limit
    const joined = await addMember(ctx, course, 'learner', ctx.user.id);
    res.json({ course: await courseOut(ctx, (await courses(ctx).get(course.id))!, joined, true) });
  }));

  router.post('/courses/:id/leave', kit.route(async (req, res, ctx) => {
    const { course, member } = await load(ctx, String(req.params.id), 'course.view');
    if (!member) throw new LearningHttpError(409, 'not-member', 'You are not in this course.');
    if (member.role === 'course_admin' && await activeAdmins(ctx, course.id) <= 1) throw new LearningHttpError(409, 'last-admin', 'You are the only course admin. Make someone else a course admin first, or delete the course.');
    await members(ctx).update(member.id, { status: 'left' });
    await refreshCount(ctx, course.id);
    res.json({ left: true });
  }));

  // ----- members -----
  router.get('/courses/:id/members', kit.route(async (req, res, ctx) => {
    const { course, allowed } = await load(ctx, String(req.params.id), 'members.view_all');
    if (!allowed) throw deny();
    const list = await members(ctx).find({ courseId: course.id, status: 'active' }, { sort: { field: 'joinedAt', direction: 1 }, limit: 1000 });
    res.json({ members: list.map(item => ({ ...person(item.userId), role: item.role, joinedAt: item.joinedAt })) });
  }));

  router.patch('/courses/:id/members/:userId', kit.route(async (req, res, ctx) => {
    const { course, allowed } = await load(ctx, String(req.params.id), 'course.members.manage');
    if (!allowed) throw deny();
    const role = req.body?.role as CourseRole;
    if (!COURSE_ROLES.includes(role)) throw new LearningInputError('Choose a role: learner, teaching assistant, instructor or course admin.');
    const target = await members(ctx).get(memberId(course.id, String(req.params.userId)));
    if (!target || target.status !== 'active') throw new LearningHttpError(404, 'member-not-found', 'That person is not in this course.');
    if (target.role === 'course_admin' && role !== 'course_admin' && await activeAdmins(ctx, course.id) <= 1) throw new LearningHttpError(409, 'last-admin', 'A course needs at least one course admin.');
    await members(ctx).update(target.id, { role });
    await kit.writeAudit(ctx, { action: 'member.role', courseId: course.id, targetId: target.userId, details: `${target.role} -> ${role}` });
    if (target.userId !== ctx.user.id) await kit.notify(ctx, target.userId, { kind: 'role', title: `You are now ${role.replace('_', ' ')} in ${course.title}`, link: `/learning/courses/${course.id}` });
    res.json({ member: { ...person(target.userId), role } });
  }));

  router.delete('/courses/:id/members/:userId', kit.route(async (req, res, ctx) => {
    const { course, allowed } = await load(ctx, String(req.params.id), 'course.members.manage');
    if (!allowed) throw deny();
    const target = await members(ctx).get(memberId(course.id, String(req.params.userId)));
    if (!target || target.status !== 'active') throw new LearningHttpError(404, 'member-not-found', 'That person is not in this course.');
    if (target.userId === ctx.user.id) throw new LearningInputError('Use Leave course to leave it yourself.');
    if (target.role === 'course_admin' && await activeAdmins(ctx, course.id) <= 1) throw new LearningHttpError(409, 'last-admin', 'A course needs at least one course admin.');
    await members(ctx).update(target.id, { status: 'removed' });
    await refreshCount(ctx, course.id);
    await kit.writeAudit(ctx, { action: 'member.remove', courseId: course.id, targetId: target.userId });
    await kit.notify(ctx, target.userId, { kind: 'removed', title: `You were removed from ${course.title}` });
    res.json({ removed: true });
  }));

  // ----- moderation: eChat platform admins (they never see student work) -----
  router.get('/admin/courses', kit.route(async (req, res, ctx) => {
    if (!can(ctx.actor, 'course.moderate')) throw deny();
    const status = ['draft', 'published', 'suspended'].includes(String(req.query.status)) ? String(req.query.status) : 'published';
    const found = await courses(ctx).find({ status }, { sort: { field: 'updatedAt', direction: -1 }, limit: 100 });
    res.json({ courses: await Promise.all(found.map(course => courseOut(ctx, course, null))) });
  }));

  router.post('/courses/:id/moderate', kit.route(async (req, res, ctx) => {
    if (!can(ctx.actor, 'course.moderate')) throw deny();
    const course = await courses(ctx).get(String(req.params.id));
    if (!course || course.status === 'deleted') throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    const action = String(req.body?.action || '');
    const reason = cleanText(req.body?.reason, 300) || '';
    if (!['suspend', 'restore', 'remove'].includes(action)) throw new LearningInputError('Choose suspend, restore or remove.');
    if (action !== 'restore' && reason.length < 5) throw new LearningInputError('Give a reason (the course admins will see it).');
    let updated: Course | null;
    if (action === 'suspend') updated = await courses(ctx).update(course.id, { status: 'suspended', statusBeforeSuspend: course.status === 'suspended' ? course.statusBeforeSuspend : course.status, moderationReason: reason });
    else if (action === 'restore') {
      if (course.status !== 'suspended') throw new LearningHttpError(409, 'not-suspended', 'This course is not suspended.');
      updated = await courses(ctx).update(course.id, { status: course.statusBeforeSuspend === 'published' ? 'published' : 'draft', statusBeforeSuspend: null, moderationReason: '' });
    } else updated = await courses(ctx).update(course.id, { status: 'deleted', inviteCodeHash: null, inviteCodeSealed: null, moderationReason: reason });
    await kit.writeAudit(ctx, { action: `course.moderate.${action}`, courseId: course.id, details: reason });
    const admins = await members(ctx).find({ courseId: course.id, status: 'active', role: 'course_admin' }, { limit: 20 });
    const title = action === 'suspend' ? `${course.title} was suspended by eChat` : action === 'restore' ? `${course.title} was restored by eChat` : `${course.title} was removed by eChat`;
    for (const admin of admins) await kit.notify(ctx, admin.userId, { kind: `moderation.${action}`, title, body: reason, link: action === 'remove' ? '' : `/learning/courses/${course.id}` });
    res.json({ course: updated ? await courseOut(ctx, updated, null) : null });
  }));

  return { listMyCourses };
}
