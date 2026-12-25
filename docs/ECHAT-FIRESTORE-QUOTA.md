# Echat (main platform): Firestore daily read limit, investigation and fix (25 Dec 2026)

Scope: main Echat only. Echat Chat is not changed (the shared Stories bar keeps its old behaviour on `/chat`).

## 1. What was checked (read-only, no data changed)

| Check | Result |
|---|---|
| One Firestore read with the app's own web SDK | Refused: `resource-exhausted`: "Quota limit exceeded … Free daily read units per project (free tier database)" |
| Live server `/api/health` | `ok`, MongoDB storage, server up ~5.7 h |
| Live public feed `/api/posts` (anonymous, read-only) | 10 posts per page + more pages; newest public post 23 Dec 22:24 UTC |

**Posts are safe.** Feed posts, comments, users and messages are stored in **MongoDB** on the Echat server,
not in Firestore. The feed request (`GET /api/posts`) does not touch Firestore at all, and creating a post
doesn't either. Nothing was deleted.

What *does* live in Firestore, and so goes blank when the daily limit is used up:
Stories, the Reels row, "updated their profile picture" posts, the LIVE banner, call ringing, unread badges,
wallet, marketplace browse, events, games.

## 2. What used the read quota

The database is Firestore **Enterprise edition**, free tier: **50,000 read units per day** (1 unit = up to
4 KiB of documents or index entries read). Reset around **midnight US Pacific time** (08:00 UTC / 08:00
Sierra Leone time in winter, 07:00 in summer).

Server background jobs (they run all day, even when nobody uses the app):

| Job | Before | Reads per day (measured on a stand-in with 2,000 expired stories) |
|---|---|---|
| Story view cleanup | Every 30 min (+30 s after every restart). Expired stories are never deleted, so each run re-read the **same 500 expired stories**, then up to 17 story-view queries | **~24,900 per day, every day**, about half of the free quota |
| Profile-picture post cleanup | On **every restart**: read every profile-picture post | all of them per restart / deploy |
| Live notifications listener | One listener; after any error it stopped for good until the next restart | — |

Phones: each app open reads the profile, call ringing, unread badge, 20 profile-picture posts, 30 + 30 reels,
the stories and the lives. When the profile-picture listener failed (for any reason, quota included) it
started a **second, wider query** (60 posts) that failed the same way. Each phone also re-ran the
"remove my old picture posts" query once per browser session.

Redeploying Render twice made it worse: each start re-ran the photo cleanup and the story cleanup.

## 3. What changed

Server
- `server/firestoreGuard.ts` (new): recognises the quota error; pauses all background Firestore jobs until
  the daily reset + 2–15 random minutes; if still refused, backs off 15 min → 30 min → 1 h … (max 6 h) with
  jitter; one run per job at a time. `/api/health` shows `firestoreJobs: running` or the pause time.
- `server/storyViewCleanup.ts`: small pages (200) and a saved bookmark (`meta/storyViewCleanup.checkedUpTo`),
  so each expired story is looked at once, ever. Every 3 hours, first run 10 min after start.
- `server/photoCleanup.ts`: at most once a week (`meta/maintenance.profilePhotoCleanupAt`), first check 20 min
  after start, reads only `userId` + `createdAt`.
- `server/liveNotifier.ts`: after a quota error, listens again after the reset (other errors: 5, 10, 20 …
  min, max 1 h).
- `server.ts`: jobs wired through the guard; a quota error in any request answers **503** "This part of Echat
  is busy right now. Nothing is lost." with `Retry-After`, instead of a generic error.

App (main Echat)
- `src/services/firestoreQuota.ts` (new): remembers on the phone that the limit is used up (until the
  reset); `keepListening` restarts Stories / Reels row / profile-picture listeners after the reset, then with
  backoff, only while the app is open; doesn't even start them while the limit is known to be used up.
- Home (`Feed.tsx`): plain notice "Some updates can't load right now. Stories, Reels and profile picture
  updates will come back by themselves. Your posts are safe." Never "No posts yet" for this. The last
  profile-picture posts this phone saw stay on screen. Old-picture cleanup once a day, not every session.
- `profilePhotoPosts.ts`, `reelsStore.ts`: the backup query runs only for a missing index, never after a
  quota error (no duplicate listener).

Nothing deleted, no schema change, no feature removed, no design change apart from the notice.

## 4. Tests (no real Firestore used)

- `tests/regression/firestoreQuota.test.mjs`: reset time (winter/summer), story cleanup never re-reads
  (quiet day ≤ 30 reads), photo cleanup weekly, guard pauses until the reset with no retries and then backs off,
  live listener comes back after the reset, phone-side restart rules.
- `tests/regression/browserFirestoreQuota.test.mjs`: real Chrome: posts still show, notice shown, saved picture
  posts stay, no "No posts yet", notice gone after the reset.
- Full suite before publishing.

## 5. Billing (nothing was changed)

- Free (Spark) plan: hard daily limit. When it runs out, Firestore features stop until the reset; posts
  (MongoDB) keep working. With these fixes the background jobs use a few hundred reads a day instead of
  ~25,000+, which leaves most of the 50,000 for people using the app. A busy day can still run out.
- Blaze (pay as you go): no daily stop; you pay only above the free amounts. Enterprise edition, us-central1:
  ~$0.05 per million read units, ~$0.26 per million write units. Google budgets only send alerts; they do
  not cap spending. The decision is yours.

## 6. Follow-ups (one page at a time)

- **Reels page** (6c55bbc): Reels already seen stay (phone copy), plain note, never "No Reels yet" / endless
  "Loading Reels…", listeners (reels, likes, saves, following) restart after the reset; likes/saves no longer
  look cleared after a quota error.
- **Marketplace** (this change): every phone used to listen to up to 500 listings in Firestore itself, and the
  desktop column / search / guest page fetched 100–500 each time. Now the server keeps one copy
  (`server/marketListings.ts`): each listing is read from Firestore once when the server starts, then only
  changes. Phones get the list from `GET /api/market/feed` (everything except other sellers' hidden
  listings), keep a copy, and reload when the server says something changed (a view counter going up is not
  announced). Writes update the server copy at once. Firestore reads for browsing no longer grow with the
  number of people. Saved items, offers, orders and seller profiles are unchanged.
