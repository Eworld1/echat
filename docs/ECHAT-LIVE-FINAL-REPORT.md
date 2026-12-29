# Echat Live: comment fix and upgrade, final report

Scope: the main Echat app's Go Live only. Echat Chat (`src/messenger/`, Live Connect) was not changed.
Built in 6 stages, each tested and published on its own.

| Stage | What | Commit |
|---|---|---|
| 1 | Comment fix | be46e33 |
| 2 | Chat tools (moderators, filter, report, verified, hearts) | e237959 |
| 3 | Reliability (fewer reads, rejoin, offline/weak network, picture-in-picture) | 638ec7f |
| 4 | Host control panel and honest live numbers | e719b79 |
| 5 | Scheduled lives, Notify me, notifications once, replay info | def4076 |
| 6 | Final checks on phone and computer, one bug fix, this report | (this commit) |

## 1. Root cause of the comment failure

Comments are sent to the Echat server (`server/liveChat.ts`). For **every comment**, the server read from
Firestore to check whether the person was blocked by the host or timed out: about 4 reads per comment.
Firestore's free plan allows 50,000 reads a day. That runs out regularly (it ran out on 7 and 25 December),
mostly because of the live screens themselves: each viewer listens to `liveStreams/{id}` and `lives/{hostId}`,
and the host's heartbeat and the viewer counts rewrote those documents every few seconds.

Once the daily reads were used up, the check failed and the server refused the comment with
"Live chat is temporarily unavailable" (503). The viewer's screen showed the comment briefly, then removed it,
and the count did not change. This is the behaviour reported.

It was not the Firestore security rules, sign-in, or a wrong comment path. All viewers were already writing to the
same `liveStreams/{streamId}/comments`.

## 2. Files changed

Server (Render): `server.ts`, `server/liveChat.ts`, `server/liveReactions.ts` (new), `server/liveNotifier.ts`.

Go Live functions (Vercel): `api/live/[...route].ts`, `serverless/live.ts`, `serverless/rtmp-sync.ts`,
`serverless/live-routes/` `current.ts`, `heartbeat.ts`, `rejoin.ts` (new), `room.ts`, `schedule.ts`, `start.ts`,
`stats.ts` (new), `viewer.ts`, `webhook.ts`.

App: `src/App.tsx`, `src/components/GoLiveModal.tsx`, `src/components/LiveViewerModal.tsx`,
`src/components/LiveDiscoveryFeed.tsx`, `src/components/PushNotifications.tsx`,
`src/components/live/` `LiveHostPanel.tsx` (new), `LiveReplay.tsx`, `LiveStudio.tsx`, `LiveViewerExtras.tsx`,
`ScheduledLiveCard.tsx`, `src/config/liveModeration.ts` (new), `src/context/SocketContext.tsx`,
`src/services/api.ts`, `src/services/apiBase.ts`, `src/services/liveDiscovery.ts`, `src/types/index.ts`.

Tests: `tests/harness/` `liveBrowser.mjs` (new), `liveFunctions.mjs` (new), `stack.mjs`, `client.mjs`;
`tests/regression/` `liveChat`, `liveChatQuota`, `browserLiveChat`, `browserLiveReliability`,
`browserLiveHostPanel`, `liveScheduleNotify`, `browserLiveFinal` (all new).

## 3. The exact fix

- The server no longer reads Firestore per comment. For each live that has people chatting, it keeps one
  set of listeners on that live's blocks, timeouts and settings (`room.mod` in `server/liveChat.ts`) and
  checks comments against that in memory. A comment costs no reads.
- The live screens cause far fewer reads: the heartbeat writes `lives/{hostId}` at most every 15 s
  (was 10 s) and the live's record every 60 s; viewer counts are saved at most every 10 s and never to
  `lives/{hostId}`. New per-viewer data (watch time, peak) lives in sub-collections nobody listens to.
- The viewer's screen sends to the live's own id at once (it no longer waits for the host listener), shows
  the comment as "sending", keeps the words in the box if the server says no, and never shows a refused
  comment as sent. Each comment carries a client id so a retry is never saved twice.
- Limits are on the server: 1 comment every 2 s and 30 a minute per person. One fast person never slows others.

## 4. New features

- **Chat:** pin, delete, report, time out, block, moderators with only the powers the host gives them,
  slow mode, word filter (held on the server, seen only by the writer and moderators), host comments
  highlighted, verified mark, emoji row, floating hearts sent over the socket (no database write per tap).
