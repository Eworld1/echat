import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response, Router } from 'express';
import { can, type CourseContext, type LearningAction } from './permissions.js';
import { LearningConflictError, newId, type LearnDoc } from './store.js';
import { FileStorageError, type FileStorageStatus, type R2 } from './files.js';
import { cleanText, LearningHttpError, LearningInputError, type LearningCtx } from './routes.js';
import type { Course, CourseMember } from './courses.js';

/**
 * eChat Learning, Stage 4a: lessons and lesson files (PDF, documents, presentations, spreadsheets,
 * videos, audio, images, text). Files live in the private R2 bucket; people get a signed link for a few
 * minutes after the permission check. The server checks each file's real type from its first bytes.
 */
export interface Lesson extends LearnDoc { courseId: string; order: number; title: string; body: string; status: 'draft' | 'published' | 'deleted'; createdBy: string; publishedAt: number | null }
export type MaterialKind = 'pdf' | 'document' | 'presentation' | 'spreadsheet' | 'video' | 'audio' | 'image' | 'text';
export interface Material extends LearnDoc {
  courseId: string; lessonId: string | null; title: string; titleLower: string; kind: MaterialKind;
  fileKey: string; fileName: string; mimeType: string; size: number; downloadable: boolean;
  status: 'ready' | 'deleted'; uploadedBy: string;
}
export interface Bookmark extends LearnDoc { userId: string; materialId: string; courseId: string }

const MB = 1024 * 1024;
export const LIMITS = { file: 50 * MB, video: 200 * MB };

/** Allowed files: extension -> kind, the type the server will send, and how the first bytes must look. */
const TYPES: Record<string, { kind: MaterialKind; mime: string; magic: (head: Buffer) => boolean }> = {
  pdf: { kind: 'pdf', mime: 'application/pdf', magic: h => h.subarray(0, 5).toString('latin1') === '%PDF-' },
  docx: { kind: 'document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: zip },
  doc: { kind: 'document', mime: 'application/msword', magic: ole },
  odt: { kind: 'document', mime: 'application/vnd.oasis.opendocument.text', magic: zip },
  rtf: { kind: 'document', mime: 'application/rtf', magic: h => h.subarray(0, 5).toString('latin1') === '{\\rtf' },
  pptx: { kind: 'presentation', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', magic: zip },
  ppt: { kind: 'presentation', mime: 'application/vnd.ms-powerpoint', magic: ole },
  odp: { kind: 'presentation', mime: 'application/vnd.oasis.opendocument.presentation', magic: zip },
  xlsx: { kind: 'spreadsheet', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: zip },
  xls: { kind: 'spreadsheet', mime: 'application/vnd.ms-excel', magic: ole },
  ods: { kind: 'spreadsheet', mime: 'application/vnd.oasis.opendocument.spreadsheet', magic: zip },
  csv: { kind: 'spreadsheet', mime: 'text/csv', magic: plainText },
  mp4: { kind: 'video', mime: 'video/mp4', magic: h => h.subarray(4, 8).toString('latin1') === 'ftyp' },
  mov: { kind: 'video', mime: 'video/quicktime', magic: h => h.subarray(4, 8).toString('latin1') === 'ftyp' || h.subarray(4, 8).toString('latin1') === 'moov' },
  webm: { kind: 'video', mime: 'video/webm', magic: h => h.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
  mp3: { kind: 'audio', mime: 'audio/mpeg', magic: h => h.subarray(0, 3).toString('latin1') === 'ID3' || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0) },
  m4a: { kind: 'audio', mime: 'audio/mp4', magic: h => h.subarray(4, 8).toString('latin1') === 'ftyp' },
  wav: { kind: 'audio', mime: 'audio/wav', magic: h => h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WAVE' },
  png: { kind: 'image', mime: 'image/png', magic: h => h.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg: { kind: 'image', mime: 'image/jpeg', magic: h => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff },
  jpeg: { kind: 'image', mime: 'image/jpeg', magic: h => h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff },
  webp: { kind: 'image', mime: 'image/webp', magic: h => h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP' },
  txt: { kind: 'text', mime: 'text/plain; charset=utf-8', magic: plainText },
  md: { kind: 'text', mime: 'text/markdown; charset=utf-8', magic: plainText }
};
function zip(head: Buffer) { return head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])); }
function ole(head: Buffer) { return head.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])); }
function plainText(head: Buffer) {
  if (head.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(head.subarray(0, Math.min(head.length, 4000))); return true; }
  catch { return head.length >= 4000; } // a cut in the middle of a character at the end is fine
}
export const ALLOWED_EXTENSIONS = Object.keys(TYPES);

