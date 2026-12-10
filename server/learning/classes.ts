import crypto from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { can, type CourseContext, type CourseRole, type LearningAction } from './permissions.js';
import { newId, type LearnDoc } from './store.js';
import { cleanText, LearningHttpError, LearningInputError, type EchatUser, type LearningCtx } from './routes.js';
import type { Course, CourseMember } from './courses.js';
import type { ClassVideo, ClassVideoStatus } from './video.js';

/**
 * eChat Learning, Stage 5: live classes. The teaching team schedules a class, starts it, and everyone in
 * the course joins a private LiveKit room with a ticket from this server. Attendance is recorded when a
 * person joins. Ending the class closes the room for everyone.
 */
export interface LiveClass extends LearnDoc {
  courseId: string; title: string; description: string; startsAt: number; durationMinutes: number;
  status: 'scheduled' | 'live' | 'ended' | 'cancelled'; roomName: string; createdBy: string;
  startedBy: string | null; startedAt: number | null; endedAt: number | null;
}
export interface ClassAttendance extends LearnDoc {
  classId: string; courseId: string; userId: string; role: CourseRole; firstJoinedAt: number; lastJoinedAt: number; joins: number;
}

/** A live class that nobody ended is closed automatically this long after its planned end. */
const AUTO_END_GRACE_MINUTES = 120;

export interface ClassRouteKit {
  route: (handler: (req: Request, res: Response, ctx: LearningCtx) => Promise<unknown>) => (req: Request, res: Response) => Promise<unknown>;
  writeAudit: (ctx: LearningCtx, entry: { action: string; courseId?: string | null; targetId?: string | null; details?: string }) => Promise<void>;
  notify: (ctx: LearningCtx, userId: string, note: { kind: string; title: string; body?: string; link?: string }) => Promise<void>;
  lookupUser: (userId: string) => EchatUser | null;
  video: { service: ClassVideo | null; status: () => ClassVideoStatus };
}

