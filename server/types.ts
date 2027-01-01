import type { ChatSettings } from './chatSettings.js';
import type { AccountSecurity } from './accountSecurity.js';
export type ReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry';
export interface Reaction { userId: string; type: ReactionType; createdAt: number; }
export interface User {
  id: string; name: string; email: string; passwordHash?: string;
  /** Payment Settings: shown on the profile as "Payment Number" and to buyers in Marketplace. */
  paymentInfo?: { orangeMoney?: string; name?: string; other?: string };
  /** Clear chat (only for me): partnerId -> time; older messages in that chat are hidden for this user. */
  chatClearedAt?: Record<string, number>;
  /** Past calls were copied into Calls history once (from the calls the phones saved in Firestore). */
  callHistoryImportedAt?: number;
  /** Chat settings (wallpaper, text size, Enter is Send, theme, muted chats, disappearing messages). Only the owner sees them. */
  chatSettings?: ChatSettings;
  /** Login security (2-step, sessions, login history, alerts). Never sent to the app as-is: see /api/security. */
  security?: AccountSecurity;
  avatar: string; coverPhoto: string; bio: string; location: string;
  dob?: string; dobVisibility?: 'public' | 'friends' | 'only_me' | 'month_day_only'; birthdayReminderEnabled?: boolean; work?: string; education?: string;
  reelsAutoplay?: boolean; reelsWifiOnly?: boolean;
  role: 'user' | 'creator' | 'admin' | 'developer' | 'super_admin';
  canApproveLive?: boolean;
  v2?: Record<string, unknown>;
  liveAccess?: 'none' | 'pending' | 'approved' | 'blocked';
  liveAuthSecret?: string;
  /** Firebase UID of the sign-in linked to this account, when it differs from `id` (older accounts). */
  firebaseUid?: string;
  isVerified?: boolean; isOfficialDeveloper?: boolean;
  /** Paid blue tick (Le 150 / month): end of the paid period (ms). Admin-given ticks have no end. */
  verifiedUntil?: number; verificationSource?: 'paid' | 'admin';
  boostsCount?: number; boostedBy?: string[];
  isBlocked: boolean; isOnline: boolean; lastSeen: number; createdAt: number; lastLogin?: number;
  friends: string[]; friendRequestsSent: string[]; friendRequestsReceived: string[];
  blockedUsers?: string[]; privacySettings?: any; savedPosts?: string[];
  /** Echat Chat > Updates > Status privacy (private: only the person themself gets it, see sanitizeUser). */
  statusPrivacy?: StatusPrivacy;
}
export type StatusAudience = 'contacts' | 'except' | 'only';
export interface StatusPrivacy { audience?: StatusAudience; except?: string[]; only?: string[]; closeFriends?: string[]; allowSharing?: boolean; toEworld?: boolean; updatedAt?: number }
/** Where a status / story shows: Echat Chat Updates, the EWorld stories row, or both (none saved = both, like before). */
export type StoryPlacement = 'chat' | 'eworld';
export interface StoryShareInfo { postId: string; authorId: string; authorName: string }
export interface StoryReshareInfo { storyId: string; userId: string; userName: string }
export interface Mention { id: string; name: string }
export interface Comment { mentions?: Mention[]; id: string; postId: string; authorId: string; author?: { id: string; name: string; avatar: string; /** Written as this Page (switch identity). */ pageId?: string }; content: string; createdAt: number; likes: string[]; audioUrl?: string; audioDuration?: number; /** Reply to another comment (one level, like Facebook). */ parentId?: string; editedAt?: number; }
/** A Page / Group post shared somewhere else (profile, page, group): a copy of the original, shown as "Shared from …". */
export interface SharedPlacePost { kind: 'page' | 'group'; placeId: string; placeName: string; postId: string; authorName: string; authorAvatar: string; content: string; images: string[]; createdAt: number; }
export interface Post { id: string; authorId: string; pageId?: string; author?: any; type?: 'post' | 'reel' | 'story'; isReel?: boolean; videoType?: string; aspectRatio?: number | string; content: string; mediaUrl?: string; mediaUrls?: string[]; image?: string; images?: string[] | string | { url: string; id?: string; order?: number }[]; imagesCount?: number; v2?: { feeling?: string; privacy?: 'public' | 'friends' | 'only_me'; [key: string]: unknown }; mediaType?: 'image' | 'video' | 'audio'; thumbnailUrl?: string; mediaDuration?: number; mediaSize?: number; feeling?: string; privacy: 'public' | 'friends' | 'only_me'; reactions: Reaction[]; comments: Comment[]; sharesCount: number; viewsCount?: number; views?: string[]; viewRecords?: { userId: string; viewedAt: number }[]; isReported: boolean; reportReason?: string; createdAt: number; editedAt?: number; taggedUserIds?: string[]; mentions?: Mention[]; sharedPostId?: string; sharedFrom?: SharedPlacePost; }
export interface Story { id: string; authorId: string; author?: any; type: 'text' | 'image' | 'video'; mediaUrl?: string; text?: string; backgroundGradient?: string; viewers: { userId: string; viewedAt: number }[]; createdAt: number; expiresAt: number;
  /** Who may see it, fixed when it was shared (later privacy changes don't touch it). Older stories have none. */
  allowedViewers?: string[]; placements?: StoryPlacement[]; closeFriends?: boolean; allowSharing?: boolean; audience?: string; sharedPost?: StoryShareInfo; resharedFrom?: StoryReshareInfo; requestKey?: string; }
