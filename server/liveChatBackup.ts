import type { DocumentData } from 'firebase-admin/firestore';
import { LearningConflictError, createStoreFactory, type LearnDoc, type StorageInfo } from './learning/store.js';
import type { LiveComment } from './liveChat.js';

/**
 * Live chat backup (MongoDB on the Echat server).
 *
 * The live chat normally reads a live (its host, whether it is on, the chat rules, bans and timeouts) from
 * Firestore. When Firestore refuses to read (the free daily reads are used up) or this server has just
 * restarted, the chat carries on from this copy instead of answering "Live chat is temporarily unavailable".
 * Comments are copied here as they are sent, so the chat is never empty after a restart either.
 *
 * Only what the chat needs is kept (no private profile data), and old lives are forgotten after 3 days.
 */
export interface SavedLive {
  /** hostId, isActive and the chat rules (room) of the live. */
  data: DocumentData;
  /** People who may not comment (the host's blocks, both ways) and timeouts, when they were known. */
  blocked?: string[];
  timeouts?: [string, number][];
  modReady?: boolean;
  savedAt: number;
}

export interface LiveChatBackup {
  saveLive(streamId: string, live: SavedLive): Promise<void>;
  loadLive(streamId: string): Promise<SavedLive | null>;
  saveComment(streamId: string, comment: LiveComment): Promise<void>;
  loadComments(streamId: string, limit: number): Promise<LiveComment[]>;
}

interface LiveDoc extends LearnDoc { live: SavedLive; expiresAt: Date }
interface CommentDoc extends LearnDoc { streamId: string; at: number; comment: LiveComment; expiresAt: Date }

const KEEP_DAYS = 3;
const ROOM_FIELDS = ['blockedWords', 'cohosts', 'modPerms', 'subscribersOnly', 'emojiOnly', 'slowMode'] as const;

/** Only the parts of the live the chat uses. */
export function chatPartOf(data: DocumentData): DocumentData {
  const room = data.room && typeof data.room === 'object' ? data.room as Record<string, unknown> : {};
  const keptRoom: Record<string, unknown> = {};
  for (const key of ROOM_FIELDS) if (room[key] !== undefined) keptRoom[key] = room[key];
  return { hostId: String(data.hostId || ''), isActive: data.isActive === true, room: keptRoom };
}

const store = createStoreFactory({
  liveChatLives: [{ key: { expiresAt: 1 }, expireAfterSeconds: 0 }],
  liveChatComments: [{ key: { streamId: 1, at: -1 } }, { key: { expiresAt: 1 }, expireAfterSeconds: 0 }]
}, 'echat_', 'livechat');

export function createLiveChatBackup(storage: () => StorageInfo): LiveChatBackup {
  const lives = () => store(storage()).collection<LiveDoc>('liveChatLives');
  const comments = () => store(storage()).collection<CommentDoc>('liveChatComments');
  const expires = () => new Date(Date.now() + KEEP_DAYS * 86_400_000);
  return {
    async saveLive(streamId, live) {
      const now = Date.now();
      const changes = { live, expiresAt: expires() };
      if (await lives().update(streamId, changes)) return;
      try { await lives().insert({ id: streamId, createdAt: now, updatedAt: now, ...changes }); }
      catch (error) { if (error instanceof LearningConflictError) await lives().update(streamId, changes); else throw error; }
    },
    async loadLive(streamId) {
      const doc = await lives().get(streamId);
      return doc?.live || null;
    },
    async saveComment(streamId, comment) {
      const now = Date.now();
      try { await comments().insert({ id: `${streamId}_${comment.id}`, streamId, at: Number(comment.createdAt) || now, comment, createdAt: now, updatedAt: now, expiresAt: expires() }); }
      catch (error) { if (!(error instanceof LearningConflictError)) throw error; } // already kept
    },
    async loadComments(streamId, limit) {
      const docs = await comments().find({ streamId }, { sort: { field: 'at', direction: -1 }, limit });
      return docs.map(doc => doc.comment);
    }
  };
}
