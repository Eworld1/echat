import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from 'mongodb';

/**
 * Echat Learning storage: its own collections, separate from the rest of Echat.
 * - Production: MongoDB collections named learn_<name>, read and written directly (never loaded into the
 *   server's memory with the rest of Echat), with indexes.
 * - Development / tests without MONGO_URI: the same API on JSON files in data/learning/.
 * - MongoDB configured but down: every call fails (LearningStorageError), so nothing is saved somewhere
 *   it would be lost.
 * Filters are simple "field equals value" objects, so both kinds behave the same.
 */
export interface LearnDoc { id: string; createdAt: number; updatedAt: number }
export type Filter = Record<string, string | number | boolean | null>;
/** Number range on one field: gt / lt are exclusive ("newer than", "older than"). */
export interface Range { field: string; gt?: number; lt?: number }
export interface FindOptions { sort?: { field: string; direction: 1 | -1 }; limit?: number; /** Case-insensitive "contains" on one text field (search). */ contains?: { field: string; text: string }; range?: Range }

export interface LearnCollection<T extends LearnDoc> {
  get(id: string): Promise<T | null>;
  findOne(filter: Filter): Promise<T | null>;
  find(filter: Filter, options?: FindOptions): Promise<T[]>;
  count(filter: Filter, range?: Range): Promise<number>;
  /** Fails with LearningConflictError when the id already exists. */
  insert(doc: T): Promise<T>;
  update(id: string, changes: Partial<Omit<T, 'id' | 'createdAt'>>): Promise<T | null>;
  updateMany(filter: Filter, changes: Partial<Omit<T, 'id' | 'createdAt'>>): Promise<number>;
  /** Delete one record for good (bookmarks); true when something was deleted. */
  remove(id: string): Promise<boolean>;
}

export class LearningStorageError extends Error {}
export class LearningConflictError extends Error {}

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

/** Collections and their indexes (MongoDB). Every collection is also looked up by id. */
/** One MongoDB index. expireAfterSeconds makes a TTL index (the field must hold a Date). */
export interface IndexSpec { key: Record<string, 1 | -1>; unique?: boolean; expireAfterSeconds?: number }
export const LEARNING_COLLECTIONS: Record<string, IndexSpec[]> = {
  profiles: [],
  courses: [{ key: { status: 1, listed: 1, publishedAt: -1 } }, { key: { status: 1, category: 1, publishedAt: -1 } }, { key: { ownerId: 1 } }, { key: { inviteCodeHash: 1 } }],
  course_members: [{ key: { userId: 1, status: 1 } }, { key: { courseId: 1, status: 1, role: 1 } }],
  lessons: [{ key: { courseId: 1, order: 1 } }],
  materials: [{ key: { courseId: 1, status: 1, createdAt: -1 } }, { key: { lessonId: 1 } }],
  bookmarks: [{ key: { userId: 1, createdAt: -1 } }, { key: { userId: 1, courseId: 1 } }],
  assignments: [{ key: { courseId: 1, status: 1, dueAt: 1 } }],
  submissions: [{ key: { assignmentId: 1, status: 1 } }, { key: { userId: 1, courseId: 1 } }],
  grades: [{ key: { courseId: 1, userId: 1 } }, { key: { targetId: 1 } }],
  quizzes: [{ key: { courseId: 1, status: 1 } }],
  quiz_questions: [{ key: { quizId: 1, order: 1 } }],
  lesson_progress: [{ key: { courseId: 1, userId: 1 } }],
  classes: [{ key: { courseId: 1, status: 1, startsAt: 1 } }],
  class_attendance: [{ key: { classId: 1 } }, { key: { userId: 1, courseId: 1 } }],
  quiz_attempts: [{ key: { quizId: 1, userId: 1 } }, { key: { userId: 1, courseId: 1 } }],
  audit: [{ key: { at: -1 } }, { key: { actorId: 1, at: -1 } }, { key: { courseId: 1, at: -1 } }],
  notifications: [{ key: { userId: 1, createdAt: -1 } }, { key: { userId: 1, read: 1 } }]
};