export interface MessageAttachment { url: string; name: string; mimeType: string; size: number; }
export interface Message { id: string; conversationId?: string; senderId: string; receiverId: string; text?: string; mediaUrl?: string; mediaType?: 'image' | 'video' | 'audio'; v2_market_order?: { orderId?:string; listingId:string; buyerId:string; sellerId:string; status:string; createdAt:number; source?:'echat'|'whatsapp' }; audioDuration?: number; attachments?: MessageAttachment[]; status: 'sent' | 'delivered' | 'seen'; createdAt: number; editedAt?: number; deletedForEveryone?: boolean; replyTo?: { id: string; senderId: string; senderName: string; preview: string }; editHistory?: { text: string; editedAt: number }[]; deletedFor?: string[]; }
export interface Notification { id: string; userId: string; actorId: string; actor?: any; type: 'friend_request' | 'friend_accept' | 'post_reaction' | 'post_comment' | 'message' | 'missed_call' | 'call' | 'post_tag' | 'post_share' | 'post_new' | 'live_stream' | 'page_follow' | 'announcement' | 'birthday' | 'birthday_reminder' | 'birthday_today' | 'market_like' | 'post_approval'; targetId?: string; /** Comment notifications: the exact comment to open and highlight. */ commentId?: string; /** Where tapping it goes (e.g. /marketplace/item/<id>), when not derivable from type. */ link?: string; message: string; read: boolean; /** The list was opened (bell badge cleared) but this one was not tapped yet: stays highlighted. */ seen?: boolean; createdAt: number; callType?: 'audio' | 'video'; }
export interface AuditLog { id: string; actorId: string; actorName: string; action: string; targetType?: string; targetId?: string; targetName?: string; details?: string; createdAt: number; }
export interface AdminStats { totalUsers: number; onlineUsers: number; blockedUsers: number; totalPosts: number; totalMessages: number; totalStories: number; pendingReports: number; activeSockets: number; uptimeSeconds: number; }
export interface GlobalSearchResults { users: User[]; posts: Post[]; }
export interface LiveComment { id: string; userId: string; userName: string; userAvatar: string; text: string; createdAt: number; }
export interface LiveStream { id: string; hostId: string; hostName: string; hostAvatar: string; hostEmail: string; isHostVerified?: boolean; title: string; viewersCount: number; reactionsCount: number; startedAt: number; isActive: boolean; comments: LiveComment[]; }
/** "Get Verified" payment proof (Orange Money screenshot + transaction ID), reviewed by an admin. */
export interface VerificationRequest {
  id: string; userId: string; name: string; avatar: string;
  screenshotUrl: string; transactionId: string; amount: number;
  method: 'orange_money_manual' | 'flutterwave' | 'wallet' | 'monime';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number; reviewedAt?: number; reviewedBy?: string;
  /** Approved: the tick lasts until this time. */
  expiresAt?: number;
}
export interface LiveAccessRequest { id: string; userId: string; name: string; avatar: string; reason: string; status: 'pending' | 'approved' | 'rejected' | 'blocked' | 'cancelled'; createdAt: number; reviewedBy?: string; }
export type LiveAccessMode = 'everyone' | 'approved_only' | 'sixty_days_plus' | 'admins_creators_only';
export interface PagePost {
  id: string;
  pageId: string;
  authorId: string;
  content: string;
  mediaUrl?: string;
  /** All photos of the post (up to 10). mediaUrl stays the first one for older app versions. */
  images?: string[];
  mediaType?: 'image' | 'video';
  /** Followers' posts wait for the owner when Post approval is ON. Missing = approved (older posts). */
  status?: 'approved' | 'pending' | 'declined';
  authorName?: string;
  authorAvatar?: string;
  editedAt?: number;
  sharesCount?: number;
  sharedFrom?: SharedPlacePost;
  createdAt: number;
  likes: string[];
  comments: Comment[];
}


