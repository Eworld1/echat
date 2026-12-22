import type { CollectionChange, CollectionName, DirectMessageRecord, DirectMessageUpdate, GroupMessageRecord, GroupMessageUpdate, PersistenceDriver, Snapshot } from './persistence.js';
import { COLLECTIONS } from './persistence.js';

/**
 * MongoDB storage (works with the free MongoDB Atlas M0 cluster).
 * One Mongo collection per Echat collection, one document per item, keyed by its id.
 * mongoose is imported lazily so the app still starts when MONGO_URI is not configured.
 */
/**
 * The chat list needs who / when / read / hidden for every message, but the full text of almost none: old voice
 * notes and camera photos are stored inside the text (base64) and made the list slow. The text comes along only
 * for Marketplace cards (the product photo in the list) and old story replies (they are hidden from chats).
 */
const HEAD_PROJECTION = {
  _id: 1, senderId: 1, receiverId: 1, createdAt: 1, readAt: 1, deletedFor: 1, deletedForEveryone: 1,
  text: { $cond: [{ $or: [
    { $regexMatch: { input: { $ifNull: ['$text', ''] }, regex: '^\\[(LISTING|OFFER)\\]' } },
    { $regexMatch: { input: { $toString: '$_id' }, regex: '^msg_' } }
  ] }, '$text', '$$REMOVE'] }
};

export class MongoDriver implements PersistenceDriver {
  readonly name = 'MongoDB';
  private mongoose: typeof import('mongoose') | null = null;

  constructor(private readonly uri: string) {}

  async connect(): Promise<void> {
    const mod = await import('mongoose');
    this.mongoose = (mod.default ?? mod) as typeof import('mongoose');
    await this.mongoose.connect(this.uri, { serverSelectionTimeoutMS: 15000 });
  }

  private col(name: CollectionName) {
    const db = this.mongoose?.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    return db.collection(`echat_${name}`);
  }

  async load(): Promise<Snapshot> {
    const out: Snapshot = {};
    for (const c of COLLECTIONS) {
      const docs = await this.col(c).find({}).toArray();
      out[c] = docs.map(d => {
        const { _id, ...rest } = d as Record<string, unknown>;
        return rest;
      });
    }
    return out;
  }

  async apply(changes: CollectionChange[]): Promise<void> {
    for (const ch of changes) {
      const ops: Record<string, unknown>[] = [
        ...ch.upserts.map(u => ({
          replaceOne: { filter: { _id: u.key }, replacement: u.doc, upsert: true }
        })),
        ...ch.deletes.map(key => ({ deleteOne: { filter: { _id: key } } }))
      ];
      // bulkWrite in slices so one huge batch never exceeds Mongo's limits
      for (let i = 0; i < ops.length; i += 500) {
        await this.col(ch.collection).bulkWrite(ops.slice(i, i + 500) as never, { ordered: false });
      }
    }
  }

  async putFile(name: string, mime: string, data: Buffer): Promise<void> {
    const db = this.mongoose?.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    await db.collection('echat_uploads').replaceOne(
      { _id: name as never },
      { mime, data, size: data.length, createdAt: Date.now() },
      { upsert: true }
    );
  }

  async getFile(name: string): Promise<{ mime: string; data: Buffer } | null> {
    const db = this.mongoose?.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    const doc = await db.collection('echat_uploads').findOne({ _id: name as never });
    if (!doc) return null;
    const raw = (doc as { data?: { buffer?: Uint8Array } | Uint8Array }).data;
    const bytes = raw && 'buffer' in raw && raw.buffer ? raw.buffer : (raw as Uint8Array | undefined);
    if (!bytes) return null;
    // MongoDB's BSON typings allow either a Buffer view or its backing ArrayBuffer.
    // Normalize both forms to a Uint8Array before constructing the Node Buffer.
    return { mime: String((doc as { mime?: string }).mime || 'application/octet-stream'), data: Buffer.from(new Uint8Array(bytes as any)) };
  }

  /** The raw database, for modules that keep their own collections (eChat Learning: learn_*). */
  database() {
    const db = this.mongoose?.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    return db;
  }

  private directMessages() {
    const db = this.mongoose?.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    // This collection is intentionally not part of COLLECTIONS or WriteThroughSync.
    const col = db.collection<DirectMessageRecord>('echat_directMessages');
    // Slow-network pass: opening a chat / the chat list reads only one person's messages, not the whole collection.
    if (!this.dmIndexReady) {
      this.dmIndexReady = true;
      void col.createIndex({ senderId: 1, receiverId: 1, createdAt: -1 }).catch(() => {});
      void col.createIndex({ receiverId: 1, createdAt: -1 }).catch(() => {});
    }
    return col;
  }
  private dmIndexReady = false;

  /** One chat, newest first: up to `limit` messages older than `before` (0 = from the newest). */
  async listDirectMessagesPage(userA: string, userB: string, limit: number, before: number): Promise<DirectMessageRecord[]> {
    const pair = { $or: [{ senderId: userA, receiverId: userB }, { senderId: userB, receiverId: userA }] };
    const filter = before > 0 ? { $and: [pair, { createdAt: { $lt: before } }] } : pair;
    return this.directMessages().find(filter as never).sort({ createdAt: -1 }).limit(limit).toArray();
  }

  async listDirectMessagesForUser(userId: string): Promise<DirectMessageRecord[]> {
    return this.directMessages().find({ $or: [{ senderId: userId }, { receiverId: userId }] }).sort({ createdAt: -1 }).toArray();
  }

