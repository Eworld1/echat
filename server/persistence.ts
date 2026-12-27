import type { StoredContact, StoredLocation, StoredPoll } from './chatCards.js';
import type { StoredEvent } from './chatEvents.js';
/**
 * Write-through persistence.
 *
 * The app keeps its working data in memory (fast, synchronous routes). This module mirrors every
 * change to a durable store (MongoDB) in the background, and loads it back on startup, so data
 * survives restarts and redeploys even on hosts with a disposable disk (e.g. Render free plan).
 */
export type CollectionName =
  | 'users' | 'posts' | 'stories' | 'messages' | 'notifications'
  | 'pages' | 'groups' | 'events' | 'jobs' | 'passwordResetTokens' | 'auditLogs' | 'siteConfig' | 'liveRequests' | 'verificationRequests' | 'placeTrash' | 'placeReports' | 'user_settings' | 'callLogs' | 'chatGroups';

export const COLLECTIONS: CollectionName[] = [
  'users', 'posts', 'stories', 'messages', 'notifications',
  'pages', 'groups', 'events', 'jobs', 'passwordResetTokens', 'auditLogs', 'siteConfig', 'liveRequests', 'verificationRequests', 'placeTrash', 'placeReports', 'user_settings', 'callLogs', 'chatGroups'
];

export type Snapshot = Partial<Record<CollectionName, Record<string, unknown>[]>>;

export interface CollectionChange {
  collection: CollectionName;
  upserts: { key: string; doc: Record<string, unknown> }[];
  deletes: string[];
}

export interface PersistenceDriver {
  readonly name: string;
  /** Everything currently stored (empty object when the store is new). */
  load(): Promise<Snapshot>;
  /** Apply a batch of changes atomically per collection. */
  apply(changes: CollectionChange[]): Promise<void>;
  /** Optional: durable storage for uploaded files (photos, videos, voice notes). */
  putFile?(name: string, mime: string, data: Buffer): Promise<void>;
  getFile?(name: string): Promise<{ mime: string; data: Buffer } | null>;
  /** Isolated direct-message storage; deliberately excluded from snapshot sync. */
  listDirectMessagesForUser?(userId: string): Promise<DirectMessageRecord[]>;
  /** Light copies of all my messages (no message bodies, except market cards / old story replies) for the chat list. */
  listDirectMessageHeadsForUser?(userId: string): Promise<DirectMessageRecord[]>;
  /** Light copies of the messages sent to me that are not read yet (unread counts, Read all). */
  listUnreadDirectHeadsFor?(userId: string): Promise<DirectMessageRecord[]>;
  getDirectMessagesByIds?(ids: string[]): Promise<DirectMessageRecord[]>;
  listDirectMessagesBetween?(userA: string, userB: string): Promise<DirectMessageRecord[]>;
  listDirectMessagesPage?(userA: string, userB: string, limit: number, before: number): Promise<DirectMessageRecord[]>;
  insertDirectMessage?(message: DirectMessageRecord): Promise<void>;
  markDirectMessagesRead?(senderId: string, receiverId: string, readAt: number): Promise<void>;
  getDirectMessage?(id: string): Promise<DirectMessageRecord | null>;
  deleteExpiredDirectMessages?(now: number): Promise<{ _id: string; senderId: string; receiverId: string }[]>;
  updateDirectMessage?(id: string, update: DirectMessageUpdate): Promise<void>;
  /** Group chat messages: their own store, also outside snapshot sync. */
  listGroupMessages?(groupId: string, since: number, limit: number, before?: number): Promise<GroupMessageRecord[]>;
  insertGroupMessage?(message: GroupMessageRecord): Promise<void>;
  getGroupMessage?(id: string): Promise<GroupMessageRecord | null>;
  updateGroupMessage?(id: string, update: GroupMessageUpdate): Promise<void>;
  countGroupUnread?(groupId: string, since: number, userId: string): Promise<number>;
  deleteGroupMessages?(groupId: string): Promise<void>;
  close?(): Promise<void>;
}

export interface DirectMessageRecord {
  _id: string;
  senderId: string;
  receiverId: string;
  text: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio' | 'file';
  audioDuration?: number;
  /** caption / duration / width / height: optional, from the new media sender (server/chatAttachments.ts). */
  attachments?: { url: string; name: string; mimeType: string; size: number; caption?: string; duration?: number; width?: number; height?: number }[];
  createdAt: number;
  readAt: number | null;
  /** Set when the sender edits the text (within 15 minutes). */
  editedAt?: number;
  /** "Delete for everyone": content is wiped, both people see "This message was deleted". */
  deletedForEveryone?: boolean;
  deletedAt?: number;
  /** "Delete for me": hidden only for these user ids. */
  deletedFor?: string[];
  /** Swipe-to-reply: a small snapshot of the quoted message. */
  replyTo?: { id: string; senderId: string; senderName: string; preview: string };
  /** Sent by the E-Chat Assistant (not typed by the admin): the app labels it "Auto reply by E-Chat Assistant". */
  autoReply?: boolean;
  /** Disappearing messages: the message is deleted for both people at this time. */
  expiresAt?: number;
  /** View once (Advanced Security): a photo or voice note the receiver can open one time. */
  viewOnce?: 'photo' | 'voice';
  /** When the receiver opened it (then the photo / voice note is removed). */
  viewedAt?: number;
  /** Reactions: person id -> emoji (one each, like WhatsApp). */
  reactions?: Record<string, string>;
  /** Sent with Forward (shows "Forwarded"). */
  forwarded?: boolean;
  /** Forwarded into my own "Message yourself" chat: who wrote the original (looked up by the server, never sent by the app). */
  forwardedFrom?: { name: string };
  /** Echat Chat: a shared place or live location (server/chatCards.ts). */
  location?: StoredLocation;
  /** Echat Chat: a poll, with its votes (server/chatCards.ts). */
  poll?: StoredPoll;
  /** Echat Chat: a shared contact (server/chatCards.ts). */
  contact?: StoredContact;
  /** Echat Chat: an event with its answers (server/chatEvents.ts). */
  event?: StoredEvent;
}

