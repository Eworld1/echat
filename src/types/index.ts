export type ReactionType = 'like' | 'love' | 'haha' | 'wow' | 'sad' | 'angry';

export interface Reaction { userId: string; type: ReactionType; createdAt: number; }

export interface User {
  id: string; name: string; email: string; passwordHash?: string; // FIX: Added
  /** Payment Settings: shown on the profile as "Payment Number" and to buyers in Marketplace. */
  paymentInfo?: { orangeMoney?: string; name?: string; other?: string };
  avatar: string; coverPhoto: string; bio: string; location: string;
  dob?: string; dobMonthDay?: string; dobVisibility?: 'public' | 'friends' | 'only_me' | 'month_day_only'; birthdayReminderEnabled?: boolean; work?: string; education?: string;
  reelsAutoplay?: boolean; reelsWifiOnly?: boolean;
  v2?: { whatsapp?: string; whatsappEnabled?: boolean; whatsappDisplay?: boolean; whatsappAutoReplyTemplate?: string; avatarMode?: 'photo' | 'avatar'; realAvatar?: string; avatarConfig?: Record<string, string>; profileTheme?: string; profileBanner?: string; profileMusic?: string; topFriends?: string[]; mood?: string; [key:string]: unknown };
  role: 'user' | 'creator' | 'admin' | 'developer' | 'super_admin';
  canApproveLive?: boolean;
  liveAccess?: 'none' | 'pending' | 'approved' | 'blocked';
  isAdmin?: boolean;
  isVerified?: boolean; isOfficialDeveloper?: boolean;
  /** EWORLD / E-Chat Admin account: chats with it get E-Chat Assistant auto replies. */
  autoAssistant?: boolean;
  /** Screenshot Block is on for this person (Advanced Security): protect their chat / profile / stories. */
  contentProtected?: boolean;
  verifiedUntil?: number; verificationSource?: 'paid' | 'admin';
  /** Sign-in verification (not the blue badge): true once the Firebase verification link is clicked, or after Google / phone sign-in. */
  emailVerified?: boolean; phoneVerified?: boolean; phoneNumber?: string;
  boostsCount?: number; boostedBy?: string[];
  isBlocked: boolean; isOnline: boolean; lastSeen: number; createdAt: number;
  lastLogin?: number;
  friends: string[]; friendRequestsSent: string[]; friendRequestsReceived: string[];
  blockedUsers?: string[]; // FIX
  privacySettings?: any;
  savedPosts?: string[];
}

export interface Comment {
  id: string; postId: string; authorId: string;
  author?: { id: string; name: string; avatar: string }; // FIX: optional partial
  content: string; createdAt: number; likes: string[];
  /** Voice comment (Cloudinary URL) and its length in seconds. */
  audioUrl?: string; audioDuration?: number;
  /** Reply to another comment (one level, like Facebook). */
  parentId?: string; editedAt?: number;
  /** People @mentioned in this comment. */
  mentions?: { id: string; name: string }[];
}

/** A Page / Group post shared somewhere else (profile, page, group): a copy shown as "Shared from …". */
export interface SharedPlacePost { kind: 'page' | 'group'; placeId: string; placeName: string; postId: string; authorName: string; authorAvatar: string; content: string; images: string[]; createdAt: number }

export interface Post {
  id: string; authorId: string; author?: User; // FIX: optional
  type?: 'post' | 'reel' | 'story';
  isReel?: boolean; videoType?: string; aspectRatio?: number | string;
  content: string; mediaUrl?: string; mediaUrls?: string[]; image?: string; images?: string[] | string | { url: string; id?: string; order?: number }[]; imagesCount?: number; v2?: { feeling?: string; privacy?: 'public' | 'friends' | 'only_me'; [key: string]: unknown }; mediaType?: 'image' | 'video' | 'audio'; thumbnailUrl?: string; mediaDuration?: number; mediaSize?: number;
  feeling?: string; privacy: 'public' | 'friends' | 'only_me';
  reactions: Reaction[]; comments: Comment[]; sharesCount: number;
  viewsCount?: number; views?: string[]; isReported: boolean;
  pageId?: string;
  viewRecords?: { userId: string; viewedAt: number }[];
  reportReason?: string; createdAt: number; editedAt?: number;
  taggedUserIds?: string[];
  taggedUsers?: { id: string; name: string; avatar: string }[];
  /** People @mentioned in the text. */
  mentions?: { id: string; name: string }[];
  sharedPostId?: string;
  /** Embedded original when this post is a re-share (null when the original was deleted/private). */
  sharedPost?: { id: string; content: string; mediaUrl?: string; mediaType?: 'image' | 'video' | 'audio'; createdAt: number; author: { id?: string; name: string; avatar: string } } | null;
  /** Copy of a Page / Group post this post shares. */
  sharedFrom?: SharedPlacePost;
}