const mongoRange = (range: Range) => ({ [range.field]: { ...(range.gt !== undefined ? { $gt: range.gt } : {}), ...(range.lt !== undefined ? { $lt: range.lt } : {}) } });
const inRange = (item: unknown, range?: Range) => {
  if (!range) return true;
  const value = Number((item as Record<string, unknown>)[range.field]);
  return (range.gt === undefined || value > range.gt) && (range.lt === undefined || value < range.lt);
};

class MongoCollection<T extends LearnDoc> implements LearnCollection<T> {
  constructor(private readonly db: () => Db, private readonly name: string, private readonly ready: () => Promise<void>) {}
  private async col() {
    await this.ready();
    return this.db().collection(this.name);
  }
  private out(doc: Record<string, unknown> | null): T | null {
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return { ...rest, id: String(_id) } as unknown as T;
  }
  async get(id: string) { return this.out(await (await this.col()).findOne({ _id: id as never })); }
  async findOne(filter: Filter) { return this.out(await (await this.col()).findOne(filter)); }
  async find(filter: Filter, options: FindOptions = {}) {
    const query: Record<string, unknown> = { ...filter };
    if (options.contains?.text) query[options.contains.field] = { $regex: options.contains.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    if (options.range) Object.assign(query, mongoRange(options.range));
    let cursor = (await this.col()).find(query);
    if (options.sort) cursor = cursor.sort({ [options.sort.field]: options.sort.direction });
    if (options.limit) cursor = cursor.limit(options.limit);
    return (await cursor.toArray()).map(doc => this.out(doc)!) as T[];
  }
  async count(filter: Filter, range?: Range) { return (await this.col()).countDocuments(range ? { ...filter, ...mongoRange(range) } : filter); }
  async insert(doc: T) {
    const { id, ...rest } = doc;
    try { await (await this.col()).insertOne({ _id: id as never, ...rest }); }
    catch (error) { if ((error as { code?: number }).code === 11000) throw new LearningConflictError('already exists'); throw error; }
    return doc;
  }
  async update(id: string, changes: Partial<Omit<T, 'id' | 'createdAt'>>) {
    const result = await (await this.col()).findOneAndUpdate({ _id: id as never }, { $set: { ...changes, updatedAt: Date.now() } }, { returnDocument: 'after' });
    return this.out(result as Record<string, unknown> | null);
  }
  async updateMany(filter: Filter, changes: Partial<Omit<T, 'id' | 'createdAt'>>) {
    return (await (await this.col()).updateMany(filter, { $set: { ...changes, updatedAt: Date.now() } })).modifiedCount;
  }
  async remove(id: string) { return (await (await this.col()).deleteOne({ _id: id as never })).deletedCount > 0; }
}

class FileCollection<T extends LearnDoc> implements LearnCollection<T> {
  private items: Map<string, T>;
  constructor(private readonly file: string) {
    let list: T[] = [];
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new */ }
    this.items = new Map(list.map(item => [item.id, item]));
  }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify([...this.items.values()]));
    fs.renameSync(tmp, this.file);
  }
  private matches(item: T, filter: Filter) { return Object.entries(filter).every(([key, value]) => (item as unknown as Record<string, unknown>)[key] === value); }
  private copy(item: T | undefined | null) { return item ? structuredClone(item) : null; }
  async get(id: string) { return this.copy(this.items.get(id)); }
  async findOne(filter: Filter) { return this.copy([...this.items.values()].find(item => this.matches(item, filter))); }
  async find(filter: Filter, options: FindOptions = {}) {
    const needle = options.contains?.text?.toLowerCase() || '';
    let list = [...this.items.values()].filter(item => this.matches(item, filter) && inRange(item, options.range) && (!needle || String((item as unknown as Record<string, unknown>)[options.contains!.field] || '').toLowerCase().includes(needle)));
    if (options.sort) { const { field, direction } = options.sort; list.sort((a, b) => { const x = (a as unknown as Record<string, number>)[field]; const y = (b as unknown as Record<string, number>)[field]; return (x > y ? 1 : x < y ? -1 : 0) * direction; }); }
    if (options.limit) list = list.slice(0, options.limit);
    return list.map(item => structuredClone(item));
  }
  async count(filter: Filter, range?: Range) { return [...this.items.values()].filter(item => this.matches(item, filter) && inRange(item, range)).length; }
  async insert(doc: T) {
    if (this.items.has(doc.id)) throw new LearningConflictError('already exists');
    this.items.set(doc.id, structuredClone(doc)); this.save(); return doc;
  }
  async update(id: string, changes: Partial<Omit<T, 'id' | 'createdAt'>>) {
    const item = this.items.get(id);
    if (!item) return null;
    const next = { ...item, ...changes, updatedAt: Date.now() } as T;
    this.items.set(id, next); this.save(); return structuredClone(next);
  }
  async updateMany(filter: Filter, changes: Partial<Omit<T, 'id' | 'createdAt'>>) {
    let changed = 0;
    for (const [id, item] of this.items) if (this.matches(item, filter)) { this.items.set(id, { ...item, ...changes, updatedAt: Date.now() } as T); changed += 1; }
    if (changed) this.save();
    return changed;
  }
  async remove(id: string) { const had = this.items.delete(id); if (had) this.save(); return had; }
}