/** Page / Group team roles (the owner is ownerId). Editors (Pages) can only post. */
export type PlaceRole = 'admin' | 'moderator' | 'editor';
/** One line of a Page / Group activity log (owner + admins see it; it can't be deleted). */
export interface PlaceActivity { id: string; actorId: string; actorName: string; action: string; detail?: string; at: number }
/** Settings shared by Pages and Groups. */
export interface PlaceControls {
  roles?: Record<string, PlaceRole>;
  /** Can't see, follow / join, like or comment. */
  blocked?: string[];
  /** Removed for good (also from members / followers). */
  banned?: string[];
  /** userId -> muted until (ms): can't post or comment. */
  muted?: Record<string, number>;
  profanityFilter?: boolean;
  /** Owner hid it from lists and Search for now. */
  hidden?: boolean;
  pinnedPostId?: string;
  activity?: PlaceActivity[];
  /** userId -> device ids that already managed it (new device = login alert). */
  knownDevices?: Record<string, string[]>;
  /** Owner's notifications from this Page / Group. */
  notify?: { enabled: boolean; post: boolean; comment: boolean; follower: boolean; message: boolean };
}

export interface PlaceTrashItem { id: string; kind: 'page' | 'group'; place: Record<string, unknown>; placeName: string; ownerId: string; deletedAt: number; deletedBy: string; reason: string; note: string }
export interface PlaceReport { id: string; kind: 'page' | 'group'; placeId: string; placeName: string; reporterId: string; reporterName: string; reason: string; note: string; targetUserId?: string; targetUserName?: string; createdAt: number; status: 'open' | 'closed' }

export interface Page extends PlaceControls {
  id: string;
  name: string;
  category: string;
  bio: string;
  cover: string;
  avatar?: string;
  ownerId: string;
  ownerName?: string;
  followers: string[];
  likes: string[];
  posts: PagePost[];
  /** Post approval: members' posts wait for the owner. Missing = ON (default). */
  /** Blue badge, set only by the main admin (Admin Dashboard > Verification). */
  isVerified?: boolean;
  verifiedAt?: number;
  /** Admin user id who verified it. */
  verifiedBy?: string;
  /** The owner asked for the badge (status "Pending" until the admin decides). */
  verificationRequestedAt?: number;
  postApproval?: boolean;
  website?: string;
  email?: string;
  phone?: string;
  location?: string;
  whoCanPost?: 'everyone' | 'admins' | 'followers';
  whoCanComment?: 'everyone' | 'followers' | 'admins';
  whoCanMessage?: 'everyone' | 'none';
  whoCanTag?: 'everyone' | 'none';
  whoCanShare?: 'everyone' | 'none';
  createdAt: number;
}

export interface GroupPost {
  id: string;
  groupId: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  content: string;
  mediaUrl?: string;
  /** All photos of the post (up to 10). mediaUrl stays the first one for older app versions. */
  images?: string[];
  mediaType?: 'image' | 'video';
  status: 'approved' | 'pending' | 'declined';
  likes: string[];
  comments: Comment[];
  editedAt?: number;
  sharesCount?: number;
  sharedFrom?: SharedPlacePost;
  createdAt: number;
}

export interface Group extends PlaceControls {
  id: string;
  name: string;
  privacy: 'public' | 'private' | 'hidden';
  cover: string;
  description: string;
  avatar?: string;
  ownerId: string;
  ownerName?: string;
  members: string[];
  posts: GroupPost[];
  /** Post approval: members' posts wait for the owner. Missing = ON (default). */
  /** Blue badge, set only by the main admin (Admin Dashboard > Verification). */
  isVerified?: boolean;
  verifiedAt?: number;
  /** Admin user id who verified it. */
  verifiedBy?: string;
  /** The owner asked for the badge (status "Pending" until the admin decides). */
  verificationRequestedAt?: number;
  postApproval?: boolean;
  category?: string;
  whoCanJoin?: 'everyone' | 'approval' | 'invite';
  whoCanInvite?: 'admins' | 'members';
  whoCanPost?: 'admins' | 'members';
  whoCanComment?: 'members' | 'admins';
  /** Join requests waiting for an admin. */
  pendingMembers?: string[];
  /** Invited people (Hidden / Invite-only groups). */
  invited?: string[];
  blockLinks?: boolean;
  /** Members' posts with photos wait for an admin. */
  imageApproval?: boolean;
  createdAt: number;
}