- **Broadcasting:** the host can rejoin the same live after a refresh or crash; the camera comes back
  when another app took it; clear "No internet" / "Reconnecting" messages for the host.
- **Watching:** "No internet", "Weak connection" and "Buffering" messages, automatic retry,
  picture-in-picture, full screen, clear "Live Ended" screen.
- **Host control panel:** live numbers, People list (watching / banned / timed out) with ban, unban,
  end timeout and make moderator, edit the title and description while live, share link.
- **Numbers (only what is really recorded):** total views, watching now, peak, total and average
  watch time, comments, reactions, likes, shares, new followers, engagement. Final numbers are saved
  when the live ends. Lives from before this change show "Not recorded" for watch time instead of a guess.
- **Scheduling:** "Notify me" on scheduled lives, reminder count for the host, Share, an "Upcoming lives"
  list on the Live tab; going live tells the people who asked.
- **Notifications once:** followers are told once per live and not again after a quick restart (30 minutes);
  blocked people are never told; unlisted lives tell only people who tapped Notify me.
- **Replays:** the replay page shows the host, date, views, peak, comments and description.
- **Fix found in the final check (stage 6):** the "Turn on notifications?" card covered the live chat's
  emoji row and comment box on phones. It now waits until the live is closed.

## 5. Firebase changes

- **Security rules: not changed.** Nothing was loosened to make comments work.
- **No billing change**, no paid service turned on, no data deleted or rewritten.
- New documents, all written only by the server: `liveStreams/{id}/seen/{uid}` (watch time),
  `liveStreams/{id}/meta/peak`, `liveStreams/{id}.stats` (final numbers), `liveNotices/{hostId}`
  (when followers were last told), `scheduledLives/{id}/reminders/{uid}`.
- **New index (in `firestore.indexes.json`, to be deployed by the owner):** `followers` on followingId +
  createdAt, for "New followers". Deploy with `firebase deploy --only firestore:indexes`. Until it is built,
  "New followers" shows "Not available" rather than a wrong number. Indexes need no billing; they use a little of the free storage.

## 6. Tests performed

The 18 required checks, and where each one is proven. "Browser" means real Chrome with real video
through a LiveKit server on this computer; "phone" is a 390×844 screen, "computer" 1366×900.

| # | Check | Proven by | Phone | Computer |
|---|---|---|---|---|
| 1 | Host starts a live | browserLiveFinal, browserLiveReliability, browserLiveHostPanel (real Go Live screen) | ✓ | ✓ |
| 2 | Viewer joins | browserLiveFinal (moving video on both) | ✓ | ✓ |
| 3 | Viewer sends a comment | browserLiveFinal, browserLiveChat, liveChat | ✓ | ✓ |
| 4 | Host receives it | browserLiveFinal (host's studio) | | ✓ |
| 5 | Other viewers receive it | browserLiveFinal, browserLiveChat | ✓ | ✓ |
| 6 | Comment count updates | browserLiveFinal (2 → 3 → 2 after a delete) | ✓ | ✓ |
| 7 | Several viewers at once | browserLiveFinal (both at the same moment), liveChat, liveChatQuota | ✓ | ✓ |
| 8 | Emojis | browserLiveFinal (emoji row and typed: 🔥 👋 🇸🇱 😂 🙌), liveChat | ✓ | ✓ |
| 9 | Pinned comments | browserLiveFinal (host pins, both viewers see it) | ✓ | ✓ |
| 10 | Moderators remove comments | browserLiveFinal, browserLiveChat (only allowed powers) | ✓ | ✓ |
| 11 | Rate limiting | browserLiveFinal ("too fast", words kept, then sent once), liveChat, liveChatQuota | | ✓ |
| 12 | Internet loss handled | browserLiveFinal, browserLiveReliability (viewer and host) | ✓ | ✓ |
| 13 | Viewer reconnects | browserLiveFinal (video moves again, comment sent once), browserLiveReliability | ✓ | |
| 14 | Full screen on a phone | browserLiveFinal (player fills the screen, video still moving, back) | ✓ | |
| 15 | Existing broadcast features | browserLiveReliability (camera lost and back, LiveKit restart), Live Connect and older Go Live tests | ✓ | ✓ |
| 16 | Numbers are accurate | browserLiveFinal (screen = server = saved comments), browserLiveHostPanel (exact watch time, peak, followers) | ✓ | ✓ |
| 17 | Live ends correctly | browserLiveFinal (host summary, "Live Ended" for both viewers, saved as ended with final numbers) | ✓ | ✓ |
| 18 | Rest of the app unaffected | the full automated suite (all Echat and Echat Chat tests) | | |

Also checked on the published site after each stage: the new Vercel routes answer (401 without sign-in),
the new screens are in the published app, and the Render server restarted healthy.

## 7. Results

- **Final live check** (`browserLiveFinal`): passed, all 18 checks in one run on a phone and a computer.
  The first runs found one real bug (the notification card covering the live chat on phones; fixed) and
  three mistakes in the new test itself (fixed).
- **Full suite (27 December 2026):** 327 tests, 322 passed and 5 failed on the first run. All 5 failures were
  Echat Chat browser tests that timed out while the computer was overloaded (none use the changed files).
  That file run on its own: **45 of 45 passed**, the 5 included. So **all 327 pass**.
- **Each stage's full suite:** stage 1 and 2: 314/314; stage 3: 319/319; stage 4: 321/323 and stage 5: 324/326,
  where the failures were overload and passed when run alone.
- Type check: 0 errors. Lint: 0 errors (warning count unchanged at 263).
- **Not tested:** a physical phone (the checks use Chrome at phone size), the real production database
  (never touched by tests), and real follower notifications going to phones in production.

## 8. Limits that remain

- **Replays** exist only when the host's phone recorded the live (it records in pieces and uploads after
  End Live). Lives from OBS or screen share are not recorded. Automatic recording needs LiveKit
  cloud recording plus paid storage. Not turned on.