/** One message in a group chat. System lines ("Ama added Musa") have `system` and no sender text to edit. */
export interface GroupMessageRecord {
  _id: string;
  groupId: string;
  senderId: string;
  text: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio' | 'file';
  audioDuration?: number;
  /** caption / duration / width / height: optional, from the new media sender (server/chatAttachments.ts). */
  attachments?: { url: string; name: string; mimeType: string; size: number; caption?: string; duration?: number; width?: number; height?: number }[];
  createdAt: number;
  editedAt?: number;
  deletedForEveryone?: boolean;
  deletedAt?: number;
  /** A group admin deleted someone else's message. */
  deletedByAdmin?: boolean;
  deletedFor?: string[];
  replyTo?: { id: string; senderId: string; senderName: string; preview: string };
  reactions?: Record<string, string>;
  forwarded?: boolean;
  location?: StoredLocation;
  poll?: StoredPoll;
  contact?: StoredContact;
  event?: StoredEvent;
  system?: { kind: 'created' | 'added' | 'removed' | 'left' | 'renamed' | 'description' | 'photo' | 'admin' | 'settings'; actorId: string; targetIds?: string[]; detail?: string };
}

export interface GroupMessageUpdate {
  set?: Partial<GroupMessageRecord>;
  unset?: (keyof GroupMessageRecord)[];
  addDeletedFor?: string;
}

export interface DirectMessageUpdate {
  set?: Partial<DirectMessageRecord>;
  unset?: (keyof DirectMessageRecord)[];
  addDeletedFor?: string;
}

export function keyOf(collection: CollectionName, item: Record<string, unknown>): string {
  const k = collection === 'passwordResetTokens' ? item.token : item.id;
  return typeof k === 'string' ? k : '';
}

export class WriteThroughSync {
  private lastSaved = new Map<CollectionName, Map<string, string>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | null = null;
  private dirty = false;
  private failures = 0;
  readonly stats = { flushes: 0, upserts: 0, deletes: 0 };

  constructor(
    private readonly driver: PersistenceDriver,
    private readonly getData: () => Partial<Record<CollectionName, unknown[]>>,
    private readonly debounceMs = 400
  ) {
    for (const c of COLLECTIONS) this.lastSaved.set(c, new Map());
  }

  /** True when this record was loaded from, or saved to, the store by this server. */
  knows(collection: CollectionName, key: string): boolean {
    return Boolean(this.lastSaved.get(collection)?.has(key));
  }

  /** Remember a record that another server instance saved (so it is not sent back as a change). */
  remember(collection: CollectionName, key: string, serialised: string): void {
    this.lastSaved.get(collection)?.set(key, serialised);
  }

  /** Record what the store already holds so the first flush only sends differences. */
  prime(snapshot: Snapshot): void {
    for (const c of COLLECTIONS) {
      const m = new Map<string, string>();
      for (const item of snapshot[c] ?? []) m.set(keyOf(c, item), JSON.stringify(item));
      this.lastSaved.set(c, m);
    }
  }

  markDirty(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.debounceMs);
    // never keep the process alive just for a pending flush; shutdown() flushes explicitly
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Compute what changed since the last successful flush. */
  private diff(): { changes: CollectionChange[]; next: Map<CollectionName, Map<string, string>> } {
    const data = this.getData();
    const changes: CollectionChange[] = [];
    const next = new Map<CollectionName, Map<string, string>>();
    for (const c of COLLECTIONS) {
      const prev = this.lastSaved.get(c) ?? new Map<string, string>();
      const cur = new Map<string, string>();
      const upserts: CollectionChange['upserts'] = [];
      for (const raw of (data[c] ?? []) as Record<string, unknown>[]) {
        const key = keyOf(c, raw);
        if (!key) continue;
        const serialised = JSON.stringify(raw);
        cur.set(key, serialised);
        if (prev.get(key) !== serialised) upserts.push({ key, doc: JSON.parse(serialised) });
      }
      const deletes = [...prev.keys()].filter(k => !cur.has(k));
      next.set(c, cur);
      if (upserts.length || deletes.length) changes.push({ collection: c, upserts, deletes });
    }
    return { changes, next };
  }

  /** Push pending changes now. Safe to call concurrently: flushes are serialised. */
  async flush(): Promise<void> {
    if (this.running) {
      await this.running;
      if (!this.dirty) return;
    }
    this.running = (async () => {
      if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
      this.dirty = false;
      const { changes, next } = this.diff();
      if (changes.length === 0) return;
      try {
        await this.driver.apply(changes);
        this.lastSaved = next;
        this.failures = 0;
        this.stats.flushes += 1;
        for (const ch of changes) { this.stats.upserts += ch.upserts.length; this.stats.deletes += ch.deletes.length; }
      } catch (err) {
        this.failures += 1;
        this.dirty = true;
        console.error(`[DB] ${this.driver.name} write failed (attempt ${this.failures}); will retry:`, err);
        const retryIn = Math.min(30000, 1000 * 2 ** Math.min(this.failures, 5));
        this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, retryIn);
        (this.timer as { unref?: () => void }).unref?.();
      }
    })();
    try { await this.running; } finally { this.running = null; }
  }
}
