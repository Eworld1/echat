# Echat Chat upgrade (December 2026)

This is the record of the "Echat by EWORLD: major feature upgrade". It was built in 8 stages, and each stage was tested and published on its own:

| Stage | Commit | What |
|---|---|---|
| 1 | `5a55252` | Offline Mode: saved chats, offline queue, no duplicates |
| 2 | `bbe0ae6` | Echat Chat app: Chats, Calls, Status, Settings; same login as Echat |
| 3 | `ce0fb3d` | Reactions, forward, report, pin, archive, read receipts and last-seen privacy |
| 4 | `f3acba8` | Group chats |
| 5 | `e8842a9` | Login screen built to the mockup (Google first, then email). No Facebook login |
| 6 | `2544774` | Echat Chat Settings A–G |
| 7 | `59b8cdb` | Slow-network pass |
| 8 | (this commit) | Full QA, tests for the QA list, and this document |

Rollback: every stage is one commit, so `git revert <commit>` undoes one stage. The commit before the upgrade is `aab1036`.

## What changed and why

### Stage 1: Offline Mode
- **Saved chats:**
  - The chat list and the last messages of each chat are saved on the phone in IndexedDB (`src/services/offlineDb.ts`, `chatCache.ts`), per account.
  - They are removed at logout.
- **Offline queue:**
  - Messages written offline are queued (`src/services/outbox.ts`) as Pending, Sending, Sent or Failed.
  - They are sent once when the phone is back online.
  - Each message carries a `clientId`, and the server turns it into a fixed message id. A repeat send never makes a second copy.
- **Banner and offline page:**
  - The offline banner reads "You are offline…" and has View Queue (`src/components/chat/OfflineQueue.tsx`).
  - The offline page can open the saved chats.

### Stage 2: Echat Chat app (`/messenger`)
- **Layout:** a green header, and the tabs Chats, Calls, Status and Settings (`src/messenger/EchatChatParts.tsx`).
- **Same account:** Echat Chat uses the same account and the same login as Echat. You switch between the two without logging in again.
- **Call history:** stored on the server (`callLogs`, kept 90 days, served at `GET /api/calls`).

### Stage 3: Chat features
- **Message actions:**
  - Reactions (6 emojis).
  - Forward to up to 5 chats.
  - Report a message, which goes to the admins.
- **Chat list:** pin up to 3 chats, and archive chats.
- **Privacy, enforced by the server:**
  - Read receipts (blue ticks shown only when both people have them on).
  - Last seen and online.

### Stage 4: Group chats (`server/chatGroups.ts`, `src/components/chat/GroupChat.tsx`)
- **Members and admins:**
  - Groups have members (up to 256) and admins.
  - Admins can set "Only admins can send" and "Only admins can edit group info".
- **Messages:** the same features as private chats, plus a "Message info" screen showing who has read a message.
- **Adding people:** follows each person's "who can message me" setting and blocks.
- **Leaving:** if the last admin leaves, the longest-standing member becomes admin.
- **Fix: messages not arriving live.**
  - After a reload, the live connection used to sign in before the Firebase login had loaded.
  - The server refused it, so new messages only arrived through the slow background check.
  - It now waits for the login and tries again if refused.

### Stage 5: Login
- **Main login screen (`src/components/AuthModal.tsx`):**
  - Order on screen: official logo + "by EWORLD", then **Continue with Google**, then "or", then email and password.
  - Also: Forgot password, Log In, Sign up, phone login, Remember me.
  - Footer: "Protected by EWORLD · Privacy · Terms".
- **Echat Chat:** uses the same screen.
- **Facebook login:** none.

### Stage 6: Settings A–G (`src/messenger/ChatSettingsHub.tsx`)
- **A. Account:** profile photo, name, About, phone number (read only), email, account ID.
- **B. Privacy:**
  - Last seen.
  - **Profile photo** and **About**: Everyone / My friends / Nobody.
  - **Status**: My friends / Only me.
  - Read receipts.
  - Default message timer.
  - Blocked contacts, with Unblock.
  - Chat lock (PIN or fingerprint).
- **C. Chats:**
  - Wallpaper, font size, Enter is send, and theme.
  - **Chat backup:** a file locked with the user's own password (PBKDF2-SHA-256 + AES-256-GCM, done on the phone). Restore opens it to read.
- **D. Notifications:**
  - Message tone and group tone.
  - Vibration and pop-up banner.
  - Push notifications.
  - Muted chats.
- **E. Storage and data:**
  - Storage used on this phone.
  - Clear selected saved chats, voice notes or photos.
  - Automatic downloads for photos and videos, set separately for Wi-Fi and mobile data.
  - Data Saver.