  /**
   * The chat list needs who / when / read / hidden for every message, but the full text of almost none: old voice
   * notes and camera photos are stored inside the text (base64) and made the list slow. The text comes along only
   * for Marketplace cards (the product photo in the list) and old story replies (they are hidden from chats).
   */
  async listDirectMessageHeadsForUser(userId: string): Promise<DirectMessageRecord[]> {
    return this.directMessages().aggregate([
      { $match: { $or: [{ senderId: userId }, { receiverId: userId }] } },
      { $sort: { createdAt: -1 } },
      { $project: HEAD_PROJECTION }
    ]).toArray() as unknown as DirectMessageRecord[];
  }
  async listUnreadDirectHeadsFor(userId: string): Promise<DirectMessageRecord[]> {
    return this.directMessages().aggregate([
      { $match: { receiverId: userId, readAt: null } },
      { $project: HEAD_PROJECTION }
    ]).toArray() as unknown as DirectMessageRecord[];
  }
  async getDirectMessagesByIds(ids: string[]): Promise<DirectMessageRecord[]> {
    if (!ids.length) return [];
    return this.directMessages().find({ _id: { $in: ids } } as never).toArray();
  }

  async listDirectMessagesBetween(userA: string, userB: string): Promise<DirectMessageRecord[]> {
    return this.directMessages().find({ $or: [{ senderId: userA, receiverId: userB }, { senderId: userB, receiverId: userA }] }).sort({ createdAt: 1 }).toArray();
  }

  async insertDirectMessage(message: DirectMessageRecord): Promise<void> {
    await this.directMessages().insertOne(message as never);
  }

  async markDirectMessagesRead(senderId: string, receiverId: string, readAt: number): Promise<void> {
    await this.directMessages().updateMany({ senderId, receiverId, readAt: null }, { $set: { readAt } });
  }

  private expiryIndexReady = false;
  async deleteExpiredDirectMessages(now: number): Promise<{ _id: string; senderId: string; receiverId: string }[]> {
    // Small index so the once-a-minute check only reads messages that can disappear.
    if (!this.expiryIndexReady) { this.expiryIndexReady = true; await this.directMessages().createIndex({ expiresAt: 1 }, { sparse: true }).catch(() => {}); }
    const gone = await this.directMessages().find({ expiresAt: { $lte: now } } as never, { projection: { _id: 1, senderId: 1, receiverId: 1 } }).limit(5000).toArray() as unknown as { _id: string; senderId: string; receiverId: string }[];
    if (gone.length) await this.directMessages().deleteMany({ _id: { $in: gone.map(m => m._id) } } as never);
    return gone;
  }

  async getDirectMessage(id: string): Promise<DirectMessageRecord | null> {
    return this.directMessages().findOne({ _id: id } as never);
  }

  async updateDirectMessage(id: string, update: DirectMessageUpdate): Promise<void> {
    const ops: Record<string, unknown> = {};
    if (update.set && Object.keys(update.set).length) ops.$set = update.set;
    if (update.unset?.length) ops.$unset = Object.fromEntries(update.unset.map(key => [key, '']));
    if (update.addDeletedFor) ops.$addToSet = { deletedFor: update.addDeletedFor };
    if (Object.keys(ops).length) await this.directMessages().updateOne({ _id: id } as never, ops as never);
  }

  private groupIndexReady = false;
  private groupMessages() {
    const db = this.mongoose?.connection.db;
    if (!db) throw new Error('MongoDB is not connected');
    const col = db.collection<GroupMessageRecord>('echat_groupMessages');
    if (!this.groupIndexReady) { this.groupIndexReady = true; void col.createIndex({ groupId: 1, createdAt: -1 }).catch(() => {}); }
    return col;
  }

  async listGroupMessages(groupId: string, since: number, limit: number, before = 0): Promise<GroupMessageRecord[]> {
    const createdAt = before > 0 ? { $gt: since, $lt: before } : { $gt: since };
    const newestFirst = await this.groupMessages().find({ groupId, createdAt }).sort({ createdAt: -1 }).limit(limit).toArray();
    return newestFirst.reverse();
  }

  async insertGroupMessage(message: GroupMessageRecord): Promise<void> {
    await this.groupMessages().insertOne(message as never);
  }

  async getGroupMessage(id: string): Promise<GroupMessageRecord | null> {
    return this.groupMessages().findOne({ _id: id } as never);
  }

  async updateGroupMessage(id: string, update: GroupMessageUpdate): Promise<void> {
    const ops: Record<string, unknown> = {};
    if (update.set && Object.keys(update.set).length) ops.$set = update.set;
    if (update.unset?.length) ops.$unset = Object.fromEntries(update.unset.map(key => [key, '']));
    if (update.addDeletedFor) ops.$addToSet = { deletedFor: update.addDeletedFor };
    if (Object.keys(ops).length) await this.groupMessages().updateOne({ _id: id } as never, ops as never);
  }

  async countGroupUnread(groupId: string, since: number, userId: string): Promise<number> {
    return this.groupMessages().countDocuments({ groupId, createdAt: { $gt: since }, senderId: { $ne: userId }, system: { $exists: false }, deletedForEveryone: { $ne: true }, deletedFor: { $ne: userId } } as never);
  }

  async deleteGroupMessages(groupId: string): Promise<void> {
    await this.groupMessages().deleteMany({ groupId });
  }

  async close(): Promise<void> {
    await this.mongoose?.disconnect();
  }
}