export interface EventItem {
  id: string;
  title: string;
  date: string;
  location: string;
  cover: string;
  description: string;
  ownerId: string;
  ownerName?: string;
  going: string[];
  interested: string[];
  createdAt: number;
  /** Optional extra fields (added with event editing). */
  time?: string;
  organizer?: string;
  contactInfo?: string;
  updatedAt?: number;
}

export type JobType = 'Full-time' | 'Part-time' | 'Remote' | 'Contract';

export interface JobItem {
  id: string;
  title: string;
  company: string;
  location: string;
  type: JobType;
  salary: string;
  description: string;
  contactInfo: string;
  /** Server-relative uploaded image path (e.g. /uploads/<uuid>.jpg), or empty. */
  image: string;
  ownerId: string;
  ownerName?: string;
  createdAt: number;
  updatedAt?: number;
}
export interface SavedItem { id: string; userId: string; postId: string; type: 'post' | 'page' | 'reel' | 'event'; title?: string; subtitle?: string; mediaUrl?: string; savedAt: number; }
export interface ReelComment { id: string; userId: string; userName: string; userAvatar: string; text: string; createdAt: number; }
export interface ReelItem { id: string; videoUrl: string; caption: string; ownerId: string; ownerName?: string; ownerAvatar?: string; likes: string[]; likesCount?: number; comments: ReelComment[]; sharesCount?: number; createdAt: number; }
export interface SiteConfig { welcomeTitle?: string; welcomeSubtitle?: string; welcomeBgImage?: string; welcomeLogo?: string; primaryButtonText?: string; secondaryText?: string; bannerEnabled?: boolean; bannerText?: string; maintenanceMode?: boolean; appName?: string; themeColor?: string; updatedAt?: number; welcomePage?: any; liveAccessMode?: LiveAccessMode; }
export interface DeviceSession { id: string; deviceName: string; browser: string; os: string; location: string; isCurrent: boolean; lastActive: number; }

/**
 * One 1-to-1 call (Echat Chat > Calls). One row per call, keyed by the call's own id (the Firestore
 * calls/{id} document the phones use to connect), so the same call is never saved twice. Never pruned.
 */
export interface CallLog {
  id: string;
  callerId: string;
  receiverId: string;
  callType: 'audio' | 'video';
  /** When the call was started (rang). */
  startedAt: number;
  /**
   * ringing → answered / rejected (receiver said no) / missed (nobody answered) / cancelled (caller hung up
   * before an answer) / failed (could not be set up or connected). "declined": older rows, read as rejected.
   */
  status: 'ringing' | 'answered' | 'rejected' | 'declined' | 'missed' | 'cancelled' | 'failed';
  answeredAt?: number;
  endedAt?: number;
  /** Seconds the call was connected (answered calls that ended), else absent: never guessed. */
  duration?: number;
  /** Why it ended without an answer, as the phones recorded it (no_answer, unavailable, busy, …). */
  reason?: string;
  /** Names as the phones saw them at call time: shown only when the person has no profile on this server. */
  callerName?: string;
  receiverName?: string;
  updatedAt?: number;
  /**
   * Group call (a 1-to-1 call someone added people to). callerId = who started it; receiverId is empty.
   * Everyone invited is listed, with what happened for them, as the live-call server saw it.
   */
  group?: { participants: GroupCallParticipant[] };
  /** Echat Conference: a group call in an Echat Chat group (server/conference.ts), with the group's name then. */
  conference?: { groupId: string; groupName: string };
  /** Privacy > Calls > Silence unknown callers: the caller was not the receiver's contact, so it did not ring. */
  silenced?: boolean;
}

/** One person in a group call: invited (still ringing), joined, didn't answer, declined, or busy in another call. */
export interface GroupCallParticipant {
  id: string;
  outcome: 'invited' | 'joined' | 'no_answer' | 'declined' | 'busy';
  invitedBy?: string;
  invitedAt?: number;
  /** First time they joined, and when they last left (server clock). */
  joinedAt?: number;
  leftAt?: number;
}

/** Echat Chat group conversation (WhatsApp-style). Messages live in their own store (GroupMessageRecord). */
export interface ChatGroup {
  id: string;
  name: string;
  description?: string;
  /** Uploaded group photo (https). No photo: the app shows the grey group icon. */
  photo?: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  members: string[];
  /** Admins (always members). */
  admins: string[];
  /** Only admins can send messages. */
  onlyAdminsSend?: boolean;
  /** Only admins can change the name, description and photo. */
  onlyAdminsEdit?: boolean;
  /** When each member joined (they see messages from then on). */
  joinedAt: Record<string, number>;
  /** When each member last read the chat (unread counts, read ticks). */
  lastRead: Record<string, number>;
}