- **New followers** shows "Not available" until the Firestore index above is deployed.
- **Firestore free daily reads** are still 50,000. Comments no longer depend on them, but other parts of the
  app do. Upgrading the plan is the owner's decision.
- **iPhone full screen** uses the video player's own full screen (Safari does not allow it for the whole page).
  Tested in Chrome at phone size; not on a physical iPhone.
- **Older app versions** still expect `lives/{hostId}` to refresh within 30 s, so it is written every 15 s.
  It can move to every 60 s once those versions are gone.
- Tests run on this computer's test servers (Firestore emulator, a local LiveKit). They do not touch the real
  database or services.

## 9. Full-screen rebuild and chat backup (2026-12-29)

Echat Live on the main platform was rebuilt to the owner's preview image (Setup, Host Live, Viewer, Stream from
Laptop). Echat Chat's live was not changed.

**What was wrong on real phones:**
- **Comments stuck on "Sending…", then "Live chat is temporarily unavailable".** The Firestore free daily
  reads ran out again (checked with one read on 2026-12-29: refused with `resource-exhausted`). The chat
  server could not load the live, so it refused every comment.
- **Viewer count stayed at 0.** Counting viewers also needs those reads.
- **Small wide box.** The video sat in a box under or above other content.

**What changed:**
- **Chat backup.** File `server/liveChatBackup.ts`, stored in MongoDB on the Echat server.
  - It keeps a copy of what each live's chat needs: host, on/off, chat rules, bans, timeouts, and the comments.
  - If Firestore refuses, or the server restarts, the chat carries on from this copy.
  - Banned and timed-out people are still refused.
  - If Firestore refuses to save a comment, the backup keeps it and everyone still gets it at once.
  - Old copies are deleted after 3 days.
  - A live the backup has never seen still gets a clear "unavailable" message. It is never a guess.
- **No endless "Sending…".** A comment send that hangs is stopped after 25 s and tried once more, with no duplicate.
- **Setup.**
  - The camera fills the screen and keeps the whole picture (`object-fit: contain`).
  - The bottom sheet has the title, privacy, category, location and Go Live.
  - Every earlier option is under Live settings.
  - The camera is asked for 9:16 upright or 16:9 sideways (size and aspect ratio).
- **Host Live on phones.**
  - The video is full screen, with LIVE, the clock and the viewer count.
  - Flip, Mute, Camera, Comments and Studio buttons, End Live, and "Say something".
  - Comments stay over the video.
  - The whole studio (chat tools, moderators, analytics, polls, products) opens from Studio.
  - Turned sideways, the buttons get smaller so they all fit.
  - Computers keep the 3-column studio.
- **Viewer on phones.**
  - The video is full screen: upright or sideways, the whole person, never cropped.
  - Right rail: Like, Gift, Share, Comments, More. Subscribe is at the top.
  - Comments stay over the video, and the comment box is at the bottom.
  - Title, channel, dislike, save, Q&A, shop and polls are under More.