export interface Story {
  id: string; authorId: string; author?: User; // FIX: optional
  type: 'text' | 'image' | 'video'; mediaUrl?: string; text?: string;
  backgroundGradient?: string; viewers: { userId: string; viewedAt: number; user?: Pick<User, 'id' | 'name' | 'avatar'> | null }[];
  createdAt: number; expiresAt: number;
  /** Echat Chat status extras (saved when shared): where it shows, close friends only, may be reshared / forwarded. */
  placements?: ('chat' | 'eworld')[]; closeFriends?: boolean; allowSharing?: boolean;
  sharedPost?: { postId: string; authorId: string; authorName: string }; resharedFrom?: { storyId: string; userId: string; userName: string };
}

export interface MessageAttachment { url: string; name: string; mimeType: string; size: number; caption?: string; duration?: number; width?: number; height?: number; }
export interface Message {
  id: string; conversationId?: string; // Optional
  senderId: string; receiverId: string;
  text?: string; mediaUrl?: string; mediaType?: 'image' | 'video' | 'audio'; v2_market_order?: { orderId?:string; listingId:string; buyerId:string; sellerId:string; status:string; createdAt:number; source?:'echat'|'whatsapp' };
  audioDuration?: number; attachments?: MessageAttachment[]; status: 'sent' | 'delivered' | 'seen'; createdAt: number; editedAt?: number; editHistory?: { text: string; editedAt: number }[]; deletedFor?: string[];
}

export interface Notification {
  id: string; userId: string; actorId: string; actor?: User | null;
  type: 'friend_request' | 'friend_accept' | 'post_reaction' | 'post_comment' | 'message' | 'missed_call' | 'call' | 'post_tag' | 'post_share' | 'post_new' | 'live_stream' | 'page_follow' | 'announcement' | 'birthday' | 'birthday_reminder' | 'birthday_today' | 'market_like' | 'post_approval'; // FIX: Added
  targetId?: string; /** Comment notifications: the exact comment to open and highlight. */ commentId?: string; message: string; read: boolean; createdAt: number;
  /** Where tapping it goes, when not derivable from type (Marketplace item, profile picture post). */
  link?: string;
  callType?: 'audio' | 'video';
}