/** A safe file name: no folders, no control characters, a sensible length, the extension kept. */
export function safeFileName(name: unknown): { name: string; extension: string } {
  const raw = typeof name === 'string' ? name : '';
  // eslint-disable-next-line no-control-regex
  const base = raw.split(/[\\/]/).pop()!.normalize('NFC').replace(/[\u0000-\u001F\u007F"<>|:*?‪-‮⁦-⁩]/g, '_').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
  const match = base.match(/\.([A-Za-z0-9]{1,8})$/);
  const extension = match ? match[1].toLowerCase() : '';
  const stem = (match ? base.slice(0, -match[0].length) : base).slice(0, 120) || 'file';
  return { name: extension ? `${stem}.${extension}` : stem, extension };
}
/** What a file really is, from its name and first bytes; null when it isn't an allowed kind. */
export function detectFile(fileName: string, head: Buffer) {
  const { extension } = safeFileName(fileName);
  const type = TYPES[extension];
  if (!type || !type.magic(head)) return null;
  return { ...type, extension };
}

/**
 * Receive one uploaded file: streamed to a temporary file (never the whole file in memory), stopped at the
 * size limit, then its real type checked from the first bytes. The caller must delete `tmp`.
 */
export async function receiveFile(req: Request, fileName: string, limit: number, label = 'Files') {
  const { extension } = safeFileName(fileName);
  const tmp = path.join(os.tmpdir(), `learning-upload-${crypto.randomUUID()}`);
  const written = await new Promise<{ size: number; head: Buffer }>((resolve, reject) => {
    const out = fs.createWriteStream(tmp);
    let size = 0; const headParts: Buffer[] = []; let headSize = 0; let failed = false;
    req.on('data', (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (headSize < 8192) { headParts.push(chunk); headSize += chunk.length; }
      if (size > limit) { failed = true; out.destroy(); req.resume(); reject(new LearningHttpError(413, 'too-large', `This file is too big. ${label} can be up to ${Math.round(limit / MB)} MB.`)); return; }
      if (!out.write(chunk)) req.pause();
    });
    out.on('drain', () => req.resume());
    req.on('end', () => { if (!failed) out.end(() => resolve({ size, head: Buffer.concat(headParts).subarray(0, 8192) })); });
    req.on('error', error => { failed = true; out.destroy(); reject(error); });
    out.on('error', error => { failed = true; reject(error); });
  }).catch(error => { fs.rm(tmp, { force: true }, () => {}); throw error; });
  const fail = (error: Error) => { fs.rm(tmp, { force: true }, () => {}); throw error; };
  if (written.size === 0) fail(new LearningInputError('The file is empty.'));
  const type = detectFile(fileName, written.head);
  if (!type) fail(new LearningInputError(`This file doesn't look like a real .${extension} file. Please check it and try again.`));
  return { tmp, size: written.size, type: type! };
}
/** The upload limit for a file name (videos are allowed more). */
export const limitFor = (fileName: string) => (TYPES[safeFileName(fileName).extension]?.kind === 'video' ? LIMITS.video : LIMITS.file);
export const isAllowedFile = (fileName: string) => Boolean(TYPES[safeFileName(fileName).extension]);

export interface MaterialRouteKit {
  route: (handler: (req: Request, res: Response, ctx: LearningCtx) => Promise<unknown>) => (req: Request, res: Response) => Promise<unknown>;
  writeAudit: (ctx: LearningCtx, entry: { action: string; courseId?: string | null; targetId?: string | null; details?: string }) => Promise<void>;
  notify: (ctx: LearningCtx, userId: string, note: { kind: string; title: string; body?: string; link?: string }) => Promise<void>;
  files: { r2: R2 | null; status: () => FileStorageStatus };
}

export function registerMaterialRoutes(router: Router, kit: MaterialRouteKit) {
  const courses = (ctx: LearningCtx) => ctx.store.collection<Course>('courses');
  const members = (ctx: LearningCtx) => ctx.store.collection<CourseMember>('course_members');
  const lessons = (ctx: LearningCtx) => ctx.store.collection<Lesson>('lessons');
  const materials = (ctx: LearningCtx) => ctx.store.collection<Material>('materials');
  const bookmarks = (ctx: LearningCtx) => ctx.store.collection<Bookmark>('bookmarks');

  /** The course + what this person may do. Courses they can't see answer 404 (like courses.ts). */
  async function access(ctx: LearningCtx, courseId: string) {
    const course = /^crs_[a-z0-9]{6,40}$/.test(courseId) ? await courses(ctx).get(courseId) : null;
    if (!course || course.status === 'deleted') throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    const member = await members(ctx).get(`${course.id}:${ctx.user.id}`);
    const context: CourseContext = { role: member?.status === 'active' ? member.role : null, status: course.status };
    if (!can(ctx.actor, 'course.view', context)) throw new LearningHttpError(404, 'course-not-found', 'This course was not found.');
    return { course, context, may: (action: LearningAction) => can(ctx.actor, action, context) };
  }
  const deny = () => new LearningHttpError(403, 'forbidden', 'Only the course\'s instructors can do that.');
  const filesReady = () => {
    if (!kit.files.r2) throw new LearningHttpError(503, 'files-unavailable', 'Lesson files aren\'t available right now. Please try again later.');
    return kit.files.r2;
  };
  const lessonOut = (lesson: Lesson) => ({ id: lesson.id, order: lesson.order, title: lesson.title, body: lesson.body, status: lesson.status, publishedAt: lesson.publishedAt, createdAt: lesson.createdAt, updatedAt: lesson.updatedAt });
  const materialOut = (material: Material, saved: Set<string>, canManage: boolean) => ({
    id: material.id, courseId: material.courseId, lessonId: material.lessonId, title: material.title, kind: material.kind, fileName: material.fileName,
    size: material.size, downloadable: material.downloadable, createdAt: material.createdAt, bookmarked: saved.has(material.id),
    canDownload: material.downloadable || canManage
  });
  const savedSet = async (ctx: LearningCtx, courseId?: string) => new Set((await bookmarks(ctx).find({ userId: ctx.user.id, ...(courseId ? { courseId } : {}) }, { limit: 1000 })).map(item => item.materialId));

  // ----- lessons -----
  router.get('/courses/:id/lessons', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    const team = may('materials.manage');
    const list = (await lessons(ctx).find({ courseId: course.id }, { sort: { field: 'order', direction: 1 }, limit: 500 }))
      .filter(lesson => lesson.status === 'published' || (team && lesson.status === 'draft'));
    const files = await materials(ctx).find({ courseId: course.id, status: 'ready' }, { sort: { field: 'createdAt', direction: 1 }, limit: 2000 });
    const saved = await savedSet(ctx, course.id);
    // Learners can mark lessons done (Stage 6 progress).
    const tracks = may('submission.create');
    const doneIds = tracks ? new Set((await ctx.store.collection<LearnDoc & { lessonId: string }>('lesson_progress').find({ courseId: course.id, userId: ctx.user.id }, { limit: 2000 })).map(item => item.lessonId)) : null;
    res.json({
      lessons: list.map(lesson => ({ ...lessonOut(lesson), ...(doneIds ? { done: doneIds.has(lesson.id) } : {}), materials: files.filter(file => file.lessonId === lesson.id).map(file => materialOut(file, saved, team)) })),
      canTrack: tracks,
      // Files not in any lesson. (Files in a draft lesson stay hidden from learners until it is published.)
      courseFiles: files.filter(file => !file.lessonId).map(file => materialOut(file, saved, team)),
      canManage: team,
      filesAvailable: Boolean(kit.files.r2) && kit.files.status() !== 'auth-failed' && kit.files.status() !== 'bucket-missing',
      limits: { fileMb: LIMITS.file / MB, videoMb: LIMITS.video / MB, extensions: ALLOWED_EXTENSIONS }
    });
  }));

  router.post('/courses/:id/lessons', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('materials.manage')) throw deny();
    const title = cleanText(req.body?.title, 150);
    if (!title || title.length < 2) throw new LearningInputError('Give the lesson a title.');
    const body = cleanText(req.body?.body, 20000, true) || '';
    const last = (await lessons(ctx).find({ courseId: course.id }, { sort: { field: 'order', direction: -1 }, limit: 1 }))[0];
    const now = Date.now();
    const lesson: Lesson = { id: newId('les').toLowerCase(), courseId: course.id, order: (last?.order || 0) + 1, title, body, status: 'draft', createdBy: ctx.user.id, publishedAt: null, createdAt: now, updatedAt: now };
    await lessons(ctx).insert(lesson);
    await kit.writeAudit(ctx, { action: 'lesson.create', courseId: course.id, targetId: lesson.id });
    res.status(201).json({ lesson: lessonOut(lesson) });
  }));

  router.patch('/courses/:id/lessons/:lessonId', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('materials.manage')) throw deny();
    const lesson = await lessons(ctx).get(String(req.params.lessonId));
    if (!lesson || lesson.courseId !== course.id || lesson.status === 'deleted') throw new LearningHttpError(404, 'lesson-not-found', 'This lesson was not found.');
    const changes: Partial<Lesson> = {};
    const title = cleanText(req.body?.title, 150);
    if (title !== null) { if (title.length < 2) throw new LearningInputError('Give the lesson a title.'); changes.title = title; }
    const body = cleanText(req.body?.body, 20000, true);
    if (body !== null) changes.body = body;
    if (req.body?.order !== undefined) { const order = Number(req.body.order); if (!Number.isInteger(order) || order < 1 || order > 10000) throw new LearningInputError('Order must be a whole number.'); changes.order = order; }
    let published = false;
    if (req.body?.status !== undefined) {
      if (req.body.status !== 'draft' && req.body.status !== 'published') throw new LearningInputError('Status must be draft or published.');
      changes.status = req.body.status;
      if (req.body.status === 'published' && lesson.status !== 'published') { changes.publishedAt = Date.now(); published = true; }
    }
    if (!Object.keys(changes).length) throw new LearningInputError('Nothing to save.');
    const updated = await lessons(ctx).update(lesson.id, changes);
    await kit.writeAudit(ctx, { action: published ? 'lesson.publish' : 'lesson.edit', courseId: course.id, targetId: lesson.id });
    if (published && course.status === 'published') {
      const learners = await members(ctx).find({ courseId: course.id, status: 'active', role: 'learner' }, { limit: 2000 });
      for (const learner of learners) await kit.notify(ctx, learner.userId, { kind: 'lesson', title: `New lesson in ${course.title}: ${updated!.title}`, link: `/learning/courses/${course.id}` });
    }
    res.json({ lesson: lessonOut(updated!) });
  }));

  router.delete('/courses/:id/lessons/:lessonId', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('materials.manage')) throw deny();
    const lesson = await lessons(ctx).get(String(req.params.lessonId));
    if (!lesson || lesson.courseId !== course.id || lesson.status === 'deleted') throw new LearningHttpError(404, 'lesson-not-found', 'This lesson was not found.');
    await lessons(ctx).update(lesson.id, { status: 'deleted' });
    // Its files move to the course's general files (nothing is lost by deleting a lesson).
    await materials(ctx).updateMany({ lessonId: lesson.id }, { lessonId: null });
    await kit.writeAudit(ctx, { action: 'lesson.delete', courseId: course.id, targetId: lesson.id });
    res.json({ deleted: true });
  }));

  // ----- files: upload (through the server, checked, then to the private bucket) -----
  router.post('/courses/:id/materials', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('materials.manage')) throw deny();
    const r2 = filesReady();
    const { name: fileName, extension } = safeFileName(req.query.fileName);
    if (!TYPES[extension]) { req.resume(); throw new LearningInputError(`This kind of file can't be uploaded. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}.`); }
    const isVideo = TYPES[extension].kind === 'video';
    const limit = isVideo ? LIMITS.video : LIMITS.file;
    const declared = Number(req.get('content-length') || 0);
    if (declared > limit) { req.resume(); throw new LearningHttpError(413, 'too-large', `This file is too big. ${isVideo ? 'Videos' : 'Files'} can be up to ${limit / MB} MB.`); }
    const lessonId = typeof req.query.lessonId === 'string' && req.query.lessonId ? req.query.lessonId : null;
    if (lessonId) { const lesson = await lessons(ctx).get(lessonId); if (!lesson || lesson.courseId !== course.id || lesson.status === 'deleted') { req.resume(); throw new LearningHttpError(404, 'lesson-not-found', 'That lesson was not found.'); } }
    const title = cleanText(typeof req.query.title === 'string' ? req.query.title : undefined, 150) || fileName;
    const downloadable = req.query.downloadable !== 'false';

    const received = await receiveFile(req, fileName, limit, isVideo ? 'Videos' : 'Files');
    const tmp = received.tmp;
    const written = { size: received.size };
    try {
      const type = received.type;
      const id = newId('mat').toLowerCase();
      const fileKey = `courses/${course.id}/materials/${id}/${crypto.randomUUID()}.${type.extension}`;
      try { await r2.putFile(fileKey, tmp, written.size, type.mime); }
      catch (error) {
        console.error('[Learning] upload to file storage failed', JSON.stringify({ requestId: ctx.requestId, courseId: course.id, status: error instanceof FileStorageError ? error.status : 'error' }));
        throw new LearningHttpError(503, 'files-unavailable', 'The file couldn\'t be saved right now. Please try again in a minute.');
      }
      const now = Date.now();
      const material: Material = { id, courseId: course.id, lessonId, title, titleLower: title.toLowerCase(), kind: type.kind, fileKey, fileName, mimeType: type.mime, size: written.size, downloadable, status: 'ready', uploadedBy: ctx.user.id, createdAt: now, updatedAt: now };
      try { await materials(ctx).insert(material); }
      catch (error) { await r2.remove(fileKey).catch(() => {}); throw error; } // never leave a file nobody can reach
      await kit.writeAudit(ctx, { action: 'material.upload', courseId: course.id, targetId: id, details: `${type.kind}, ${Math.round(written.size / 1024)} KB` });
      res.status(201).json({ material: materialOut(material, new Set(), true) });
    } finally { fs.rm(tmp, { force: true }, () => {}); }
  }));

  router.patch('/courses/:id/materials/:materialId', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('materials.manage')) throw deny();
    const material = await materials(ctx).get(String(req.params.materialId));
    if (!material || material.courseId !== course.id || material.status !== 'ready') throw new LearningHttpError(404, 'material-not-found', 'This file was not found.');
    const changes: Partial<Material> = {};
    const title = cleanText(req.body?.title, 150);
    if (title !== null) { if (!title) throw new LearningInputError('Give the file a title.'); changes.title = title; changes.titleLower = title.toLowerCase(); }
    if (req.body?.downloadable !== undefined) { if (typeof req.body.downloadable !== 'boolean') throw new LearningInputError('Download allowed must be yes or no.'); changes.downloadable = req.body.downloadable; }
    if (req.body?.lessonId !== undefined) {
      if (req.body.lessonId === null) changes.lessonId = null;
      else { const lesson = await lessons(ctx).get(String(req.body.lessonId)); if (!lesson || lesson.courseId !== course.id || lesson.status === 'deleted') throw new LearningHttpError(404, 'lesson-not-found', 'That lesson was not found.'); changes.lessonId = lesson.id; }
    }
    if (!Object.keys(changes).length) throw new LearningInputError('Nothing to save.');
    const updated = await materials(ctx).update(material.id, changes);
    res.json({ material: materialOut(updated!, await savedSet(ctx, course.id), true) });
  }));

  router.delete('/courses/:id/materials/:materialId', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('materials.manage')) throw deny();
    const material = await materials(ctx).get(String(req.params.materialId));
    if (!material || material.courseId !== course.id || material.status !== 'ready') throw new LearningHttpError(404, 'material-not-found', 'This file was not found.');
    await materials(ctx).update(material.id, { status: 'deleted' });
    await kit.files.r2?.remove(material.fileKey).catch(error => console.warn('[Learning] could not remove a deleted file from storage', JSON.stringify({ requestId: ctx.requestId, materialId: material.id, status: error instanceof FileStorageError ? error.status : 'error' })));
    await kit.writeAudit(ctx, { action: 'material.delete', courseId: course.id, targetId: material.id });
    res.json({ deleted: true });
  }));

  // ----- view / download: a signed link for 5 minutes, after the permission check -----
  router.get('/courses/:id/materials/:materialId/link', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    if (!may('materials.view')) throw new LearningHttpError(404, 'material-not-found', 'This file was not found.');
    const material = await materials(ctx).get(String(req.params.materialId));
    if (!material || material.courseId !== course.id || material.status !== 'ready') throw new LearningHttpError(404, 'material-not-found', 'This file was not found.');
    if (material.lessonId) {
      const lesson = await lessons(ctx).get(material.lessonId);
      if (lesson && lesson.status !== 'published' && !may('materials.manage')) throw new LearningHttpError(404, 'material-not-found', 'This file was not found.');
    }
    const download = req.query.mode === 'download';
    if (download && !material.downloadable && !may('materials.manage')) throw new LearningHttpError(403, 'download-off', 'The instructor turned off downloads for this file. You can still view it.');
    const r2 = filesReady();
    const url = await r2.signedUrl(material.fileKey, { seconds: 300, filename: material.fileName, inline: !download, contentType: material.mimeType });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ url, expiresInSeconds: 300 });
  }));

  // ----- search and bookmarks -----
  router.get('/courses/:id/materials', kit.route(async (req, res, ctx) => {
    const { course, may } = await access(ctx, String(req.params.id));
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60).toLowerCase() : '';
    const team = may('materials.manage');
    const found = await materials(ctx).find({ courseId: course.id, status: 'ready' }, { sort: { field: 'createdAt', direction: -1 }, limit: 200, ...(q ? { contains: { field: 'titleLower', text: q } } : {}) });
    const hidden = new Set(team ? [] : (await lessons(ctx).find({ courseId: course.id }, { limit: 500 })).filter(lesson => lesson.status !== 'published').map(lesson => lesson.id));
    const saved = await savedSet(ctx, course.id);
    res.json({ materials: found.filter(item => !item.lessonId || !hidden.has(item.lessonId)).map(item => materialOut(item, saved, team)) });
  }));

  router.post('/courses/:id/materials/:materialId/bookmark', kit.route(async (req, res, ctx) => {
    const { course } = await access(ctx, String(req.params.id));
    const material = await materials(ctx).get(String(req.params.materialId));
    if (!material || material.courseId !== course.id || material.status !== 'ready') throw new LearningHttpError(404, 'material-not-found', 'This file was not found.');
    const id = `${ctx.user.id}:${material.id}`;
    const now = Date.now();
    if (req.body?.saved === false) await bookmarks(ctx).remove(id);
    else { try { await bookmarks(ctx).insert({ id, userId: ctx.user.id, materialId: material.id, courseId: course.id, createdAt: now, updatedAt: now }); } catch (error) { if (!(error instanceof LearningConflictError)) throw error; /* already saved */ } }
    res.json({ bookmarked: req.body?.saved !== false });
  }));

  /** Everything this person can open across their courses: newest files and their saved ones. */
  async function recentFor(ctx: LearningCtx, courseIds: string[]) {
    const recent: ReturnType<typeof materialOut>[] = [];
    const saved = await savedSet(ctx);
    for (const courseId of courseIds.slice(0, 50)) {
      let allowed;
      try { allowed = await access(ctx, courseId); } catch { continue; }
      const team = allowed.may('materials.manage');
      const hidden = new Set(team ? [] : (await lessons(ctx).find({ courseId }, { limit: 500 })).filter(lesson => lesson.status !== 'published').map(lesson => lesson.id));
      for (const item of await materials(ctx).find({ courseId, status: 'ready' }, { sort: { field: 'createdAt', direction: -1 }, limit: 10 })) {
        if (!item.lessonId || !hidden.has(item.lessonId)) recent.push({ ...materialOut(item, saved, team), courseTitle: allowed.course.title } as ReturnType<typeof materialOut>);
      }
    }
    recent.sort((a, b) => b.createdAt - a.createdAt);
    return { recent: recent.slice(0, 8), saved: recent.filter(item => item.bookmarked) };
  }

  router.get('/bookmarks', kit.route(async (_req, res, ctx) => {
    const marks = await bookmarks(ctx).find({ userId: ctx.user.id }, { sort: { field: 'createdAt', direction: -1 }, limit: 200 });
    const out = [];
    for (const mark of marks) {
      let allowed;
      try { allowed = await access(ctx, mark.courseId); } catch { continue; } // left the course: not shown
      const material = await materials(ctx).get(mark.materialId);
      if (material?.status === 'ready') out.push({ ...materialOut(material, new Set([material.id]), allowed.may('materials.manage')), courseTitle: allowed.course.title });
    }
    res.json({ bookmarks: out });
  }));

  return { recentFor };
}
