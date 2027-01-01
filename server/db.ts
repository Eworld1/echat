import { gradientCover, initialsAvatar, isPlaceholderAvatar, photoAudience, realAvatar } from './avatar.js';
import { currentViewerId } from './viewerContext.js';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { isStoryReactionText } from './messagePreview.js';
import { isAssistantAccount } from './autoAssistant.js';
import { COLLECTIONS, WriteThroughSync, keyOf, type DirectMessageRecord, type DirectMessageUpdate, type GroupMessageRecord, type GroupMessageUpdate, type PersistenceDriver, type Snapshot } from './persistence.js';
import { AuditLog, CallLog, ChatGroup, User, Post, Story, Message, Notification, Comment, ReactionType, AdminStats, Page, PagePost, Group, GroupPost, EventItem, JobItem, SiteConfig, LiveAccessRequest, LiveAccessMode, VerificationRequest, PlaceTrashItem, PlaceReport } from './types.js';

// FIX: Try multiple locations because AI Studio wipes process.cwd()/data on Republish
const POSSIBLE_DATA_DIRS = [
  path.resolve(process.cwd(), 'data'),
  path.resolve('/tmp', 'echat_data'),
  path.resolve(process.cwd(), '..', 'data'),
];

const DB_FILENAME = 'echat_db.json';

export interface DatabaseSchema {
  users: User[];
  posts: Post[];
  stories: Story[];
  messages: Message[];
  notifications: Notification[];
  passwordResetTokens: { token: string; email: string; expiresAt: number }[];
  pages: Page[];
  groups: Group[];
  events: EventItem[];
  jobs: JobItem[];
  siteConfig: (SiteConfig & { id: string })[];
  auditLogs: AuditLog[];
  liveRequests: LiveAccessRequest[];
  verificationRequests: VerificationRequest[];
  directMessages: DirectMessageRecord[];
  /** Pages / Groups deleted by the Echat admin: kept 30 days so they can be restored. */
  placeTrash: PlaceTrashItem[];
  /** Reports about Pages / Groups (or their members) for the Echat admin. */
  placeReports: PlaceReport[];
  /** 1-to-1 calls for Echat Chat > Calls (90 days). */
  callLogs: CallLog[];
  /** Echat Chat group conversations (members, admins, read state). */
  chatGroups: ChatGroup[];
  /** Group chat messages when MongoDB is not configured (with MongoDB they live in echat_groupMessages). */
  groupMessages: GroupMessageRecord[];
  /** One row per account setting (Security & Privacy, Advanced Security): the settings table. */
  user_settings: UserSettingRow[];
}

export interface UserSettingRow { id: string; user_id: string; setting_name: string; setting_value: string; updated_at: number }

/** Passwords are stored with bcrypt (cost 10, own random salt per password). Never plain text. */
export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, 10);
}

/** Old accounts were saved as SHA-256 with a fixed salt: still accepted once, then upgraded to bcrypt. */
function legacySha256(password: string): string {
  return crypto.createHash('sha256').update(password + '_echat_salt_2026').digest('hex');
}
export const isLegacyPasswordHash = (stored: string | undefined) => Boolean(stored && /^[a-f0-9]{64}$/.test(stored));

/** True when the password matches the stored hash (bcrypt, or an old SHA-256 one). Constant-time. */
export function verifyPassword(password: unknown, stored: string | undefined): boolean {
  if (typeof password !== 'string' || !password || !stored) return false;
  if (isLegacyPasswordHash(stored)) {
    return crypto.timingSafeEqual(Buffer.from(legacySha256(password), 'hex'), Buffer.from(stored, 'hex'));
  }
  try { return bcrypt.compareSync(password, stored); } catch { return false; }
}

// No built-in accounts. The old demo admin (public id + password) was a backdoor; the real admin
// account is claimed through POST /api/admin/claim using the ADMIN_BOOTSTRAP_PASSWORD secret.
const SEED_USERS: User[] = [];

const SEED_PAGES: Page[] = [];
const SEED_GROUPS: Group[] = [];
const SEED_EVENTS: EventItem[] = [];

class Database {
  private data: DatabaseSchema;
  private startTime = Date.now();
  private currentDbPath: string;
  private persistenceState: 'initializing' | 'local-file' | 'mongodb' | 'degraded' = 'initializing';
  private markReady: () => void = () => {};
  /**
   * Resolves once the real data is loaded (or the server gave up and uses the local file). Until then the
   * API waits instead of answering with empty lists, so nobody "disappears" while the server starts.
   */
  readonly ready: Promise<void> = new Promise(resolve => { this.markReady = resolve; });

  constructor() {
    const loaded = this.load();
    this.data = loaded.data;
    const assignedPostTypes = this.normalizePostTypes(this.data.posts);
    this.currentDbPath = loaded.path;
    this.removeLegacyTestAccounts();
    if (assignedPostTypes) this.save();
  }

  /** Apply the same legacy-Reel migration to local JSON and durable database records. */
  private normalizePostTypes(posts: Post[]): boolean {
    let assignedPostTypes = false;
    for (const post of posts) {
      const metadata = post as Post & { videoUrl?: string; videoType?: string; aspectRatio?: number | string };
      const ratio = typeof metadata.aspectRatio === 'number'
        ? metadata.aspectRatio
        : typeof metadata.aspectRatio === 'string' && metadata.aspectRatio.includes(':')
          ? Number(metadata.aspectRatio.split(':')[0]) / Number(metadata.aspectRatio.split(':')[1])
          : Number(metadata.aspectRatio);
      const hasVideo = post.mediaType === 'video' || Boolean(metadata.videoUrl);
      const isLegacyReel = post.type === 'reel' || metadata.isReel === true || metadata.videoType === 'reel' || (hasVideo && ratio > 0 && ratio <= 0.75);
      if (isLegacyReel) {
        if (post.type !== 'reel' || post.isReel !== true || post.mediaType !== 'video' || (!post.mediaUrl && Boolean(metadata.videoUrl))) assignedPostTypes = true;
        post.type = 'reel';
        post.isReel = true;
        post.mediaType = 'video';
        if (!post.mediaUrl && metadata.videoUrl) post.mediaUrl = metadata.videoUrl;
      } else if (!post.type || post.type === 'story') {
        post.type = 'post';
        post.isReel = false;
        assignedPostTypes = true;
      }
    }
    return assignedPostTypes;
  }

  private findExistingDbFile(): { path: string; raw: string } | null {
    for (const dir of POSSIBLE_DATA_DIRS) {
      const file = path.join(dir, DB_FILENAME);
      try {
        if (fs.existsSync(file)) {
          const raw = fs.readFileSync(file, 'utf-8');
          if (raw && raw.length > 50) {
            return { path: file, raw };
          }
        }
      } catch { /* ignore */ }
    }
    return null;
  }

  private load(): { data: DatabaseSchema; path: string } {
    try {
      const found = this.findExistingDbFile();
      if (found) {
        const parsed = JSON.parse(found.raw);
        if (parsed && Array.isArray(parsed.users) && parsed.users.length > 0) {
          // Preserve existing user records. Legacy demo accounts are removed after loading.
          let users = parsed.users;
          const hasElder = users.some((u: User) => u.email.toLowerCase() === 'eldermoses89@gmail.com');
          if (!hasElder) {
            users = [...SEED_USERS, ...users];
          }
          return {
            data: {
              users: users,
              posts: parsed.posts || [],
              stories: parsed.stories || [],
              messages: parsed.messages || [],
              notifications: parsed.notifications || [],
              passwordResetTokens: parsed.passwordResetTokens || [],
              auditLogs: parsed.auditLogs || [],
              liveRequests: Array.isArray(parsed.liveRequests) ? parsed.liveRequests : [],
              verificationRequests: Array.isArray(parsed.verificationRequests) ? parsed.verificationRequests : [],
              placeTrash: Array.isArray(parsed.placeTrash) ? parsed.placeTrash : [],
              placeReports: Array.isArray(parsed.placeReports) ? parsed.placeReports : [],
              callLogs: Array.isArray(parsed.callLogs) ? parsed.callLogs : [],
      chatGroups: Array.isArray(parsed.chatGroups) ? parsed.chatGroups : [],
      groupMessages: Array.isArray(parsed.groupMessages) ? parsed.groupMessages : [],
      user_settings: Array.isArray(parsed.user_settings) ? parsed.user_settings : [],
              directMessages: Array.isArray(parsed.directMessages) ? parsed.directMessages : [],
              pages: (Array.isArray(parsed.pages) && parsed.pages.length > 0) ? parsed.pages : SEED_PAGES,
              groups: (Array.isArray(parsed.groups) && parsed.groups.length > 0) ? parsed.groups : SEED_GROUPS,
              events: (Array.isArray(parsed.events) && parsed.events.length > 0) ? parsed.events : SEED_EVENTS,
              jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
              siteConfig: Array.isArray(parsed.siteConfig) && parsed.siteConfig.length > 0 ? parsed.siteConfig : [{ id: 'site', welcomeTitle: 'Welcome to Echat', welcomeSubtitle: 'Connect with friends, share 24-hour stories, and make calls with the people in your life.', liveAccessMode: 'approved_only' }]
            },
            path: found.path
          };
        }
      }
    } catch (e) {
      console.warn('[DB] Could not read existing database, will create new:', e);
      try {
        const bad = this.findExistingDbFile();
        if (bad) fs.copyFileSync(bad.path, `${bad.path}.corrupt-${Date.now()}`);
      } catch { /* best effort */ }
    }

    // No file found anywhere -> create fresh
    const defaultDir = POSSIBLE_DATA_DIRS[0];
    const defaultPath = path.join(defaultDir, DB_FILENAME);
    const initial: DatabaseSchema = {
      users: SEED_USERS,
      posts: [],
      stories: [],
      messages: [],
      notifications: [],
      passwordResetTokens: [],
      auditLogs: [],
      liveRequests: [],
      verificationRequests: [],
      placeTrash: [],
      placeReports: [],
      callLogs: [],
      chatGroups: [],
      groupMessages: [],
      user_settings: [],
      directMessages: [],
      pages: SEED_PAGES,
      groups: SEED_GROUPS,
      events: SEED_EVENTS,
      jobs: [],
      siteConfig: [{ id: 'site', welcomeTitle: 'Welcome to Echat', welcomeSubtitle: 'Connect with friends, share 24-hour stories, and make calls with the people in your life.', liveAccessMode: 'approved_only' }]
    };
    this.saveToAll(initial);
    return { data: initial, path: defaultPath };
  }