export interface AdminStats { totalUsers: number; onlineUsers: number; blockedUsers: number; totalPosts: number; totalMessages: number; totalStories: number; pendingReports: number; activeSockets: number; uptimeSeconds: number; }
export interface SiteConfig { welcomeTitle?: string; welcomeSubtitle?: string; welcomeBgImage?: string; welcomeLogo?: string; primaryButtonText?: string; secondaryText?: string; appName?: string; liveAccessMode?: LiveAccessMode; }
export interface GlobalSearchResults { users: User[]; posts: Post[]; }
export interface LiveComment {
  id: string; userId: string; userName: string; userAvatar: string; text: string; createdAt: number;
  /** Plain chat when missing. Paid kinds only count when their id is in room.paidIds. */
  kind?: 'question' | 'superchat' | 'sticker' | 'gift';
  amount?: number; sticker?: string; gift?: string; pinUntil?: number; answered?: boolean;
  replyTo?: { id: string; userName: string; text: string };
  /** Written by the host of this live (shows a "Host" badge). */
  isHost?: boolean;
  /** Shown at once on the sender's screen while it is being saved. */
  pending?: boolean;
  /** A verified Echat account wrote it. */
  userVerified?: boolean;
  /** Held by the host's word filter: only its writer and the moderators see it. */
  held?: boolean;
}
/** Interactive live state (liveStreams/{id}.room). Only the live server writes it. */
export interface LiveRoomState {
  pinned?: { id: string; userId: string; userName: string; userAvatar?: string; text: string; by?: string; at: number } | null;
  slowMode?: number;
  poll?: { id: string; question: string; options: string[]; counts: Record<string, number>; total: number; open: boolean; createdAt: number } | null;
  question?: { id: string; userName: string; userAvatar?: string; text: string; at: number } | null;
  product?: { id: string; title: string; price: number; currency: string; photo: string; sellerId: string; at: number } | null;
  guests?: Array<{ uid: string; name: string; avatar: string }>;
  invites?: Array<{ uid: string; name: string; avatar: string; at: number }>;
  cohosts?: string[];
  /** What each moderator may do (src/config/liveModeration.ts); no entry = everything. */
  modPerms?: Record<string, string[]>;
  paidIds?: string[];
  earnings?: number;
  earningsSuperChat?: number;
  earningsGifts?: number;
  supporters?: Record<string, { name: string; avatar?: string; amount: number }>;
  blockedWords?: string[];
  subscribersOnly?: boolean;
  emojiOnly?: boolean;
}
/** Replay recorded on the host's phone, uploaded in 3-minute pieces. */
export interface LiveReplay { status: 'recording' | 'uploading' | 'ready' | 'failed' | 'unavailable' | 'deleted'; pieces?: Array<{ url: string; durationMs: number }>; durationMs?: number; thumbnailUrl?: string; views?: number; reason?: string; savedAt?: number }
/** A finished (or running) live as stored in liveStreams/{id}, for analytics and Past Lives. */
export interface LiveRecord {
  id: string; hostId: string; hostName?: string; hostAvatar?: string; title: string; category?: string; thumbnailUrl?: string; visibility?: string; source?: string;
  startedAt: number; endedAt?: number; isActive?: boolean;
  viewersCount?: number; peakViewers?: number; totalViews?: number; likesCount?: number; sharesCount?: number;
  room?: LiveRoomState; replay?: LiveReplay; summary?: { newFollowers?: number; durationSec?: number; comments?: number };
  description?: string; reactionsCount?: number;
  /** Final numbers counted by the server when the live ended (see LiveStats). */
  stats?: LiveStats;
}
/** A live's real numbers, counted on the server (GET /api/live/stats). null = not recorded / not countable. */
export interface LiveStats {
  isActive: boolean; viewersNow: number; peakViewers: number; totalViews: number;
  watchMs: number | null; avgWatchMs: number | null;
  comments: number; heldComments: number; reactions: number; likes: number; shares: number;
  newFollowers: number | null; durationSec: number; at: number;
}
export interface LivePeople {
  watching: Array<{ uid: string; name: string; joinedAt: number }>;
  banned: Array<{ uid: string; name: string; at: number }>;
  timedOut: Array<{ uid: string; name: string; until: number }>;
  moderators: Array<{ uid: string; name: string }>;
}
export type LiveCategory = 'Music' | 'Gaming' | 'News' | 'Sports' | 'Education' | 'Comedy' | 'Religion' | 'Business' | 'Talk Show' | 'Other' | 'Just Chatting' | 'Church' | 'Market / Selling';
/** Engagement features a host turns on in Go Live setup (step 3). */
export interface LiveFeatures { superChat: boolean; superStickers: boolean; gifts: boolean; membersOnlyChat: boolean; pollsQa: boolean; shopping: boolean }
export type LiveLocation = 'Freetown' | 'Bo' | 'Kenema' | 'Makeni' | 'Other';
export interface LiveStream { id: string; hostId: string; hostName: string; hostAvatar: string; hostEmail: string; isHostVerified?: boolean; title: string; category?: LiveCategory; location?: LiveLocation; reportCount?: number; underReview?: boolean; taggedPageIds?: string[]; thumbnailUrl?: string; description?: string; visibility?: 'public' | 'unlisted' | 'private'; madeForKids?: boolean; ageRestricted?: boolean; streamType?: 'camera' | 'screen' | 'software'; latency?: 'ultra-low' | 'low' | 'normal'; features?: LiveFeatures; productIds?: string[]; viewersCount: number; reactionsCount: number; startedAt: number; isActive: boolean; comments: LiveComment[]; liveKitRoom?: string; /** Last host heartbeat (ms). */ updatedAt?: number; heartbeatAt?: number; status?: 'live' | 'ended'; source?: 'camera' | 'rtmp' | string; }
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