const unavailable = new Proxy({}, { get: () => () => Promise.reject(new LearningStorageError('Learning storage is unavailable')) }) as LearnCollection<LearnDoc>;

export type StorageInfo = { mode: 'mongodb'; database: () => Db } | { mode: 'local-file'; dataDir: string } | { mode: 'unavailable' };
export interface LearningStore {
  mode: StorageInfo['mode'];
  collection<T extends LearnDoc>(name: keyof typeof LEARNING_COLLECTIONS): LearnCollection<T>;
}
/** The same store for another module (Echat Channels): its own collections, name prefix and folder. */
export interface ModuleStore<Name extends string> {
  mode: StorageInfo['mode'];
  collection<T extends LearnDoc>(name: Name): LearnCollection<T>;
}

/** The store for the current storage state (asked again on every request: MongoDB may connect later). */
// One copy per file for the whole server, so every part of Learning sees the same data.
const fileCollections = new Map<string, FileCollection<LearnDoc>>();

export function createStoreFactory(): (info: StorageInfo) => LearningStore;
export function createStoreFactory<Name extends string>(collections: Record<Name, IndexSpec[]>, prefix: string, folder: string): (info: StorageInfo) => ModuleStore<Name>;
export function createStoreFactory(collections: Record<string, IndexSpec[]> = LEARNING_COLLECTIONS, prefix = 'learn_', folder = 'learning') {
  let indexes: Promise<void> | null = null;
  return (info: StorageInfo): ModuleStore<string> => ({
    mode: info.mode,
    collection<T extends LearnDoc>(name: string): LearnCollection<T> {
      if (info.mode === 'unavailable') return unavailable as unknown as LearnCollection<T>;
      if (info.mode === 'local-file') {
        const file = path.join(info.dataDir, folder, `${String(name)}.json`);
        if (!fileCollections.has(file)) fileCollections.set(file, new FileCollection(file));
        return fileCollections.get(file) as unknown as LearnCollection<T>;
      }
      const ready = () => {
        indexes ||= Promise.all(Object.entries(collections).flatMap(([collection, list]) =>
          list.map(index => info.database().collection(`${prefix}${collection}`).createIndex(index.key, index.expireAfterSeconds === undefined ? { unique: Boolean(index.unique) } : { unique: Boolean(index.unique), expireAfterSeconds: index.expireAfterSeconds }))
        )).then(() => undefined).catch(error => { indexes = null; throw new LearningStorageError(`could not prepare ${folder} collections: ${(error as Error).message}`); });
        return indexes;
      };
      return new MongoCollection<T>(info.database, `${prefix}${String(name)}`, ready);
    }
  });
}
