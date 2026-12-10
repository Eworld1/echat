import crypto from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { learningMode, learningOpenFor } from './flags.js';
import { can, type Actor } from './permissions.js';
import { createStoreFactory, LearningStorageError, newId, type LearnDoc, type LearningStore, type StorageInfo } from './store.js';
import { registerCourseRoutes, type CourseRouteKit } from './courses.js';
import { registerMaterialRoutes } from './materials.js';
import { registerAssessmentRoutes } from './assessments.js';
import { registerClassRoutes } from './classes.js';
import { registerProgressRoutes } from './progress.js';
import type { ClassVideo, ClassVideoStatus } from './video.js';
import type { FileStorageStatus, R2 } from './files.js';

/**
 * eChat Learning API (/api/learning/*). It sits behind eChat's own login check (the global /api
 * middleware in server.ts: Firebase token, logged-out devices, 2-step code), so it never handles logins
 * itself. It only adds Learning data, in its own collections.
 */
export interface LearningProfile extends LearnDoc { userId: string; headline: string; bio: string }
export interface LearningNotification extends LearnDoc { userId: string; kind: string; title: string; body: string; link: string; read: boolean }
export interface LearningAudit extends LearnDoc { at: number; actorId: string; action: string; courseId: string | null; targetId: string | null; details: string }

export interface EchatUser { id: string; name: string; avatar?: string }
export type LearningCtx = { user: EchatUser; actor: Actor; store: LearningStore; requestId: string };
export interface LearningDeps {
  getAuthUser: (req: Request) => EchatUser | null;
  isPlatformAdmin: (user: EchatUser) => boolean;
  storage: () => StorageInfo;
  /** Name and photo of an eChat account (for member lists); null when the account doesn't exist. */
  lookupUser: (userId: string) => EchatUser | null;
  /** Secret for scrambling course invite codes (stable across restarts). */
  inviteSecret: string;
  /** Private file storage (Cloudflare R2); r2 is null when it isn't set up. */
  files: { r2: R2 | null; status: () => FileStorageStatus };
  /** Live classes (LiveKit); service is null when it isn't set up. */
  video?: { service: ClassVideo | null; status: () => ClassVideoStatus };
}

const HEADLINE_MAX = 80;
const BIO_MAX = 500;
/** One line of plain text: control and text-direction characters removed, spaces tidied. */
export function cleanText(value: unknown, max: number, multiline = false): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw new LearningInputError('Text fields must be text.');
  const cleaned = value.normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(multiline ? /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g : /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ')
    .replace(multiline ? /[ \t]+/g : /\s+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (cleaned.length > max) throw new LearningInputError(`Keep it under ${max} characters.`);
  return cleaned;
}
export class LearningInputError extends Error {}
/** A refusal with its own status and code (403 not allowed, 404 not found, 409 conflict…). */
export class LearningHttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

/** Simple per-person limit for changes (in memory; resets when the server restarts). */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter(at => now - at < windowMs);
    if (recent.length >= max) return Math.ceil((windowMs - (now - recent[0])) / 1000);
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 20000) hits.clear();
    return 0;
  };
}