- **Stream from Laptop.**
  - A private page showing Server URL, Stream Key (hidden by default), Copy, Show/Hide, Reset Key (with a
    confirmation), the OBS steps and Go Live from Laptop.
  - It uses the existing LiveKit ingress: each account only gets its own key.
  - A laptop live shows to viewers like a phone live.

**Tested:**
- `browserLiveFraming` uses real video and a local LiveKit:
  - setup upright and while typing;
  - the laptop page;
  - host upright, while typing, and sideways;
  - viewer upright, sideways and on a small Android screen;
  - a viewer comment reaching the host's screen at once;
  - flip;
  - a computer viewer.
- `liveChatQuota` covers:
  - the server restarting after the reads ran out;
  - bans from the backup;
  - Firestore refusing a write.

**Limit:** while the free reads are used up, starting a new live and the viewer count still fail. They need
Firestore. Only the chat has the backup. Upgrading the Firebase plan is the owner's decision.

## 10. Root causes fixed (2026-12-29, second pass)

### Comments: "This live was not found."

**Root cause.** Production has two Firestore databases:

| Part | Database |
|---|---|
| Web app, Echat server (Render) | named database `ai-studio-echat-…` |
| Go Live functions (Vercel) | `(default)` |

Lives are created by Vercel in `(default)` (`liveStreams/{id}`, `lives/{hostId}`). The live chat on Render
looked the same id up in `ai-studio-…`, where `liveStreams` is empty, so every comment got 404.

The live id itself was always the same everywhere.

**Proof (production, read-only):**
- `liveStreams` in `ai-studio-…`: 0 documents. In `(default)`: real lives `live_…`.
- Render `GET /api/live/<a real past live>/comments` answered 404 "This live was not found."
- The same split also kept the host's viewer count, room state and OBS detection at 0 / empty: the app
  read them from `ai-studio-…`.

**Fix.** One live database everywhere: `(default)`, where Go Live writes. Override with
`LIVE_FIREBASE_DATABASE_ID` (Render) / `VITE_LIVE_FIREBASE_DATABASE_ID` (Vercel build).
- Render (`server/firebase-admin.ts` `liveFirestore`) uses it for: the live chat and its comments, timeouts,
  reactions, the live routes and the live notifier (`lives`, `scheduledLives`).
- Blocks and followers stay in the app's database.
- The web app uses `liveDb` (`src/services/firebase.ts`) for every live listener:
  - `liveDiscovery`, `LiveViewerModal` room, `LiveHostTools` room;
  - `GoLiveModal` session and OBS detection;
  - `LiveReplay`.

**Side effect.** The Render live notifier now sees real lives (before, it listened to an empty list).
Followers get "X is live" in the bell. It still uses the existing once-per-30-minutes rule.

**Tests.**
- `ECHAT_TEST_APP_DB=<name>` runs the test stack with the same two-database split as production.
- With Render pointed back at the app database, `liveChat` fails with exactly
  `{"error":"This live was not found.","code":"live-not-found"}`. With the fix it passes.
- `browserLiveFraming` checks that the host screen, the live record, the viewer and the comment request
  use one id. It also checks "Hello from viewer" reaching the host, the host's reply reaching the viewer,
  and the comment count (2).

### Camera: landscape strip on an upright phone

**Root cause.** The camera was asked for an upright size, but nothing checked what it really sent. Phones
differ: Chrome on Android follows a portrait request, while iPhone Safari turns the sensor picture itself.
When a phone sends 1920×1080 frames while held upright, the full-screen view can only show a strip.

**Fix** (`fitCameraShape` in `src/components/live/videoShape.ts`):
- After the camera opens, turns, flips or changes quality, the real frames are measured.
- If they don't match how the phone is held, other requests are tried on the same track, so the live is
  never cut: as held, then sensor numbers, then shape only, then camera default.
- The result is shown as "Camera check" in Live settings (setup) and Studio → Stream, and is noted in the
  developer log (`live-camera`).
- The viewer's More sheet shows the received video size.

**Framing** (`fitFor`):
- An upright video on an upright phone fills the screen. Only the sides are trimmed, at most 25%, so the
  head and feet are never cut and there are no bars above and below.
- Sideways video, mixed shapes and computers show the whole picture.

**Tests.**
- `browserLiveCameraShape` simulates a phone that sends landscape frames for a portrait request:
  `opened → 1920x1080 · as held → 1920x1080 · sensor numbers → 1080x1920`, and the preview ends upright.
- **Real iPhone / Android numbers are NOT verified from here.** The Camera check shows them on the phone.