  private saveToAll(dataToSave: DatabaseSchema) {
    // SAFETY: Never save empty users if we had users before
    if (dataToSave.users.length === 0) {
      if (this.data && this.data.users.length > 0) {
        console.error('[DB] SAFETY BLOCK: Refused to save empty users list!');
        return;
      }
    }
    for (const dir of POSSIBLE_DATA_DIRS) {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        const file = path.join(dir, DB_FILENAME);
        // Write to a temp file then rename: a crash mid-write can no longer leave a corrupt database.
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(dataToSave), 'utf-8');
        fs.renameSync(tmp, file);
      } catch (e) {
        // ignore write errors for secondary locations
      }
    }
  }

  /** Remove the known demo profile and its owned content from persisted app data. */
  /** Story replies / reactions that older app versions sent to chat: removed so chat holds real messages only. */
  private removeStoryReactionMessages(): void {
    const before = this.data.messages.length;
    this.data.messages = this.data.messages.filter(message => !isStoryReactionText(message.text));
    const removed = before - this.data.messages.length;
    const notificationsBefore = this.data.notifications.length;
    this.data.notifications = this.data.notifications.filter(n => !(n.type === 'message' && /^[^:]{1,120}: /.test(n.message || '') && isStoryReactionText((n.message || '').replace(/^[^:]{1,120}: /, ''))));
    if (removed || notificationsBefore !== this.data.notifications.length) {
      console.info(`[DB] Removed ${removed} story reply/reaction messages from chat`);
      this.save();
    }
  }

  private removeLegacyTestAccounts(): void {
    const removedIds = new Set(this.data.users
      .filter(user => user.id === 'user_admin_elder' || /^elder moses\s*\(test\)$/i.test(user.name.trim()))
      .map(user => user.id));
    const hasSeedContent = this.data.pages.some(page => ['page_tech_hub', 'page_echat_hq'].includes(page.id)) || this.data.groups.some(group => ['group_react_devs', 'group_creators'].includes(group.id)) || this.data.events.some(event => ['event_hackathon_2026', 'event_founder_talk'].includes(event.id));
    if (!removedIds.size && !hasSeedContent) return;
    this.data.users = this.data.users.filter(user => !removedIds.has(user.id));
    this.data.posts = this.data.posts.filter(post => !removedIds.has(post.authorId));
    this.data.stories = this.data.stories.filter(story => !removedIds.has(story.authorId));
    this.data.messages = this.data.messages.filter(message => !removedIds.has(message.senderId) && !removedIds.has(message.receiverId));
    this.data.notifications = this.data.notifications.filter(notification => !removedIds.has(notification.userId) && !removedIds.has(notification.actorId));
    this.data.pages = this.data.pages.filter(page => !removedIds.has(page.ownerId) && !['page_tech_hub', 'page_echat_hq'].includes(page.id));
    this.data.groups = this.data.groups.filter(group => !removedIds.has(group.ownerId) && !['group_react_devs', 'group_creators'].includes(group.id));
    this.data.events = this.data.events.filter(event => !removedIds.has(event.ownerId) && !['event_hackathon_2026', 'event_founder_talk'].includes(event.id));
    this.save();
  }

  /** Give a user developer/admin rights. Only the server calls this, after the setup secret is verified. */
  claimAdmin(userId: string, adminEmail: string): User | null {
    const user = this.getUserById(userId);
    if (!user) return null;
    const email = adminEmail.toLowerCase().trim();
    // If another account already holds the admin email, release it so the email stays unique.
    for (const other of this.data.users) {
      if (other.id !== userId && other.email?.toLowerCase() === email) {
        other.email = `former-${other.id}@echat.local`;
        other.role = 'user';
        other.isOfficialDeveloper = false;
      }
    }
    user.email = email;
    user.role = 'developer';
    user.isVerified = true;
    user.isOfficialDeveloper = true;
    this.save();
    return user;
  }

  private save(dataToSave?: DatabaseSchema) {
    const toWrite = dataToSave || this.data;
    this.saveToAll(toWrite);
    this.sync?.markDirty(); // mirror to MongoDB in the background (no-op when not configured)
  }

  // ---------- Durable storage (MongoDB) ----------
  private sync: WriteThroughSync | null = null;
  private driver: PersistenceDriver | null = null;

  // Local fallback: DM works on the local JSON file when Mongo is not configured.
  // If Mongo IS configured, we still use Mongo exactly as before.
  private getDirectMessages(): DirectMessageRecord[] {
    if (!this.data.directMessages) this.data.directMessages = [];
    return this.data.directMessages;
  }

  private dmRecipient(m: DirectMessageRecord): string {
    const r = m as any;
    return r.recipientId ?? r.receiverId ?? r.toUserId ?? '';
  }

  async listDirectMessagesForUser(userId: string): Promise<DirectMessageRecord[]> {
    if (this.driver?.listDirectMessagesForUser) return this.driver.listDirectMessagesForUser(userId);
    return this.getDirectMessages()
      .filter(m => m.senderId === userId || this.dmRecipient(m) === userId)
      .sort((a, b) => Number((a as any).createdAt || 0) - Number((b as any).createdAt || 0));
  }

  /** Light copies of all my messages for the chat list (Mongo: no message bodies; local file: the messages). */
  async listDirectMessageHeadsForUser(userId: string): Promise<DirectMessageRecord[]> {
    if (this.driver?.listDirectMessageHeadsForUser) return this.driver.listDirectMessageHeadsForUser(userId);
    return this.listDirectMessagesForUser(userId);
  }
  /** Messages sent to this person and not read yet (light copies on Mongo). */
  async listUnreadDirectHeadsFor(userId: string): Promise<DirectMessageRecord[]> {
    if (this.driver?.listUnreadDirectHeadsFor) return this.driver.listUnreadDirectHeadsFor(userId);
    return this.getDirectMessages().filter(m => this.dmRecipient(m) === userId && !(m as { readAt?: number | null }).readAt);
  }
  async getDirectMessagesByIds(ids: string[]): Promise<DirectMessageRecord[]> {
    if (!ids.length) return [];
    if (this.driver?.getDirectMessagesByIds) return this.driver.getDirectMessagesByIds(ids);
    const wanted = new Set(ids);
    return this.getDirectMessages().filter(m => wanted.has(m._id));
  }

  /** One chat, newest first: up to `limit` messages older than `before` (0 = from the newest). */
  async listDirectMessagesPage(userA: string, userB: string, limit: number, before: number): Promise<DirectMessageRecord[]> {
    if (this.driver?.listDirectMessagesPage) return this.driver.listDirectMessagesPage(userA, userB, limit, before);
    const all = await this.listDirectMessagesBetween(userA, userB);
    return all.filter(m => !before || Number((m as { createdAt?: number }).createdAt || 0) < before).reverse().slice(0, limit);
  }

  async listDirectMessagesBetween(userA: string, userB: string): Promise<DirectMessageRecord[]> {
    if (this.driver?.listDirectMessagesBetween) return this.driver.listDirectMessagesBetween(userA, userB);
    return this.getDirectMessages()
      .filter(m =>
        (m.senderId === userA && this.dmRecipient(m) === userB) ||
        (m.senderId === userB && this.dmRecipient(m) === userA)
      )
      .sort((a, b) => Number((a as any).createdAt || 0) - Number((b as any).createdAt || 0));
  }

  async insertDirectMessage(message: DirectMessageRecord): Promise<void> {
    if (this.driver?.insertDirectMessage) return this.driver.insertDirectMessage(message);
    const list = this.getDirectMessages();
    // Don't duplicate if server retries the same id
    if (list.some(m => m._id === message._id)) return;
    list.push(message);
    this.save();
  }

  /** Disappearing messages: delete (for both people) every message whose time is up. Returns what was removed. */
  async deleteExpiredDirectMessages(now: number): Promise<{ _id: string; senderId: string; receiverId: string }[]> {
    if (this.driver?.deleteExpiredDirectMessages) return this.driver.deleteExpiredDirectMessages(now);
    const list = this.getDirectMessages();
    const gone = list.filter(m => typeof m.expiresAt === 'number' && m.expiresAt <= now);
    if (!gone.length) return [];
    const ids = new Set(gone.map(m => m._id));
    this.data.directMessages = list.filter(m => !ids.has(m._id));
    this.save();
    return gone.map(m => ({ _id: m._id, senderId: m.senderId, receiverId: this.dmRecipient(m) }));
  }

  async getDirectMessage(id: string): Promise<DirectMessageRecord | null> {
    if (this.driver?.getDirectMessage) return this.driver.getDirectMessage(id);
    return this.getDirectMessages().find(m => m._id === id) || null;
  }

  async updateDirectMessage(id: string, update: DirectMessageUpdate): Promise<void> {
    if (this.driver?.updateDirectMessage) return this.driver.updateDirectMessage(id, update);
    const message = this.getDirectMessages().find(m => m._id === id) as (DirectMessageRecord & Record<string, unknown>) | undefined;
    if (!message) return;
    Object.assign(message, update.set || {});
    for (const key of update.unset || []) delete message[key];
    if (update.addDeletedFor) message.deletedFor = Array.from(new Set([...(message.deletedFor || []), update.addDeletedFor]));
    this.save();
  }

  /** Older chat store: one message by id, and in-place updates (edit / delete for everyone / delete for me). */
  getLegacyMessage(id: string): Message | undefined {
    return this.data.messages.find(m => m.id === id);
  }

  updateLegacyMessage(id: string, patch: Partial<Message> & { deletedForEveryone?: boolean }, unset: (keyof Message)[] = []): void {
    const message = this.data.messages.find(m => m.id === id) as (Message & Record<string, unknown>) | undefined;
    if (!message) return;
    Object.assign(message, patch);
    for (const key of unset) delete message[key];
    this.save();
  }

  /** Clear chat (only for me): everything before this time in the chat with partnerId is hidden for userId. */
  chatClearedAt(userId: string, partnerId: string): number {
    return Number(this.getUserById(userId)?.chatClearedAt?.[partnerId] || 0);
  }

  clearChatFor(userId: string, partnerId: string, at: number): void {
    const user = this.getUserById(userId);
    if (!user) return;
    this.updateUser(userId, { chatClearedAt: { ...(user.chatClearedAt || {}), [partnerId]: at } });
  }

  async markDirectMessagesRead(senderId: string, receiverId: string, readAt: number): Promise<void> {
    if (this.driver?.markDirectMessagesRead) return this.driver.markDirectMessagesRead(senderId, receiverId, readAt);
    let changed = false;
    for (const m of this.getDirectMessages()) {
      if (m.senderId === senderId && this.dmRecipient(m) === receiverId) {
        const r = m as any;
        if (!r.readAt) { r.readAt = readAt; r.read = true; changed = true; }
      }
    }
    if (changed) this.save();
  }

  private normalize(parsed: Partial<DatabaseSchema>): DatabaseSchema {
    let users = Array.isArray(parsed.users) ? parsed.users : [];
    if (!users.some((u: User) => u.email?.toLowerCase() === 'eldermoses89@gmail.com')) {
      users = [...SEED_USERS, ...users];
    }
    const posts = Array.isArray(parsed.posts) ? parsed.posts : [];
    this.normalizePostTypes(posts);
    return {
      users,
      posts,
      stories: parsed.stories || [],
      messages: parsed.messages || [],
      notifications: parsed.notifications || [],
      passwordResetTokens: parsed.passwordResetTokens || [],
      auditLogs: parsed.auditLogs || [],
      liveRequests: Array.isArray(parsed.liveRequests) ? parsed.liveRequests : [],
      verificationRequests: Array.isArray(parsed.verificationRequests) ? parsed.verificationRequests : [],
      placeTrash: Array.isArray(parsed.placeTrash) ? parsed.placeTrash : [],
      placeReports: Array.isArray(parsed.placeReports) ? parsed.placeReports : [],
      callLogs: Array.isArray(parsed.callLogs) ? parsed.callLogs : [],
      chatGroups: Array.isArray(parsed.chatGroups) ? parsed.chatGroups : [],
      groupMessages: Array.isArray(parsed.groupMessages) ? parsed.groupMessages : [],
      user_settings: Array.isArray(parsed.user_settings) ? parsed.user_settings : [],
      directMessages: Array.isArray(parsed.directMessages) ? parsed.directMessages : [],
      pages: Array.isArray(parsed.pages) && parsed.pages.length > 0 ? parsed.pages : SEED_PAGES,
      groups: Array.isArray(parsed.groups) && parsed.groups.length > 0 ? parsed.groups : SEED_GROUPS,
      events: Array.isArray(parsed.events) && parsed.events.length > 0 ? parsed.events : SEED_EVENTS,
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
      siteConfig: Array.isArray(parsed.siteConfig) && parsed.siteConfig.length > 0 ? parsed.siteConfig : [{ id: 'site', welcomeTitle: 'Welcome to Echat', welcomeSubtitle: 'Connect with friends, share 24-hour stories, and make calls with the people in your life.', liveAccessMode: 'approved_only' }]
    };
  }

  getSiteConfig(): SiteConfig {
    if (!this.data.siteConfig?.length) this.data.siteConfig = [{ id: 'site' }];
    return this.data.siteConfig[0];
  }

  updateSiteConfig(updates: Partial<SiteConfig>): SiteConfig {
    const current = this.getSiteConfig();
    const updated = { ...current, ...updates, id: 'site', updatedAt: Date.now() };
    this.data.siteConfig = [updated];
    this.save();
    return updated;
  }

  getLiveAccessMode(): LiveAccessMode {
    return this.getSiteConfig().liveAccessMode || 'approved_only';
  }

  setLiveAccessMode(mode: LiveAccessMode): SiteConfig {
    return this.updateSiteConfig({ liveAccessMode: mode });
  }

  getLiveRequests(): LiveAccessRequest[] {
    this.data.liveRequests ||= [];
    return [...this.data.liveRequests].sort((a, b) => b.createdAt - a.createdAt);
  }

  createLiveRequest(userId: string, reason: string): LiveAccessRequest | null {
    this.data.liveRequests ||= [];
    const user = this.getUserById(userId);
    if (!user || user.liveAccess === 'blocked') return null;
    const pending = this.data.liveRequests.find(request => request.userId === userId && request.status === 'pending');
    if (pending) return pending;
    const request: LiveAccessRequest = {
      id: `live_request_${crypto.randomBytes(8).toString('hex')}`,
      userId,
      name: user.name,
      avatar: user.avatar,
      reason,
      status: 'pending',
      createdAt: Date.now()
    };
    this.data.liveRequests.unshift(request);
    user.liveAccess = 'pending';
    this.save();
    return request;
  }

  cancelLiveRequest(userId: string): boolean {
    this.data.liveRequests ||= [];
    const request = this.data.liveRequests.find(item => item.userId === userId && item.status === 'pending');
    if (!request) return false;
    request.status = 'cancelled';
    const user = this.getUserById(userId);
    if (user?.liveAccess === 'pending') user.liveAccess = 'none';
    this.save();
    return true;
  }

  reviewLiveRequest(requestId: string, decision: 'approved' | 'rejected' | 'blocked', reviewerId: string): LiveAccessRequest | null {
    this.data.liveRequests ||= [];
    const request = this.data.liveRequests.find(item => item.id === requestId);
    if (!request || request.status !== 'pending') return null;
    request.status = decision;
    request.reviewedBy = reviewerId;
    const user = this.getUserById(request.userId);
    if (user) user.liveAccess = decision === 'approved' ? 'approved' : decision === 'blocked' ? 'blocked' : 'none';
    this.save();
    return request;
  }

  // ----- Paid verification (blue tick) -----
  getVerificationRequests(): VerificationRequest[] {
    this.data.verificationRequests ||= [];
    return [...this.data.verificationRequests].sort((a, b) => b.createdAt - a.createdAt);
  }

  createVerificationRequest(userId: string, proof: { screenshotUrl: string; transactionId: string; amount: number; method: VerificationRequest['method'] }): VerificationRequest | { error: string } {
    this.data.verificationRequests ||= [];
    const user = this.getUserById(userId);
    if (!user) return { error: 'Account not found.' };
    if (this.data.verificationRequests.some(item => item.userId === userId && item.status === 'pending')) return { error: 'You already have a request waiting for review.' };
    const txn = proof.transactionId.toUpperCase();
    if (this.data.verificationRequests.some(item => item.transactionId.toUpperCase() === txn && item.status !== 'rejected')) return { error: 'This transaction ID was already used.' };
    const request: VerificationRequest = {
      id: `verify_${crypto.randomBytes(8).toString('hex')}`,
      userId, name: user.name, avatar: user.avatar,
      screenshotUrl: proof.screenshotUrl, transactionId: proof.transactionId, amount: proof.amount, method: proof.method,
      status: 'pending', createdAt: Date.now()
    };
    this.data.verificationRequests.unshift(request);
    this.save();
    return request;
  }

  /** Approve → blue tick for `days` (added on top of time still left); reject → no tick. */
  reviewVerificationRequest(requestId: string, decision: 'approved' | 'rejected', reviewerId: string, days = 30): { request: VerificationRequest; user: User | null } | null {
    this.data.verificationRequests ||= [];
    const request = this.data.verificationRequests.find(item => item.id === requestId);
    if (!request || request.status !== 'pending') return null;
    request.status = decision;
    request.reviewedAt = Date.now();
    request.reviewedBy = reviewerId;
    const user = this.getUserById(request.userId) || null;
    if (decision === 'approved' && user) {
      const adminTick = user.isVerified && user.verificationSource !== 'paid';
      const from = Math.max(Date.now(), user.verificationSource === 'paid' && user.verifiedUntil ? user.verifiedUntil : 0);
      request.expiresAt = from + days * 24 * 60 * 60 * 1000;
      user.isVerified = true;
      if (!adminTick) { user.verificationSource = 'paid'; user.verifiedUntil = request.expiresAt; }
    }
    this.save();
    return { request, user };
  }

  /** Blue tick paid without admin review (Echat Wallet) or after an admin confirmed a Monime payment. */
  grantPaidVerification(userId: string, days: number, proof: { transactionId: string; amount: number; method: VerificationRequest['method']; reviewerId: string }): { request: VerificationRequest; user: User } | null {
    this.data.verificationRequests ||= [];
    const user = this.getUserById(userId);
    if (!user) return null;
    const adminTick = user.isVerified && user.verificationSource !== 'paid';
    const from = Math.max(Date.now(), user.verificationSource === 'paid' && user.verifiedUntil ? user.verifiedUntil : 0);
    const request: VerificationRequest = {
      id: `verify_${crypto.randomBytes(8).toString('hex')}`,
      userId, name: user.name, avatar: user.avatar,
      screenshotUrl: '', transactionId: proof.transactionId, amount: proof.amount, method: proof.method,
      status: 'approved', createdAt: Date.now(), reviewedAt: Date.now(), reviewedBy: proof.reviewerId,
      expiresAt: from + days * 24 * 60 * 60 * 1000
    };
    user.isVerified = true;
    if (!adminTick) { user.verificationSource = 'paid'; user.verifiedUntil = request.expiresAt; }
    this.data.verificationRequests.unshift(request);
    this.save();
    return { request, user };
  }

  /** Paid ticks past their end date are removed (admin-given ticks never expire). Returns those users. */
  expirePaidVerifications(now = Date.now()): User[] {
    const expired = this.data.users.filter(user => user.isVerified && user.verificationSource === 'paid' && (user.verifiedUntil || 0) <= now);
    expired.forEach(user => { user.isVerified = false; });
    if (expired.length) this.save();
    return expired;
  }

  /**
   * Connects durable storage. With MONGO_URI set (or a driver passed in), MongoDB becomes the source of
   * truth: its data is loaded into memory, and existing local data is migrated up on the first run.
   * Without it the app keeps using the local JSON file, exactly as before.
   */
  /**
   * Storage for modules with their own collections (Echat Learning). 'mongodb' = the real database;
   * 'local-file' = no MONGO_URI (development / tests); 'unavailable' = MongoDB is configured but down,
   * so the module must refuse instead of saving somewhere that would be lost.
   */
  moduleStorage(): { mode: 'mongodb'; database: () => import('mongodb').Db } | { mode: 'local-file'; dataDir: string } | { mode: 'unavailable' } {
    if (this.persistenceState === 'mongodb' && this.driver && 'database' in this.driver) {
      const driver = this.driver as unknown as { database: () => import('mongodb').Db };
      return { mode: 'mongodb', database: () => driver.database() };
    }
    if (this.persistenceState === 'local-file') return { mode: 'local-file', dataDir: POSSIBLE_DATA_DIRS[0] };
    return { mode: 'unavailable' };
  }

  get isReady(): boolean {
    return this.persistenceState !== 'initializing';
  }

  async init(driverOverride?: PersistenceDriver): Promise<void> {
    try {
      await this.connectStore(driverOverride);
    } finally {
      this.markReady();
    }
  }

  /**
   * Updates without losing anything: while a new server version starts, the old one keeps serving and
   * saving. After the switch, pick up the records the old one saved in that time (new messages, posts,
   * people…) that this server has never seen. Only adds; never overwrites or deletes anything.
   */
  async catchUpFromStore(): Promise<number> {
    if (!this.driver || !this.sync || this.persistenceState !== 'mongodb') return 0;
    const stored: Snapshot = await this.driver.load();
    const data = this.data as unknown as Record<string, Record<string, unknown>[]>;
    let added = 0;
    for (const collection of COLLECTIONS) {
      const list = data[collection];
      if (!Array.isArray(list)) continue;
      const have = new Set(list.map(item => keyOf(collection, item)));
      const missing = (stored[collection] ?? []).filter(item => {
        const key = keyOf(collection, item);
        return key && !have.has(key) && !this.sync!.knows(collection, key);
      });
      if (!missing.length) continue;
      for (const item of missing) this.sync.remember(collection, keyOf(collection, item), JSON.stringify(item));
      if (collection === 'posts') this.normalizePostTypes(missing as unknown as Post[]);
      list.push(...missing);
      added += missing.length;
    }
    if (added) console.info(`[DB] Picked up ${added} records saved during the update.`);
    return added;
  }

  private async connectStore(driverOverride?: PersistenceDriver): Promise<void> {
    try {
      let driver = driverOverride ?? null;
      if (!driver) {
        const uri = process.env.MONGO_URI;
        if (!uri) {
          console.info('[DB] MONGO_URI not set: using the local JSON file.');
          this.persistenceState = 'local-file';
          return;
        }
        const { MongoDriver } = await import('./mongoDriver.js');
        const mongo = new MongoDriver(uri);
        await mongo.connect();
        driver = mongo;
      }

      const stored: Snapshot = await driver.load();
      const hasStored = (stored.users?.length ?? 0) > 0;
      if (hasStored) {
        this.data = this.normalize(stored as unknown as Partial<DatabaseSchema>);
        this.removeLegacyTestAccounts();
        this.removeStoryReactionMessages();
        console.info(`[DB] ${driver.name}: loaded ${this.data.users.length} users, ${this.data.posts.length} posts, ${this.data.messages.length} messages`);
      } else {
        console.info(`[DB] ${driver.name} is empty: migrating the current data into it`);
      }

      this.driver = driver;
      this.persistenceState = 'mongodb';
      this.sync = new WriteThroughSync(driver, () => this.data as unknown as Record<string, unknown[]>);
      this.sync.prime(hasStored ? stored : {});
      await this.sync.flush(); // pushes anything that exists only locally (first-run migration)
      this.saveToAll(this.data); // keep the local file as a warm backup
      console.info(`[DB] ${driver.name} persistence is ON`);
    } catch (err) {
      this.sync = null;
      this.persistenceState = 'degraded';
      const code = (err as NodeJS.ErrnoException)?.code;
      console.error(`[DB] Durable storage unavailable (${typeof code === 'string' ? code : 'connection error'}); continuing with the local file only.`);
    }
  }

  get healthStatus() {
    return { state: this.persistenceState, durable: this.persistenceState === 'mongodb' };
  }

  /** Keep an uploaded file in durable storage so it survives host disk resets. */
  async putFile(name: string, mime: string, data: Buffer): Promise<boolean> {
    if (!this.driver?.putFile) return false;
    await this.driver.putFile(name, mime, data);
    return true;
  }

  async getStoredFile(name: string): Promise<{ mime: string; data: Buffer } | null> {
    if (!this.driver?.getFile) return null;
    return this.driver.getFile(name);
  }

  /** Push pending changes to durable storage (call before the process exits). */
  async flush(): Promise<void> {
    await this.sync?.flush();
  }

  get persistenceStats() {
    return this.sync ? { driver: this.driver?.name, ...this.sync.stats } : null;
  }

  // --- Add backup export for you ---
  exportBackup(): DatabaseSchema {
    return this.data;
  }

  importBackup(json: DatabaseSchema): boolean {
    if (!json || !Array.isArray(json.users) || json.users.length === 0) return false;
    this.data = json;
    this.save();
    console.info(`[DB] Restored backup with ${json.users.length} users`);
    return true;
  }

  getUsers(includeBlocked = false): User[] {
    return includeBlocked ? this.data.users : this.data.users.filter(u => !u.isBlocked);
  }

  getUserById(id: string): User | undefined {
    return this.data.users.find(u => u.id === id);
  }

  getUserByFirebaseUid(uid: string): User | undefined {
    return this.data.users.find(user => user.firebaseUid === uid);
  }

  getUserByEmail(email: string): User | undefined {
    const clean = email.toLowerCase().trim();
    return this.data.users.find(u => u.email.toLowerCase().trim() === clean);
  }

  createUser(user: Omit<User, 'id' | 'passwordHash' | 'createdAt' | 'isBlocked' | 'friends' | 'friendRequestsSent' | 'friendRequestsReceived' | 'lastSeen' | 'isOnline'> & { password?: string; id?: string }): User {
    if (user.id && this.data.users.some(u => u.id === user.id)) {
      throw new Error('A user with this id already exists');
    }
    const isDev = user.email.toLowerCase().trim() === 'eldermoses89@gmail.com';
    const newUser: User = {
      id: user.id || ('user_' + crypto.randomBytes(6).toString('hex')),
      name: user.name,
      email: user.email.toLowerCase().trim(),
      dob: user.dob,
      birthdayReminderEnabled: user.birthdayReminderEnabled ?? true,
      reelsAutoplay: user.reelsAutoplay ?? true,
      reelsWifiOnly: user.reelsWifiOnly ?? false,
      passwordHash: hashPassword(user.password || ''),
      avatar: user.avatar || initialsAvatar(user.name),
      coverPhoto: user.coverPhoto || gradientCover(user.name),
      bio: user.bio || 'Hello, I am on Echat!',
      location: user.location || 'Earth',
      work: user.work || '',
      education: user.education || '',
      role: isDev ? 'developer' : (user.role || 'user'),
      liveAccess: isDev ? 'approved' : (user.liveAccess || 'none'),
      liveAuthSecret: crypto.randomBytes(32).toString('hex'),
      isVerified: isDev,
      isOfficialDeveloper: isDev,
      boostsCount: isDev ? 420 : 0,
      boostedBy: [],
      isBlocked: false,
      isOnline: false,
      lastSeen: Date.now(),
      createdAt: Date.now(),
      friends: [],
      friendRequestsSent: [],
      friendRequestsReceived: []
    };
    this.data.users.push(newUser);
    this.save();
    return newUser;
  }

  boostUser(targetUserId: string, boosterUserId: string): { user: User; hasBoosted: boolean } | null {
    const target = this.getUserById(targetUserId);
    if (!target) return null;
    if (!target.boostedBy) target.boostedBy = [];
    if (!target.boostsCount) target.boostsCount = 0;
    const already = target.boostedBy.includes(boosterUserId);
    if (already) {
      target.boostedBy = target.boostedBy.filter(id => id !== boosterUserId);
      target.boostsCount = Math.max(0, target.boostsCount - 1);
    } else {
      target.boostedBy.push(boosterUserId);
      target.boostsCount += 1;
    }
    this.save();
    return { user: target, hasBoosted: !already };
  }

  updateUser(id: string, updates: Partial<User>): User | null {
    const idx = this.data.users.findIndex(u => u.id === id);
    if (idx === -1) return null;
    this.data.users[idx] = { ...this.data.users[idx], ...updates };
    this.save();
    return this.data.users[idx];
  }

  setUserOnline(id: string, isOnline: boolean) {
    const u = this.getUserById(id);
    if (u) {
      u.isOnline = isOnline;
      u.lastSeen = Date.now();
      this.save();
    }
  }

  /** Name/photo copied into group posts and their comments: bring them up to date. Returns how many changed. */
  refreshEmbeddedAuthor(userId: string, name: string, avatar: string): number {
    let changed = 0;
    for (const group of this.data.groups || []) {
      for (const post of group.posts || []) {
        if (post.authorId === userId && (post.authorName !== name || post.authorAvatar !== avatar)) { post.authorName = name; post.authorAvatar = avatar; changed++; }
      }
    }
    if (changed) this.save();
    return changed;
  }

  /**
   * Once at start: remove stock / generated faces (demo Unsplash portraits, DiceBear, old initials
   * pictures) from accounts, pages and groups, so only real uploaded photos remain. Returns how many.
   */
  clearPlaceholderAvatars(): number {
    let changed = 0;
    for (const user of this.data.users) if (user.avatar && isPlaceholderAvatar(user.avatar)) { user.avatar = ''; changed += 1; }
    for (const page of (this.data.pages || []) as Array<{ avatar?: string }>) if (page.avatar && isPlaceholderAvatar(page.avatar)) { page.avatar = ''; changed += 1; }
    for (const group of (this.data.groups || []) as Array<{ avatar?: string }>) if (group.avatar && isPlaceholderAvatar(group.avatar)) { group.avatar = ''; changed += 1; }
    if (changed) this.save();
    return changed;
  }

  /**
   * Privacy > Last seen and online (Everyone / My friends / Nobody). Like WhatsApp: someone who hides their
   * own last seen can't see other people's either. Nobody signed in: never shown.
   */
  /**
   * Privacy "My contacts except…": the people left out of one setting (lastSeen, photo, about, groups, calls).
   * Saved as privacySettings.except[setting]; an empty list = plain "My contacts".
   */
  privacyExcept(subject: User, setting: 'lastSeen' | 'photo' | 'about' | 'groups' | 'calls'): string[] {
    const list = (subject.privacySettings?.except as Record<string, unknown> | undefined)?.[setting];
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
  }

  /** Privacy > Calls (Everyone / My contacts / My contacts except… / Nobody) and blocking: may `fromId` call `toId`? */
  callAllowed(fromId: string, toId: string): boolean {
    const target = this.getUserById(toId);
    if (!target || !this.getUserById(fromId) || this.isBlockedBetween(fromId, toId)) return false;
    const policy = target.privacySettings?.whoCanCallMe ?? 'everyone';
    if (policy === 'nobody') return false;
    if (policy === 'friends') return Boolean(target.friends?.includes(fromId)) && !this.privacyExcept(target, 'calls').includes(fromId);
    return true;
  }

  /**
   * Privacy > Calls > Silence unknown callers: an allowed call from someone who is not my contact doesn't
   * ring. It still shows in Calls (as Silenced) and as a quiet notification.
   */
  callSilenced(fromId: string, toId: string): boolean {
    const target = this.getUserById(toId);
    return Boolean(target?.privacySettings?.silenceUnknown === true && !target.friends?.includes(fromId));
  }

  canSeePresence(subject: User, viewerId?: string): boolean {
    if (!viewerId) return false;
    if (viewerId === subject.id) return true;
    const viewer = this.getUserById(viewerId);
    if (!viewer) return false;
    const choice = (person: User) => String(person.privacySettings?.lastSeenVisibility || 'everyone');
    if (choice(viewer) === 'nobody') return false;
    const mine = choice(subject);
    if (mine === 'nobody') return false;
    if (mine === 'friends') return subject.friends.includes(viewer.id) && viewer.friends.includes(subject.id) && !this.privacyExcept(subject, 'lastSeen').includes(viewer.id);
    return true;
  }

  /** Privacy > Read receipts: blue ticks only when BOTH people have them on (like WhatsApp). */
  receiptsShared(userA: string, userB: string): boolean {
    const on = (id: string) => this.getUserById(id)?.privacySettings?.readReceipts !== false;
    return on(userA) && on(userB);
  }

  /**
   * Privacy > Profile photo / About: may this viewer see it? 'public' = everyone, 'friends' = friends on
   * both sides, 'only_me' = nobody else. The person themself and Echat admins always can.
   */
  canSeePrivate(subject: User, choice: unknown, viewerId: string, setting?: 'photo' | 'about'): boolean {
    if (choice !== 'friends' && choice !== 'only_me') return true;
    if (!viewerId) return false;
    if (viewerId === subject.id) return true;
    const viewer = this.getUserById(viewerId);
    if (!viewer) return false;
    if (['developer', 'super_admin', 'admin'].includes(viewer.role) || (viewer as { isAdmin?: boolean }).isAdmin === true) return true;
    return choice === 'friends' && subject.friends.includes(viewer.id) && viewer.friends.includes(subject.id)
      && !(setting && this.privacyExcept(subject, setting).includes(viewer.id));
  }

  /**
   * A profile as `viewerId` may see it. Email, phone, chat settings and blocks follow `viewerId` only.
   * Profile photo and About also fall back to the signed-in person of the current request when no
   * viewerId is given (see viewerContext); `null` = a stranger (for payloads that go to many people).
   */
  sanitizeUser(user: User, viewerIdArg?: string | null): Omit<User, 'passwordHash'> & { dobMonthDay?: string } {
    const viewerId = viewerIdArg ?? undefined;
    const photoViewer = viewerIdArg === null ? '' : (viewerIdArg ?? currentViewerId());
    const { passwordHash, liveAuthSecret, dob, dobVisibility = 'public', chatClearedAt: _cleared, chatSettings, blockedUsers, statusPrivacy, security: _security, ...rest } = user;
    void _cleared; void _security; // 2-step secrets, sessions and login history: only through /api/security
    // Never send a stock / generated face: no uploaded photo = '' (the app shows the grey person icon).
    // EWORLD / E-Chat Admin: the app shows the E-Chat Assistant greeting in chats with them.
    const safe = { ...rest, avatar: realAvatar(rest.avatar), ...(isAssistantAccount(user) ? { autoAssistant: true } : {}), ...(_security?.advanced?.screenshotBlock ? { contentProtected: true } : {}) };
    const isOwner = viewerId === user.id;
    // Chat settings and who someone blocked are private: only the person themself gets them.
    // Status privacy lists (who is excluded, close friends) too.
    if (isOwner) Object.assign(safe, { ...(chatSettings ? { chatSettings } : {}), ...(blockedUsers ? { blockedUsers } : {}), ...(statusPrivacy ? { statusPrivacy } : {}) });
    const viewer = viewerId ? this.getUserById(viewerId) : undefined;
    // Who someone left out ("My contacts except…") is private: only the person themself gets those lists.
    if (!isOwner && safe.privacySettings && typeof safe.privacySettings === 'object' && 'except' in safe.privacySettings) {
      const { except: _except, ...shared } = safe.privacySettings as Record<string, unknown>;
      void _except;
      safe.privacySettings = shared;
    }
    // Email and phone are private: only the person themself (and Echat admins) see them.
    const viewerIsAdmin = Boolean(viewer && (['developer', 'super_admin', 'admin'].includes(viewer.role) || (viewer as { isAdmin?: boolean }).isAdmin === true));
    if (!isOwner && !viewerIsAdmin) {
      delete (safe as { email?: string }).email;
      delete (safe as { phone?: string }).phone;
    }
    // Privacy > Last seen and online: hidden from people who may not see it (and from anyone who hides their own).
    if (!isOwner && !this.canSeePresence(user, viewerId)) {
      delete (safe as { isOnline?: boolean }).isOnline;
      delete (safe as { lastSeen?: number }).lastSeen;
    }
    // Privacy > Profile photo and About: the grey person icon / no About for people who may not see them.
    if (!isOwner) {
      if (!this.canSeePrivate(user, photoAudience(user), photoViewer, 'photo')) {
        safe.avatar = '';
        const v2 = (safe as { v2?: Record<string, unknown> }).v2;
        if (v2 && (v2.realAvatar || v2.avatarConfig)) (safe as { v2?: Record<string, unknown> }).v2 = { ...v2, realAvatar: undefined, avatarConfig: undefined, avatarMode: 'photo' };
      }
      if (!this.canSeePrivate(user, user.privacySettings?.aboutVisibility, photoViewer, 'about')) safe.bio = '';
    }
    const isFriend = Boolean(viewer && user.friends.includes(viewer.id) && viewer.friends.includes(user.id));
    if (!dob || isOwner || dobVisibility === 'public' || (dobVisibility === 'friends' && isFriend)) {
      return { ...safe, ...(dob ? { dob } : {}), dobVisibility };
    }
    if (dobVisibility === 'month_day_only') {
      return { ...safe, dobVisibility, ...(dob ? { dobMonthDay: dob.slice(5) } : {}) };
    }
    return { ...safe, dobVisibility };
  }

  /** true = sent now; 'already' = sent before or already friends (a repeat: no second notification); false = can't. */
  sendFriendRequest(fromUserId: string, toUserId: string): boolean | 'already' {
    if (fromUserId === toUserId) return false;
    const fromUser = this.getUserById(fromUserId);
    const toUser = this.getUserById(toUserId);
    if (!fromUser || !toUser) return false;
    if (fromUser.friends.includes(toUserId)) return 'already';
    if (fromUser.friendRequestsSent.includes(toUserId) && toUser.friendRequestsReceived.includes(fromUserId)) return 'already';
    if (!fromUser.friendRequestsSent.includes(toUserId)) fromUser.friendRequestsSent.push(toUserId);
    if (!toUser.friendRequestsReceived.includes(fromUserId)) toUser.friendRequestsReceived.push(fromUserId);
    this.addNotification({
      userId: toUserId,
      actorId: fromUserId,
      type: 'friend_request',
      message: `${fromUser.name} sent you a friend request.`,
      read: false
    });
    this.save();
    return true;
  }

  /** true = accepted now; 'already' = already friends (a repeat: no second notification); false = no request to accept. */
  acceptFriendRequest(userId: string, targetUserId: string): boolean | 'already' {
    const user = this.getUserById(userId);
    const targetUser = this.getUserById(targetUserId);
    if (!user || !targetUser) return false;
    if (user.friends.includes(targetUserId) && targetUser.friends.includes(userId)) return 'already';
    // Only a request this person really received can be accepted (never a friendship nobody asked for).
    if (!user.friendRequestsReceived.includes(targetUserId)) return false;
    user.friendRequestsReceived = user.friendRequestsReceived.filter(id => id !== targetUserId);
    targetUser.friendRequestsSent = targetUser.friendRequestsSent.filter(id => id !== userId);
    if (!user.friends.includes(targetUserId)) user.friends.push(targetUserId);
    if (!targetUser.friends.includes(userId)) targetUser.friends.push(userId);
    this.addNotification({
      userId: targetUserId,
      actorId: userId,
      type: 'friend_accept',
      message: `${user.name} accepted your friend request.`,
      read: false
    });
    this.save();
    return true;
  }

  rejectFriendRequest(userId: string, targetUserId: string): boolean {
    const user = this.getUserById(userId);
    const targetUser = this.getUserById(targetUserId);
    if (!user || !targetUser) return false;
    user.friendRequestsReceived = user.friendRequestsReceived.filter(id => id !== targetUserId);
    targetUser.friendRequestsSent = targetUser.friendRequestsSent.filter(id => id !== userId);
    this.save();
    return true;
  }

  unfriend(userId: string, friendId: string): boolean {
    const user = this.getUserById(userId);
    const friend = this.getUserById(friendId);
    if (!user || !friend) return false;
    user.friends = user.friends.filter(id => id !== friendId);
    friend.friends = friend.friends.filter(id => id !== userId);
    this.save();
    return true;
  }

  /** user_settings: save one setting (only when the value really changed; updated_at = when it changed). */
  setUserSetting(userId: string, name: string, value: string): boolean {
    if (!this.data.user_settings) this.data.user_settings = [];
    const id = `${userId}:${name}`;
    const row = this.data.user_settings.find(item => item.id === id);
    if (row && row.setting_value === value) return false;
    if (row) { row.setting_value = value; row.updated_at = Date.now(); }
    else this.data.user_settings.push({ id, user_id: userId, setting_name: name, setting_value: value, updated_at: Date.now() });
    this.save();
    return true;
  }
  getUserSettings(userId: string): UserSettingRow[] {
    return (this.data.user_settings || []).filter(item => item.user_id === userId);
  }

  isBlockedBetween(a: string, b: string): boolean {
    const ua = this.getUserById(a);
    const ub = this.getUserById(b);
    return Boolean(ua?.blockedUsers?.includes(b) || ub?.blockedUsers?.includes(a));
  }

  /** Public posts are visible to everyone; friends-only to the author's friends; only-me to the author. */
  canViewPost(post: Post, viewerId?: string): boolean {
    if (viewerId && post.authorId === viewerId) return true;
    if (viewerId && this.isBlockedBetween(post.authorId, viewerId)) return false;
    if (post.privacy === 'only_me') return false;
    // Security & Privacy > Posts / Reels: the person's choice is a ceiling for all their own posts / reels
    // (Page posts follow the Page). Only Me = nobody else sees them; Friends = only friends.
    if (!post.pageId) {
      const author = this.getUserById(post.authorId);
      const ceiling = post.isReel || post.type === 'reel' ? author?.privacySettings?.reelsAudience : author?.privacySettings?.postVisibility;
      if (ceiling === 'only_me') return false;
      if (ceiling === 'friends' && !(viewerId && author?.friends?.includes(viewerId))) return false;
    }
    if (post.privacy === 'friends') {
      return Boolean(viewerId && this.getUserById(post.authorId)?.friends?.includes(viewerId));
    }
    return true;
  }

  getPosts(viewerId?: string): Post[] {
    const isDev = Boolean(viewerId && this.getUserById(viewerId)?.role === 'developer');
    return this.data.posts
      .filter(p => p.type === 'post' && p.isReel !== true && p.videoType !== 'reel')
      .filter(p => (!p.isReported || isDev) && this.canViewPost(p, viewerId))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  getUserPosts(authorId: string, viewerId?: string): Post[] {
    return this.getPosts(viewerId).filter(post => post.authorId === authorId);
  }

  getUserReels(authorId: string, viewerId?: string): Post[] {
    return this.getReels(viewerId).filter(post => post.authorId === authorId);
  }

  getReels(viewerId?: string): Post[] {
    const isDev = Boolean(viewerId && this.getUserById(viewerId)?.role === 'developer');
    return this.data.posts
      .filter(p => (p.type === 'reel' || p.isReel === true || p.videoType === 'reel') && p.mediaType === 'video')
      .filter(p => (!p.isReported || isDev) && this.canViewPost(p, viewerId))
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  }

  recordPostView(postId: string, viewerId: string): Post | null {
    const post = this.getPostById(postId);
    if (!post || post.authorId === viewerId || !this.canViewPost(post, viewerId)) return post || null;
    const now = Date.now();
    if (!post.viewRecords) post.viewRecords = (post.views || []).map(userId => ({ userId, viewedAt: post.createdAt }));
    if (post.viewRecords.some(record => record.userId === viewerId && now - record.viewedAt < 24 * 60 * 60 * 1000)) return post;
    post.viewRecords.push({ userId: viewerId, viewedAt: now });
    post.views = [...new Set(post.viewRecords.map(record => record.userId))];
    post.viewsCount = post.viewRecords.length;
    this.save();
    return post;
  }

  getPostViewRecords(postId: string): { userId: string; viewedAt: number }[] {
    const post = this.getPostById(postId);
    if (!post) return [];
    const records = post.viewRecords ?? (post.views || []).map(userId => ({ userId, viewedAt: post.createdAt }));
    return [...records].sort((a, b) => b.viewedAt - a.viewedAt);
  }

  // ---------- Saved posts (bookmarks) ----------
  /** Save / unsave a post. `want` = the state the app asks for (safe to repeat); without it, it flips (older apps). */
  toggleSavedPost(userId: string, postId: string, want?: boolean): { saved: boolean; savedPosts: string[] } | null {
    const user = this.getUserById(userId);
    const post = this.getPostById(postId);
    if (!user || !post || !this.canViewPost(post, userId)) return null;
    const list = user.savedPosts ?? [];
    const now = list.includes(postId);
    const saved = want ?? !now;
    if (saved === now) return { saved, savedPosts: list }; // already so: nothing changes
    user.savedPosts = saved ? [postId, ...list] : list.filter(id => id !== postId);
    this.save();
    return { saved, savedPosts: user.savedPosts };
  }

  getSavedPosts(userId: string): Post[] {
    const ids = this.getUserById(userId)?.savedPosts ?? [];
    return ids
      .map(id => this.getPostById(id))
      .filter((p): p is Post => Boolean(p) && this.canViewPost(p as Post, userId));
  }

  // ---------- Trending topics (hashtags in the last 7 days) ----------
  getTrendingTags(limit = 8, viewerId?: string): { tag: string; count: number }[] {
    const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const counts = new Map<string, number>();
    for (const p of this.data.posts) {
      if (p.createdAt < since || !this.canViewPost(p, viewerId)) continue;
      const seen = new Set<string>();
      for (const m of (p.content || '').matchAll(/#([\p{L}\p{N}_]{2,40})/gu)) {
        const tag = m[1].toLowerCase();
        if (seen.has(tag)) continue;
        seen.add(tag);
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, limit);
  }

  getPostById(id: string): Post | undefined {
    return this.data.posts.find(p => p.id === id);
  }

  assignPostPageIdentity(postId: string, pageId: string): void {
    const post = this.getPostById(postId);
    if (!post) return;
    post.pageId = pageId;
    this.save();
  }

  createPost(
    authorId: string,
    content: string,
    mediaUrl?: string,
    mediaType?: 'image' | 'video' | 'audio',
    feeling?: string,
    privacy: 'public' | 'friends' | 'only_me' = 'public',
    extras: { id?: string; taggedUserIds?: string[]; sharedPostId?: string; sharedFrom?: Post['sharedFrom']; mediaUrls?: string[]; images?: string[]; imagesCount?: number; v2?: Post['v2']; type?: 'post' | 'reel' | 'story'; isReel?: boolean; thumbnailUrl?: string; mediaDuration?: number; mediaSize?: number } = {}
  ): Post {
    const newPost: Post = {
      id: extras.id || ('post_' + crypto.randomBytes(6).toString('hex')),
      authorId,
      type: extras.type || 'post',
      isReel: extras.isReel ?? extras.type === 'reel',
      content,
      mediaUrl,
      ...(extras.mediaUrls?.length ? { mediaUrls: extras.mediaUrls.slice(0, 12) } : {}),
      ...(extras.images?.length ? { images: extras.images.slice(0, 12) } : {}),
      ...(Number.isFinite(extras.imagesCount) ? { imagesCount: Math.max(0, Math.min(12, Number(extras.imagesCount))) } : {}),
      ...(extras.v2 ? { v2: extras.v2 } : {}),
      mediaType,
      ...(extras.thumbnailUrl ? { thumbnailUrl: extras.thumbnailUrl } : {}),
      ...(Number.isFinite(extras.mediaDuration) ? { mediaDuration: extras.mediaDuration } : {}),
      ...(Number.isFinite(extras.mediaSize) ? { mediaSize: extras.mediaSize } : {}),
      feeling,
      privacy,
      reactions: [],
      comments: [],
      sharesCount: 0,
      viewsCount: 0,
      views: [],
      isReported: false,
      createdAt: Date.now(),
      ...(extras.taggedUserIds && extras.taggedUserIds.length > 0 && { taggedUserIds: extras.taggedUserIds }),
      ...(extras.sharedPostId && { sharedPostId: extras.sharedPostId }),
      ...(extras.sharedFrom && { sharedFrom: extras.sharedFrom })
    };
    this.data.posts.unshift(newPost);
    this.save();
    return newPost;
  }

  /** Sets my reaction exactly (on = this type, off = none). Safe to send twice: same result. */
  setReaction(postId: string, userId: string, type: ReactionType, on: boolean): Post | null {
    const post = this.getPostById(postId);
    if (!post) return null;
    if (!post.reactions) post.reactions = [];
    const existing = post.reactions.find(r => r.userId === userId);
    if (!on) { if (!existing) return post; post.reactions = post.reactions.filter(r => r.userId !== userId); }
    else if (existing) { if (existing.type === type) return post; existing.type = type; existing.createdAt = Date.now(); }
    else post.reactions.push({ userId, type, createdAt: Date.now() });
    this.save();
    return post;
  }

  /** Like / unlike a comment on a feed post (exact state, safe to repeat). */
  setCommentLike(postId: string, commentId: string, userId: string, liked: boolean): Comment | null {
    const comment = this.getPostById(postId)?.comments?.find(item => item.id === commentId);
    if (!comment) return null;
    const likes = new Set(Array.isArray(comment.likes) ? comment.likes : []);
    if (liked) likes.add(userId); else likes.delete(userId);
    comment.likes = [...likes];
    this.save();
    return comment;
  }

  toggleReaction(postId: string, userId: string, type: ReactionType): Post | null {
    const post = this.getPostById(postId);
    if (!post) return null;
    if (!post.reactions) post.reactions = [];
    const existingIndex = post.reactions.findIndex(r => r.userId === userId);
    if (existingIndex > -1) {
      if (post.reactions[existingIndex].type === type) {
        post.reactions.splice(existingIndex, 1);
      } else {
        post.reactions[existingIndex].type = type;
        post.reactions[existingIndex].createdAt = Date.now();
      }
    } else {
      post.reactions.push({ userId, type, createdAt: Date.now() });
      // The "liked your post" notification is sent by the /react route (once, with the live alert).
    }
    this.save();
    return post;
  }

  /** Saves who is @mentioned in a post (commentId empty) or in one of its comments. */
  setMentions(postId: string, commentId: string, mentions: { id: string; name: string }[]): void {
    const post = this.getPostById(postId);
    if (!post) return;
    if (!commentId) post.mentions = mentions;
    else { const comment = post.comments?.find(item => item.id === commentId); if (!comment) return; comment.mentions = mentions; }
    this.save();
  }

  addComment(postId: string, authorId: string, content: string, audio?: { url: string; duration: number }, parentId?: string, id?: string): { post: Post; comment: Comment } | null {
    const post = this.getPostById(postId);
    if (!post) return null;
    if (!post.comments) post.comments = [];
    const comment: Comment = {
      id: id || ('comment_' + crypto.randomBytes(6).toString('hex')),
      postId,
      authorId,
      content,
      createdAt: Date.now(),
      likes: [],
      ...(audio ? { audioUrl: audio.url, audioDuration: audio.duration } : {}),
      ...(parentId ? { parentId } : {})
    };
    post.comments.push(comment);
    // The "commented on your post" notification is sent by the /comment route (with the live alert).
    this.save();
    return { post, comment };
  }

  /** A share was saved: the count is the real number of shared posts (never just +1). */
  sharePost(postId: string): boolean {
    const post = this.getPostById(postId);
    if (!post) return false;
    this.recountShares();
    return true;
  }

  /**
   * Share counts = how many saved posts share each post (what "People who shared this" lists), like
   * Facebook. Fixes older counts that included taps on WhatsApp / Facebook links, and drops shares whose
   * post was deleted. One pass over the posts. Returns how many posts changed.
   */
  recountShares(save = true): number {
    const counts = new Map<string, number>();
    const add = (key: string) => counts.set(key, (counts.get(key) || 0) + 1);
    const placeKey = (kind: string, placeId: string, postId: string) => `${kind}:${placeId}:${postId}`;
    // Page / Group posts are counted by where they were shared to: a profile, a Page or a Group
    // (only shares people can see: pending group posts count once approved).
    const countPlaceShare = (shared?: { kind: string; placeId: string; postId: string }) => { if (shared?.postId) add(placeKey(shared.kind, shared.placeId, shared.postId)); };
    for (const post of this.data.posts) {
      if (post.sharedPostId) add(post.sharedPostId);
      countPlaceShare(post.sharedFrom);
    }
    const places: { kind: 'page' | 'group'; place: Page | Group }[] = [
      ...(this.data.pages || []).map(place => ({ kind: 'page' as const, place })),
      ...(this.data.groups || []).map(place => ({ kind: 'group' as const, place }))
    ];
    for (const { place } of places) for (const post of (place.posts || []) as (PagePost | GroupPost)[]) if ((post.status || 'approved') === 'approved') countPlaceShare(post.sharedFrom);
    let changed = 0;
    for (const post of this.data.posts) {
      const real = counts.get(post.id) || 0;
      if ((post.sharesCount || 0) !== real) { post.sharesCount = real; changed += 1; }
    }
    for (const { kind, place } of places) for (const post of (place.posts || []) as (PagePost | GroupPost)[]) {
      const real = counts.get(placeKey(kind, place.id, post.id)) || 0;
      if ((post.sharesCount || 0) !== real) { post.sharesCount = real; changed += 1; }
    }
    if (changed && save) this.save();
    return changed;
  }

  reportPost(postId: string, reason: string): boolean {
    const post = this.getPostById(postId);
    if (!post) return false;
    post.isReported = true;
    post.reportReason = reason;
    this.save();
    return true;
  }

  dismissReport(postId: string): boolean {
    const post = this.getPostById(postId);
    if (!post) return false;
    post.isReported = false;
    delete post.reportReason;
    this.save();
    return true;
  }

  deletePost(postId: string, requesterId: string): boolean {
    const post = this.getPostById(postId);
    if (!post) return false;
    const requester = this.getUserById(requesterId);
    const isDev = requester?.role === 'developer';
    if (post.authorId !== requesterId && !isDev) return false;
    this.data.posts = this.data.posts.filter(p => p.id !== postId);
    // A deleted shared post no longer counts on the original.
    if (post.sharedPostId || post.sharedFrom) this.recountShares(false);
    this.save();
    return true;
  }

  updatePost(
    postId: string,
    requesterId: string,
    updates: { content?: string; privacy?: 'public' | 'friends' | 'only_me'; feeling?: string }
  ): Post | null {
    const post = this.getPostById(postId);
    if (!post || post.authorId !== requesterId) return null; // only the author may edit
    if (updates.content !== undefined) post.content = updates.content;
    if (updates.privacy) post.privacy = updates.privacy;
    if (updates.feeling !== undefined) post.feeling = updates.feeling || undefined;
    post.editedAt = Date.now();
    this.save();
    return post;
  }

  getReportedPosts(): Post[] {
    return this.data.posts.filter(p => p.isReported);
  }

  getActiveStories(): Story[] {
    const now = Date.now();
    return this.data.stories
      .filter(s => s.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  createStory(
    authorId: string,
    type: 'text' | 'image' | 'video',
    mediaUrl?: string,
    text?: string,
    backgroundGradient?: string,
    extra: Partial<Story> = {}
  ): Story {
    const now = Date.now();
    const story: Story = {
      ...extra,
      id: extra.id || ('story_' + crypto.randomBytes(6).toString('hex')),
      authorId,
      type,
      mediaUrl,
      text,
      backgroundGradient,
      viewers: [],
      createdAt: now,
      expiresAt: now + 24 * 60 * 60 * 1000
    };
    this.data.stories.unshift(story);
    this.save();
    return story;
  }

  /** A story made by the server (shared post, reshared status) with its audience already decided. */
  addStory(story: Story): Story {
    const existing = story.requestKey ? this.data.stories.find(item => item.requestKey === story.requestKey && item.authorId === story.authorId) : undefined;
    if (existing) return existing;
    this.data.stories.unshift(story);
    this.save();
    return story;
  }

  viewStory(storyId: string, userId: string): boolean {
    const story = this.data.stories.find(s => s.id === storyId);
    if (!story) return false;
    if (!story.viewers.some(v => v.userId === userId)) {
      story.viewers.push({ userId, viewedAt: Date.now() });
      this.save();
    }
    return true;
  }

  getStoryById(storyId: string): Story | undefined {
    return this.data.stories.find(s => s.id === storyId);
  }

  getConversation(userA: string, userB: string): Message[] {
    return this.data.messages
      .filter(m =>
        (m.senderId === userA && m.receiverId === userB) ||
        (m.senderId === userB && m.receiverId === userA)
      )
      .filter(message => !message.deletedFor?.includes(userA))
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(message => { const visible = { ...message }; delete visible.editHistory; delete visible.deletedFor; return visible; });
  }

  deleteMessageForUser(messageId: string, userId: string): boolean {
    const message = this.data.messages.find(item => item.id === messageId && (item.senderId === userId || item.receiverId === userId));
    if (!message) return false;
    message.deletedFor = Array.from(new Set([...(message.deletedFor || []), userId]));
    this.save();
    return true;
  }

  getConversationPartners(userId: string): string[] {
    const partners = new Set<string>();
    for (const message of this.data.messages) {
      if (message.senderId === userId) partners.add(message.receiverId);
      else if (message.receiverId === userId) partners.add(message.senderId);
    }
    return [...partners];
  }

  addMessage(msg: Omit<Message, 'id' | 'createdAt' | 'status'> & { status?: 'sent' | 'delivered' | 'seen' }): Message {
    const convId = msg.conversationId || [msg.senderId, msg.receiverId].sort().join('_');
    const newMsg: Message = {
      id: 'msg_' + crypto.randomBytes(6).toString('hex'),
      conversationId: convId,
      senderId: msg.senderId,
      receiverId: msg.receiverId,
      text: msg.text,
      mediaUrl: msg.mediaUrl,
      mediaType: msg.mediaType,
      audioDuration: msg.audioDuration,
      attachments: msg.attachments?.slice(0, 10),
      status: msg.status || 'sent',
      createdAt: Date.now()
    };
    this.data.messages.push(newMsg);
    this.save();
    return newMsg;
  }

  editMessage(messageId: string, senderId: string, text: string): Message | null {
    const message = this.data.messages.find(item => item.id === messageId && item.senderId === senderId);
    if (!message || !message.text || message.mediaUrl || message.mediaType || message.attachments?.length || Date.now() - message.createdAt > 15 * 60 * 1000) return null;
    message.editHistory = [...(message.editHistory || []), { text: message.text, editedAt: Date.now() }];
    message.text = text;
    message.editedAt = Date.now();
    this.save();
    return message;
  }

  updateMessageStatus(messageId: string, status: 'delivered' | 'seen'): Message | null {
    const msg = this.data.messages.find(m => m.id === messageId);
    if (!msg) return null;
    msg.status = status;
    this.save();
    return msg;
  }

  /** Every message in the older chat store for this person (story replies, missed calls, orders, game invites...). */
  listLegacyMessagesForUser(userId: string): Message[] {
    return this.data.messages.filter(m => (m.senderId === userId || m.receiverId === userId) && !m.deletedFor?.includes(userId));
  }

  /** Unread messages in the older chat store (the newer /api/dm store is counted separately). */
  countUnreadLegacyMessages(userId: string): number {
    return this.data.messages.filter(m => m.receiverId === userId && m.status !== 'seen' && !m.deletedFor?.includes(userId)).length;
  }

  /** People with older-store messages to this person not seen yet (Read all). */
  legacyUnreadSenders(userId: string): string[] {
    return [...new Set(this.data.messages.filter(m => m.receiverId === userId && m.status !== 'seen' && !m.deletedFor?.includes(userId)).map(m => m.senderId))];
  }

  markConversationSeen(viewerId: string, partnerId: string): void {
    let changed = false;
    for (const msg of this.data.messages) {
      if (msg.senderId === partnerId && msg.receiverId === viewerId && msg.status !== 'seen') {
        msg.status = 'seen';
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** The live notifications array (for in-place updates such as "Live ended"). */
  getAllNotificationsRef(): Notification[] {
    return this.data.notifications;
  }

  /** Persist after in-place notification edits. */
  saveNotifications(): void {
    this.save();
  }

  getNotifications(userId: string): Notification[] {
    return this.data.notifications
      .filter(n => n.userId === userId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** One rolling notification per sender: new messages update it instead of flooding the bell. */
  upsertMessageNotification(userId: string, actorId: string, message: string): Notification {
    const existing = this.data.notifications.find(
      n => n.userId === userId && n.actorId === actorId && n.type === 'message' && !n.read
    );
    if (existing) {
      existing.message = message;
      existing.createdAt = Date.now();
      this.save();
      return existing;
    }
    return this.addNotification({ userId, actorId, type: 'message', message, targetId: actorId, read: false });
  }

  markMessageNotificationsRead(userId: string, actorId: string): void {
    let changed = false;
    for (const n of this.data.notifications) {
      if (n.userId === userId && n.actorId === actorId && n.type === 'message' && !n.read) {
        n.read = true;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  addNotification(notif: Omit<Notification, 'id' | 'createdAt'>): Notification {
    const newNotif: Notification = {
      id: 'notif_' + crypto.randomBytes(6).toString('hex'),
      ...notif,
      createdAt: Date.now()
    };
    this.data.notifications.unshift(newNotif);
    if (this.data.notifications.length > 500) {
      this.data.notifications = this.data.notifications.slice(0, 500);
    }
    this.save();
    return newNotif;
  }

  /** Mark only these notifications read (the one the person tapped). */
  markNotificationsReadByIds(userId: string, ids: string[]): void {
    const wanted = new Set(ids);
    let changed = false;
    for (const notif of this.data.notifications) {
      if (notif.userId === userId && !notif.read && wanted.has(notif.id)) { notif.read = true; changed = true; }
    }
    if (changed) this.save();
  }

  markNotificationsRead(userId: string, exceptTypes: string[] = []): void {
    let changed = false;
    for (const notif of this.data.notifications) {
      if (notif.userId === userId && !notif.read && !exceptTypes.includes(notif.type)) {
        notif.read = true;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** Facebook style: opening the list clears the badge, but each one stays "new" (highlighted) until tapped. */
  markNotificationsSeen(userId: string, exceptTypes: string[] = []): void {
    let changed = false;
    for (const notif of this.data.notifications) {
      if (notif.userId === userId && !notif.read && !notif.seen && !exceptTypes.includes(notif.type)) {
        notif.seen = true;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  createPasswordResetToken(email: string): string {
    const token = crypto.randomBytes(16).toString('hex');
    const expiresAt = Date.now() + 60 * 60 * 1000;
    if (!this.data.passwordResetTokens) this.data.passwordResetTokens = [];
    this.data.passwordResetTokens = this.data.passwordResetTokens.filter(t => t.email !== email);
    this.data.passwordResetTokens.push({ token, email, expiresAt });
    this.save();
    return token;
  }

  verifyAndResetPassword(token: string, newPassword: string): boolean {
    if (!this.data.passwordResetTokens) return false;
    const item = this.data.passwordResetTokens.find(t => t.token === token && t.expiresAt > Date.now());
    if (!item) return false;
    const user = this.getUserByEmail(item.email);
    if (!user) return false;
    user.passwordHash = hashPassword(newPassword);
    this.data.passwordResetTokens = this.data.passwordResetTokens.filter(t => t.token !== token);
    this.save();
    return true;
  }

  // ---------- Admin: audit trail ----------
  addAuditLog(entry: Omit<AuditLog, 'id' | 'createdAt'>): AuditLog {
    if (!this.data.auditLogs) this.data.auditLogs = [];
    const log: AuditLog = { id: 'log_' + crypto.randomBytes(6).toString('hex'), createdAt: Date.now(), ...entry };
    this.data.auditLogs.unshift(log);
    // Keep the newest 2000 admin actions and, separately, the newest 3000 email security events,
    // so one kind can never push the other out.
    const isEmail = (item: AuditLog) => item.action.startsWith('email.');
    let emails = 0, others = 0;
    this.data.auditLogs = this.data.auditLogs.filter(item => (isEmail(item) ? ++emails <= 3000 : ++others <= 2000));
    this.save();
    return log;
  }

  getAuditLogs(limit = 200): AuditLog[] {
    return (this.data.auditLogs || []).slice(0, Math.max(1, Math.min(limit, 1000)));
  }

  toggleVerified(userId: string): User | null {
    const user = this.getUserById(userId);
    if (!user) return null;
    user.isVerified = !user.isVerified;
    this.save();
    return user;
  }

  /** Everyone gets one announcement notification (the sender and blocked accounts are skipped). */
  createAnnouncement(actorId: string, message: string): Notification[] {
    const created: Notification[] = [];
    for (const u of this.data.users) {
      if (u.id === actorId || u.isBlocked) continue;
      created.push(this.addNotification({ userId: u.id, actorId, type: 'announcement', message, read: false }));
    }
    return created;
  }

  // ---------- Admin: analytics ----------
  getAnalytics(days = 14) {
    const n = Math.max(7, Math.min(days, 60));
    const dayKey = (t: number) => new Date(t).toISOString().slice(0, 10);
    const buckets = new Map<string, { date: string; signups: number; posts: number; messages: number; stories: number }>();
    for (let i = n - 1; i >= 0; i--) {
      const date = dayKey(Date.now() - i * 86400000);
      buckets.set(date, { date, signups: 0, posts: 0, messages: 0, stories: 0 });
    }
    const bump = (t: number, field: 'signups' | 'posts' | 'messages' | 'stories') => {
      const b = buckets.get(dayKey(t));
      if (b) b[field] += 1;
    };
    this.data.users.forEach(u => bump(u.createdAt, 'signups'));
    this.data.posts.forEach(p => bump(p.createdAt, 'posts'));
    this.data.messages.forEach(m => bump(m.createdAt, 'messages'));
    this.data.stories.forEach(s => bump(s.createdAt, 'stories'));

    const reactionCounts = new Map<string, number>();
    for (const p of this.data.posts) for (const r of p.reactions) reactionCounts.set(r.type, (reactionCounts.get(r.type) ?? 0) + 1);

    const authorCounts = new Map<string, number>();
    for (const p of this.data.posts) authorCounts.set(p.authorId, (authorCounts.get(p.authorId) ?? 0) + 1);

    const topPosts = [...this.data.posts]
      .map(p => ({
        id: p.id,
        snippet: (p.content || (p.mediaUrl ? '[photo/video]' : '')).slice(0, 90),
        authorName: this.getUserById(p.authorId)?.name ?? 'Former User',
        reactions: p.reactions.length,
        comments: p.comments.length,
        shares: p.sharesCount || 0,
        score: p.reactions.length + p.comments.length * 2 + (p.sharesCount || 0) * 3
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    const topAuthors = [...authorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([id, posts]) => {
        const u = this.getUserById(id);
        return { id, name: u?.name ?? 'Former User', avatar: u?.avatar ?? '', posts };
      });

    return {
      days: [...buckets.values()],
      reactions: [...reactionCounts.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
      topPosts,
      topAuthors,
      verifiedUsers: this.data.users.filter(u => u.isVerified).length,
      developers: this.data.users.filter(u => u.role === 'developer').length,
      totals: {
        users: this.data.users.length,
        posts: this.data.posts.length,
        messages: this.data.messages.length,
        stories: this.data.stories.length,
        pages: this.data.pages?.length ?? 0,
        groups: this.data.groups?.length ?? 0,
        events: this.data.events?.length ?? 0
      }
    };
  }

  getAdminStats(activeSocketsCount: number): AdminStats {
    const totalUsers = this.data.users.length;
    const onlineUsers = this.data.users.filter(u => u.isOnline).length;
    const blockedUsers = this.data.users.filter(u => u.isBlocked).length;
    const totalPosts = this.data.posts.length;
    const totalMessages = this.data.messages.length;
    const totalStories = this.data.stories.length;
    const pendingReports = this.data.posts.filter(p => p.isReported).length;
    const uptimeSeconds = Math.floor((Date.now() - this.startTime) / 1000);

    return {
      totalUsers,
      onlineUsers,
      blockedUsers,
      totalPosts,
      totalMessages,
      totalStories,
      pendingReports,
      activeSockets: activeSocketsCount,
      uptimeSeconds
    };
  }

  // --- PAGES ---
  getPages(): Page[] {
    if (!this.data.pages) this.data.pages = [];
    return this.data.pages.sort((a, b) => b.createdAt - a.createdAt);
  }

  getPageById(id: string): Page | undefined {
    return this.getPages().find(p => p.id === id);
  }

  createPage(data: { name: string; category: string; bio: string; cover: string; avatar?: string; ownerId: string; ownerName?: string }): Page {
    if (!this.data.pages) this.data.pages = [];
    const newPage: Page = {
      id: 'page_' + crypto.randomBytes(6).toString('hex'),
      name: data.name,
      category: data.category || 'General',
      bio: data.bio || '',
      cover: data.cover || '',
      avatar: realAvatar(data.avatar),
      ownerId: data.ownerId,
      ownerName: data.ownerName || 'Creator',
      followers: [data.ownerId],
      likes: [data.ownerId],
      posts: [],
      createdAt: Date.now()
    };
    this.data.pages.unshift(newPage);
    this.save();
    return newPage;
  }

  updatePage(
    pageId: string,
    updates: { name?: string; category?: string; bio?: string; avatar?: string; cover?: string; postApproval?: boolean }
  ): Page | null {
    const page = this.getPageById(pageId);
    if (!page) return null;
    if (updates.name !== undefined) page.name = updates.name;
    if (updates.category !== undefined) page.category = updates.category;
    if (updates.bio !== undefined) page.bio = updates.bio;
    if (updates.avatar !== undefined) page.avatar = updates.avatar;
    if (updates.cover !== undefined) page.cover = updates.cover;
    if (updates.postApproval !== undefined) page.postApproval = updates.postApproval;
    this.save();
    return page;
  }

  updateGroup(
    groupId: string,
    updates: { name?: string; description?: string; privacy?: 'public' | 'private'; avatar?: string; cover?: string; postApproval?: boolean }
  ): Group | null {
    const group = this.getGroupById(groupId);
    if (!group) return null;
    if (updates.name !== undefined) group.name = updates.name;
    if (updates.description !== undefined) group.description = updates.description;
    if (updates.privacy !== undefined) group.privacy = updates.privacy;
    if (updates.avatar !== undefined) group.avatar = updates.avatar;
    if (updates.cover !== undefined) group.cover = updates.cover;
    if (updates.postApproval !== undefined) group.postApproval = updates.postApproval;
    this.save();
    return group;
  }

  togglePageFollow(pageId: string, userId: string): Page | null {
    const page = this.getPageById(pageId);
    if (!page) return null;
    if (!page.followers) page.followers = [];
    if (page.followers.includes(userId)) {
      page.followers = page.followers.filter(id => id !== userId);
    } else {
      page.followers.push(userId);
    }
    this.save();
    return page;
  }

  togglePageLike(pageId: string, userId: string): Page | null {
    const page = this.getPageById(pageId);
    if (!page) return null;
    if (!page.likes) page.likes = [];
    if (page.likes.includes(userId)) {
      page.likes = page.likes.filter(id => id !== userId);
    } else {
      page.likes.push(userId);
    }
    this.save();
    return page;
  }

  addPagePost(pageId: string, postData: { id?: string; authorId: string; content: string; mediaUrl?: string; mediaType?: 'image' | 'video'; images?: string[]; status?: 'approved' | 'pending'; authorName?: string; authorAvatar?: string; sharedFrom?: PagePost['sharedFrom'] }): PagePost | null {
    const page = this.getPageById(pageId);
    if (!page) return null;
    if (!page.posts) page.posts = [];
    const newPost: PagePost = {
      id: postData.id || ('ppost_' + crypto.randomBytes(6).toString('hex')),
      pageId,
      authorId: postData.authorId,
      ...(postData.authorName ? { authorName: postData.authorName, authorAvatar: postData.authorAvatar || '' } : {}),
      status: postData.status || 'approved',
      content: postData.content,
      mediaUrl: postData.mediaUrl,
      mediaType: postData.mediaType,
      ...(postData.images?.length ? { images: postData.images } : {}),
      ...(postData.sharedFrom ? { sharedFrom: postData.sharedFrom } : {}),
      likes: [],
      comments: [],
      createdAt: Date.now()
    };
    page.posts.unshift(newPost);
    this.save();
    return newPost;
  }

  // --- GROUPS ---
  getGroups(): Group[] {
    if (!this.data.groups) this.data.groups = [];
    return this.data.groups.sort((a, b) => b.createdAt - a.createdAt);
  }

  getGroupById(id: string): Group | undefined {
    return this.getGroups().find(g => g.id === id);
  }

  createGroup(data: { name: string; privacy: 'public' | 'private'; cover: string; description: string; avatar?: string; ownerId: string; ownerName?: string }): Group {
    if (!this.data.groups) this.data.groups = [];
    const newGroup: Group = {
      id: 'group_' + crypto.randomBytes(6).toString('hex'),
      name: data.name,
      privacy: data.privacy || 'public',
      cover: data.cover || 'https://images.unsplash.com/photo-1522071820081-009f0129c71c?auto=format&fit=crop&w=1200&q=80',
      description: data.description || '',
      avatar: realAvatar(data.avatar),
      ownerId: data.ownerId,
      ownerName: data.ownerName || 'Community Leader',
      members: [data.ownerId],
      posts: [],
      createdAt: Date.now()
    };
    this.data.groups.unshift(newGroup);
    this.save();
    return newGroup;
  }

  joinGroup(groupId: string, userId: string): Group | null {
    const group = this.getGroupById(groupId);
    if (!group) return null;
    if (!group.members) group.members = [];
    if (!group.members.includes(userId)) {
      group.members.push(userId);
      this.save();
    }
    return group;
  }

  leaveGroup(groupId: string, userId: string): Group | null {
    const group = this.getGroupById(groupId);
    if (!group) return null;
    if (!group.members) group.members = [];
    group.members = group.members.filter(id => id !== userId);
    this.save();
    return group;
  }

  addGroupPost(groupId: string, postData: { id?: string; authorId: string; authorName: string; authorAvatar: string; content: string; mediaUrl?: string; mediaType?: 'image' | 'video'; images?: string[]; status?: 'approved' | 'pending'; sharedFrom?: GroupPost['sharedFrom'] }): GroupPost | null {
    const group = this.getGroupById(groupId);
    if (!group) return null;
    if (!group.posts) group.posts = [];
    // The route decides (Post approval ON: members' posts wait for the owner). Owner posts are always live.
    const status: 'approved' | 'pending' = group.ownerId === postData.authorId ? 'approved' : (postData.status || 'pending');
    const newPost: GroupPost = {
      id: postData.id || ('gpost_' + crypto.randomBytes(6).toString('hex')),
      groupId,
      authorId: postData.authorId,
      authorName: postData.authorName,
      authorAvatar: postData.authorAvatar,
      content: postData.content,
      mediaUrl: postData.mediaUrl,
      mediaType: postData.mediaType,
      ...(postData.images?.length ? { images: postData.images } : {}),
      ...(postData.sharedFrom ? { sharedFrom: postData.sharedFrom } : {}),
      status,
      likes: [],
      comments: [],
      createdAt: Date.now()
    };
    group.posts.unshift(newPost);
    this.save();
    return newPost;
  }

  approveGroupPost(groupId: string, postId: string, userId: string): boolean {
    const group = this.getGroupById(groupId);
    if (!group) return false;
    // Only owner or admin can approve
    const user = this.getUserById(userId);
    if (group.ownerId !== userId && user?.role !== 'developer') return false;
    const post = group.posts?.find(p => p.id === postId);
    if (!post) return false;
    post.status = 'approved';
    this.recountShares(false);
    this.save();
    return true;
  }

  /** Save after changing a Page / Group post in place (edit, like, comment, share). */
  savePlaceChanges(): void {
    // A Page / Group post may have been shared or deleted: keep share counts real.
    this.recountShares(false);
    this.save();
  }

  /** Take a Page / Group out (with the main-feed posts made as that Page). Returns what was removed. */
  removePlace(kind: 'page' | 'group', id: string): { place: Page | Group; feedPosts: Post[] } | null {
    const list = (kind === 'page' ? this.data.pages : this.data.groups) as (Page | Group)[];
    const place = list.find(item => item.id === id);
    if (!place) return null;
    if (kind === 'page') this.data.pages = this.data.pages.filter(item => item.id !== id);
    else this.data.groups = this.data.groups.filter(item => item.id !== id);
    const feedPosts = kind === 'page' ? this.data.posts.filter(post => post.pageId === id) : [];
    if (feedPosts.length) this.data.posts = this.data.posts.filter(post => post.pageId !== id);
    this.recountShares(false);
    this.save();
    return { place, feedPosts };
  }

  // ----- Call history (Echat Chat > Calls) -----
  /** A new 1-to-1 call starts ringing (older live-connection path). */
  addCallLog(entry: Omit<CallLog, 'id' | 'status' | 'startedAt'>): CallLog {
    const log: CallLog = { ...entry, id: 'call_' + crypto.randomBytes(8).toString('hex'), status: 'ringing', startedAt: Date.now() };
    this.data.callLogs = [log, ...(this.data.callLogs || [])];
    this.save();
    return log;
  }

  updateCallLog(id: string, patch: Partial<Pick<CallLog, 'status' | 'answeredAt' | 'endedAt' | 'duration'>>): void {
    const log = (this.data.callLogs || []).find(item => item.id === id);
    if (!log) return;
    Object.assign(log, patch);
    this.save();
  }

  getCallLog(id: string): CallLog | undefined {
    return (this.data.callLogs || []).find(item => item.id === id);
  }

  /**
   * Save one call by its id: a new row, or the same row updated (never a second row for one call).
   * Returns true when something changed.
   */
  upsertCallLog(log: CallLog): boolean {
    const list = this.data.callLogs || (this.data.callLogs = []);
    const index = list.findIndex(item => item.id === log.id);
    // "Silenced" is decided once by this server (not in the phones' Firestore copy): a re-read keeps it.
    if (index >= 0 && list[index].silenced && log.silenced === undefined) log = { ...log, silenced: true };
    if (index >= 0) {
      const fields: (keyof CallLog)[] = ['callerId', 'receiverId', 'callType', 'startedAt', 'status', 'answeredAt', 'endedAt', 'duration', 'reason', 'callerName', 'receiverName', 'silenced'];
      if (fields.every(field => list[index][field] === log[field]) && JSON.stringify(list[index].group ?? null) === JSON.stringify(log.group ?? null)) return false;
      list[index] = { ...log, updatedAt: Date.now() };
    } else {
      list.push({ ...log, updatedAt: Date.now() });
    }
    list.sort((a, b) => b.startedAt - a.startedAt);
    this.save();
    return true;
  }

  /** This person's calls, newest first (callers, receivers and group call participants only, never anyone else). */
  callLogsFor(userId: string, limit = 100, before?: number): CallLog[] {
    return (this.data.callLogs || [])
      .filter(item => (item.callerId === userId || item.receiverId === userId || Boolean(item.group?.participants.some(person => person.id === userId))) && (before === undefined || item.startedAt < before))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit);
  }

  // ----- Echat Chat groups -----
  getChatGroup(id: string): ChatGroup | undefined {
    return (this.data.chatGroups || []).find(group => group.id === id);
  }

  /** Groups this person is in. */
  chatGroupsFor(userId: string): ChatGroup[] {
    return (this.data.chatGroups || []).filter(group => group.members.includes(userId));
  }

  addChatGroup(group: ChatGroup): ChatGroup {
    this.data.chatGroups = [group, ...(this.data.chatGroups || [])];
    this.save();
    return group;
  }

  /** Change a group (the change function edits it in place), then save. */
  changeChatGroup(id: string, change: (group: ChatGroup) => void): ChatGroup | undefined {
    const group = this.getChatGroup(id);
    if (!group) return undefined;
    change(group);
    group.updatedAt = Date.now();
    this.save();
    return group;
  }

  async deleteChatGroup(id: string): Promise<void> {
    this.data.chatGroups = (this.data.chatGroups || []).filter(group => group.id !== id);
    if (this.driver?.deleteGroupMessages) await this.driver.deleteGroupMessages(id);
    else this.data.groupMessages = (this.data.groupMessages || []).filter(message => message.groupId !== id);
    this.save();
  }

  private localGroupMessages(): GroupMessageRecord[] {
    if (!this.data.groupMessages) this.data.groupMessages = [];
    return this.data.groupMessages;
  }

  /** The newest `limit` messages after `since`, oldest first. */
  async listGroupMessages(groupId: string, since: number, limit: number, before = 0): Promise<GroupMessageRecord[]> {
    if (this.driver?.listGroupMessages) return this.driver.listGroupMessages(groupId, since, limit, before);
    return this.localGroupMessages().filter(m => m.groupId === groupId && m.createdAt > since && (!before || m.createdAt < before)).sort((a, b) => a.createdAt - b.createdAt).slice(-limit);
  }

  async insertGroupMessage(message: GroupMessageRecord): Promise<void> {
    if (this.driver?.insertGroupMessage) return this.driver.insertGroupMessage(message);
    const list = this.localGroupMessages();
    if (list.some(m => m._id === message._id)) throw new Error('duplicate group message');
    list.push(message);
    this.save();
  }

  async getGroupMessage(id: string): Promise<GroupMessageRecord | null> {
    if (this.driver?.getGroupMessage) return this.driver.getGroupMessage(id);
    return this.localGroupMessages().find(m => m._id === id) || null;
  }

  async updateGroupMessage(id: string, update: GroupMessageUpdate): Promise<void> {
    if (this.driver?.updateGroupMessage) return this.driver.updateGroupMessage(id, update);
    const message = this.localGroupMessages().find(m => m._id === id) as (GroupMessageRecord & Record<string, unknown>) | undefined;
    if (!message) return;
    Object.assign(message, update.set || {});
    for (const key of update.unset || []) delete message[key];
    if (update.addDeletedFor) message.deletedFor = Array.from(new Set([...(message.deletedFor || []), update.addDeletedFor]));
    this.save();
  }

  /** Messages from other people (not group notices) after `since` that this person has not read. */
  async countGroupUnread(groupId: string, since: number, userId: string): Promise<number> {
    if (this.driver?.countGroupUnread) return this.driver.countGroupUnread(groupId, since, userId);
    return this.localGroupMessages().filter(m => m.groupId === groupId && m.createdAt > since && m.senderId !== userId && !m.system && !m.deletedForEveryone && !(m.deletedFor || []).includes(userId)).length;
  }

  /** Echat admin delete: kept in Trash 30 days (restore puts it back with its posts). */
  trashPlace(kind: 'page' | 'group', id: string, by: string, reason: string, note: string): PlaceTrashItem | null {
    const removed = this.removePlace(kind, id);
    if (!removed) return null;
    const item: PlaceTrashItem = { id: 'trash_' + crypto.randomBytes(6).toString('hex'), kind, place: { ...removed.place, feedPosts: removed.feedPosts } as unknown as Record<string, unknown>, placeName: removed.place.name, ownerId: removed.place.ownerId, deletedAt: Date.now(), deletedBy: by, reason, note };
    this.data.placeTrash = [item, ...(this.data.placeTrash || [])];
    this.save();
    return item;
  }

  listPlaceTrash(): PlaceTrashItem[] {
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const before = (this.data.placeTrash || []).length;
    this.data.placeTrash = (this.data.placeTrash || []).filter(item => item.deletedAt > cutoff);
    if (this.data.placeTrash.length !== before) this.save(); // older than 30 days: gone for good
    return this.data.placeTrash;
  }

  restorePlace(trashId: string): PlaceTrashItem | null {
    const item = this.listPlaceTrash().find(entry => entry.id === trashId);
    if (!item) return null;
    const { feedPosts, ...place } = item.place as Record<string, unknown> & { feedPosts?: Post[] };
    if (item.kind === 'page') this.data.pages.unshift(place as unknown as Page);
    else this.data.groups.unshift(place as unknown as Group);
    if (feedPosts?.length) this.data.posts.push(...feedPosts);
    this.data.placeTrash = this.data.placeTrash.filter(entry => entry.id !== trashId);
    this.save();
    return item;
  }

  addPlaceReport(report: Omit<PlaceReport, 'id' | 'createdAt' | 'status'>): PlaceReport {
    const item: PlaceReport = { ...report, id: 'prep_' + crypto.randomBytes(6).toString('hex'), createdAt: Date.now(), status: 'open' };
    this.data.placeReports = [item, ...(this.data.placeReports || [])].slice(0, 5000);
    this.save();
    return item;
  }

  listPlaceReports(): PlaceReport[] {
    return this.data.placeReports || [];
  }

  closePlaceReport(id: string): boolean {
    const report = (this.data.placeReports || []).find(item => item.id === id);
    if (!report) return false;
    report.status = 'closed';
    this.save();
    return true;
  }

  /** Main admin sets / removes the blue badge on a page or group. */
  setPlaceVerified(kind: 'page' | 'group', id: string, verified: boolean, adminId: string): Page | Group | null {
    const place = kind === 'page' ? this.getPageById(id) : this.getGroupById(id);
    if (!place) return null;
    if (verified) {
      place.isVerified = true;
      place.verifiedAt = Date.now();
      place.verifiedBy = adminId;
    } else {
      delete place.isVerified;
      delete place.verifiedAt;
      delete place.verifiedBy;
    }
    delete place.verificationRequestedAt;
    this.save();
    return place;
  }

  /** The owner asks for the badge. */
  requestPlaceVerification(kind: 'page' | 'group', id: string): Page | Group | null {
    const place = kind === 'page' ? this.getPageById(id) : this.getGroupById(id);
    if (!place) return null;
    if (!place.isVerified) place.verificationRequestedAt = Date.now();
    this.save();
    return place;
  }

  /** Decline = the pending post is deleted. Returns the removed post (to tell its author). */
  declineGroupPost(groupId: string, postId: string): GroupPost | null {
    const group = this.getGroupById(groupId);
    const post = group?.posts?.find(p => p.id === postId && p.status === 'pending');
    if (!group || !post) return null;
    group.posts = group.posts.filter(p => p.id !== postId);
    this.recountShares(false);
    this.save();
    return { ...post, status: 'declined' };
  }

  approvePagePost(pageId: string, postId: string): PagePost | null {
    const post = this.getPageById(pageId)?.posts?.find(p => p.id === postId && p.status === 'pending');
    if (!post) return null;
    post.status = 'approved';
    this.recountShares(false);
    this.save();
    return post;
  }

  declinePagePost(pageId: string, postId: string): PagePost | null {
    const page = this.getPageById(pageId);
    const post = page?.posts?.find(p => p.id === postId && p.status === 'pending');
    if (!page || !post) return null;
    page.posts = page.posts.filter(p => p.id !== postId);
    this.recountShares(false);
    this.save();
    return { ...post, status: 'declined' };
  }

  // --- EVENTS ---
  getEvents(): EventItem[] {
    if (!this.data.events) this.data.events = [];
    return this.data.events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }

  getEventById(id: string): EventItem | undefined {
    return this.getEvents().find(e => e.id === id);
  }

  createEvent(data: { title: string; date: string; location: string; cover: string; description: string; ownerId: string; ownerName?: string; time?: string; organizer?: string; contactInfo?: string; keepEmptyCover?: boolean }): EventItem {
    if (!this.data.events) this.data.events = [];
    const newEvent: EventItem = {
      id: 'event_' + crypto.randomBytes(6).toString('hex'),
      title: data.title,
      date: data.date,
      location: data.location || 'Online',
      // Legacy JSON callers get the stock cover; photo-upload callers keep an empty cover (letter tile fallback).
      cover: data.cover || (data.keepEmptyCover ? '' : 'https://images.unsplash.com/photo-1511578314322-379afb476865?auto=format&fit=crop&w=1200&q=80'),
      description: data.description || '',
      ownerId: data.ownerId,
      ownerName: data.ownerName || 'Host',
      going: [data.ownerId],
      interested: [],
      createdAt: Date.now(),
      ...(data.time ? { time: data.time } : {}),
      ...(data.organizer ? { organizer: data.organizer } : {}),
      ...(data.contactInfo ? { contactInfo: data.contactInfo } : {})
    };
    this.data.events.unshift(newEvent);
    this.save();
    return newEvent;
  }

  toggleEventGoing(eventId: string, userId: string): EventItem | null {
    const event = this.getEventById(eventId);
    if (!event) return null;
    if (!event.going) event.going = [];
    if (!event.interested) event.interested = [];
    if (event.going.includes(userId)) {
      event.going = event.going.filter(id => id !== userId);
    } else {
      event.going.push(userId);
      event.interested = event.interested.filter(id => id !== userId);
    }
    this.save();
    return event;
  }

  toggleEventInterested(eventId: string, userId: string): EventItem | null {
    const event = this.getEventById(eventId);
    if (!event) return null;
    if (!event.going) event.going = [];
    if (!event.interested) event.interested = [];
    if (event.interested.includes(userId)) {
      event.interested = event.interested.filter(id => id !== userId);
    } else {
      event.interested.push(userId);
      event.going = event.going.filter(id => id !== userId);
    }
    this.save();
    return event;
  }

  updateEvent(eventId: string, updates: Partial<Pick<EventItem, 'title' | 'date' | 'time' | 'location' | 'cover' | 'description' | 'organizer' | 'contactInfo'>>): EventItem | null {
    const event = this.getEventById(eventId);
    if (!event) return null;
    Object.assign(event, updates, { updatedAt: Date.now() });
    this.save();
    return event;
  }

  deleteEvent(eventId: string): boolean {
    if (!this.data.events) return false;
    const before = this.data.events.length;
    this.data.events = this.data.events.filter(e => e.id !== eventId);
    if (this.data.events.length === before) return false;
    this.save();
    return true;
  }

  // --- JOBS ---
  getJobs(): JobItem[] {
    if (!this.data.jobs) this.data.jobs = [];
    return [...this.data.jobs].sort((a, b) => b.createdAt - a.createdAt);
  }

  getJobById(id: string): JobItem | undefined {
    if (!this.data.jobs) this.data.jobs = [];
    return this.data.jobs.find(j => j.id === id);
  }

  createJob(data: Omit<JobItem, 'id' | 'createdAt' | 'updatedAt'>): JobItem {
    if (!this.data.jobs) this.data.jobs = [];
    const job: JobItem = { ...data, id: 'job_' + crypto.randomBytes(6).toString('hex'), createdAt: Date.now() };
    this.data.jobs.unshift(job);
    this.save();
    return job;
  }

  updateJob(jobId: string, updates: Partial<Omit<JobItem, 'id' | 'ownerId' | 'ownerName' | 'createdAt'>>): JobItem | null {
    const job = this.getJobById(jobId);
    if (!job) return null;
    Object.assign(job, updates, { updatedAt: Date.now() });
    this.save();
    return job;
  }

  deleteJob(jobId: string): boolean {
    if (!this.data.jobs) return false;
    const before = this.data.jobs.length;
    this.data.jobs = this.data.jobs.filter(j => j.id !== jobId);
    if (this.data.jobs.length === before) return false;
    this.save();
    return true;
  }

  // --- ACCOUNT DELETION ---
  deleteUser(userId: string): boolean {
    const user = this.getUserById(userId);
    if (!user) return false;
    // Protect primary developer account from accidental self-destruction
    if (user.email.toLowerCase() === 'eldermoses89@gmail.com') {
      return false;
    }
    this.data.users = this.data.users.filter(u => u.id !== userId);
    // Remove from other users' friends and friend requests
    this.data.users.forEach(u => {
      u.friends = (u.friends || []).filter(id => id !== userId);
      u.friendRequestsSent = (u.friendRequestsSent || []).filter(id => id !== userId);
      u.friendRequestsReceived = (u.friendRequestsReceived || []).filter(id => id !== userId);
    });
    // Remove user's posts
    this.data.posts = (this.data.posts || []).filter(p => p.authorId !== userId);
    // Remove user's stories
    this.data.stories = (this.data.stories || []).filter(s => s.authorId !== userId);
    this.save();
    return true;
  }
}

export const db = new Database();