- **F. Security:**
  - Two-step login, sessions and devices, app lock.
  - Security notifications.
  - Encrypted backup.
  - A plain statement that messages are **not** end-to-end encrypted.
- **G. Help:**
  - Help Center (questions and answers).
  - Contact support and Report a problem.
  - Privacy Policy and Terms.
  - App information (version, build date, commit).

**How photo and About privacy are enforced** (all on the server, so it can't be bypassed from the app):
- Every profile the server sends is checked against the person looking (`db.sanitizeUser` + `server/viewerContext.ts`).
- Every API answer and every live-connection message also goes through one filter: `privateProfilesFor` in `server/socket.ts`.
- **Photo copies:** posts, reels, stories, comments, live chat and listings store a copy of the author's photo. That copy is left empty unless the photo is visible to everyone. Older copies are rewritten when the choice changes.
- **Feed post:** "updated their profile picture" is not posted while the photo is hidden from anyone.

### Stage 7: Slow networks
- **Chats load in pages:** private and group chats open with the newest 50 messages. **Load earlier messages** loads older ones, and search loads the rest once.
- **Fewer background checks:**
  - They download only the newest page.
  - They run every 45–60 s while the live connection works (was 15 s), and every 6–10 s while it is down (was 3–5 s).
  - They never run while offline.
- **Database speed:** new MongoDB indexes on private messages, so chat and chat-list reads no longer scan every message.
- **Older app versions** that don't ask for pages still get the whole chat.

### Stage 8: QA
- **New automated tests** for the remaining QA items:
  - password recovery end to end;
  - switching accounts on one phone;
  - a chat photo uploaded and downloaded back byte for byte;
  - Marketplace listing and contact;
  - new-message notifications, and muted chats staying quiet.
- **Live smoke check:** every public page and route on Vercel and Render answers correctly.

## Files

**Created:**
- **Server:** `server/chatGroups.ts`, `server/viewerContext.ts`
- **Chat components:** `src/components/chat/ForwardSheet.tsx`, `GroupBits.tsx`, `GroupChat.tsx`, `MessagePopupHost.tsx`, `OfflineQueue.tsx`
- **Echat Chat app:** `src/messenger/ChatSettingsHub.tsx`, `src/messenger/EchatChatParts.tsx`
- **Services:** `src/services/chatBackup.ts`, `messageAlerts.ts`, `myPrivacy.ts`, `offlineDb.ts`, `outbox.ts`
- **Tests:** `tests/regression/chatsettings.test.mjs`, `groupchat.test.mjs`, `qa.test.mjs`
- **Docs:** this file

**Modified:**
- **Echat Chat app shell:**
  - `messenger.html`, `public/messenger-sw.js`, `public/messenger/*` (icons, manifest)
  - `public/offline.html`, `public/sw.js`
- **Server:**
  - `server.ts`
  - `server/avatar.ts`, `chatSettings.ts`, `db.ts`, `mongoDriver.ts`, `persistence.ts`, `profileSync.ts`, `socket.ts`, `types.ts`
- **Login, layout and settings components:**
  - `src/components/AuthModal.tsx`, `LeftSidebar.tsx`, `Navbar.tsx`, `OpenMessengerPrompt.tsx`, `LowData.tsx`
  - `src/components/security/SecurityPrivacy.tsx`, `src/pages/Settings.tsx`
- **Chat screens and components:**
  - `src/pages/MessagesPage.tsx`
  - `src/components/chat/ChatActions.tsx`, `ChatSettingsSheets.tsx`
- **Live, reels and photo-copy code** (for photo privacy):
  - `src/components/GoLiveModal.tsx`, `LiveViewerModal.tsx`
  - `src/components/live/LiveReplay.tsx`, `LiveStudio.tsx`
  - `src/components/reels/CreateStudio.tsx`
  - `src/services/profilePhotoPosts.ts`, `src/services/reels/reelsStore.ts`
- **App entry and shared state:**
  - `src/context/AuthContext.tsx`, `SocketContext.tsx`
  - `src/main.tsx`, `src/messenger/main.tsx`, `src/messenger/MessengerApp.tsx`
- **Services and utilities:**
  - `src/services/api.ts`, `chatCache.ts`, `chatSettings.ts`, `inlineMediaStore.ts`, `lowData.ts`
  - `src/utils/sounds.ts`
- **Build:** `src/vite-env.d.ts`, `vite.config.ts`
- **Tests:** `tests/regression/browser.test.mjs`, `social.test.mjs`, `tests/run.mjs`

**Removed:** `public/messenger/icon.svg`. The Echat Chat icon is now the official green PNG.

## Database changes (no migration script needed)
Everything below is created by the server on first use. Existing data keeps working, and missing values use the defaults.

- **New MongoDB collection:** `echat_groupMessages`, with index `{groupId, createdAt}`.
- **New indexes on `echat_directMessages`:**
  - `{senderId, receiverId, createdAt}`
  - `{receiverId, createdAt}`
  - `expiresAt` already existed.
- **New snapshot collections:** `chatGroups` and `callLogs`.
- **New user fields:**
  - `privacySettings.profilePhotoVisibility`
  - `privacySettings.aboutVisibility`
  - `privacySettings.statusVisibility`
  - `privacySettings.readReceipts`
  - `privacySettings.lastSeenVisibility`
  - `chatSettings.pinned`
  - `chatSettings.archived`
  - `chatSettings.notify`
  - `chatSettings.autoDownload`
- **New message fields:**
  - `clientId`-based ids (`dm_…`, `gm_…`)
  - `reactions`
  - `forwarded`

## Environment variables and credentials
**None are new.** The upgrade uses the settings already on Render and Vercel (MongoDB, Firebase, Cloudinary, email, TURN). No secret is in the browser code.

## Features that need outside services or platform settings
- **Google login:**
  - Firebase Console → Authentication → Settings → Authorized domains must include `echat-ivory.vercel.app`. It already works there.
  - The Android app is a TWA, so it uses the same web login and needs no extra Android setup.
- **Email codes:** email codes for 2-step login and email verification need the email provider on Render. Check `/api/verify/status`.
- **SMS 2-step:** not offered, because there is no SMS provider.
- **Notifications when Echat is closed:** need Firebase Cloud Messaging (already set up). The tones chosen in Settings play while Echat is open. A closed app uses the phone's own notification sound.
- **Android app links:** the Play Store app-signing SHA-256 must be added to `/.well-known/assetlinks.json` after the first upload to Play.

## Not done, and why
- **End-to-end encryption:** messages are protected in transit (HTTPS) and stored on Echat's servers. They are **not** end-to-end encrypted, and the app says so.
- **Group calls:** can't be started from the group screen. A group call is made by adding people during a call.
- **Offline-only screen:** the screen shown when there is no internet and no login yet shows private chats, not groups.
- **Files in the offline queue:** file attachments are not queued offline. Text, voice notes and camera photos are.
- **Backup restore:** shows the chats to read. It does not put messages back on the server, because that would let anyone fake old messages.
- **Status "Everyone":** not offered. Statuses go to friends, or only you.
- **Automatic downloads:** can only tell Wi-Fi from mobile data where the browser reports the network type (Android Chrome). Elsewhere it counts as Wi-Fi.

## How to test
Automated (run from the project folder; Java 17 is needed for the Firebase emulators):
```
export JAVA_HOME=<path to JDK 17>
npm run test:regression -- --web
```
- Starts a private test server, the Firebase emulators and Chrome.
- Nothing goes to the real Cloudinary, email, Monime, R2 or LiveKit.
- The suite covers every item of the QA list:
  - offline mode and the queue;
  - duplicates;
  - switching apps;
  - email login and password recovery;
  - privacy;
  - groups;
  - media;
  - notifications;
  - logout and switching accounts;
  - phone, tablet and desktop sizes;
  - feed, posts and Marketplace.
- To include the MongoDB tests, put `ECHAT_TEST_MONGO_URI` (a throw-away database) in `.env` and run `node --env-file=.env tests/run.mjs --web`.

By hand (needs real accounts and phones):
1. **Continue with Google** on a phone and on a computer.
2. A voice and a video call between two phones.
3. A push notification while Echat is closed.
4. A group with 3 people:
   - send messages;
   - set "Only admins can send";
   - remove someone.
5. Settings → Privacy → Profile photo → Nobody, then look at your profile from another account. You should see the grey icon.

## Deployment checklist
1. `npx tsc --noEmit` shows 0 errors, and `npx eslint .` shows 0 errors.
2. The full test suite passes twice in a row.
3. Push to `main`. Vercel builds the website and Render builds the server by themselves.
4. Check Render `/api/health`: `uptime` is small (it restarted), storage is `MongoDB`, and `cloudinary` is `ok`.
5. Check Vercel serves the new code: open `/messenger`, then Settings. Sections A–G show.
6. If Render did not restart, open the Render dashboard → the service → **Manual Deploy → Deploy latest commit**.