export function registerClassRoutes(router: Router, kit: ClassRouteKit) {
  const courses = (ctx: LearningCtx) => ctx.store.collection<Course>('courses');
  const members = (ctx: LearningCtx) => ctx.store.collection<CourseMember>('course_members');
  const classes = (ctx: LearningCtx) => ctx.store.collection<LiveClass>('classes');
  const attendance = (ctx: LearningCtx) => ctx.store.collection<ClassAttendance>('class_attendance');

  async function access(ctx: LearningCtx, courseId: string) {
    const course = /^crs_[a-z0-9]{6,40}$/.test(courseId) ? await courses(ctx).get(courseId) : null;
    if (!course || course.status === 'deleted') throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    const member = await members(ctx).get(`${course.id}:${ctx.user.id}`);
    const role: CourseRole | null = member?.status === 'active' ? member.role : null;
    const context: CourseContext = { role, status: course.status };
    if (!can(ctx.actor, 'course.view', context)) throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    return { course, role, may: (action: LearningAction) => can(ctx.actor, action, context) };
  }
  const deny = (what: string) => new LearningHttpError(403, 'forbidden', `You don't have permission to ${what} in this course.`);
  const notFound = () => new LearningHttpError(404, 'not-found', 'This class was not found.');
  const videoReady = () => kit.video.service && kit.video.status() !== 'not-configured' && kit.video.status() !== 'url-invalid';
  const needVideo = () => {
    if (!videoReady()) throw new LearningHttpError(503, 'classes-unavailable', 'Live classes aren\'t available right now. Please try again later.');
    return kit.video.service!;
  };

  /** Close classes left running long after their planned end (someone forgot to press End). */
  async function settle(ctx: LearningCtx, item: LiveClass): Promise<LiveClass> {
    if (item.status !== 'live' || !item.startedAt) return item;
    if (Date.now() < item.startedAt + (item.durationMinutes + AUTO_END_GRACE_MINUTES) * 60_000) return item;
    await kit.video.service?.endRoom(item.roomName).catch(() => {});
    return (await classes(ctx).update(item.id, { status: 'ended', endedAt: Date.now() }))!;
  }
  async function loadClass(ctx: LearningCtx, courseId: string, classId: string) {
    const allowed = await access(ctx, courseId);
    const found = await classes(ctx).get(classId);
    if (!found || found.courseId !== allowed.course.id) throw notFound();
    return { ...allowed, item: await settle(ctx, found) };
  }
  const classOut = (item: LiveClass) => ({
    id: item.id, courseId: item.courseId, title: item.title, description: item.description, startsAt: item.startsAt, durationMinutes: item.durationMinutes,
    status: item.status, startedAt: item.startedAt, endedAt: item.endedAt, host: kit.lookupUser(item.startedBy || item.createdBy)?.name || 'eChat member'
  });
  const learnersOf = async (ctx: LearningCtx, courseId: string) => members(ctx).find({ courseId, status: 'active', role: 'learner' }, { limit: 2000 });

  function readClass(body: Record<string, unknown>, partial: boolean) {
    const out: Partial<LiveClass> = {};
    const title = cleanText(body.title, 150);
    if (title !== null) { if (title.length < 2) throw new LearningInputError('Give the class a title.'); out.title = title; }
    else if (!partial) throw new LearningInputError('Give the class a title.');
    const description = cleanText(body.description, 2000, true);
    if (description !== null) out.description = description;
    if (body.startsAt !== undefined) {
      const time = Number(body.startsAt);
      if (!Number.isFinite(time) || time < Date.now() - 24 * 3600_000 || time > Date.now() + 366 * 24 * 3600_000) throw new LearningInputError('Choose a start time within the next year.');
      out.startsAt = Math.round(time);
    } else if (!partial) throw new LearningInputError('Choose when the class starts.');
    if (body.durationMinutes !== undefined) {
      const minutes = Number(body.durationMinutes);
      if (!Number.isInteger(minutes) || minutes < 15 || minutes > 480) throw new LearningInputError('A class lasts 15 minutes to 8 hours.');
      out.durationMinutes = minutes;
    }
    return out;
  }

  router.get('/courses/:id/classes', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    const all = await classes(ctx).find({ courseId: course.id }, { limit: 500 });
    const list: LiveClass[] = [];
    for (const item of all) list.push(await settle(ctx, item));
    const visible = list.filter(item => item.status !== 'cancelled' || may('class.host'));
    const order = { live: 0, scheduled: 1, ended: 2, cancelled: 3 } as const;
    visible.sort((a, b) => order[a.status] - order[b.status] || (a.status === 'ended' ? b.startsAt - a.startsAt : a.startsAt - b.startsAt));
    const out = [];
    for (const item of visible.slice(0, 100)) {
      const mine = await attendance(ctx).get(`${item.id}:${ctx.user.id}`);
      out.push({ ...classOut(item), attended: Boolean(mine), ...(may('class.host') ? { attendeeCount: await attendance(ctx).count({ classId: item.id, role: 'learner' }) } : {}) });
    }
    res.json({ classes: out, canHost: may('class.host'), available: Boolean(videoReady()) });
  }));

  router.post('/courses/:id/classes', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('class.host')) throw deny('schedule classes');
    const input = readClass((req.body || {}) as Record<string, unknown>, false);
    const now = Date.now();
    const item: LiveClass = {
      id: newId('cls').toLowerCase(), courseId: course.id, title: input.title!, description: input.description || '', startsAt: input.startsAt!, durationMinutes: input.durationMinutes ?? 60,
      status: 'scheduled', roomName: `lc_${crypto.randomUUID().replace(/-/g, '')}`, createdBy: ctx.user.id, startedBy: null, startedAt: null, endedAt: null, createdAt: now, updatedAt: now
    };
    await classes(ctx).insert(item);
    await kit.writeAudit(ctx, { action: 'class.schedule', courseId: course.id, targetId: item.id });
    // "Start now" classes announce themselves when they start; later ones are announced now.
    if (course.status === 'published' && req.body?.notify !== false && item.startsAt > now + 5 * 60_000) {
      const when = new Date(item.startsAt).toUTCString().slice(0, 22);
      for (const learner of await learnersOf(ctx, course.id)) await kit.notify(ctx, learner.userId, { kind: 'class', title: `Class scheduled in ${course.title}: ${item.title}`, body: `${when} GMT`, link: `/learning/courses/${course.id}/classes/${item.id}` });
    }
    res.status(201).json({ class: classOut(item) });
  }));

  router.get('/courses/:id/classes/:cid', kit.route(async (req, res, ctx) => {
    const { may, item } = await loadClass(ctx, String(req.params.id), String(req.params.cid));
    if (item.status === 'cancelled' && !may('class.host')) throw notFound();
    const base = { class: classOut(item), canHost: may('class.host'), canJoin: may('class.join'), available: Boolean(videoReady()) };
    if (!may('class.host')) return res.json(base);
    const list = await attendance(ctx).find({ classId: item.id }, { limit: 5000 });
    res.json({ ...base, attendance: list.filter(row => row.role === 'learner').map(row => ({ userId: row.userId, name: kit.lookupUser(row.userId)?.name || 'eChat member', avatar: kit.lookupUser(row.userId)?.avatar || '', firstJoinedAt: row.firstJoinedAt, joins: row.joins })) });
  }));

  router.patch('/courses/:id/classes/:cid', kit.route(async (req, res, ctx) => {
    const { course, may, item } = await loadClass(ctx, String(req.params.id), String(req.params.cid));
    if (!may('class.host')) throw deny('change classes');
    if (item.status !== 'scheduled') throw new LearningHttpError(409, 'class-not-scheduled', 'Only a class that hasn\'t started can be changed.');
    if (req.body?.status === 'cancelled') {
      const updated = await classes(ctx).update(item.id, { status: 'cancelled' });
      await kit.writeAudit(ctx, { action: 'class.cancel', courseId: course.id, targetId: item.id });
      if (course.status === 'published') for (const learner of await learnersOf(ctx, course.id)) await kit.notify(ctx, learner.userId, { kind: 'class', title: `Class cancelled: ${item.title}`, link: `/learning/courses/${course.id}` });
      return res.json({ class: classOut(updated!) });
    }
    const changes = readClass((req.body || {}) as Record<string, unknown>, true);
    if (!Object.keys(changes).length) throw new LearningInputError('Nothing to save.');
    const updated = await classes(ctx).update(item.id, changes);
    await kit.writeAudit(ctx, { action: 'class.edit', courseId: course.id, targetId: item.id });
    res.json({ class: classOut(updated!) });
  }));

  router.post('/courses/:id/classes/:cid/start', kit.route(async (req, res, ctx) => {
    const { course, may, item } = await loadClass(ctx, String(req.params.id), String(req.params.cid));
    if (!may('class.host')) throw deny('start classes');
    needVideo();
    if (item.status === 'live') return res.json({ class: classOut(item) });
    if (item.status !== 'scheduled') throw new LearningHttpError(409, 'class-over', 'This class has already ended.');
    const updated = await classes(ctx).update(item.id, { status: 'live', startedAt: Date.now(), startedBy: ctx.user.id });
    await kit.writeAudit(ctx, { action: 'class.start', courseId: course.id, targetId: item.id });
    if (course.status === 'published') for (const learner of await learnersOf(ctx, course.id)) await kit.notify(ctx, learner.userId, { kind: 'class-live', title: `${course.title} is live now: ${item.title}`, body: 'Tap to join the class.', link: `/learning/courses/${course.id}/classes/${item.id}` });
    res.json({ class: classOut(updated!) });
  }));

  router.post('/courses/:id/classes/:cid/join', kit.route(async (req, res, ctx) => {
    const { course, may, role, item } = await loadClass(ctx, String(req.params.id), String(req.params.cid));
    if (!may('class.join') || !role) throw notFound();
    const video = needVideo();
    if (item.status === 'scheduled') throw new LearningHttpError(409, 'class-not-started', 'This class hasn\'t started yet. You\'ll get a notification when it does.');
    if (item.status !== 'live') throw new LearningHttpError(409, 'class-over', 'This class has ended.');
    const teacher = may('class.host');
    const minutesLeft = Math.ceil(((item.startedAt || Date.now()) + (item.durationMinutes + AUTO_END_GRACE_MINUTES) * 60_000 - Date.now()) / 60_000);
    const ticket = await video.ticket({ identity: ctx.user.id, name: ctx.user.name || 'eChat member', room: item.roomName, teacher, minutes: minutesLeft, metadata: JSON.stringify({ role, teacher }) });
    const now = Date.now();
    const id = `${item.id}:${ctx.user.id}`;
    const seen = await attendance(ctx).get(id);
    if (seen) await attendance(ctx).update(id, { lastJoinedAt: now, joins: seen.joins + 1 });
    else {
      try { await attendance(ctx).insert({ id, classId: item.id, courseId: course.id, userId: ctx.user.id, role, firstJoinedAt: now, lastJoinedAt: now, joins: 1, createdAt: now, updatedAt: now }); }
      catch { /* joined twice at the same moment: already recorded */ }
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ url: video.url, token: ticket, identity: ctx.user.id, teacher });
  }));

  router.post('/courses/:id/classes/:cid/end', kit.route(async (req, res, ctx) => {
    const { course, may, item } = await loadClass(ctx, String(req.params.id), String(req.params.cid));
    if (!may('class.host')) throw deny('end classes');
    if (item.status !== 'live') return res.json({ class: classOut(item) });
    await kit.video.service?.endRoom(item.roomName).catch(error => console.warn('[Learning] could not close class room', JSON.stringify({ requestId: ctx.requestId, error: String((error as Error)?.message || error).slice(0, 120) })));
    const updated = await classes(ctx).update(item.id, { status: 'ended', endedAt: Date.now() });
    await kit.writeAudit(ctx, { action: 'class.end', courseId: course.id, targetId: item.id });
    res.json({ class: classOut(updated!) });
  }));

  // The teaching team can mute someone's microphone or remove them from the class room.
  router.post('/courses/:id/classes/:cid/moderate', kit.route(async (req, res, ctx) => {
    const { course, may, item } = await loadClass(ctx, String(req.params.id), String(req.params.cid));
    if (!may('class.host')) throw deny('manage the class');
    if (item.status !== 'live') throw new LearningHttpError(409, 'class-over', 'This class isn\'t live.');
    const video = needVideo();
    const identity = String(req.body?.identity || '');
    const target = identity ? await members(ctx).get(`${course.id}:${identity}`) : null;
    if (!target || target.status !== 'active') throw new LearningInputError('That person isn\'t in this course.');
    if (target.role !== 'learner') throw new LearningHttpError(403, 'forbidden', 'You can only do this to learners.');
    if (req.body?.action === 'mute') {
      const trackSid = String(req.body?.trackSid || '');
      if (!/^TR_[A-Za-z0-9]+$/.test(trackSid)) throw new LearningInputError('Choose the microphone to mute.');
      await video.mute(item.roomName, identity, trackSid);
    } else if (req.body?.action === 'remove') {
      await video.removePerson(item.roomName, identity);
    } else throw new LearningInputError('Choose mute or remove.');
    await kit.writeAudit(ctx, { action: `class.${req.body.action}`, courseId: course.id, targetId: item.id, details: identity });
    res.json({ done: true });
  }));

  /** For the dashboard: live classes and those starting in the next 30 days, in this person's courses. */
  async function upcomingFor(ctx: LearningCtx, courseIds: string[]) {
    const out: (ReturnType<typeof classOut> & { courseTitle: string })[] = [];
    const until = Date.now() + 30 * 24 * 3600_000;
    for (const courseId of courseIds.slice(0, 50)) {
      let allowed;
      try { allowed = await access(ctx, courseId); } catch { continue; }
      if (!allowed.may('class.join')) continue;
      for (const found of await classes(ctx).find({ courseId }, { limit: 200 })) {
        const item = await settle(ctx, found);
        if (item.status === 'live' || (item.status === 'scheduled' && item.startsAt <= until && item.startsAt > Date.now() - 6 * 3600_000)) out.push({ ...classOut(item), courseTitle: allowed.course.title });
      }
    }
    return out.sort((a, b) => (a.status === 'live' ? 0 : 1) - (b.status === 'live' ? 0 : 1) || a.startsAt - b.startsAt);
  }

  return { upcomingFor };
}