export function registerLearningRoutes(app: Express, deps: LearningDeps) {
  const router = express.Router();
  const storeFor = createStoreFactory();
  const writeLimit = limiter(60, 60_000); // enough to grade a whole class quickly, still a firm cap
  let courseApi: ReturnType<typeof registerCourseRoutes> | null = null;
  let materialApi: ReturnType<typeof registerMaterialRoutes> | null = null;
  let assessmentApi: ReturnType<typeof registerAssessmentRoutes> | null = null;
  let classApi: ReturnType<typeof registerClassRoutes> | null = null;
  let progressApi: ReturnType<typeof registerProgressRoutes> | null = null;

  type Ctx = LearningCtx;
  const ctxOf = (res: Response) => res.locals.learning as Ctx;

  // Status: may this person see Learning? (The app hides the Learning menu item when not.)
  router.get('/status', (req, res) => {
    const user = deps.getAuthUser(req);
    const enabled = learningOpenFor(learningMode(), user ? { isPlatformAdmin: deps.isPlatformAdmin(user) } : null);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ enabled, signedIn: Boolean(user) });
  });

  // Everything else: switched on for this person, signed in, storage working.
  router.use((req: Request, res: Response, next: NextFunction) => {
    const mode = learningMode();
    if (mode === 'off') return res.status(404).json({ error: 'Not found', code: 'learning-disabled' });
    const user = deps.getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Please log in to use eChat Learning.', code: 'login-required' });
    const isPlatformAdmin = deps.isPlatformAdmin(user);
    if (!learningOpenFor(mode, { isPlatformAdmin })) return res.status(404).json({ error: 'Not found', code: 'learning-disabled' });
    const store = storeFor(deps.storage());
    if (store.mode === 'unavailable') return res.status(503).json({ error: 'eChat Learning is temporarily unavailable. Please try again shortly.', code: 'learning-storage-unavailable' });
    if (!['GET', 'HEAD'].includes(req.method)) {
      const wait = writeLimit(user.id);
      if (wait) { res.setHeader('Retry-After', String(wait)); return res.status(429).json({ error: `You're making changes too fast. Wait ${wait}s.`, code: 'rate-limited', retryAfter: wait }); }
    }
    res.locals.learning = { user, actor: { userId: user.id, isPlatformAdmin }, store, requestId: crypto.randomUUID().slice(0, 8) } satisfies Ctx;
    next();
  });

  const route = (handler: (req: Request, res: Response, ctx: Ctx) => Promise<unknown>) => async (req: Request, res: Response) => {
    const ctx = ctxOf(res);
    try { await handler(req, res, ctx); }
    catch (error) {
      if (error instanceof LearningInputError) return res.status(400).json({ error: error.message, code: 'invalid-input' });
      if (error instanceof LearningHttpError) return res.status(error.status).json({ error: error.message, code: error.code });
      const storage = error instanceof LearningStorageError;
      console.error('[Learning]', JSON.stringify({ requestId: ctx.requestId, method: req.method, path: req.path, userId: ctx.user.id, category: storage ? 'storage' : 'server-error', detail: String((error as Error)?.message || error).slice(0, 300) }));
      res.status(storage ? 503 : 500).json({ error: storage ? 'eChat Learning is temporarily unavailable. Please try again shortly.' : 'Something went wrong in eChat Learning. Please try again.', code: storage ? 'learning-storage-unavailable' : 'server-error', requestId: ctx.requestId });
    }
  };
  const profiles = (ctx: Ctx) => ctx.store.collection<LearningProfile>('profiles');
  const notifications = (ctx: Ctx) => ctx.store.collection<LearningNotification>('notifications');
  const audit = (ctx: Ctx) => ctx.store.collection<LearningAudit>('audit');
  const profileOut = (ctx: Ctx, profile: LearningProfile | null) => ({ userId: ctx.user.id, name: ctx.user.name, avatar: ctx.user.avatar || '', headline: profile?.headline || '', bio: profile?.bio || '', saved: Boolean(profile), updatedAt: profile?.updatedAt || null });

  router.get('/me', route(async (_req, res, ctx) => {
    res.json({ profile: profileOut(ctx, await profiles(ctx).get(ctx.user.id)) });
  }));

  router.put('/me', route(async (req, res, ctx) => {
    if (!can(ctx.actor, 'learning.use')) return res.status(403).json({ error: 'Not allowed.', code: 'forbidden' });
    const body = (req.body || {}) as Record<string, unknown>;
    const headline = cleanText(body.headline, HEADLINE_MAX);
    const bio = cleanText(body.bio, BIO_MAX, true);
    if (headline === null && bio === null) throw new LearningInputError('Nothing to save.');
    const existing = await profiles(ctx).get(ctx.user.id);
    const now = Date.now();
    const saved = existing
      ? await profiles(ctx).update(ctx.user.id, { ...(headline !== null ? { headline } : {}), ...(bio !== null ? { bio } : {}) })
      : await profiles(ctx).insert({ id: ctx.user.id, userId: ctx.user.id, headline: headline || '', bio: bio || '', createdAt: now, updatedAt: now });
    res.json({ profile: profileOut(ctx, saved) });
  }));

  router.get('/dashboard', route(async (_req, res, ctx) => {
    const myCourses = courseApi ? await courseApi.listMyCourses(ctx) : [];
    const files = materialApi ? await materialApi.recentFor(ctx, myCourses.map(course => course.id)) : { recent: [], saved: [] };
    const pending = assessmentApi ? await assessmentApi.pendingFor(ctx, myCourses.map(course => course.id)) : [];
    const averageGrade = assessmentApi ? await assessmentApi.averageGradeFor(ctx) : null;
    const progress = progressApi ? await progressApi.summaryFor(ctx, myCourses.map(course => course.id)) : { byCourse: {}, completed: 0, inProgress: 0, attendanceRate: null };
    const classesSoon = classApi ? await classApi.upcomingFor(ctx, myCourses.map(course => course.id)) : [];
    const [profile, recent, unread] = await Promise.all([
      profiles(ctx).get(ctx.user.id),
      notifications(ctx).find({ userId: ctx.user.id }, { sort: { field: 'createdAt', direction: -1 }, limit: 10 }),
      notifications(ctx).count({ userId: ctx.user.id, read: false })
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      profile: profileOut(ctx, profile),
      overview: { enrolledCourses: myCourses.length, upcomingClasses: classesSoon.length, pendingAssignments: pending.length, completedCourses: progress.completed },
      enrolledCourses: myCourses.map(course => ({ ...course, myProgress: progress.byCourse[course.id]?.percent ?? null })),
      upcomingClasses: classesSoon.slice(0, 10),
      pendingAssignments: pending.slice(0, 10),
      recentMaterials: files.recent,
      savedMaterials: files.saved,
      notifications: recent.map(item => ({ id: item.id, kind: item.kind, title: item.title, body: item.body, link: item.link, read: item.read, createdAt: item.createdAt })),
      unreadNotifications: unread,
      progress: { coursesCompleted: progress.completed, coursesInProgress: progress.inProgress, averageGrade, attendanceRate: progress.attendanceRate },
      canCreateCourse: can(ctx.actor, 'course.create'),
      isPlatformAdmin: ctx.actor.isPlatformAdmin
    });
  }));

  router.post('/notifications/read', route(async (req, res, ctx) => {
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).filter((id): id is string => typeof id === 'string').slice(0, 100) : null;
    let changed = 0;
    if (ids) {
      for (const id of ids) {
        const item = await notifications(ctx).get(id);
        if (item && item.userId === ctx.user.id && !item.read) { await notifications(ctx).update(id, { read: true }); changed += 1; }
      }
    } else changed = await notifications(ctx).updateMany({ userId: ctx.user.id, read: false }, { read: true });
    res.json({ changed });
  }));

  // Platform admins: the Learning audit log (moderation and course administration actions).
  router.get('/admin/audit', route(async (_req, res, ctx) => {
    if (!can(ctx.actor, 'audit.view')) return res.status(403).json({ error: 'Only eChat admins can see this.', code: 'forbidden' });
    res.json({ entries: await audit(ctx).find({}, { sort: { field: 'at', direction: -1 }, limit: 100 }) });
  }));

  const writeAudit = async (ctx: Ctx, entry: { action: string; courseId?: string | null; targetId?: string | null; details?: string }) => {
    const now = Date.now();
    await audit(ctx).insert({ id: newId('aud'), at: now, createdAt: now, updatedAt: now, actorId: ctx.user.id, action: entry.action, courseId: entry.courseId ?? null, targetId: entry.targetId ?? null, details: (entry.details || '').slice(0, 300) });
  };
  // A notification that can't be saved never undoes or blocks the action that caused it (e.g. publishing).
  const notify = async (ctx: Ctx, userId: string, note: { kind: string; title: string; body?: string; link?: string }) => {
    const now = Date.now();
    try { await notifications(ctx).insert({ id: newId('ntf'), userId, kind: note.kind, title: note.title.slice(0, 160), body: (note.body || '').slice(0, 300), link: note.link || '', read: false, createdAt: now, updatedAt: now }); }
    catch (error) { console.warn('[Learning] notification not saved', JSON.stringify({ requestId: ctx.requestId, kind: note.kind, error: String((error as Error)?.message || error).slice(0, 120) })); }
  };
  const kit: CourseRouteKit = { route, writeAudit, notify, lookupUser: deps.lookupUser, inviteSecret: deps.inviteSecret };
  courseApi = registerCourseRoutes(router, kit);
  materialApi = registerMaterialRoutes(router, { route, writeAudit, notify, files: deps.files });
  progressApi = registerProgressRoutes(router, { route, lookupUser: deps.lookupUser });
  classApi = registerClassRoutes(router, { route, writeAudit, notify, lookupUser: deps.lookupUser, video: deps.video || { service: null, status: () => 'not-configured' } });
  assessmentApi = registerAssessmentRoutes(router, { route, writeAudit, notify, lookupUser: deps.lookupUser, files: deps.files });

  router.use((_req, res) => res.status(404).json({ error: 'Not found', code: 'not-found' }));
  app.use('/api/learning', router);
  return {
    /** For later stages: write an audit entry (never the content of private work). */
    audit: async (store: LearningStore, entry: Omit<LearningAudit, 'id' | 'createdAt' | 'updatedAt' | 'at'>) => {
      const now = Date.now();
      await store.collection<LearningAudit>('audit').insert({ id: newId('aud'), at: now, createdAt: now, updatedAt: now, ...entry });
    }
  };
}
