import { configuredTurnProvider, getIceConfig } from './server/iceServers.js';
import { gradientCover, initialsAvatar, realAvatar, sharedAvatar } from './server/avatar.js';
import fs from 'fs';
import http from 'http';
import path from 'path';
import crypto from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import express, { Request, Response } from 'express';
import { db, hashPassword, isLegacyPasswordHash, verifyPassword } from './server/db.js';
import { SocketManager, privateProfilesFor } from './server/socket.js';
import { viewerContext } from './server/viewerContext.js';
import { appDatabaseId, firebaseProjectId, firestore, getFirebaseAdminAuth, liveDatabaseId, liveFirestore } from './server/firebase-admin.js';
import { cloudinaryDeleteConfigured, destroyCloudinaryImage, removeDuplicateProfilePhotoPostsIfDue } from './server/photoCleanup.js';
import { deleteExpiredStoryViews } from './server/storyViewCleanup.js';
import { firestoreGuard, isQuotaError, nextQuotaReset } from './server/firestoreGuard.js';
import { createCallPrivacyMirror } from './server/callPrivacyMirror.js';
import { callNotification } from './server/callNotifications.js';
import { startMarketListingsMirror, type MarketListingsMirror } from './server/marketListings.js';
import { registerLiveConnectRoutes } from './server/liveConnect.js';
import { createCheckout, flutterwaveEnabled, isFlutterwaveWebhook, verifyFlutterwavePayment } from './server/flutterwave.js';
import { verifyFirebaseIdToken } from './server/firebase-token.js';
import { cleanNotificationText, formatLe, isStoryReactionText, marketCardOf, messagePreview } from './server/messagePreview.js';
import { canManage, canModerateLevel, canPostAsPage, contentProblem, deviceName, isOwner, isShutOut, levelOf, logActivity, mutedUntil } from './server/placeRules.js';
import type { DirectMessageRecord, GroupMessageRecord } from './server/persistence.js';
import type { CallLog, Comment, Group, GroupPost, Message, Page, PagePost, Story, User } from './server/types.js';
import { isValidPushToken, pushReady, removePushToken, savePushToken, sendPush, type PushPayload } from './server/push.js';
import { emailConfigured, sendPlainEmail } from './server/verification.js';
import { RESPONSE_TIMING, VerificationError, accountEmail, completeReset, completeSignup, confirmAccountEmail, keepSignedInToken, normalizeEmail, pendingAccountEmail, sendAccountEmailCode, sendResetCode, sendSignupCode, verificationStatus } from './server/verification.js';
import { startLiveNotifier } from './server/liveNotifier.js';
import { migrateEmbeddedProfilesOnce, publicProfile, refreshEmbeddedProfile } from './server/profileSync.js';
import { resolveLiveCreatedAt } from './serverless/live-age.js';
import { logDiagNotes } from './server/diagLog.js';
import { blockSensitivePaths, fileMatchesType, hideServerErrors, isDangerousFile, originCheck, rateLimit, securityHeaders, validateForms } from './server/security.js';
import { hasHashtag, resolveMentions } from './server/mentions.js';
import { createAutoAssistant, isAssistantAccount, type AutoReply } from './server/autoAssistant.js';
import { registerLearningRoutes } from './server/learning/routes.js';
import { createFileStorage } from './server/learning/files.js';
import { createClassVideoService } from './server/learning/video.js';
import { LiveChatError, createLiveChat, describe, limitsFromEnv } from './server/liveChat.js';
import { createLiveChatBackup } from './server/liveChatBackup.js';
import { liveModCan, type LiveModPerm } from './src/config/liveModeration.js';
import { createLiveReactions } from './server/liveReactions.js';
import { DISAPPEARING_CHOICES, applyChatSettingsChange, isChatMuted } from './server/chatSettings.js';
import { presentGroupMessage, registerChatGroupRoutes, visibleTo as groupMessageVisible } from './server/chatGroups.js';
import { registerConferenceRoutes } from './server/conference.js';
import { registerChannelRoutes } from './server/channels.js';
import { registerTranslationRoutes, translationStatus } from './server/translation.js';
import { cleanAttachmentList } from './server/chatAttachments.js';
import { presentEvent } from './server/chatEvents.js';
import { registerChatMediaRoutes } from './server/chatMedia.js';
import { canSeeServerStory, placementsFor, registerStatusRoutes, statusAudience, statusView } from './server/statusPrivacy.js';
import { registerBroadcastRoutes } from './server/broadcasts.js';
import { registerDevicePairing } from './server/devicePairing.js';
import { registerChatStarRoutes } from './server/chatStars.js';
import { cardFromBody, liveIsActive, presentCards, presentContact, presentPoll, registerChatCardRoutes, type ChatCardsApi } from './server/chatCards.js';
import { registerQuickReplyRoutes } from './server/quickReplies.js';
import { callLogFromDoc, callStillOpen, groupCallFor, missedCallsFromChat, publicCallStatus, type FirestoreCallDoc } from './server/callHistory.js';
import { LOCKDOWN_MS, addHistory, checkEnrolmentEmailCode, lockdownActive, pinHashOf, type AdvancedSecurity, encryptSecret, decryptSecret, issueEmailCode, maskIp, matchTotp, newRecoveryCodes, newTotpSecret, otpauthUrl, requestInfo, twoFactorOn, validDeviceId, verifySecondFactor, type AccountSecurity, type SessionRecord } from './server/accountSecurity.js';
import { describeLiveKitError, getOrCreateLiveStreamIngress, resetLiveStreamIngress } from './serverless/live-stream-key.js';

const isProd = process.env.NODE_ENV === 'production' || process.argv.includes('--production');
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(securityHeaders); // https only + safe browser headers
app.use(blockSensitivePaths); // /.env, /.git/, /backup.sql, /wp-config.php … → 404, before anything else
const server = http.createServer(app);
server.requestTimeout = 10 * 60 * 1000;
server.headersTimeout = 10 * 60 * 1000 + 10_000;
const socketManager = new SocketManager(server);

// ----------------- CORS -----------------
// CORS_ORIGIN: comma-separated allowed origins; the production frontend is always included.
const CORS_ORIGINS = Array.from(new Set([
  'https://echat-ivory.vercel.app',
  ...(process.env.CORS_ORIGIN ?? '').split(',').map(o => o.trim()).filter(Boolean)
]));
app.use((req: Request, res: Response, next) => {
  const origin = req.headers.origin;
  const allowAny = CORS_ORIGINS.includes('*');
  if (origin && (allowAny || CORS_ORIGINS.includes(origin))) {
    res.setHeader('Access-Control-Allow-Origin', allowAny ? '*' : origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  // x-page-id is sent by the client when acting as a Page; x-device-id names this phone / browser (login
  // alerts, "Where you're logged in"). Both must be allowed for cross-origin requests (incl. preflights).
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-user-id, x-developer-key, x-page-id, x-live-auth-token, x-firebase-id-token, x-device-id, x-app-pin, x-live-guest-key');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/*
 * Updates never show empty data: while a new server version is still loading the database, API requests
 * wait for it (up to 20 s) instead of being answered from an empty / old copy. Nothing saved in that time
 * can be lost either. If it takes longer, a clear "updating" 503 tells the app to keep what it has and retry.
 */
const STARTUP_WAIT_MS = 20_000;
app.use('/api', (req: Request, res: Response, next: express.NextFunction) => {
  if (db.isReady || req.path === '/health') return next();
  let done = false;
  const timer = setTimeout(() => {
    if (done) return;
    done = true;
    res.set('Retry-After', '5').status(503).json({ error: 'Echat is updating. Please wait a moment.', updating: true });
  }, STARTUP_WAIT_MS);
  void db.ready.then(() => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    next();
  });
});

app.use('/api', originCheck(CORS_ORIGINS)); // CSRF: changes only from the Echat app
app.use(hideServerErrors); // 500 answers never show server details
app.use(express.json({ limit: '3mb' })); // 2 MB binary payload plus base64 and JSON overhead
app.use(express.urlencoded({ extended: true, limit: '3mb' }));
app.use('/api', validateForms); // every form is checked on the server too

// Brute-force protection per internet address. Many Orange / Africell phones share ONE address, so only
// failed tries count and the limit is wide; the strict limit (5 tries) below is per email.
const authRateLimit = rateLimit('auth', 200, 15 * 60 * 1000, 'Too many attempts. Please try again in 15 minutes.', () => '', true);
app.use('/api/auth', authRateLimit);
app.use('/api/admin/claim', authRateLimit);
// Login and password-reset codes: 5 tries per 15 minutes for each email (from the same network).
const loginLimit = rateLimit('login', 5, 15 * 60 * 1000, 'Too many tries. Please wait 15 minutes and try again.',
  req => String(req.body?.email || '').toLowerCase().trim().slice(0, 200), true);
app.use(['/api/auth/login', '/api/verify/reset/confirm', '/api/verify/signup/confirm'], loginLimit);
// Status sharing and Status privacy: generous for people, a wall for scripts.
app.use('/api/statuses', rateLimit('statuses', 60, 10 * 60 * 1000, 'You shared a lot just now. Please wait a few minutes.', req => String(req.get('x-user-id') || '')));
app.use('/api/broadcasts/:id/send', rateLimit('broadcast-send', 30, 10 * 60 * 1000, 'You sent many broadcasts just now. Please wait a few minutes.', req => String(req.get('x-user-id') || '')));
// Linked devices: a new device may ask for a QR code now and then; polling its status is cheap.
app.use('/api/link-pair/start', rateLimit('link-start', 60, 10 * 60 * 1000, 'Too many QR codes from this network. Please wait a few minutes.'));
app.use('/api/link-pair', rateLimit('link-pair', 600, 10 * 60 * 1000, 'Please wait a little and try again.'));
app.use('/api/link-device', rateLimit('link-device', 60, 10 * 60 * 1000, 'Please wait a little before linking another device.', req => String(req.get('x-user-id') || '')));
app.use('/api/chats/read-all', rateLimit('read-all', 30, 10 * 60 * 1000, 'Please wait a little before trying again.', req => String(req.get('x-user-id') || '')));
app.use('/api/status-privacy', rateLimit('status-privacy', 120, 10 * 60 * 1000, 'Too many changes. Please wait a few minutes.', req => req.method === 'GET' ? `get:${String(req.get('x-user-id') || '')}` : String(req.get('x-user-id') || '')));

// ----------------- REAL LOGIN CHECK -----------------
// "x-user-id" is only a name tag: anyone could type someone else's. It only counts when the request
// also carries that person's Firebase login token (or, on /api/live routes only, the signed Live token).
// Without proof: reading works as a guest (the name tag is removed); changes and admin get 401.
const TOKEN_FREE_PATHS = /^\/api\/(auth\/(login|register|forgot-password|reset-password)|verify\/|payments\/flutterwave\/webhook|livekit-webhook|net-test|security\/login-failed$)/;
app.use('/api', async (req: Request, res: Response, next: express.NextFunction) => {
  if (req.method === 'OPTIONS') return next();
  const full = req.originalUrl.split('?')[0].toLowerCase(); // Express ignores upper / lower case in paths
  const userId = String(req.get('x-user-id') || '');
  if (!userId || TOKEN_FREE_PATHS.test(full)) return next(); // routes that need a login answer 401 themselves
  const token = String(req.get('x-firebase-id-token') || '');
  if (token) {
    try {
      const decoded = await verifyIdTokenCached(token);
      if (decoded.uid === userId || await tokenOwnsUser(userId, token)) {
        // Logged-out device / 2-step code still needed on this device (Security settings).
        const blocked = securityGate(req, userId, decoded.authTime, full);
        if (blocked) return res.status(blocked.status).json(blocked.body);
        return next();
      }
    } catch { /* expired or fake token */ }
  }
  if (full.startsWith('/api/live/') && req.get('x-live-auth-token') && getLiveAuthUser(req)) return next();
  if (['GET', 'HEAD'].includes(req.method) && !full.startsWith('/api/admin')) {
    delete req.headers['x-user-id'];
    return next();
  }
  return res.status(401).json({ error: 'Please log in again.', code: 'session-expired' });
});
// Privacy (profile photo / About): the checked user of this request is the "viewer" for every profile sent back.
// Every JSON answer also goes through the same check, so copied photos (xxxAvatar next to xxxId) follow it too.
app.use((req: Request, res: Response, next: express.NextFunction) => {
  const viewer = () => String(req.headers['x-user-id'] || '');
  if (req.path.startsWith('/api/')) {
    const send = res.json.bind(res);
    // Login / sign-up answers set res.locals.echatViewer: the person who just logged in sees their own profile.
    res.json = (body: unknown) => send(privateProfilesFor(body, String(res.locals.echatViewer || '') || viewer()));
  }
  viewerContext(viewer, next);
});

// ----------------- STATIC UPLOADS -----------------
// Stored under data/ so a single persistent disk keeps both the database and uploads.
const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR || path.join(process.cwd(), 'data', 'uploads'));
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
const REEL_UPLOADS_DIR = path.resolve(process.env.REEL_TEMP_DIR || path.join(process.cwd(), 'data', 'reel-uploads'));
fs.mkdirSync(REEL_UPLOADS_DIR, { recursive: true });
// If a file is missing on disk (host wiped it), restore it from durable storage, then serve it.
app.get('/uploads/:name', async (req: Request, res: Response, next) => {
  try {
    const name = req.params.name;
    if (!/^[a-f0-9-]{36}\.(jpg|png|webp|gif|mp4|mov|webm|ogg|mp3|m4a|pdf|doc|docx)$/.test(name)) return next();
    const target = path.join(UPLOADS_DIR, name);
    if (fs.existsSync(target)) return next(); // normal case: express.static below serves it
    const stored = await db.getStoredFile(name);
    if (!stored) return next();
    fs.writeFileSync(target, stored.data); // cache on disk again
    res.setHeader('Content-Type', stored.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.send(stored.data);
  } catch (e) {
    next(e);
  }
});
app.use('/uploads', express.static(UPLOADS_DIR, {
  maxAge: '7d',
  setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff')
}));

const UPLOAD_MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/x-quicktime': 'mov',
  'video/mov': 'mov',
  'video/x-m4v': 'mp4',
  'video/webm': 'webm',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx'
};
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
const MAX_REEL_SIZE_BYTES = Math.min(2, Math.max(1, Number(process.env.MAX_REEL_SIZE_MB) || 2)) * 1024 * 1024;
const REEL_SMALL_CHUNK_SIZE = 1 * 1024 * 1024;
const REEL_LARGE_CHUNK_SIZE = 2 * 1024 * 1024;

interface ReelUploadSession {
  id: string;
  userId: string;
  fileName: string;
  mimeType: string;
  extension: string;
  size: number;
  chunkSize: number;
  totalChunks: number;
  receivedChunks: number[];
  createdAt: number;
  completedUrl?: string;
}

function reelUploadPath(id: string, suffix: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid upload ID');
  return path.join(REEL_UPLOADS_DIR, `${id}.${suffix}`);
}

async function readReelUpload(id: string): Promise<ReelUploadSession | null> {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
  try { return JSON.parse(await fs.promises.readFile(reelUploadPath(id, 'json'), 'utf8')) as ReelUploadSession; }
  catch { return null; }
}

async function saveReelUpload(session: ReelUploadSession) {
  const temp = reelUploadPath(session.id, 'json.tmp');
  await fs.promises.writeFile(temp, JSON.stringify(session));
  await fs.promises.rename(temp, reelUploadPath(session.id, 'json'));
}

async function pruneReelUploads() {
  try {
    const names = await fs.promises.readdir(REEL_UPLOADS_DIR);
    for (const name of names.filter(item => item.endsWith('.json'))) {
      const id = name.slice(0, -5);
      const session = await readReelUpload(id);
      if (!session || Date.now() - session.createdAt > 24 * 60 * 60 * 1000) {
        await fs.promises.rm(reelUploadPath(id, 'json'), { force: true });
        await fs.promises.rm(reelUploadPath(id, 'part'), { force: true });
      }
    }
  } catch (error) { console.warn('[Echat] Could not prune incomplete Reel uploads:', error); }
}
void pruneReelUploads();
setInterval(() => void pruneReelUploads(), 60 * 60 * 1000).unref();

app.get('/api/health', async (_req: Request, res: Response) => {
  const storage = db.healthStatus;
  // Still loading the data: "not ready yet", so Render keeps the old version serving until this one is.
  if (!db.isReady) return res.status(503).json({ status: 'starting', uptime: process.uptime() });
  const cloudinary = await checkCloudinaryHealth().catch(() => 'unknown');
  res.status(storage.state === 'degraded' ? 503 : 200).json({
    status: storage.state === 'degraded' ? 'degraded' : 'ok',
    ...(storage.state === 'degraded' ? { message: 'Database unavailable; using local storage. Data may not persist across restarts.' } : {}),
    uptime: process.uptime(),
    storage: db.persistenceStats ?? storage.state,
    // Background Firestore jobs paused because the free daily read quota ran out (no reads used to check).
    firestoreJobs: firestoreGuard.isPaused() ? { paused: true, resumesAt: new Date(firestoreGuard.resumesAt()).toISOString() } : 'running',
    turn: configuredTurnProvider(),
    learningFiles: learningFiles.status(),
    learningClasses: learningClasses.status(),
    translation: translationStatus(),
    cloudinary
  });
});

// Public check (no secrets): does the server actually get TURN servers from the provider right now?
app.get('/api/calls/ice-status', async (_req: Request, res: Response) => {
  const config = await getIceConfig('status-check');
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    provider: config.provider,
    hasTurn: config.hasTurn,
    urls: config.iceServers.flatMap(server => (Array.isArray(server.urls) ? server.urls : [server.urls]).map(url => `${url}${server.username ? ' (credentials ok)' : ''}`))
  });
});

app.get('/api/calls/ice-config', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const config = await getIceConfig(authUser.id);
  if (!config.hasTurn) console.warn('[ICE] No TURN relay configured: calls between different mobile networks may fail. Set METERED_TURN_* (or another TURN provider) on the server.');
  res.setHeader('Cache-Control', 'no-store');
  res.json(config);
});

app.get('/api/site-config', (_req: Request, res: Response) => {
  const { welcomeTitle, welcomeSubtitle, welcomeBgImage, welcomeLogo, primaryButtonText, secondaryText, appName } = db.getSiteConfig();
  res.json({ welcomeTitle, welcomeSubtitle, welcomeBgImage, welcomeLogo, primaryButtonText, secondaryText, appName });
});

const linkPreviewCache = new Map<string, { expiresAt: number; value: Record<string, string> }>();
function isPrivateIp(address: string): boolean {
  const ip = address.toLowerCase().replace(/^::ffff:/, '');
  if (ip.includes('.')) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return true;
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  return ip === '::' || ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:') || ip.startsWith('ff');
}

async function isPublicHostname(hostname: string): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return !isPrivateIp(host);
  try {
    const resolved = await lookup(host, { all: true, verbatim: true });
    return resolved.length > 0 && resolved.every(item => !isPrivateIp(item.address));
  } catch { return false; }
}

app.post('/api/link-preview', async (req: Request, res: Response) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  let target: URL;
  try { target = new URL(rawUrl); } catch { return res.status(400).json({ error: 'Invalid link URL' }); }
  const host = target.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || !await isPublicHostname(host) || target.port && !['80', '443'].includes(target.port)) {
    return res.status(400).json({ error: 'Link previews only support public HTTP or HTTPS pages' });
  }
  const cached = linkPreviewCache.get(target.href);
  if (cached && cached.expiresAt > Date.now()) return res.json(cached.value);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const response = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(target.href)}&meta=true`, { signal: controller.signal });
      if (!response.ok) throw new Error('Metadata provider unavailable');
      const body = await response.json() as { data?: { title?: string; description?: string; image?: { url?: string }; logo?: { url?: string } } };
      const data = body.data || {};
      const result: Record<string, string> = {
        url: target.href,
        domain: target.hostname.replace(/^www\./, ''),
        ...(typeof data.title === 'string' && { title: data.title.slice(0, 180) }),
        ...(typeof data.description === 'string' && { description: data.description.slice(0, 300) }),
        ...(typeof data.image?.url === 'string' && /^https:\/\//.test(data.image.url) && { image: data.image.url }),
        ...(typeof data.logo?.url === 'string' && /^https:\/\//.test(data.logo.url) && { favicon: data.logo.url })
      };
      linkPreviewCache.set(target.href, { value: result, expiresAt: Date.now() + 60 * 60 * 1000 });
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.json(result);
    } finally { clearTimeout(timer); }
  } catch {
    return res.status(502).json({ error: 'Could not fetch link preview' });
  }
});

app.put('/api/admin/site-config', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser || !isAdminUser(authUser)) return res.status(403).json({ error: 'Administrator access required' });
  const updates: Record<string, string> = {};
  for (const [key, limit] of [['welcomeTitle', 90], ['welcomeSubtitle', 280], ['primaryButtonText', 36], ['secondaryText', 280], ['appName', 48]] as const) {
    if (req.body[key] !== undefined) {
      if (typeof req.body[key] !== 'string') return res.status(400).json({ error: `Invalid ${key}` });
      updates[key] = req.body[key].trim().slice(0, limit);
    }
  }
  if (req.body.welcomeBgImage !== undefined) {
    const value = typeof req.body.welcomeBgImage === 'string' ? req.body.welcomeBgImage.trim() : '';
    if (value && !/^https:\/\//i.test(value) && !value.startsWith('/uploads/')) return res.status(400).json({ error: 'Background must be an HTTPS image URL or uploaded image' });
    updates.welcomeBgImage = value;
  }
  res.json(db.updateSiteConfig(updates));
});

// Upload a file (sent as a base64 data URL). Returns a server-relative URL.
app.post('/api/upload', async (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const { dataUrl } = req.body as { dataUrl?: unknown };
    if (typeof dataUrl !== 'string') return res.status(400).json({ error: 'dataUrl is required' });

    const match = /^data:([a-z0-9.+/-]+)(?:;[^;,]+)*;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
    if (!match) return res.status(400).json({ error: 'Invalid file data' });

    const ext = UPLOAD_MIME_EXT[match[1].toLowerCase()];
    if (!ext) return res.status(415).json({ error: 'Unsupported file type' });

    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
      return res.status(413).json({ error: 'File is empty or larger than 2 MB' });
    }
    // The real file must match its type: programs (.exe), scripts (.js / .php) and web pages
    // (.html / .svg) renamed to .jpg are refused.
    if (!fileMatchesType(buffer, match[1].toLowerCase())) return res.status(415).json({ error: 'This file type is not allowed.' });

    const fileName = `${crypto.randomUUID()}.${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, fileName), buffer);
    try {
      await db.putFile(fileName, match[1].toLowerCase(), buffer); // durable copy (MongoDB), if configured
    } catch (err) {
      console.error('[Echat] Could not store upload durably (kept on local disk only):', err);
    }
    res.status(201).json({ url: `/uploads/${fileName}` });
  } catch (e: unknown) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'Upload failed' });
  }
});

// Reels use resumable raw chunks; the full upload is capped at 2 MB by MAX_REEL_SIZE_BYTES.
app.post('/api/reels/upload/init', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const fileName = typeof req.body?.fileName === 'string' ? path.basename(req.body.fileName).slice(0, 180) : 'reel-video';
  const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.toLowerCase().split(';')[0] : '';
  const size = Number(req.body?.size);
  const extension = UPLOAD_MIME_EXT[mimeType];
  if (!extension || !mimeType.startsWith('video/')) return res.status(415).json({ error: 'Video format not supported - use MP4 / MOV / WebM.' });
  if (!Number.isSafeInteger(size) || size <= 0) return res.status(400).json({ error: 'Please select a video.' });
  if (size > MAX_REEL_SIZE_BYTES) return res.status(413).json({ error: 'Video too large - Max 2 MB. Please compress or trim your video.' });
  const id = crypto.randomUUID();
  const session: ReelUploadSession = {
    id, userId: authUser.id, fileName, mimeType, extension, size,
    chunkSize: size < 50 * 1024 * 1024 ? REEL_SMALL_CHUNK_SIZE : REEL_LARGE_CHUNK_SIZE,
    totalChunks: Math.ceil(size / (size < 50 * 1024 * 1024 ? REEL_SMALL_CHUNK_SIZE : REEL_LARGE_CHUNK_SIZE)), receivedChunks: [], createdAt: Date.now()
  };
  try {
    const handle = await fs.promises.open(reelUploadPath(id, 'part'), 'w');
    await handle.truncate(size);
    await handle.close();
    await saveReelUpload(session);
    res.status(201).json({ uploadId: id, chunkSize: session.chunkSize, totalChunks: session.totalChunks });
  } catch (error) {
    await fs.promises.rm(reelUploadPath(id, 'part'), { force: true });
    console.error('[Echat] Could not initialize Reel upload:', error);
    res.status(500).json({ error: 'Could not prepare the Reel upload. Please retry.' });
  }
});

app.get('/api/reels/upload/:uploadId', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const session = await readReelUpload(req.params.uploadId);
  if (!session || session.userId !== authUser.id) return res.status(404).json({ error: 'Upload session expired. Retry the Reel upload.' });
  res.json({ uploadId: session.id, fileName: session.fileName, mimeType: session.mimeType, size: session.size, chunkSize: session.chunkSize, totalChunks: session.totalChunks, receivedChunks: session.receivedChunks, completedUrl: session.completedUrl });
});

// Keep the raw limit at 5MB so uploads already started with the prior 5MB chunk size can still resume.
app.put('/api/reels/upload/:uploadId/chunk/:index', express.raw({ type: 'application/octet-stream', limit: '5mb' }), async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const session = await readReelUpload(req.params.uploadId);
  if (!session || session.userId !== authUser.id) return res.status(404).json({ error: 'Upload session expired. Retry the Reel upload.' });
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || index < 0 || index >= session.totalChunks || !Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Invalid video chunk.' });
  const offset = index * session.chunkSize;
  const expectedLength = Math.min(session.chunkSize, session.size - offset);
  if (req.body.length !== expectedLength) return res.status(400).json({ error: 'Video chunk was incomplete. Retry this upload chunk.' });
  try {
    const handle = await fs.promises.open(reelUploadPath(session.id, 'part'), 'r+');
    try {
      let written = 0;
      while (written < req.body.length) {
        const result = await handle.write(req.body, written, req.body.length - written, offset + written);
        if (result.bytesWritten <= 0) throw new Error('No progress while writing Reel chunk');
        written += result.bytesWritten;
      }
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!session.receivedChunks.includes(index)) session.receivedChunks.push(index);
    await saveReelUpload(session);
    res.json({ received: index, complete: session.receivedChunks.length === session.totalChunks });
  } catch (error) {
    console.error('[Echat] Could not store Reel upload chunk:', error);
    res.status(500).json({ error: 'Could not store this video chunk. Tap Retry to resume.' });
  }
});

app.post('/api/reels/upload/:uploadId/complete', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const session = await readReelUpload(req.params.uploadId);
  if (!session || session.userId !== authUser.id) return res.status(404).json({ error: 'Upload session expired. Retry the Reel upload.' });
  if (session.completedUrl) return res.json({ url: session.completedUrl, size: session.size, mimeType: session.mimeType, fileName: path.basename(session.completedUrl) });
  if (session.receivedChunks.length !== session.totalChunks) return res.status(409).json({ error: 'Some video chunks are missing. Tap Retry to resume.' });
  const fileName = `${crypto.randomUUID()}.${session.extension}`;
  const destination = path.join(UPLOADS_DIR, fileName);
  try {
    // Check the real first bytes: only a real video is published, never a renamed program or page.
    const handle = await fs.promises.open(reelUploadPath(session.id, 'part'), 'r');
    const head = Buffer.alloc(512);
    try { await handle.read(head, 0, 512, 0); } finally { await handle.close(); }
    if (!fileMatchesType(head, session.mimeType)) {
      await fs.promises.rm(reelUploadPath(session.id, 'part'), { force: true });
      return res.status(415).json({ error: 'This video type is not allowed. Use MP4 / MOV / WebM.' });
    }
    await fs.promises.rename(reelUploadPath(session.id, 'part'), destination);
    if (session.size <= 12 * 1024 * 1024) {
      await db.putFile(fileName, session.mimeType, await fs.promises.readFile(destination)).catch(error => console.warn('[Echat] Could not store small Reel in database; kept on persistent disk:', error));
    }
    session.completedUrl = `/uploads/${fileName}`;
    await saveReelUpload(session);
    res.status(201).json({ url: session.completedUrl, size: session.size, mimeType: session.mimeType, fileName });
  } catch (error) {
    console.error('[Echat] Could not finalize Reel upload:', error);
    res.status(500).json({ error: 'Reel upload could not be finalized. Tap Retry to resume.' });
  }
});

const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'eldermoses89@gmail.com').toLowerCase().trim();
const SUPER_ADMIN_UID = (process.env.SUPER_ADMIN_UID || process.env.VITE_SUPER_ADMIN_UID || '').trim();
const SUPER_ADMIN_EMAIL = (process.env.SUPER_ADMIN_EMAIL || process.env.VITE_SUPER_ADMIN_EMAIL || ADMIN_EMAIL).toLowerCase().trim();

function isDeveloperUser(user: any): boolean {
  return Boolean(user && (user.role === 'developer' || user.role === 'super_admin'));
}

function isAdminUser(user: any): boolean {
  return Boolean(user && (user.role === 'developer' || user.role === 'super_admin' || user.role === 'admin' || user.isAdmin === true));
}

const LIVE_DAY_MS = 24 * 60 * 60 * 1000;
function isSuperAdminLiveUser(user: any): boolean {
  return Boolean(user && (['developer', 'super_admin', 'admin', 'owner'].includes(user.role) || user.isAdmin === true || user.canApproveLive === true));
}

function liveAccountAgeDays(user: any): number {
  const createdAt = Number(user?.createdAt);
  return Number.isFinite(createdAt) && createdAt > 0 ? Math.max(0, (Date.now() - createdAt) / LIVE_DAY_MS) : 0;
}

/**
 * Copy who may go live (approve / revoke / block) to the Firestore profile in BOTH databases: the app's, and the
 * live database the Go Live functions (Vercel) check before starting a live. Only profiles that already exist
 * are updated (a missing live profile is made by Go Live from the Echat server's record, so it is right anyway).
 */
async function syncLiveProfileToFirestore(user: any): Promise<void> {
  if (!user?.id || !firestore) return;
  const uid = user.firebaseUid || user.id;
  const fields = {
    role: user.role,
    liveAccess: user.liveAccess || 'none',
    createdAt: user.createdAt,
    isOfficialDeveloper: user.isOfficialDeveloper === true,
    canApproveLive: user.canApproveLive === true,
    isBlocked: user.isBlocked === true
  };
  const stores = liveFirestore && liveFirestore !== firestore ? [firestore, liveFirestore] : [firestore];
  await Promise.all(stores.map(async store => {
    const ref = store.collection('users').doc(uid);
    try {
      const snapshot = await ref.get();
      if (!snapshot.exists) return;
      const data = snapshot.data() || {};
      if (!Object.entries(fields).every(([key, value]) => data[key] === value)) await ref.set(fields, { merge: true });
    } catch (error) {
      console.warn('[Echat] Could not sync server live eligibility to Firestore:', error instanceof Error ? error.message : error);
    }
  }));
}

/** Account age no longer approves anyone: only an admin's Approve does (so Revoke always sticks). */
function autoApproveMatureLiveUser(_user: any): boolean {
  return false;
}

function canStartLive(user: any): boolean {
  if (!user) return false;
  if (isSuperAdminLiveUser(user)) return true;
  if (user.liveAccess === 'blocked') return false;
  const mode = db.getLiveAccessMode();
  if (mode === 'everyone') return true;
  if (user.liveAccess === 'approved') return true;
  if (mode === 'admins_creators_only') return user.role === 'admin' || user.role === 'creator';
  return false;
}

/** Constant-time string comparison (avoids leaking the secret through timing). */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Helper to extract authenticated user from header
function getAuthUser(req: Request) {
  const userId = req.headers['x-user-id'] as string;
  if (!userId) return null;
  if (userId === 'user_admin_elder') return null;
  let user = db.getUserById(userId);
  if (!user && userId.trim()) {
    // Never grant developer rights here: the admin account is created only through /api/auth/register.
    const isDev = false;
    user = db.createUser({
      id: userId,
      name: 'User',
      email: `${userId}@echat.local`,
      dob: '2000-01-01',
      avatar: initialsAvatar('User'),
      coverPhoto: gradientCover('User'),
      bio: 'Echat member',
      location: 'Global',
      work: '',
      education: '',
      role: isDev ? 'developer' : 'user'
    });
  }
  return user || null;
}

function createLiveAuthToken(user: { id: string; liveAuthSecret?: string }): string {
  const secret = user.liveAuthSecret || crypto.randomBytes(32).toString('hex');
  if (!user.liveAuthSecret) db.updateUser(user.id, { liveAuthSecret: secret });
  return crypto.createHmac('sha256', secret).update(user.id).digest('hex');
}

function getLiveAuthUser(req: Request) {
  const userId = req.headers['x-user-id'];
  const user = typeof userId === 'string' ? db.getUserById(userId) : undefined;
  const suppliedToken = req.headers['x-live-auth-token'];
  if (!user || (user.isBlocked && !isSuperAdminLiveUser(user)) || typeof suppliedToken !== 'string' || !user.liveAuthSecret) return null;
  const expectedToken = crypto.createHmac('sha256', user.liveAuthSecret).update(user.id).digest('hex');
  if (!safeEqual(suppliedToken, expectedToken)) return null;
  return user;
}

// ----------------- AUTH ROUTES -----------------
// Copies the real profile (name, photo...) onto an auto-created placeholder account.
// Only placeholders can be synced; email, role and password are never changed here.
app.post('/api/auth/sync-profile', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    if (!authUser.email.endsWith('@echat.local')) return res.json({ user: db.sanitizeUser(authUser, authUser.id), synced: false });

    const { name, avatar, coverPhoto, bio, location } = req.body as Record<string, unknown>;
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (cleanName.length < 2 || cleanName.length > 60) return res.status(400).json({ error: 'Valid name required' });
    const reserved = ['echat official', 'super admin', 'developer', 'moderator', 'system admin', 'verified staff', 'official admin'];
    if (reserved.some(kw => cleanName.toLowerCase().includes(kw))) return res.status(400).json({ error: 'Prohibited name' });

    const updated = db.updateUser(authUser.id, {
      name: cleanName,
      ...(typeof avatar === 'string' && avatar && { avatar }),
      ...(typeof coverPhoto === 'string' && coverPhoto && { coverPhoto }),
      ...(typeof bio === 'string' && { bio }),
      ...(typeof location === 'string' && { location })
    });
    if (!updated) return res.status(404).json({ error: 'User not found' });
    const sanitized = db.sanitizeUser(updated);
    socketManager.broadcast({ type: 'user_updated', user: sanitized });
    res.json({ user: sanitized, synced: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/auth/register', async (req: Request, res: Response) => {
  try {
    const { name, email, password, dob, avatar, bio, location, termsAccepted } = req.body;
    // The account is created on Firebase first. Only the person holding that login may create (or
    // upgrade) the Echat record with the same id and email - nobody can claim someone else's.
    const proof = String(req.get('x-firebase-id-token') || '');
    const owner = proof ? await verifyIdTokenCached(proof).catch(() => null) : null;
    if (!owner) return res.status(401).json({ error: 'Please log in again.', code: 'session-expired' });
    if (typeof req.body?.id !== 'string' || (req.body.id !== owner.uid && !await tokenOwnsUser(req.body.id, proof))) {
      return res.status(403).json({ error: 'This account belongs to someone else.' });
    }
    if (typeof email !== 'string' || (owner.email && owner.email.toLowerCase() !== email.toLowerCase().trim())) {
      return res.status(403).json({ error: 'Use the same email you signed up with.' });
    }
    if (req.body?.id === 'user_admin_elder' || (typeof name === 'string' && /^elder moses\s*\(test\)$/i.test(name.trim()))) {
      return res.status(410).json({ error: 'This legacy demo account was removed.' });
    }
    if (!name || !email || !password || !dob) {
      return res.status(400).json({ error: 'Name, email, password, and Date of Birth are required' });
    }

    // Task 4: User cannot create account without checking Terms & Conditions
    if (!termsAccepted) {
      return res.status(400).json({ error: 'You must read and agree to the Echat Terms & Conditions to create an account.' });
    }

    const cleanEmail = email.toLowerCase().trim();

    // Task 4: Anti-impersonation protection for developer email
    if (cleanEmail === ADMIN_EMAIL) {
      const existingAdmin = db.getUserByEmail(ADMIN_EMAIL);
      if (existingAdmin) {
        return res.status(400).json({ error: 'Reserved administrator email: Registration is restricted.' });
      }
    }

    // Task 4: Prevent users from claiming to be developer or staff
    const reservedKeywords = ['echat official', 'super admin', 'developer', 'moderator', 'system admin', 'verified staff', 'official admin'];
    const lowerName = name.toLowerCase().trim();
    if (reservedKeywords.some(kw => lowerName.includes(kw))) {
      return res.status(400).json({ error: 'Prohibited Name: Impersonating Echat staff or developers violates Terms & Conditions.' });
    }

    const birthDate = new Date(dob);
    if (isNaN(birthDate.getTime())) {
      return res.status(400).json({ error: 'Please enter a valid Date of Birth' });
    }

    const today = new Date();
    let age = today.getFullYear() - birthDate.getFullYear();
    const monthDiff = today.getMonth() - birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
      age--;
    }

    if (age < 18) {
      return res.status(400).json({ error: 'You must be at least 18 years old to create an account on Echat.' });
    }

    const existing = db.getUserByEmail(cleanEmail);
    if (existing) {
      // Only the real owner (correct password) may re-enter an existing account.
      if (verifyPassword(password, existing.passwordHash)) {
        res.locals.echatViewer = existing.id;
        return res.json({ user: db.sanitizeUser(existing, existing.id), token: existing.id, liveAuthToken: createLiveAuthToken(existing) });
      }
      return res.status(409).json({ error: 'An account with this email already exists. Please log in.' });
    }

    if (cleanEmail === ADMIN_EMAIL) {
      const secret = process.env.ADMIN_BOOTSTRAP_PASSWORD;
      if (!secret || typeof password !== 'string' || !safeEqual(password, secret)) {
        return res.status(403).json({ error: 'Reserved administrator email: setup password required.' });
      }
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const isDev = cleanEmail === ADMIN_EMAIL;

    // A placeholder (auto-created, generic-name) account with this id already exists:
    // upgrade it with the real details instead of creating a duplicate that would never be read.
    const placeholder = typeof req.body.id === 'string' ? db.getUserById(req.body.id) : undefined;
    if (placeholder && placeholder.email.endsWith('@echat.local')) {
      const upgraded = db.updateUser(placeholder.id, {
        name: name.trim(),
        email: cleanEmail,
        dob,
        passwordHash: hashPassword(password),
        // No photo chosen: initials of the real name (the placeholder had "U" for "User").
        avatar: avatar || initialsAvatar(name.trim()),
        ...(bio && { bio }),
        ...(location && { location }),
        ...(isDev && { role: 'developer' as const, isVerified: true, isOfficialDeveloper: true })
      });
      // Repairs any "User" copied onto their older posts and comments.
      if (upgraded) void refreshEmbeddedProfile(firestore, upgraded.firebaseUid || upgraded.id, { name: upgraded.name, avatar: upgraded.avatar || '' }).catch(() => {});
      if (upgraded) { res.locals.echatViewer = upgraded.id; return res.json({ user: db.sanitizeUser(upgraded, upgraded.id), token: upgraded.id, liveAuthToken: createLiveAuthToken(upgraded) }); }
    }

    if (typeof req.body.id === 'string' && db.getUserById(req.body.id)) {
      return res.status(409).json({ error: 'This account already exists. Please log in.' });
    }

    const user = db.createUser({
      id: req.body.id,
      name: name.trim(),
      email: cleanEmail,
      password,
      dob,
      avatar,
      coverPhoto: 'https://images.unsplash.com/photo-1579546929518-9e396f3cc809?auto=format&fit=crop&w=1400&q=80',
      bio: bio || 'Excited to be on Echat! 👋',
      location: location || 'Global',
      work: '',
      education: '',
      role: isDev ? 'developer' : 'user'
    });

    res.locals.echatViewer = user.id;
    res.json({
      user: db.sanitizeUser(user, user.id),
      token: user.id,
      liveAuthToken: createLiveAuthToken(user)
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Registration failed' });
  }
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = db.getUserByEmail(email);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (user.isBlocked) {
      return res.status(403).json({ error: 'Your account has been suspended by an administrator.' });
    }

    if (!verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    // Old SHA-256 password: upgrade it to bcrypt now that we know the real password.
    if (isLegacyPasswordHash(user.passwordHash)) db.updateUser(user.id, { passwordHash: hashPassword(password) });

    res.locals.echatViewer = user.id;
    res.json({
      user: db.sanitizeUser(user, user.id),
      token: user.id,
      liveAuthToken: createLiveAuthToken(user)
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Login failed' });
  }
});

// ----------------- VERIFICATION CODES (sign-up, verify email, forgot password) -----------------
// 6-digit codes emailed by server/verification.ts. The old "reset token" endpoints are gone:
// codes are never returned to the browser.
const verifyRoute = (handler: (req: Request) => Promise<Record<string, unknown> | void>) => async (req: Request, res: Response) => {
  try {
    res.json({ success: true, ...RESPONSE_TIMING, ...(await handler(req) || {}) });
  } catch (error) {
    if (error instanceof VerificationError) {
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      return res.status(error.status).json({ error: error.message, code: error.code, ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) });
    }
    console.error('[verification] failed:', error instanceof Error ? error.message : error);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};

async function verifiedTokenUid(req: Request): Promise<string> {
  const token = String(req.body?.idToken || req.get('x-firebase-id-token') || '');
  if (!token) throw new VerificationError('Please sign in again.', 401, 'signed-out');
  try { return (await verifyFirebaseIdToken(token, firebaseProjectId)).uid; }
  catch { throw new VerificationError('Your sign-in expired. Please sign in again.', 401, 'signed-out'); }
}

app.use('/api/verify', authRateLimit);
// ----------------- PUSH NOTIFICATIONS (FCM) -----------------
// The device token is tied to the Firebase account proven by the ID token (never to a header id),
// so nobody can register their phone to receive someone else's notifications.
const pushUidOf = (userId: string) => { const found = db.getUserById(userId); return found?.firebaseUid || found?.id || userId; };
const unreadBadge = (userId: string) => db.getNotifications(userId).filter(n => !n.read).length;
const pushIcon = (avatar?: string) => (avatar && /^https:\/\//.test(avatar) ? avatar : undefined);
function pushTo(userIds: string[], payload: Omit<PushPayload, 'badge'>) {
  for (const userId of new Set(userIds)) {
    void sendPush([pushUidOf(userId)], { ...payload, badge: unreadBadge(userId) });
  }
}
const pushRoute = (handler: (uid: string, token: string, req: Request) => Promise<void>) => async (req: Request, res: Response) => {
  try {
    const uid = await verifiedTokenUid(req);
    const token = req.body?.token;
    if (!isValidPushToken(token)) return res.status(400).json({ error: 'Invalid notification token.' });
    await handler(uid, token, req);
    res.json({ success: true });
  } catch (error) {
    const status = error instanceof VerificationError ? error.status : 503;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Could not update notifications.' });
  }
};
app.get('/api/push/status', (_req: Request, res: Response) => res.json({ ready: pushReady() }));

// ----------------- VERIFIED SESSIONS (private data) -----------------
// x-user-id alone can be typed by anyone, so private routes (DMs, notifications, unread counts) and the
// live socket also need the Firebase ID token of that same account. DMs stay between the 2 people.
const verifiedTokens = new Map<string, { uid: string; email?: string; emailVerified: boolean; exp: number; authTime: number }>();
async function verifyIdTokenCached(token: string) {
  const hit = verifiedTokens.get(token);
  if (hit && hit.exp > Date.now()) return hit;
  const decoded = await verifyFirebaseIdToken(token, firebaseProjectId);
  const value = { uid: String(decoded.uid), email: typeof decoded.email === 'string' ? decoded.email : undefined, emailVerified: decoded.email_verified === true, exp: Math.min(Number(decoded.exp || 0) * 1000, Date.now() + 30 * 60 * 1000), authTime: Number((decoded as { auth_time?: number }).auth_time || 0) * 1000 };
  if (verifiedTokens.size > 5000) verifiedTokens.clear();
  verifiedTokens.set(token, value);
  return value;
}
/** True when the token's Firebase account is this Echat user (links older accounts by verified email once). */
async function tokenOwnsUser(userId: string, token: string): Promise<boolean> {
  if (!token) return false;
  const user = db.getUserById(userId);
  if (!user) return false;
  let decoded;
  try { decoded = await verifyIdTokenCached(token); } catch { return false; }
  if (user.id === decoded.uid || user.firebaseUid === decoded.uid) return true;
  if (!user.firebaseUid && decoded.emailVerified && decoded.email && user.email?.toLowerCase() === decoded.email.toLowerCase() && !db.getUserByFirebaseUid(decoded.uid)) {
    db.updateUser(user.id, { firebaseUid: decoded.uid });
    return true;
  }
  return false;
}
/**
 * Two-step check for dangerous actions (delete a Page / Group, remove an admin, transfer ownership,
 * remove verification): the person must have logged in again (password / Google / SMS) in the last
 * 10 minutes. Firebase puts that login time in the token (auth_time).
 */
const RECENT_LOGIN_MS = 10 * 60 * 1000;
async function hasRecentLogin(req: Request, user: { id: string; firebaseUid?: string } | null): Promise<boolean> {
  const token = String(req.get('x-firebase-id-token') || '');
  if (!user || !token) return false;
  try {
    const decoded = await verifyIdTokenCached(token);
    if (decoded.uid !== user.id && decoded.uid !== user.firebaseUid) return false;
    return decoded.authTime > Date.now() - RECENT_LOGIN_MS;
  } catch { return false; }
}
const REAUTH_ERROR = { error: 'Please confirm it\'s you first.', code: 'reauth-required' };

// '/api/admin/verification-requests': approving a paid blue tick must come from the real admin
// account (Firebase token), not just an x-user-id header.
// '/api/stories': stories (and voice status) are for signed-in members only, never for guests.
const PRIVATE_PREFIXES = ['/api/dm', '/api/messages', '/api/conversations', '/api/notifications', '/api/unread', '/api/verification', '/api/admin/verification-requests', '/api/admin/place-verification', '/api/admin/place-moderation', '/api/admin/place-trash', '/api/admin/place-reports', '/api/upload-relay', '/api/stories', '/api/calls', '/api/support', '/api/chat-groups', '/api/channels', '/api/admin/channels', '/api/translate', '/api/chat-cards', '/api/places', '/api/me/quick-replies', '/api/chat-media', '/api/chat-stars', '/api/status-privacy', '/api/status-audience', '/api/statuses', '/api/chat-events', '/api/chats', '/api/broadcasts', '/api/link-device', '/api/live-connect'];
app.use(PRIVATE_PREFIXES, async (req: Request, res: Response, next: express.NextFunction) => {
  if (req.method === 'OPTIONS') return next();
  // An Echat Chat live's share-link page works signed out too (server/liveConnect.ts decides what it shows).
  // A signed-in viewer only counts when the sign-in token really is theirs.
  if (req.baseUrl === '/api/live-connect' && req.path.startsWith('/public/')) {
    const viewer = getAuthUser(req);
    res.locals.liveViewerId = viewer && await tokenOwnsUser(viewer.id, String(req.get('x-firebase-id-token') || '')) ? viewer.id : '';
    return next();
  }
  // Decline on the Echat Android app's ringing call screen: no sign-in there; the call's one-time token
  // (checked by the route itself) proves it.
  if (req.baseUrl === '/api/calls' && req.method === 'POST' && /^\/[A-Za-z0-9_-]{6,64}\/decline-push$/.test(req.path)) return next();
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  if (await tokenOwnsUser(authUser.id, String(req.get('x-firebase-id-token') || ''))) return next();
  return res.status(401).json({ error: 'Your session expired. Please log in again.', code: 'session-expired' });
});
/**
 * Live connection sign-in: the token must belong to this person, and this device / login must not have been
 * logged out or unlinked (Linked devices). The socket remembers its device so unlinking closes it at once.
 */
socketManager.authVerifier = async (userId, token, deviceId) => {
  if (!await tokenOwnsUser(userId, token)) return false;
  const decoded = await verifyIdTokenCached(token).catch(() => null);
  if (!decoded) return false;
  const security = db.getUserById(userId)?.security || {};
  if ((security.revokedAuthTimes || []).includes(decoded.authTime)) return false;
  const session = deviceId ? security.sessions?.[deviceId] : undefined;
  if (session?.revokedAt && decoded.authTime <= session.revokedAt) return false;
  return { authTime: decoded.authTime };
};

// ----------------- UPLOAD RELAY (networks that block api.cloudinary.com) -----------------
// Some mobile networks (Orange SL) cannot reach api.cloudinary.com from the phone, but they reach this
// server. The app sends the image here (raw bytes, max 10 MB) and the server forwards it to Cloudinary
// with the same unsigned preset. If Cloudinary fails from here too, the file is kept on this server
// (disk + MongoDB) so the user never loses a payment screenshot.
const RELAY_CLOUD = (process.env.CLOUDINARY_CLOUD_NAME || process.env.VITE_CLOUDINARY_CLOUD_NAME || 'gcsxnba1').trim();
const RELAY_PRESET = (process.env.CLOUDINARY_UPLOAD_PRESET || process.env.VITE_CLOUDINARY_UPLOAD_PRESET || 'echat_upload').trim();
const RELAY_MAX_BYTES = 20 * 1024 * 1024; // photos up to 20 MB (the app shrinks them to ~2 MB first)
const RELAY_IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif' };
// Voice notes / voice stories (Cloudinary keeps audio under the "video" resource type).
const RELAY_AUDIO_EXT: Record<string, string> = { 'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav' };
/** JPG / PNG / GIF / WEBP / HEIC by their file signature. */
function looksLikeImage(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true; // JPEG
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true; // PNG
  if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') return true; // GIF
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return true; // WEBP
  return buffer.subarray(4, 8).toString('ascii') === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1|avif)$/.test(buffer.subarray(8, 12).toString('ascii')); // HEIC / HEIF
}

// Off switch for background sending (Android Background Sync, public/bg-send.js): the service worker asks
// here before it sends anything. On unless BACKGROUND_SEND=off is set on the server (no app update needed).
app.get('/api/client-config', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const send = String(process.env.BACKGROUND_SEND || '').toLowerCase() !== 'off';
  // Stage B (uploads in the background: long voice notes, event photos) has its own switch: BACKGROUND_UPLOADS=off.
  res.json({ backgroundSend: send, backgroundUploads: send && String(process.env.BACKGROUND_UPLOADS || '').toLowerCase() !== 'off' });
});

// Private developer log: short notes from both apps about background failures and crashes (server/diagLog.ts).
// Log lines only, never the database. Wide limit per network (many phones share one address), small bodies.
app.post('/api/diag', rateLimit('diag', 300, 10 * 60 * 1000, 'Too many notes.'), express.text({ type: () => true, limit: '24kb' }), (req: Request, res: Response) => {
  logDiagNotes(req.body);
  res.status(204).end();
});

// Go Live → Test connection: the app uploads ~400 KB here and times it (nothing is stored).
app.post('/api/net-test', express.raw({ type: () => true, limit: '1mb' }), (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ bytes: Buffer.isBuffer(req.body) ? req.body.length : 0 });
});

/**
 * "Download" for phones that can't reach the photo host directly (some networks block it): the server
 * fetches the Echat photo / video and hands it over as a file. Only Echat's own media, signed-in members only.
 */
app.get('/api/media/download', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  let target: URL;
  try { target = new URL(String(req.query.url || '')); } catch { return res.status(400).json({ error: 'This file is not available.' }); }
  const ours = target.protocol === 'https:' && target.hostname === 'res.cloudinary.com' && target.pathname.startsWith(`/${RELAY_CLOUD}/`);
  if (!ours) return res.status(400).json({ error: 'This file is not available.' });
  try {
    const response = await fetch(target.href);
    const type = String(response.headers.get('content-type') || '').split(';')[0];
    if (!response.ok || !response.body || !/^(image|video|audio)\//.test(type)) return res.status(404).json({ error: 'This file is not available.' });
    const size = Number(response.headers.get('content-length') || 0);
    if (size > 150 * 1024 * 1024) return res.status(413).json({ error: 'This file is too large to save.' });
    res.setHeader('Content-Type', type);
    if (size) res.setHeader('Content-Length', String(size));
    res.setHeader('Content-Disposition', 'attachment; filename="Echat-media"');
    res.setHeader('Cache-Control', 'private, max-age=300');
    const { Readable } = await import('node:stream');
    Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream).pipe(res);
  } catch (error) {
    console.warn('[Download] could not fetch media:', error instanceof Error ? error.message : error);
    if (!res.headersSent) res.status(503).json({ error: 'Could not save. Please try again.' });
  }
});

app.post('/api/upload-relay', express.raw({ type: () => true, limit: RELAY_MAX_BYTES }), async (req: Request, res: Response) => {
  const authUser = getAuthUser(req)!;
  const mime = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const isAudio = Boolean(RELAY_AUDIO_EXT[mime]);
  const ext = RELAY_IMAGE_EXT[mime] || RELAY_AUDIO_EXT[mime];
  const body = req.body as Buffer;
  if (!ext) return res.status(415).json({ error: 'This photo type is not supported' });
  if (!Buffer.isBuffer(body) || body.length === 0) return res.status(400).json({ error: 'The image was empty. Please choose it again.' });
  // Check the real file type from its first bytes (never trust the name or the browser's type).
  if (isDangerousFile(body) || (!isAudio && !looksLikeImage(body)) || (isAudio && !fileMatchesType(body, mime))) return res.status(415).json({ error: 'This photo type is not supported' });
  const folder = /^echat\/[a-z0-9/_-]{1,60}$/i.test(String(req.query.folder || '')) ? String(req.query.folder) : 'echat/images';
  try {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(body)], { type: mime }), `upload.${ext}`);
    form.append('upload_preset', RELAY_PRESET);
    form.append('folder', folder);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(RELAY_CLOUD)}/${isAudio ? 'video' : 'image'}/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(45_000) });
    const data = await response.json().catch(() => ({})) as { secure_url?: string; error?: { message?: string } };
    if (response.ok && data.secure_url) {
      console.log('[Echat upload-relay] Cloudinary OK for', authUser.id, body.length, 'bytes');
      return res.status(201).json({ url: data.secure_url, via: 'cloudinary' });
    }
    console.error('[Echat upload-relay] Cloudinary rejected the upload:', response.status, data.error?.message || '(no message)');
  } catch (err) {
    console.error('[Echat upload-relay] Could not reach Cloudinary from the server:', err instanceof Error ? err.message : err);
  }
  // Fallback: keep it here so nothing is lost.
  try {
    const fileName = `${crypto.randomUUID()}.${ext}`;
    fs.writeFileSync(path.join(UPLOADS_DIR, fileName), body);
    await db.putFile(fileName, mime, body).catch(err => console.error('[Echat upload-relay] durable copy failed:', err));
    const proto = String(req.get('x-forwarded-proto') || req.protocol).split(',')[0];
    return res.status(201).json({ url: `${proto === 'http' && !/localhost|127\.0\.0\.1/.test(req.get('host') || '') ? 'https' : proto}://${req.get('host')}/uploads/${fileName}`, via: 'server' });
  } catch (err) {
    console.error('[Echat upload-relay] local fallback failed:', err);
    return res.status(500).json({ error: 'Upload failed. Please try again.' });
  }
});

// Health: can the server reach Cloudinary? (checked at most every 10 minutes)
let cloudinaryHealth: { state: string; at: number } = { state: 'unknown', at: 0 };
async function checkCloudinaryHealth(): Promise<string> {
  if (Date.now() - cloudinaryHealth.at < 10 * 60_000) return cloudinaryHealth.state;
  let state = 'unreachable';
  try {
    // An empty upload with the preset answers 400 "Missing required parameter - file" when the cloud + preset exist.
    const form = new FormData(); form.append('upload_preset', RELAY_PRESET);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(RELAY_CLOUD)}/image/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(8000) });
    const data = await response.json().catch(() => ({})) as { error?: { message?: string } };
    const msg = (data.error?.message || '').toLowerCase();
    state = msg.includes('file') ? 'ok' : `error: ${data.error?.message || response.status}`;
    if (state !== 'ok') console.error('[Echat] Cloudinary health check:', response.status, data.error?.message);
  } catch (err) { console.error('[Echat] Cloudinary health check failed:', err instanceof Error ? err.message : err); }
  cloudinaryHealth = { state, at: Date.now() };
  return state;
}

// ----------------- UNREAD COUNTS (live badges) -----------------
// Kept on the user's own Firestore profile (users/{uid}.unread) so the app's Firestore listener updates
// the red badges instantly, and also sent over the socket. Recomputed (debounced) whenever messages or
// notifications change.
/** Unread group chat messages (set when the group routes start). */
let groupUnread: (userId: string) => Promise<number> = async () => 0;
/** Echat Chat location / poll messages (server/chatCards.ts); set when the routes are registered. */
let chatCards: ChatCardsApi = { liveStarted() {}, async endLive() {}, eventCreated() {} };
async function computeUnread(userId: string) {
  // Only the unread messages sent to me (light copies), not every message I ever had.
  const dms = await db.listUnreadDirectHeadsFor(userId).catch(() => []);
  const dmUnread = dms.filter(m => m.senderId !== userId && !(m as { readAt?: number | null }).readAt && visibleDm(userId, m)).length;
  const groupsUnread = await groupUnread(userId).catch(() => 0);
  return {
    messages: dmUnread + db.countUnreadLegacyMessages(userId) + groupsUnread,
    notifications: db.getNotifications(userId).filter(n => !n.read && !n.seen && n.type !== 'message').length
  };
}
const unreadTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lastUnread = new Map<string, string>();
function syncUnread(userId: string | undefined) {
  if (!userId) return;
  clearTimeout(unreadTimers.get(userId));
  unreadTimers.set(userId, setTimeout(async () => {
    unreadTimers.delete(userId);
    try {
      const counts = await computeUnread(userId);
      socketManager.sendToUser(userId, { type: 'unread_counts', ...counts });
      const key = `${counts.messages}/${counts.notifications}`;
      if (lastUnread.get(userId) === key || !firestore) return;
      lastUnread.set(userId, key);
      await firestore.collection('users').doc(pushUidOf(userId)).update({ unread: { ...counts, updatedAt: Date.now() } }).catch(() => {});
    } catch (error) {
      console.warn('[Unread] Could not update counts for', userId, error instanceof Error ? error.message : error);
    }
  }, 400));
}
// Every place that changes messages or notifications goes through these db methods.
{
  const addNotification = db.addNotification.bind(db);
  db.addNotification = notif => { const created = addNotification(notif); syncUnread(notif.userId); return created; };
  const upsertMessageNotification = db.upsertMessageNotification.bind(db);
  db.upsertMessageNotification = (userId, actorId, message) => { const created = upsertMessageNotification(userId, actorId, message); syncUnread(userId); return created; };
  const markNotificationsRead = db.markNotificationsRead.bind(db);
  db.markNotificationsRead = (userId, exceptTypes) => { markNotificationsRead(userId, exceptTypes); syncUnread(userId); };
  const markNotificationsSeen = db.markNotificationsSeen.bind(db);
  db.markNotificationsSeen = (userId, exceptTypes) => { markNotificationsSeen(userId, exceptTypes); syncUnread(userId); };
  const markMessageNotificationsRead = db.markMessageNotificationsRead.bind(db);
  db.markMessageNotificationsRead = (userId, actorId) => { markMessageNotificationsRead(userId, actorId); syncUnread(userId); };
  const markConversationSeen = db.markConversationSeen.bind(db);
  db.markConversationSeen = (viewerId, partnerId) => { markConversationSeen(viewerId, partnerId); syncUnread(viewerId); };
  const addMessage = db.addMessage.bind(db);
  db.addMessage = msg => { const created = addMessage(msg); syncUnread(msg.receiverId); return created; };
  const insertDirectMessage = db.insertDirectMessage.bind(db);
  db.insertDirectMessage = async message => { await insertDirectMessage(message); syncUnread((message as { receiverId?: string }).receiverId); };
  const markDirectMessagesRead = db.markDirectMessagesRead.bind(db);
  db.markDirectMessagesRead = async (senderId, receiverId, readAt) => { await markDirectMessagesRead(senderId, receiverId, readAt); syncUnread(receiverId); };
}
app.get('/api/unread', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req)!;
  res.json(await computeUnread(authUser.id));
});
app.post('/api/push/token', pushRoute((uid, token, req) => savePushToken(uid, token, { platform: req.body?.platform, userAgent: req.get('user-agent') })));
app.post('/api/push/token/remove', pushRoute((uid, token) => removePushToken(uid, token)));

app.get('/api/verify/status', (_req: Request, res: Response) => {
  const status = verificationStatus();
  res.json({ ready: status.ready, email: status.email, firebaseAdmin: status.firebaseAdmin });
});
app.post('/api/verify/signup/send', verifyRoute(async req => { await sendSignupCode(req.body?.email); }));
app.post('/api/verify/signup/confirm', verifyRoute(async req => {
  const email = normalizeEmail(req.body?.email);
  // An old account that only exists on this server keeps its id (and so its posts and friends)
  // when it verifies, if the password matches.
  const legacy = db.getUserByEmail(email);
  const legacyUid = legacy && typeof req.body?.password === 'string' && verifyPassword(req.body.password, legacy.passwordHash) ? legacy.id : undefined;
  const { uid } = await completeSignup(email, req.body?.code, req.body?.password, req.body?.name, legacyUid);
  return { uid };
}));
app.post('/api/verify/reset/send', verifyRoute(async req => {
  await sendResetCode(req.body?.email, email => Boolean(db.getUserByEmail(email)));
  return { message: 'If this account exists, we sent a code.' };
}));
app.post('/api/verify/reset/confirm', verifyRoute(async req => {
  const { email } = await completeReset(req.body?.email, req.body?.code, req.body?.newPassword);
  const legacy = db.getUserByEmail(email);
  if (legacy) db.updateUser(legacy.id, { passwordHash: hashPassword(String(req.body.newPassword)) });
  return { message: 'Your password has been changed. Log in with your new password.' };
}));
// Old token endpoints: removed for security.
app.post(['/api/auth/forgot-password', '/api/auth/reset-password'], (_req: Request, res: Response) => {
  res.status(410).json({ error: 'Please update Echat and use "Forgot password?" again.' });
});

app.get('/api/auth/me', (req: Request, res: Response) => {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  if (user.isBlocked) return res.status(403).json({ error: 'Account suspended' });
  res.json({ user: db.sanitizeUser(user, user.id) });
});

// Quick switcher to effortlessly test multiple personas
app.post('/api/auth/quick-switch', (req: Request, res: Response) => {
  if (!isDeveloperUser(getAuthUser(req))) {
    return res.status(403).json({ error: 'Account switching is restricted to administrators.' });
  }
  const { userId } = req.body;
  const user = db.getUserById(userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  // Account switching does not make the requester the data subject for privacy filtering.
  res.json({ user: db.sanitizeUser(user, getAuthUser(req)?.id), token: user.id });
});

// ----------------- USERS ROUTES -----------------
app.get('/api/users', (req: Request, res: Response) => {
  const viewer = getAuthUser(req);
  const users = db.getUsers().map(u => db.sanitizeUser(u, viewer?.id));
  res.json(users);
});

/**
 * Name, photo or Privacy > Profile photo changed: rewrite every copy saved in older posts, comments,
 * stories and reels (Facebook-style). Copies carry the photo only when everyone may see it (sharedAvatar).
 */
function refreshProfileCopies(user: User) {
  const avatar = sharedAvatar(user);
  db.refreshEmbeddedAuthor(user.id, user.name, avatar);
  const uid = user.firebaseUid || user.id;
  const profile = { name: user.name, avatar };
  void (async () => {
    // The person's own Firebase profile (only they can read it) always keeps the real photo.
    if (firestore) await firestore.collection('users').doc(uid).update({ name: user.name, avatar: realAvatar(user.avatar) }).catch(() => {});
    const count = await refreshEmbeddedProfile(firestore, uid, profile);
    if (count) console.info(`[profileSync] Updated ${count} older documents for ${uid}.`);
  })().catch(error => console.warn('[profileSync] refresh failed:', error instanceof Error ? error.message : error));
}

/** A Firestore uid -> the server's user record (ids are the Firebase uid; older accounts keep it in firebaseUid). */
function lookupProfileOwner(uid: string) {
  return uid ? db.getUserById(uid) || db.getUsers().find(u => u.firebaseUid === uid) : undefined;
}

// Live author info for cards (posts, comments, stories, reels): only public fields, never email/dob.
app.get('/api/users-public', (req: Request, res: Response) => {
  const ids = String(req.query.ids || '').split(',').map(id => id.trim()).filter(id => /^[A-Za-z0-9_-]{1,128}$/.test(id)).slice(0, 100);
  const out = ids.map(id => {
    const user = lookupProfileOwner(id);
    return user ? { ...publicProfile(user), avatar: db.sanitizeUser(user).avatar || '', id } : null;
  }).filter(Boolean);
  res.setHeader('Cache-Control', 'no-store');
  res.json(out);
});

/**
 * Security & Privacy > Profile (Public / Friends / Only Me): who may see this person's posts, reels and
 * friends on their profile. The person themself and Echat admins always can.
 */
function canSeeProfile(owner: User, viewer: User | null): boolean {
  // Blocked (either way): the profile can't be seen at all (Echat admins still can).
  if (viewer && viewer.id !== owner.id && !isAdminUser(viewer) && db.isBlockedBetween(owner.id, viewer.id)) return false;
  const setting = owner.privacySettings?.profileVisibility || 'public';
  if (setting === 'public') return true;
  if (!viewer) return false;
  if (viewer.id === owner.id || isAdminUser(viewer)) return true;
  return setting === 'friends' && owner.friends.includes(viewer.id);
}

app.get('/api/users/:id', (req: Request, res: Response) => {
  const user = db.getUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  // Get user's posts (only those the person looking at this profile is allowed to see)
  const viewer = getAuthUser(req);
  if (viewer && viewer.id !== user.id && !isAdminUser(viewer) && db.isBlockedBetween(user.id, viewer.id)) return res.status(404).json({ error: 'This profile isn\'t available.', code: 'blocked' });
  const open = canSeeProfile(user, viewer);
  const posts = open ? db.getUserPosts(user.id, viewer?.id).map(p => populatePost(p)) : [];
  const reels = open ? db.getUserReels(user.id, viewer?.id).map(p => populatePost(p)) : [];

  // Get friends details
  const friends = open ? user.friends
    .map(fId => db.getUserById(fId))
    .filter(Boolean)
    .map(f => db.sanitizeUser(f!, viewer?.id)) : [];

  res.json({
    user: db.sanitizeUser(user, viewer?.id),
    posts,
    reels,
    friends,
    ...(open ? {} : { profileLocked: user.privacySettings?.profileVisibility === 'only_me' ? 'only_me' : 'friends' })
  });
});

app.get('/api/users/:id/posts', (req: Request, res: Response) => {
  const viewer = getAuthUser(req);
  const owner = db.getUserById(req.params.id);
  if (owner && !canSeeProfile(owner, viewer)) return res.json([]);
  const visiblePosts = db.getUserPosts(req.params.id, viewer?.id).map(populatePost);
  res.json(visiblePosts);
});

app.get('/api/users/:id/reels', (req: Request, res: Response) => {
  const viewer = getAuthUser(req);
  const reelOwner = db.getUserById(req.params.id);
  if (reelOwner && !canSeeProfile(reelOwner, viewer)) return res.json([]);
  const visibleReels = db.getUserReels(req.params.id, viewer?.id).map(populatePost);
  res.json(visibleReels);
});

app.put('/api/users/:id', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser || (authUser.id !== req.params.id && !isDeveloperUser(authUser))) {
    return res.status(403).json({ error: 'Unauthorized to update this profile' });
  }

  const { name, bio, location, work, education, avatar, coverPhoto, dob, dobVisibility, birthdayReminderEnabled, reelsAutoplay, reelsWifiOnly, privacySettings, blockedUsers, v2 } = req.body;

  if (dob !== undefined && dob !== '') {
    if (typeof dob !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return res.status(400).json({ error: 'Please enter a valid date of birth' });
    const birthDate = new Date(`${dob}T00:00:00`);
    let age = new Date().getFullYear() - birthDate.getFullYear();
    const monthDelta = new Date().getMonth() - birthDate.getMonth();
    if (monthDelta < 0 || (monthDelta === 0 && new Date().getDate() < birthDate.getDate())) age--;
    if (Number.isNaN(birthDate.getTime()) || age < 18) return res.status(400).json({ error: 'Date of birth must be valid and at least 18 years ago' });
  }

  // Privacy settings: accept only known keys with known values.
  const cleanPrivacy: Record<string, unknown> | undefined =
    privacySettings && typeof privacySettings === 'object'
      ? {
          ...(['public', 'friends', 'only_me'].includes(privacySettings.postVisibility) && { postVisibility: privacySettings.postVisibility }),
          ...(['public', 'friends', 'only_me', 'month_day_only'].includes(privacySettings.dobVisibility) && { dobVisibility: privacySettings.dobVisibility }),
          ...(['everyone', 'friends', 'nobody'].includes(privacySettings.whoCanCallMe) && { whoCanCallMe: privacySettings.whoCanCallMe }),
          ...(typeof privacySettings.twoFactorAuth === 'boolean' && { twoFactorAuth: privacySettings.twoFactorAuth })
        }
      : undefined;
  const cleanBlocked: string[] | undefined = Array.isArray(blockedUsers)
    ? blockedUsers.filter((id: unknown): id is string => typeof id === 'string').slice(0, 500)
    : undefined;
  const cleanV2: Record<string, unknown> | undefined = v2 && typeof v2 === 'object' && !Array.isArray(v2)
    ? {
        ...(typeof v2.avatarMode === 'string' && ['photo', 'avatar'].includes(v2.avatarMode) && { avatarMode: v2.avatarMode }),
        ...(typeof v2.realAvatar === 'string' && v2.realAvatar.length <= 1_000_000 && { realAvatar: v2.realAvatar }),
        ...(v2.avatarConfig && typeof v2.avatarConfig === 'object' && { avatarConfig: v2.avatarConfig }),
        ...(typeof v2.profileTheme === 'string' && /^#[0-9a-f]{6}$/i.test(v2.profileTheme) && { profileTheme: v2.profileTheme }),
        ...(typeof v2.profileBanner === 'string' && v2.profileBanner.length <= 1_000_000 && { profileBanner: v2.profileBanner }),
        ...(typeof v2.profileMusic === 'string' && { profileMusic: String(v2.profileMusic).slice(0, 120) }),
        ...(typeof v2.mood === 'string' && { mood: String(v2.mood).slice(0, 60) }),
        ...(Array.isArray(v2.topFriends) && { topFriends: v2.topFriends.filter((id: unknown): id is string => typeof id === 'string').slice(0, 8) }),
        ...(['whatsapp', 'whatsappEnabled', 'whatsappDisplay', 'whatsappAutoReplyTemplate'].reduce((out, key) => {
          if (key in v2) out[key] = v2[key];
          return out;
        }, {} as Record<string, unknown>))
      }
    : undefined;

  // Task 4: Anti-impersonation protection for normal users updating profile
  if (!isDeveloperUser(authUser) && name) {
    const reservedKeywords = ['echat official', 'super admin', 'developer', 'moderator', 'system admin', 'verified staff', 'official admin'];
    const lowerName = String(name).toLowerCase().trim();
    if (reservedKeywords.some(kw => lowerName.includes(kw))) {
      return res.status(400).json({ error: 'Prohibited Name: Impersonating Echat staff or developers violates Terms & Conditions.' });
    }
  }

  const before = db.getUserById(req.params.id);
  const previousName = before?.name, previousAvatar = before?.avatar;
  const updated = db.updateUser(req.params.id, {
    ...(name && { name: String(name).trim() }),
    ...(dob !== undefined && { dob }),
    ...(['public', 'friends', 'only_me', 'month_day_only'].includes(dobVisibility) && { dobVisibility }),
    ...(typeof birthdayReminderEnabled === 'boolean' && { birthdayReminderEnabled }),
    ...(typeof reelsAutoplay === 'boolean' && { reelsAutoplay }),
    ...(typeof reelsWifiOnly === 'boolean' && { reelsWifiOnly }),
    ...(bio !== undefined && { bio }),
    ...(location !== undefined && { location }),
    ...(work !== undefined && { work }),
    ...(education !== undefined && { education }),
    ...(avatar && { avatar }),
    ...(coverPhoto && { coverPhoto }),
    ...(cleanPrivacy && { privacySettings: { ...(db.getUserById(req.params.id)?.privacySettings || {}), ...cleanPrivacy } }),
    ...(cleanBlocked && { blockedUsers: cleanBlocked }),
    ...(cleanV2 && { v2: { ...(db.getUserById(req.params.id)?.v2 || {}), ...cleanV2 } })
  });

  if (!updated) return res.status(404).json({ error: 'User not found' });
  const sanitized = db.sanitizeUser(updated);
  if (cleanPrivacy && 'whoCanCallMe' in cleanPrivacy) callPrivacyMirror.touch(updated.id);

  // Replaced profile / cover picture: delete the old file from Cloudinary (it is no longer shown anywhere).
  const previousCover = before?.coverPhoto;
  for (const old of [previousAvatar !== updated.avatar ? previousAvatar : '', previousCover !== updated.coverPhoto ? previousCover : '']) {
    if (old && old !== updated.avatar && old !== updated.coverPhoto) void destroyCloudinaryImage(old);
  }

  // Name or photo changed: refresh every copy saved in older posts/comments/stories/reels (Facebook-style).
  if (updated.name !== previousName || updated.avatar !== previousAvatar) refreshProfileCopies(updated);

  // Broadcast instant real-time update
  if (isDeveloperUser(updated)) {
    socketManager.broadcast({
      type: 'developer_profile_updated',
      user: sanitized
    });
  } else {
    socketManager.broadcast({
      type: 'user_updated',
      user: sanitized
    });
  }

  res.json(db.sanitizeUser(updated, authUser.id));
});


// ----------------- FRIENDS ROUTES -----------------
app.post('/api/friends/request', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const { toUserId } = req.body;
  if (db.isBlockedBetween(authUser.id, String(toUserId))) {
    return res.status(403).json({ error: 'You cannot send a friend request to this person.' });
  }

  const success = db.sendFriendRequest(authUser.id, toUserId);
  if (!success) return res.status(400).json({ error: 'Cannot send friend request' });
  // Sent before (a retry after a lost answer, a double tap): confirmed, nobody is notified twice.
  if (success === 'already') return res.json({ success: true, already: true });

  // Broadcast notification to recipient
  socketManager.sendToUser(toUserId, {
    type: 'new_notification',
    message: `${authUser.name} sent you a friend request.`
  });
  pushTo([String(toUserId)], { kind: 'friend_request', title: 'New friend request', body: `${authUser.name} sent you a friend request.`, url: '/friends', tag: `friend-${authUser.id}`, icon: pushIcon(authUser.avatar) });

  res.json({ success: true });
});

/** Privacy > Calls copy for the Firestore rules (see server/callPrivacyMirror.ts). */
const callPrivacyMirror = createCallPrivacyMirror({ firestore, getUser: id => db.getUserById(id), privacyExcept: (user, setting) => db.privacyExcept(user, setting), isPaused: () => firestoreGuard.isPaused() });

app.post('/api/friends/accept', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const { fromUserId } = req.body;

  const success = db.acceptFriendRequest(authUser.id, fromUserId);
  if (!success) return res.status(400).json({ error: 'This friend request is no longer there.' });
  if (success === 'already') return res.json({ success: true, already: true });
  callPrivacyMirror.touch(authUser.id, String(fromUserId));

  socketManager.sendToUser(fromUserId, {
    type: 'new_notification',
    message: `${authUser.name} accepted your friend request.`
  });
  pushTo([String(fromUserId)], { kind: 'friend_accept', title: 'Friend request accepted', body: `${authUser.name} accepted your friend request.`, url: `/profile?user=${encodeURIComponent(authUser.id)}`, tag: `friend-${authUser.id}`, icon: pushIcon(authUser.avatar) });

  res.json({ success: true });
});

app.post('/api/friends/reject', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const { fromUserId } = req.body;

  const success = db.rejectFriendRequest(authUser.id, fromUserId);
  res.json({ success });
});

app.post('/api/friends/unfriend', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const { friendId } = req.body;

  const success = db.unfriend(authUser.id, friendId);
  if (success) callPrivacyMirror.touch(authUser.id, String(friendId));
  res.json({ success });
});

// ----------------- POSTS ROUTES -----------------
/** Shared guard + audit helper for the admin console. */
function requireDeveloper(req: Request, res: Response) {
  const authUser = getAuthUser(req);
  if (!isDeveloperUser(authUser)) {
    res.status(403).json({ error: 'Access denied: Master Developer credentials required' });
    return null;
  }
  return authUser!;
}

function audit(actor: any, action: string, target?: { type?: string; id?: string; name?: string }, details?: string) {
  db.addAuditLog({
    actorId: actor.id,
    actorName: actor.name,
    action,
    targetType: target?.type,
    targetId: target?.id,
    targetName: target?.name,
    details
  });
}

function populateNotification(n: any) {
  const actor = db.getUserById(n.actorId);
  return { ...n, message: cleanNotificationText(String(n.message || '')), actor: actor ? db.sanitizeUser(actor) : null };
}

/** People really @mentioned in a text (see server/mentions.ts). */
function findMentions(text: string, requestedIds: unknown, author: User) {
  return resolveMentions(text, requestedIds, author.id, id => db.getUserById(id), () => db.getUsers(false), user => !user.isBlocked && !db.isBlockedBetween(author.id, user.id));
}

/** "<name> tagged you in a …": bell + push, once per person and place. */
function notifyMentions(author: User, people: { id: string }[], message: string, targetId: string, link?: string, commentId?: string) {
  for (const person of people) {
    if (person.id === author.id) continue;
    if (db.getNotifications(person.id).some(n => n.type === 'post_tag' && n.actorId === author.id && n.targetId === targetId && n.message === message)) continue;
    const notification = db.addNotification({ userId: person.id, actorId: author.id, type: 'post_tag', message, targetId, ...(commentId ? { commentId } : {}), ...(link ? { link } : {}), read: false });
    socketManager.sendToUser(person.id, { type: 'new_notification', notification: populateNotification(notification) });
    pushTo([person.id], { kind: 'activity', title: 'Echat', body: message, url: link || postUrl(targetId, commentId), tag: `tag-${targetId}`, icon: pushIcon(author.avatar) });
  }
}

/** The exact post (and comment) a notification / push opens: /post/<id>?comment=<commentId>. */
const postUrl = (postId: string, commentId?: string) => `/post/${encodeURIComponent(postId)}${commentId ? `?comment=${encodeURIComponent(commentId)}` : ''}`;

function populatePost(post: any) {
  const author = db.getUserById(post.authorId);
  const pageIdentity = post.pageId ? db.getPageById(post.pageId) : null;
  const populatedComments = post.comments.map((c: any) => {
    const cAuthor = db.getUserById(c.authorId);
    return {
      ...c,
      author: cAuthor ? db.sanitizeUser(cAuthor) : { name: 'Former User', avatar: '' }
    };
  });

  // People tagged in the post
  const taggedUsers = (post.taggedUserIds || [])
    .map((id: string) => db.getUserById(id))
    .filter(Boolean)
    .map((u: any) => ({ id: u.id, name: u.name, avatar: u.avatar }));

  // The original post, when this one is a re-share (only public originals are embedded)
  let sharedPost: any = null;
  if (post.sharedPostId) {
    const orig = db.getPostById(post.sharedPostId);
    if (orig && orig.privacy === 'public') {
      const oa = db.getUserById(orig.authorId);
      sharedPost = {
        id: orig.id,
        content: orig.content,
        mediaUrl: orig.mediaUrl,
        mediaType: orig.mediaType,
        createdAt: orig.createdAt,
        author: oa ? db.sanitizeUser(oa) : { id: orig.authorId, name: 'Former User', avatar: '' }
      };
    }
  }

  // The list of viewer ids stays on the server; clients only get the count (viewsCount).
  const { views: _viewerIds, ...publicPost } = post;
  return {
    ...publicPost,
    author: pageIdentity ? { id: post.authorId, name: pageIdentity.name, avatar: pageIdentity.avatar || '', isVerified: pageIdentity.isVerified === true, isPage: true, pageId: pageIdentity.id } : author ? db.sanitizeUser(author) : { name: 'Former User', avatar: '' },
    comments: populatedComments,
    taggedUsers,
    sharedPost
  };
}

// ----------------- GLOBAL SEARCH ROUTE -----------------
app.get('/api/search', (req: Request, res: Response) => {
  try {
    const query = String(req.query.q || '').trim().toLowerCase();
    if (!query) {
      return res.json({ users: [], posts: [] });
    }

    const authUser = getAuthUser(req);
    const isDev = authUser?.role === 'developer';

    // 1. Search Users
    const users = db.getUsers(isDev)
      .filter(u => {
        const nameMatch = u.name.toLowerCase().includes(query);
        const emailMatch = u.email.toLowerCase().includes(query);
        const bioMatch = Boolean(u.bio && u.bio.toLowerCase().includes(query));
        const locMatch = Boolean(u.location && u.location.toLowerCase().includes(query));
        const workMatch = Boolean(u.work && u.work.toLowerCase().includes(query));
        const eduMatch = Boolean(u.education && u.education.toLowerCase().includes(query));
        return nameMatch || emailMatch || bioMatch || locMatch || workMatch || eduMatch;
      })
      .slice(0, 15)
      .map(u => db.sanitizeUser(u));

    // 2. Search Posts (text content, feelings, author names)
    const rawPosts = db.getPosts(authUser?.id);
    const matchedPosts = rawPosts
      .filter(p => {
        const author = db.getUserById(p.authorId);
        const authorName = author ? author.name.toLowerCase() : '';
        const contentMatch = (p.content || '').toLowerCase().includes(query);
        const feelingMatch = Boolean(p.feeling && p.feeling.toLowerCase().includes(query));
        const authorMatch = authorName.includes(query);
        return contentMatch || feelingMatch || authorMatch;
      })
      .slice(0, 15)
      .map(p => populatePost(p));

    res.json({
      users,
      posts: matchedPosts
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ----------------- LINK PREVIEWS (WhatsApp / Facebook / X crawlers) -----------------
// Public, read-only summaries used by the Vercel /post/:id and /u/:id preview pages.
// Only public posts are described; nothing private (email, phone, friends-only text) is returned.
function previewAbsolute(req: Request, url: string): string {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/')) return `${req.protocol === 'http' && req.get('x-forwarded-proto') !== 'https' ? 'http' : 'https'}://${req.get('host')}${url}`;
  return '';
}
function previewText(text: string, max: number): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}
app.get('/api/preview/post/:id', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  const id = String(req.params.id || '');
  // "[Name] updated their profile picture" posts live in Firestore: pp_<uid>_<hash>.
  const photoPost = id.match(/^pp_([^_]+)_/);
  if (photoPost) {
    const owner = db.getUserById(photoPost[1]);
    if (!owner) return res.status(404).json({ error: 'Post not found' });
    return res.json({ kind: 'post', title: `${owner.name} updated their profile picture`, description: `See ${owner.name}'s new profile picture on Echat.`, image: previewAbsolute(req, owner.avatar), author: owner.name });
  }
  const post = db.getPostById(id);
  if (!post || post.privacy !== 'public') return res.status(404).json({ error: 'Post not found' });
  const author = db.getUserById(post.authorId);
  const page = post.pageId ? db.getPageById(post.pageId) : null;
  const name = page?.name || author?.name || 'Echat user';
  const images = [post.mediaType === 'video' ? post.thumbnailUrl : post.mediaUrl, ...(Array.isArray(post.mediaUrls) ? post.mediaUrls : []), post.thumbnailUrl]
    .filter((url): url is string => typeof url === 'string' && Boolean(url) && !/\.(mp4|mov|webm|m4v)(\?|$)/i.test(url));
  const firstLine = previewText(String(post.content || '').split('\n').find(line => line.trim()) || '', 200);
  res.json({
    kind: 'post',
    title: firstLine ? `${name} on Echat: "${previewText(firstLine, 70)}"` : `${name} shared a ${post.mediaType === 'video' ? 'video' : post.mediaType === 'image' ? 'photo' : 'post'} on Echat`,
    description: firstLine || `See ${name}'s post on Echat.`,
    image: previewAbsolute(req, images[0] || author?.avatar || ''),
    author: name,
    video: post.mediaType === 'video'
  });
});
app.get('/api/preview/user/:id', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  const user = db.getUserById(String(req.params.id || ''));
  if (!user || (user as { isBlocked?: boolean }).isBlocked) return res.status(404).json({ error: 'User not found' });
  res.json({ kind: 'user', title: `${user.name} | Echat`, description: previewText(user.bio || '', 200) || `${user.name} is on Echat. Chat, stream and connect.`, image: previewAbsolute(req, user.avatar), author: user.name });
});

app.get('/api/posts', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  const pageSize = 10;
  const rawCursor = typeof req.query.cursor === 'string' ? req.query.cursor : '';
  let cursor: { createdAt: number; id: string } | null = null;
  if (rawCursor) {
    try {
      const decoded = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')) as Partial<{ createdAt: number; id: string }>;
      if (!Number.isFinite(decoded.createdAt) || typeof decoded.id !== 'string') throw new Error('invalid cursor');
      cursor = { createdAt: Number(decoded.createdAt), id: decoded.id };
    } catch {
      return res.status(400).json({ error: 'Invalid feed cursor. Refresh the feed and try again.' });
    }
  }
  const rawPosts = db.getPosts(authUser?.id).filter(post => !cursor || post.createdAt < cursor.createdAt || (post.createdAt === cursor.createdAt && post.id.localeCompare(cursor.id) < 0));
  const page = rawPosts.slice(0, pageSize);
  const last = page[page.length - 1];
  const nextCursor = last ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') : null;
  res.json({ posts: page.map(populatePost), nextCursor });
});

app.get('/api/reels', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const authUser = getAuthUser(req);
  const limit = 20;
  const rawReels = db.getReels(authUser?.id)
    .filter(post => post.privacy === 'public');
  const rawCursor = typeof req.query.cursor === 'string' ? req.query.cursor : '';
  let cursor: { createdAt: number; id: string } | null = null;
  if (rawCursor) {
    try {
      const decoded = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')) as Partial<{ createdAt: number; id: string }>;
      if (!Number.isFinite(decoded.createdAt) || typeof decoded.id !== 'string') throw new Error('invalid cursor');
      cursor = { createdAt: Number(decoded.createdAt), id: decoded.id };
    } catch {
      return res.status(400).json({ error: 'Invalid Reels cursor. Refresh the feed and try again.' });
    }
  }
  const remaining = cursor
    ? rawReels.filter(post => post.createdAt < cursor!.createdAt || (post.createdAt === cursor!.createdAt && post.id.localeCompare(cursor!.id) < 0))
    : rawReels;
  const page = remaining.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = last ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString('base64url') : null;
  res.json({ reels: page.map(post => populatePost(post)), nextCursor });
});

app.get('/api/dashboard', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const identityPageId = String(req.get('x-page-id') || '');
  const identityPage = identityPageId ? db.getPageById(identityPageId) : null;
  if (identityPageId && identityPage?.ownerId !== authUser.id) return res.status(403).json({ error: 'You do not manage this Page' });
  const allUserPosts = db.getPosts(authUser.id).filter(post => post.authorId === authUser.id && (identityPage ? post.pageId === identityPage.id : !post.pageId));
  const posts = allUserPosts.filter(post => post.type === 'post');
  const reels = allUserPosts.filter(post => post.type === 'reel');
  const viewsByDay = Array.from({ length: 30 }, (_, index) => {
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - (29 - index));
    const start = day.getTime();
    const end = start + 24 * 60 * 60 * 1000;
    return { date: day.toISOString().slice(0, 10), views: allUserPosts.reduce((sum, post) => sum + (post.viewRecords || []).filter(record => record.viewedAt >= start && record.viewedAt < end).length, 0) };
  });
  const user = db.getUserById(authUser.id);
  const ranked = [...posts].sort((a, b) => (b.viewsCount || 0) - (a.viewsCount || 0));
  res.json({
    stats: {
      views: allUserPosts.reduce((sum, post) => sum + (post.viewsCount || 0), 0),
      likes: allUserPosts.reduce((sum, post) => sum + post.reactions.length, 0),
      comments: allUserPosts.reduce((sum, post) => sum + post.comments.length, 0),
    followers: identityPage ? identityPage.followers.length : user?.friends?.length || 0,
      posts: posts.length
    },
    viewsByDay,
    posts: ranked.map(populatePost),
    reels: reels.sort((a, b) => (b.viewsCount || 0) - (a.viewsCount || 0)).map(populatePost)
  });
});

app.post('/api/posts/:id/view', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const post = db.recordPostView(req.params.id, authUser.id);
  if (!post || !db.canViewPost(post, authUser.id)) return res.status(404).json({ error: 'Post not found' });
  res.json({ viewsCount: post.viewsCount || 0 });
});

app.get('/api/posts/:id/viewers', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const post = db.getPostById(req.params.id);
  if (!post || post.authorId !== authUser.id) return res.status(404).json({ error: 'Post not found' });
  const viewers = db.getPostViewRecords(post.id).map(record => {
    const viewer = db.getUserById(record.userId);
    return viewer ? { id: viewer.id, name: viewer.name, avatar: viewer.avatar, viewedAt: record.viewedAt } : null;
  }).filter((viewer): viewer is NonNullable<typeof viewer> => Boolean(viewer));
  res.json(viewers);
});

/**
 * One tap = one post. The app makes one id per new post (a UUID, kept on the phone and reused on every
 * retry), so a slow network, double taps or a refresh can't save the same post twice: a repeat gets the
 * post that is already saved. Posts deleted on this server run are remembered, so a late retry can't
 * bring one back.
 */
function clientContentId(raw: unknown, prefix: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const hex = raw.toLowerCase().replace(/-/g, '');
  return /^[0-9a-f]{32}$/.test(hex) ? `${prefix}${hex}` : undefined;
}
const deletedContentIds = new Set<string>();

app.post('/api/posts', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const clientId = clientContentId(req.body?.clientPostId, 'post_');
  if (clientId) {
    if (deletedContentIds.has(clientId)) return res.status(410).json({ error: 'This post was deleted.', code: 'deleted' });
    const existing = db.getPostById(clientId);
    if (existing) return existing.authorId === authUser.id ? res.json(populatePost(existing)) : res.status(409).json({ error: 'Please try again.', code: 'id-taken' });
  }

  const { content, mediaUrl, mediaType, feeling, privacy, taggedUserIds, type, thumbnailUrl, mediaDuration, mediaSize } = req.body;
  const v2 = req.body.v2 && typeof req.body.v2 === 'object' ? req.body.v2 : undefined;
  const requestedMediaUrls = Array.isArray(req.body.mediaUrls) ? req.body.mediaUrls : [];
  if (requestedMediaUrls.length > 12) return res.status(400).json({ error: 'A post can include at most 12 images' });
  const validMediaUrls: string[] = [];
  for (const url of requestedMediaUrls as unknown[]) {
    if (typeof url === 'string' && (/^https:\/\//i.test(url) || url.startsWith('/uploads/'))) validMediaUrls.push(url);
  }
  const mediaUrls: string[] = Array.from(new Set<string>(validMediaUrls)).slice(0, 12);
  const primaryMediaUrl: string | undefined = mediaUrls[0] || (typeof mediaUrl === 'string' ? mediaUrl : undefined);
  if (!content && !primaryMediaUrl) {
    return res.status(400).json({ error: 'Post must contain text or media' });
  }
  const safePrivacy = privacy === 'friends' || privacy === 'only_me' ? privacy : 'public';
  const safeThumbnail = typeof thumbnailUrl === 'string' && (/^https:\/\//i.test(thumbnailUrl) || thumbnailUrl.startsWith('/uploads/')) ? thumbnailUrl : undefined;
  const safeDuration = Number.isFinite(Number(mediaDuration)) && Number(mediaDuration) >= 0 ? Math.min(60 * 60 * 24, Number(mediaDuration)) : undefined;
  const safeMediaSize = Number.isSafeInteger(Number(mediaSize)) && Number(mediaSize) > 0 && Number(mediaSize) <= 250 * 1024 * 1024 ? Number(mediaSize) : undefined;
  const requestedPageId = String(req.get('x-page-id') || '');
  const actingPage = requestedPageId ? db.getPageById(requestedPageId) : null;
  if (requestedPageId && actingPage?.ownerId !== authUser.id) return res.status(403).json({ error: 'You do not manage this Page' });

  // Only your own friends can be tagged (max 20, no duplicates, nobody who blocked you)
  const cleanTaggedIds: string[] = Array.isArray(taggedUserIds)
    ? [...new Set(taggedUserIds.filter((id: unknown): id is string => typeof id === 'string'))]
        .filter(id => id !== authUser.id && authUser.friends.includes(id) && !db.isBlockedBetween(authUser.id, id))
        .slice(0, 20)
    : [];

  const safeMediaType: 'image' | 'video' | 'audio' | undefined = mediaType === 'image' || mediaType === 'video' || mediaType === 'audio' ? mediaType : undefined;
  if (safeMediaType === 'audio' && (!primaryMediaUrl || !/^https:\/\//i.test(primaryMediaUrl))) return res.status(400).json({ error: 'Voice post needs an uploaded audio file' });
  if (safeMediaType === 'audio' && safeDuration !== undefined && safeDuration > 31) return res.status(400).json({ error: 'Voice posts can be up to 30 seconds' });
  const requestedType = type === 'reel' && safeMediaType === 'video' ? 'reel' : 'post';
  const post = db.createPost(
    authUser.id,
    content || '',
    primaryMediaUrl,
    safeMediaType,
    feeling,
    safePrivacy,
    { id: clientId, taggedUserIds: cleanTaggedIds, mediaUrls, images: safeMediaType === 'image' ? mediaUrls : undefined, imagesCount: safeMediaType === 'image' ? mediaUrls.length || (primaryMediaUrl ? 1 : 0) : undefined, v2: v2 ? { feeling: typeof v2.feeling === 'string' ? v2.feeling.slice(0, 80) : undefined, privacy: safePrivacy } : undefined, type: requestedType, isReel: requestedType === 'reel', thumbnailUrl: safeThumbnail, mediaDuration: safeDuration, mediaSize: safeMediaSize }
  );
  if (actingPage) db.assignPostPageIdentity(post.id, actingPage.id);
  const mentions = findMentions(String(content || ''), req.body.mentionIds, authUser);
  if (mentions.length) db.setMentions(post.id, '', mentions);

  // Tell each tagged friend (not for private "only me" posts)
  if (safePrivacy !== 'only_me') {
    notifyMentions(authUser, mentions.filter(person => !cleanTaggedIds.includes(person.id) && db.canViewPost(post, person.id)), `${authUser.name} tagged you in a post`, post.id);
    for (const uid of cleanTaggedIds) {
      const n = db.addNotification({
        userId: uid,
        actorId: authUser.id,
        type: 'post_tag',
        message: `${authUser.name} tagged you in a post`,
        targetId: post.id,
        read: false
      });
      socketManager.sendToUser(uid, { type: 'new_notification', notification: populateNotification(n) });
    }
  }

  if (safePrivacy === 'public' || safePrivacy === 'friends') {
    for (const uid of authUser.friends.filter(id => !cleanTaggedIds.includes(id) && !mentions.some(person => person.id === id) && !db.isBlockedBetween(authUser.id, id))) {
      const notification = db.addNotification({
        userId: uid,
        actorId: authUser.id,
        type: 'post_new',
        message: `${authUser.name} shared a new post`,
        targetId: post.id,
        read: false
      });
      socketManager.sendToUser(uid, { type: 'new_notification', notification: populateNotification(notification) });
    }
  }

  const populated = populatePost(post);
  // Real-time push only for posts everyone may see; private ones reach just the people allowed to.
  if (safePrivacy === 'public') {
    socketManager.broadcast({ type: 'new_post', post: populated });
  } else {
    const audience = safePrivacy === 'friends' ? [authUser.id, ...authUser.friends] : [authUser.id];
    audience.forEach(uid => socketManager.sendToUser(uid, { type: 'new_post', post: populated }));
  }

  res.json(populated);
});

app.post('/api/posts/:id/react', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  { const target = db.getPostById(req.params.id); if (target && !db.canViewPost(target, authUser.id)) return res.status(403).json({ error: 'You can\'t react to this post.', code: 'not-allowed' }); } // blocked or hidden

  const { type } = req.body;
  const REACTIONS = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];
  const safeType = REACTIONS.includes(type) ? type : 'like';
  const before = db.getPostById(req.params.id);
  const hadReaction = Boolean(before?.reactions.some(reaction => reaction.userId === authUser.id));
  // New apps send the exact state they show ("on" / "off"), so quick taps can never flip the wrong way.
  const post = req.body.state === 'on' || req.body.state === 'off'
    ? db.setReaction(req.params.id, authUser.id, safeType, req.body.state === 'on')
    : db.toggleReaction(req.params.id, authUser.id, safeType);
  if (!post) return res.status(404).json({ error: 'Post not found' });

  const populated = populatePost(post);
  socketManager.broadcast({ type: 'post_updated', post: populated });
  const nowReacted = post.reactions.some(reaction => reaction.userId === authUser.id);
  const alreadyTold = db.getNotifications(post.authorId).some(n => n.type === 'post_reaction' && n.actorId === authUser.id && n.targetId === post.id);
  if (!hadReaction && nowReacted && !alreadyTold && post.authorId !== authUser.id) {
    const notification = db.addNotification({ userId: post.authorId, actorId: authUser.id, type: 'post_reaction', message: `${authUser.name} liked your post`, targetId: post.id, read: false });
    socketManager.sendToUser(post.authorId, { type: 'new_notification', notification: populateNotification(notification) });
  }

  res.json(populated);
});

app.post('/api/posts/:id/comments/:commentId/like', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const post = db.getPostById(req.params.id);
  if (!post || !db.canViewPost(post, authUser.id)) return res.status(404).json({ error: 'Post not found' });
  const comment = db.setCommentLike(post.id, String(req.params.commentId), authUser.id, req.body?.liked !== false);
  if (!comment) return res.status(404).json({ error: 'Comment not found' });
  socketManager.broadcast({ type: 'post_updated', post: populatePost(post) });
  res.json({ liked: comment.likes.includes(authUser.id), likes: comment.likes });
});

app.post('/api/posts/:id/comment', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  // A blocked person (either way), or someone who can't see the post, can't comment on it.
  { const target = db.getPostById(req.params.id); if (target && !db.canViewPost(target, authUser.id)) return res.status(403).json({ error: 'You can\'t comment on this post.', code: 'not-allowed' }); }

  // One tap = one comment: a retry with the same id confirms the saved comment, never adds a second one.
  const clientCommentId = clientContentId(req.body?.clientCommentId, 'comment_');
  if (clientCommentId) {
    if (deletedContentIds.has(clientCommentId)) return res.status(410).json({ error: 'This comment was deleted.', code: 'deleted' });
    const host = db.getPostById(req.params.id);
    const existing = host?.comments?.find(item => item.id === clientCommentId);
    if (host && existing) return existing.authorId === authUser.id ? res.json(populatePost(host)) : res.status(409).json({ error: 'Please try again.', code: 'id-taken' });
  }
  const text = typeof req.body.content === 'string' ? req.body.content.trim() : '';
  const audioUrl = typeof req.body.audioUrl === 'string' && /^https:\/\//i.test(req.body.audioUrl) ? req.body.audioUrl : '';
  const audioDuration = Number(req.body.audioDuration);
  if (!text && !audioUrl) {
    return res.status(400).json({ error: 'Comment content cannot be empty' });
  }
  if (audioUrl && (!Number.isFinite(audioDuration) || audioDuration <= 0 || audioDuration > 31)) {
    return res.status(400).json({ error: 'Voice comments can be up to 30 seconds' });
  }

  // Reply (Facebook style, one level): a reply to a reply joins the same thread.
  const target = typeof req.body.parentId === 'string' && req.body.parentId ? db.getPostById(req.params.id)?.comments?.find(item => item.id === req.body.parentId) : undefined;
  if (req.body.parentId && !target) return res.status(404).json({ error: 'That comment was deleted.' });
  const parentId = target ? (target.parentId || target.id) : undefined;
  const result = db.addComment(req.params.id, authUser.id, text, audioUrl ? { url: audioUrl, duration: Math.round(audioDuration) } : undefined, parentId, clientCommentId);
  if (!result) return res.status(404).json({ error: 'Post not found' });
  if (target && target.authorId !== authUser.id && !db.isBlockedBetween(target.authorId, authUser.id)) {
    const message = `${authUser.name} replied to your comment`;
    const replyNote = db.addNotification({ userId: target.authorId, actorId: authUser.id, type: 'post_comment', message, targetId: result.post.id, commentId: result.comment.id, read: false });
    socketManager.sendToUser(target.authorId, { type: 'new_notification', notification: populateNotification(replyNote) });
    pushTo([target.authorId], { kind: 'activity', title: 'Echat', body: message, url: postUrl(result.post.id, result.comment.id), tag: `reply-${result.comment.id}`, icon: pushIcon(authUser.avatar) });
  }
  const mentions = findMentions(text, req.body.mentionIds, authUser);
  if (mentions.length) {
    db.setMentions(result.post.id, result.comment.id, mentions);
    notifyMentions(authUser, mentions.filter(person => person.id !== result.post.authorId && db.canViewPost(result.post, person.id)), `${authUser.name} tagged you in a comment`, result.post.id, undefined, result.comment.id);
  }

  const populated = populatePost(result.post);
  socketManager.broadcast({ type: 'post_updated', post: populated });
  if (result.post.authorId !== authUser.id && result.post.authorId !== target?.authorId) {
    const notification = db.addNotification({ userId: result.post.authorId, actorId: authUser.id, type: 'post_comment', message: `${authUser.name} commented on your post`, targetId: result.post.id, commentId: result.comment.id, read: false });
    socketManager.sendToUser(result.post.authorId, { type: 'new_notification', notification: populateNotification(notification) });
  }

  res.json(populated);
});

/**
 * Who reacted to a post (Facebook "You and 4 others" → list): newest first, with name, @username,
 * photo and the reaction. Only for people who may see the post.
 */
app.get('/api/posts/:id/likes', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  const post = db.getPostById(String(req.params.id));
  if (!post || !db.canViewPost(post, authUser?.id || '')) return res.status(404).json({ error: 'This post is no longer available.', code: 'post-unavailable' });
  const handle = (name: string) => `@${(name || 'echatuser').toLowerCase().replace(/[^a-z0-9]+/g, '') || 'echatuser'}`;
  const likers = [...(post.reactions || [])]
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
    .map(reaction => {
      const person = db.getUserById(reaction.userId);
      if (!person || (authUser && db.isBlockedBetween(authUser.id, person.id))) return null;
      return { userId: person.id, name: person.name, username: handle(person.name), avatar: person.avatar || '', isVerified: Boolean(person.isVerified), type: reaction.type, createdAt: reaction.createdAt };
    })
    .filter(Boolean);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ postId: post.id, total: likers.length, likers });
});

/** One post (Post screen: notifications, push, shared links). Gone or not allowed → "no longer available". */
app.get('/api/posts/:id', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  const post = db.getPostById(String(req.params.id));
  if (!post || !db.canViewPost(post, authUser?.id || '')) return res.status(404).json({ error: 'This post is no longer available.', code: 'post-unavailable' });
  res.json(populatePost(post));
});

app.post('/api/posts/:id/share', (req: Request, res: Response) => {
  try {
    const original = db.getPostById(req.params.id);
    if (!original) return res.status(404).json({ error: 'Post not found' });
    // Profile picture posts have Like + Comment only (same rule as the app: utils/postRules).
    if (['profile_picture_update', 'profile_picture'].includes(String((original as { type?: unknown }).type || ''))) return res.status(400).json({ error: 'Profile picture posts cannot be shared.' });
    const { toTimeline, comment, privacy } = (req.body ?? {}) as { toTimeline?: unknown; comment?: unknown; privacy?: unknown };

    // Share onto your own timeline: creates a new post that embeds the original
    if (toTimeline === true) {
      const authUser = getAuthUser(req);
      if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
      if (!db.canViewPost(original, authUser.id)) return res.status(404).json({ error: 'Post not found' });
      if (original.privacy !== 'public' && original.authorId !== authUser.id) {
        return res.status(403).json({ error: 'Only public posts can be shared to your timeline.' });
      }

      const rootId = original.sharedPostId ?? original.id; // re-sharing a share points to the real original
      const root = db.getPostById(rootId);
      if (!root) return res.status(404).json({ error: 'The original post is no longer available.' });

      const text = typeof comment === 'string' ? comment.trim().slice(0, 2000) : '';
      const sharedPrivacy = privacy === 'friends' || privacy === 'only_me' ? privacy : 'public';
      const shared = db.createPost(authUser.id, text, undefined, undefined, undefined, sharedPrivacy, { sharedPostId: rootId });
      db.sharePost(rootId);

      const populatedShared = populatePost(shared);
      if (sharedPrivacy === 'public') {
        socketManager.broadcast({ type: 'new_post', post: populatedShared });
      } else {
        const audience = sharedPrivacy === 'friends' ? [authUser.id, ...authUser.friends] : [authUser.id];
        audience.forEach(uid => socketManager.sendToUser(uid, { type: 'new_post', post: populatedShared }));
      }
      socketManager.broadcast({ type: 'post_updated', post: populatePost(db.getPostById(rootId)!) });

      if (root.authorId !== authUser.id && sharedPrivacy === 'public') {
        const n = db.addNotification({
          userId: root.authorId,
          actorId: authUser.id,
          type: 'post_share',
          message: `${authUser.name} shared your post`,
          targetId: shared.id,
          read: false
        });
        socketManager.sendToUser(root.authorId, { type: 'new_notification', notification: populateNotification(n) });
      }
      return res.status(201).json({ success: true, post: populatedShared, sharesCount: db.getPostById(rootId)?.sharesCount });
    }

    // Sent to another app (WhatsApp, Facebook...): not counted. The share count is only real Echat shares
    // (a saved post on someone's timeline), so "2 shares" always matches the people in the shares list.
    res.json({ success: true, sharesCount: original.sharesCount || 0 });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** "2 shares" tapped: the people who shared this post to their timeline (only shares this viewer may see), newest first. */
app.get('/api/posts/:id/shares', (req: Request, res: Response) => {
  const viewer = getAuthUser(req);
  const post = db.getPostById(String(req.params.id));
  if (!post || !db.canViewPost(post, viewer?.id || '')) return res.status(404).json({ error: 'This post is no longer available.' });
  const rootId = post.sharedPostId ?? post.id;
  const shares = db.getPosts(viewer?.id)
    .filter(item => item.sharedPostId === rootId && db.canViewPost(item, viewer?.id || ''))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 200)
    .map(item => {
      const author = db.getUserById(item.authorId);
      return author ? { postId: item.id, createdAt: item.createdAt, text: (item.content || '').slice(0, 140), user: db.sanitizeUser(author, viewer?.id) } : null;
    })
    .filter(Boolean);
  res.json({ shares, total: db.getPostById(rootId)?.sharesCount || shares.length });
});

app.post('/api/posts/:id/report', (req: Request, res: Response) => {
  const { reason } = req.body;
  const success = db.reportPost(req.params.id, reason || 'Inappropriate content');
  res.json({ success, message: 'Report submitted for review.' });
});

app.put('/api/posts/:id', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const { content, privacy, feeling } = req.body as { content?: unknown; privacy?: unknown; feeling?: unknown };
    const existing = db.getPostById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Post not found' });
    if (existing.authorId !== authUser.id) return res.status(403).json({ error: 'You can only edit your own posts' });

    const newContent = typeof content === 'string' ? content.trim() : undefined;
    if (newContent !== undefined && !newContent && !existing.mediaUrl) {
      return res.status(400).json({ error: 'A post needs text or a photo/video' });
    }

    const updated = db.updatePost(req.params.id, authUser.id, {
      ...(newContent !== undefined && { content: newContent }),
      ...((privacy === 'public' || privacy === 'friends' || privacy === 'only_me') && { privacy }),
      ...(typeof feeling === 'string' && { feeling })
    });
    if (!updated) return res.status(403).json({ error: 'Cannot edit this post' });

    const populated = populatePost(updated);
    socketManager.broadcast({ type: 'post_updated', post: populated });
    res.json(populated);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ----------------- SAVED POSTS & TRENDING -----------------
app.post('/api/posts/:id/save', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    // { saved: true | false } from current apps (a repeat changes nothing); no body = flip (older apps).
    const result = db.toggleSavedPost(authUser.id, req.params.id, typeof req.body?.saved === 'boolean' ? req.body.saved : undefined);
    if (!result) return res.status(404).json({ error: 'Post not found' });
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/saved', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    res.json(db.getSavedPosts(authUser.id).map(p => populatePost(p)));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/trending', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    res.json(db.getTrendingTags(8, authUser?.id));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/posts/:id', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

  const before = db.getPostById(req.params.id);
  // Already gone (a retry from the phone's delete queue): done, nothing else is touched.
  if (!before) return res.json({ success: true, alreadyDeleted: true });
  const success = db.deletePost(req.params.id, authUser.id);
  if (!success) return res.status(403).json({ error: 'Failed or not authorized to delete post' });
  deletedContentIds.add(req.params.id);
  if (before && before.authorId !== authUser.id && isDeveloperUser(authUser)) {
    audit(authUser, 'post.delete', { type: 'post', id: before.id, name: db.getUserById(before.authorId)?.name }, (before.content || '').slice(0, 100));
  }

  socketManager.broadcast({ type: 'post_deleted', postId: req.params.id });
  res.json({ success: true });
});

// ----------------- STORIES (24H STATUS) ROUTES -----------------
app.get('/api/stories', (req: Request, res: Response) => {
  const me = getAuthUser(req);
  // Who may see each status was fixed when it was shared (Status privacy, close friends); older statuses
  // follow Privacy > Status (friends / Only Me) as before. Checked here on every request.
  const stories = db.getActiveStories().filter(s => Boolean(db.getUserById(s.authorId)) && canSeeServerStory(s, me));
  const populated = stories.map(s => {
    const author = db.getUserById(s.authorId);
    const own = Boolean(me && me.id === s.authorId);
    // Only the story owner sees who viewed it (names and photos). Everyone else gets just
    // their own entry, which is enough for the "already seen" ring on the stories bar.
    const viewers = own
      ? s.viewers.map(v => {
          const viewer = db.getUserById(v.userId);
          return { ...v, user: viewer ? { id: viewer.id, name: viewer.name, avatar: viewer.avatar } : null };
        })
      : s.viewers.filter(v => me && v.userId === me.id);
    // The audience list and the retry key are the owner's business only.
    const { allowedViewers: _list, requestKey: _key, ...shown } = s;
    void _list; void _key;
    return {
      ...shown,
      viewers,
      author: author ? db.sanitizeUser(author) : { name: 'User', avatar: '' }
    };
  });
  res.json(populated);
});

/** A new server status reaches the phones of the people who may see it. */
function announceStory(story: Story) {
  const author = db.getUserById(story.authorId);
  if (!author) return;
  const { allowedViewers: _list, requestKey: _key, ...shown } = story;
  void _list; void _key;
  const populated = { ...shown, author: db.sanitizeUser(author) };
  const audience = story.allowedViewers || [author.id];
  audience.forEach(uid => socketManager.sendToUser(uid, { type: 'story_created', story: populated }));
}

app.post('/api/stories', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

  // One tap = one story: a retry with the same id gets the saved story back.
  const clientStoryId = clientContentId(req.body?.clientStoryId, 'story_');
  if (clientStoryId) {
    if (deletedContentIds.has(clientStoryId)) return res.status(410).json({ error: 'This story was deleted.', code: 'deleted' });
    const existing = db.getStoryById(clientStoryId);
    if (existing) {
      if (existing.authorId !== authUser.id) return res.status(409).json({ error: 'Please try again.', code: 'id-taken' });
      const { allowedViewers: _list, requestKey: _key, ...shown } = existing;
      void _list; void _key;
      return res.json({ ...shown, author: db.sanitizeUser(authUser) });
    }
  }
  const { type, mediaUrl, text, backgroundGradient } = req.body;
  const closeFriends = req.body?.closeFriends === true;
  const surface = req.body?.surface === 'chat' ? 'chat' : 'eworld';
  // Saved with the status: who may see it (Status privacy / close friends), where it shows, and whether it may be shared.
  const { kind, people } = statusAudience(authUser, closeFriends);
  const placements = placementsFor(authUser, surface);
  const story = db.createStory(authUser.id, type || 'image', mediaUrl, text, backgroundGradient, { allowedViewers: people.map(person => person.id), audience: kind, closeFriends: kind === 'close_friends', allowSharing: statusView(authUser).allowSharing, ...(placements ? { placements } : {}), ...(clientStoryId ? { id: clientStoryId } : {}) });
  announceStory(story);
  const { allowedViewers: _list, ...shown } = story;
  void _list;
  res.json({ ...shown, author: db.sanitizeUser(authUser) });
});

app.post('/api/stories/:id/view', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

  const story = db.getStoryById(req.params.id);
  // Only people who may see the status can open it (or mark it seen).
  if (!story || !canSeeServerStory(story, authUser)) return res.status(404).json({ error: 'This status is no longer available.' });
  if (story.authorId !== authUser.id) db.viewStory(req.params.id, authUser.id);
  const updated = db.getStoryById(req.params.id);
  const { allowedViewers: _list, requestKey: _key, ...shown } = updated || ({} as Story);
  void _list; void _key;
  res.json({ success: true, story: updated ? {
    ...shown,
    author: db.sanitizeUser(db.getUserById(updated.authorId)!),
    viewers: updated.authorId === authUser.id ? updated.viewers.map(v => {
      const viewer = db.getUserById(v.userId);
      return { ...v, user: viewer ? { id: viewer.id, name: viewer.name, avatar: viewer.avatar } : null };
    }) : []
  } : null });
});

/** Send a request to this same server as the signed-in person (their own headers), through the normal route. */
async function asSamePerson(req: Request, path: string, body: Record<string, unknown>) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  for (const [name, value] of Object.entries(req.headers)) if (/^x-/.test(name) && typeof value === 'string') headers[name] = value;
  const answer = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  return { status: answer.status, json: await answer.json().catch(() => ({})) };
}

// ----- Echat Chat > Linked devices > Link a device (server/devicePairing.ts): QR pairing approved on the owner's phone -----
registerDevicePairing(app, {
  getAuthUser: req => getAuthUser(req),
  validDeviceId: value => validDeviceId(value),
  requestInfo: req => requestInfo(req.headers as Record<string, string>, req.ip || ''),
  lockedForNewDevices: user => lockdownActive(user.security || {}, Date.now()),
  linkSession(owner, deviceId, device, req) {
    const fresh = db.getUserById(owner.id) || owner;
    const security = fresh.security || {};
    const now = Date.now();
    // Its own session, trusted because the owner approved it from a logged-in device (no 2-step code needed).
    const session: SessionRecord = { id: deviceId, name: device.name, ip: req.ip || '', country: device.country, createdAt: now, lastSeen: now, twoFactorOkAt: now, linked: true };
    const next = addHistory({ ...security, sessions: { ...(security.sessions || {}), [deviceId]: session } }, { at: now, deviceId, name: device.name, ip: req.ip || '', country: device.country, kind: 'device-linked' });
    saveSecurity(owner.id, next);
    sendLoginAlert({ ...fresh, security: next }, session, 'New device linked');
    socketManager.sendToUser(owner.id, { type: 'device_linked', deviceId, name: device.name });
  },
  async signInToken(owner) {
    const adminAuth = getFirebaseAdminAuth();
    if (!adminAuth) throw new Error('Firebase Admin is not set up');
    return adminAuth.createCustomToken(owner.firebaseUid || owner.id);
  },
  userById: id => db.getUserById(id)
});

// ----- Echat Chat > Chats ⋮ > Broadcast lists (server/broadcasts.ts): one message, sent privately to each person -----
registerBroadcastRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  storage: () => db.moduleStorage(),
  sendDm: (req, toUserId, body) => asSamePerson(req, `/api/dm/${encodeURIComponent(toUserId)}`, body),
  async readFor(ownerId, messageId) {
    const message = await db.getDirectMessage(messageId);
    if (!message || message.senderId !== ownerId || message.deletedForEveryone) return { saved: false, read: false };
    return { saved: true, read: Boolean(message.readAt) && db.receiptsShared(ownerId, message.receiverId) };
  }
});

// ----- Echat Chat > Updates: Status privacy, close friends, reshare / forward, feed post → status (server/statusPrivacy.ts) -----
registerStatusRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  firestore: () => firestore,
  shareablePhoto: user => (String(user.privacySettings?.profilePhotoVisibility || 'public') === 'public' ? realAvatar(user.avatar) : ''),
  announce: story => announceStory(story),
  sendAs(req, target, body) {
    // Through the normal send route, so every chat rule (blocked, who can message, groups, limits) applies.
    return asSamePerson(req, target.kind === 'group' ? `/api/chat-groups/${encodeURIComponent(target.id)}/messages` : `/api/dm/${encodeURIComponent(target.id)}`, body);
  }
});

// ----------------- MESSAGES / CHAT ROUTES -----------------
// Isolated 1-on-1 DM routes. These use the dedicated Mongo collection and never touch
// the legacy `messages` array or its write-through persistence.
/**
 * Messages from the older chat store (story replies, missed calls, Marketplace orders, game invites)
 * shown in the Messages page too, so every unread message can be opened and the badge can reach 0.
 */
function legacyAsDirect(m: Message): DirectMessageRecord {
  const missed = /^__echat_missed_call__:(audio|video)$/.exec(m.text || '');
  return {
    _id: m.id,
    senderId: m.senderId,
    receiverId: m.receiverId,
    text: missed ? `[CALL]Missed ${missed[1] === 'video' ? 'video' : 'voice'} call` : (m.text || ''),
    ...(m.mediaUrl ? { mediaUrl: m.mediaUrl, mediaType: m.mediaType } : {}),
    ...(m.audioDuration !== undefined ? { audioDuration: m.audioDuration } : {}),
    ...(m.attachments?.length ? { attachments: m.attachments } : {}),
    createdAt: m.createdAt,
    readAt: m.status === 'seen' ? m.createdAt : null,
    ...(m.editedAt ? { editedAt: m.editedAt } : {}),
    ...(m.deletedForEveryone ? { deletedForEveryone: true } : {}),
    ...(m.replyTo ? { replyTo: m.replyTo } : {})
  } as DirectMessageRecord;
}

// ----- Chat actions: edit, delete for everyone / for me, clear chat (only for me), reply -----
const EDIT_WINDOW_MS = 15 * 60 * 1000;
const MEDIA_TEXT = /^(\[(VOICE|AUDIO|IMAGE|VIDEO|FILE|CALL|SIGNAL)\]|data:|__echat_missed_call__)/;
/** A private or group message, only if this person can see it right now (else null). */
async function findVisibleChatMessage(viewerId: string, id: string): Promise<(DirectMessageRecord | GroupMessageRecord) | null> {
  if (id.startsWith('gm_')) {
    const message = await db.getGroupMessage(id);
    const group = message ? db.getChatGroup(message.groupId) : undefined;
    return message && group && !message.system && groupMessageVisible(viewerId, group, message) ? message : null;
  }
  const found = await findChatMessage(id);
  const message = found?.message;
  if (!message || (message.senderId !== viewerId && message.receiverId !== viewerId) || !visibleDm(viewerId, message)) return null;
  return message;
}
/** Hidden for this viewer? ("Delete for me", or older than their "Clear chat"). */
function visibleDm(viewerId: string, m: DirectMessageRecord): boolean {
  const partnerId = m.senderId === viewerId ? m.receiverId : m.senderId;
  // Story replies / reactions that older app versions put in the older chat store (msg_ ids) never show in chat.
  return !(String(m._id).startsWith('msg_') && isStoryReactionText(m.text)) && !(m.deletedFor || []).includes(viewerId) && Number(m.createdAt) > db.chatClearedAt(viewerId, partnerId);
}
/** What the app receives: deleted-for-everyone messages carry no content; nobody sees who hid what. */
function presentDm(m: DirectMessageRecord): DirectMessageRecord {
  const { deletedFor: _hidden, ...rest } = m;
  void _hidden;
  // View once: the photo / voice note never travels with the message; the receiver opens it once (open-once).
  if (m.viewOnce && !m.deletedForEveryone) {
    return { _id: m._id, senderId: m.senderId, receiverId: m.receiverId, text: '', viewOnce: m.viewOnce, ...(m.viewedAt ? { viewedAt: m.viewedAt } : {}), createdAt: m.createdAt, readAt: m.readAt, ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.expiresAt ? { expiresAt: m.expiresAt } : {}) };
  }
  if (!m.deletedForEveryone) return presentCards(rest as DirectMessageRecord);
  return { _id: m._id, senderId: m.senderId, receiverId: m.receiverId, text: '', createdAt: m.createdAt, readAt: m.readAt, deletedForEveryone: true, ...(m.deletedAt ? { deletedAt: m.deletedAt } : {}) };
}
/** What one person receives: as presentDm, and the blue ticks (readAt) only when both people have read receipts on. */
function presentDmFor(viewerId: string, m: DirectMessageRecord): DirectMessageRecord {
  // Polls: this person's own choice (never anyone else's in an anonymous poll). Contacts: the photo as their privacy allows this person.
  const base = presentDm(m);
  const shown = !m.deletedForEveryone && !m.viewOnce && (m.poll || m.contact || m.event)
    ? { ...base, ...(m.poll ? { poll: presentPoll(m.poll, viewerId) } : {}), ...(m.contact ? { contact: presentContact(m.contact, viewerId) } : {}), ...(m.event ? { event: presentEvent(m.event, viewerId) } : {}) } as unknown as DirectMessageRecord
    : base;
  if (shown.readAt && m.senderId === viewerId && !db.receiptsShared(m.senderId, m.receiverId)) return { ...shown, readAt: null };
  return shown;
}
type FoundMessage = { store: 'dm' | 'legacy'; message: DirectMessageRecord };
async function findChatMessage(id: string): Promise<FoundMessage | null> {
  if (!/^[\w-]{1,80}$/.test(id)) return null;
  const legacy = id.startsWith('msg_') ? db.getLegacyMessage(id) : undefined;
  if (legacy) return { store: 'legacy', message: { ...legacyAsDirect(legacy), deletedFor: legacy.deletedFor } };
  const dm = await db.getDirectMessage(id);
  return dm ? { store: 'dm', message: dm } : null;
}
async function reloadChatMessage(found: FoundMessage): Promise<DirectMessageRecord | null> {
  return (await findChatMessage(found.message._id))?.message || null;
}
function emitMessageUpdate(message: DirectMessageRecord) {
  socketManager.sendToUser(message.senderId, { type: 'direct_message_updated', message: presentDmFor(message.senderId, message) });
  socketManager.sendToUser(message.receiverId, { type: 'direct_message_updated', message: presentDmFor(message.receiverId, message) });
}

app.patch('/api/dm/message/:id', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req)!;
  const found = await findChatMessage(String(req.params.id));
  if (!found || !visibleDm(authUser.id, found.message)) return res.status(404).json({ error: 'Message not found' });
  const message = found.message;
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (message.senderId !== authUser.id) return res.status(403).json({ error: 'You can only edit your own messages.' });
  if (message.deletedForEveryone) return res.status(400).json({ error: 'This message was deleted.' });
  if (!message.text || MEDIA_TEXT.test(message.text) || message.mediaUrl || message.attachments?.length) return res.status(400).json({ error: 'Only text messages can be edited.' });
  if (Date.now() - Number(message.createdAt) > EDIT_WINDOW_MS) return res.status(400).json({ error: 'Messages can only be edited for 15 minutes after sending.' });
  if (!text || text.length > 2000 || MEDIA_TEXT.test(text)) return res.status(400).json({ error: 'Type the new message (up to 2000 characters).' });
  if (text === message.text) return res.json(presentDmFor(authUser.id, message));
  const editedAt = Date.now();
  if (found.store === 'dm') await db.updateDirectMessage(message._id, { set: { text, editedAt } });
  else db.updateLegacyMessage(message._id, { text, editedAt });
  const updated = await reloadChatMessage(found);
  if (!updated) return res.status(404).json({ error: 'Message not found' });
  emitMessageUpdate(updated);
  res.json(presentDmFor(authUser.id, updated));
});

/** Message reactions (one per person, like WhatsApp): { emoji } to set or change, { emoji: null } to remove. */
const DM_REACTIONS = ['❤️', '👍', '😂', '😮', '😢', '🙏'];
app.post('/api/dm/message/:id/react', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const found = await findChatMessage(String(req.params.id));
  const message = found?.message;
  if (!found || !message || (message.senderId !== authUser.id && message.receiverId !== authUser.id) || !visibleDm(authUser.id, message)) return res.status(404).json({ error: 'Message not found' });
  if (found.store !== 'dm') return res.status(400).json({ error: 'You can\'t react to this older message.' });
  if (message.deletedForEveryone) return res.status(400).json({ error: 'This message was deleted.' });
  const emoji = req.body?.emoji;
  if (emoji !== null && !DM_REACTIONS.includes(String(emoji))) return res.status(400).json({ error: 'Choose a reaction.' });
  const partnerId = message.senderId === authUser.id ? message.receiverId : message.senderId;
  if (db.isBlockedBetween(authUser.id, partnerId)) return res.status(403).json({ error: 'You can\'t message this person.', code: 'blocked' });
  const reactions = { ...(message.reactions || {}) };
  if (emoji === null) delete reactions[authUser.id]; else reactions[authUser.id] = String(emoji);
  if (Object.keys(reactions).length) await db.updateDirectMessage(message._id, { set: { reactions } });
  else await db.updateDirectMessage(message._id, { unset: ['reactions'] });
  const updated = await reloadChatMessage(found);
  if (!updated) return res.status(404).json({ error: 'Message not found' });
  emitMessageUpdate(updated);
  res.json(presentDmFor(authUser.id, updated));
});

/** Report a message to the Echat team (with what it said), from someone in that chat. */
app.post('/api/dm/message/:id/report', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const found = await findChatMessage(String(req.params.id));
  const message = found?.message;
  if (!found || !message || (message.senderId !== authUser.id && message.receiverId !== authUser.id) || !visibleDm(authUser.id, message)) return res.status(404).json({ error: 'Message not found' });
  if (message.senderId === authUser.id) return res.status(400).json({ error: 'You can\'t report your own message.' });
  const reason = String(req.body?.reason || '').trim().slice(0, 300);
  if (reason.length < 3) return res.status(400).json({ error: 'Choose why you are reporting this message.' });
  const security = authUser.security || {};
  const recent = (security.reports || []).filter(item => Date.now() - item.at < 60 * 60_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'You sent many reports this hour. Please wait a little.' });
  const sender = db.getUserById(message.senderId);
  const said = message.deletedForEveryone ? '(deleted)' : messagePreview(message).slice(0, 300);
  const report = { id: crypto.randomUUID(), at: Date.now(), type: 'A message', subject: `Message from ${sender?.name || 'Echat user'}`, details: `${reason}\nMessage (${message._id}): ${said}` };
  saveSecurity(authUser.id, { ...security, reports: [report, ...(security.reports || [])].slice(0, 50) });
  notifyAdmins(authUser.id, `Report from ${authUser.name} · A message from ${sender?.name || 'Echat user'} (${message.senderId}) · ${reason}: ${said}`, message.senderId);
  res.status(201).json({ success: true });
});

app.post('/api/dm/message/:id/delete', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req)!;
  const scope = req.body?.scope === 'everyone' ? 'everyone' : 'me';
  const found = await findChatMessage(String(req.params.id));
  const message = found?.message;
  if (!found || !message || (message.senderId !== authUser.id && message.receiverId !== authUser.id) || !visibleDm(authUser.id, message)) return res.status(404).json({ error: 'Message not found' });
  if (scope === 'everyone') {
    if (message.senderId !== authUser.id) return res.status(403).json({ error: 'You can only delete your own messages for everyone.' });
    if (!message.deletedForEveryone) {
      const deletedAt = Date.now();
      const wipe: (keyof DirectMessageRecord)[] = ['mediaUrl', 'mediaType', 'attachments', 'audioDuration', 'replyTo', 'editedAt', 'location', 'poll', 'contact', 'event'];
      // Live location: sharing stops for good (the timer and session go too).
      if (message.location?.live) await chatCards.endLive('dm', message._id, 'deleted').catch(() => undefined);
      if (found.store === 'dm') await db.updateDirectMessage(message._id, { set: { deletedForEveryone: true, deletedAt, text: '' }, unset: wipe });
      else db.updateLegacyMessage(message._id, { deletedForEveryone: true, text: '' }, ['mediaUrl', 'mediaType', 'attachments', 'audioDuration', 'replyTo', 'editedAt', 'editHistory']);
    }
    const updated = await reloadChatMessage(found);
    if (updated) emitMessageUpdate(updated);
    syncUnread(message.receiverId);
    return res.json({ success: true, message: updated ? presentDmFor(authUser.id, updated) : null });
  }
  // The sender hiding their own live location also stops sharing it (no tracking left running unseen).
  if (found.store === 'dm' && message.senderId === authUser.id && liveIsActive(message.location)) await chatCards.endLive('dm', message._id, 'deleted').catch(() => undefined);
  if (found.store === 'dm') await db.updateDirectMessage(message._id, { addDeletedFor: authUser.id });
  else db.deleteMessageForUser(message._id, authUser.id);
  socketManager.sendToUser(authUser.id, { type: 'direct_message_hidden', id: message._id });
  syncUnread(authUser.id);
  res.json({ success: true });
});

app.post('/api/dm/:userId/clear', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req)!;
  const partnerId = String(req.params.userId || '');
  if (!db.getUserById(partnerId)) return res.status(404).json({ error: 'User not found' });
  const now = Date.now();
  db.clearChatFor(authUser.id, partnerId, now);
  // Nothing hidden may stay "unread", or the badge would get stuck.
  await db.markDirectMessagesRead(partnerId, authUser.id, now).catch(() => {});
  db.markConversationSeen(authUser.id, partnerId);
  db.markMessageNotificationsRead(authUser.id, partnerId);
  socketManager.sendToUser(authUser.id, { type: 'dm_chat_cleared', partnerId, clearedAt: now });
  res.json({ success: true, clearedAt: now });
});

app.get('/api/dm/conversations', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  try {
    // Light copies of every message (who / when / read / hidden), then the full text only of each chat's last
    // message. Old voice notes and photos live inside message text, so reading them all made the list slow.
    const legacy = db.listLegacyMessagesForUser(authUser.id).map(legacyAsDirect);
    const heads = [...await db.listDirectMessageHeadsForUser(authUser.id), ...legacy].filter(message => visibleDm(authUser.id, message));
    const latestByPartner = new Map<string, DirectMessageRecord>();
    const unreadByPartner = new Map<string, number>();
    // The product a chat is about (latest listing / offer card), for the photo in the Messages list.
    const marketByPartner = new Map<string, { at: number; listingId: string; title: string; photo: string; price: number }>();
    for (const message of heads) {
      const partnerId = message.senderId === authUser.id ? message.receiverId : message.senderId;
      const current = latestByPartner.get(partnerId);
      if (!current || Number(message.createdAt) > Number(current.createdAt)) latestByPartner.set(partnerId, message);
      if (message.senderId === partnerId && message.receiverId === authUser.id && message.readAt === null) unreadByPartner.set(partnerId, (unreadByPartner.get(partnerId) || 0) + 1);
      const card = typeof message.text === 'string' ? marketCardOf(message.text) : null;
      if (card && (card.type === 'listing' || card.type === 'offer') && (marketByPartner.get(partnerId)?.at || 0) < Number(message.createdAt)) {
        marketByPartner.set(partnerId, { at: Number(message.createdAt), listingId: card.listingId, title: card.title, photo: card.photo, price: card.price });
      }
    }
    const legacyIds = new Set(legacy.map(message => message._id));
    const full = new Map((await db.getDirectMessagesByIds([...latestByPartner.values()].filter(message => !legacyIds.has(message._id)).map(message => message._id))).map(message => [message._id, message]));
    const conversations = [...latestByPartner.entries()].map(([partnerId, head]) => {
      const partner = db.getUserById(partnerId);
      if (!partner) return null;
      const lastMessage = presentDmFor(authUser.id, full.get(head._id) || head);
      return {
        user: db.sanitizeUser(partner, authUser.id),
        // "You (Message yourself)": only Echat Chat shows it (the app leaves it out of every other list).
        ...(partnerId === authUser.id ? { self: true } : {}),
        lastMessage,
        ...(marketByPartner.has(partnerId) ? { market: (({ at: _at, ...rest }) => rest)(marketByPartner.get(partnerId)!) } : {}),
        unreadCount: unreadByPartner.get(partnerId) || 0
      };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item))
      .sort((a, b) => Number(b.lastMessage.createdAt) - Number(a.lastMessage.createdAt));
    return res.json({ conversations });
  } catch (error) {
    console.error('[DM] Could not list conversations:', error);
    return res.status(503).json({ error: 'Messages are not available right now. Please try again.' });
  }
});

app.get('/api/dm/:userId', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const otherUserId = String(req.params.userId || '');
  if (otherUserId !== authUser.id && !db.getUserById(otherUserId)) return res.status(404).json({ error: 'User not found' });
  try {
    // Slow networks: ?limit=50 (&before=<time>) sends one page, newest first in the database, as
    // { messages (oldest first), hasMore }. Without it (older app versions): the whole chat as before.
    const limit = Math.min(200, Math.max(0, Math.floor(Number(req.query.limit) || 0)));
    if (limit) {
      const before = Math.max(0, Number(req.query.before) || 0);
      const page = await db.listDirectMessagesPage(authUser.id, otherUserId, limit + 1, before);
      const legacy = db.getConversation(authUser.id, otherUserId).map(legacyAsDirect).filter(message => !before || Number(message.createdAt) < before);
      const newestFirst = [...page, ...legacy].sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
      const hasMore = newestFirst.length > limit;
      const shown = newestFirst.slice(0, limit).filter(message => visibleDm(authUser.id, message)).map(message => presentDmFor(authUser.id, message));
      return res.json({ messages: shown.reverse(), hasMore });
    }
    const merged = [...await db.listDirectMessagesBetween(authUser.id, otherUserId), ...db.getConversation(authUser.id, otherUserId).map(legacyAsDirect)]
      .filter(message => visibleDm(authUser.id, message)).map(message => presentDmFor(authUser.id, message));
    return res.json(merged.sort((a, b) => Number(a.createdAt) - Number(b.createdAt)));
  } catch (error) {
    console.error('[DM] Could not load conversation:', error);
    return res.status(503).json({ error: 'Messages are not available right now. Please try again.' });
  }
});

app.post('/api/dm/:userId/read', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const senderId = String(req.params.userId || '');
  if (!db.getUserById(senderId)) return res.status(404).json({ error: 'User not found' });
  try {
    const readAt = Date.now();
    // Opening a chat reads EVERYTHING from that person, in both chat stores, so the badge goes to 0.
    await db.markDirectMessagesRead(senderId, authUser.id, readAt);
    db.markConversationSeen(authUser.id, senderId);
    db.markMessageNotificationsRead(authUser.id, senderId);
    // Read receipts off (either person): the sender never learns the messages were read.
    if (db.receiptsShared(authUser.id, senderId)) socketManager.sendToUser(senderId, {
      type: 'direct_messages_read',
      readerId: authUser.id,
      senderId,
      readAt
    });
    return res.json({ success: true });
  } catch (error) {
    console.error('[DM] Could not mark conversation read:', error);
    return res.status(503).json({ error: 'Messages are not available right now. Please try again.' });
  }
});

/** Send a chat message from the server side (Marketplace cards): live to both phones, bell + push to the receiver. */
async function deliverDm(sender: User, receiverId: string, text: string, notifyText: string) {
  const message = { _id: crypto.randomUUID(), senderId: sender.id, receiverId, text, createdAt: Date.now(), readAt: null };
  await db.insertDirectMessage(message);
  const receiver = db.getUserById(receiverId);
  if (receiver) {
    socketManager.sendToUser(sender.id, { type: 'direct_message', message, partner: db.sanitizeUser(receiver, sender.id) });
    socketManager.sendToUser(receiverId, { type: 'direct_message', message, partner: db.sanitizeUser(sender, receiverId) });
    const notif = db.upsertMessageNotification(receiverId, sender.id, notifyText);
    socketManager.sendToUser(receiverId, { type: 'new_notification', notification: populateNotification(notif) });
    pushTo([receiverId], { kind: 'message', title: 'Echat Marketplace', body: notifyText, url: `/messages?chat=${encodeURIComponent(sender.id)}`, tag: `chat-${sender.id}`, icon: pushIcon(sender.avatar) });
  }
  return message;
}

/** E-Chat Assistant reply: saved as a message from the team account, flagged autoReply, live to both phones + push. */
async function deliverAutoReply(teamId: string, receiverId: string, reply: AutoReply) {
  const team = db.getUserById(teamId);
  const receiver = db.getUserById(receiverId);
  if (!team || !receiver) return;
  const message: DirectMessageRecord = { _id: crypto.randomUUID(), senderId: teamId, receiverId, text: reply.text, ...(reply.replyTo ? { replyTo: reply.replyTo } : {}), autoReply: true, createdAt: Date.now(), readAt: null };
  await db.insertDirectMessage(message);
  socketManager.sendToUser(teamId, { type: 'direct_message', message, partner: db.sanitizeUser(receiver, teamId) });
  socketManager.sendToUser(receiverId, { type: 'direct_message', message, partner: db.sanitizeUser(team, receiverId) });
  const preview = reply.text.length > 50 ? `${reply.text.slice(0, 50)}…` : reply.text;
  const notif = db.upsertMessageNotification(receiverId, teamId, `${team.name}: ${preview}`);
  socketManager.sendToUser(receiverId, { type: 'new_notification', notification: populateNotification(notif) });
  pushTo([receiverId], { kind: 'message', title: team.name, body: preview, url: `/messages?chat=${encodeURIComponent(teamId)}`, tag: `chat-${teamId}`, icon: pushIcon(team.avatar) });
}

// ON / OFF switch for the E-Chat Assistant (siteConfig/autoAssistant { enabled }), read at most once a minute. ON by default.
let assistantSwitch = { at: 0, enabled: true };
const autoAssistant = createAutoAssistant({
  getUser: id => db.getUserById(id),
  listBetween: (a, b) => db.listDirectMessagesBetween(a, b),
  isBlockedBetween: (a, b) => db.isBlockedBetween(a, b),
  async isEnabled() {
    if (!firestore || Date.now() - assistantSwitch.at < 60_000) return assistantSwitch.enabled;
    // Firestore slow or down: keep the last known setting (never hold up a reply for long).
    const snap = await Promise.race([firestore.collection('siteConfig').doc('autoAssistant').get().catch(() => null), new Promise<null>(resolve => setTimeout(() => resolve(null), 3_000))]);
    assistantSwitch = { at: Date.now(), enabled: snap ? snap.data()?.enabled !== false : assistantSwitch.enabled };
    return assistantSwitch.enabled;
  },
  deliver: deliverAutoReply
});

const OFFERS_COLLECTION = 'echat_market_offers';
const offerRate = new Map<string, number[]>();
async function loadListing(id: string) {
  if (!firestore || !/^[\w-]{1,128}$/.test(id)) return null;
  const snap = await firestore.collection(LISTINGS_COLLECTION).doc(id).get();
  return snap.exists ? { id: snap.id, ...(snap.data() || {}) } as Record<string, unknown> & { id: string } : null;
}
const listingCardFields = (listing: Record<string, unknown> & { id: string }) => ({
  listingId: listing.id,
  title: String(listing.title || 'Item').slice(0, 100),
  price: Number(listing.price) || 0,
  photo: Array.isArray(listing.photos) && typeof listing.photos[0] === 'string' ? String(listing.photos[0]) : ''
});
const sellerOf = (listing: Record<string, unknown>) => db.getUserById(String(listing.sellerId || '')) || db.getUserByFirebaseUid(String(listing.sellerId || ''));
/** Send the "Hi, is this still available?" listing card once per buyer + listing (no duplicates). */
async function ensureListingCard(buyer: User, seller: User, listing: Record<string, unknown> & { id: string }, text?: string) {
  const between = await db.listDirectMessagesBetween(buyer.id, seller.id);
  const already = between.some(message => { const card = marketCardOf(message.text); return card?.type === 'listing' && card.listingId === listing.id; });
  if (already && !text) return false;
  const card = { ...listingCardFields(listing), text: (text || 'Hi, is this still available?').slice(0, 300) };
  await deliverDm(buyer, seller.id, `[LISTING]${JSON.stringify(card)}`, `${buyer.name} messaged you about ${card.title}`);
  return true;
}

// Message seller: open the chat with the listing card (sent once per listing).
app.post('/api/market/listings/:id/contact', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore) return res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' });
  const listing = await loadListing(String(req.params.id || ''));
  if (!listing) return res.status(404).json({ error: 'This listing is no longer available.' });
  const seller = sellerOf(listing);
  if (!seller) return res.status(404).json({ error: 'This seller is no longer on Echat.' });
  if (seller.id === authUser.id) return res.status(400).json({ error: 'This is your own listing.' });
  if (db.isBlockedBetween(seller.id, authUser.id)) return res.status(403).json({ error: 'You cannot message this seller.' });
  try { const sent = await ensureListingCard(authUser, seller, listing); res.json({ sellerId: seller.id, sent }); }
  catch (err) { console.error('[Market] contact failed:', err instanceof Error ? err.message : err); res.status(503).json({ error: 'Could not open the chat. Please try again.' }); }
});

// Make offer: one offer thread per buyer + listing, saved in the database, shown as an Offer card in the chat.
app.post('/api/market/listings/:id/offers', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore) return res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' });
  const amount = Math.round(Number(req.body?.amount));
  if (!Number.isFinite(amount) || amount < 1 || amount > 10_000_000_000) return res.status(400).json({ error: 'Enter your offer in Leones.' });
  const recent = (offerRate.get(authUser.id) || []).filter(at => Date.now() - at < 3600_000);
  if (recent.length >= 30) return res.status(429).json({ error: 'Too many offers. Please wait a little.' });
  const listing = await loadListing(String(req.params.id || ''));
  if (!listing || listing.status === 'sold' || listing.status === 'hidden') return res.status(404).json({ error: 'This listing is no longer available.' });
  const seller = sellerOf(listing);
  if (!seller) return res.status(404).json({ error: 'This seller is no longer on Echat.' });
  if (seller.id === authUser.id) return res.status(400).json({ error: 'You cannot make an offer on your own listing.' });
  if (db.isBlockedBetween(seller.id, authUser.id)) return res.status(403).json({ error: 'You cannot message this seller.' });
  try {
    await ensureListingCard(authUser, seller, listing);
    const ref = firestore.collection(OFFERS_COLLECTION).doc(`${listing.id}_${authUser.id}`);
    const prev = await ref.get();
    const now = Date.now();
    const round = (Number(prev.get('round')) || 0) + 1;
    const base = listingCardFields(listing);
    const offer = { ...base, listingPrice: base.price, sellerId: seller.id, buyerId: authUser.id, buyerName: authUser.name, amount, fromId: authUser.id, round, status: 'pending', updatedAt: now, createdAt: Number(prev.get('createdAt')) || now, history: [...((prev.get('history') as unknown[]) || []).slice(-20), { fromId: authUser.id, amount, at: now }] };
    await ref.set(offer);
    offerRate.set(authUser.id, [...recent, now]);
    const card = { offerId: ref.id, round, ...base, amount, fromId: authUser.id, fromName: authUser.name, kind: 'offer' };
    await deliverDm(authUser, seller.id, `[OFFER]${JSON.stringify(card)}`, `${authUser.name} made an offer of ${formatLe(amount)} for ${base.title}`);
    res.status(201).json({ offerId: ref.id, sellerId: seller.id });
  } catch (err) { console.error('[Market] offer failed:', err instanceof Error ? err.message : err); res.status(503).json({ error: 'Could not send your offer. Please try again.' }); }
});

// Accept / Decline / Counter: only the person who received the latest amount can answer it.
app.post('/api/market/offers/:offerId/respond', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore) return res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' });
  const id = String(req.params.offerId || '');
  if (!/^[\w-]{1,200}$/.test(id)) return res.status(404).json({ error: 'This offer was not found.' });
  const ref = firestore.collection(OFFERS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: 'This offer was not found.' });
  const offer = snap.data() || {};
  const parties = [String(offer.sellerId), String(offer.buyerId)];
  if (!parties.includes(authUser.id)) return res.status(403).json({ error: 'This offer is not yours.' });
  if (offer.status !== 'pending') return res.status(409).json({ error: offer.status === 'accepted' ? 'This offer was already accepted.' : 'This offer was already answered.' });
  if (offer.fromId === authUser.id) return res.status(409).json({ error: 'Wait for the other person to answer your offer.' });
  const otherId = parties.find(party => party !== authUser.id)!;
  const action = String(req.body?.action || '');
  const now = Date.now();
  try {
    if (action === 'accept' || action === 'decline') {
      const status = action === 'accept' ? 'accepted' : 'declined';
      await ref.update({ status, answeredBy: authUser.id, updatedAt: now });
      if (status === 'accepted') await firestore.collection(LISTINGS_COLLECTION).doc(String(offer.listingId)).update({ status: 'pending', pendingOfferId: id, updatedAt: now }).catch(() => {});
      const card = { offerId: id, listingId: offer.listingId, title: offer.title, photo: offer.photo, amount: offer.amount, status, byId: authUser.id, byName: authUser.name };
      const sellerAnswer = authUser.id === offer.sellerId;
      const note = status === 'accepted' ? (sellerAnswer ? `${authUser.name} (seller) accepted your offer of ${formatLe(Number(offer.amount))}` : `${authUser.name} accepted your counter offer of ${formatLe(Number(offer.amount))}`) : `${authUser.name} declined the offer for ${offer.title}`;
      await deliverDm(authUser, otherId, `[OFFER_STATUS]${JSON.stringify(card)}`, note);
      return res.json({ status });
    }
    if (action === 'counter') {
      const amount = Math.round(Number(req.body?.amount));
      if (!Number.isFinite(amount) || amount < 1 || amount > 10_000_000_000) return res.status(400).json({ error: 'Enter your counter offer in Leones.' });
      const round = (Number(offer.round) || 1) + 1;
      await ref.update({ amount, fromId: authUser.id, round, status: 'pending', updatedAt: now, history: [...((offer.history as unknown[]) || []).slice(-20), { fromId: authUser.id, amount, at: now }] });
      const card = { offerId: id, round, listingId: offer.listingId, title: offer.title, price: offer.listingPrice, photo: offer.photo, amount, fromId: authUser.id, fromName: authUser.name, kind: 'counter' };
      await deliverDm(authUser, otherId, `[OFFER]${JSON.stringify(card)}`, `${authUser.name} sent a counter offer of ${formatLe(amount)} for ${offer.title}`);
      return res.json({ status: 'pending', round });
    }
    return res.status(400).json({ error: 'Choose Accept, Decline or Counter offer.' });
  } catch (err) { console.error('[Market] respond failed:', err instanceof Error ? err.message : err); res.status(503).json({ error: 'Could not answer the offer. Please try again.' }); }
});

// Offers I made or received (My Listings > Offers, and the live state of Offer cards).
app.get('/api/market/offers', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore) return res.json({ offers: [] });
  try {
    const [asSeller, asBuyer] = await Promise.all([
      firestore.collection(OFFERS_COLLECTION).where('sellerId', '==', authUser.id).limit(300).get(),
      firestore.collection(OFFERS_COLLECTION).where('buyerId', '==', authUser.id).limit(300).get()
    ]);
    const seen = new Set<string>();
    const offers = [...asSeller.docs, ...asBuyer.docs].filter(doc => !seen.has(doc.id) && seen.add(doc.id)).map(doc => ({ id: doc.id, ...doc.data() }))
      .sort((a, b) => Number((b as { updatedAt?: number }).updatedAt || 0) - Number((a as { updatedAt?: number }).updatedAt || 0));
    res.json({ offers });
  } catch (err) { console.error('[Market] offers list failed:', err instanceof Error ? err.message : err); res.status(503).json({ error: 'Could not load offers. Please try again.' }); }
});

const dmSendsInFlight = new Set<string>();
app.post('/api/dm/:userId', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const receiverId = String(req.params.userId || '');
  // Offline queue / retries: the phone names each message once (clientId). The saved message's id comes
  // from this person + that name, so sending it again (after a lost answer, a reconnect, another tab)
  // returns the message already saved instead of making a second one, even after a server restart.
  const clientId = typeof req.body?.clientId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(req.body.clientId) ? req.body.clientId : '';
  const messageId = clientId ? `dm_${crypto.createHash('sha256').update(`${authUser.id}:${clientId}`).digest('hex').slice(0, 32)}` : crypto.randomUUID();
  const alreadySent = async () => {
    if (!clientId) return null;
    const existing = await db.getDirectMessage(messageId).catch(() => null);
    return existing && existing.senderId === authUser.id ? existing : null;
  };
  {
    const existing = await alreadySent();
    if (existing) return res.status(200).json(presentDmFor(authUser.id, existing));
  }
  // The same queued message twice at the same moment: the second waits for the first (and then finds it).
  if (clientId && dmSendsInFlight.has(messageId)) return res.status(409).json({ error: 'This message is already being sent.', code: 'already-sending' });
  if (clientId) { dmSendsInFlight.add(messageId); res.on('finish', () => dmSendsInFlight.delete(messageId)); res.on('close', () => dmSendsInFlight.delete(messageId)); }
  const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
  const trimmedText = rawText.trim();
  let text = trimmedText;
  let mediaUrl = typeof req.body?.mediaUrl === 'string' ? req.body.mediaUrl : '';
  let mediaType = typeof req.body?.mediaType === 'string' ? req.body.mediaType : '';
  const audioDuration = typeof req.body?.audioDuration === 'number' ? req.body.audioDuration : undefined;
  // Files: checked by the shared rules (server/chatAttachments.ts): links, type, size, captions.
  const files = cleanAttachmentList(req.body?.attachments);
  if ('error' in files) return res.status(400).json({ error: files.error });
  const attachments = files.attachments;
  if (!mediaUrl && trimmedText.startsWith('data:')) {
    mediaUrl = trimmedText;
    text = typeof req.body?.caption === 'string' ? req.body.caption.trim() : '';
    if (!mediaType) {
      if (trimmedText.startsWith('data:audio')) mediaType = 'audio';
      else if (trimmedText.startsWith('data:image')) mediaType = 'image';
      else if (trimmedText.startsWith('data:video')) mediaType = 'video';
      else mediaType = 'file';
    }
  }
  // Echat Chat cards: a location (sent as sharedLocation: `location` is a profile text field for the form checks), a poll or a contact.
  const card = cardFromBody(req.body, authUser, Boolean(text || mediaUrl || attachments.length));
  if (card && 'error' in card) return res.status(card.status).json({ error: card.error });
  const { location, poll, contact, event } = card && !('error' in card) ? card : {} as { location?: undefined; poll?: undefined; contact?: undefined; event?: undefined };
  if (!text && !mediaUrl && attachments.length === 0 && !location && !poll && !contact && !event) return res.status(400).json({ error: 'Message text or an attachment is required' });
  // Marketplace cards (listing, offer, offer accepted / declined) are made only by the Marketplace routes.
  if (/^\[(LISTING|OFFER|OFFER_STATUS|PAYMENT)\]/.test(text)) return res.status(400).json({ error: 'Use the Marketplace buttons to send offers.' });
  if (text && !text.startsWith('data:') && !text.startsWith('[') && text.length > 2000) return res.status(400).json({ error: 'Message must be 2000 characters or fewer' });
  if (mediaUrl.length > 15000000) return res.status(413).json({ error: 'File is too large' });
  if (!db.getUserById(receiverId)) return res.status(404).json({ error: 'Recipient not found' });
  // Echat Chat "You (Message yourself)": my own private chat (sender and receiver are both me, so nobody else
  // can ever read it). No block / privacy checks, no timers or view once (saved things stay), no alerts.
  const toSelf = receiverId === authUser.id;
  if (toSelf && location?.live) return res.status(400).json({ error: 'Share a live location in a chat with someone.' });
  // Blocked (either way): the message is never sent, like WhatsApp.
  if (!toSelf && db.isBlockedBetween(authUser.id, receiverId)) return res.status(403).json({ error: 'You can\'t message this person.', code: 'blocked' });
  // Security & Privacy > Messages: who can message this person (Everyone / Friends / No one). Admins always can.
  if (!toSelf) {
    const target = db.getUserById(receiverId)!;
    const who = target.privacySettings?.whoCanMessage || 'everyone';
    const friendsWithThem = target.friends.includes(authUser.id);
    if (!isAdminUser(authUser) && (who === 'nobody' || (who === 'friends' && !friendsWithThem))) {
      return res.status(403).json({ error: who === 'nobody' ? `${target.name} is not accepting messages.` : `${target.name} only accepts messages from friends.`, code: 'messages-limited' });
    }
  }
  // Disappearing messages on in this chat: the message is deleted for both after that time.
  // A timer chosen for this chat (even "Off") wins. No choice for this chat: the default timer (Advanced
  // Security) applies to what this person sends, and stops the moment the default is turned Off.
  const chosen = authUser.chatSettings?.disappearing?.[receiverId];
  const lifetime = toSelf ? 0 : chosen !== undefined ? Number(chosen) || 0 : Number(authUser.security?.advanced?.defaultTimer || 0);
  // View once (Advanced Security): photos and voice notes from this person can be opened once.
  const isVoice = text.startsWith('[VOICE]') || mediaType === 'audio';
  const isPhoto = text.startsWith('[IMAGE]') || mediaType === 'image' || (attachments.length > 0 && attachments.every(item => item.mimeType.startsWith('image/')));
  const viewOnce: 'photo' | 'voice' | undefined = !toSelf && authUser.security?.advanced?.viewOnce ? (isVoice ? 'voice' : isPhoto ? 'photo' : undefined) : undefined;
  // Forwarded into "Message yourself": who wrote the original, from the server's own copy (only if I can see it).
  let forwardedFrom: DirectMessageRecord['forwardedFrom'];
  if (toSelf && req.body?.forwarded === true && typeof req.body?.forwardOf === 'string' && req.body.forwardOf) {
    const original = await findVisibleChatMessage(authUser.id, req.body.forwardOf).catch(() => null);
    const author = original && original.senderId !== authUser.id ? db.getUserById(original.senderId) : undefined;
    if (author) forwardedFrom = { name: author.name || 'Echat user' };
  }
  // Swipe-to-reply: quote must be a message in THIS chat that the sender can still see.
  let replyTo: DirectMessageRecord['replyTo'];
  if (typeof req.body?.replyToId === 'string' && req.body.replyToId) {
    const quoted = (await findChatMessage(req.body.replyToId))?.message;
    const sameChat = quoted && ((quoted.senderId === authUser.id && quoted.receiverId === receiverId) || (quoted.senderId === receiverId && quoted.receiverId === authUser.id));
    if (quoted && sameChat && visibleDm(authUser.id, quoted)) {
      replyTo = { id: quoted._id, senderId: quoted.senderId, senderName: db.getUserById(quoted.senderId)?.name || 'Echat user', preview: messagePreview(quoted) };
    }
  }
  const message = {
    _id: messageId,
    senderId: authUser.id,
    receiverId,
    ...(replyTo ? { replyTo } : {}),
    text,
    ...(mediaUrl ? { mediaUrl, mediaType } : {}),
    ...(audioDuration !== undefined ? { audioDuration } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(location ? { location } : {}),
    ...(poll ? { poll } : {}),
    ...(contact ? { contact } : {}),
    ...(event ? { event } : {}),
    createdAt: Date.now(),
    readAt: null,
    ...(lifetime > 0 ? { expiresAt: Date.now() + lifetime * 1000 } : {}),
    ...(viewOnce ? { viewOnce } : {}),
    ...(req.body?.forwarded === true ? { forwarded: true } : {}),
    ...(forwardedFrom ? { forwardedFrom } : {})
  } as DirectMessageRecord;
  // My own notes are never "unread".
  if (toSelf) message.readAt = message.createdAt;
  try {
    try {
      await db.insertDirectMessage(message);
    } catch (error) {
      // Two copies of the same queued message arriving at once: the second finds the first already saved.
      const existing = await alreadySent();
      if (existing) return res.status(200).json(presentDmFor(authUser.id, existing));
      throw error;
    }
    if (toSelf) {
      // My other phones / computers get it once (no notification, no push, no assistant).
      socketManager.sendToUser(authUser.id, { type: 'direct_message', message: presentDmFor(authUser.id, message), partner: db.sanitizeUser(authUser, authUser.id) });
      if (event) chatCards.eventCreated('dm', message);
      return res.status(201).json(presentDmFor(authUser.id, message));
    }
    const receiver = db.getUserById(receiverId);
    if (receiver) {
      if (location?.live) chatCards.liveStarted('dm', message);
      if (event) chatCards.eventCreated('dm', message);
      socketManager.sendToUser(authUser.id, {
        type: 'direct_message',
        message: presentDmFor(authUser.id, message),
        partner: db.sanitizeUser(receiver, authUser.id)
      });
      socketManager.sendToUser(receiverId, {
        type: 'direct_message',
        message: presentDmFor(receiverId, message),
        partner: db.sanitizeUser(authUser, receiverId)
      });
      // Never base64 in a notification: voice -> "🎤 Voice message", photo -> "📷 Photo", text -> 50 chars.
      const preview = viewOnce ? (viewOnce === 'voice' ? 'Voice message (view once)' : 'Photo (view once)') : messagePreview({ text, mediaType, mediaUrl, attachments, location, poll, contact, event });
      // Locked chat (Advanced Security): the notification says only "New message", no name, no words.
      const lockedForReceiver = (receiver.security?.advanced?.lockedChats || []).includes(authUser.id);
      // Muted chat: the message arrives (and counts as unread) but no notification, push or sound.
      if (!isChatMuted(receiver.chatSettings, authUser.id)) {
        const notif = db.upsertMessageNotification(receiverId, authUser.id, lockedForReceiver ? 'New message in a locked chat' : `${authUser.name}: ${preview}`);
        socketManager.sendToUser(receiverId, { type: 'new_notification', notification: populateNotification(notif) });
        pushTo([receiverId], lockedForReceiver
          ? { kind: 'message', title: 'Echat', body: 'New message', url: '/messages', tag: 'chat-locked', icon: pushIcon('') }
          : { kind: 'message', title: authUser.name, body: preview, url: `/messages?chat=${encodeURIComponent(authUser.id)}`, tag: `chat-${authUser.id}`, icon: pushIcon(authUser.avatar) });
      }
      // Chat with EWORLD / E-Chat Admin: the E-Chat Assistant answers in a moment (unless the admin took over).
      autoAssistant.onMessage(authUser, receiver);
    }
    return res.status(201).json(presentDmFor(authUser.id, message));
  } catch (error) {
    console.error('[DM] Could not send message:', error);
    return res.status(503).json({ error: 'Messages are not available right now. Please try again.' });
  }
});

// ----- Contact support (Echat Chat > Settings): the E-Chat Admin / EWORLD account, where the E-Chat Assistant answers -----
app.get('/api/support/contact', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const team = db.getUsers().filter(user => user.id !== authUser.id && isAssistantAccount(user));
  // Prefer the account named "E-Chat Admin", then EWORLD, then any team account.
  const pick = team.find(user => /e-?chat ?admin/i.test(user.name || '')) || team.find(user => /eworld/i.test(user.name || '')) || team[0];
  if (!pick) return res.status(404).json({ error: 'Support is not available right now.' });
  res.json({ user: db.sanitizeUser(pick, authUser.id) });
});

// ----- Echat Chat groups (server/chatGroups.ts) -----
const chatGroupRoutes = registerChatGroupRoutes(app, {
  onMemberGone: (groupId, userId) => { conferenceRoutes.memberLeft(groupId, userId); liveConnectRoutes.memberLeft(groupId, userId); },
  cards: () => chatCards,
  getAuthUser: req => getAuthUser(req),
  sendToUser: (userId, data) => socketManager.sendToUser(userId, data),
  pushTo,
  syncUnread,
  isAdminUser: user => isAdminUser(user),
  reportMessage(reporter, text, subjectUserId) {
    const security = reporter.security || {};
    const recent = (security.reports || []).filter(item => Date.now() - item.at < 60 * 60_000);
    if (recent.length >= 10) return { error: 'You sent many reports this hour. Please wait a little.' };
    const subject = db.getUserById(subjectUserId);
    const report = { id: crypto.randomUUID(), at: Date.now(), type: 'A group message', subject: `Group message from ${subject?.name || 'Echat user'}`, details: text.slice(0, 900) };
    saveSecurity(reporter.id, { ...security, reports: [report, ...(security.reports || [])].slice(0, 50) });
    notifyAdmins(reporter.id, `Report from ${reporter.name} · ${text}`.slice(0, 700), subjectUserId);
    return {};
  }
});
groupUnread = chatGroupRoutes.unreadFor;

// ----- Echat Chat Chats ⋮ > Read all: every unread private chat and group is read now -----
// The same steps as opening each chat (blue ticks only where read receipts allow), nothing is deleted.
// Every device of mine gets the new badge and clears its chat list.
app.post('/api/chats/read-all', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  try {
    const readAt = Date.now();
    const dms = await db.listUnreadDirectHeadsFor(authUser.id);
    const senders = new Set(dms.filter(m => m.senderId !== authUser.id && !(m as { readAt?: number | null }).readAt && visibleDm(authUser.id, m)).map(m => m.senderId));
    for (const id of db.legacyUnreadSenders(authUser.id)) senders.add(id);
    // All chats at once (each is one database update), not one after another.
    await Promise.all([...senders].filter(senderId => db.getUserById(senderId)).map(async senderId => {
      await db.markDirectMessagesRead(senderId, authUser.id, readAt);
      db.markConversationSeen(authUser.id, senderId);
      db.markMessageNotificationsRead(authUser.id, senderId);
      if (db.receiptsShared(authUser.id, senderId)) socketManager.sendToUser(senderId, { type: 'direct_messages_read', readerId: authUser.id, senderId, readAt });
    }));
    const groups = await chatGroupRoutes.readAll(authUser);
    syncUnread(authUser.id);
    socketManager.sendToUser(authUser.id, { type: 'chats_read_all', at: readAt });
    res.json({ chats: senders.size, groups });
  } catch (error) {
    console.error('[Chats] Read all failed:', (error as Error).message);
    res.status(503).json({ error: 'Could not mark your chats as read. Please try again.' });
  }
});

// ----- Echat Chat quick replies (server/quickReplies.ts): private to each account, on every device -----
registerQuickReplyRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  storage: () => db.moduleStorage(),
  sendToUser: (userId, data) => socketManager.sendToUser(userId, data)
});

// ----- Echat Chat location and poll messages (server/chatCards.ts) -----
/** A chat's name and photo as this person sees it ("dm:<person>" / "group:<id>"), or null if not theirs. */
function chatInfoFor(viewerId: string, chat: string): { name: string; avatar: string } | null {
  const at = chat.indexOf(':');
  const kind = chat.slice(0, at); const id = chat.slice(at + 1);
  if (kind === 'group') {
    const group = db.getChatGroup(id);
    return group && group.members.includes(viewerId) ? { name: group.name || 'Group', avatar: group.photo || '' } : null;
  }
  const person = kind === 'dm' ? db.getUserById(id) : undefined;
  return person ? { name: person.name || 'Echat user', avatar: db.sanitizeUser(person, viewerId).avatar || '' } : null;
}
chatCards = registerChatCardRoutes(app, {
  myGroups: viewerId => db.chatGroupsFor(viewerId).map(group => group.id),
  chatInfo: (viewerId, chat) => chatInfoFor(viewerId, chat),
  getAuthUser: req => getAuthUser(req),
  storage: () => db.moduleStorage(),
  async findMessage(id, viewerId) {
    if (id.startsWith('gm_')) {
      const message = await db.getGroupMessage(id);
      const group = message ? db.getChatGroup(message.groupId) : undefined;
      if (!message || !group || message.system || !groupMessageVisible(viewerId, group, message)) return null;
      return { kind: 'group', message, isChatAdmin: group.admins.includes(viewerId) };
    }
    const found = await findChatMessage(id);
    const message = found?.message;
    if (!found || found.store !== 'dm' || !message || (message.senderId !== viewerId && message.receiverId !== viewerId) || !visibleDm(viewerId, message)) return null;
    return { kind: 'dm', message, isChatAdmin: false };
  },
  async findAny(kind, id) {
    return kind === 'group' ? db.getGroupMessage(id) : db.getDirectMessage(id);
  },
  async save(kind, id, update) {
    if (kind === 'group') await db.updateGroupMessage(id, update);
    else await db.updateDirectMessage(id, update);
  },
  // A vote passes the saved message along, so nothing is read again before the chat is told.
  async emit(kind, id, known) {
    if (kind === 'group') { await chatGroupRoutes.emitMessageUpdate(id, known as GroupMessageRecord | undefined); return; }
    const message = (known as DirectMessageRecord | undefined) || await db.getDirectMessage(id);
    if (message) emitMessageUpdate(message);
  },
  // Events: who is in the chat, and push + a live notice (muted chats get no push, like messages).
  async members(kind, message) {
    if (kind === 'group') {
      const full = await db.getGroupMessage(message._id);
      const group = full ? db.getChatGroup(full.groupId) : undefined;
      return group ? [...group.members] : [];
    }
    const full = await db.getDirectMessage(message._id);
    return full ? [full.senderId, full.receiverId] : [];
  },
  async notify(kind, message, userIds, body, tag) {
    const ids = [...new Set(userIds)];
    if (!ids.length) return;
    if (kind === 'group') {
      const full = await db.getGroupMessage(message._id);
      const group = full ? db.getChatGroup(full.groupId) : undefined;
      if (!group) return;
      const inGroup = ids.filter(id => group.members.includes(id));
      inGroup.forEach(id => socketManager.sendToUser(id, { type: 'chat_event_notice', chatKind: 'group', chatId: group.id, messageId: message._id, text: body }));
      const toPush = inGroup.filter(id => !isChatMuted(db.getUserById(id)?.chatSettings, group.id));
      if (toPush.length) pushTo(toPush, { kind: 'message', title: group.name, body, url: `/messages?group=${encodeURIComponent(group.id)}`, tag });
      return;
    }
    const full = await db.getDirectMessage(message._id);
    if (!full) return;
    for (const id of ids) {
      if (id !== full.senderId && id !== full.receiverId) continue;
      const partnerId = id === full.senderId ? full.receiverId : full.senderId;
      const partner = db.getUserById(partnerId);
      socketManager.sendToUser(id, { type: 'chat_event_notice', chatKind: 'dm', chatId: partnerId, messageId: message._id, text: body });
      if (isChatMuted(db.getUserById(id)?.chatSettings, partnerId)) continue;
      // Locked chat: the notification never says what it is about.
      const locked = (db.getUserById(id)?.security?.advanced?.lockedChats || []).includes(partnerId);
      pushTo([id], locked
        ? { kind: 'message', title: 'Echat', body: 'New message', url: '/messages', tag: 'chat-locked' }
        : { kind: 'message', title: partner?.name || 'Echat', body, url: `/messages?chat=${encodeURIComponent(partnerId)}`, tag, icon: pushIcon(partner?.avatar) });
    }
  },
  async notifyStopped(kind, id, sender) {
    const notice = { type: 'live_location_stopped', messageId: id, senderId: sender.id, senderName: sender.name };
    if (kind === 'group') {
      const message = await db.getGroupMessage(id);
      const group = message ? db.getChatGroup(message.groupId) : undefined;
      group?.members.filter(member => member !== sender.id).forEach(member => socketManager.sendToUser(member, { ...notice, chatId: group.id }));
      return;
    }
    const message = await db.getDirectMessage(id);
    if (message) socketManager.sendToUser(message.receiverId, { ...notice, chatId: sender.id });
  }
});

// ----- Echat Chat: Media, links and docs of one chat (server/chatMedia.ts), read from the chat's own messages -----
registerChatMediaRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  nameOf: id => db.getUserById(id)?.name || 'Echat user',
  async page(viewerId, chat, before, limit) {
    if (chat.kind === 'group') {
      const group = db.getChatGroup(chat.id);
      if (!group || !group.members.includes(viewerId)) return null;
      const since = Math.max(Number(group.joinedAt[viewerId] || 0) - 1, db.chatClearedAt(viewerId, group.id));
      const rows = await db.listGroupMessages(group.id, since, limit + 1, before);
      const hasMore = rows.length > limit;
      const newestFirst = rows.slice(hasMore ? 1 : 0).reverse().filter(m => groupMessageVisible(viewerId, group, m));
      return { messages: newestFirst, hasMore };
    }
    // My own "Message yourself" chat is a chat too (its links, photos and documents).
    if (!db.getUserById(chat.id)) return null;
    const page = await db.listDirectMessagesPage(viewerId, chat.id, limit + 1, before);
    const legacy = db.getConversation(viewerId, chat.id).map(legacyAsDirect).filter(m => !before || Number(m.createdAt) < before);
    const newestFirst = [...page, ...legacy].sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    const hasMore = newestFirst.length > limit;
    return { messages: newestFirst.slice(0, limit).filter(m => visibleDm(viewerId, m)), hasMore };
  },
  findVisible: (viewerId, id) => findVisibleChatMessage(viewerId, id)
});

// ----- Echat Chat: starred messages (server/chatStars.ts), private to each person -----
registerChatStarRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  storage: () => db.moduleStorage(),
  findVisible: (viewerId, id) => findVisibleChatMessage(viewerId, id),
  present: (viewerId, message) => ('groupId' in message && message.groupId ? presentGroupMessage(message as GroupMessageRecord, viewerId) : presentDmFor(viewerId, message as DirectMessageRecord)),
  chatInfo: (viewerId, chat) => chatInfoFor(viewerId, chat)
});

// ----- Echat Chat Contact info: report the person (not one message) to the Echat team -----
app.post('/api/dm/report-user/:userId', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const subject = db.getUserById(String(req.params.userId || ''));
  if (!subject || subject.id === authUser.id) return res.status(404).json({ error: 'User not found' });
  const reason = String(req.body?.reason || '').trim().slice(0, 300);
  if (reason.length < 3) return res.status(400).json({ error: 'Choose why you are reporting this person.' });
  const security = authUser.security || {};
  const recent = (security.reports || []).filter(item => Date.now() - item.at < 60 * 60_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'You sent many reports this hour. Please wait a little.' });
  const report = { id: crypto.randomUUID(), at: Date.now(), type: 'A person', subject: `${subject.name || 'Echat user'} (from a chat)`, details: reason };
  saveSecurity(authUser.id, { ...security, reports: [report, ...(security.reports || [])].slice(0, 50) });
  notifyAdmins(authUser.id, `Report from ${authUser.name} · The person ${subject.name || 'Echat user'} (${subject.id}) in Echat Chat · ${reason}`, subject.id);
  res.status(201).json({ success: true });
});

// ----- Echat Channels (Echat Chat > Updates; its own module and MongoDB collections) -----
registerChannelRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  storage: () => db.moduleStorage(),
  sendToUser: (userId, data) => socketManager.sendToUser(userId, data),
  pushTo,
  isAdminUser: user => isAdminUser(user),
  notifyTeam: (reporter, message, targetId) => {
    notifyAdmins(reporter.id, `Report from ${reporter.name} · ${message}`.slice(0, 700), targetId);
    // Echat Chat > Settings > Channel reports: the badge updates live on the team's phones.
    db.getUsers(true).filter(user => isAdminUser(user)).forEach(admin => socketManager.sendToUser(admin.id, { type: 'channel_report_new' }));
  },
  // Moderation notes (reporter "reviewed", owner warnings / decisions): bell, live, and a phone notification.
  notifyPerson: (userId, actorId, message, link) => {
    const notification = db.addNotification({ userId, actorId, type: 'announcement', message, link, read: false });
    socketManager.sendToUser(userId, { type: 'new_notification', notification: populateNotification(notification) });
    pushTo([userId], { kind: 'channel', title: 'Echat team', body: message.slice(0, 180), url: link, tag: `moderation-${notification.id}` });
  }
});

// ----- Message translation (Echat Chat only; Google Cloud Translation through the server, key never leaves it) -----
registerTranslationRoutes(app, { getAuthUser: req => getAuthUser(req), storage: () => db.moduleStorage() });

// ----- Call history (Echat Chat > Calls): my own 1-to-1 calls only, newest first -----
// The phones connect calls through Firestore calls/{id}. They tell the server "call X changed" and the server
// reads that document itself and saves one row per call (server/callHistory.ts). MongoDB keeps the rows.
const CALL_PAGE = 30;
const CALL_SYNC_MAX = 20;
type CallSyncResult = 'saved' | 'unchanged' | 'not_found' | 'not_yours' | 'invalid' | 'unavailable';

/** Read calls/{id} with Firebase Admin and save it, when the asking person is its caller or receiver. */
async function syncCallFromFirestore(callId: string, userId: string): Promise<CallSyncResult> {
  if (!firestore) return 'unavailable';
  const snapshot = await firestore.collection('calls').doc(callId).get();
  if (!snapshot.exists) return 'not_found';
  const data = snapshot.data() as FirestoreCallDoc;
  if (data.callerId !== userId && data.receiverId !== userId) return 'not_yours';
  const log = callLogFromDoc(callId, data);
  if (!log) return 'invalid';
  const previous = db.getCallLog(callId);
  // Silence unknown callers: decided once, when the call first reaches the server (ringing, or already over
  // if the phones reported it late), and kept. An answered call was never silenced.
  const silenced = previous ? previous.silenced === true : (log.status !== 'answered' && log.reason !== 'privacy' && db.callSilenced(log.callerId, log.receiverId));
  if (silenced) log.silenced = true;
  if (!db.upsertCallLog(log)) return 'unchanged';
  // Every phone of both people refreshes its Calls list (same history on all devices).
  for (const person of [log.callerId, log.receiverId]) socketManager.sendToUser(person, { type: 'call_history_changed', callId });
  notifyCall(log, previous);
  return 'saved';
}

/**
 * Call notifications, so a call reaches the person when Echat is closed (the phones only ring while it's open).
 * New ringing call: "Incoming voice call" (sound), or for a silenced caller a quiet "Silenced call". Nobody
 * answered: "Missed call" replaces it (same tag). Never for a caller the person's Privacy > Calls refuses.
 */
const ringPushed = new Set<string>();
/**
 * Decline from the Android app's ringing call notification, without opening Echat: a one-time token for this
 * call and receiver, in the push itself (CALL_PUSH_SECRET, or a new secret each time the server starts).
 */
const callPushSecret = process.env.CALL_PUSH_SECRET || crypto.randomBytes(32).toString('hex');
const callDeclineToken = (callId: string, receiverId: string) => crypto.createHmac('sha256', callPushSecret).update(`${callId}:${receiverId}`).digest('base64url');
const publicApiBase = String(process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
function notifyCall(log: CallLog, previous: CallLog | undefined) {
  if (log.group || log.conference || !log.receiverId) return;
  const caller = db.getUserById(log.callerId);
  const receiver = db.getUserById(log.receiverId);
  if (!caller || !receiver || !db.callAllowed(caller.id, receiver.id)) return;
  const links = /^https:\/\//.test(publicApiBase) ? { declineUrl: `${publicApiBase}/api/calls/${encodeURIComponent(log.id)}/decline-push`, declineToken: callDeclineToken(log.id, receiver.id) } : {};
  const push = callNotification(log, previous, { name: caller.name, icon: pushIcon(caller.avatar) }, ringPushed.has(log.id), Date.now(), links);
  if (log.status !== 'ringing') ringPushed.delete(log.id);
  if (!push) return;
  if (push.ringing) {
    ringPushed.add(log.id);
    if (ringPushed.size > 2000) ringPushed.delete(ringPushed.values().next().value as string);
  }
  pushTo([receiver.id], push.payload);
}

/**
 * Once per person: copy their past calls in from Firestore (every call the phones ever made is kept there,
 * the rules never delete one). Only their own calls (caller or receiver). Same ids, so never twice.
 */
const callImports = new Map<string, Promise<void>>();
function importPastCalls(userId: string): Promise<void> {
  const user = db.getUserById(userId);
  if (!firestore || !user || user.callHistoryImportedAt) return Promise.resolve();
  const running = callImports.get(userId);
  if (running) return running;
  const store = firestore;
  const job = (async () => {
    const [asCaller, asReceiver] = await Promise.all([
      store.collection('calls').where('callerId', '==', userId).limit(1000).get(),
      store.collection('calls').where('receiverId', '==', userId).limit(1000).get()
    ]);
    let saved = 0;
    for (const doc of [...asCaller.docs, ...asReceiver.docs]) {
      const log = callLogFromDoc(doc.id, doc.data() as FirestoreCallDoc);
      if (log && db.upsertCallLog(log)) saved += 1;
    }
    // Safety net: "Missed … call" chat items with no call behind them (never a second row for one call).
    for (const log of missedCallsFromChat(db.listLegacyMessagesForUser(userId), db.callLogsFor(userId, 100000))) {
      if (!db.getCallLog(log.id) && db.upsertCallLog(log)) saved += 1;
    }
    db.updateUser(userId, { callHistoryImportedAt: Date.now() });
    console.info(`[Calls] past calls imported for one account: ${saved} saved`);
  })().catch(error => { console.warn('[Calls] past calls import failed (will try again):', error instanceof Error ? error.message : error); })
    .finally(() => { callImports.delete(userId); });
  callImports.set(userId, job);
  return job;
}

/** How the other person is shown: their profile (with their photo privacy), else the name saved with the call. */
function callPartner(log: CallLog, viewerId: string) {
  const outgoing = log.callerId === viewerId;
  const partnerId = outgoing ? log.receiverId : log.callerId;
  const partner = db.getUserById(partnerId);
  if (partner) return db.sanitizeUser(partner, viewerId);
  return { id: partnerId, name: (outgoing ? log.receiverName : log.callerName) || 'Echat user', avatar: '' };
}

/** Decline from the Android app's call notification (no sign-in on that screen: the one-time token proves it). */
app.post('/api/calls/:id/decline-push', async (req: Request, res: Response) => {
  const id = String(req.params.id || '');
  const token = String(req.body?.token || '');
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id) || !/^[A-Za-z0-9_-]{20,100}$/.test(token)) return res.status(400).json({ error: 'Not valid.' });
  const log = db.getCallLog(id);
  if (!log?.receiverId) return res.status(404).json({ error: 'Call not found.' });
  const expected = Buffer.from(callDeclineToken(id, log.receiverId));
  const given = Buffer.from(token);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return res.status(403).json({ error: 'Not valid.' });
  if (!firestore) return res.status(503).json({ error: 'Not available right now.' });
  const ref = firestore.collection('calls').doc(id);
  const snapshot = await ref.get();
  const data = snapshot.data() as FirestoreCallDoc | undefined;
  if (!data || data.status !== 'ringing' || data.endedAt) return res.json({ ok: true, already: true });
  const receiver = db.getUserById(log.receiverId);
  await ref.update({ status: 'declined', reason: 'declined', endedAt: Date.now(), endedBy: receiver?.firebaseUid || log.receiverId });
  await syncCallFromFirestore(id, log.receiverId).catch(() => 'unavailable');
  res.json({ ok: true });
});

/**
 * A call is ringing on my phone: may this person call me (Privacy > Calls: Everyone / My contacts / My contacts
 * except… / Nobody, and blocks)? Asked by the phone being called, about its own settings only.
 */
app.get('/api/calls/allowed/:callerId', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  res.setHeader('Cache-Control', 'no-store');
  const raw = String(req.params.callerId || '');
  if (!/^[\w-]{1,128}$/.test(raw)) return res.status(400).json({ error: 'Unknown caller.' });
  // Phones use Firebase ids in calls/{id}; a few older accounts have a different server id.
  const caller = db.getUserById(raw) || db.getUserByFirebaseUid(raw);
  const allowed = caller ? db.callAllowed(caller.id, authUser.id) : false;
  res.json({ allowed, silence: Boolean(allowed && caller && db.callSilenced(caller.id, authUser.id)) });
});

app.get('/api/calls', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  res.setHeader('Cache-Control', 'no-store');
  const limit = Math.min(Math.max(Number(req.query.limit) || CALL_PAGE, 1), 100);
  const before = Number(req.query.before) > 0 ? Number(req.query.before) : undefined;
  const warnings: string[] = [];
  if (!firestore) warnings.push('unavailable');
  try {
    // First visit: bring in the calls made before call history was saved. Waits at most 8 s.
    if (!before) await Promise.race([importPastCalls(authUser.id), new Promise(resolve => setTimeout(resolve, 8000))]);
    let rows = db.callLogsFor(authUser.id, limit + 1, before);
    // Calls that may have ended since they were saved (a phone lost its connection): read again, max 5.
    const open = rows.filter(callStillOpen).slice(0, 5);
    if (open.length && firestore) {
      await Promise.all(open.map(log => syncCallFromFirestore(log.id, authUser.id).catch(() => 'unavailable')));
      rows = db.callLogsFor(authUser.id, limit + 1, before);
    }
    const hasMore = rows.length > limit;
    const calls = rows.slice(0, limit).map(log => {
      if (log.group) {
        const live = log.conference ? conferenceRoutes.isLive(log.id) : socketManager.isGroupCallLive(log.id);
        const mine = groupCallFor(log, authUser.id, live);
        const people = log.group.participants.filter(person => person.id !== authUser.id).map(person => {
          const user = db.getUserById(person.id);
          return {
            user: user ? db.sanitizeUser(user, authUser.id) : { id: person.id, name: 'Echat user', avatar: '' },
            outcome: person.joinedAt ? 'joined' : person.outcome === 'invited' && !live ? 'no_answer' : person.outcome,
            started: person.id === log.callerId
          };
        });
        return {
          id: log.id,
          partner: people.find(person => person.started)?.user || people[0]?.user || { id: '', name: 'Group call', avatar: '' },
          group: { people },
          direction: log.callerId === authUser.id ? 'outgoing' : 'incoming',
          callType: log.callType,
          status: mine?.status || 'missed',
          startedAt: log.startedAt,
          answeredAt: null,
          endedAt: log.endedAt ?? null,
          duration: mine?.duration ?? null,
          // Echat Conference: the group (its photo only for people still in it), and whether the call is still on.
          ...(log.conference ? { conference: (() => {
            const chatGroup = db.getChatGroup(log.conference!.groupId);
            const member = Boolean(chatGroup?.members.includes(authUser.id));
            return { groupId: log.conference!.groupId, groupName: member ? chatGroup!.name : log.conference!.groupName, groupPhoto: member ? chatGroup!.photo || '' : '', member, live };
          })() } : {})
        };
      }
      return {
      id: log.id,
      partner: callPartner(log, authUser.id),
      direction: log.callerId === authUser.id ? 'outgoing' : 'incoming',
      callType: log.callType,
      status: publicCallStatus(log.status),
      startedAt: log.startedAt,
      answeredAt: log.answeredAt ?? null,
      endedAt: log.endedAt ?? null,
      duration: log.status === 'answered' && typeof log.duration === 'number' ? log.duration : null,
      // Privacy > Calls turned it away (it never rang): said so in the receiver's own Calls list.
      ...(log.reason === 'privacy' && log.receiverId === authUser.id ? { note: 'privacy' as const } : log.silenced && log.receiverId === authUser.id ? { note: 'silenced' as const } : {})
    };
    });
    res.json({ calls, hasMore, ...(warnings.length ? { warnings } : {}) });
  } catch (error) {
    console.error('[Calls] list failed:', error instanceof Error ? error.message : error);
    res.status(500).json({ error: 'Could not load your calls. Please try again.' });
  }
});

/** The phone saw call(s) change: the server reads each one from Firestore and saves it (ids only, max 20). */
app.post('/api/calls/sync', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const ids: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const valid = [...new Set(ids.filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(id)))].slice(0, CALL_SYNC_MAX);
  if (!valid.length) return res.status(400).json({ error: 'No calls to save.' });
  if (!firestore) return res.status(503).json({ error: 'Call history is not available right now.', code: 'call-history-unavailable' });
  const results: Record<string, CallSyncResult | 'error'> = {};
  await Promise.all(valid.map(async id => {
    try { results[id] = await syncCallFromFirestore(id, authUser.id); }
    catch (error) { results[id] = 'error'; console.warn('[Calls] sync failed:', error instanceof Error ? error.message : error); }
  }));
  res.json({ results });
});

// ----- Chat settings (WhatsApp style): saved on the account, so they come back on every phone -----
app.get('/api/me/chat-settings', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  res.json({ settings: authUser.chatSettings || {}, blockedUsers: authUser.blockedUsers || [] });
});

app.patch('/api/me/chat-settings', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const result = applyChatSettingsChange(authUser.chatSettings, (req.body || {}) as Record<string, unknown>);
  if ('error' in result) return res.status(400).json({ error: result.error });
  const updated = db.updateUser(authUser.id, { chatSettings: result.settings });
  if (!updated) return res.status(503).json({ error: 'Could not save. Please try again.' });
  socketManager.sendToUser(authUser.id, { type: 'chat_settings', settings: result.settings }); // the person's other phones / tabs
  res.json({ settings: result.settings });
});

/**
 * Settings > Chats: Archive all chats / Clear all chats / Delete all chats (only for me; the other people keep
 * their copy). { action, confirm: action } (the phone asked for confirmation first).
 * - archive: every private chat and group goes to Archived (unpinned). No message is deleted.
 * - clear: every message so far is removed from my chats and groups; the chats stay in my list.
 * - delete: every private chat is removed from my list with its messages; groups are cleared (I stay in them;
 *   leaving a group is done from the group).
 */
app.post('/api/chats/all', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const action = String(req.body?.action || '');
  if (!['archive', 'clear', 'delete'].includes(action)) return res.status(400).json({ error: 'Choose what to do.' });
  if (req.body?.confirm !== action) return res.status(400).json({ error: 'Please confirm first.' });
  const legacy = db.listLegacyMessagesForUser(authUser.id).map(legacyAsDirect);
  const heads = [...await db.listDirectMessageHeadsForUser(authUser.id), ...legacy].filter(message => visibleDm(authUser.id, message));
  const partners = [...new Set(heads.map(message => (message.senderId === authUser.id ? message.receiverId : message.senderId)).filter(id => id && db.getUserById(id)))];
  const groups = db.chatGroupsFor(authUser.id);
  const now = Date.now();
  if (action === 'archive') {
    const settings = authUser.chatSettings || {};
    const ids = [...new Set([...partners, ...groups.map(group => group.id), ...(settings.archived || [])])].slice(0, 500);
    const next = { ...settings, archived: ids, pinned: (settings.pinned || []).filter(id => !ids.includes(id)) };
    const updated = db.updateUser(authUser.id, { chatSettings: next });
    if (!updated) return res.status(503).json({ error: 'Could not save. Please try again.' });
    socketManager.sendToUser(authUser.id, { type: 'chat_settings', settings: next });
    return res.json({ success: true, chats: partners.length, groups: groups.length });
  }
  for (const partnerId of partners) {
    db.clearChatFor(authUser.id, partnerId, now);
    await db.markDirectMessagesRead(partnerId, authUser.id, now).catch(() => {});
    db.markConversationSeen(authUser.id, partnerId);
    db.markMessageNotificationsRead(authUser.id, partnerId);
    socketManager.sendToUser(authUser.id, action === 'delete' ? { type: 'chat_deleted', partnerId } : { type: 'dm_chat_cleared', partnerId, clearedAt: now });
  }
  for (const group of groups) {
    db.clearChatFor(authUser.id, group.id, now);
    db.changeChatGroup(group.id, g => { g.lastRead[authUser.id] = now; });
    socketManager.sendToUser(authUser.id, { type: 'chat_group_cleared', groupId: group.id, clearedAt: now });
  }
  syncUnread(authUser.id);
  res.json({ success: true, chats: partners.length, groups: groups.length });
});

/** Disappearing messages for one chat: Off / 24 hours / 7 days / 90 days, the same for both people. */
app.post('/api/dm/:userId/disappearing', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const partner = db.getUserById(String(req.params.userId || ''));
  if (!partner || partner.id === authUser.id) return res.status(404).json({ error: 'Chat not found' });
  if (db.isBlockedBetween(authUser.id, partner.id)) return res.status(403).json({ error: 'You can\'t change this chat.' });
  const seconds = Number(req.body?.seconds);
  if (!DISAPPEARING_CHOICES.includes(seconds)) return res.status(400).json({ error: 'Choose Off, 24 hours, 7 days or 90 days.' });
  setChatTimer(authUser, partner, seconds);
  res.json({ seconds });
});
/** Disappearing timer for one chat, the same for both people. Off is kept as 0 (a chosen "Off"). */
function setChatTimer(by: User, partner: User, seconds: number): number {
  for (const [me, other] of [[by, partner], [partner, by]] as const) {
    const fresh = db.getUserById(me.id) || me;
    const disappearing = { ...(fresh.chatSettings?.disappearing || {}), [other.id]: seconds };
    const settings = { ...(fresh.chatSettings || {}), disappearing };
    db.updateUser(me.id, { chatSettings: settings });
    socketManager.sendToUser(me.id, { type: 'chat_settings', settings, disappearingBy: by.id, partnerId: other.id });
  }
  return seconds;
}

// View once: the receiver opens the photo / voice note one time; then it is removed from the chat for both.
app.post('/api/dm/message/:id/open-once', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const message = await db.getDirectMessage(String(req.params.id || ''));
  if (!message || !message.viewOnce || message.receiverId !== authUser.id || !visibleDm(authUser.id, message) || message.deletedForEveryone) return res.status(404).json({ error: 'Message not found.' });
  if (message.viewedAt) return res.status(410).json({ error: 'You already opened this.' });
  const content = { text: message.text, mediaUrl: message.mediaUrl, mediaType: message.mediaType, attachments: message.attachments, audioDuration: message.audioDuration };
  const viewedAt = Date.now();
  await db.updateDirectMessage(message._id, { set: { viewedAt, text: '' }, unset: ['mediaUrl', 'mediaType', 'attachments', 'audioDuration'] });
  emitMessageUpdate({ ...message, viewedAt, text: '' });
  // The photo file itself is removed a little later (the phone needs a moment to load it once).
  const urls = [content.mediaUrl, content.text.startsWith('[IMAGE]') ? content.text.slice(7) : '', ...(content.attachments || []).map(item => item.url)].filter((url): url is string => Boolean(url && /res\.cloudinary\.com\/.+\/image\/upload\//.test(url)));
  if (urls.length && cloudinaryDeleteConfigured()) setTimeout(() => { for (const url of urls) void destroyCloudinaryImage(url).catch(() => {}); }, 2 * 60_000);
  res.json(content);
});

// Screenshot Block: is it on for this person? (their stories / profile are protected on the viewer's screen)
app.get('/api/users/:id/protected', (req: Request, res: Response) => {
  const user = db.getUserById(String(req.params.id || ''));
  res.json({ protected: Boolean(user?.security?.advanced?.screenshotBlock) });
});

// Screenshot Block: a screenshot key was pressed on a computer while a protected chat was open: tell the other person.
const screenshotNotices = new Map<string, number>();
app.post('/api/dm/:userId/screenshot', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const partner = db.getUserById(String(req.params.userId || ''));
  if (!partner || partner.id === authUser.id) return res.status(404).json({ error: 'Chat not found' });
  const key = `${authUser.id}:${partner.id}`;
  if (Date.now() - (screenshotNotices.get(key) || 0) < 60_000) return res.json({ ok: true });
  screenshotNotices.set(key, Date.now());
  const notification = db.addNotification({ userId: partner.id, actorId: authUser.id, type: 'announcement', message: `${authUser.name} tried to take a screenshot of your chat.`, link: `/messages?chat=${encodeURIComponent(authUser.id)}`, read: false });
  socketManager.sendToUser(partner.id, { type: 'new_notification', notification: populateNotification(notification) });
  res.json({ ok: true });
});

/** Delete chat (for me): every message so far is gone for me and the chat leaves my list until a new message. */
app.post('/api/dm/:userId/delete-chat', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const partnerId = String(req.params.userId || '');
  if (!db.getUserById(partnerId)) return res.status(404).json({ error: 'Chat not found' });
  db.clearChatFor(authUser.id, partnerId, Date.now());
  db.markMessageNotificationsRead(authUser.id, partnerId);
  socketManager.sendToUser(authUser.id, { type: 'chat_deleted', partnerId });
  res.json({ success: true });
});

/** Block / unblock from a chat: a blocked person can't message or call you (and you can't message them). */
app.post('/api/users/:id/block', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const targetId = String(req.params.id || '');
  if (!db.getUserById(targetId) || targetId === authUser.id) return res.status(404).json({ error: 'User not found' });
  if (typeof req.body?.blocked !== 'boolean') return res.status(400).json({ error: 'Choose Block or Unblock.' });
  const current = authUser.blockedUsers || [];
  const blockedUsers = req.body.blocked ? Array.from(new Set([...current, targetId])).slice(0, 500) : current.filter(id => id !== targetId);
  db.updateUser(authUser.id, { blockedUsers });
  recordSettings(authUser.id);
  res.json({ blockedUsers });
});

// ----- Echat Learning (its own module and collections; off unless LEARNING_ENABLED is set) -----
// Private lesson files on Cloudflare R2 (keys only in the server environment; checked at start).
const learningFiles = createFileStorage();
learningFiles.start();
const learningClasses = createClassVideoService();
learningClasses.start();
registerLearningRoutes(app, {
  getAuthUser: req => getAuthUser(req) || null,
  isPlatformAdmin: user => isAdminUser(user),
  storage: () => db.moduleStorage(),
  lookupUser: id => { const found = db.getUserById(id); return found ? { id: found.id, name: found.name, avatar: realAvatar(found.avatar) } : null; },
  inviteSecret: process.env.LEARNING_SECRET || process.env.FIREBASE_SERVICE_ACCOUNT_JSON || 'dev-only-learning-secret',
  files: { r2: learningFiles.r2, status: () => learningFiles.status() },
  video: { service: learningClasses.video, status: () => learningClasses.status() }
});

// ----- Echat Conference: group voice / video calls in Echat Chat groups (server/conference.ts, on LiveKit) -----
const conferenceRoutes = registerConferenceRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  sendToUser: (userId, data) => socketManager.sendToUser(userId, data),
  pushTo,
  video: () => learningClasses.video,
  // Calls history: the same row as the call goes on; everyone in it refreshes their Calls list.
  saveCallLog(log) {
    if (!db.upsertCallLog(log)) return;
    for (const person of log.group?.participants || []) socketManager.sendToUser(person.id, { type: 'call_history_changed', callId: log.id });
  }
});

// Echat Live Connect (Echat Chat): go live from a chat (server/liveConnect.ts), on the same LiveKit setup.
const liveConnectRoutes = registerLiveConnectRoutes(app, {
  getAuthUser: req => getAuthUser(req),
  sendToUser: (userId, data) => socketManager.sendToUser(userId, data),
  video: () => learningClasses.video,
  isBlockedBetween: (a, b) => db.isBlockedBetween(a, b),
  // Block from a live = the normal Echat block (Settings > Blocked shows it; unblock there).
  blockUser(blockerId, targetId) {
    const blocker = db.getUserById(blockerId);
    if (!blocker || !db.getUserById(targetId)) return;
    db.updateUser(blockerId, { blockedUsers: Array.from(new Set([...(blocker.blockedUsers || []), targetId])).slice(0, 500) });
    recordSettings(blockerId);
  },
  reportToAdmins: (reporterId, text) => notifyAdmins(reporterId, text, reporterId),
  pushTo,
  // Tests use a shorter wait; the app is told how often to check in (aliveEveryMs).
  silenceMs: Number(process.env.LIVE_CONNECT_SILENCE_MS) || undefined
});

// ----- Login security (Settings > Security & Privacy): sessions, login alerts, 2-step login -----
/** While a device still needs its 2-step code it may only do these (enter the code, get one by email, log out). */
const TWO_STEP_ALLOWED = /^\/api\/security\/(2fa\/(challenge|email-code)|sessions\/current\/logout)$/;
const realEmail = (email?: string) => Boolean(email && /@/.test(email) && !/@echat\.local$/i.test(email));
const countryName = (code: string) => { try { return code ? new Intl.DisplayNames(['en'], { type: 'region' }).of(code) || code : ''; } catch { return code; } };

function saveSecurity(userId: string, security: AccountSecurity) { db.updateUser(userId, { security }); recordSettings(userId); }

/**
 * The user_settings table (user_id, setting_name, setting_value, updated_at): every Security & Privacy /
 * Advanced Security setting is written here the moment it changes, and the settings page loads its values
 * from here. (Secrets never go in it: for the PIN only "set" / "not_set".)
 */
function recordSettings(userId: string) {
  const user = db.getUserById(userId);
  if (!user) return;
  const security = user.security || {};
  const advanced = security.advanced || {};
  const p = user.privacySettings || {};
  const plain = (value: string | undefined) => value === 'friends' || value === 'only_me' ? value : 'public';
  const who = (value: string | undefined) => value === 'friends' ? 'friends' : value === 'nobody' ? 'only_me' : 'public';
  const onOff = (value: unknown) => value ? 'on' : 'off';
  const rows: [string, string][] = [
    ['two_factor', [security.totpEnabled && 'authenticator', security.emailCodes && 'email'].filter(Boolean).join('+') || 'off'],
    ['login_alerts', onOff(security.loginAlerts !== false)],
    ['privacy_profile', plain(p.profileVisibility)], ['privacy_posts', plain(p.postVisibility)], ['privacy_reels', plain(p.reelsAudience)],
    ['privacy_messages', who(p.whoCanMessage)], ['privacy_calls', who(p.whoCanCallMe)], ['privacy_groups', who(p.groupAdd || p.whoCanMessage)],
    ['silence_unknown_callers', onOff(p.silenceUnknown === true)], ['camera_effects', onOff(p.cameraEffects !== false)],
    ['privacy_last_seen', who(p.lastSeenVisibility)], ['privacy_photo', plain(p.profilePhotoVisibility)], ['privacy_about', plain(p.aboutVisibility)],
    ...EXCEPT_SETTINGS.map((setting): [string, string] => [`privacy_except_${setting}`, JSON.stringify(db.privacyExcept(user, setting))]),
    ['blocked_users', JSON.stringify(user.blockedUsers || [])],
    ['app_lock_pin', security.appLock ? 'set' : 'not_set'],
    ['app_lock_fingerprint', onOff(security.appLock?.fingerprint)],
    ['app_lock_on', onOff(security.appLock && (security.appLock.enabled ?? security.appLock.fingerprint))],
    ['app_lock_after_seconds', String(security.appLock?.autoLockSeconds ?? 60)],
    ['disappearing_default_seconds', String(Number(advanced.defaultTimer || 0))],
    ['screenshot_block', onOff(advanced.screenshotBlock)], ['chat_screenshot_block', onOff(advanced.chatScreenshotBlock)], ['view_once', onOff(advanced.viewOnce)],
    ['login_lockdown', onOff(advanced.loginLockdown)], ['pin_for_live_payments', onOff(advanced.pinForMoney && security.appLock)],
    ['locked_chats', JSON.stringify(advanced.lockedChats || [])]
  ];
  for (const [name, value] of rows) db.setUserSetting(userId, name, value);
}
/**
 * Reels = Friends / Only Me is a ceiling for every reel of this person (Reels live in Firestore, where the
 * rules show a reel only to its allowedViewers unless it is public). Each reel keeps its own choice
 * (chosenAudience / chosenViewers), so going back to Public restores it.
 */
async function applyReelsCeiling(user: User) {
  if (!firestore) return;
  const uid = (user as User & { firebaseUid?: string }).firebaseUid || user.id;
  const ceiling = user.privacySettings?.reelsAudience === 'only_me' ? 2 : user.privacySettings?.reelsAudience === 'friends' ? 1 : 0;
  const rank: Record<string, number> = { public: 0, friends: 1, only_me: 2 };
  const names = ['public', 'friends', 'only_me'];
  const reels = await firestore.collection('reels').where('creatorId', '==', uid).get();
  const friends = [uid, ...user.friends.filter(id => !(user.blockedUsers || []).includes(id))];
  let batch = firestore.batch(); let pending = 0;
  for (const reel of reels.docs) {
    const data = reel.data();
    const chosen = typeof data.chosenAudience === 'string' ? data.chosenAudience : String(data.audience || 'public');
    const chosenViewers: string[] = Array.isArray(data.chosenViewers) ? data.chosenViewers : Array.isArray(data.allowedViewers) ? data.allowedViewers : [uid];
    const effective = names[Math.max(rank[chosen] ?? 0, ceiling)];
    const viewers = effective === 'only_me' ? [uid] : effective === 'friends' && chosen !== 'friends' ? friends : chosenViewers;
    if (data.audience === effective && JSON.stringify(data.allowedViewers || []) === JSON.stringify(viewers) && data.chosenAudience) continue;
    batch.update(reel.ref, { audience: effective, allowedViewers: viewers, chosenAudience: chosen, chosenViewers });
    if (++pending >= 400) { await batch.commit(); batch = firestore.batch(); pending = 0; }
  }
  if (pending) await batch.commit();
}

/** The saved values, read back from the user_settings table. */
function settingsTable(userId: string): Record<string, string> {
  recordSettings(userId);
  return Object.fromEntries(db.getUserSettings(userId).map(row => [row.setting_name, row.setting_value]));
}

/** Login alert: bell notification + email (when on). Never includes secrets. */
function sendLoginAlert(user: User, session: SessionRecord, what: string, alwaysEmail = false) {
  const where = [session.name, countryName(session.country)].filter(Boolean).join(', ');
  const message = `${what}: ${where}. Not you? Go to Settings > Security & Privacy, log out that device and change your password.`;
  const notification = db.addNotification({ userId: user.id, actorId: user.id, type: 'announcement', message, link: '/settings?tab=security', read: false });
  socketManager.sendToUser(user.id, { type: 'new_notification', notification: populateNotification(notification) });
  if ((alwaysEmail || user.security?.loginAlerts !== false) && realEmail(user.email) && emailConfigured()) {
    const when = new Date().toUTCString();
    const text = `Hi ${user.name},\n\n${what} on your Echat account.\n\nDevice: ${session.name}\n${session.country ? `Country: ${countryName(session.country)}\n` : ''}Network: ${maskIp(session.ip)}\nTime: ${when}\n\nIf this was you, you can ignore this email.\nIf it wasn't you, open Echat > Settings > Security & Privacy, log out that device and change your password.\n\nFrom Eworld (LEK GOD)`;
    const html = `<p>Hi ${user.name.replace(/[<>&]/g, '')},</p><p><b>${what}</b> on your Echat account.</p><p>Device: ${session.name}<br/>${session.country ? `Country: ${countryName(session.country)}<br/>` : ''}Network: ${maskIp(session.ip)}<br/>Time: ${when}</p><p>If this was you, you can ignore this email.<br/>If it wasn't you, open Echat &gt; Settings &gt; Security &amp; Privacy, log out that device and change your password.</p><p style="color:#65676B">From Eworld (LEK GOD)</p>`;
    void sendPlainEmail(user.email, `Echat security alert: ${what.toLowerCase()}`, text, html).catch(() => {});
  }
}

/**
 * Runs on every signed-in API request (after the Firebase token check): remembers this device, records new
 * logins (history + alert), refuses a device that was logged out (until it logs in again), and holds a
 * device at the 2-step screen until the code is entered.
 */
function securityGate(req: Request, userId: string, tokenAuthTime: number, path: string): { status: number; body: Record<string, unknown> } | null {
  const user = db.getUserById(userId);
  if (!user) return null;
  const security: AccountSecurity = user.security || {};
  const deviceId = validDeviceId(req.get('x-device-id'));
  const needsCode = { status: 403, body: { error: 'Enter your 2-step login code to continue.', code: '2fa-required' } };
  // A login that was logged out / unlinked stays refused, even if the device stops sending its device id.
  if ((security.revokedAuthTimes || []).includes(tokenAuthTime)) return { status: 401, body: { error: 'This device was logged out of your Echat account. Please log in again.', code: 'session-revoked' } };
  if (!deviceId) return twoFactorOn(security) && !TWO_STEP_ALLOWED.test(path) ? needsCode : null;
  const now = Date.now();
  const info = requestInfo(req.headers as Record<string, string>, req.ip || '');
  const sessions = { ...(security.sessions || {}) };
  let session = sessions[deviceId];
  let newLogin = false;
  if (!session) { session = { id: deviceId, ...info, createdAt: now, lastSeen: now }; newLogin = true; }
  else if (session.revokedAt) {
    // Logged out from Security settings: refused until someone logs in again on that device.
    if (tokenAuthTime > session.revokedAt) { session = { id: deviceId, ...info, createdAt: now, lastSeen: now }; newLogin = true; }
    else return { status: 401, body: { error: 'This device was logged out of your Echat account. Please log in again.', code: 'session-revoked' } };
  }
  let changed = newLogin;
  if (!newLogin && now - session.lastSeen > 5 * 60_000) { session = { ...session, ...info, lastSeen: now }; changed = true; }
  // Remember which login this device uses now (a newer login on the same device replaces it).
  if (tokenAuthTime && (!session.authTime || tokenAuthTime > session.authTime)) { session = { ...session, authTime: tokenAuthTime }; changed = true; }
  if (changed) {
    const hadOthers = Object.values(sessions).some(item => item.id !== deviceId && !item.revokedAt);
    sessions[deviceId] = session;
    let next: AccountSecurity = { ...security, sessions };
    if (newLogin) next = addHistory(next, { at: now, deviceId, name: session.name, ip: session.ip, country: session.country, kind: 'login' });
    // Keep the list small: drop devices logged out or unused for 90 days.
    for (const [id, item] of Object.entries(next.sessions || {})) if (id !== deviceId && now - item.lastSeen > 90 * 86400_000) delete next.sessions![id];
    saveSecurity(user.id, next);
    // Login Alerts OFF: no alert for a new login (no bell, no email).
    if (newLogin && hadOthers && next.loginAlerts !== false) sendLoginAlert({ ...user, security: next }, session, 'New login');
  }
  if (twoFactorOn(security) && !session.twoFactorOkAt && !TWO_STEP_ALLOWED.test(path)) return needsCode;
  // Suspicious Login Lockdown: a device that logged in after the lockdown started needs the emailed code.
  if (lockdownActive(security, now) && session.createdAt >= security.lockdown!.at && !session.twoFactorOkAt && !TWO_STEP_ALLOWED.test(path)) {
    return { status: 403, body: { error: 'Your account is locked for new devices. Enter the code we email to the account owner.', code: '2fa-required', reason: 'lockdown' } };
  }
  return null;
}

const currentDevice = (req: Request) => validDeviceId(req.get('x-device-id'));
const securityView = (user: User, req: Request) => {
  const security = user.security || {};
  const device = currentDevice(req);
  const saved = settingsTable(user.id); // the user_settings table
  const asChoice = (value: string | undefined) => (value === 'friends' || value === 'only_me' ? value : 'public') as PrivacyChoice;
  return {
    email: realEmail(user.email) ? user.email : '',
    emailWorks: emailConfigured(),
    loginAlerts: saved.login_alerts !== 'off',
    twoFactor: { authenticator: Boolean(security.totpEnabled), email: Boolean(security.emailCodes), recoveryCodesLeft: (security.recoveryCodes || []).length },
    sessions: Object.values(security.sessions || {}).filter(item => !item.revokedAt).sort((a, b) => b.lastSeen - a.lastSeen)
      .map(item => ({ id: item.id === device ? 'current' : item.id, name: item.name, country: countryName(item.country), network: maskIp(item.ip), lastSeen: item.lastSeen, createdAt: item.createdAt, current: item.id === device, ...(item.linked ? { linked: true } : {}) })),
    history: (security.history || []).map(item => ({ at: item.at, kind: item.kind, name: item.name, country: countryName(item.country), network: maskIp(item.ip), current: item.deviceId === device })),
    privacy: { ...privacyView(user), profile: asChoice(saved.privacy_profile), posts: asChoice(saved.privacy_posts), reels: asChoice(saved.privacy_reels), messages: asChoice(saved.privacy_messages), calls: asChoice(saved.privacy_calls) },
    blockedCount: (JSON.parse(saved.blocked_users || '[]') as string[]).length,
    // The owner's own App Lock (salt + PIN hash made on the phone): needed to unlock offline.
    appLock: security.appLock ? { pinSalt: security.appLock.pinSalt, pinHash: security.appLock.pinHash, fingerprint: security.appLock.fingerprint, autoLockSeconds: security.appLock.autoLockSeconds, ...(typeof security.appLock.enabled === 'boolean' ? { enabled: security.appLock.enabled } : {}) } : null,
    reports: (security.reports || []).slice(0, 20).map(item => ({ id: item.id, at: item.at, type: item.type, subject: item.subject })),
    advanced: { ...advancedView(user), defaultTimer: Number(saved.disappearing_default_seconds || 0), screenshotBlock: saved.screenshot_block === 'on', chatScreenshotBlock: saved.chat_screenshot_block === 'on', viewOnce: saved.view_once === 'on', loginLockdown: saved.login_lockdown === 'on', pinForMoney: saved.pin_for_live_payments === 'on' }
  };
};
/** Settings > Security & Privacy > Advanced Security, as the app shows it. */
function advancedView(user: User) {
  const advanced: AdvancedSecurity = user.security?.advanced || {};
  const security = user.security || {};
  return {
    defaultTimer: Number(advanced.defaultTimer || 0),
    screenshotBlock: Boolean(advanced.screenshotBlock),
    chatScreenshotBlock: Boolean(advanced.chatScreenshotBlock),
    viewOnce: Boolean(advanced.viewOnce),
    loginLockdown: Boolean(advanced.loginLockdown),
    lockdownAvailable: realEmail(user.email) && emailConfigured(),
    lockdownUntil: lockdownActive(security) ? security.lockdown!.at + LOCKDOWN_MS : 0,
    pinForMoney: Boolean(advanced.pinForMoney && security.appLock),
    lockedChats: (advanced.lockedChats || []).filter(id => db.getUserById(id))
  };
}
/** Security & Privacy > Privacy: the five choices as Public / Friends / Only Me. */
type PrivacyChoice = 'public' | 'friends' | 'only_me';
/** Settings that have a "My contacts except…" list (Echat Chat > Settings > Privacy). */
const EXCEPT_SETTINGS = ['lastSeen', 'photo', 'about', 'groups', 'calls'] as const;
type ExceptSetting = typeof EXCEPT_SETTINGS[number];
function privacyView(user: User): Record<'profile' | 'posts' | 'reels' | 'messages' | 'calls' | 'lastSeen' | 'photo' | 'about' | 'status' | 'groups', PrivacyChoice> & { readReceipts: 'on' | 'off'; silenceUnknown: 'on' | 'off'; cameraEffects: 'on' | 'off'; except: Record<ExceptSetting, string[]> } {
  const p = user.privacySettings || {};
  const fromWho = (value: string | undefined): PrivacyChoice => value === 'friends' ? 'friends' : value === 'nobody' ? 'only_me' : 'public';
  const plain = (value: string | undefined): PrivacyChoice => value === 'friends' || value === 'only_me' ? value : 'public';
  // Who can add me to groups: my own choice, or (never chosen) the "who can message me" rule that applies today.
  const groups = fromWho(p.groupAdd || p.whoCanMessage);
  const except = Object.fromEntries(EXCEPT_SETTINGS.map(setting => [setting, db.privacyExcept(user, setting).filter(id => db.getUserById(id))])) as Record<ExceptSetting, string[]>;
  return { profile: plain(p.profileVisibility), posts: plain(p.postVisibility), reels: plain(p.reelsAudience), messages: fromWho(p.whoCanMessage), calls: fromWho(p.whoCanCallMe), lastSeen: fromWho(p.lastSeenVisibility), photo: plain(p.profilePhotoVisibility), about: plain(p.aboutVisibility), status: p.statusVisibility === 'only_me' ? 'only_me' : 'friends', groups, readReceipts: p.readReceipts === false ? 'off' : 'on', silenceUnknown: p.silenceUnknown === true ? 'on' : 'off', cameraEffects: p.cameraEffects === false ? 'off' : 'on', except };
}
async function securityUser(req: Request, res: Response, opts: { recentLogin?: boolean } = {}) {
  const authUser = getAuthUser(req);
  if (!authUser) { res.status(401).json({ error: 'Please log in again.' }); return null; }
  if (opts.recentLogin && !await hasRecentLogin(req, authUser)) { res.status(403).json({ error: 'Please enter your password again to confirm it\'s you.', code: 'reauth-required' }); return null; }
  return authUser;
}
const historyEvent = (req: Request, kind: 'password-changed' | '2fa-on' | '2fa-off' | 'logout-device' | 'logout-others') => {
  const info = requestInfo(req.headers as Record<string, string>, req.ip || '');
  return { at: Date.now(), deviceId: currentDevice(req), name: info.name, ip: info.ip, country: info.country, kind };
};
/** Turning 2-step login on: devices already logged in stay logged in (like Facebook); new logins need a code. */
const trustActiveSessions = (security: AccountSecurity): AccountSecurity => {
  const sessions = { ...(security.sessions || {}) };
  for (const [id, item] of Object.entries(sessions)) if (!item.revokedAt && !item.twoFactorOkAt) sessions[id] = { ...item, twoFactorOkAt: Date.now() };
  return { ...security, sessions };
};
/** Mark this device as having passed the 2-step check. */
const passDevice = (security: AccountSecurity, req: Request): AccountSecurity => {
  const device = currentDevice(req);
  const sessions = { ...(security.sessions || {}) };
  if (device && sessions[device]) sessions[device] = { ...sessions[device], twoFactorOkAt: Date.now() };
  return { ...security, sessions };
};

// Proof: this account's rows in the user_settings table.
app.get('/api/security/settings-table', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  recordSettings(user.id);
  res.json({ table: 'user_settings', rows: db.getUserSettings(user.id).map(({ user_id, setting_name, setting_value, updated_at }) => ({ user_id, setting_name, setting_value, updated_at })) });
});

app.get('/api/security', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  res.json(securityView(user, req));
});

app.patch('/api/security', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  if (typeof req.body?.loginAlerts !== 'boolean') return res.status(400).json({ error: 'Choose On or Off.' });
  saveSecurity(user.id, { ...(user.security || {}), loginAlerts: req.body.loginAlerts });
  res.json(securityView(db.getUserById(user.id)!, req));
});

// Authenticator app: 1) setup gives the secret / QR, 2) the first correct code turns it on (+ recovery codes).
app.post('/api/security/2fa/authenticator/setup', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  const secret = newTotpSecret();
  saveSecurity(user.id, { ...(user.security || {}), totpPending: encryptSecret(secret) });
  res.json({ secret, otpauthUrl: otpauthUrl(secret, realEmail(user.email) ? user.email : user.name) });
});
app.post('/api/security/2fa/authenticator/enable', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  const security = user.security || {};
  const secret = decryptSecret(security.totpPending);
  const step = secret ? matchTotp(secret, String(req.body?.code || '').replace(/\s/g, '')) : null;
  if (step === null) return res.status(400).json({ error: 'That code is not right. Check the time on your phone and try the newest code.' });
  const codes = security.recoveryCodes?.length ? null : newRecoveryCodes();
  let next: AccountSecurity = { ...security, totpSecret: encryptSecret(secret), totpPending: undefined, totpEnabled: true, totpLastStep: step, ...(codes ? { recoveryCodes: codes.hashed } : {}) };
  next = addHistory(trustActiveSessions(passDevice(next, req)), historyEvent(req, '2fa-on'));
  saveSecurity(user.id, next);
  res.json({ ...securityView(db.getUserById(user.id)!, req), recoveryCodes: codes?.plain || null });
});

// Email codes as a 2-step method: send a code to the account email, the code turns it on.
app.post('/api/security/2fa/email/start', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  if (!realEmail(user.email) || !emailConfigured()) return res.status(400).json({ error: 'Email codes are not available for this account.' });
  const issued = issueEmailCode(user.id);
  if ('waitSeconds' in issued) return res.status(429).json({ error: `Wait ${issued.waitSeconds} seconds, then ask for a new code.` });
  try { await sendPlainEmail(user.email, `${issued.code} is your Echat security code`, `Your Echat security code is: ${issued.code}\n\nIt expires in 10 minutes. Never share it with anyone.\n\nFrom Eworld (LEK GOD)`, `<p>Your Echat security code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${issued.code}</p><p>It expires in 10 minutes. Never share it with anyone.</p><p style="color:#65676B">From Eworld (LEK GOD)</p>`); }
  catch { return res.status(502).json({ error: 'We couldn\'t send the email right now. Please try again in a minute.' }); }
  res.json({ sent: true });
});
app.post('/api/security/2fa/email/enable', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  if (!checkEnrolmentEmailCode(user.id, String(req.body?.code || ''))) return res.status(400).json({ error: 'That code is not right or has expired. Ask for a new one.' });
  const security = user.security || {};
  const codes = security.recoveryCodes?.length ? null : newRecoveryCodes();
  let next: AccountSecurity = { ...security, emailCodes: true, ...(codes ? { recoveryCodes: codes.hashed } : {}) };
  next = addHistory(trustActiveSessions(passDevice(next, req)), historyEvent(req, '2fa-on'));
  saveSecurity(user.id, next);
  res.json({ ...securityView(db.getUserById(user.id)!, req), recoveryCodes: codes?.plain || null });
});

// A code by email to finish a 2-step login (or to confirm an action) when email codes are on.
app.post('/api/security/2fa/email-code', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  if (!(user.security?.emailCodes || lockdownActive(user.security)) || !realEmail(user.email) || !emailConfigured()) return res.status(400).json({ error: 'Use your authenticator app or a recovery code.' });
  const issued = issueEmailCode(user.id);
  if ('waitSeconds' in issued) return res.status(429).json({ error: `Wait ${issued.waitSeconds} seconds, then ask for a new code.` });
  try { await sendPlainEmail(user.email, `${issued.code} is your Echat login code`, `Your Echat login code is: ${issued.code}\n\nIt expires in 10 minutes. Never share it with anyone — Echat staff will never ask for it.\n\nFrom Eworld (LEK GOD)`, `<p>Your Echat login code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">${issued.code}</p><p>It expires in 10 minutes. Never share it with anyone — Echat staff will never ask for it.</p><p style="color:#65676B">From Eworld (LEK GOD)</p>`); }
  catch { return res.status(502).json({ error: 'We couldn\'t send the email right now. Please try again in a minute.' }); }
  const [name, domain] = user.email.split('@');
  res.json({ sent: true, to: `${name.slice(0, 2)}${'*'.repeat(Math.max(1, name.length - 2))}@${domain}` });
});

// Finish a 2-step login on this device.
const challengeTries = new Map<string, number[]>();
app.post('/api/security/2fa/challenge', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const key = `${user.id}:${currentDevice(req)}`;
  const recent = (challengeTries.get(key) || []).filter(at => Date.now() - at < 15 * 60_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'Too many wrong codes. Wait 15 minutes and try again.' });
  const security = user.security || {};
  const typed = String(req.body?.code || '');
  const next = verifySecondFactor(user.id, security, typed)
    || (lockdownActive(security) && !twoFactorOn(security) && checkEnrolmentEmailCode(user.id, typed) ? { ...security } : null);
  if (!next) { challengeTries.set(key, [...recent, Date.now()]); return res.status(400).json({ error: 'That code is not right. Try again.' }); }
  challengeTries.delete(key);
  saveSecurity(user.id, passDevice(next, req));
  res.json({ ok: true, recoveryCodesLeft: (next.recoveryCodes || []).length });
});

// Confirm a sensitive action with a 2-step code (e.g. before changing the password).
app.post('/api/security/verify-code', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const security = user.security || {};
  if (!twoFactorOn(security)) return res.json({ ok: true });
  const next = verifySecondFactor(user.id, security, String(req.body?.code || ''));
  if (!next) return res.status(400).json({ error: 'That code is not right. Try again.' });
  saveSecurity(user.id, next);
  res.json({ ok: true });
});

// Turn 2-step login off: password again (recent login) + a valid code.
app.post('/api/security/2fa/disable', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  const security = user.security || {};
  if (!twoFactorOn(security)) return res.json(securityView(user, req));
  const checked = verifySecondFactor(user.id, security, String(req.body?.code || ''));
  if (!checked) return res.status(400).json({ error: 'That code is not right. Try again.' });
  const next = addHistory({ ...checked, totpEnabled: false, totpSecret: undefined, totpPending: undefined, totpLastStep: undefined, emailCodes: false, recoveryCodes: [] }, historyEvent(req, '2fa-off'));
  saveSecurity(user.id, next);
  const fresh = db.getUserById(user.id)!;
  const session = next.sessions?.[currentDevice(req)];
  if (session) sendLoginAlert(fresh, session, '2-step login was turned off');
  res.json(securityView(fresh, req));
});

app.post('/api/security/2fa/recovery-codes', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  const security = user.security || {};
  if (!twoFactorOn(security)) return res.status(400).json({ error: 'Turn on 2-step login first.' });
  const checked = verifySecondFactor(user.id, security, String(req.body?.code || ''));
  if (!checked) return res.status(400).json({ error: 'That code is not right. Try again.' });
  const codes = newRecoveryCodes();
  saveSecurity(user.id, { ...checked, recoveryCodes: codes.hashed });
  res.json({ recoveryCodes: codes.plain });
});

// Privacy choices (each saved at once). Messages / Calls: Public = everyone, Only Me = no one.
app.patch('/api/security/privacy', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const setting = String(req.body?.setting || '');
  const value = String(req.body?.value || '');
  // Calls > Silence unknown callers, and Allow camera effects (in video calls): On / Off.
  if (setting === 'silenceUnknown' || setting === 'cameraEffects') {
    if (value !== 'on' && value !== 'off') return res.status(400).json({ error: 'Choose On or Off.' });
    const updated = db.updateUser(user.id, { privacySettings: { ...(user.privacySettings || {}), [setting]: value === 'on' } });
    if (!updated) return res.status(503).json({ error: 'Could not save. Please try again.' });
    recordSettings(user.id);
    return res.json({ privacy: privacyView(updated), privacySettings: updated.privacySettings });
  }
  // Read receipts: On / Off (blue ticks both ways, like WhatsApp).
  if (setting === 'readReceipts') {
    if (value !== 'on' && value !== 'off') return res.status(400).json({ error: 'Choose On or Off.' });
    const updated = db.updateUser(user.id, { privacySettings: { ...(user.privacySettings || {}), readReceipts: value === 'on' } });
    if (!updated) return res.status(503).json({ error: 'Could not save. Please try again.' });
    recordSettings(user.id);
    return res.json({ privacy: privacyView(updated), privacySettings: updated.privacySettings });
  }
  if (!['public', 'friends', 'only_me'].includes(value)) return res.status(400).json({ error: 'Choose Public, Friends or Only Me.' });
  const toWho = value === 'public' ? 'everyone' : value === 'friends' ? 'friends' : 'nobody';
  // Status (24-hour stories) only goes to friends or to no one: there is no "everyone" for it.
  if (setting === 'status' && value === 'public') return res.status(400).json({ error: 'Choose Friends or Only Me.' });
  const keys: Record<string, [string, string]> = { profile: ['profileVisibility', value], posts: ['postVisibility', value], reels: ['reelsAudience', value], messages: ['whoCanMessage', toWho], calls: ['whoCanCallMe', toWho], lastSeen: ['lastSeenVisibility', toWho], photo: ['profilePhotoVisibility', value], about: ['aboutVisibility', value], status: ['statusVisibility', value], groups: ['groupAdd', toWho] };
  const change = keys[setting];
  if (!change) return res.status(400).json({ error: 'Unknown setting.' });
  // "My contacts except…": value friends + the people left out (only my contacts, at most 2000). Sent with
  // another choice, the list is kept for later (like WhatsApp); not sent = unchanged.
  let exceptPatch: Record<string, string[]> | null = null;
  if (req.body?.except !== undefined) {
    if (!(EXCEPT_SETTINGS as readonly string[]).includes(setting)) return res.status(400).json({ error: 'This setting has no exceptions.' });
    if (!Array.isArray(req.body.except) || req.body.except.length > 2000) return res.status(400).json({ error: 'Choose up to 2000 contacts.' });
    const contacts = new Set(user.friends || []);
    const list = [...new Set((req.body.except as unknown[]).filter((id): id is string => typeof id === 'string' && contacts.has(id)))];
    if (value !== 'friends' && list.length) return res.status(400).json({ error: 'Exceptions are only for My contacts.' });
    exceptPatch = { ...((user.privacySettings?.except as Record<string, string[]>) || {}), [setting]: list };
  }
  const updated = db.updateUser(user.id, { privacySettings: { ...(user.privacySettings || {}), [change[0]]: change[1], ...(exceptPatch ? { except: exceptPatch } : {}) } });
  if (!updated) return res.status(503).json({ error: 'Could not save. Please try again.' });
  recordSettings(user.id);
  if (setting === 'reels') void applyReelsCeiling(updated).catch(error => console.warn('[Privacy] Could not update reels:', error));
  if (setting === 'calls') callPrivacyMirror.touch(user.id);
  if (setting === 'photo' && (change[1] !== String(user.privacySettings?.profilePhotoVisibility || 'public') || exceptPatch)) {
    refreshProfileCopies(updated);
    socketManager.broadcast({ type: 'user_updated', user: db.sanitizeUser(updated, null) });
  }
  res.json({ privacy: privacyView(updated), privacySettings: updated.privacySettings });
});

// Blocked people with names and photos (Security & Privacy > Blocked Users).
app.get('/api/security/blocked', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const people = (user.blockedUsers || []).map(id => db.getUserById(id)).filter((item): item is User => Boolean(item)).map(item => ({ id: item.id, name: item.name, avatar: realAvatar(item.avatar) }));
  res.json({ blocked: people });
});

// Report a problem or a person: saved, and every Echat admin gets it in their bell.
const REPORT_TYPES = ['A person', 'A post or reel', 'A message', 'A problem with eChat'];
app.post('/api/security/reports', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const type = String(req.body?.type || '');
  const subject = String(req.body?.subject || '').trim().slice(0, 120);
  const details = String(req.body?.details || '').trim().slice(0, 1500);
  if (!REPORT_TYPES.includes(type)) return res.status(400).json({ error: 'Choose what you are reporting.' });
  if (details.length < 5) return res.status(400).json({ error: 'Tell us a little more (at least a few words).' });
  const security = user.security || {};
  const recent = (security.reports || []).filter(item => Date.now() - item.at < 60 * 60_000);
  if (recent.length >= 10) return res.status(429).json({ error: 'You sent many reports this hour. Please wait a little.' });
  const report = { id: crypto.randomUUID(), at: Date.now(), type, subject, details };
  saveSecurity(user.id, { ...security, reports: [report, ...(security.reports || [])].slice(0, 50) });
  notifyAdmins(user.id, `Report from ${user.name} · ${type}${subject ? ` · ${subject}` : ''}: ${details.slice(0, 300)}`, user.id);
  res.status(201).json(securityView(db.getUserById(user.id)!, req));
});

// App Lock: PIN (hash made on the phone with PBKDF2) + fingerprint + auto-lock. Changing or turning it off
// needs the current PIN (its hash must match what is saved).
app.patch('/api/security/app-lock', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const security = user.security || {};
  const current = security.appLock;
  const body = (req.body || {}) as Record<string, unknown>;
  const hex = (value: unknown, length: number) => typeof value === 'string' && new RegExp(`^[0-9a-f]{${length}}$`).test(value) ? value : '';
  if (current && body.currentHash !== current.pinHash) return res.status(400).json({ error: 'That PIN is not right.' });
  if (body.off === true) {
    // PIN for Live & Payments and Locked Chats use this PIN: they turn off with it.
    saveSecurity(user.id, { ...security, appLock: undefined, advanced: { ...(security.advanced || {}), pinForMoney: false, lockedChats: [] } });
    syncLivePin(user.id);
    return res.json(securityView(db.getUserById(user.id)!, req));
  }
  const pinSalt = hex(body.pinSalt, 32) || current?.pinSalt || '';
  const pinHash = hex(body.pinHash, 64) || current?.pinHash || '';
  if (!pinSalt || !pinHash) return res.status(400).json({ error: 'Set a PIN first.' });
  // Lock after: Immediately (0), 1 minute, 15 minutes, 1 hour (Echat Chat); 5 minutes and -1 = only when
  // Echat is opened ("Never") from the main Echat settings.
  const autoLockSeconds = [-1, 0, 60, 300, 900, 3600].includes(Number(body.autoLockSeconds)) ? Number(body.autoLockSeconds) : (current?.autoLockSeconds ?? 60);
  const fingerprint = typeof body.fingerprint === 'boolean' ? body.fingerprint : Boolean(current?.fingerprint);
  // App Lock on / off (Echat Chat): with the PIN alone, or also fingerprint / face. Not sent = unchanged.
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : current?.enabled;
  saveSecurity(user.id, { ...security, appLock: { pinSalt, pinHash, fingerprint, autoLockSeconds, updatedAt: Date.now(), ...(typeof enabled === 'boolean' ? { enabled } : {}) } });
  syncLivePin(user.id);
  res.json(securityView(db.getUserById(user.id)!, req));
});

/** Private copy of the PIN check for Go Live on Vercel (Firestore appLocks/{uid}, closed to every phone). */
function syncLivePin(userId: string) {
  const user = db.getUserById(userId);
  if (!user || !firestore) return;
  const uid = (user as User & { firebaseUid?: string }).firebaseUid || user.id;
  const lock = user.security?.appLock;
  const ref = firestore.collection('appLocks').doc(uid);
  void (lock ? ref.set({ pinSalt: lock.pinSalt, pinHash: lock.pinHash, pinForLive: Boolean(user.security?.advanced?.pinForMoney), updatedAt: Date.now() }, { merge: true }) : ref.delete())
    .catch(error => console.warn('[Security] Could not save the Go Live PIN check:', error instanceof Error ? error.message : error));
}

// ----- Advanced Security -----
const pinTries = new Map<string, number[]>();
/** Check the App Lock PIN typed on the phone (sent over HTTPS, hashed here like on the phone). 5 wrong = wait 15 min. */
async function checkPin(user: User, pin: unknown): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const lock = user.security?.appLock;
  if (!lock) return { status: 400, body: { error: 'Create your Echat PIN first (Security & Privacy > PIN).' } };
  const recent = (pinTries.get(user.id) || []).filter(at => Date.now() - at < 15 * 60_000);
  if (recent.length >= 5) return { status: 429, body: { error: 'Too many wrong PINs. Wait 15 minutes and try again.', code: 'pin-required' } };
  const typed = typeof pin === 'string' && /^\d{4}$/.test(pin) ? pin : '';
  if (!typed) return { status: 403, body: { error: 'Enter your Echat PIN to continue.', code: 'pin-required' } };
  if (await pinHashOf(typed, lock.pinSalt) !== lock.pinHash) { pinTries.set(user.id, [...recent, Date.now()]); return { status: 403, body: { error: 'That PIN is not right.', code: 'pin-required', wrong: true } }; }
  pinTries.delete(user.id);
  return null;
}
/** PIN for Live & Payments: when it is on, Go Live and every payment need the PIN (header x-app-pin). */
async function moneyPinProblem(req: Request, user: User) {
  if (!user.security?.advanced?.pinForMoney || !user.security.appLock) return null;
  return checkPin(user, req.get('x-app-pin'));
}

app.patch('/api/security/advanced', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const security = user.security || {};
  const advanced: AdvancedSecurity = { ...(security.advanced || {}) };
  const setting = String(req.body?.setting || '');
  const value = req.body?.value;
  const onOff = typeof value === 'boolean' ? value : null;
  if (setting === 'defaultTimer') {
    if (!DISAPPEARING_CHOICES.includes(Number(value))) return res.status(400).json({ error: 'Choose Off, 24 hours, 7 days or 90 days.' });
    advanced.defaultTimer = Number(value);
  } else if (setting === 'screenshotBlock' || setting === 'chatScreenshotBlock' || setting === 'viewOnce') {
    if (onOff === null) return res.status(400).json({ error: 'Choose On or Off.' });
    advanced[setting] = onOff;
  } else if (setting === 'loginLockdown') {
    if (onOff === null) return res.status(400).json({ error: 'Choose On or Off.' });
    if (onOff && !(realEmail(user.email) && emailConfigured())) return res.status(400).json({ error: 'Add an email address to your account first: the lockdown code is sent there.' });
    advanced.loginLockdown = onOff;
  } else if (setting === 'pinForMoney') {
    if (onOff === null) return res.status(400).json({ error: 'Choose On or Off.' });
    if (!security.appLock) return res.status(400).json({ error: 'Create your Echat PIN first (Security & Privacy > PIN).' });
    if (!onOff || advanced.pinForMoney) { const problem = await checkPin(user, req.body?.pin); if (problem) return res.status(problem.status).json(problem.body); }
    advanced.pinForMoney = onOff;
  } else if (setting === 'lockChat' || setting === 'unlockChat') {
    const partnerId = typeof value === 'string' ? value : '';
    if (!partnerId || partnerId === user.id || !db.getUserById(partnerId)) return res.status(404).json({ error: 'Chat not found.' });
    if (!security.appLock) return res.status(400).json({ error: 'Create your Echat PIN first (Security & Privacy > PIN). Locked chats open with it.' });
    const current = advanced.lockedChats || [];
    if (setting === 'unlockChat') { const problem = await checkPin(user, req.body?.pin); if (problem) return res.status(problem.status).json(problem.body); }
    advanced.lockedChats = setting === 'lockChat' ? Array.from(new Set([...current, partnerId])).slice(0, 200) : current.filter(id => id !== partnerId);
  } else return res.status(400).json({ error: 'Unknown setting.' });
  saveSecurity(user.id, { ...security, advanced });
  if (setting === 'pinForMoney') syncLivePin(user.id);
  const fresh = db.getUserById(user.id)!;
  socketManager.sendToUser(user.id, { type: 'advanced_security', advanced: advancedView(fresh) }); // other phones / tabs
  res.json(securityView(fresh, req));
});

// Locked Chats list (names + photos), shown after the PIN / fingerprint.
app.get('/api/security/locked-chats', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const people = (user.security?.advanced?.lockedChats || []).map(id => db.getUserById(id)).filter((item): item is User => Boolean(item)).map(item => ({ id: item.id, name: item.name, avatar: realAvatar(item.avatar) }));
  res.json({ chats: people });
});

// Check the PIN (opening Locked Chats, before Go Live / paying when the phone wants to confirm first).
app.post('/api/security/pin/check', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const problem = await checkPin(user, req.body?.pin);
  if (problem) return res.status(problem.status).json(problem.body);
  res.json({ ok: true });
});

// Suspicious Login Lockdown: the login page reports a wrong password (Firebase checks passwords on the phone).
// 3 wrong passwords within an hour from a device that is not logged in to the account = lockdown.
const failedLoginLimit = new Map<string, number[]>();
app.post('/api/security/login-failed', (req: Request, res: Response) => {
  const ip = req.ip || '';
  const recent = (failedLoginLimit.get(ip) || []).filter(at => Date.now() - at < 15 * 60_000);
  if (recent.length >= 30) return res.status(429).json({ ok: false });
  failedLoginLimit.set(ip, [...recent, Date.now()]);
  const email = String(req.body?.email || '').toLowerCase().trim().slice(0, 200);
  const user = email ? db.getUserByEmail(email) : undefined;
  const device = currentDevice(req);
  res.json({ ok: true }); // the same answer for every email: nobody learns who has an account
  if (!user || !device || !user.security?.advanced?.loginLockdown || !realEmail(user.email) || !emailConfigured()) return;
  const security = user.security;
  const known = security.sessions?.[device];
  if (known && !known.revokedAt) return; // a device already logged in typed a wrong password: not a stranger
  if (lockdownActive(security)) return;
  const now = Date.now();
  const failed = { ...(security.failedLogins || {}) };
  for (const [id, item] of Object.entries(failed)) if (now - item.first > 3600_000) delete failed[id];
  const info = requestInfo(req.headers as Record<string, string>, ip);
  const entry = failed[device] || { count: 0, first: now, name: info.name };
  entry.count += 1;
  failed[device] = entry;
  if (entry.count < 3) { saveSecurity(user.id, { ...security, failedLogins: failed }); return; }
  delete failed[device];
  saveSecurity(user.id, { ...security, failedLogins: failed, lockdown: { at: now, device } });
  const session = { id: device, ...info, createdAt: now, lastSeen: now };
  sendLoginAlert(db.getUserById(user.id)!, session, '3 wrong passwords from a new device. Your account is locked for new devices for 24 hours (they need a code we email you)', true);
});

// The owner ends a lockdown early (from a device that is already logged in).
app.post('/api/security/lockdown/end', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  saveSecurity(user.id, { ...(user.security || {}), lockdown: undefined });
  res.json(securityView(db.getUserById(user.id)!, req));
});

// ----- The account's email: status, add / verify / change, daily reminder -----
// Under /api/security so the login checks run first (logged-out devices and the 2-step screen are refused).
const maskEmail = (email: string) => email.replace(/^(.)[^@]*(@.*)$/, '$1***$2');
function emailAudit(user: User, action: string, email = '', extra = '') {
  db.addAuditLog({ actorId: user.id, actorName: user.name, action: `email.${action}`, targetType: 'user', targetId: user.id, details: [email && maskEmail(email), extra].filter(Boolean).join(' · ') });
}
const authUidOf = async (req: Request, user: User) => await firebaseUidOf(req) || user.firebaseUid || user.id;
/** The developer / owner address is tied to admin rights: it is never added or removed from here. */
const isOwnerAddress = (email: string) => Boolean(email) && (email === ADMIN_EMAIL || email === SUPER_ADMIN_EMAIL);
async function emailView(user: User, uid: string) {
  const state = await accountEmail(uid);
  return {
    ...state,
    pending: await pendingAccountEmail(uid).catch(() => ''),
    canChange: !state.google && !isOwnerAddress(state.email),
    sendingAvailable: verificationStatus().ready,
    twoStep: twoFactorOn(user.security)
  };
}
const emailFail = (res: Response, error: unknown, user: User) => {
  if (error instanceof VerificationError) {
    if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
    return res.status(error.status).json({ error: error.message, code: error.code, ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) });
  }
  console.error('[verification] account email failed for', user.id, error instanceof Error ? error.message : error);
  return res.status(503).json({ error: 'Email verification is not available right now. Please try again.', code: 'unavailable-now' });
};

app.get('/api/security/email', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  try { res.setHeader('Cache-Control', 'no-store'); res.json(await emailView(user, await authUidOf(req, user))); }
  catch (error) { emailFail(res, error, user); }
});

app.post('/api/security/email/send', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const email = normalizeEmail(req.body?.email);
  try {
    const uid = await authUidOf(req, user);
    const current = await accountEmail(uid);
    if (email !== current.email) {
      if (current.google) return res.status(403).json({ error: 'This account signs in with Google, so its email is managed by Google.', code: 'google-managed' });
      if (isOwnerAddress(email) || isOwnerAddress(current.email)) return res.status(403).json({ error: 'This email can\'t be changed here.', code: 'protected-email' });
      // A new address can take over the account's login: confirm it is really this person.
      if (!await hasRecentLogin(req, user)) return res.status(403).json({ error: 'Please confirm it\'s you to change your email.', code: 'reauth-required' });
      if (twoFactorOn(user.security)) {
        const checked = verifySecondFactor(user.id, user.security!, String(req.body?.twoFactorCode || ''));
        if (!checked) return res.status(403).json({ error: req.body?.twoFactorCode ? 'That two-factor code is not right.' : 'Enter your two-factor code to change your email.', code: 'two-factor-needed' });
        saveSecurity(user.id, checked);
      }
    }
    emailAudit(user, 'verification_requested', email);
    await sendAccountEmailCode(uid, email, req.ip || '', address => Boolean(db.getUserByEmail(address) && db.getUserByEmail(address)!.id !== user.id));
    emailAudit(user, 'code_sent', email);
    res.json({ sent: true, email, ...RESPONSE_TIMING });
  } catch (error) {
    if (error instanceof VerificationError && error.status === 429) emailAudit(user, 'too_many_attempts', email, error.code);
    else if (error instanceof VerificationError && error.code === 'email-failed') emailAudit(user, 'send_failed', email);
    emailFail(res, error, user);
  }
});

app.post('/api/security/email/confirm', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  try {
    const uid = await authUidOf(req, user);
    const result = await confirmAccountEmail(uid, req.body?.code);
    db.updateUser(user.id, { email: result.email, ...(user.id !== uid && !user.firebaseUid ? { firebaseUid: uid } : {}) });
    emailAudit(user, 'verified', result.email);
    if (result.changed && result.previous) {
      emailAudit(user, 'changed', result.email, `was ${maskEmail(result.previous)}`);
      // Tell the old inbox: if this wasn't them, they need to know now.
      if (result.previousVerified) void sendPlainEmail(result.previous, 'Your Echat email was changed',
        `The email on your Echat account was changed to ${maskEmail(result.email)}.\n\nIf this wasn't you, contact the Echat team at once.\n\nFrom Eworld (LEK GOD)`,
        `<p>The email on your Echat account was changed to <b>${maskEmail(result.email)}</b>.</p><p>If this wasn't you, contact the Echat team at once.</p><p style="color:#65676B">From Eworld (LEK GOD)</p>`).catch(() => {});
      const note = db.addNotification({ userId: user.id, actorId: user.id, type: 'announcement', message: `Your Echat email is now ${maskEmail(result.email)}. Not you? Change your password and contact Echat.`, link: '/settings?tab=profile', read: false });
      socketManager.sendToUser(user.id, { type: 'new_notification', notification: populateNotification(note) });
    }
    res.json({ ...await emailView(db.getUserById(user.id)!, uid), keepSignedInToken: result.changed ? await keepSignedInToken(uid) : '' });
  } catch (error) {
    if (error instanceof VerificationError) emailAudit(user, error.code === 'locked' ? 'too_many_attempts' : 'verification_failed', '', error.code);
    emailFail(res, error, user);
  }
});

// "Verify your email" reminder: answers yes at most once per calendar day (UTC = Sierra Leone time), saved
// on the account, so logging out and in again, another phone or a server restart don't bring it back.
app.post('/api/security/email/reminder', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  try {
    const state = await accountEmail(await authUidOf(req, user));
    const today = new Date().toISOString().slice(0, 10);
    const fresh = db.getUserById(user.id)!;
    if (state.status === 'verified' || fresh.security?.emailReminderDay === today) return res.json({ show: false, status: state.status });
    saveSecurity(user.id, { ...(fresh.security || {}), emailReminderDay: today });
    res.json({ show: true, status: state.status, email: state.email });
  } catch (error) { emailFail(res, error, user); }
});

// Log out one device ('current' = this one), or every other device.
function revokeDevices(user: User, ids: string[], req: Request, kind: 'logout-device' | 'logout-others') {
  const security = user.security || {};
  const sessions = { ...(security.sessions || {}) };
  const now = Date.now();
  const loginTimes: number[] = [];
  for (const id of ids) if (sessions[id]) {
    if (sessions[id].authTime) loginTimes.push(sessions[id].authTime!);
    sessions[id] = { ...sessions[id], revokedAt: now, twoFactorOkAt: undefined };
  }
  // That device's login is refused everywhere from now on (a new login or a new link on it works again).
  // Never the login of the device doing this (two logins in the same second would otherwise look alike).
  const mine = sessions[currentDevice(req)]?.authTime;
  const revokedAuthTimes = [...new Set([...loginTimes.filter(time => time !== mine), ...(security.revokedAuthTimes || [])])].slice(0, 100);
  saveSecurity(user.id, addHistory({ ...security, sessions, revokedAuthTimes }, historyEvent(req, kind)));
  for (const id of ids) socketManager.sendToUser(user.id, { type: 'session_revoked', deviceId: id });
  // And its live connections close now (it stops getting messages at once).
  for (const id of ids) socketManager.closeDevice(user.id, id, sessions[id]?.authTime);
}
app.post('/api/security/sessions/logout-others', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  const device = currentDevice(req);
  const others = Object.values(user.security?.sessions || {}).filter(item => item.id !== device && !item.revokedAt).map(item => item.id);
  revokeDevices(user, others, req, 'logout-others');
  res.json({ ...securityView(db.getUserById(user.id)!, req), loggedOut: others.length });
});
app.post('/api/security/sessions/:deviceId/logout', async (req: Request, res: Response) => {
  const user = await securityUser(req, res); if (!user) return;
  const id = req.params.deviceId === 'current' ? currentDevice(req) : validDeviceId(req.params.deviceId);
  if (!id || !user.security?.sessions?.[id]) return res.status(404).json({ error: 'That device was not found.' });
  revokeDevices(user, [id], req, 'logout-device');
  res.json(securityView(db.getUserById(user.id)!, req));
});

// The app changed the password with Firebase (old password checked there): history, alert, other devices out.
app.post('/api/security/password-changed', async (req: Request, res: Response) => {
  const user = await securityUser(req, res, { recentLogin: true }); if (!user) return;
  let security = addHistory(user.security || {}, historyEvent(req, 'password-changed'));
  saveSecurity(user.id, security);
  const device = currentDevice(req);
  { // a new password always logs every other device out
    const others = Object.values(security.sessions || {}).filter(item => item.id !== device && !item.revokedAt).map(item => item.id);
    revokeDevices(db.getUserById(user.id)!, others, req, 'logout-others');
    security = db.getUserById(user.id)!.security || security;
  }
  const session = security.sessions?.[device] || { id: device, ...requestInfo(req.headers as Record<string, string>, req.ip || ''), createdAt: Date.now(), lastSeen: Date.now() };
  sendLoginAlert(db.getUserById(user.id)!, session, 'Your password was changed');
  res.json(securityView(db.getUserById(user.id)!, req));
});

app.get('/api/conversations', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  res.json(db.getConversationPartners(authUser.id));
});

app.get('/api/messages/:partnerId', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

  const messages = db.getConversation(authUser.id, req.params.partnerId);
  res.json(messages);
});

/**
 * The desktop chat window names each message once (clientId): sending it again (a lost answer, a retry)
 * returns the message already saved instead of a second copy. Remembered for 30 minutes, in memory only.
 */
const recentMessageSends = new Map<string, { message: unknown; at: number }>();
setInterval(() => { const old = Date.now() - 30 * 60_000; for (const [key, value] of recentMessageSends) if (value.at < old) recentMessageSends.delete(key); }, 5 * 60_000).unref?.();

app.post('/api/messages', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const sendKey = typeof req.body?.clientId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(req.body.clientId) ? `${authUser.id}:${req.body.clientId}` : '';
  const sentBefore = sendKey ? recentMessageSends.get(sendKey) : undefined;
  if (sentBefore) return res.json(sentBefore.message);

  const { receiverId, text, mediaUrl, mediaType, audioDuration } = req.body;
  const inputAttachments = Array.isArray(req.body.attachments) ? req.body.attachments : [];
  if (inputAttachments.length > 10) return res.status(400).json({ error: 'Attach up to 10 files per message' });
  const attachments = inputAttachments.filter((file: any) => file && typeof file.url === 'string' && (/^https:\/\//i.test(file.url) || file.url.startsWith('/uploads/')) && typeof file.name === 'string' && typeof file.mimeType === 'string' && Number.isFinite(file.size) && file.size >= 0).slice(0, 10);
  if (!receiverId || (!text && !mediaUrl && attachments.length === 0)) {
    return res.status(400).json({ error: 'Recipient and message content required' });
  }
  // Story likes, reactions and replies stay on the Story, never in chat (older app versions sent them here).
  if (isStoryReactionText(text)) return res.status(400).json({ error: 'Story replies stay on the Story.' });
  if (db.isBlockedBetween(authUser.id, String(receiverId))) return res.status(403).json({ error: 'You can\'t message this person.', code: 'blocked' });

  const receiver = db.getUserById(receiverId);
  if (!receiver) return res.status(404).json({ error: 'Recipient not found' });
  if (db.isBlockedBetween(authUser.id, receiverId)) {
    return res.status(403).json({ error: 'You cannot message this person.' });
  }
  const status = receiver.isOnline ? 'delivered' : 'sent';

  const message = db.addMessage({
    senderId: authUser.id,
    receiverId,
    text,
    mediaUrl,
    mediaType,
    audioDuration,
    attachments,
    ...(req.body.v2_market_order && typeof req.body.v2_market_order === 'object' ? { v2_market_order: req.body.v2_market_order } : {}),
    status
  });

  // Real-time dispatch via WebSocket
  socketManager.sendToUser(receiverId, {
    type: 'new_message',
    message
  });

  socketManager.sendToUser(authUser.id, {
    type: 'message_sent',
    message
  });

  // Bell notification for the recipient (one rolling entry per sender), pushed live
  const what = messagePreview({ text, mediaType, mediaUrl, attachments });
  const notif = db.upsertMessageNotification(receiverId, authUser.id, `${authUser.name}: ${what}`);
  socketManager.sendToUser(receiverId, { type: 'new_notification', notification: populateNotification(notif) });
  // Push to the phone too (works with Echat closed). One notification per chat: newer ones replace it.
  pushTo([receiverId], { kind: 'message', title: authUser.name, body: what, url: `/messages?chat=${encodeURIComponent(authUser.id)}`, tag: `chat-${authUser.id}`, icon: pushIcon(authUser.avatar) });

  if (sendKey) recentMessageSends.set(sendKey, { message, at: Date.now() });
  res.json(message);
});

app.delete('/api/messages/:id', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  if (!db.deleteMessageForUser(req.params.id, authUser.id)) return res.status(404).json({ error: 'Message not found' });
  socketManager.sendToUser(authUser.id, { type: 'message_deleted', messageId: req.params.id, userId: authUser.id });
  res.json({ success: true, messageId: req.params.id });
});

app.put('/api/messages/:id', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 4000) return res.status(400).json({ error: 'Message text must be 1 to 4000 characters' });
  const current = db.getConversationPartners(authUser.id).flatMap(partnerId => db.getConversation(authUser.id, partnerId)).find(message => message.id === req.params.id);
  if (!current || current.senderId !== authUser.id) return res.status(404).json({ error: 'Message not found' });
  if (!current.text || current.mediaUrl || current.mediaType || current.attachments?.length) return res.status(400).json({ error: 'Only text messages can be edited' });
  if (Date.now() - current.createdAt > 15 * 60 * 1000) return res.status(403).json({ error: 'Messages can only be edited within 15 minutes' });
  const updated = db.editMessage(current.id, authUser.id, text);
  if (!updated) return res.status(403).json({ error: 'This message can no longer be edited' });
  const visibleMessage = { ...updated };
  delete visibleMessage.editHistory;
  socketManager.sendToUser(updated.senderId, { type: 'message_updated', event: 'message-edited', message: visibleMessage });
  socketManager.sendToUser(updated.receiverId, { type: 'message_updated', event: 'message-edited', message: visibleMessage });
  res.json(visibleMessage);
});

app.post('/api/messages/seen', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

  const { partnerId } = req.body;
  db.markConversationSeen(authUser.id, partnerId);
  void db.markDirectMessagesRead(String(partnerId), authUser.id, Date.now()).catch(() => {});
  db.markMessageNotificationsRead(authUser.id, partnerId);

  if (db.receiptsShared(authUser.id, String(partnerId))) socketManager.sendToUser(partnerId, {
    type: 'messages_seen',
    viewerId: authUser.id
  });

  res.json({ success: true });
});

// ----------------- NOTIFICATIONS ROUTES -----------------
function birthdayParts(dob: string, year: number) {
  const [month, day] = dob.slice(5).split('-').map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month === 2 && day === 29 && !leapYear ? { month: 2, day: 28 } : { month, day };
}

function birthdayDayDistance(dob: string, today: Date) {
  const year = today.getUTCFullYear();
  const todayUtc = Date.UTC(year, today.getUTCMonth(), today.getUTCDate());
  let { month, day } = birthdayParts(dob, year);
  let target = Date.UTC(year, month - 1, day);
  if (target < todayUtc) {
    ({ month, day } = birthdayParts(dob, year + 1));
    target = Date.UTC(year + 1, month - 1, day);
  }
  return Math.round((target - todayUtc) / 86_400_000);
}

function runBirthdayReminders() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Freetown', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const value = (key: string) => parts.find(part => part.type === key)?.value || '';
  if (value('hour') !== '00' || value('minute') !== '01') return;
  const dayKey = `${value('year')}-${value('month')}-${value('day')}`;
  if (lastBirthdayReminderRun === dayKey) return;
  lastBirthdayReminderRun = dayKey;
  const today = new Date(`${dayKey}T00:00:00Z`);
  const year = today.getUTCFullYear();
  for (const birthdayUser of db.getUsers()) {
    if (!birthdayUser.dob || birthdayUser.dobVisibility === 'only_me') continue;
    const days = birthdayDayDistance(birthdayUser.dob, today);
    if (days !== 0 && days !== 1) continue;
    for (const friendId of birthdayUser.friends) {
      const friend = db.getUserById(friendId);
      if (!friend || !friend.friends.includes(birthdayUser.id) || friend.birthdayReminderEnabled === false) continue;
      const type = days === 0 ? 'birthday_today' : 'birthday_reminder';
      const targetId = `birthday:${birthdayUser.id}:${year}:${type}`;
      if (db.getNotifications(friend.id).some(item => item.actorId === birthdayUser.id && item.targetId === targetId)) continue;
      const message = days === 0 ? `Today is ${birthdayUser.name}'s birthday! Wish them a Happy Birthday 🎂` : `Tomorrow is ${birthdayUser.name}'s birthday! Send them a birthday wish.`;
      const notification = db.addNotification({ userId: friend.id, actorId: birthdayUser.id, type, targetId, message, read: false });
      socketManager.sendToUser(friend.id, { type: 'new_notification', notification: { ...notification, actor: db.sanitizeUser(birthdayUser, friend.id) } });
    }
  }
}

let lastBirthdayReminderRun = '';
setInterval(runBirthdayReminders, 60_000).unref();

app.get('/api/birthdays', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const today = new Date();
  const friends = authUser.friends.flatMap(friendId => {
    const friend = db.getUserById(friendId);
    if (!friend || !friend.friends.includes(authUser.id) || !friend.dob || friend.dobVisibility === 'only_me') return [];
    const days = birthdayDayDistance(friend.dob, today);
    if (days < 0 || days > 7) return [];
    const canShowAge = friend.dobVisibility !== 'month_day_only';
    const birthYear = Number(friend.dob.slice(0, 4));
    const birthday = birthdayParts(friend.dob, today.getUTCFullYear());
    const turns = canShowAge ? today.getUTCFullYear() - birthYear + (days > 300 ? 1 : 0) : undefined;
    return [{ user: db.sanitizeUser(friend, authUser.id), daysUntil: days, ...(turns !== undefined && { turns }), monthDay: `${String(birthday.month).padStart(2, '0')}-${String(birthday.day).padStart(2, '0')}` }];
  }).sort((a, b) => a.daysUntil - b.daysUntil);
  res.json(friends);
});

app.get('/api/notifications', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.json([]);

  // Using Echat as a Page: only that Page's notifications (its follows, likes, comments, approvals).
  const actingPageId = String(req.get('x-page-id') || '');
  const acting = actingPageId ? db.getPageById(actingPageId) : null;
  const forPage = acting && canPostAsPage(acting, authUser) ? acting : null;
  const pageLinkPart = forPage ? `page=${encodeURIComponent(forPage.id)}` : '';
  const notifs = db.getNotifications(authUser.id).filter(n => !forPage || (n.type === 'page_follow' && n.targetId === forPage.id) || Boolean(n.link && n.link.includes(pageLinkPart))).map(n => {
    const actor = db.getUserById(n.actorId);
    return {
      ...n,
      message: cleanNotificationText(n.message), // older ones may contain voice/photo base64
      actor: actor ? db.sanitizeUser(actor) : null
    };
  });
  res.json(notifs);
});

app.post('/api/notifications/read', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.json({ success: true });

  // Tapped one notification: only that one becomes read.
  if (Array.isArray(req.body?.ids)) {
    db.markNotificationsReadByIds(authUser.id, req.body.ids.filter((id: unknown): id is string => typeof id === 'string').slice(0, 100));
    return res.json({ success: true });
  }
  // Message notifications are cleared when the chat is opened, so the bell can skip them.
  const except = req.body?.exceptMessages === true ? ['message'] : [];
  // Opened the list: the badge clears, but untapped ones stay highlighted as new (Facebook style).
  if (req.body?.seenOnly === true) db.markNotificationsSeen(authUser.id, except);
  else db.markNotificationsRead(authUser.id, except);
  res.json({ success: true });
});

/**
 * Likes / comments that live in Firestore (Marketplace items, profile pictures) report here so the owner
 * gets a notification. The server checks in Firestore that the like or comment really exists.
 */
const notifyRate = new Map<string, number[]>();

/** #hashtag page: every post you may see whose text has this hashtag, newest first. */
app.get('/api/hashtags/:tag', (req: Request, res: Response) => {
  const tag = String(req.params.tag || '').replace(/^#/, '').trim();
  if (!/^[\p{L}\p{N}_]{1,40}$/u.test(tag)) return res.status(400).json({ error: 'Choose a hashtag.' });
  const viewer = getAuthUser(req);
  const posts = db.getPosts(viewer?.id)
    .filter(post => hasHashtag(post.content, tag))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 100)
    .map(post => populatePost(post));
  res.json({ tag: tag.toLowerCase(), posts });
});

/**
 * @mentions (and tagged friends) in Reels and Stories, which live in Firestore. The server reads the
 * reel / story / comment itself, checks you wrote it, and only tells people named in it who may see it.
 */
app.post('/api/notifications/mention', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const kind = String(req.body?.kind || '');
  const targetId = String(req.body?.targetId || '');
  if (!['reel', 'reel_comment', 'story', 'story_comment'].includes(kind) || !/^[\w-]{1,200}$/.test(targetId)) return res.status(400).json({ error: 'Invalid notification.' });
  if (!firestore) return res.json({ success: false });
  const recent = (notifyRate.get(authUser.id) || []).filter(at => Date.now() - at < 60_000);
  if (recent.length >= 30) return res.status(429).json({ error: 'Too many actions. Slow down a little.' });
  notifyRate.set(authUser.id, [...recent, Date.now()]);
  try {
    const actorUid = (await verifyIdTokenCached(String(req.get('x-firebase-id-token')))).uid;
    const store = firestore;
    const read = async (collection: string, id: string) => { const snap = await store.collection(collection).doc(id).get(); return snap.exists ? snap.data() || {} : null; };
    let text = '';
    let owner = '';
    let parent: Record<string, unknown> | null = null;
    let parentId = '';
    let tagged: string[] = [];
    if (kind === 'reel' || kind === 'story') {
      parent = await read(kind === 'reel' ? 'reels' : 'stories', targetId);
      parentId = targetId;
      text = String(parent?.caption || '');
      owner = String(kind === 'reel' ? parent?.creatorId || '' : parent?.userId || '');
      if (kind === 'reel' && Array.isArray(parent?.taggedUserIds)) tagged = (parent!.taggedUserIds as unknown[]).filter((id): id is string => typeof id === 'string').slice(0, 20);
    } else {
      const comment = await read(kind === 'reel_comment' ? 'reelComments' : 'storyComments', targetId);
      text = String(comment?.text || '');
      owner = String(comment?.authorId || comment?.userId || '');
      parentId = String(kind === 'reel_comment' ? comment?.reelId || '' : comment?.storyId || '');
      parent = parentId ? await read(kind === 'reel_comment' ? 'reels' : 'stories', parentId) : null;
    }
    if (!parent || !owner || (owner !== actorUid && owner !== authUser.id)) return res.json({ success: false });
    const viewers = Array.isArray(parent.allowedViewers) ? parent.allowedViewers as string[] : [];
    const canSee = (user: User) => (kind.startsWith('reel') && parent!.audience === 'public') || viewers.includes(user.id) || Boolean(user.firebaseUid && viewers.includes(user.firebaseUid));
    const isReel = kind.startsWith('reel');
    const link = isReel ? `/reels?r=${encodeURIComponent(parentId)}` : `/home?story=${encodeURIComponent(parentId)}`;
    const place = kind.endsWith('comment') ? 'a comment' : isReel ? 'a reel' : 'a story';
    const people = findMentions(text, req.body?.userIds, authUser).map(person => db.getUserById(person.id)).filter((user): user is User => Boolean(user));
    for (const id of tagged) {
      const user = db.getUserById(id) || db.getUserByFirebaseUid(id);
      if (user && authUser.friends.includes(user.id) && !db.isBlockedBetween(authUser.id, user.id) && !people.some(person => person.id === user.id)) people.push(user);
    }
    notifyMentions(authUser, people.filter(canSee), `${authUser.name} tagged you in ${place}`, isReel ? parentId : `story_${parentId}`, link);
    res.json({ success: true });
  } catch (error) {
    console.warn('[Notify] Could not send mention notifications:', error instanceof Error ? error.message : error);
    res.status(503).json({ error: 'Could not send the notification.' });
  }
});
// ---------------- Marketplace listings ----------------
// Listings live in Firestore (everyone can read them in the app). Saving goes through the server so every
// signed-in member can sell (older accounts' app id differs from their Firebase id, which the browser
// rules can't match). The server checks the member, the fields and that only the seller changes a listing.
const LISTINGS_COLLECTION = 'echat_v2_market_listings';
const MARKET_CATEGORIES = ['Vehicles', 'Property for Rent', 'Phones', 'Electronics', 'Fashion', 'Home & Garden', 'Furniture', 'Homes', 'Jobs', 'Free Stuff', 'Other'];
const MARKET_CONDITIONS = ['New', 'Used - Like New', 'Used - Good', 'Used - Fair'];
const MARKET_MAX_PHOTOS = 10;
const listingRate = new Map<string, number[]>();
const listingViews = new Map<string, number>();
// One server-side copy of all listings (server/marketListings.ts): phones read this, not Firestore. Started below.
let marketMirror: MarketListingsMirror | null = null;
const safeMediaUrl = (url: unknown) => typeof url === 'string' && url.length <= 1200 && (/^https:\/\//i.test(url) || url.startsWith('/uploads/'));
function cleanListingFields(body: Record<string, unknown>, partial: boolean): { fields: Record<string, unknown>; error?: string } {
  const fields: Record<string, unknown> = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  if (!partial || has('title')) { const title = String(body.title ?? '').trim().slice(0, 100); if (title.length < 3) return { fields, error: 'Add a title (at least 3 characters).' }; fields.title = title; }
  if (!partial || has('price')) { const price = Math.round(Number(body.price)); if (!Number.isFinite(price) || price < 0 || price > 10_000_000_000) return { fields, error: 'Enter a valid price (0 for free).' }; fields.price = price; }
  if (!partial || has('category')) fields.category = MARKET_CATEGORIES.includes(String(body.category)) ? String(body.category) : 'Other';
  if (!partial || has('condition')) fields.condition = MARKET_CONDITIONS.includes(String(body.condition)) ? String(body.condition) : 'Used - Good';
  if (!partial || has('description')) fields.description = String(body.description ?? '').trim().slice(0, 3000);
  if (!partial || has('location')) { const location = String(body.location ?? '').trim().slice(0, 80); if (!location) return { fields, error: 'Choose a location.' }; fields.location = location; }
  if (!partial || has('photos')) {
    const photos = (Array.isArray(body.photos) ? body.photos : []).filter(safeMediaUrl).slice(0, MARKET_MAX_PHOTOS) as string[];
    if (!photos.length) return { fields, error: 'Add at least one photo.' };
    fields.photos = photos;
  }
  if (has('hideFromFriends')) fields.hideFromFriends = body.hideFromFriends === true;
  if (has('whatsappEnabled')) fields.whatsappEnabled = body.whatsappEnabled === true;
  if (has('whatsappDisplay')) fields.whatsappDisplay = body.whatsappDisplay === true;
  return { fields };
}
async function ownListing(req: Request, res: Response): Promise<{ ref: FirebaseFirestore.DocumentReference; data: FirebaseFirestore.DocumentData; user: User } | null> {
  const authUser = getAuthUser(req);
  if (!authUser) { res.status(401).json({ error: 'Please log in again.' }); return null; }
  if (!firestore) { res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' }); return null; }
  const id = String(req.params.id || '');
  if (!/^[\w-]{1,128}$/.test(id)) { res.status(404).json({ error: 'This listing was not found.' }); return null; }
  const ref = firestore.collection(LISTINGS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) { res.status(404).json({ error: 'This listing was not found.' }); return null; }
  const data = snap.data() || {};
  const mine = data.sellerId === authUser.id || (authUser.firebaseUid && data.sellerId === authUser.firebaseUid);
  if (!mine && !(req.method === 'DELETE' && ['admin', 'developer', 'super_admin'].includes(String(authUser.role || '')))) { res.status(403).json({ error: 'Only the seller can change this listing.' }); return null; }
  return { ref, data, user: authUser };
}

app.post('/api/market/listings', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (authUser.isBlocked) return res.status(403).json({ error: 'Your account cannot sell right now.' });
  if (!firestore) return res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' });
  const recent = (listingRate.get(authUser.id) || []).filter(at => Date.now() - at < 24 * 3600_000);
  if (recent.length >= 30) return res.status(429).json({ error: 'You have listed a lot today. Please try again tomorrow.' });
  const { fields, error } = cleanListingFields((req.body || {}) as Record<string, unknown>, false);
  if (error) return res.status(400).json({ error });
  const now = Date.now();
  const listing = {
    ...fields,
    currency: 'SLL',
    sellerId: authUser.id,
    sellerName: String(authUser.name || 'Echat member').slice(0, 80),
    sellerAvatar: (() => { const photo = sharedAvatar(authUser); return /^https:\/\//i.test(photo) && photo.length <= 900 ? photo : ''; })(),
    sellerVerified: Boolean(authUser.isVerified),
    sellerJoinedAt: authUser.createdAt || now,
    whatsappEnabled: req.body?.whatsappEnabled === true,
    whatsappDisplay: req.body?.whatsappDisplay === true,
    hideFromFriends: req.body?.hideFromFriends === true,
    status: 'active',
    views: 0,
    createdAt: now
  };
  // The app names each new listing once (clientId): publishing it again (a lost answer, a retry) finds
  // the one already saved instead of making a second listing.
  const clientId = typeof req.body?.clientId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(req.body.clientId) ? req.body.clientId : '';
  try {
    if (clientId) {
      const ref = firestore.collection(LISTINGS_COLLECTION).doc(`l_${crypto.createHash('sha256').update(`${authUser.id}:${clientId}`).digest('hex').slice(0, 28)}`);
      try { await ref.create(listing); }
      catch (err) {
        if ((err as { code?: number })?.code !== 6) throw err; // 6 = already exists
        const existing = await ref.get();
        if (existing.exists && existing.data()?.sellerId === authUser.id) return res.status(200).json({ id: ref.id, ...existing.data() });
        throw err;
      }
      listingRate.set(authUser.id, [...recent, now]);
      marketMirror?.apply(ref.id, listing);
      return res.status(201).json({ id: ref.id, ...listing });
    }
    const saved = await firestore.collection(LISTINGS_COLLECTION).add(listing);
    listingRate.set(authUser.id, [...recent, now]);
    marketMirror?.apply(saved.id, listing);
    res.status(201).json({ id: saved.id, ...listing });
  } catch (err) {
    console.error('[Market] could not save listing:', err instanceof Error ? err.message : err);
    res.status(503).json({ error: 'Could not publish your listing. Please try again.' });
  }
});

app.patch('/api/market/listings/:id', async (req: Request, res: Response) => {
  const own = await ownListing(req, res);
  if (!own) return;
  const { fields, error } = cleanListingFields((req.body || {}) as Record<string, unknown>, true);
  if (error) return res.status(400).json({ error });
  const status = req.body?.status;
  if (status !== undefined) {
    if (!['active', 'sold', 'hidden'].includes(status)) return res.status(400).json({ error: 'Choose Active, Sold or Hidden.' });
    fields.status = status;
    if (status === 'sold') fields.soldAt = Date.now();
  }
  fields.updatedAt = Date.now();
  try { await own.ref.update(fields); marketMirror?.apply(own.ref.id, { ...own.data, ...fields }); res.json({ id: own.ref.id, ...own.data, ...fields }); }
  catch (err) { console.error('[Market] could not update listing:', err instanceof Error ? err.message : err); res.status(503).json({ error: 'Could not save your changes. Please try again.' }); }
});

// Boost = move the listing back to the top of Today's picks (once a day, free).
app.post('/api/market/listings/:id/boost', async (req: Request, res: Response) => {
  const own = await ownListing(req, res);
  if (!own) return;
  if (own.data.status !== 'active') return res.status(400).json({ error: 'Only active listings can be boosted.' });
  const last = Number(own.data.bumpedAt || 0);
  if (Date.now() - last < 24 * 3600_000) return res.status(429).json({ error: 'You can boost this listing again tomorrow.' });
  const bumpedAt = Date.now();
  try { await own.ref.update({ bumpedAt }); marketMirror?.apply(own.ref.id, { ...own.data, bumpedAt }); res.json({ id: own.ref.id, bumpedAt }); }
  catch { res.status(503).json({ error: 'Could not boost right now. Please try again.' }); }
});

app.delete('/api/market/listings/:id', async (req: Request, res: Response) => {
  const own = await ownListing(req, res);
  if (!own) return;
  try { await own.ref.delete(); marketMirror?.apply(own.ref.id, null); res.json({ success: true }); }
  catch { res.status(503).json({ error: 'Could not delete right now. Please try again.' }); }
});

// Listings for Marketplace, Search, the desktop column and the guest page, from the server's copy (no
// Firestore read per phone). Everything except other sellers' hidden listings, newest / boosted first.
app.get('/api/market/feed', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!marketMirror?.ready()) {
    return res.status(503).json({ error: 'Marketplace is loading. Please try again in a moment.', code: firestoreGuard.isPaused() ? 'quota-exhausted' : 'starting' });
  }
  // Only reads the header (never creates an account for an unknown id).
  const viewer = String(req.headers['x-user-id'] || '');
  const known = viewer ? db.getUserById(viewer) : undefined;
  res.json({ listings: marketMirror.list([known?.id || '', known?.firebaseUid || '']), version: marketMirror.version() });
});

// One view per person per listing per day (the seller's own views don't count).
app.post('/api/market/listings/:id/view', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  const id = String(req.params.id || '');
  if (!authUser || !firestore || !/^[\w-]{1,128}$/.test(id)) return res.json({ counted: false });
  const key = `${id}:${authUser.id}`;
  if (Date.now() - (listingViews.get(key) || 0) < 24 * 3600_000) return res.json({ counted: false });
  listingViews.set(key, Date.now());
  if (listingViews.size > 50_000) listingViews.clear();
  try {
    const ref = firestore.collection(LISTINGS_COLLECTION).doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.get('sellerId') === authUser.id) return res.json({ counted: false });
    const { FieldValue } = await import('firebase-admin/firestore');
    await ref.update({ views: FieldValue.increment(1) });
    res.json({ counted: true });
  } catch { res.json({ counted: false }); }
});

app.post('/api/notifications/notify', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req)!;
  const kind = String(req.body?.kind || '');
  const targetId = String(req.body?.targetId || '');
  if (!['market_like', 'photo_like', 'photo_comment'].includes(kind) || !/^[\w-]{1,200}$/.test(targetId)) return res.status(400).json({ error: 'Invalid notification.' });
  if (!firestore) return res.json({ success: false });
  const recent = (notifyRate.get(authUser.id) || []).filter(at => Date.now() - at < 60_000);
  if (recent.length >= 30) return res.status(429).json({ error: 'Too many actions. Slow down a little.' });
  notifyRate.set(authUser.id, [...recent, Date.now()]);
  try {
    const actorUid = (await verifyIdTokenCached(String(req.get('x-firebase-id-token')))).uid;
    let ownerId = '';
    let type: 'market_like' | 'post_reaction' | 'post_comment';
    let message: string;
    let link: string;
    if (kind === 'market_like') {
      const [favorite, listing] = await Promise.all([
        firestore.collection('marketFavorites').doc(`${actorUid}_${targetId}`).get(),
        firestore.collection('echat_v2_market_listings').doc(targetId).get()
      ]);
      if (!favorite.exists || !listing.exists) return res.json({ success: false });
      ownerId = String(listing.get('sellerId') || '');
      type = 'market_like';
      message = `${authUser.name} liked your Marketplace item "${String(listing.get('title') || 'item').slice(0, 60)}"`;
      link = `/marketplace/listing/${encodeURIComponent(targetId)}`;
    } else {
      const post = await firestore.collection('posts').doc(targetId).get();
      if (!post.exists) return res.json({ success: false });
      ownerId = String(post.get('userId') || '');
      link = `/post/${encodeURIComponent(targetId)}`;
      if (kind === 'photo_like') {
        if (!(post.get('likes') || []).includes(actorUid)) return res.json({ success: false });
        type = 'post_reaction';
        message = `${authUser.name} liked your profile picture`;
      } else {
        const comment = await firestore.collection('posts').doc(targetId).collection('comments').where('userId', '==', actorUid).orderBy('createdAt', 'desc').limit(1).get()
          .catch(() => firestore!.collection('posts').doc(targetId).collection('comments').where('userId', '==', actorUid).limit(1).get());
        if (comment.empty) return res.json({ success: false });
        type = 'post_comment';
        const text = String(comment.docs[0].get('text') || '').slice(0, 80);
        message = `${authUser.name} commented on your profile picture${text ? `: "${text}"` : ''}`;
      }
    }
    const owner = db.getUserById(ownerId) || db.getUserByFirebaseUid(ownerId);
    if (!owner || owner.id === authUser.id || db.isBlockedBetween(owner.id, authUser.id)) return res.json({ success: false });
    // One "liked" notification per person per item (unliking and liking again doesn't spam).
    if (type !== 'post_comment' && db.getNotifications(owner.id).some(n => n.actorId === authUser.id && n.type === type && n.targetId === targetId)) return res.json({ success: true });
    const notification = db.addNotification({ userId: owner.id, actorId: authUser.id, type, targetId, link, message, read: false });
    socketManager.sendToUser(owner.id, { type: 'new_notification', notification: populateNotification(notification) });
    pushTo([owner.id], { kind: 'activity', title: 'Echat', body: message, url: link, tag: `${type}-${targetId}`, icon: pushIcon(authUser.avatar) });
    res.json({ success: true });
  } catch (error) {
    console.warn('[Notify] Could not create notification:', error instanceof Error ? error.message : error);
    res.status(503).json({ error: 'Could not send the notification.' });
  }
});

// ----------------- ADMIN / DEVELOPER ROUTES (100% GATED TO DEVELOPER) -----------------
// Lets the owner become admin by proving they know the server-side setup secret.
app.post('/api/admin/claim', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const secret = process.env.ADMIN_BOOTSTRAP_PASSWORD;
    if (!secret) {
      return res.status(503).json({ error: 'Admin setup is not available right now.' });
    }
    const { setupPassword } = req.body as { setupPassword?: unknown };
    if (typeof setupPassword !== 'string' || !safeEqual(setupPassword, secret)) {
      return res.status(403).json({ error: 'Incorrect setup password.' });
    }

    const claimed = db.claimAdmin(authUser.id, ADMIN_EMAIL);
    if (!claimed) return res.status(404).json({ error: 'User not found' });
    console.info(`[Echat] Admin access claimed by user ${authUser.id}`);
    audit(claimed, 'admin.claim', { type: 'user', id: claimed.id, name: claimed.name });
    res.locals.echatViewer = claimed.id;
    res.json({ user: db.sanitizeUser(claimed, claimed.id) });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/admin/stats', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!isAdminUser(authUser)) {
    return res.status(403).json({ error: 'Administrator access required' });
  }

  const stats = db.getAdminStats(socketManager.getActiveCount());
  res.json(stats);
});

app.get('/api/admin/analytics', (req: Request, res: Response) => {
  if (!requireDeveloper(req, res)) return;
  res.json(db.getAnalytics(Number(req.query.days) || 14));
});

app.get('/api/admin/system', (req: Request, res: Response) => {
  if (!requireDeveloper(req, res)) return;
  const mem = process.memoryUsage();
  const stats = db.getAdminStats(socketManager.getActiveCount());
  res.json({
    serverTime: Date.now(),
    uptimeSeconds: stats.uptimeSeconds,
    nodeVersion: process.version,
    memoryMB: Math.round(mem.rss / 1048576),
    heapMB: Math.round(mem.heapUsed / 1048576),
    storage: db.persistenceStats ?? 'local-file',
    onlineUsers: stats.onlineUsers,
    activeSockets: stats.activeSockets,
    environment: isProd ? 'production' : 'development'
  });
});

app.get('/api/admin/audit', (req: Request, res: Response) => {
  if (!requireDeveloper(req, res)) return;
  res.json(db.getAuditLogs(Number(req.query.limit) || 200));
});

app.post('/api/admin/announce', (req: Request, res: Response) => {
  try {
    const admin = requireDeveloper(req, res);
    if (!admin) return;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (message.length < 3 || message.length > 500) {
      return res.status(400).json({ error: 'Announcement must be 3 to 500 characters' });
    }
    const created = db.createAnnouncement(admin.id, message);
    created.forEach(n => socketManager.sendToUser(n.userId, { type: 'new_notification', notification: populateNotification(n) }));
    audit(admin, 'announcement.send', undefined, `${created.length} people: ${message.slice(0, 120)}`);
    res.json({ success: true, sent: created.length });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/admin/users/:id/verify', (req: Request, res: Response) => {
  const admin = requireDeveloper(req, res);
  if (!admin) return;
  const updated = db.toggleVerified(req.params.id);
  if (!updated) return res.status(404).json({ error: 'User not found' });
  audit(admin, updated.isVerified ? 'user.verify' : 'user.unverify', { type: 'user', id: updated.id, name: updated.name });
  res.json(db.sanitizeUser(updated));
});

app.get('/api/admin/users', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!isAdminUser(authUser)) {
    return res.status(403).json({ error: 'Administrator access required' });
  }

  const postCounts = new Map<string, number>();
  db.getPosts(authUser!.id).forEach(p => postCounts.set(p.authorId, (postCounts.get(p.authorId) ?? 0) + 1));
  const users = db.getUsers(true).map(u => ({ ...db.sanitizeUser(u), postsCount: postCounts.get(u.id) ?? 0 }));
  res.json(users);
});

app.post('/api/admin/users/:id/toggle-block', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!isAdminUser(authUser)) {
    return res.status(403).json({ error: 'Administrator access required' });
  }

  const target = db.getUserById(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.role === 'developer' || isDeveloperUser(target)) {
    return res.status(400).json({ error: 'Cannot block super developer account' });
  }

  const updated = db.updateUser(target.id, { isBlocked: !target.isBlocked });
  audit(authUser!, updated!.isBlocked ? 'user.block' : 'user.unblock', { type: 'user', id: target.id, name: target.name });
  res.json(db.sanitizeUser(updated!));
});

app.get('/api/admin/reports', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!isAdminUser(authUser)) {
    return res.status(403).json({ error: 'Administrator access required' });
  }

  const reportedPosts = db.getReportedPosts().map(p => populatePost(p));
  res.json(reportedPosts);
});

app.post('/api/admin/reports/:postId/dismiss', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!isAdminUser(authUser)) {
    return res.status(403).json({ error: 'Administrator access required' });
  }

  db.dismissReport(req.params.postId);
  audit(authUser!, 'report.dismiss', { type: 'post', id: req.params.postId });
  res.json({ success: true });
});

// Task 2: Developer Profile Controls from within console
app.post('/api/admin/developer-profile', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser || !isDeveloperUser(authUser)) {
    return res.status(403).json({ error: 'Access denied: Master Developer credentials required' });
  }

  const { name, avatar, bio, location, work, education, coverPhoto } = req.body;
  const updated = db.updateUser(authUser.id, {
    ...(name && { name: String(name).trim() }),
    ...(avatar && { avatar }),
    ...(bio !== undefined && { bio }),
    ...(location !== undefined && { location }),
    ...(work !== undefined && { work }),
    ...(education !== undefined && { education }),
    ...(coverPhoto && { coverPhoto })
  });

  if (!updated) return res.status(404).json({ error: 'Developer account not found' });
  const sanitized = db.sanitizeUser(updated);

  // Broadcast to all active sockets so chat list, posts, headers update instantly everywhere!
  socketManager.broadcast({
    type: 'developer_profile_updated',
    user: sanitized
  });

  res.json({ success: true, user: sanitized });
});

// Task 5: Only developer can verify their own account from console
app.post('/api/admin/verify-self', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser || !isDeveloperUser(authUser)) {
    return res.status(403).json({ error: 'Access denied: Master Developer credentials required' });
  }

  const updated = db.updateUser(authUser.id, {
    isVerified: true,
    isOfficialDeveloper: true
  });

  const sanitized = db.sanitizeUser(updated!);
  socketManager.broadcast({
    type: 'developer_profile_updated',
    user: sanitized
  });

  res.json({ success: true, user: sanitized });
});

// Task 5: Boost Account feature (users can boost/follow the developer account)
app.post('/api/users/:id/boost', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

  const targetId = req.params.id;
  const targetUser = db.getUserById(targetId);
  if (!targetUser) return res.status(404).json({ error: 'User not found' });

  // Only the developer account can receive boosts
  if (!isDeveloperUser(targetUser)) {
    return res.status(400).json({ error: 'Boosts are exclusively for the Official Developer account' });
  }

  const result = db.boostUser(targetId, authUser.id);
  if (!result) return res.status(400).json({ error: 'Failed to boost user' });

  if (result.hasBoosted) {
    db.addNotification({
      userId: targetId,
      actorId: authUser.id,
      type: 'post_reaction',
      message: `${authUser.name} boosted your developer account! 🚀`,
      read: false
    });

    socketManager.sendToUser(targetId, {
      type: 'new_notification',
      message: `${authUser.name} boosted your developer account! 🚀`
    });
  }

  socketManager.broadcast({
    type: 'user_boosted',
    userId: targetId,
    boostsCount: result.user.boostsCount || 0
  });

  res.json({
    success: true,
    hasBoosted: result.hasBoosted,
    boostsCount: result.user.boostsCount || 0
  });
});

// ----------------- GO-LIVE SYSTEM (GATED) -----------------
app.post('/api/live/auth', async (req: Request, res: Response) => {
  const firebaseIdToken = req.get('x-firebase-id-token');
  if (!firebaseIdToken) return res.status(401).json({ error: 'Please sign in again.' });
  try {
    const decoded = await verifyFirebaseIdToken(firebaseIdToken, firebaseProjectId);
    const email = String(decoded.email || '').toLowerCase().trim();
    if (!email) return res.status(403).json({ error: 'This account has no email. Please sign in with email.' });

    // The configured developer identity is trusted from the verified Firebase ID token and
    // deliberately bypasses local mirror / Firestore reads, which may be unavailable or denied.
    const developerByUid = Boolean(SUPER_ADMIN_UID && decoded.uid === SUPER_ADMIN_UID);
    const developerByEmail = Boolean(SUPER_ADMIN_EMAIL && email === SUPER_ADMIN_EMAIL && decoded.email_verified === true);
    if (developerByUid || developerByEmail) {
      let developer = db.getUserById(decoded.uid);
      if (!developer) {
        developer = db.createUser({
          id: decoded.uid,
          name: String(decoded.name || 'Echat Developer'),
          email,
          dob: '2000-01-01',
          avatar: initialsAvatar(String(decoded.name || 'Echat Developer')),
          coverPhoto: gradientCover('Echat Developer'),
          bio: 'Echat developer',
          location: 'Global',
          work: '',
          education: '',
          role: 'developer',
          liveAccess: 'approved'
        });
      }
      developer = db.updateUser(decoded.uid, {
        email,
        role: 'super_admin',
        canApproveLive: true,
        isOfficialDeveloper: true,
        isVerified: true,
        isBlocked: false,
        liveAccess: 'approved'
      }) || developer;
      await syncLiveProfileToFirestore(developer);
      res.json({ liveAuthToken: createLiveAuthToken(developer), userId: developer.id });
      return;
    }

    let user = db.getUserById(decoded.uid) || db.getUserByFirebaseUid(decoded.uid);
    if (!user) {
      const existingEmailUser = db.getUserByEmail(email);
      if (existingEmailUser && existingEmailUser.id !== decoded.uid) {
        // Older accounts were created before Firebase sign-in, so their id is not the Firebase UID.
        // A Firebase-VERIFIED email proves the person owns that address, so link the two instead
        // of locking them out. Unverified emails are still refused.
        if (decoded.email_verified !== true) {
          console.warn('[Echat] Live auth profile UID mismatch (email not verified)', { tokenUid: decoded.uid, matchedUid: existingEmailUser.id });
          return res.status(403).json({ error: 'Verify your email address, then try Go Live again. Your Echat account is linked to this email.', code: 'email-not-verified' });
        }
        if (existingEmailUser.firebaseUid && existingEmailUser.firebaseUid !== decoded.uid) {
          return res.status(403).json({ error: 'Your Echat account is already linked to a different sign-in. Contact support.', code: 'profile-uid-mismatch' });
        }
        const linked = db.updateUser(existingEmailUser.id, { firebaseUid: decoded.uid });
        console.info('[Echat] Linked existing account to verified Firebase sign-in', { tokenUid: decoded.uid, accountId: existingEmailUser.id });
        user = linked || existingEmailUser;
      }
    }
    if (!user) {
      user = db.createUser({ id: decoded.uid, name: String(decoded.name || email.split('@')[0] || 'Echat User'), email, avatar: String(decoded.picture || ''), coverPhoto: '', bio: '', location: 'Global', work: '', education: '', role: 'user', liveAccess: 'none' });
      console.info('[Echat] Created live-access profile from verified Firebase token', { tokenUid: decoded.uid, searchedUid: decoded.uid, database: 'MongoDB/local users' });
    }
    if (user.isBlocked) return res.status(403).json({ error: 'This signed-in account cannot use Go Live.', code: 'account-blocked' });

    // Keep account age tied to server-verified sources. Prefer Firestore createdAt only when
    // it agrees with Firebase Auth metadata; without the optional Admin secret, auth_time is
    // a conservative lower bound and client-edited profile timestamps are ignored.
    const firebaseProfile = firestore
      ? await firestore.collection('users').doc(decoded.uid).get().catch(() => null)
      : null;
    const profileData = firebaseProfile?.exists ? firebaseProfile.data() : undefined;
    if (user.email.endsWith('@echat.local')) {
      const isReservedDeveloper = email === ADMIN_EMAIL;
      if (isReservedDeveloper && decoded.email_verified !== true) return res.status(403).json({ error: 'Verify the official developer email before using Go Live.' });
      const updated = db.updateUser(user.id, {
        email,
        ...(typeof profileData?.name === 'string' && { name: profileData.name }),
        ...(typeof profileData?.avatar === 'string' && { avatar: profileData.avatar }),
        ...(typeof profileData?.coverPhoto === 'string' && { coverPhoto: profileData.coverPhoto }),
        ...(isReservedDeveloper ? { role: 'developer' as const, isOfficialDeveloper: true, isVerified: true, liveAccess: 'approved' as const } : {})
      });
      if (updated) user = updated;
    }
    if (user.email.toLowerCase().trim() !== email) return res.status(403).json({ error: 'This signed-in account cannot use Go Live.' });
    // Real creation time from Firebase Admin when available; otherwise the earlier of the stored
    // server-side date and the user's last sign-in (see resolveLiveCreatedAt). Client-editable
    // Firestore timestamps are never trusted, and an older stored date is never replaced by a newer one.
    const firebaseAuth = getFirebaseAdminAuth();
    const firebaseUser = firebaseAuth ? await firebaseAuth.getUser(decoded.uid).catch(() => null) : null;
    const verifiedCreatedAt = resolveLiveCreatedAt({
      adminCreatedAt: Date.parse(firebaseUser?.metadata.creationTime || ''),
      storedCreatedAt: user.createdAt,
      authTimeMs: Number(decoded.auth_time || 0) * 1000
    });
    if (verifiedCreatedAt > 0 && user.createdAt !== verifiedCreatedAt) {
      user = db.updateUser(user.id, { createdAt: verifiedCreatedAt }) || user;
    }
    syncLiveProfileToFirestore(user);

    res.json({ liveAuthToken: createLiveAuthToken(user), userId: user.id });
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code || 'verification-failed') : 'verification-failed';
    console.error('[Echat] Firebase live-auth verification failed:', {
      code,
      configuredProject: firebaseProjectId,
      error: error instanceof Error ? error.message : error
    });
    res.status(401).json({ error: 'Could not verify your sign-in. Please try again.', code });
  }
});

app.get('/api/live/access', (req: Request, res: Response) => {
  const authUser = getLiveAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const autoApproved = autoApproveMatureLiveUser(authUser);
  const request = db.getLiveRequests().find(item => item.userId === authUser.id && item.status === 'pending') || null;
  const accountAgeDays = liveAccountAgeDays(authUser);
  res.json({ liveAccess: authUser.liveAccess || 'none', mode: db.getLiveAccessMode(), canGoLive: canStartLive(authUser), request, accountAgeDays, daysUntilEligible: 0, autoApproved });
});

app.post('/api/live/request', (req: Request, res: Response) => {
  const authUser = getLiveAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) return res.status(400).json({ error: 'Please tell us why you want to go live (3–500 characters).' });
  if (authUser.liveAccess === 'blocked') return res.status(403).json({ error: 'Your Go Live access is blocked. Contact an administrator.' });
  autoApproveMatureLiveUser(authUser);
  if (canStartLive(authUser)) return res.status(409).json({ error: 'You already have Go Live access.' });
  const request = db.createLiveRequest(authUser.id, reason);
  if (!request) return res.status(400).json({ error: 'Could not submit your request.' });
  syncLiveProfileToFirestore(db.getUserById(authUser.id));
  res.status(201).json({ success: true, request, liveAccess: 'pending' });
});

app.post('/api/live/request/cancel', (req: Request, res: Response) => {
  const authUser = getLiveAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  if (!db.cancelLiveRequest(authUser.id)) return res.status(404).json({ error: 'No pending request to cancel.' });
  syncLiveProfileToFirestore(db.getUserById(authUser.id));
  res.json({ success: true, liveAccess: 'none' });
});

// ----------------- PAID VERIFICATION (blue tick, Le 150 / month) -----------------
// Manual today: the user sends Orange Money, uploads the receipt screenshot + transaction ID, an admin
// approves. Flutterwave (server/flutterwave.ts) is a placeholder for automatic payment later.
const VERIFY_PRICE = Number(process.env.VERIFICATION_PRICE_LE) || 150;
const VERIFY_DAYS = Number(process.env.VERIFICATION_DAYS) || 30;
const VERIFY_PAY_NUMBER = (process.env.VERIFICATION_ORANGE_NUMBER || '+23279278957').trim();
const VERIFY_PAY_NAME = (process.env.VERIFICATION_ORANGE_NAME || 'Moses Mansaray').trim();

/** Push a tick change everywhere: live profiles/posts/comments/search (socket) + Firestore copy. */
function publishVerification(user: any) {
  const sanitized = db.sanitizeUser(user);
  socketManager.broadcast({ type: isDeveloperUser(user) ? 'developer_profile_updated' : 'user_updated', user: sanitized });
  if (firestore) {
    // update (not set+merge): never create a half-empty profile copy that only has the tick fields.
    void firestore.collection('users').doc(user.firebaseUid || user.id)
      .update({ isVerified: Boolean(user.isVerified), verifiedUntil: user.verifiedUntil || null })
      .catch(() => {});
  }
}
function notifyUser(userId: string, actorId: string, message: string, targetId: string) {
  const notification = db.addNotification({ userId, actorId, type: 'announcement', message, targetId, read: false });
  socketManager.sendToUser(userId, { type: 'new_notification', notification: populateNotification(notification) });
}
function paidTickStatus(user: any) {
  const requests = db.getVerificationRequests().filter(item => item.userId === user.id);
  const pending = requests.find(item => item.status === 'pending') || null;
  const paidActive = user.verificationSource === 'paid' && user.isVerified && (user.verifiedUntil || 0) > Date.now();
  const adminTick = Boolean(user.isVerified) && user.verificationSource !== 'paid';
  const status = adminTick || paidActive ? 'active' : pending ? 'pending' : user.verificationSource === 'paid' ? 'expired' : requests[0]?.status === 'rejected' ? 'rejected' : 'none';
  return {
    status, permanent: adminTick, verifiedUntil: paidActive ? user.verifiedUntil : user.verifiedUntil || null,
    pending, latest: requests[0] || null,
    price: VERIFY_PRICE, days: VERIFY_DAYS,
    payment: { method: 'Orange Money', number: VERIFY_PAY_NUMBER, name: VERIFY_PAY_NAME },
    flutterwave: flutterwaveEnabled()
  };
}

app.get('/api/verification/me', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  res.json(paidTickStatus(db.getUserById(authUser.id) || authUser));
});

app.post('/api/verification/request', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const screenshotUrl = typeof req.body?.screenshotUrl === 'string' ? req.body.screenshotUrl.trim() : '';
  const transactionId = typeof req.body?.transactionId === 'string' ? req.body.transactionId.trim() : '';
  if (!/^https:\/\/\S{8,2000}$/i.test(screenshotUrl)) return res.status(400).json({ error: 'Please upload the Orange Money receipt screenshot.' });
  if (!/^[A-Za-z0-9.\-_/]{4,40}$/.test(transactionId)) return res.status(400).json({ error: 'Please enter the Transaction ID from the Orange Money message (letters and numbers).' });
  const result = db.createVerificationRequest(authUser.id, { screenshotUrl, transactionId, amount: VERIFY_PRICE, method: 'orange_money_manual' });
  if ('error' in result) return res.status(409).json({ error: result.error });
  // Tell the admins a request is waiting.
  db.getUsers(true).filter(user => isDeveloperUser(user) || user.role === 'super_admin').forEach(admin =>
    notifyUser(admin.id, authUser.id, `${authUser.name} sent a blue tick payment (Le ${VERIFY_PRICE}). Review it in Admin → Verification.`, result.id));
  res.status(201).json({ success: true, ...paidTickStatus(db.getUserById(authUser.id)) });
});

app.get('/api/admin/verification-requests', (req: Request, res: Response) => {
  if (!requireDeveloper(req, res)) return;
  const all = db.getVerificationRequests();
  const withUser = (item: any) => { const user = db.getUserById(item.userId); return { ...item, name: user?.name || item.name, avatar: user?.avatar || item.avatar, email: user?.email || '' }; };
  res.json({ pending: all.filter(item => item.status === 'pending').map(withUser), recent: all.filter(item => item.status !== 'pending').slice(0, 50).map(withUser) });
});

app.post('/api/admin/verification-requests/:id/review', (req: Request, res: Response) => {
  const admin = requireDeveloper(req, res);
  if (!admin) return;
  const decision = req.body?.decision;
  if (decision !== 'approved' && decision !== 'rejected') return res.status(400).json({ error: 'Invalid decision.' });
  const result = db.reviewVerificationRequest(req.params.id, decision, admin.id, VERIFY_DAYS);
  if (!result) return res.status(404).json({ error: 'Pending request not found.' });
  const { request, user } = result;
  if (decision === 'approved' && user) {
    publishVerification(user);
    const until = new Date(request.expiresAt || Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    notifyUser(user.id, admin.id, `You are verified! ✅ Your blue tick is active until ${until}.`, request.id);
  } else {
    notifyUser(request.userId, admin.id, 'Payment not confirmed, please try again.', request.id);
  }
  audit(admin, `verification.${decision}`, { type: 'user', id: request.userId, name: request.name }, `Txn ${request.transactionId}`);
  res.json({ success: true, request });
});

/** Paid ticks end after 30 days: remove them and tell the user (runs at start and every hour). */
function expirePaidTicks() {
  for (const user of db.expirePaidVerifications()) {
    publishVerification(user);
    notifyUser(user.id, user.id, `Your blue tick has expired. Renew for Le ${VERIFY_PRICE} to keep it.`, 'verification');
  }
}

// Flutterwave (automatic Orange Money / Mastercard): placeholder, inactive until FLUTTERWAVE_SECRET_KEY is set.
app.post('/api/verification/flutterwave/checkout', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  if (!flutterwaveEnabled()) return res.status(501).json({ error: 'Card / automatic payment is coming soon. Please use Orange Money for now.' });
  try {
    res.json(await createCheckout({ userId: authUser.id, email: authUser.email, name: authUser.name, amount: VERIFY_PRICE, redirectUrl: `${(process.env.APP_URL || 'https://echat-ivory.vercel.app').replace(/\/+$/, '')}/verification` }));
  } catch (error) {
    res.status(501).json({ error: error instanceof Error ? error.message : 'Not available yet.' });
  }
});
app.post('/api/payments/flutterwave/webhook', async (req: Request, res: Response) => {
  if (!isFlutterwaveWebhook(req.get('verif-hash'))) return res.status(401).end();
  const paid = await verifyFlutterwavePayment(req.body);
  if (paid) {
    const created = db.createVerificationRequest(paid.userId, { screenshotUrl: 'https://flutterwave.com', transactionId: paid.transactionId, amount: paid.amount, method: 'flutterwave' });
    if (!('error' in created)) {
      const result = db.reviewVerificationRequest(created.id, 'approved', 'flutterwave', VERIFY_DAYS);
      if (result?.user) publishVerification(result.user);
    }
  }
  res.status(200).end();
});

app.get('/api/admin/live-access', (req: Request, res: Response) => {
  const admin = getLiveAuthUser(req);
  if (!isSuperAdminLiveUser(admin)) return res.status(403).json({ error: 'Super-admin access required' });
  res.json({ requests: db.getLiveRequests().filter(item => item.status === 'pending'), mode: db.getLiveAccessMode(), users: db.getUsers(true).map(user => db.sanitizeUser(user, admin!.id)) });
});

app.put('/api/admin/live-access/settings', async (req: Request, res: Response) => {
  const admin = getLiveAuthUser(req);
  if (!isSuperAdminLiveUser(admin)) return res.status(403).json({ error: 'Super-admin access required' });
  const mode = req.body?.mode;
  if (!['everyone', 'approved_only', 'sixty_days_plus', 'admins_creators_only'].includes(mode)) return res.status(400).json({ error: 'Invalid Go Live access mode.' });
  db.setLiveAccessMode(mode);
  if (firestore) {
    try { await firestore.collection('siteConfig').doc('site').set({ liveAccessMode: mode }, { merge: true }); }
    catch (error) { console.warn('[Echat] Could not sync live access mode to Firestore:', error instanceof Error ? error.message : error); }
  }
  audit(admin!, 'live_access.settings', undefined, `Go Live access mode: ${mode}`);
  res.json({ success: true, mode });
});

app.post('/api/admin/live-access/requests/:id/review', async (req: Request, res: Response) => {
  const admin = getLiveAuthUser(req);
  if (!isSuperAdminLiveUser(admin)) return res.status(403).json({ error: 'Super-admin access required' });
  const decision = req.body?.decision;
  if (!['approved', 'rejected', 'blocked'].includes(decision)) return res.status(400).json({ error: 'Invalid review decision.' });
  const request = db.reviewLiveRequest(req.params.id, decision, admin!.id);
  if (!request) return res.status(404).json({ error: 'Pending request not found.' });
  await syncLiveProfileToFirestore(db.getUserById(request.userId));
  if (decision === 'blocked') endLiveForBlockedUser(request.userId);
  const message = decision === 'approved' ? 'You have been approved to go live!' : decision === 'rejected' ? 'Your Go Live request was declined.' : 'Your Go Live access has been blocked.';
  const notification = db.addNotification({ userId: request.userId, actorId: admin!.id, type: 'announcement', message, targetId: request.id, read: false });
  socketManager.sendToUser(request.userId, { type: 'new_notification', notification: populateNotification(notification) });
  audit(admin!, `live_access.${decision}`, { type: 'user', id: request.userId, name: request.name });
  res.json({ success: true, request, liveAccess: decision === 'approved' ? 'approved' : decision === 'blocked' ? 'blocked' : 'none' });
});

app.post('/api/admin/live-access/users/:id', async (req: Request, res: Response) => {
  const admin = getLiveAuthUser(req);
  if (!isSuperAdminLiveUser(admin)) return res.status(403).json({ error: 'Super-admin access required' });
  // By Echat id, or by Firebase id (a live report names the host by their Firebase id).
  const target = db.getUserById(req.params.id) || db.getUserByFirebaseUid(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found.' });
  if (isDeveloperUser(target)) return res.status(403).json({ error: 'Super-admin live access cannot be changed.' });
  const action = req.body?.action;
  if (!['grant', 'revoke', 'block', 'unblock'].includes(action)) return res.status(400).json({ error: 'Invalid user access action.' });
  const access = action === 'grant' ? 'approved' : action === 'block' ? 'blocked' : 'none';
  const pending = db.getLiveRequests().find(item => item.userId === target.id && item.status === 'pending');
  if (pending && action !== 'unblock') db.reviewLiveRequest(pending.id, action === 'grant' ? 'approved' : action === 'block' ? 'blocked' : 'rejected', admin!.id);
  if (action === 'block') {
    endLiveForBlockedUser(target.id);
  }
  const updated = db.updateUser(target.id, { liveAccess: access });
  // Saved in both Firestore databases before answering, so Go Live refuses at once (and nothing written after
  // this answer is overwritten by it).
  await syncLiveProfileToFirestore(updated);
  if (action === 'grant') {
    const notification = db.addNotification({ userId: target.id, actorId: admin!.id, type: 'announcement', message: 'You have been approved to go live!', read: false });
    socketManager.sendToUser(target.id, { type: 'new_notification', notification: populateNotification(notification) });
  }
  audit(admin!, `live_access.${action}`, { type: 'user', id: target.id, name: target.name });
  res.json({ success: true, user: db.sanitizeUser(updated!, admin!.id) });
});

interface LiveComment {
  id: string;
  userId: string;
  userName: string;
  userAvatar: string;
  text: string;
  createdAt: number;
}

interface LiveSession {
  id: string;
  hostId: string;
  hostName: string;
  hostAvatar: string;
  hostEmail: string;
  isHostVerified?: boolean;
  title: string;
  taggedPageIds: string[];
  viewersCount: number;
  reactionsCount: number;
  startedAt: number;
  isActive: boolean;
  comments: LiveComment[];
}

let activeLiveSession: LiveSession | null = null;
const LIVE_VIEWER_BROADCAST_INTERVAL_MS = 30_000;
let lastLiveViewerBroadcastAt = 0;
let liveViewerBroadcastTimer: ReturnType<typeof setTimeout> | null = null;

function resetLiveViewerBroadcast(): void {
  if (liveViewerBroadcastTimer) clearTimeout(liveViewerBroadcastTimer);
  liveViewerBroadcastTimer = null;
  lastLiveViewerBroadcastAt = Date.now();
}

function clearLiveViewerBroadcast(): void {
  if (liveViewerBroadcastTimer) clearTimeout(liveViewerBroadcastTimer);
  liveViewerBroadcastTimer = null;
}

function broadcastLiveViewerCount(): void {
  if (!activeLiveSession?.isActive) return;
  lastLiveViewerBroadcastAt = Date.now();
  socketManager.broadcast({
    type: 'live_viewers_updated',
    viewersCount: activeLiveSession.viewersCount
  });
}

function queueLiveViewerCountBroadcast(): void {
  if (!activeLiveSession?.isActive || liveViewerBroadcastTimer) return;
  const delay = Math.max(0, lastLiveViewerBroadcastAt + LIVE_VIEWER_BROADCAST_INTERVAL_MS - Date.now());
  if (delay === 0) {
    broadcastLiveViewerCount();
    return;
  }
  liveViewerBroadcastTimer = setTimeout(() => {
    liveViewerBroadcastTimer = null;
    broadcastLiveViewerCount();
  }, delay);
}

function endLiveForBlockedUser(userId: string): void {
  if (activeLiveSession?.hostId !== userId) return;
  const endedHostId = activeLiveSession.hostId;
  clearLiveViewerBroadcast();
  socketManager.clearLiveHost(activeLiveSession.id);
  activeLiveSession = null;
  socketManager.broadcast({ type: 'live_ended', hostId: endedHostId });
}

function sendLiveStreamKeyError(res: Response, error: unknown) {
  error = describeLiveKitError(error);
  const value = error as { status?: number; code?: string; message?: string };
  const status = Number.isInteger(value?.status) ? value.status! : 500;
  return res.status(status).json({
    error: value?.message || 'The stream key request failed.',
    code: value?.code || 'stream-key-error'
  });
}

app.get('/api/live/stream-key', async (req: Request, res: Response) => {
  const user = getLiveAuthUser(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  try {
    return res.setHeader('Cache-Control', 'no-store').json({
      success: true,
      ...await getOrCreateLiveStreamIngress(user.id)
    });
  } catch (error) {
    return sendLiveStreamKeyError(res, error);
  }
});

app.post('/api/live/stream-key/reset', async (req: Request, res: Response) => {
  const user = getLiveAuthUser(req);
  if (!user) return res.status(401).json({ error: 'Not authenticated' });
  try {
    return res.setHeader('Cache-Control', 'no-store').json({
      success: true,
      ...await resetLiveStreamIngress(user.id)
    });
  } catch (error) {
    return sendLiveStreamKeyError(res, error);
  }
});

app.get('/api/live/current', (_req: Request, res: Response) => {
  res.json({ live: activeLiveSession });
});

app.post('/api/live/start', async (req: Request, res: Response) => {
  const authUser = getLiveAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  { const pinProblem = await moneyPinProblem(req, authUser); if (pinProblem) return res.status(pinProblem.status).json(pinProblem.body); } // PIN for Live & Payments
  autoApproveMatureLiveUser(authUser);
  if (!canStartLive(authUser)) return res.status(403).json({ error: authUser.liveAccess === 'blocked' ? 'Your Go Live access is blocked.' : 'Request Go Live access from an administrator first.' });
  const isDev = isDeveloperUser(authUser);

  const { title, taggedPageIds } = req.body;
  const pageIdentityId = String(req.get('x-page-id') || '');
  const pageIdentity = pageIdentityId ? db.getPageById(pageIdentityId) : null;
  if (pageIdentityId && pageIdentity?.ownerId !== authUser.id) return res.status(403).json({ error: 'You do not manage this Page' });
  activeLiveSession = {
    id: 'live_' + crypto.randomBytes(6).toString('hex'),
    hostId: authUser.id,
    hostName: pageIdentity?.name || authUser.name,
    hostAvatar: pageIdentity?.avatar || sharedAvatar(authUser),
    hostEmail: authUser.email,
    isHostVerified: authUser.isVerified ?? isDev,
    title: title?.trim() || `${pageIdentity?.name || authUser.name} is Live on Echat!`,
    taggedPageIds: Array.isArray(taggedPageIds) ? [...new Set<string>(taggedPageIds.filter((id: unknown): id is string => typeof id === 'string' && Boolean(db.getPageById(id))))].slice(0, 22) : [],
    viewersCount: 1,
    reactionsCount: 0,
    startedAt: Date.now(),
    isActive: true,
    comments: [
      {
        id: 'lc_init',
        userId: authUser.id,
        userName: 'Echat Broadcast',
        userAvatar: sharedAvatar(authUser),
        text: 'Stream started. Live comments are open!',
        createdAt: Date.now()
      }
    ]
  };
  resetLiveViewerBroadcast();

  socketManager.setLiveHost(activeLiveSession.id, activeLiveSession.hostId);

  for (const uid of authUser.friends.filter(id => !db.isBlockedBetween(authUser.id, id))) {
    const notification = db.addNotification({
      userId: uid,
      actorId: authUser.id,
      type: 'live_stream',
      message: `${authUser.name} is live: ${activeLiveSession.title}`,
      targetId: activeLiveSession.id,
      read: false
    });
    socketManager.sendToUser(uid, { type: 'new_notification', notification: populateNotification(notification) });
  }

  const taggedPageAudience = new Set<string>();
  for (const pageId of activeLiveSession.taggedPageIds) {
    const page = db.getPageById(pageId);
    if (!page) continue;
    for (const uid of [...page.followers, page.ownerId]) {
      if (uid === authUser.id || taggedPageAudience.has(uid) || db.isBlockedBetween(authUser.id, uid)) continue;
      taggedPageAudience.add(uid);
      const notification = db.addNotification({ userId: uid, actorId: authUser.id, type: 'live_stream', message: `${authUser.name} is live with ${page.name}: ${activeLiveSession.title}`, targetId: activeLiveSession.id, read: false });
      socketManager.sendToUser(uid, { type: 'new_notification', notification: populateNotification(notification) });
    }
  }

  socketManager.broadcast({
    type: 'live_started',
    live: activeLiveSession
  });

  res.json({ success: true, live: activeLiveSession });
});

app.post('/api/live/stop', (req: Request, res: Response) => {
  const authUser = getLiveAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

  if (activeLiveSession) {
    if (activeLiveSession.hostId !== authUser.id && !isDeveloperUser(authUser)) {
      return res.status(403).json({ error: 'Only the host or developer can stop the live stream' });
    }

    const endedHostId = activeLiveSession.hostId;
    clearLiveViewerBroadcast();
    socketManager.clearLiveHost(activeLiveSession.id);
    activeLiveSession = null;

    socketManager.broadcast({
      type: 'live_ended',
      hostId: endedHostId
    });
  }

  res.json({ success: true });
});

app.post('/api/live/comment', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  if (!activeLiveSession || !activeLiveSession.isActive) {
    return res.status(400).json({ error: 'No active live stream' });
  }

  const { text } = req.body;
  if (!text || !text.trim()) return res.status(400).json({ error: 'Comment text required' });

  const newComment: LiveComment = {
    id: 'lc_' + crypto.randomBytes(4).toString('hex'),
    userId: authUser.id,
    userName: authUser.name,
    userAvatar: sharedAvatar(authUser),
    text: text.trim(),
    createdAt: Date.now()
  };

  activeLiveSession.comments.push(newComment);
  if (activeLiveSession.comments.length > 80) {
    activeLiveSession.comments.shift();
  }

  socketManager.broadcast({
    type: 'live_comment',
    comment: newComment
  });

  res.json({ success: true, comment: newComment });
});

// ----------------- PAYMENTS: Wallet, Monime "I Have Paid", withdrawals, Marketplace -----------------
// Money moves only here, in one Firestore transaction (wallets/{firebaseUid}). The browser can never
// change a balance. Monime payments and withdrawals are checked by an admin by hand.
const CLAIMS_COLLECTION = 'echat_payment_claims';
const WITHDRAWALS_COLLECTION = 'echat_withdrawals';
const MARKET_PAYMENTS_COLLECTION = 'echat_market_payments';
const MAX_MONEY = 100_000_000;
const money = (amount: number) => `Le ${Math.round(amount).toLocaleString('en-US')}`;
class PayError extends Error { constructor(public status: number, message: string, public code = 'payment-error') { super(message); } }
const payFail = (res: Response, error: unknown, fallback: string) => {
  if (error instanceof PayError) return res.status(error.status).json({ error: error.message, code: error.code });
  console.warn('[Payments]', fallback, (error as Error)?.message);
  return res.status(500).json({ error: fallback });
};
/** Wallet id of the signed-in person: their Firebase login id (what the wallet rules use). */
async function myWalletId(req: Request, authUser: User) { return (await firebaseUidOf(req)) || authUser.firebaseUid || authUser.id; }
/** Wallet id of any account from its app id (or Firebase id). */
const walletIdOf = (id: string) => { const user = db.getUserById(id) || db.getUserByFirebaseUid(id); return user?.firebaseUid || user?.id || id; };
const cleanTxnId = (value: unknown) => String(value ?? '').trim().slice(0, 60);
const TXN_ID = /^[A-Za-z0-9.\-_/]{4,60}$/;
const wholeAmount = (value: unknown) => { const amount = Math.round(Number(value)); return Number.isFinite(amount) && amount >= 1 && amount <= MAX_MONEY ? amount : 0; };
const notifyAdmins = (actorId: string, message: string, targetId: string) =>
  db.getUsers(true).filter(user => isDeveloperUser(user) || user.role === 'super_admin' || user.role === 'admin').forEach(admin => notifyUser(admin.id, actorId, message, targetId));
const requireWalletAdmin = (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!isAdminUser(authUser)) { res.status(403).json({ error: 'Only Echat admins can do this.' }); return null; }
  return authUser!;
};
type WalletTxRecord = { userId: string; userName: string; type: string; amount: number; status: 'Approved' | 'Pending' | 'Rejected'; direction: 'in' | 'out'; transactionId?: string; [key: string]: unknown };
const walletTxDoc = (t: FirebaseFirestore.Transaction, id: string, record: WalletTxRecord) =>
  t.set(firestore!.collection('walletTransactions').doc(id), { id, proofUrl: '', transactionId: '', createdAt: Date.now(), ...record });
const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(5).toString('hex')}`;

// ---- Blue tick paid from the Echat Wallet (instant, no browser) ----
app.post('/api/wallet/pay-badge', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  { const pinProblem = await moneyPinProblem(req, authUser); if (pinProblem) return res.status(pinProblem.status).json(pinProblem.body); } // PIN for Live & Payments
  if (!firestore) return res.status(503).json({ error: 'Wallet is not available right now. Please try again.' });
  const current = db.getUserById(authUser.id) || authUser;
  if (paidTickStatus(current).permanent) return res.status(400).json({ error: 'You already have a blue tick.' });
  try {
    const walletId = await myWalletId(req, authUser);
    const txId = newId('badge');
    let left = 0;
    await firestore.runTransaction(async t => {
      const ref = firestore!.collection('wallets').doc(walletId);
      const snap = await t.get(ref);
      const balance = Number(snap.get('balance') || 0);
      if (balance < VERIFY_PRICE) throw new PayError(402, `Not enough in Wallet. Your balance: ${money(balance)}`, 'insufficient-funds');
      left = balance - VERIFY_PRICE;
      t.update(ref, { balance: left, lastTxId: txId, updatedAt: Date.now() });
      walletTxDoc(t, txId, { userId: walletId, userName: authUser.name, type: 'Verification badge', amount: VERIFY_PRICE, status: 'Approved', direction: 'out' });
    });
    const granted = db.grantPaidVerification(authUser.id, VERIFY_DAYS, { transactionId: txId, amount: VERIFY_PRICE, method: 'wallet', reviewerId: 'wallet' });
    if (!granted) {
      // Account vanished between the two steps: give the money back.
      await firestore.runTransaction(async t => {
        const ref = firestore!.collection('wallets').doc(walletId);
        const snap = await t.get(ref);
        t.update(ref, { balance: Number(snap.get('balance') || 0) + VERIFY_PRICE, updatedAt: Date.now() });
      }).catch(() => {});
      return res.status(404).json({ error: 'Account not found.' });
    }
    publishVerification(granted.user);
    const until = new Date(granted.request.expiresAt || Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    notifyUser(authUser.id, authUser.id, `You are verified! ✅ Paid ${money(VERIFY_PRICE)} from your Wallet. Your blue tick is active until ${until}.`, granted.request.id);
    res.json({ success: true, balance: left, ...paidTickStatus(granted.user) });
  } catch (error) { payFail(res, error, 'Could not pay for the badge. Please try again.'); }
});

// ---- "I Have Paid" after a Monime payment: saved for an admin to check by hand ----
type ClaimPurpose = 'badge' | 'wallet' | 'gift';
app.post('/api/payments/claims', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  { const pinProblem = await moneyPinProblem(req, authUser); if (pinProblem) return res.status(pinProblem.status).json(pinProblem.body); } // PIN for Live & Payments
  if (!firestore) return res.status(503).json({ error: 'Payments are not available right now. Please try again.' });
  const body = (req.body || {}) as Record<string, unknown>;
  const purpose = String(body.purpose || '') as ClaimPurpose;
  if (!['badge', 'wallet', 'gift'].includes(purpose)) return res.status(400).json({ error: 'Choose what you paid for.' });
  const transactionId = cleanTxnId(body.transactionId);
  if (!TXN_ID.test(transactionId)) return res.status(400).json({ error: 'Enter the Monime Transaction ID (letters and numbers).' });
  const amount = purpose === 'badge' ? VERIFY_PRICE : wholeAmount(body.amount);
  if (!amount) return res.status(400).json({ error: 'Enter the amount you paid in Leones.' });
  try {
    const upper = transactionId.toUpperCase();
    const used = await firestore.collection(CLAIMS_COLLECTION).where('transactionIdUpper', '==', upper).limit(5).get();
    if (used.docs.some(item => item.get('status') !== 'rejected')) return res.status(409).json({ error: 'This Transaction ID was already sent.' });
    const walletId = await myWalletId(req, authUser);
    const recipient = purpose === 'gift' ? String(body.recipientId || '').slice(0, 128) : '';
    if (purpose === 'gift' && !recipient) return res.status(400).json({ error: 'Choose who the gift is for.' });
    const recipientUser = recipient ? db.getUserById(recipient) || db.getUserByFirebaseUid(recipient) : null;
    const id = newId('claim');
    const claim = {
      id, purpose, amount, transactionId, transactionIdUpper: upper,
      userId: authUser.id, walletId, username: authUser.name,
      label: String(body.label || (purpose === 'badge' ? 'Verification badge' : purpose === 'wallet' ? 'Add money to Wallet' : 'Gift')).slice(0, 80),
      ...(recipient ? { recipientWalletId: walletIdOf(recipient), recipientName: String(body.recipientName || recipientUser?.name || '').slice(0, 80) } : {}),
      status: 'pending', createdAt: Date.now()
    };
    await firestore.runTransaction(async t => {
      // Reads first (Firestore rule for transactions), then writes.
      const ref = firestore!.collection('wallets').doc(walletId);
      const snap = purpose === 'wallet' ? await t.get(ref) : null;
      t.set(firestore!.collection(CLAIMS_COLLECTION).doc(id), claim);
      // Adding money: the Wallet shows it as Pending until an admin checks it.
      if (purpose === 'wallet' && snap) {
        if (snap.exists) t.update(ref, { pendingBalance: Number(snap.get('pendingBalance') || 0) + amount, updatedAt: Date.now() });
        else t.set(ref, { userId: walletId, balance: 0, pendingBalance: amount, lastTxId: '', updatedAt: Date.now() });
        walletTxDoc(t, id, { userId: walletId, userName: authUser.name, type: 'Add money (Monime)', amount, status: 'Pending', direction: 'in', transactionId });
      }
    });
    notifyAdmins(authUser.id, `${authUser.name} paid ${money(amount)} with Monime (${claim.label}). Check it in Admin → Wallet.`, id);
    res.status(201).json({ success: true, claim });
  } catch (error) { payFail(res, error, 'Could not send your payment details. Please try again.'); }
});

app.get('/api/payments/claims/mine', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore) return res.json({ claims: [] });
  const snap = await firestore.collection(CLAIMS_COLLECTION).where('userId', '==', authUser.id).limit(100).get();
  res.json({ claims: snap.docs.map(item => item.data()).sort((a, b) => b.createdAt - a.createdAt) });
});

app.get('/api/admin/payment-claims', async (req: Request, res: Response) => {
  if (!requireWalletAdmin(req, res) || !firestore) return;
  const [pending, recent] = await Promise.all([
    firestore.collection(CLAIMS_COLLECTION).where('status', '==', 'pending').limit(200).get(),
    firestore.collection(CLAIMS_COLLECTION).orderBy('createdAt', 'desc').limit(60).get()
  ]);
  res.json({ pending: pending.docs.map(item => item.data()).sort((a, b) => a.createdAt - b.createdAt), recent: recent.docs.map(item => item.data()).filter(item => item.status !== 'pending') });
});

app.post('/api/admin/payment-claims/:id/review', async (req: Request, res: Response) => {
  const admin = requireWalletAdmin(req, res);
  if (!admin || !firestore) return;
  const decision = String(req.body?.decision || '');
  if (decision !== 'approved' && decision !== 'rejected') return res.status(400).json({ error: 'Choose Approve or Reject.' });
  const reason = String(req.body?.reason || '').trim().slice(0, 300);
  try {
    const ref = firestore.collection(CLAIMS_COLLECTION).doc(String(req.params.id));
    let claim: FirebaseFirestore.DocumentData = {};
    await firestore.runTransaction(async t => {
      const snap = await t.get(ref);
      if (!snap.exists) throw new PayError(404, 'Payment not found.');
      claim = snap.data() || {};
      if (claim.status !== 'pending') throw new PayError(409, 'This payment was already checked.');
      const amount = Number(claim.amount) || 0;
      const walletRef = firestore!.collection('wallets').doc(String(claim.walletId));
      const recipientRef = claim.recipientWalletId ? firestore!.collection('wallets').doc(String(claim.recipientWalletId)) : null;
      const [walletSnap, recipientSnap] = await Promise.all([t.get(walletRef), recipientRef ? t.get(recipientRef) : Promise.resolve(null)]);
      t.update(ref, { status: decision, reviewedAt: Date.now(), reviewedBy: admin.id, ...(reason ? { reason } : {}) });
      if (claim.purpose === 'wallet') {
        const pending = Math.max(0, Number(walletSnap.get('pendingBalance') || 0) - amount);
        const balance = Number(walletSnap.get('balance') || 0) + (decision === 'approved' ? amount : 0);
        if (walletSnap.exists) t.update(walletRef, { balance, pendingBalance: pending, updatedAt: Date.now() });
        else t.set(walletRef, { userId: claim.walletId, balance, pendingBalance: 0, lastTxId: '', updatedAt: Date.now() });
        t.set(firestore!.collection('walletTransactions').doc(String(claim.id)), { status: decision === 'approved' ? 'Approved' : 'Rejected', reviewedAt: Date.now(), reviewedBy: admin.id, ...(reason ? { reason } : {}) }, { merge: true });
      }
      if (claim.purpose === 'gift' && decision === 'approved' && recipientRef) {
        const balance = Number(recipientSnap?.get('balance') || 0) + amount;
        if (recipientSnap?.exists) t.update(recipientRef, { balance, updatedAt: Date.now() });
        else t.set(recipientRef, { userId: claim.recipientWalletId, balance, pendingBalance: 0, lastTxId: '', updatedAt: Date.now() });
        walletTxDoc(t, `${claim.id}_in`, { userId: String(claim.recipientWalletId), userName: String(claim.recipientName || ''), type: `Gift from ${claim.username} (Monime)`.slice(0, 80), amount, status: 'Approved', direction: 'in', transactionId: String(claim.transactionId) });
      }
    });
    if (claim.purpose === 'badge' && decision === 'approved') {
      const granted = db.grantPaidVerification(String(claim.userId), VERIFY_DAYS, { transactionId: String(claim.transactionId), amount: Number(claim.amount), method: 'monime', reviewerId: admin.id });
      if (granted) publishVerification(granted.user);
    }
    const what = String(claim.label || 'payment');
    notifyUser(String(claim.userId), admin.id, decision === 'approved'
      ? (claim.purpose === 'badge' ? 'You are verified! ✅ Your Monime payment was confirmed.' : `Your Monime payment of ${money(Number(claim.amount))} was confirmed (${what}).`)
      : `Your Monime payment (${what}) was not confirmed.${reason ? ` ${reason}` : ''} Check the Transaction ID and try again.`, String(claim.id));
    audit(admin, `payment.${decision}`, { type: 'user', id: String(claim.userId), name: String(claim.username) }, `${what} ${money(Number(claim.amount))} Txn ${claim.transactionId}`);
    res.json({ success: true });
  } catch (error) { payFail(res, error, 'Could not save. Please try again.'); }
});

// ---- Withdraw to Orange Money: the money is held, an admin sends it by hand ----
app.post('/api/wallet/withdraw', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  { const pinProblem = await moneyPinProblem(req, authUser); if (pinProblem) return res.status(pinProblem.status).json(pinProblem.body); } // PIN for Live & Payments
  if (!firestore) return res.status(503).json({ error: 'Wallet is not available right now. Please try again.' });
  const amount = wholeAmount(req.body?.amount);
  if (!amount) return res.status(400).json({ error: 'Enter how much to withdraw in Leones.' });
  const number = String(req.body?.orangeNumber || '').replace(/[\s-]/g, '');
  if (!/^\+?\d{8,15}$/.test(number)) return res.status(400).json({ error: 'Enter your Orange Money number, for example 076123456.' });
  try {
    const walletId = await myWalletId(req, authUser);
    const id = newId('wd');
    let left = 0;
    await firestore.runTransaction(async t => {
      const ref = firestore!.collection('wallets').doc(walletId);
      const snap = await t.get(ref);
      const balance = Number(snap.get('balance') || 0);
      if (balance < amount) throw new PayError(402, `Not enough in Wallet. Your balance: ${money(balance)}`, 'insufficient-funds');
      left = balance - amount;
      t.update(ref, { balance: left, lastTxId: id, updatedAt: Date.now() });
      t.set(firestore!.collection(WITHDRAWALS_COLLECTION).doc(id), { id, userId: authUser.id, walletId, username: authUser.name, amount, orangeNumber: number, status: 'pending', createdAt: Date.now() });
      walletTxDoc(t, id, { userId: walletId, userName: authUser.name, type: 'Withdraw to Orange Money', amount, status: 'Pending', direction: 'out', transactionId: number });
    });
    notifyAdmins(authUser.id, `${authUser.name} asked to withdraw ${money(amount)} to Orange Money ${number}. Send it in Admin → Wallet.`, id);
    res.status(201).json({ success: true, balance: left, id });
  } catch (error) { payFail(res, error, 'Could not create the withdraw request. Please try again.'); }
});

app.get('/api/admin/withdrawals', async (req: Request, res: Response) => {
  if (!requireWalletAdmin(req, res) || !firestore) return;
  const [pending, recent] = await Promise.all([
    firestore.collection(WITHDRAWALS_COLLECTION).where('status', '==', 'pending').limit(200).get(),
    firestore.collection(WITHDRAWALS_COLLECTION).orderBy('createdAt', 'desc').limit(60).get()
  ]);
  res.json({ pending: pending.docs.map(item => item.data()).sort((a, b) => a.createdAt - b.createdAt), recent: recent.docs.map(item => item.data()).filter(item => item.status !== 'pending') });
});

app.post('/api/admin/withdrawals/:id/review', async (req: Request, res: Response) => {
  const admin = requireWalletAdmin(req, res);
  if (!admin || !firestore) return;
  const decision = String(req.body?.decision || '');
  if (decision !== 'paid' && decision !== 'rejected') return res.status(400).json({ error: 'Choose Sent or Reject.' });
  const reason = String(req.body?.reason || '').trim().slice(0, 300);
  try {
    const ref = firestore.collection(WITHDRAWALS_COLLECTION).doc(String(req.params.id));
    let item: FirebaseFirestore.DocumentData = {};
    await firestore.runTransaction(async t => {
      const snap = await t.get(ref);
      if (!snap.exists) throw new PayError(404, 'Withdraw request not found.');
      item = snap.data() || {};
      if (item.status !== 'pending') throw new PayError(409, 'This request was already handled.');
      const walletRef = firestore!.collection('wallets').doc(String(item.walletId));
      const walletSnap = await t.get(walletRef);
      t.update(ref, { status: decision, reviewedAt: Date.now(), reviewedBy: admin.id, ...(reason ? { reason } : {}) });
      // Rejected: the held money goes back to the Wallet.
      if (decision === 'rejected') t.update(walletRef, { balance: Number(walletSnap.get('balance') || 0) + Number(item.amount), updatedAt: Date.now() });
      t.set(firestore!.collection('walletTransactions').doc(String(item.id)), { status: decision === 'paid' ? 'Approved' : 'Rejected', reviewedAt: Date.now(), reviewedBy: admin.id, ...(reason ? { reason } : {}) }, { merge: true });
    });
    notifyUser(String(item.userId), admin.id, decision === 'paid'
      ? `${money(Number(item.amount))} was sent to your Orange Money ${item.orangeNumber}.`
      : `Your withdraw of ${money(Number(item.amount))} was not sent and is back in your Wallet.${reason ? ` ${reason}` : ''}`, String(item.id));
    audit(admin, `withdraw.${decision}`, { type: 'user', id: String(item.userId), name: String(item.username) }, `${money(Number(item.amount))} to ${item.orangeNumber}`);
    res.json({ success: true });
  } catch (error) { payFail(res, error, 'Could not save. Please try again.'); }
});

// ---- Payment Settings (shown on the profile as "Payment Number") ----
app.put('/api/me/payment-settings', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  const body = (req.body || {}) as Record<string, unknown>;
  const phone = (value: unknown) => String(value ?? '').replace(/[^\d+\s-]/g, '').trim().slice(0, 20);
  const orangeMoney = phone(body.orangeMoney), other = phone(body.other);
  const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  for (const [label, value] of [['Orange Money number', orangeMoney], ['other mobile money number', other]] as const) {
    if (value && !/^\+?\d{8,15}$/.test(value.replace(/[\s-]/g, ''))) return res.status(400).json({ error: `Check your ${label}, for example 076123456.` });
  }
  const updated = db.updateUser(authUser.id, { paymentInfo: orangeMoney || other || name ? { orangeMoney, name, other } : undefined });
  if (!updated) return res.status(404).json({ error: 'Account not found.' });
  socketManager.sendToUser(authUser.id, { type: 'user_updated', user: db.sanitizeUser(updated, authUser.id) });
  res.json({ success: true, user: db.sanitizeUser(updated, authUser.id) });
});

// ---- Marketplace: Buy Now with the Wallet, or pay the seller direct (seller confirms) ----
const paymentCardText = (payment: FirebaseFirestore.DocumentData) => `[PAYMENT]${JSON.stringify({
  paymentId: payment.id, listingId: payment.listingId, title: payment.title, photo: payment.photo, amount: payment.amount,
  method: payment.method, transactionId: payment.transactionId || '', buyerId: payment.buyerId, buyerName: payment.buyerName
})}`;

app.post('/api/market/listings/:id/buy', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in to buy.' });
  { const pinProblem = await moneyPinProblem(req, authUser); if (pinProblem) return res.status(pinProblem.status).json(pinProblem.body); } // PIN for Live & Payments
  if (!firestore) return res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' });
  try {
    const listing = await loadListing(String(req.params.id));
    if (!listing) return res.status(404).json({ error: 'This listing was removed.' });
    const seller = sellerOf(listing);
    if (!seller) return res.status(404).json({ error: 'Seller not found.' });
    if (seller.id === authUser.id) return res.status(400).json({ error: 'This is your own listing.' });
    let price = Number(listing.price) || 0;
    // Seller accepted my offer: I pay the agreed price; nobody else can buy it meanwhile.
    const myOfferId = `${listing.id}_${authUser.id}`;
    if (listing.status === 'pending' && listing.pendingOfferId) {
      if (listing.pendingOfferId !== myOfferId) return res.status(409).json({ error: 'The seller already agreed to sell this item to someone else.' });
      const offer = await firestore.collection(OFFERS_COLLECTION).doc(myOfferId).get();
      if (offer.exists && offer.get('status') === 'accepted') price = Number(offer.get('amount')) || price;
    }
    if (price <= 0) return res.status(400).json({ error: 'This item is free. Message the seller to collect it.' });
    const buyerWalletId = await myWalletId(req, authUser);
    const sellerWalletId = walletIdOf(seller.id);
    if (buyerWalletId === sellerWalletId) return res.status(400).json({ error: 'This is your own listing.' });
    const card = listingCardFields(listing);
    const id = newId('mpay');
    const payment = { id, ...card, amount: price, method: 'wallet', status: 'completed', buyerId: authUser.id, buyerName: authUser.name, sellerId: seller.id, sellerName: seller.name, transactionId: id, createdAt: Date.now(), completedAt: Date.now() };
    let left = 0;
    await firestore.runTransaction(async t => {
      const listingRef = firestore!.collection(LISTINGS_COLLECTION).doc(listing.id);
      const buyerRef = firestore!.collection('wallets').doc(buyerWalletId);
      const sellerRef = firestore!.collection('wallets').doc(sellerWalletId);
      const [fresh, buyerSnap, sellerSnap] = await Promise.all([t.get(listingRef), t.get(buyerRef), t.get(sellerRef)]);
      const status = String(fresh.get('status') || 'active');
      if (!fresh.exists || status === 'sold' || status === 'hidden') throw new PayError(409, 'Sorry, this item is no longer available.', 'not-available');
      if (status === 'pending' && fresh.get('pendingOfferId') && fresh.get('pendingOfferId') !== myOfferId) throw new PayError(409, 'The seller already agreed to sell this item to someone else.', 'not-available');
      const balance = Number(buyerSnap.get('balance') || 0);
      if (balance < price) throw new PayError(402, `Not enough in Wallet. Your balance: ${money(balance)}`, 'insufficient-funds');
      left = balance - price;
      t.update(buyerRef, { balance: left, lastTxId: id, updatedAt: Date.now() });
      if (sellerSnap.exists) t.update(sellerRef, { balance: Number(sellerSnap.get('balance') || 0) + price, lastTxId: id, updatedAt: Date.now() });
      else t.set(sellerRef, { userId: sellerWalletId, balance: price, pendingBalance: 0, lastTxId: id, updatedAt: Date.now() });
      t.update(listingRef, { status: 'sold', soldTo: authUser.id, soldAt: Date.now(), soldPrice: price, paymentId: id, updatedAt: Date.now() });
      t.set(firestore!.collection(MARKET_PAYMENTS_COLLECTION).doc(id), payment);
      walletTxDoc(t, `${id}_out`, { userId: buyerWalletId, userName: authUser.name, type: `Bought: ${card.title}`.slice(0, 80), amount: price, status: 'Approved', direction: 'out', transactionId: id, listingId: listing.id });
      walletTxDoc(t, `${id}_in`, { userId: sellerWalletId, userName: seller.name, type: `Sold: ${card.title}`.slice(0, 80), amount: price, status: 'Approved', direction: 'in', transactionId: id, listingId: listing.id });
    });
    await deliverDm(authUser, seller.id, paymentCardText(payment), `${authUser.name} paid ${money(price)} with Echat Wallet for ${card.title}`);
    res.json({ success: true, balance: left, payment, sellerId: seller.id });
  } catch (error) { payFail(res, error, 'Could not pay. Please try again.'); }
});

/** Buyer paid the seller's mobile money directly: saved as "waiting for the seller to confirm". */
app.post('/api/market/listings/:id/direct-payment', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in to buy.' });
  { const pinProblem = await moneyPinProblem(req, authUser); if (pinProblem) return res.status(pinProblem.status).json(pinProblem.body); } // PIN for Live & Payments
  if (!firestore) return res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' });
  const transactionId = cleanTxnId(req.body?.transactionId);
  if (!TXN_ID.test(transactionId)) return res.status(400).json({ error: 'Enter the Transaction ID from your mobile money message.' });
  try {
    const listing = await loadListing(String(req.params.id));
    if (!listing) return res.status(404).json({ error: 'This listing was removed.' });
    const status = String(listing.status || 'active');
    if (status === 'sold' || status === 'hidden') return res.status(409).json({ error: 'Sorry, this item is no longer available.' });
    const seller = sellerOf(listing);
    if (!seller) return res.status(404).json({ error: 'Seller not found.' });
    if (seller.id === authUser.id) return res.status(400).json({ error: 'This is your own listing.' });
    const myOfferId = `${listing.id}_${authUser.id}`;
    let amount = Number(listing.price) || 0;
    if (status === 'pending' && listing.pendingOfferId) {
      if (listing.pendingOfferId !== myOfferId) return res.status(409).json({ error: 'The seller already agreed to sell this item to someone else.' });
      const offer = await firestore.collection(OFFERS_COLLECTION).doc(myOfferId).get();
      if (offer.exists && offer.get('status') === 'accepted') amount = Number(offer.get('amount')) || amount;
    }
    const dup = await firestore.collection(MARKET_PAYMENTS_COLLECTION).where('transactionIdUpper', '==', transactionId.toUpperCase()).limit(3).get();
    if (dup.docs.some(item => item.get('status') !== 'not_received')) return res.status(409).json({ error: 'This Transaction ID was already sent.' });
    const card = listingCardFields(listing);
    const id = newId('mpay');
    const payment = {
      id, ...card, amount, method: 'mobile_money', status: 'awaiting_seller',
      buyerId: authUser.id, buyerName: authUser.name, sellerId: seller.id, sellerName: seller.name,
      transactionId, transactionIdUpper: transactionId.toUpperCase(), paidTo: seller.paymentInfo?.orangeMoney || seller.paymentInfo?.other || '', createdAt: Date.now()
    };
    await firestore.collection(MARKET_PAYMENTS_COLLECTION).doc(id).set(payment);
    await ensureListingCard(authUser, seller, listing);
    await deliverDm(authUser, seller.id, paymentCardText(payment), `${authUser.name} paid ${money(payment.amount)} to your mobile money for ${card.title}. Please confirm.`);
    res.status(201).json({ success: true, payment, sellerId: seller.id });
  } catch (error) { payFail(res, error, 'Could not send your payment details. Please try again.'); }
});

/** Seller: "Confirm I Received Payment" (marks the item SOLD) or "I did not receive it". */
app.post('/api/market/payments/:id/:action', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore) return res.status(503).json({ error: 'Marketplace is not available right now. Please try again.' });
  if (req.params.action !== 'confirm' && req.params.action !== 'not-received') return res.status(404).json({ error: 'Not found.' });
  const confirm = req.params.action === 'confirm';
  try {
    const ref = firestore.collection(MARKET_PAYMENTS_COLLECTION).doc(String(req.params.id));
    let payment: FirebaseFirestore.DocumentData = {};
    await firestore.runTransaction(async t => {
      const snap = await t.get(ref);
      if (!snap.exists) throw new PayError(404, 'Payment not found.');
      payment = snap.data() || {};
      if (payment.sellerId !== authUser.id) throw new PayError(403, 'Only the seller can confirm this payment.');
      if (payment.status !== 'awaiting_seller') throw new PayError(409, 'This payment was already answered.');
      const listingRef = firestore!.collection(LISTINGS_COLLECTION).doc(String(payment.listingId));
      const listingSnap = await t.get(listingRef);
      t.update(ref, { status: confirm ? 'completed' : 'not_received', completedAt: Date.now() });
      if (confirm && listingSnap.exists) t.update(listingRef, { status: 'sold', soldTo: payment.buyerId, soldAt: Date.now(), soldPrice: payment.amount, paymentId: payment.id, updatedAt: Date.now() });
    });
    const seller = db.getUserById(authUser.id) || authUser;
    await deliverDm(seller, String(payment.buyerId), confirm
      ? `✅ I received your payment of ${money(Number(payment.amount))} for ${payment.title}. Thank you!`
      : `I did not receive the payment of ${money(Number(payment.amount))} for ${payment.title} (Transaction ID ${payment.transactionId}). Please check it.`,
      confirm ? `${seller.name} confirmed your payment for ${payment.title}` : `${seller.name} did not receive your payment for ${payment.title}`);
    res.json({ success: true, status: confirm ? 'completed' : 'not_received' });
  } catch (error) { payFail(res, error, 'Could not save. Please try again.'); }
});

/** Transaction history: Buyer, Seller, Product, Amount, Date, Status (as buyer or seller). */
app.get('/api/market/payments', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore) return res.json({ payments: [] });
  const [selling, buying] = await Promise.all([
    firestore.collection(MARKET_PAYMENTS_COLLECTION).where('sellerId', '==', authUser.id).limit(300).get(),
    firestore.collection(MARKET_PAYMENTS_COLLECTION).where('buyerId', '==', authUser.id).limit(300).get()
  ]);
  const all = new Map<string, Record<string, unknown>>();
  [...selling.docs, ...buying.docs].forEach(item => all.set(item.id, item.data()));
  res.json({ payments: [...all.values()].sort((a, b) => Number(b.createdAt) - Number(a.createdAt)) });
});

// ----------------- LIVE CHAT -----------------
// Live comments live in Firestore liveStreams/{streamId}/comments, but only this server writes them
// (Admin SDK). The server checks the login, saves, and sends the comment to every screen at once over the
// socket. Reads come from one listener per live (server/liveChat.ts), never from a query per phone.
const liveText = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
// Live data is in Echat Live's database (where the Go Live functions write), blocks and followers in the app's.
console.info('[Live] databases', JSON.stringify({ live: liveDatabaseId, app: appDatabaseId }));
const liveChat = createLiveChat({
  firestore: liveFirestore,
  appFirestore: firestore,
  limits: limitsFromEnv(),
  isBlockedBetween: (a, b) => db.isBlockedBetween(a, b),
  broadcast: message => socketManager.broadcast(message),
  sendToUsers: (userIds, message) => { for (const id of userIds) socketManager.sendToUser(id, message); },
  backup: createLiveChatBackup(() => db.moduleStorage())
});
async function firebaseUidOf(req: Request): Promise<string> {
  const token = String(req.get('x-firebase-id-token') || '');
  if (!token) return '';
  try { return (await verifyIdTokenCached(token)).uid; } catch { return ''; }
}
async function loadLiveStream(streamId: string) {
  if (!liveFirestore || !/^[\w-]{1,128}$/.test(streamId)) return null;
  const ref = liveFirestore.collection('liveStreams').doc(streamId);
  const snap = await ref.get();
  return snap.exists ? { ref, data: snap.data() || {} } : null;
}
/** The app id and the Firebase login id (older accounts have two different ids). */
async function liveIdsOf(req: Request, authUser: User) { return [...new Set([authUser.id, await firebaseUidOf(req)].filter(Boolean))]; }
/** Host, Echat admins, and moderators the host gave this permission (src/config/liveModeration.ts). */
const liveCanModerate = (ids: string[], data: FirebaseFirestore.DocumentData, authUser: User, perm: LiveModPerm) =>
  liveModCan({ userIds: ids, hostId: String(data.hostId || ''), cohosts: data.room?.cohosts, modPerms: data.room?.modPerms, isAdmin: isDeveloperUser(authUser) || authUser.role === 'admin' || authUser.role === 'super_admin' }, perm);

/** One answer shape for every chat failure: a plain message, a code the app acts on, and an id to find it in the log. */
function liveChatFail(req: Request, res: Response, error: unknown, userId: string, fallback: string) {
  const requestId = crypto.randomUUID().slice(0, 8);
  const known = error instanceof LiveChatError ? error : null;
  const cause = describe(known ? known.cause || known : error);
  const status = known?.status || 500;
  console.warn('[LiveChat]', JSON.stringify({ requestId, method: req.method, streamId: String(req.params.streamId).slice(0, 64), userId: userId || null, status, code: known?.code || 'server-error', ...(status >= 500 ? cause : {}) }));
  if (known?.retryAfter) res.setHeader('Retry-After', String(known.retryAfter));
  res.status(status).json({ error: known?.message || fallback, code: known?.code || 'server-error', requestId, ...(known?.retryAfter ? { retryAfter: known.retryAfter } : {}) });
}
const isLiveAdmin = (user: User) => isDeveloperUser(user) || user.role === 'admin' || user.role === 'super_admin';

app.get('/api/live/:streamId/comments', async (req: Request, res: Response) => {
  try {
    // Signed in: comments held by the word filter are shown to their writer and the moderators.
    const authUser = getAuthUser(req);
    const viewer = authUser ? { ids: await liveIdsOf(req, authUser), name: authUser.name, avatar: '', isAdmin: isLiveAdmin(authUser) } : undefined;
    const comments = await liveChat.list(String(req.params.streamId), viewer);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ comments });
  } catch (error) { liveChatFail(req, res, error, '', 'Could not load comments. Please try again.'); }
});

app.post('/api/live/:streamId/comments', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in to comment.', code: 'login-required' });
  try {
    const comment = await liveChat.post(String(req.params.streamId), { ids: await liveIdsOf(req, authUser), name: authUser.name, avatar: sharedAvatar(authUser), isAdmin: isLiveAdmin(authUser), verified: Boolean(authUser.isVerified) }, (req.body || {}) as Record<string, unknown>);
    res.json({ comment });
  } catch (error) { liveChatFail(req, res, error, authUser.id, 'Could not send your comment. Please try again.'); }
});

/** Delete / hide a comment: the person who wrote it, the host, a co-host or an admin. */
app.delete('/api/live/:streamId/comments/:commentId', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  try {
    const streamId = String(req.params.streamId);
    // The live and its comments from the chat's memory (no database reads; works when the daily reads are used up).
    const room = await liveChat.open(streamId).catch(error => { if (error instanceof LiveChatError && error.status === 404) return null; throw error; });
    if (!room?.data) return res.status(404).json({ error: 'This live was not found.' });
    const liveRef = liveFirestore!.collection('liveStreams').doc(streamId);
    const commentId = String(req.params.commentId).slice(0, 128);
    const ref = liveRef.collection('comments').doc(commentId);
    let authorId = room.comments.get(commentId)?.userId;
    if (!authorId) { const snap = await ref.get(); if (!snap.exists) return res.json({ success: true }); authorId = String(snap.get('userId') || ''); }
    const ids = await liveIdsOf(req, authUser);
    if (!ids.includes(String(authorId)) && !liveCanModerate(ids, room.data, authUser, 'delete')) return res.status(403).json({ error: 'You can only delete your own comments.' });
    await ref.delete();
    liveChat.forget(streamId, [commentId]);
    if (room.data.room?.pinned?.id === commentId) await liveRef.update({ 'room.pinned': null }).catch(() => {});
    socketManager.broadcast({ type: 'live_comment_deleted', streamId, commentId });
    res.json({ success: true });
  } catch (error) {
    console.warn('[Live chat] delete failed', (error as Error)?.message);
    res.status(500).json({ error: 'Could not delete the comment. Please try again.' });
  }
});

/** Host blocks a viewer: they can no longer comment on this host's lives; their comments here are removed. */
app.post('/api/live/:streamId/block', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  try {
    const streamId = String(req.params.streamId);
    const live = await loadLiveStream(streamId);
    if (!live) return res.status(404).json({ error: 'This live was not found.' });
    const ids = await liveIdsOf(req, authUser);
    if (!liveCanModerate(ids, live.data, authUser, 'block')) return res.status(403).json({ error: 'Only the host, or a moderator allowed to block, can block people here.' });
    const target = liveText((req.body || {}).userId, 128);
    const hostId = String(live.data.hostId || '');
    if (!target || target === hostId || ids.includes(target)) return res.status(400).json({ error: 'You cannot block this person.' });
    if (!ids.includes(hostId) && (live.data.room?.cohosts || []).includes(target)) return res.status(403).json({ error: 'Only the host can block a moderator.' });
    // A ban made in a live: in the live's database, where the host's People list shows it and Unban lifts it.
    await liveFirestore!.collection('blocks').doc(`${hostId}_${target}`).set({ blockerId: hostId, blockedId: target, createdAt: Date.now(), source: 'live' });
    liveChat.noteBlocked(streamId, target);
    const theirs = await live.ref.collection('comments').where('userId', '==', target).limit(200).get();
    await Promise.all(theirs.docs.map(item => item.ref.delete()));
    theirs.docs.forEach(item => socketManager.broadcast({ type: 'live_comment_deleted', streamId, commentId: item.id }));
    liveChat.forget(streamId, theirs.docs.map(item => item.id));
    liveChat.recheck(streamId);
    res.json({ success: true, removed: theirs.size });
  } catch (error) {
    console.warn('[Live chat] block failed', (error as Error)?.message);
    res.status(500).json({ error: 'Could not block this person. Please try again.' });
  }
});

/** Hearts on a live: gathered and sent to screens over the socket; the total saved every 30 s (server/liveReactions.ts). */
const liveReactions = createLiveReactions({
  broadcast: message => socketManager.broadcast(message),
  persist: async (streamId, add) => {
    const { FieldValue } = await import('firebase-admin/firestore');
    await liveFirestore!.collection('liveStreams').doc(streamId).update({ reactionsCount: FieldValue.increment(add) });
  }
});
app.post('/api/live/:streamId/reactions', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in to react.' });
  try {
    const streamId = String(req.params.streamId);
    const room = await liveChat.open(streamId);
    if (room.data?.isActive !== true) return res.status(410).json({ error: 'This live has ended.', code: 'live-ended' });
    res.json({ success: true, ...liveReactions.add(streamId, authUser.id, (req.body || {}).emoji, (req.body || {}).count) });
  } catch (error) { liveChatFail(req, res, error, authUser.id, 'Reaction not sent.'); }
});

/** Time someone out of this live's chat (host, or a moderator the host allowed). Saved by the server, refused at once. */
app.post('/api/live/:streamId/timeout', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  try {
    const streamId = String(req.params.streamId);
    const room = await liveChat.open(streamId).catch(error => { if (error instanceof LiveChatError && error.status === 404) return null; throw error; });
    if (!room?.data) return res.status(404).json({ error: 'This live was not found.' });
    const ids = await liveIdsOf(req, authUser);
    if (!liveCanModerate(ids, room.data, authUser, 'timeout')) return res.status(403).json({ error: 'The host has not given you this permission.' });
    const hostId = String(room.data.hostId || '');
    const target = liveText((req.body || {}).userId, 128);
    if (!/^[\w-]{1,128}$/.test(target) || target === hostId || ids.includes(target)) return res.status(400).json({ error: 'You cannot time out this person.' });
    if (!ids.includes(hostId) && (room.data.room?.cohosts || []).includes(target)) return res.status(403).json({ error: 'Only the host can time out a moderator.' });
    const minutes = [1, 5, 10, 30, 60].includes(Number((req.body || {}).minutes)) ? Number(req.body.minutes) : 10;
    const expiresAt = Date.now() + minutes * 60_000;
    await liveFirestore!.collection('liveTimeouts').doc(`${streamId}_${target}`).set({ streamId, hostId, userId: target, expiresAt, createdAt: Date.now(), by: authUser.id });
    liveChat.noteTimeout(streamId, target, expiresAt);
    liveChat.recheck(streamId);
    socketManager.sendToUser(target, { type: 'live_timeout', streamId, expiresAt });
    res.json({ success: true, expiresAt });
  } catch (error) { liveChatFail(req, res, error, authUser.id, 'Could not time out this person. Please try again.'); }
});

/** Report one comment to the Echat admins (the person reported isn't told who reported). */
const liveCommentReports = new Map<string, number[]>();
app.post('/api/live/:streamId/comments/:commentId/report', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  try {
    const streamId = String(req.params.streamId);
    const room = await liveChat.open(streamId).catch(error => { if (error instanceof LiveChatError && error.status === 404) return null; throw error; });
    if (!room?.data) return res.status(404).json({ error: 'This live was not found.' });
    const comment = room.comments.get(String(req.params.commentId).slice(0, 128));
    if (!comment) return res.status(404).json({ error: 'That comment was deleted.' });
    const ids = await liveIdsOf(req, authUser);
    if (ids.includes(String(comment.userId))) return res.status(400).json({ error: 'You cannot report your own comment.' });
    const reason = liveText((req.body || {}).reason, 80);
    if (reason.length < 3) return res.status(400).json({ error: 'Choose why you are reporting.' });
    const recent = (liveCommentReports.get(authUser.id) || []).filter(at => Date.now() - at < 60 * 60_000);
    if (recent.length >= 20) return res.status(429).json({ error: 'You sent many reports this hour. Please wait a little.' });
    liveCommentReports.set(authUser.id, [...recent, Date.now()]);
    if (liveCommentReports.size > 10_000) liveCommentReports.clear();
    notifyAdmins(authUser.id, `Live comment report from ${authUser.name}: "${String(comment.text || '').slice(0, 200)}" by ${String(comment.userName || 'someone')} (user ${String(comment.userId)}) in live ${streamId}. Reason: ${reason}`, String(comment.userId));
    res.status(201).json({ success: true });
  } catch (error) { liveChatFail(req, res, error, authUser.id, 'Could not send the report. Please try again.'); }
});

/**
 * Report a live (the host) to the Echat admins. The live is in the live database and the reports list the admins
 * read is in the app's database; Firestore rules can't check one against the other, so this is done here.
 * One report per person per live; 3 reports put the live under review.
 */
const LIVE_REPORT_REASONS = ['Spam', 'Harassment', 'Inappropriate / Sexual Content', 'Violence', 'False Information'];
app.post('/api/live/:streamId/report', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!firestore || !liveFirestore) return res.status(503).json({ error: 'Reports are not available right now. Please try again.' });
  try {
    const streamId = String(req.params.streamId).slice(0, 128);
    const reason = String((req.body || {}).reason || '');
    if (!LIVE_REPORT_REASONS.includes(reason)) return res.status(400).json({ error: 'Choose why you are reporting.' });
    const streamRef = liveFirestore.collection('liveStreams').doc(streamId);
    const stream = await streamRef.get();
    if (!/^[\w-]{1,128}$/.test(streamId) || !stream.exists) return res.status(404).json({ error: 'This live stream is no longer available.', code: 'live-not-found' });
    const hostId = String(stream.get('hostId') || '');
    const ids = await liveIdsOf(req, authUser);
    const target = String((req.body || {}).targetUserId || hostId);
    if (!hostId || target !== hostId || ids.includes(hostId)) return res.status(400).json({ error: 'This report could not be submitted.' });
    const reporterId = (await firebaseUidOf(req)) || authUser.id;
    try {
      await firestore.collection('reports').doc(`${streamId}_${reporterId}`).create({ reporterId, targetUserId: hostId, streamId, reason, status: 'pending', createdAt: Date.now() });
    } catch (error) {
      if ((error as { code?: number }).code === 6) return res.status(409).json({ error: 'You have already reported this live.' });
      throw error;
    }
    await liveFirestore.runTransaction(async tx => {
      const reportCount = Number((await tx.get(streamRef)).get('reportCount') || 0) + 1;
      tx.update(streamRef, { reportCount, underReview: reportCount >= 3 });
    });
    res.status(201).json({ success: true });
  } catch (error) { liveChatFail(req, res, error, authUser.id, 'This report could not be submitted.'); }
});

/** Admins: mark a live report reviewed / dismissed. Dismissing the last open one takes the live off review. */
app.post('/api/live/reports/:reportId/resolve', async (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Please log in again.' });
  if (!isLiveAdmin(authUser)) return res.status(403).json({ error: 'Only Echat admins can do this.' });
  if (!firestore || !liveFirestore) return res.status(503).json({ error: 'Reports are not available right now. Please try again.' });
  try {
    const status = String((req.body || {}).status || '');
    if (status !== 'reviewed' && status !== 'dismissed') return res.status(400).json({ error: 'Choose reviewed or dismissed.' });
    const reportRef = firestore.collection('reports').doc(String(req.params.reportId).slice(0, 300));
    const report = await reportRef.get();
    if (!report.exists) return res.status(404).json({ error: 'That report was not found.' });
    await reportRef.update({ status, reviewedAt: Date.now() });
    const streamId = report.get('streamId');
    if (status === 'dismissed' && typeof streamId === 'string' && streamId) {
      const others = await firestore.collection('reports').where('streamId', '==', streamId).get();
      if (!others.docs.some(item => item.id !== report.id && item.get('status') === 'pending')) {
        const streamRef = liveFirestore.collection('liveStreams').doc(streamId);
        if ((await streamRef.get()).exists) await streamRef.update({ underReview: false, reviewedAt: Date.now() });
      }
    }
    res.json({ success: true });
  } catch (error) { liveChatFail(req, res, error, authUser.id, 'Could not update the report. Please try again.'); }
});

app.post('/api/live/reaction', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  if (!activeLiveSession || !activeLiveSession.isActive) {
    return res.status(400).json({ error: 'No active live stream' });
  }

  const { emoji } = req.body;
  activeLiveSession.reactionsCount += 1;

  socketManager.broadcast({
    type: 'live_reaction',
    emoji: emoji || '❤️',
    userName: authUser.name,
    userId: authUser.id
  });

  res.json({ success: true, reactionsCount: activeLiveSession.reactionsCount });
});

app.post('/api/live/join', (_req: Request, res: Response) => {
  if (activeLiveSession && activeLiveSession.isActive) {
    activeLiveSession.viewersCount += 1;
    queueLiveViewerCountBroadcast();
  }
  res.json({ success: true, viewersCount: activeLiveSession?.viewersCount || 1 });
});

app.post('/api/live/leave', (_req: Request, res: Response) => {
  if (activeLiveSession && activeLiveSession.isActive) {
    activeLiveSession.viewersCount = Math.max(1, activeLiveSession.viewersCount - 1);
    queueLiveViewerCountBroadcast();
  }
  res.json({ success: true, viewersCount: activeLiveSession?.viewersCount || 1 });
});

// ----------------- PAGES ROUTES -----------------
app.get('/api/my-pages', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  res.json(db.getPages().filter(page => page.ownerId === authUser.id));
});


// ----- Post approval (Groups + Pages): members' posts wait for the owner when it is ON (the default) -----
const approvalOn = (place: { postApproval?: boolean }) => place.postApproval !== false;
/** Only the owner (or the app developer) approves / declines. There are no group moderators yet. */
/** Owner, admins and moderators (and the app developer) approve / decline / delete posts and comments. */
const canModerate = (place: Page | Group, user: { id: string; role?: string } | null | undefined) => canModerateLevel(place, user);
/** Feed rule: approved posts for everyone; pending only for the owner and the person who posted it. */
function visiblePlacePosts<T extends { status?: string; authorId: string }>(posts: T[] | undefined, place: Page | Group, viewer: { id: string; role?: string } | null | undefined): T[] {
  return (posts || []).filter(post => {
    const status = post.status || 'approved';
    if (status === 'approved') return true;
    if (status === 'pending') return Boolean(viewer && (post.authorId === viewer.id || canModerate(place, viewer)));
    return false;
  });
}
/**
 * What a viewer receives for a Page / Group: posts they may see, and team-only data (activity log,
 * block lists, devices, join requests, notification switches) only for the people who manage it.
 * Private groups show their name and members count to everyone, but posts only to members.
 */
function placeOut<T extends Page | Group>(place: T, viewer: { id: string; role?: string } | null | undefined): T {
  const { activity: _activity, knownDevices: _devices, notify: _notify, blocked: _blocked, banned: _banned, muted: _muted, ...rest } = place as T & { pendingMembers?: string[]; invited?: string[] };
  void _activity; void _devices; void _notify; void _blocked; void _banned; void _muted;
  const isGroup = 'members' in place;
  const memberOrTeam = !isGroup || (place as Group).privacy === 'public' || Boolean(viewer && ((place as Group).members.includes(viewer.id) || canModerate(place, viewer)));
  const out = { ...rest, posts: memberOrTeam ? visiblePlacePosts(place.posts as { status?: string; authorId: string }[], place, viewer) : [] } as unknown as T & Record<string, unknown>;
  if (isGroup && !canModerate(place, viewer)) {
    delete out.pendingMembers;
    delete out.invited;
    if (viewer && (place as Group).pendingMembers?.includes(viewer.id)) out.requested = true;
    if (viewer && (place as Group).invited?.includes(viewer.id)) out.invitedMe = true;
  }
  if (canManage(place, viewer)) Object.assign(out, { notify: place.notify });
  if (canModerate(place, viewer)) Object.assign(out, { blocked: place.blocked || [], banned: place.banned || [], muted: place.muted || {} });
  return out;
}
/** Lists and Search: hidden ones only for their team (and members / followers), never for blocked people. */
function placeListed(place: Page | Group, viewer: { id: string; role?: string } | null | undefined): boolean {
  if (isShutOut(place, viewer?.id)) return false;
  const insider = Boolean(viewer && (canModerate(place, viewer) || ('members' in place ? place.members.includes(viewer.id) || (place.invited || []).includes(viewer.id) : place.followers.includes(viewer.id))));
  if (place.hidden && !insider) return false;
  if ('members' in place && place.privacy === 'hidden' && !insider) return false;
  return true;
}

/** The owner's notification switches for this Page / Group (missing = all ON). */
function ownerWants(place: Page | Group, what: 'post' | 'comment' | 'follower' | 'message'): boolean {
  const prefs = place.notify;
  return !prefs || (prefs.enabled !== false && prefs[what] !== false);
}
function notifyPostApproval(userId: string, actorId: string, message: string, link: string) {
  if (!userId) return;
  const notification = db.addNotification({ userId, actorId, type: 'post_approval', message, link, read: false });
  socketManager.sendToUser(userId, { type: 'new_notification', notification: populateNotification(notification) });
  pushTo([userId], { kind: 'activity', title: 'Echat', body: message, url: link, tag: `approval-${link}` });
}
const groupLink = (id: string) => `/groups?group=${encodeURIComponent(id)}`;
const pageLink = (id: string) => `/pages?page=${encodeURIComponent(id)}`;
app.get('/api/pages', (req: Request, res: Response) => {
  try {
    const viewer = getAuthUser(req);
    res.json(db.getPages().filter(page => placeListed(page, viewer)).map(page => placeOut(page, viewer)));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/pages/:id', (req: Request, res: Response) => {
  try {
    const page = db.getPageById(req.params.id);
    const viewer = getAuthUser(req);
    if (!page || isShutOut(page, viewer?.id)) return res.status(404).json({ error: 'Page not found' });
    res.json(placeOut(page, viewer));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// Image values must be an uploaded file, an http(s) URL, or empty (to remove it).
const cleanImageValue = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (t === '' || /^https?:\/\//i.test(t) || t.startsWith('/uploads/')) return t;
  return undefined;
};

app.put('/api/pages/:id', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const page = db.getPageById(req.params.id);
    if (!page) return res.status(404).json({ error: 'Page not found' });
    if (!canManage(page, authUser)) {
      return res.status(403).json({ error: 'Only the page owner or an admin can change settings' });
    }
    const { name, category, bio, avatar, cover, postApproval } = req.body as Record<string, unknown>;
    const cleanName = typeof name === 'string' ? name.trim() : undefined;
    if (cleanName !== undefined && (cleanName.length < 2 || cleanName.length > 80)) {
      return res.status(400).json({ error: 'Page name must be 2 to 80 characters' });
    }
    const updated = db.updatePage(page.id, {
      ...(cleanName !== undefined && { name: cleanName }),
      ...(typeof category === 'string' && { category: category.trim().slice(0, 60) }),
      ...(typeof bio === 'string' && { bio: bio.trim().slice(0, 500) }),
      ...(cleanImageValue(avatar) !== undefined && { avatar: cleanImageValue(avatar) }),
      ...(cleanImageValue(cover) !== undefined && { cover: cleanImageValue(cover) }),
      ...(typeof postApproval === 'boolean' && { postApproval })
    });
    if (!updated) return res.status(404).json({ error: 'Page not found' });
    socketManager.broadcast({ type: 'page_updated', page: placeOut(updated, null) });
    res.json(placeOut(updated, authUser));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/groups/:id', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const group = db.getGroupById(req.params.id);
    if (!group) return res.status(404).json({ error: 'Group not found' });
    if (!canManage(group, authUser)) {
      return res.status(403).json({ error: 'Only the group owner or an admin can change settings' });
    }
    const { name, description, privacy, avatar, cover, postApproval } = req.body as Record<string, unknown>;
    const cleanName = typeof name === 'string' ? name.trim() : undefined;
    if (cleanName !== undefined && (cleanName.length < 2 || cleanName.length > 80)) {
      return res.status(400).json({ error: 'Group name must be 2 to 80 characters' });
    }
    const updated = db.updateGroup(group.id, {
      ...(cleanName !== undefined && { name: cleanName }),
      ...(typeof description === 'string' && { description: description.trim().slice(0, 500) }),
      ...((privacy === 'public' || privacy === 'private') && { privacy }),
      ...(cleanImageValue(avatar) !== undefined && { avatar: cleanImageValue(avatar) }),
      ...(cleanImageValue(cover) !== undefined && { cover: cleanImageValue(cover) }),
      ...(typeof postApproval === 'boolean' && { postApproval })
    });
    if (!updated) return res.status(404).json({ error: 'Group not found' });
    socketManager.broadcast({ type: 'group_updated', group: placeOut(updated, null) });
    res.json(placeOut(updated, authUser));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * A new page / group named once by the app (clientId): sending it again (a lost answer, a retry, a double tap)
 * returns the one already made instead of a second one. Remembered for 30 minutes, in memory only.
 */
const recentCreates = new Map<string, { id: string; at: number }>();
setInterval(() => { const old = Date.now() - 30 * 60_000; for (const [key, value] of recentCreates) if (value.at < old) recentCreates.delete(key); }, 5 * 60_000).unref?.();
const createKey = (kind: string, userId: string, body: unknown) => {
  const clientId = (body as { clientId?: unknown } | null)?.clientId;
  return typeof clientId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(clientId) ? `${kind}:${userId}:${clientId}` : '';
};

app.post('/api/pages', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const onceKey = createKey('page', authUser.id, req.body);
    const madeBefore = onceKey ? recentCreates.get(onceKey) : undefined;
    const existingPage = madeBefore ? db.getPageById(madeBefore.id) : undefined;
    if (existingPage) return res.status(200).json(existingPage);

    const { name, category, bio, cover, avatar } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Page name is required' });

    const newPage = db.createPage({
      name: name.trim(),
      category: category?.trim() || 'General',
      bio: bio?.trim() || '',
      cover: cover?.trim() || '',
      avatar: avatar?.trim() || '',
      ownerId: authUser.id,
      ownerName: authUser.name
    });

    if (onceKey) recentCreates.set(onceKey, { id: newPage.id, at: Date.now() });
    socketManager.broadcast({ type: 'page_created', page: newPage });
    res.status(201).json(newPage);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/pages/:id/follow', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const pageBefore = db.getPageById(req.params.id);
    if (pageBefore && isShutOut(pageBefore, authUser.id)) return res.status(403).json({ error: 'You can\'t follow this page' });
    const wasFollowing = Boolean(pageBefore?.followers.includes(authUser.id));
    const updated = db.togglePageFollow(req.params.id, authUser.id);
    if (!updated) return res.status(404).json({ error: 'Page not found' });

    if (updated) socketManager.broadcast({ type: 'page_updated', page: placeOut(updated, null) });
    if (!wasFollowing && updated.ownerId !== authUser.id && ownerWants(updated, 'follower')) {
      const notification = db.addNotification({ userId: updated.ownerId, actorId: authUser.id, type: 'page_follow', message: `${authUser.name} followed your page`, targetId: updated.id, read: false });
      socketManager.sendToUser(updated.ownerId, { type: 'new_notification', notification: populateNotification(notification) });
    }
    res.json(updated ? placeOut(updated, authUser) : updated);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/pages/:id/like', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const updated = db.togglePageLike(req.params.id, authUser.id);
    if (!updated) return res.status(404).json({ error: 'Page not found' });

    if (updated) socketManager.broadcast({ type: 'page_updated', page: placeOut(updated, null) });
    res.json(updated ? placeOut(updated, authUser) : updated);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


/** Group / Page post photos: up to 10 uploaded image links (https or /uploads/). */
const MAX_POST_IMAGES = 10;
function readPostImages(body: unknown): { images: string[]; error?: string } {
  const raw = (body as { images?: unknown })?.images;
  if (raw === undefined || raw === null) return { images: [] };
  if (!Array.isArray(raw)) return { images: [], error: 'images must be a list of photo links' };
  if (raw.length > MAX_POST_IMAGES) return { images: [], error: 'You can only select up to 10 images' };
  const images = raw.filter((url): url is string => typeof url === 'string' && url.length <= 2000 && (/^https:\/\//i.test(url) || url.startsWith('/uploads/')));
  if (images.length !== raw.length) return { images: [], error: 'A photo link is not valid. Please choose the photo again.' };
  return { images };
}
app.post('/api/pages/:id/posts', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const page = db.getPageById(req.params.id);
    if (!page) return res.status(404).json({ error: 'Page not found' });

    const pageAdmin = canPostAsPage(page, authUser);
    if (isShutOut(page, authUser.id)) return res.status(403).json({ error: 'You can\'t post on this page' });
    if (!pageAdmin) {
      // Who can post on the Page: everyone / only followers (default) / only admins.
      const who = page.whoCanPost || 'followers';
      if (who === 'admins') return res.status(403).json({ error: 'Only page admins can post here' });
      if (who === 'followers' && !(page.followers || []).includes(authUser.id)) return res.status(403).json({ error: 'Follow this page to post on it' });
    }
    const pageProblem = contentProblem(page, authUser, String(req.body?.content || ''), 'page');
    if (pageProblem) return res.status(400).json({ error: pageProblem });
    const clientId = clientContentId(req.body?.clientPostId, 'ppost_');
    if (clientId) {
      if (deletedContentIds.has(clientId)) return res.status(410).json({ error: 'This post was deleted.', code: 'deleted' });
      const existing = (page.posts || []).find(item => item.id === clientId);
      if (existing) return existing.authorId === authUser.id ? res.status(201).json(existing) : res.status(409).json({ error: 'Please try again.', code: 'id-taken' });
    }

    const { content } = req.body;
    const { images, error: imagesError } = readPostImages(req.body);
    if (imagesError) return res.status(400).json({ error: imagesError });
    // Older app versions send one mediaUrl; new ones send images: [url1, url2, ...] (mediaUrl = first photo).
    const mediaUrl = images[0] || req.body.mediaUrl;
    const mediaType = images.length ? 'image' : req.body.mediaType;
    if (!content && !mediaUrl) {
      return res.status(400).json({ error: 'Post content or media required' });
    }

    // The owner posts as the page (live at once). Followers post as themselves: they wait for approval when it is ON.
    const status = pageAdmin || !approvalOn(page) ? 'approved' : 'pending';
    const newPost = db.addPagePost(req.params.id, {
      id: clientId,
      authorId: authUser.id,
      content: content || '',
      mediaUrl,
      mediaType,
      images,
      status,
      ...(pageAdmin ? {} : { authorName: authUser.name, authorAvatar: sharedAvatar(authUser) })
    });
    if (!newPost) return res.status(404).json({ error: 'Page not found' });

    if (status === 'approved') socketManager.broadcast({ type: 'page_post_created', pageId: req.params.id, post: newPost });
    else if (ownerWants(page, 'post')) notifyPostApproval(page.ownerId, authUser.id, `New post waiting for approval in ${page.name}`, pageLink(page.id));
    res.status(201).json(newPost);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ----------------- GROUPS ROUTES -----------------
app.get('/api/groups', (req: Request, res: Response) => {
  try {
    const viewer = getAuthUser(req);
    // Public and Private groups are listed (Private: posts only for members); Hidden ones only for members / invited.
    const groups = db.getGroups().filter(group => placeListed(group, viewer)).map(group => placeOut(group, viewer));
    res.json(groups);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/groups/:id', (req: Request, res: Response) => {
  try {
    const viewer = getAuthUser(req);
    const group = db.getGroupById(req.params.id);
    if (!group) return res.status(404).json({ error: 'Group not found' });
    const insider = Boolean(viewer && (group.members.includes(viewer.id) || (group.invited || []).includes(viewer.id) || canModerate(group, viewer)));
    if (isShutOut(group, viewer?.id) || (group.privacy === 'hidden' && !insider)) {
      return res.status(404).json({ error: 'Group not found' });
    }
    res.json(placeOut(group, viewer));
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/groups', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const onceKey = createKey('group', authUser.id, req.body);
    const madeBefore = onceKey ? recentCreates.get(onceKey) : undefined;
    const existingGroup = madeBefore ? db.getGroupById(madeBefore.id) : undefined;
    if (existingGroup) return res.status(200).json(existingGroup);

    const { name, privacy, description, cover, avatar } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Group name is required' });

    const newGroup = db.createGroup({
      name: name.trim(),
      privacy: privacy === 'private' ? 'private' : 'public',
      description: description?.trim() || '',
      cover: cover?.trim() || '',
      avatar: avatar?.trim() || '',
      ownerId: authUser.id,
      ownerName: authUser.name
    });

    if (onceKey) recentCreates.set(onceKey, { id: newGroup.id, at: Date.now() });
    socketManager.broadcast({ type: 'group_created', group: newGroup });
    res.status(201).json(newGroup);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/groups/:id/join', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const group = db.getGroupById(req.params.id);
    if (!group || isShutOut(group, authUser.id)) return res.status(group ? 403 : 404).json({ error: group ? 'You can\'t join this group' : 'Group not found' });
    if (!group.members.includes(authUser.id)) {
      const invitedMe = (group.invited || []).includes(authUser.id);
      const team = canModerate(group, authUser);
      if ((group.privacy === 'hidden' || group.whoCanJoin === 'invite') && !invitedMe && !team) return res.status(403).json({ error: 'This group is invite only' });
      if (!invitedMe && !team && (group.privacy === 'private' || group.whoCanJoin === 'approval')) {
        // Private / Approval needed: the request waits in Pending Members.
        if (!(group.pendingMembers || []).includes(authUser.id)) {
          group.pendingMembers = [...(group.pendingMembers || []), authUser.id];
          db.savePlaceChanges();
          notifyPostApproval(group.ownerId, authUser.id, `${authUser.name} wants to join ${group.name}`, groupLink(group.id));
        }
        return res.json({ ...placeOut(group, authUser), requested: true });
      }
      group.invited = (group.invited || []).filter(id => id !== authUser.id);
      group.pendingMembers = (group.pendingMembers || []).filter(id => id !== authUser.id);
    }
    const updated = db.joinGroup(req.params.id, authUser.id);
    if (!updated) return res.status(404).json({ error: 'Group not found' });

    if (updated) socketManager.broadcast({ type: 'group_updated', group: placeOut(updated, null) });
    res.json(updated ? placeOut(updated, authUser) : updated);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/groups/:id/leave', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const leaving = db.getGroupById(req.params.id);
    if (leaving?.pendingMembers?.includes(authUser.id)) leaving.pendingMembers = leaving.pendingMembers.filter(id => id !== authUser.id);
    const updated = db.leaveGroup(req.params.id, authUser.id);
    if (!updated) return res.status(404).json({ error: 'Group not found' });

    if (updated) socketManager.broadcast({ type: 'group_updated', group: placeOut(updated, null) });
    res.json(updated ? placeOut(updated, authUser) : updated);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** Group message: tell the other members (capped so a huge group can't flood the server). */
function pushGroupPost(group: { id: string; name: string; members: string[] }, post: { authorId: string; authorName?: string; content?: string; mediaUrl?: string }) {
  const body = post.content ? `${post.authorName || 'Someone'}: ${String(post.content).slice(0, 140)}` : `${post.authorName || 'Someone'} shared ${post.mediaUrl ? 'a photo or video' : 'a post'}`;
  const members = group.members.filter(id => id !== post.authorId && !db.isBlockedBetween(id, post.authorId)).slice(0, 500);
  pushTo(members, { kind: 'group_post', title: group.name, body, url: `/groups?group=${encodeURIComponent(group.id)}`, tag: `group-${group.id}` });
}

app.post('/api/groups/:id/posts', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const group = db.getGroupById(req.params.id);
    if (!group) return res.status(404).json({ error: 'Group not found' });

    if (!group.members.includes(authUser.id) && !isDeveloperUser(authUser)) {
      return res.status(403).json({ error: 'You must join this group before posting' });
    }
    if (isShutOut(group, authUser.id)) return res.status(403).json({ error: 'You can\'t post in this group' });
    const groupMutedUntil = mutedUntil(group, authUser.id);
    if (groupMutedUntil) return res.status(403).json({ error: `You are muted in this group until ${new Date(groupMutedUntil).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` });
    if ((group.whoCanPost || 'members') === 'admins' && !canModerate(group, authUser)) return res.status(403).json({ error: 'Only group admins can post here' });
    const groupProblem = contentProblem(group, authUser, String(req.body?.content || ''), 'group');
    if (groupProblem) return res.status(400).json({ error: groupProblem });
    const clientId = clientContentId(req.body?.clientPostId, 'gpost_');
    if (clientId) {
      if (deletedContentIds.has(clientId)) return res.status(410).json({ error: 'This post was deleted.', code: 'deleted' });
      const existing = (group.posts || []).find(item => item.id === clientId);
      if (existing) return existing.authorId === authUser.id ? res.status(201).json(existing) : res.status(409).json({ error: 'Please try again.', code: 'id-taken' });
    }

    const { content } = req.body;
    const { images, error: imagesError } = readPostImages(req.body);
    if (imagesError) return res.status(400).json({ error: imagesError });
    // Older app versions send one mediaUrl; new ones send images: [url1, url2, ...] (mediaUrl = first photo).
    const mediaUrl = images[0] || req.body.mediaUrl;
    const mediaType = images.length ? 'image' : req.body.mediaType;
    if (!content && !mediaUrl) {
      return res.status(400).json({ error: 'Post content or media required' });
    }

    const newPost = db.addGroupPost(req.params.id, {
      id: clientId,
      authorId: authUser.id,
      authorName: authUser.name,
      authorAvatar: sharedAvatar(authUser),
      content: content || '',
      mediaUrl,
      mediaType,
      images,
      // Owner / admin posts are live at once; members' posts wait when Post approval is ON (the default).
      // + "Require admin to approve images": members' posts with photos wait too.
      status: canModerate(group, authUser) || (!approvalOn(group) && !(group.imageApproval && images.length > 0)) ? 'approved' : 'pending'
    });
    if (!newPost) return res.status(404).json({ error: 'Group not found' });

    if (newPost.status === 'approved') {
      socketManager.broadcast({ type: 'group_post_created', groupId: req.params.id, post: newPost });
      pushGroupPost(group, newPost);
    } else {
      if (ownerWants(group, 'post')) notifyPostApproval(group.ownerId, authUser.id, `New post waiting for approval in ${group.name}`, groupLink(group.id));
    }
    res.status(201).json(newPost);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/groups/:id/posts/:postId/approve', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const success = db.approveGroupPost(req.params.id, req.params.postId, authUser.id);
    if (!success) return res.status(403).json({ error: 'Cannot approve this post (unauthorized or not found)' });

    const group = db.getGroupById(req.params.id);
    const approved = group?.posts?.find(post => post.id === req.params.postId);
    if (group && approved) {
      logActivity(group, authUser, 'Approved a post', approved.authorName);
      pushGroupPost(group, approved);
      if (approved.authorId !== authUser.id) notifyPostApproval(approved.authorId, authUser.id, `Your post was approved in ${group.name}`, groupLink(group.id));
    }
    if (group) socketManager.broadcast({ type: 'group_updated', group: placeOut(group, null) });
    res.json({ success: true, group: group ? placeOut(group, authUser) : group });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/groups/:id/posts/:postId/decline', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const group = db.getGroupById(req.params.id);
    if (!group) return res.status(404).json({ error: 'Group not found' });
    if (!canModerate(group, authUser)) return res.status(403).json({ error: 'Only the group admin can decline posts' });
    const declined = db.declineGroupPost(group.id, req.params.postId);
    if (!declined) return res.status(404).json({ error: 'This post is no longer waiting for approval' });
    logActivity(group, authUser, 'Declined a post', declined.authorName);
    db.savePlaceChanges();
    if (declined.authorId !== authUser.id) notifyPostApproval(declined.authorId, authUser.id, `Your post was declined by admin in ${group.name}`, groupLink(group.id));
    res.json({ success: true, post: declined, group: placeOut(group, authUser) });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
  }
});

app.post('/api/pages/:id/posts/:postId/:action(approve|decline)', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const action = req.params.action;
    if (action !== 'approve' && action !== 'decline') return res.status(404).json({ error: 'Not found' });
    const page = db.getPageById(req.params.id);
    if (!page) return res.status(404).json({ error: 'Page not found' });
    if (!canModerate(page, authUser)) return res.status(403).json({ error: 'Only the page admin can approve or decline posts' });
    const post = action === 'approve' ? db.approvePagePost(page.id, req.params.postId) : db.declinePagePost(page.id, req.params.postId);
    if (!post) return res.status(404).json({ error: 'This post is no longer waiting for approval' });
    logActivity(page, authUser, action === 'approve' ? 'Approved a post' : 'Declined a post', post.authorName);
    db.savePlaceChanges();
    if (post.authorId !== authUser.id) {
      notifyPostApproval(post.authorId, authUser.id, action === 'approve' ? `Your post was approved in ${page.name}` : `Your post was declined by admin in ${page.name}`, pageLink(page.id));
    }
    if (action === 'approve') socketManager.broadcast({ type: 'page_post_created', pageId: page.id, post });
    res.json({ success: true, post, page: placeOut(page, authUser) });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'Something went wrong. Please try again.' });
  }
});



// ----- Page / Group posts like Facebook: edit, delete, like, comment (replies, likes, edit, delete), share -----
type PlaceKind = 'page' | 'group';
type PlacePostRecord = (PagePost | GroupPost) & { comments: Comment[]; likes: string[] };
const kindOf = (param: string): PlaceKind => (param === 'pages' ? 'page' : 'group');
const placeLink = (kind: PlaceKind, placeId: string, postId?: string) => `${kind === 'page' ? pageLink(placeId) : groupLink(placeId)}${postId ? `&post=${encodeURIComponent(postId)}` : ''}`;
/** Who may see (and so like / comment on) a place's posts: private groups only for members. */
function canSeePlace(kind: PlaceKind, place: Page | Group, user: { id: string } | null): boolean {
  if (isShutOut(place, user?.id)) return false;
  if (kind === 'page') return true;
  const group = place as Group;
  return group.privacy === 'public' || Boolean(user && (group.members.includes(user.id) || canModerate(group, user)));
}
function findPlacePost(req: Request, res: Response, opts: { approvedOnly?: boolean } = {}) {
  const authUser = getAuthUser(req);
  if (!authUser) { res.status(401).json({ error: 'Not authenticated' }); return null; }
  const kind = kindOf(req.params.kind);
  const place = kind === 'page' ? db.getPageById(req.params.id) : db.getGroupById(req.params.id);
  if (!place || !canSeePlace(kind, place, authUser)) { res.status(404).json({ error: kind === 'page' ? 'Page not found' : 'Group not found' }); return null; }
  const post = (place.posts as PlacePostRecord[] | undefined)?.find(item => item.id === req.params.postId);
  const visible = post && ((post.status || 'approved') === 'approved' || (!opts.approvedOnly && (post.authorId === authUser.id || canModerate(place, authUser))));
  if (!post || !visible) { res.status(404).json({ error: 'Post not found' }); return null; }
  post.likes = Array.isArray(post.likes) ? post.likes : [];
  post.comments = Array.isArray(post.comments) ? post.comments : [];
  return { authUser, kind, place, post };
}
const placePostOut = (post: PlacePostRecord) => post;
/**
 * Switch identity (Facebook style): the app sends x-page-id while the person uses Echat as one of
 * their Pages. Likes and comments on Page / Group posts are then made as that Page. Only someone who
 * can post as the Page (owner, admin, editor) gets this; anyone else acts as themselves.
 */
function actingPageOf(req: Request, authUser: { id: string; role?: string }): Page | null {
  const pageId = String(req.get('x-page-id') || '');
  if (!pageId) return null;
  const page = db.getPageById(pageId);
  return page && canPostAsPage(page, authUser) ? page : null;
}
function notifyPlaceActivity(kind: PlaceKind, place: Page | Group, post: PlacePostRecord, actor: { id: string; name: string; avatar?: string }, type: 'post_reaction' | 'post_comment', message: string) {
  if (post.authorId === actor.id || db.isBlockedBetween(post.authorId, actor.id)) return;
  // The owner's own posts follow the owner's switches for this Page / Group (New comment).
  if (post.authorId === place.ownerId && type === 'post_comment' && !ownerWants(place, 'comment')) return;
  const notification = db.addNotification({ userId: post.authorId, actorId: actor.id, type, message, link: placeLink(kind, place.id, post.id), read: false });
  socketManager.sendToUser(post.authorId, { type: 'new_notification', notification: populateNotification(notification) });
}

/** Edit my own post: text and photos (up to 10). Goes back to Pending when Post approval applies. The admin cannot edit. */
app.patch('/api/:kind(pages|groups)/:id/posts/:postId', (req: Request, res: Response) => {
  const found = findPlacePost(req, res);
  if (!found) return;
  const { authUser, kind, place, post } = found;
  if (post.authorId !== authUser.id) return res.status(403).json({ error: 'Only the person who posted can edit this post' });
  const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 5000) : post.content;
  const { images, error } = req.body?.images === undefined ? { images: post.images || (post.mediaUrl && post.mediaType !== 'video' ? [post.mediaUrl] : []), error: undefined } : readPostImages(req.body);
  if (error) return res.status(400).json({ error });
  if (!content && images.length === 0 && !(post.mediaType === 'video' && post.mediaUrl)) return res.status(400).json({ error: 'Post content or media required' });
  const postProblem = contentProblem(place, authUser, content, kind);
  if (postProblem) return res.status(400).json({ error: postProblem });
  post.content = content;
  if (req.body?.images !== undefined) {
    if (images.length) { post.images = images; post.mediaUrl = images[0]; post.mediaType = 'image'; }
    else { delete post.images; if (post.mediaType !== 'video') { delete post.mediaUrl; delete post.mediaType; } }
  }
  post.editedAt = Date.now();
  // Owner / admin and posts in places with approval OFF update at once; members' edits wait again.
  const needsApproval = !canModerate(place, authUser) && approvalOn(place) && !(kind === 'page' && !post.authorName);
  if (needsApproval && post.status !== 'pending') {
    post.status = 'pending';
    notifyPostApproval(place.ownerId, authUser.id, `Edited post waiting for approval in ${place.name}`, placeLink(kind, place.id));
  }
  db.savePlaceChanges();
  res.json(placePostOut(post));
});

/** Delete: the person who posted, or the page / group admin. */
app.delete('/api/:kind(pages|groups)/:id/posts/:postId', (req: Request, res: Response) => {
  const found = findPlacePost(req, res);
  if (!found) return;
  const { authUser, place, post } = found;
  if (post.authorId !== authUser.id && !canModerate(place, authUser)) return res.status(403).json({ error: 'You cannot delete this post' });
  (place as { posts: PlacePostRecord[] }).posts = (place.posts as PlacePostRecord[]).filter(item => item.id !== post.id);
  if (post.authorId !== authUser.id) logActivity(place, authUser, 'Deleted a post', post.authorName || place.name);
  if (place.pinnedPostId === post.id) delete place.pinnedPostId;
  db.savePlaceChanges();
  deletedContentIds.add(post.id);
  res.json({ success: true });
});

/** Like / unlike (sends the wanted state, so a retry never double-counts). */
app.post('/api/:kind(pages|groups)/:id/posts/:postId/like', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  const { authUser, kind, place, post } = found;
  const acting = actingPageOf(req, authUser);
  const likerId = acting?.id || authUser.id;
  const liked = typeof req.body?.liked === 'boolean' ? req.body.liked : !post.likes.includes(likerId);
  const had = post.likes.includes(likerId);
  if (liked && !had) post.likes.push(likerId);
  if (!liked && had) post.likes = post.likes.filter(id => id !== likerId);
  if (liked !== had) {
    db.savePlaceChanges();
    if (liked) notifyPlaceActivity(kind, place, post, authUser, 'post_reaction', `${acting?.name || authUser.name} liked your post in ${place.name}`);
  }
  res.json({ liked, likes: post.likes });
});

/** Who liked a post. */
app.get('/api/:kind(pages|groups)/:id/posts/:postId/likes', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  // Likes can be from people or from Pages (switch identity).
  res.json(found.post.likes.map(id => {
    const user = db.getUserById(id);
    if (user) return { id: user.id, name: user.name, avatar: user.avatar };
    const page = db.getPageById(id);
    return page ? { id: page.id, name: page.name, avatar: page.avatar || '', isPage: true } : null;
  }).filter(Boolean));
});

/** Comment or reply (parentId = the comment being answered). */
app.post('/api/:kind(pages|groups)/:id/posts/:postId/comments', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  const { authUser, kind, place, post } = found;
  // One tap = one comment (same as Home): a retry with the same id gets the saved comment back.
  const clientCommentId = clientContentId(req.body?.clientCommentId, 'pc_');
  if (clientCommentId) {
    if (deletedContentIds.has(clientCommentId)) return res.status(410).json({ error: 'This comment was deleted.', code: 'deleted' });
    const existing = post.comments.find(item => item.id === clientCommentId);
    if (existing) return existing.authorId === authUser.id ? res.status(201).json(existing) : res.status(409).json({ error: 'Please try again.', code: 'id-taken' });
  }
  const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 2000) : '';
  if (!content) return res.status(400).json({ error: 'Write a comment first' });
  // Who can comment: Pages everyone / followers / admins, Groups members / admins. Muted people wait.
  if (!canModerate(place, authUser)) {
    if (kind === 'page') {
      const who = (place as Page).whoCanComment || 'everyone';
      if (who === 'admins') return res.status(403).json({ error: 'Only page admins can comment here' });
      if (who === 'followers' && !((place as Page).followers || []).includes(authUser.id)) return res.status(403).json({ error: 'Follow this page to comment' });
    } else {
      const group = place as Group;
      if ((group.whoCanComment || 'members') === 'admins') return res.status(403).json({ error: 'Only group admins can comment here' });
      if (!group.members.includes(authUser.id)) return res.status(403).json({ error: 'Join this group to comment' });
    }
    const until = mutedUntil(place, authUser.id);
    if (until) return res.status(403).json({ error: `You are muted until ${new Date(until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` });
  }
  const commentProblem = contentProblem(place, authUser, content, kind);
  if (commentProblem) return res.status(400).json({ error: commentProblem });
  const parentId = typeof req.body?.parentId === 'string' && post.comments.some(comment => comment.id === req.body.parentId && !comment.parentId) ? req.body.parentId : undefined;
  // authorId stays the person (so they can edit / delete it); the name and picture are the Page's when acting as one.
  const acting = actingPageOf(req, authUser);
  const author = acting ? { id: authUser.id, name: acting.name, avatar: acting.avatar || '', pageId: acting.id } : { id: authUser.id, name: authUser.name, avatar: sharedAvatar(authUser) };
  const comment: Comment = { id: clientCommentId || ('pc_' + crypto.randomBytes(6).toString('hex')), postId: post.id, authorId: authUser.id, author, content, createdAt: Date.now(), likes: [], ...(parentId ? { parentId } : {}) };
  post.comments.push(comment);
  db.savePlaceChanges();
  notifyPlaceActivity(kind, place, post, authUser, 'post_comment', `${author.name} commented on your post in ${place.name}`);
  res.status(201).json(comment);
});

app.patch('/api/:kind(pages|groups)/:id/posts/:postId/comments/:commentId', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  const comment = found.post.comments.find(item => item.id === req.params.commentId);
  if (!comment) return res.status(404).json({ error: 'Comment not found' });
  if (comment.authorId !== found.authUser.id) return res.status(403).json({ error: 'You can only edit your own comment' });
  const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 2000) : '';
  if (!content) return res.status(400).json({ error: 'Write a comment first' });
  const editProblem = contentProblem(found.place, found.authUser, content, found.kind);
  if (editProblem) return res.status(400).json({ error: editProblem });
  comment.content = content;
  comment.editedAt = Date.now();
  db.savePlaceChanges();
  res.json(comment);
});

/** Delete a comment: its writer, the post's owner, or the page / group admin. Replies go with it. */
app.delete('/api/:kind(pages|groups)/:id/posts/:postId/comments/:commentId', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  const { authUser, place, post } = found;
  const comment = post.comments.find(item => item.id === req.params.commentId);
  if (!comment) return res.status(404).json({ error: 'Comment not found' });
  if (comment.authorId !== authUser.id && post.authorId !== authUser.id && !canModerate(place, authUser)) return res.status(403).json({ error: 'You cannot delete this comment' });
  post.comments = post.comments.filter(item => item.id !== comment.id && item.parentId !== comment.id);
  if (comment.authorId !== authUser.id && post.authorId !== authUser.id) logActivity(place, authUser, 'Deleted a comment', comment.author?.name);
  db.savePlaceChanges();
  deletedContentIds.add(comment.id);
  res.json({ success: true });
});

app.post('/api/:kind(pages|groups)/:id/posts/:postId/comments/:commentId/like', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  const comment = found.post.comments.find(item => item.id === req.params.commentId);
  if (!comment) return res.status(404).json({ error: 'Comment not found' });
  comment.likes = Array.isArray(comment.likes) ? comment.likes : [];
  const userId = actingPageOf(req, found.authUser)?.id || found.authUser.id;
  const liked = typeof req.body?.liked === 'boolean' ? req.body.liked : !comment.likes.includes(userId);
  const had = comment.likes.includes(userId);
  if (liked && !had) comment.likes.push(userId);
  if (!liked && had) comment.likes = comment.likes.filter(id => id !== userId);
  if (liked !== had) db.savePlaceChanges();
  res.json({ liked, likes: comment.likes });
});

/** Share to my profile / my page / a group I belong to (a copy "Shared from …"), or just count it (chat, copy link). */
app.post('/api/:kind(pages|groups)/:id/posts/:postId/share', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  const { authUser, kind, place, post } = found;
  const to = String(req.body?.to || '');
  const text = typeof req.body?.text === 'string' ? req.body.text.trim().slice(0, 2000) : '';
  if (kind === 'page' && (place as Page).whoCanShare === 'none' && !canModerate(place, authUser)) return res.status(403).json({ error: 'This page\'s posts can\'t be shared' });
  const shared = {
    kind, placeId: place.id, placeName: place.name, postId: post.id,
    authorName: kind === 'page' && !post.authorName ? place.name : String(post.authorName || 'Echat member'),
    authorAvatar: kind === 'page' && !post.authorName ? String(place.avatar || '') : String(post.authorAvatar || ''),
    content: post.content || '', images: (post.images?.length ? post.images : post.mediaUrl && post.mediaType !== 'video' ? [post.mediaUrl] : []).slice(0, 10), createdAt: post.createdAt
  };
  let result: unknown = null;
  if (to === 'profile') {
    result = db.createPost(authUser.id, text, undefined, undefined, undefined, 'public', { sharedFrom: shared });
  } else if (to === 'page' || to === 'group') {
    const targetId = String(req.body?.targetId || '');
    const target = to === 'page' ? db.getPageById(targetId) : db.getGroupById(targetId);
    if (!target) return res.status(404).json({ error: to === 'page' ? 'Page not found' : 'Group not found' });
    if (to === 'page' && !canPostAsPage(target, authUser)) return res.status(403).json({ error: 'You can only share to your own page' });
    if (to === 'group' && !(target as Group).members.includes(authUser.id) && !canModerate(target, authUser)) return res.status(403).json({ error: 'Join this group to share in it' });
    result = to === 'page'
      ? db.addPagePost(target.id, { authorId: authUser.id, content: text, sharedFrom: shared, status: 'approved' })
      : db.addGroupPost(target.id, { authorId: authUser.id, authorName: authUser.name, authorAvatar: sharedAvatar(authUser), content: text, sharedFrom: shared, status: canModerate(target, authUser) || !approvalOn(target) ? 'approved' : 'pending' });
  } else if (to !== 'chat' && to !== 'link') {
    return res.status(400).json({ error: 'Choose where to share' });
  }
  if ((to === 'profile' || to === 'page' || to === 'group') && !result) return res.status(503).json({ error: 'Sharing failed, try again' });
  // The count is the real number of saved shares (profile / Page / Group posts). Sending in a chat or
  // copying the link is not counted, so "N Shares" always matches the people in the list.
  db.savePlaceChanges();
  res.json({ sharesCount: post.sharesCount || 0, post: result, link: placeLink(kind, place.id, post.id), counted: to !== 'chat' && to !== 'link' });
});


/** "N Shares" on a Page / Group post: who shared it to a profile, Page or Group (only shares this viewer may see). */
app.get('/api/:kind(pages|groups)/:id/posts/:postId/shares', (req: Request, res: Response) => {
  const found = findPlacePost(req, res, { approvedOnly: true });
  if (!found) return;
  const { authUser, kind, place, post } = found;
  const matches = (shared?: { kind: string; placeId: string; postId: string }) => Boolean(shared && shared.kind === kind && shared.placeId === place.id && shared.postId === post.id);
  type ShareRow = { postId: string; createdAt: number; text: string; user: ReturnType<typeof db.sanitizeUser>; where: string };
  const rows: ShareRow[] = [];
  const person = (id: string) => { const user = db.getUserById(id); return user ? db.sanitizeUser(user, authUser.id) : null; };
  for (const item of db.getPosts(authUser.id)) if (matches(item.sharedFrom)) { const user = person(item.authorId); if (user) rows.push({ postId: item.id, createdAt: item.createdAt, text: (item.content || '').slice(0, 140), user, where: 'their profile' }); }
  for (const page of db.getPages()) for (const item of (page.posts || [])) if ((item.status || 'approved') === 'approved' && matches(item.sharedFrom) && canSeePlace('page', page, authUser)) { const user = person(item.authorId); if (user) rows.push({ postId: item.id, createdAt: item.createdAt, text: (item.content || '').slice(0, 140), user, where: page.name }); }
  for (const group of db.getGroups()) for (const item of (group.posts || [])) if ((item.status || 'approved') === 'approved' && matches(item.sharedFrom) && canSeePlace('group', group, authUser) && (group.privacy === 'public' || group.members.includes(authUser.id))) { const user = person(item.authorId); if (user) rows.push({ postId: item.id, createdAt: item.createdAt, text: (item.content || '').slice(0, 140), user, where: group.name }); }
  rows.sort((a, b) => b.createdAt - a.createdAt);
  res.json({ shares: rows.slice(0, 200), total: post.sharesCount || 0 });
});

// ----- Page / Group settings, team roles, members, security, pinned post (Settings screen) -----
type PlaceUser = { id: string; name: string; avatar: string };
const userBrief = (id: string): PlaceUser => { const user = db.getUserById(id); return { id, name: user?.name || 'Echat member', avatar: user?.avatar || '' }; };
function loadPlace(req: Request, res: Response) {
  const authUser = getAuthUser(req);
  if (!authUser) { res.status(401).json({ error: 'Not authenticated' }); return null; }
  const kind = kindOf(req.params.kind);
  const place = kind === 'page' ? db.getPageById(req.params.id) : db.getGroupById(req.params.id);
  if (!place) { res.status(404).json({ error: kind === 'page' ? 'Page not found' : 'Group not found' }); return null; }
  return { authUser, kind, place, noun: kind === 'page' ? 'page' : 'group' };
}
const placeVerificationStatus = (place: Page | Group) => place.isVerified ? (place.verifiedBy === 'paid' ? 'paid' : 'verified') : place.verificationRequestedAt ? 'pending' : 'not_verified';
function notifyPlaceUser(userId: string, actorId: string, message: string, link: string) {
  const notification = db.addNotification({ userId, actorId, type: 'announcement', message, link, read: false });
  socketManager.sendToUser(userId, { type: 'new_notification', notification: populateNotification(notification) });
}

/** Settings screen data for the team. Also the login alert: a new device (or a new admin) managing it tells the owner. */
app.get('/api/:kind(pages|groups)/:id/manage', (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, kind, place } = found;
  const level = levelOf(place, authUser);
  if (!canModerate(place, authUser)) return res.status(403).json({ error: `Only the ${found.noun} team can open settings` });
  const deviceId = String(req.get('x-device-id') || '').slice(0, 80);
  if (deviceId) {
    const known = place.knownDevices?.[authUser.id] || [];
    if (!known.includes(deviceId)) {
      place.knownDevices = { ...(place.knownDevices || {}), [authUser.id]: [...known, deviceId].slice(-20) };
      const device = deviceName(String(req.get('user-agent') || ''));
      const firstEver = known.length === 0 && place.ownerId === authUser.id;
      if (!firstEver) {
        logActivity(place, authUser, 'New login to manage', device);
        notifyPlaceUser(place.ownerId, authUser.id, place.ownerId === authUser.id ? `New login to your ${found.noun} ${place.name} from ${device}` : `${authUser.name} opened ${place.name} settings from ${device}`, placeLink(kind, place.id));
      }
      db.savePlaceChanges();
    }
  }
  const group = kind === 'group' ? place as Group : null;
  res.json({
    level,
    roles: Object.entries(place.roles || {}).map(([id, role]) => ({ ...userBrief(id), role })),
    blocked: (place.blocked || []).map(userBrief),
    banned: (place.banned || []).map(userBrief),
    muted: Object.entries(place.muted || {}).filter(([, until]) => until > Date.now()).map(([id, until]) => ({ ...userBrief(id), until })),
    pendingMembers: (group?.pendingMembers || []).map(userBrief),
    activity: canManage(place, authUser) ? (place.activity || []).slice(0, 200) : [],
    verificationStatus: placeVerificationStatus(place)
  });
});

const PAGE_CHOICES = { whoCanPost: ['everyone', 'admins', 'followers'], whoCanComment: ['everyone', 'followers', 'admins'], whoCanMessage: ['everyone', 'none'], whoCanTag: ['everyone', 'none'], whoCanShare: ['everyone', 'none'] } as const;
const GROUP_CHOICES = { privacy: ['public', 'private', 'hidden'], whoCanJoin: ['everyone', 'approval', 'invite'], whoCanInvite: ['admins', 'members'], whoCanPost: ['admins', 'members'], whoCanComment: ['members', 'admins'] } as const;
const SWITCHES = { page: ['postApproval', 'profanityFilter'], group: ['postApproval', 'profanityFilter', 'blockLinks', 'imageApproval'] } as const;

/** Save the settings (owner / admins). Only known fields with allowed values are saved. */
app.patch('/api/:kind(pages|groups)/:id/settings', (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, kind, place } = found;
  if (!canManage(place, authUser)) return res.status(403).json({ error: `Only the ${found.noun} owner or an admin can change settings` });
  const body = (req.body || {}) as Record<string, unknown>;
  const changed: string[] = [];
  const target = place as unknown as Record<string, unknown>;
  const set = (key: string, value: unknown) => { if (value !== undefined && JSON.stringify(target[key]) !== JSON.stringify(value)) { target[key] = value; changed.push(key); } };
  const text = (key: string, max: number) => typeof body[key] === 'string' ? (body[key] as string).trim().slice(0, max) : undefined;
  const name = text('name', 80);
  if (name !== undefined && name.length < 2) return res.status(400).json({ error: 'Name must be 2 to 80 characters' });
  set('name', name);
  set(kind === 'page' ? 'bio' : 'description', text(kind === 'page' ? 'bio' : 'description', 1000));
  set('category', text('category', 60));
  if (body.avatar !== undefined) set('avatar', cleanImageValue(body.avatar));
  if (body.cover !== undefined) set('cover', cleanImageValue(body.cover));
  if (kind === 'page') {
    const website = text('website', 200);
    if (website && !/^https?:\/\/[^\s.]+\.[^\s]+$/i.test(website)) return res.status(400).json({ error: 'Website must start with http:// or https://' });
    const email = text('email', 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email' });
    const phone = text('phone', 30);
    if (phone && !/^\+?[0-9 ()-]{6,20}$/.test(phone)) return res.status(400).json({ error: 'Enter a valid phone number' });
    set('website', website); set('email', email); set('phone', phone); set('location', text('location', 120));
  }
  const choices = kind === 'page' ? PAGE_CHOICES : GROUP_CHOICES;
  for (const [key, allowed] of Object.entries(choices)) {
    if (typeof body[key] === 'string' && (allowed as readonly string[]).includes(body[key] as string)) set(key, body[key]);
  }
  for (const key of SWITCHES[kind]) if (typeof body[key] === 'boolean') set(key, body[key]);
  if (body.notify && typeof body.notify === 'object') {
    const n = body.notify as Record<string, unknown>;
    set('notify', { enabled: n.enabled !== false, post: n.post !== false, comment: n.comment !== false, follower: n.follower !== false, message: n.message !== false });
  }
  if (changed.length) {
    logActivity(place, authUser, 'Changed settings', changed.join(', '));
    db.savePlaceChanges();
    socketManager.broadcast(kind === 'page' ? { type: 'page_updated', page: placeOut(place as Page, null) } : { type: 'group_updated', group: placeOut(place as Group, null) });
  }
  res.json(placeOut(place, authUser));
});

/** Members: block / unblock and remove (admins), ban / unban, mute / unmute, approve / decline join requests (moderators too). */
app.post('/api/:kind(pages|groups)/:id/members/:userId/:action(block|unblock|ban|unban|mute|unmute|approve|decline|remove)', (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, kind, place } = found;
  const { userId, action } = req.params;
  const adminOnly = ['block', 'unblock', 'remove'].includes(action);
  if (adminOnly ? !canManage(place, authUser) : !canModerate(place, authUser)) return res.status(403).json({ error: 'You can\'t do this' });
  if (!db.getUserById(userId)) return res.status(404).json({ error: 'User not found' });
  if (userId === place.ownerId || userId === authUser.id) return res.status(400).json({ error: 'You can\'t do this to yourself or the owner' });
  const rank = { owner: 4, admin: 3, moderator: 2, editor: 1, none: 0 } as const;
  if (rank[levelOf(place, { id: userId })] >= rank[levelOf(place, authUser)]) return res.status(403).json({ error: 'You can\'t do this to someone with the same or a higher role' });
  const group = kind === 'group' ? place as Group : null;
  const page = kind === 'page' ? place as Page : null;
  const pushOut = () => {
    if (group) { group.members = group.members.filter(id => id !== userId); group.pendingMembers = (group.pendingMembers || []).filter(id => id !== userId); }
    if (page) page.followers = page.followers.filter(id => id !== userId);
    if (place.roles?.[userId]) { const roles = { ...place.roles }; delete roles[userId]; place.roles = roles; }
  };
  const who = userBrief(userId).name;
  if (action === 'block') { place.blocked = [...new Set([...(place.blocked || []), userId])]; pushOut(); logActivity(place, authUser, 'Blocked', who); }
  if (action === 'unblock') { place.blocked = (place.blocked || []).filter(id => id !== userId); logActivity(place, authUser, 'Unblocked', who); }
  if (action === 'ban') { place.banned = [...new Set([...(place.banned || []), userId])]; pushOut(); logActivity(place, authUser, 'Banned', who); }
  if (action === 'unban') { place.banned = (place.banned || []).filter(id => id !== userId); logActivity(place, authUser, 'Unbanned', who); }
  if (action === 'remove') { pushOut(); logActivity(place, authUser, kind === 'group' ? 'Removed from group' : 'Removed follower', who); }
  if (action === 'mute') {
    const days = [1, 7, 30].includes(Number(req.body?.days)) ? Number(req.body.days) : 1;
    place.muted = { ...(place.muted || {}), [userId]: Date.now() + days * 24 * 60 * 60 * 1000 };
    logActivity(place, authUser, `Muted for ${days} day${days === 1 ? '' : 's'}`, who);
  }
  if (action === 'unmute') { const muted = { ...(place.muted || {}) }; delete muted[userId]; place.muted = muted; logActivity(place, authUser, 'Unmuted', who); }
  if (action === 'approve' || action === 'decline') {
    if (!group || !(group.pendingMembers || []).includes(userId)) return res.status(404).json({ error: 'No join request from this person' });
    group.pendingMembers = group.pendingMembers!.filter(id => id !== userId);
    if (action === 'approve' && !group.members.includes(userId)) group.members.push(userId);
    logActivity(place, authUser, action === 'approve' ? 'Approved member' : 'Declined member', who);
    notifyPlaceUser(userId, authUser.id, action === 'approve' ? `You are now a member of ${group.name}` : `Your request to join ${group.name} was declined`, groupLink(group.id));
  }
  db.savePlaceChanges();
  res.json({ success: true });
});

/** Give / remove a role. The owner manages admins; admins manage moderators and editors. Removing an admin needs the two-step check. */
app.post('/api/:kind(pages|groups)/:id/roles', async (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, kind, place } = found;
  const userId = String(req.body?.userId || '');
  const role = req.body?.role === null || req.body?.role === '' ? null : String(req.body?.role);
  const allowed = kind === 'page' ? ['admin', 'moderator', 'editor'] : ['admin', 'moderator'];
  if (role !== null && !allowed.includes(role)) return res.status(400).json({ error: 'Unknown role' });
  if (!db.getUserById(userId) || userId === place.ownerId) return res.status(400).json({ error: 'Choose someone else' });
  const current = place.roles?.[userId];
  const touchesAdmin = role === 'admin' || current === 'admin';
  if (touchesAdmin ? !isOwner(place, authUser) && !isDeveloperUser(authUser) : !canManage(place, authUser)) return res.status(403).json({ error: touchesAdmin ? 'Only the owner can add or remove admins' : 'Only the owner or an admin can change roles' });
  if (current === 'admin' && role !== 'admin' && !(await hasRecentLogin(req, authUser))) return res.status(401).json(REAUTH_ERROR);
  if ((place.blocked || []).includes(userId) || (place.banned || []).includes(userId)) return res.status(400).json({ error: 'Unblock this person first' });
  const roles = { ...(place.roles || {}) };
  if (role) roles[userId] = role as 'admin' | 'moderator' | 'editor'; else delete roles[userId];
  place.roles = roles;
  const who = userBrief(userId).name;
  logActivity(place, authUser, role ? `Made ${role}` : `Removed ${current || 'role'}`, who);
  if (role) notifyPlaceUser(userId, authUser.id, `You are now ${role === 'admin' ? 'an admin' : `a ${role}`} of ${place.name}`, placeLink(kind, place.id));
  db.savePlaceChanges();
  res.json({ success: true, roles: Object.entries(place.roles).map(([id, value]) => ({ ...userBrief(id), role: value })) });
});

/** Transfer ownership (owner only, two-step check). The old owner stays as an admin. */
app.post('/api/:kind(pages|groups)/:id/transfer', async (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, kind, place } = found;
  if (!isOwner(place, authUser)) return res.status(403).json({ error: 'Only the owner can transfer ownership' });
  if (!(await hasRecentLogin(req, authUser))) return res.status(401).json(REAUTH_ERROR);
  const newOwner = db.getUserById(String(req.body?.userId || ''));
  if (!newOwner || newOwner.id === authUser.id) return res.status(400).json({ error: 'Choose the new owner' });
  const roles = { ...(place.roles || {}) };
  delete roles[newOwner.id];
  roles[authUser.id] = 'admin';
  place.roles = roles;
  place.ownerId = newOwner.id;
  place.ownerName = newOwner.name;
  if (kind === 'group' && !(place as Group).members.includes(newOwner.id)) (place as Group).members.push(newOwner.id);
  logActivity(place, authUser, 'Transferred ownership', newOwner.name);
  notifyPlaceUser(newOwner.id, authUser.id, `You are now the owner of ${place.name}`, placeLink(kind, place.id));
  db.savePlaceChanges();
  res.json(placeOut(place, authUser));
});

/** Danger zone: the owner deletes it (type the name + two-step check). Posts and followers / members go with it. */
app.delete('/api/:kind(pages|groups)/:id', async (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, kind, place } = found;
  if (!isOwner(place, authUser)) return res.status(403).json({ error: `Only the owner can delete this ${found.noun}` });
  if (String(req.body?.confirmName || '').trim().toLowerCase() !== place.name.trim().toLowerCase()) return res.status(400).json({ error: `Type the ${found.noun} name exactly to confirm` });
  if (!(await hasRecentLogin(req, authUser))) return res.status(401).json(REAUTH_ERROR);
  db.removePlace(kind, place.id);
  db.addAuditLog({ actorId: authUser.id, actorName: authUser.name, action: `${kind}.delete`, targetType: kind, targetId: place.id, targetName: place.name });
  socketManager.broadcast(kind === 'page' ? { type: 'page_deleted', pageId: place.id } : { type: 'group_deleted', groupId: place.id });
  res.json({ success: true });
});

/** Pin one post to the top (owner / admins). Pinning a new one replaces the old one. */
app.post('/api/:kind(pages|groups)/:id/posts/:postId/pin', (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, place } = found;
  if (!canManage(place, authUser)) return res.status(403).json({ error: 'Only the owner or an admin can pin posts' });
  const post = (place.posts as { id: string; status?: string }[]).find(item => item.id === req.params.postId);
  if (!post || (post.status || 'approved') !== 'approved') return res.status(404).json({ error: 'Post not found' });
  const pinned = req.body?.pinned !== false;
  if (pinned) place.pinnedPostId = post.id; else if (place.pinnedPostId === post.id) delete place.pinnedPostId;
  logActivity(place, authUser, pinned ? 'Pinned a post' : 'Unpinned a post');
  db.savePlaceChanges();
  res.json({ pinnedPostId: place.pinnedPostId || null });
});

/** Owner hides it from lists and Search for now (people with the link, members and followers still see it). */
app.post('/api/:kind(pages|groups)/:id/hide', (req: Request, res: Response) => {
  const found = loadPlace(req, res);
  if (!found) return;
  const { authUser, place } = found;
  if (!isOwner(place, authUser)) return res.status(403).json({ error: `Only the owner can hide this ${found.noun}` });
  place.hidden = req.body?.hidden === true;
  logActivity(place, authUser, place.hidden ? 'Hid from Search' : 'Showed in Search again');
  db.savePlaceChanges();
  res.json({ hidden: place.hidden });
});

/** Invite someone (Hidden / Invite-only groups need it). Who can invite: admins only or all members. */
app.post('/api/groups/:id/invite', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const group = db.getGroupById(req.params.id);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const allowed = canModerate(group, authUser) || ((group.whoCanInvite || 'members') === 'members' && group.members.includes(authUser.id));
  if (!allowed) return res.status(403).json({ error: 'Only group admins can invite people' });
  const invitee = db.getUserById(String(req.body?.userId || ''));
  if (!invitee) return res.status(404).json({ error: 'User not found' });
  if (isShutOut(group, invitee.id)) return res.status(400).json({ error: 'This person is blocked from the group' });
  if (group.members.includes(invitee.id)) return res.json({ success: true, already: true });
  group.invited = [...new Set([...(group.invited || []), invitee.id])];
  db.savePlaceChanges();
  notifyPlaceUser(invitee.id, authUser.id, `${authUser.name} invited you to join ${group.name}`, groupLink(group.id));
  res.json({ success: true });
});

/** Report a Page / Group (or one of its members) to the Echat admin. */
const PLACE_REPORT_REASONS = ['spam', 'fake', 'hate', 'scam', 'adult', 'other'];
app.post('/api/:kind(pages|groups)/:id/report', (req: Request, res: Response) => {
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const kind = kindOf(req.params.kind);
  const place = kind === 'page' ? db.getPageById(req.params.id) : db.getGroupById(req.params.id);
  if (!place) return res.status(404).json({ error: kind === 'page' ? 'Page not found' : 'Group not found' });
  const reason = String(req.body?.reason || '');
  if (!PLACE_REPORT_REASONS.includes(reason)) return res.status(400).json({ error: 'Choose a reason' });
  const target = typeof req.body?.targetUserId === 'string' ? db.getUserById(req.body.targetUserId) : undefined;
  const already = db.listPlaceReports().some(item => item.status === 'open' && item.placeId === place.id && item.reporterId === authUser.id && (item.targetUserId || '') === (target?.id || ''));
  if (!already) db.addPlaceReport({ kind, placeId: place.id, placeName: place.name, reporterId: authUser.id, reporterName: authUser.name, reason, note: String(req.body?.note || '').trim().slice(0, 500), ...(target ? { targetUserId: target.id, targetUserName: target.name } : {}) });
  res.json({ success: true });
});

// ----- Echat admin (super admin): reports, warn, delete to Trash (30 days), restore -----
app.get('/api/admin/place-reports', (req: Request, res: Response) => {
  if (!requireDeveloper(req, res)) return;
  res.json(db.listPlaceReports().slice(0, 500));
});
app.post('/api/admin/place-reports/:id/close', (req: Request, res: Response) => {
  if (!requireDeveloper(req, res)) return;
  res.json({ success: db.closePlaceReport(req.params.id) });
});
app.post('/api/admin/place-moderation/:kind(pages|groups)/:id/:action(warn|delete)', (req: Request, res: Response) => {
  const admin = requireDeveloper(req, res);
  if (!admin) return;
  const kind = kindOf(req.params.kind);
  const place = kind === 'page' ? db.getPageById(req.params.id) : db.getGroupById(req.params.id);
  if (!place) return res.status(404).json({ error: kind === 'page' ? 'Page not found' : 'Group not found' });
  const note = String(req.body?.note || '').trim().slice(0, 500);
  const Noun = kind === 'page' ? 'Page' : 'Group';
  if (req.params.action === 'warn') {
    if (!note) return res.status(400).json({ error: 'Write the warning' });
    notifyPlaceUser(place.ownerId, admin.id, `Warning from Echat about your ${Noun} ${place.name}: ${note}`, placeLink(kind, place.id));
    db.addAuditLog({ actorId: admin.id, actorName: admin.name, action: `${kind}.warn`, targetType: kind, targetId: place.id, targetName: place.name, details: note });
    return res.json({ success: true });
  }
  const reasons: Record<string, string> = { spam: 'Spam', scam: 'Scam', fake: `Fake ${Noun}`, hate: 'Hate Speech', adult: 'Adult Content', other: 'Other' };
  const reason = reasons[String(req.body?.reason || '')];
  if (!reason) return res.status(400).json({ error: 'Choose a reason' });
  const item = db.trashPlace(kind, place.id, admin.id, reason, note);
  if (!item) return res.status(404).json({ error: 'Not found' });
  notifyPlaceUser(place.ownerId, admin.id, `Your ${Noun} ${place.name} was deleted by Echat Admin for ${reason}${note ? `: ${note}` : ''}`, kind === 'page' ? '/pages' : '/groups');
  db.addAuditLog({ actorId: admin.id, actorName: admin.name, action: `${kind}.trash`, targetType: kind, targetId: place.id, targetName: place.name, details: `${reason}${note ? `: ${note}` : ''}` });
  socketManager.broadcast(kind === 'page' ? { type: 'page_deleted', pageId: place.id } : { type: 'group_deleted', groupId: place.id });
  res.json({ success: true, trash: { id: item.id, kind: item.kind, placeName: item.placeName, deletedAt: item.deletedAt, reason: item.reason, note: item.note } });
});
app.get('/api/admin/place-trash', (req: Request, res: Response) => {
  if (!requireDeveloper(req, res)) return;
  res.json(db.listPlaceTrash().map(item => ({ id: item.id, kind: item.kind, placeName: item.placeName, ownerId: item.ownerId, ownerName: userBrief(item.ownerId).name, deletedAt: item.deletedAt, reason: item.reason, note: item.note, avatar: (item.place as { avatar?: string }).avatar || '' })));
});
app.post('/api/admin/place-trash/:id/restore', (req: Request, res: Response) => {
  const admin = requireDeveloper(req, res);
  if (!admin) return;
  const item = db.restorePlace(req.params.id);
  if (!item) return res.status(404).json({ error: 'Not in Trash (or older than 30 days)' });
  notifyPlaceUser(item.ownerId, admin.id, `Your ${item.kind === 'page' ? 'Page' : 'Group'} ${item.placeName} was restored by Echat Admin`, item.kind === 'page' ? pageLink(String((item.place as { id: string }).id)) : groupLink(String((item.place as { id: string }).id)));
  db.addAuditLog({ actorId: admin.id, actorName: admin.name, action: `${item.kind}.restore`, targetType: item.kind, targetId: String((item.place as { id: string }).id), targetName: item.placeName });
  res.json({ success: true });
});

// ----- Page / Group verification (blue badge): only the main admin verifies or removes it -----
app.post('/api/admin/place-verification/:kind/:id', async (req: Request, res: Response) => {
  const admin = requireDeveloper(req, res);
  if (!admin) return;
  const kind = req.params.kind === 'pages' ? 'page' : req.params.kind === 'groups' ? 'group' : null;
  if (!kind) return res.status(404).json({ error: 'Not found' });
  if (typeof req.body?.verified !== 'boolean') return res.status(400).json({ error: 'verified must be true or false' });
  if (req.body.verified === false && !(await hasRecentLogin(req, admin))) return res.status(401).json(REAUTH_ERROR);
  const place = db.setPlaceVerified(kind, req.params.id, req.body.verified, admin.id);
  if (!place) return res.status(404).json({ error: kind === 'page' ? 'Page not found' : 'Group not found' });
  const forAll = placeOut(place, null);
  socketManager.broadcast(kind === 'page' ? { type: 'page_updated', page: forAll } : { type: 'group_updated', group: forAll });
  if (req.body.verified && place.ownerId !== admin.id) {
    const notification = db.addNotification({ userId: place.ownerId, actorId: admin.id, type: 'announcement', message: `Your ${kind} ${place.name} is now verified`, link: kind === 'page' ? pageLink(place.id) : groupLink(place.id), read: false });
    socketManager.sendToUser(place.ownerId, { type: 'new_notification', notification: populateNotification(notification) });
  }
  db.addAuditLog({ actorId: admin.id, actorName: admin.name, action: req.body.verified ? `verified ${kind}` : `removed ${kind} verification`, targetType: kind, targetId: place.id, targetName: place.name });
  res.json(forAll);
});

/** The owner asks the admin for the blue badge (status "Pending" in the Admin Dashboard). */
app.post('/api/:kind/:id/request-verification', (req: Request, res: Response, next: express.NextFunction) => {
  const kind = req.params.kind === 'pages' ? 'page' : req.params.kind === 'groups' ? 'group' : null;
  if (!kind) return next();
  const authUser = getAuthUser(req);
  if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
  const current = kind === 'page' ? db.getPageById(req.params.id) : db.getGroupById(req.params.id);
  if (!current) return res.status(404).json({ error: kind === 'page' ? 'Page not found' : 'Group not found' });
  if (current.ownerId !== authUser.id) return res.status(403).json({ error: `Only the ${kind} owner can ask for verification` });
  const place = db.requestPlaceVerification(kind, current.id)!;
  res.json(placeOut(place, authUser));
});

// ----------------- LISTING IMAGE UPLOADS (Jobs + Events) -----------------
// Jobs and Events accept one photo sent as multipart/form-data (field "image").
// Stored exactly like /api/upload: local UPLOADS_DIR + durable copy via db.putFile.
const LISTING_IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_LISTING_IMAGE_BYTES = 5 * 1024 * 1024;
const listingRawParser = express.raw({ type: 'multipart/form-data', limit: MAX_LISTING_IMAGE_BYTES + 512 * 1024 });
const listingMultipart = (req: Request, res: Response, next: express.NextFunction) => {
  listingRawParser(req, res, (err?: unknown) => {
    if (err) return res.status(413).json({ error: 'Photo must be 5 MB or smaller' });
    next();
  });
};

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Detect the real image type from the file's first bytes (never trust the client-provided type). */
function sniffListingImage(buf: Buffer): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Reads text fields + optional image from a multipart body, or text fields from a JSON body. */
async function readListingForm(req: Request): Promise<{ fields: Record<string, string>; image: File | null }> {
  const contentType = String(req.headers['content-type'] || '');
  const fields: Record<string, string> = {};
  if (contentType.toLowerCase().startsWith('multipart/form-data') && Buffer.isBuffer(req.body)) {
    let form: FormData;
    try {
      form = await new globalThis.Request('http://localhost/listing', {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: new Uint8Array(req.body)
      }).formData();
    } catch {
      throw new HttpError(400, 'Could not read the submitted form');
    }
    let image: File | null = null;
    for (const [key, value] of form.entries()) {
      if (typeof value === 'string') fields[key] = value;
      else if (key === 'image' && value.size > 0) image = value;
    }
    return { fields, image };
  }
  const body = (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) ? req.body as Record<string, unknown> : {};
  for (const [key, value] of Object.entries(body)) if (typeof value === 'string') fields[key] = value;
  return { fields, image: null };
}

async function saveListingImage(file: File): Promise<string> {
  if (file.size > MAX_LISTING_IMAGE_BYTES) throw new HttpError(413, 'Photo must be 5 MB or smaller');
  const buffer = Buffer.from(await file.arrayBuffer());
  const mime = sniffListingImage(buffer);
  if (!mime) throw new HttpError(415, 'Photo must be a JPG, PNG or WEBP image');
  const fileName = `${crypto.randomUUID()}.${LISTING_IMAGE_EXT[mime]}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, fileName), buffer);
  try {
    await db.putFile(fileName, mime, buffer); // durable copy (MongoDB), if configured
  } catch (err) {
    console.error('[Echat] Could not store listing photo durably (kept on local disk only):', err);
  }
  return `/uploads/${fileName}`;
}

const clean = (value: string | undefined, max: number) => (value ?? '').trim().slice(0, max);
const canManageListing = (user: { id: string } | null, ownerId: string) => Boolean(user && (user.id === ownerId || isAdminUser(user)));
const sendListingError = (res: Response, e: unknown) => {
  if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
  res.status(500).json({ error: e instanceof Error ? e.message : 'Request failed' });
};

/** "2026-12-01" + "18:30" -> "2026-12-01T18:30". Also accepts a full datetime-local value. */
function combineEventDate(date: string, time: string): string | null {
  const d = date.trim();
  const t = time.trim();
  const value = /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T${/^\d{2}:\d{2}$/.test(t) ? t : '00:00'}` : d;
  return value && !Number.isNaN(Date.parse(value)) ? value : null;
}

// ----------------- EVENTS: EDIT / DELETE -----------------
app.put('/api/events/:id', listingMultipart, async (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const event = db.getEventById(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    if (!canManageListing(authUser, event.ownerId)) return res.status(403).json({ error: 'Only the organizer or an admin can edit this event' });

    const { fields, image } = await readListingForm(req);
    const updates: Parameters<typeof db.updateEvent>[1] = {};
    if (fields.title !== undefined) {
      const title = clean(fields.title, 150);
      if (!title) return res.status(400).json({ error: 'Event title is required' });
      updates.title = title;
    }
    if (fields.date !== undefined) {
      const date = combineEventDate(fields.date, fields.time ?? '');
      if (!date) return res.status(400).json({ error: 'A valid event date is required' });
      updates.date = date;
      updates.time = clean(fields.time, 5);
    }
    if (fields.location !== undefined) updates.location = clean(fields.location, 200) || 'Online';
    if (fields.description !== undefined) updates.description = clean(fields.description, 5000);
    if (fields.organizer !== undefined) updates.organizer = clean(fields.organizer, 150);
    if (fields.contactInfo !== undefined) updates.contactInfo = clean(fields.contactInfo, 300);
    if (image) updates.cover = await saveListingImage(image);
    else if (fields.removeImage === 'true') updates.cover = '';

    const updated = db.updateEvent(event.id, updates);
    socketManager.broadcast({ type: 'event_updated', event: updated });
    res.json(updated);
  } catch (e) {
    sendListingError(res, e);
  }
});

app.delete('/api/events/:id', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const event = db.getEventById(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    if (!canManageListing(authUser, event.ownerId)) return res.status(403).json({ error: 'Only the organizer or an admin can delete this event' });
    db.deleteEvent(event.id);
    socketManager.broadcast({ type: 'event_deleted', eventId: event.id });
    res.json({ success: true });
  } catch (e) {
    sendListingError(res, e);
  }
});

// ----------------- JOBS ROUTES -----------------
const JOB_TYPES = ['Full-time', 'Part-time', 'Remote', 'Contract'] as const;
type JobTypeValue = typeof JOB_TYPES[number];
const isJobType = (value: string): value is JobTypeValue => (JOB_TYPES as readonly string[]).includes(value);

app.get('/api/jobs', (_req: Request, res: Response) => {
  try {
    res.json(db.getJobs());
  } catch (e) {
    sendListingError(res, e);
  }
});

app.get('/api/jobs/:id', (req: Request, res: Response) => {
  const job = db.getJobById(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

app.post('/api/jobs', listingMultipart, async (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const { fields, image } = await readListingForm(req);
    const title = clean(fields.title, 150);
    const company = clean(fields.company, 150);
    const type = clean(fields.type, 20);
    if (!title) return res.status(400).json({ error: 'Job title is required' });
    if (!company) return res.status(400).json({ error: 'Company is required' });
    if (!isJobType(type)) return res.status(400).json({ error: 'Choose a job type: Full-time, Part-time, Remote or Contract' });

    const job = db.createJob({
      title,
      company,
      type,
      location: clean(fields.location, 150) || 'Not specified',
      salary: clean(fields.salary, 100) || 'Negotiable',
      description: clean(fields.description, 5000),
      contactInfo: clean(fields.contactInfo, 300),
      image: image ? await saveListingImage(image) : '',
      ownerId: authUser.id,
      ownerName: authUser.name
    });
    res.status(201).json(job);
  } catch (e) {
    sendListingError(res, e);
  }
});

app.put('/api/jobs/:id', listingMultipart, async (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const job = db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    if (!canManageListing(authUser, job.ownerId)) return res.status(403).json({ error: 'Only the job owner or an admin can edit this job' });

    const { fields, image } = await readListingForm(req);
    const updates: Parameters<typeof db.updateJob>[1] = {};
    if (fields.title !== undefined) {
      const title = clean(fields.title, 150);
      if (!title) return res.status(400).json({ error: 'Job title is required' });
      updates.title = title;
    }
    if (fields.company !== undefined) {
      const company = clean(fields.company, 150);
      if (!company) return res.status(400).json({ error: 'Company is required' });
      updates.company = company;
    }
    if (fields.type !== undefined) {
      const type = clean(fields.type, 20);
      if (!isJobType(type)) return res.status(400).json({ error: 'Choose a job type: Full-time, Part-time, Remote or Contract' });
      updates.type = type;
    }
    if (fields.location !== undefined) updates.location = clean(fields.location, 150) || 'Not specified';
    if (fields.salary !== undefined) updates.salary = clean(fields.salary, 100) || 'Negotiable';
    if (fields.description !== undefined) updates.description = clean(fields.description, 5000);
    if (fields.contactInfo !== undefined) updates.contactInfo = clean(fields.contactInfo, 300);
    if (image) updates.image = await saveListingImage(image);
    else if (fields.removeImage === 'true') updates.image = '';

    res.json(db.updateJob(job.id, updates));
  } catch (e) {
    sendListingError(res, e);
  }
});

app.delete('/api/jobs/:id', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });
    const job = db.getJobById(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    if (!canManageListing(authUser, job.ownerId)) return res.status(403).json({ error: 'Only the job owner or an admin can delete this job' });
    db.deleteJob(job.id);
    res.json({ success: true });
  } catch (e) {
    sendListingError(res, e);
  }
});

// ----------------- EVENTS ROUTES -----------------
app.get('/api/events', (_req: Request, res: Response) => {
  try {
    const events = db.getEvents();
    res.json(events);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/events/:id', (req: Request, res: Response) => {
  try {
    const event = db.getEventById(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found' });
    res.json(event);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/events', listingMultipart, async (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    // New Events form: multipart with an optional uploaded photo. Older clients keep sending JSON.
    if (Buffer.isBuffer(req.body)) {
      const { fields, image } = await readListingForm(req);
      const title = clean(fields.title, 150);
      if (!title) return res.status(400).json({ error: 'Event title is required' });
      const date = combineEventDate(fields.date ?? '', fields.time ?? '');
      if (!date) return res.status(400).json({ error: 'A valid event date is required' });
      const created = db.createEvent({
        title,
        date,
        time: clean(fields.time, 5),
        location: clean(fields.location, 200) || 'Online',
        description: clean(fields.description, 5000),
        organizer: clean(fields.organizer, 150),
        contactInfo: clean(fields.contactInfo, 300),
        cover: image ? await saveListingImage(image) : '',
        keepEmptyCover: true,
        ownerId: authUser.id,
        ownerName: authUser.name
      });
      socketManager.broadcast({ type: 'event_created', event: created });
      return res.status(201).json(created);
    }

    const { title, date, location, cover, description } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: 'Event title is required' });
    if (!date) return res.status(400).json({ error: 'Event date is required' });

    const newEvent = db.createEvent({
      title: title.trim(),
      date,
      location: location?.trim() || 'Online',
      cover: cover?.trim() || '',
      description: description?.trim() || '',
      ownerId: authUser.id,
      ownerName: authUser.name
    });

    socketManager.broadcast({ type: 'event_created', event: newEvent });
    res.status(201).json(newEvent);
  } catch (e) {
    sendListingError(res, e);
  }
});

app.post('/api/events/:id/going', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const updated = db.toggleEventGoing(req.params.id, authUser.id);
    if (!updated) return res.status(404).json({ error: 'Event not found' });

    socketManager.broadcast({ type: 'event_updated', event: updated });
    res.json(updated);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/events/:id/interested', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) return res.status(401).json({ error: 'Not authenticated' });

    const updated = db.toggleEventInterested(req.params.id, authUser.id);
    if (!updated) return res.status(404).json({ error: 'Event not found' });

    socketManager.broadcast({ type: 'event_updated', event: updated });
    res.json(updated);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ----------------- USER PROFILE & SETTINGS ROUTES -----------------
app.post('/api/users/:id/change-password', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser || authUser.id !== req.params.id) {
      return res.status(403).json({ error: 'Unauthorized to change this password' });
    }

    const { currentPassword, newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }

    // Verify current password if user had one
    if (authUser.passwordHash && !verifyPassword(currentPassword, authUser.passwordHash)) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    db.updateUser(authUser.id, { passwordHash: hashPassword(newPassword) });
    res.json({ success: true, message: 'Password updated successfully' });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/users/:id', (req: Request, res: Response) => {
  try {
    const authUser = getAuthUser(req);
    if (!authUser || (authUser.id !== req.params.id && !isDeveloperUser(authUser))) {
      return res.status(403).json({ error: 'Unauthorized to delete this account' });
    }

    const victim = db.getUserById(req.params.id);
    if (!victim) return res.status(404).json({ error: 'User not found' });
    if (victim.role === 'developer' || isDeveloperUser(victim)) {
      return res.status(400).json({ error: 'The administrator account cannot be deleted' });
    }

    const success = db.deleteUser(req.params.id);
    if (!success) return res.status(400).json({ error: 'Failed to delete account' });
    if (authUser.id !== req.params.id) audit(authUser, 'user.delete', { type: 'user', id: victim.id, name: victim.name });

    socketManager.broadcast({ type: 'user_deleted', userId: req.params.id });
    res.json({ success: true, message: 'Account permanently deleted' });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

// ----------------- VITE & SERVER STARTUP -----------------
async function startServer() {
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Clear corrupted vite cache if present
  try {
    const viteCachePath = path.resolve(process.cwd(), 'node_modules', '.vite');
    if (fs.existsSync(viteCachePath)) {
      try {
        const metaFile = path.resolve(viteCachePath, 'deps', '_metadata.json');
        if (fs.existsSync(metaFile)) {
          JSON.parse(fs.readFileSync(metaFile, 'utf-8'));
        }
      } catch {
        fs.rmSync(viteCachePath, { recursive: true, force: true });
        console.info('[Echat] Cleared corrupted vite cache');
      }
    }
  } catch {
    // ignore
  }

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        fs: {
          strict: false,
        },
      },
      optimizeDeps: {
        force: false,
      },
      appType: 'spa'
    });

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Central error handler: never leak stack traces, always answer JSON.
  app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    // Firestore daily read quota used up: say so plainly (nothing is lost) and when to try again.
    if (isQuotaError(err)) {
      firestoreGuard.reportQuota();
      res.setHeader('Retry-After', String(Math.max(60, Math.round((nextQuotaReset() - Date.now()) / 1000))));
      return res.status(503).json({ error: 'This part of Echat is busy right now. Nothing is lost. Please try again later.', code: 'quota-exhausted' });
    }
    const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 500;
    if (status >= 500) console.error('[Echat] Unhandled error:', err);
    // Details stay in the server log; people only see a plain message.
    res.status(status).json({
      error: status === 413 ? 'File or request is too large' : status < 500 ? 'Bad request' : 'Something went wrong on Echat. Please try again in 1 minute.'
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.info(`[Echat] Listening on ${PORT}`);
  });
  // Privacy > Calls copies for the Firestore rules: everyone who limits calls (a minute after start).
  setTimeout(() => void callPrivacyMirror.backfill(db.getUsers(true)).catch(error => console.warn('[CallPrivacy] Backfill failed:', error)), 60 * 1000).unref?.();
  // No stock / AI faces: clear demo portraits and generated pictures from accounts (real photos stay).
  try { const cleared = db.clearPlaceholderAvatars(); if (cleared) console.info(`[Echat] Removed ${cleared} stock / generated avatars`); } catch (error) { console.warn('[Echat] Avatar clean-up failed', error); }
  // Paid blue ticks: remove the ones past 30 days, now and every hour.
  expirePaidTicks();
  setInterval(expirePaidTicks, 60 * 60 * 1000).unref?.();

  // Firestore housekeeping (free tier = limited reads per day). Every job goes through firestoreGuard:
  // one run at a time, and all of them pause until the daily reset when the quota is used up (no retry
  // storms). First runs wait a while after start, so several deploys in a row don't each repeat them.
  // Story viewers: deleted with the story (24 hours), checked every 3 hours in small batches.
  const cleanStoryViews = () => void firestoreGuard.run('Stories', () => deleteExpiredStoryViews(firestore))
    .then(count => { if (count) console.info(`[Stories] Deleted ${count} expired story views.`); });
  setTimeout(cleanStoryViews, 10 * 60 * 1000).unref?.();
  setInterval(cleanStoryViews, 3 * 60 * 60 * 1000).unref?.();

  // Old "updated their profile picture" posts → keep only each person's newest. Safety net, weekly at most.
  const cleanPhotoPosts = () => void firestoreGuard.run('Photos', () => removeDuplicateProfilePhotoPostsIfDue(firestore))
    .then(count => { if (count !== null) console.info(`[Photos] Removed ${count} old profile-picture posts. Cloudinary delete: ${cloudinaryDeleteConfigured() ? 'on' : 'off (set CLOUDINARY_API_KEY + CLOUDINARY_API_SECRET)'}`); });
  setTimeout(cleanPhotoPosts, 20 * 60 * 1000).unref?.();
  setInterval(cleanPhotoPosts, 24 * 60 * 60 * 1000).unref?.();

  // Marketplace listings: one server copy for every phone (open apps are told when something changes).
  marketMirror = startMarketListingsMirror({ firestore, guard: firestoreGuard, announce: version => socketManager.broadcast({ type: 'market_listings_changed', version }) });

  // Bind Render's port before starting the existing database initialization.
  void Promise.resolve(db.init()).then(() => {
    // Disappearing messages: every minute, delete the ones whose time is up (for both people).
    setInterval(() => {
      void db.deleteExpiredDirectMessages(Date.now()).then(gone => {
        const byUser = new Map<string, string[]>();
        for (const m of gone) for (const uid of [m.senderId, m.receiverId]) byUser.set(uid, [...(byUser.get(uid) || []), m._id]);
        byUser.forEach((ids, uid) => socketManager.sendToUser(uid, { type: 'direct_messages_expired', ids }));
      }).catch(error => console.warn('[Chat] Disappearing messages sweep failed:', error instanceof Error ? error.message : error));
    }, 60_000).unref?.();
    // Share counts = real shared posts (older counts included taps on outside-app links).
    const recount = (when: string) => { try { const changed = db.recountShares(); if (changed) console.info(`[Shares] Recounted ${changed} posts (${when}).`); } catch (error) { console.warn('[Shares] Recount failed:', error instanceof Error ? error.message : error); } };
    void db.ready.then(() => recount('start'));
    // Old version kept serving while this one loaded: add whatever it saved meanwhile (only adds).
    for (const delay of [30_000, 90_000, 240_000]) {
      setTimeout(() => { void db.catchUpFromStore().then(() => recount('catch-up')).catch(error => console.warn('[DB] Catch-up after update failed:', error instanceof Error ? error.message : error)); }, delay).unref?.();
    }
    // One-time: refresh names/photos copied into older Firestore posts, comments, stories and reels.
    setTimeout(() => { void firestoreGuard.run('profileSync', () => migrateEmbeddedProfilesOnce(firestore, lookupProfileOwner)); }, 20_000);
    // Bell notifications when someone goes live (camera or OBS), with a deep link to the player.
    startLiveNotifier({
      firestore,
      liveFirestore,
      lookupUser: lookupProfileOwner,
      isBlockedBetween: (a, b) => db.isBlockedBetween(a, b),
      getAllNotifications: () => db.getAllNotificationsRef(),
      addNotification: n => db.addNotification(n),
      save: () => db.saveNotifications(),
      push: (userId, notification) => socketManager.sendToUser(userId, { type: 'new_notification', notification: populateNotification(notification) }),
      guard: firestoreGuard
    });
  }).catch(() => {});

  // Dev only: also answer on :5173 so http://localhost:5173 works like a Vite dev server.
  if (!isProd && PORT !== 5173) {
    const altServer = http.createServer(app);
    altServer.on('error', () => { /* port busy: ignore */ });
    altServer.listen(5173, '0.0.0.0', () => {
      console.info('[vite] Local: http://localhost:5173/');
    });
  }

  const shutdown = () => {
    // give the background writer a moment to push the last changes to MongoDB
    void db.flush().finally(() => server.close(() => process.exit(0)));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('[Echat] Failed to start server:', err);
  process.exit(1);
});
