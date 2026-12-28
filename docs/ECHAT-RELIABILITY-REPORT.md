# Echat reliability and background error handling: final report

Two apps, two separate reports: **A. Main Echat** (the social platform) and **B. Echat Chat** (the messaging app at `/chat`).
The work was done in 4 stages, each tested and published on its own:

| Stage | What | Commit |
|---|---|---|
| 1 | Echat Chat voice notes fixed, message queue retries quietly, private developer log (both apps) | ef8d3d9 |
| 2 | Echat Chat sends survive closing the app, lists retry quietly, no raw error text | bc0df35 |
| 3 | Main Echat likes, friend requests, chat window, Marketplace, voice comments | 411c5eb |
| 4 | Final check of both apps on slow mobile data and a connection cut right after Send, this report | (this commit) |

## How it works now (both apps)

- **A blip is not an error.** A network blip or a busy server never puts "Failed", "Network error" or a pop-up on screen. The action stays on screen and is tried again by itself:
  - after about 1 s, then 3 s, then 7 s;
  - then at most every 5 minutes;
  - at once when the internet comes back.
- **One ID per action.** Every message, upload, listing and comment that is retried carries its own ID. The server keeps only one copy, even if the same request arrives twice (a lost answer, two tabs, a double tap).
- **Nothing is lost.** Messages, voice notes, photos, videos and documents waiting to send are kept on the phone (IndexedDB). They carry on after a refresh, a crash or closing the app. Files already uploaded are not uploaded again.
- **Real problems are still shown, in plain words.** For example: session expired, account restricted, "You can't message this person", file too large, file type not allowed, permission needed. These show a short friendly sentence, with Retry where it helps.
- **Status words** are now:
  - Sending / Pending;
  - "Waiting for connection" (when offline);
  - "Waiting to send…";
  - Sent / Delivered ticks;
  - Failed, only for a real refusal, with the reason.

  The offline bar in Echat Chat is grey instead of alarm red.
- **Private developer log.** Every background failure, retry, recovery and crash is written to the Render server log as one line starting with `[diag]` (search the Render log for `[diag]`). Each line holds:
  - the app (main or chat), feature and operation;
  - the kind of failure (offline, timeout, network, server, auth, too-large, refused…) and the HTTP status;
  - the operation ID (a message's own ID, never its content);
  - online or offline, number of tries, and the final outcome (retrying, recovered, refused, gave-up, crash).

  It never holds:
  - message text or voice data;
  - passwords, tokens, emails or phone numbers. The phone removes them, and the server checks and removes them again.

  There are no database writes. At most one small request every 15 seconds, and 40 notes per visit. Other websites can't write to it.

---

## A. Main Echat

### Errors discovered and root causes

1. **Like undone on any blip.** A Like (post or comment) that hit a network blip was undone with "Could not save your like. Please try again." The app gave up on the first failure.
2. **Friend requests:**
   - Accept and Decline on the Friends page, and Add friend and Accept on the Profile page, had no error handling. On a blip nothing happened and nothing was said.
   - A pop-up appeared on Home and the Friends page for any failure.
3. **Duplicate friend notifications.** Sending a friend request or accept again (a retry after a lost answer, a double tap) sent the other person a second notification and push.
4. **Security bug: Accept without a request.** The server's Accept did not check that a request had been received, so anyone could make themselves someone's friend by calling it directly.
5. **Desktop chat window:** **Correction (2026-12-28): this window is not shown to anyone.** Every chat in the main app opens the full Messages screen, which has no pop-ups and was covered in Stage 1. Nothing in the app opens this older window, so the changes below have no effect for users. The server's duplicate guard for `/api/messages` is real but harmless.
   - a failed message was removed and a pop-up appeared;
   - the send had no duplicate guard, so a retry could have sent it twice.
6. **Marketplace Publish:**
   - after a failure, Publish again uploaded every photo again;
   - if the first Publish worked but its answer was lost, the retry made a duplicate listing.
7. **Voice comments.** One failure meant starting again: the recording was uploaded again, with no protection against a second comment.

### Improvements implemented

- **Likes and comment likes:** stay on screen, are tried again quietly (waiting up to 2 minutes for the internet), and are undone only on a real refusal. Safe to repeat because the exact state ("liked" or "not liked") is sent.
- **Friend requests:**
  - every button retries quietly and says why if really refused;
  - the server confirms a repeat without notifying anyone again;
  - only a request that was really received can be accepted.
- **Desktop chat window (not shown to users, see the correction above):** one ID per message (the server returns the saved one for a repeat) and quiet retries. A small grey note above the box replaces the pop-up, and the words go back in the box.
- **Marketplace Publish:** one ID per new listing (a repeat finds the saved one), photos already uploaded keep their link, quiet retries.
- **Voice comments:** one upload and one comment ID per recording, quiet retries.
- **Developer log notes** for all of the above, plus crashes on any main-app page.
- **Already in place before this work, checked and unchanged:**
  - posts, comments, reels and stories are saved in the background with one ID each (the "posting" work);
  - deletes happen at once;
  - photo uploads fall back to the Echat server when Cloudinary is blocked;
  - the "Connecting to Echat…" bar.

### Files modified (main Echat)

- **Server:**
  - `server.ts`: friend routes, `/api/messages` duplicate guard, Marketplace listing ID, `/api/diag`;
  - `server/db.ts`: friend request / accept;
  - `server/diagLog.ts`: new.
- **App:**
  - `src/components/PostCard.tsx`, `Feed.tsx`, `FriendsView.tsx`, `ProfileView.tsx`, `ChatFloatingWindow.tsx`;
  - `src/pages/market/ListingForm.tsx`;
  - `src/services/market.ts`, `api.ts`.
- **Shared with Echat Chat:**
  - `src/services/diag.ts`, `retry.ts`: new;
  - `src/components/ErrorBoundary.tsx`, `src/main.tsx`.

### Tests performed (main Echat)

- `mainReliability` (server, 4 tests):
  - a friend request and its accept, each sent twice, notify once;
  - Accept without a request is refused;
  - the chat-window message sent twice is saved once;
  - a listing published twice is one listing.
- `browserMainReliability`: Like with the server refusing twice stays liked and is saved, with no error on screen. Unlike while offline is saved when the internet is back.
- `browserReliabilityFinal` (main part): Like and a comment on slow mobile data, then a comment whose connection is cut right after Send. Each saved exactly once, with nothing alarming on screen.
- **Existing tests still passing:**
  - `browserPostOnce` / `browserMediaOnce`: offline post and comment, refresh, cut-off uploads, never twice;
  - `qa`, `social`, `accounts`, `browserBrandGreen`, `browserFirestoreQuota`.
- **Full suite after Stage 3:** 354 of 354 passed.

---

## B. Echat Chat

### Errors discovered and root causes

1. **The reported voice note failure.** A voice note travels inside the message as text (`[VOICE]data:audio/…;base64,…`), and the server accepts at most 3 MB per request. Recordings were made at music quality, so a note of a minute or two went over the limit. The server answered "too large" and the app showed "Media could not be sent. Please try again". Retrying could never work.
2. **Voice notes from Firefox.** Firefox labels recordings `audio/ogg; codecs=opus`, with a space. The server did not recognise that as a recording, treated it as a text longer than 5,000 letters, and refused it.
3. **The message queue gave up after 5 tries** while online and showed "Not sent. Check your internet and tap Retry", even when only the server was busy.
4. **Double sends shown as failures.** A message already on its way (server answer 409) was shown as a failure.
5. **Photo, video and document uploads:**
   - a cut-off upload showed "Failed" and waited for a tap on Retry, even while online;
   - closing the app lost them.
6. **Lists showed "Could not load…" on the first blip.** This affected calls, channels, starred messages, events, broadcast lists, the media library and older group messages.
7. **About a dozen settings, info and editor screens** could show a raw error text.
8. **Channel reactions** waited for the server before showing.

### Improvements implemented

- **Voice notes:**
  - recorded at voice quality (32 kbit/s, about 0.25 MB a minute);
  - a note still too big is uploaded first (with the Echat server as a fallback where Cloudinary is blocked) and sent as `[VOICE]<link>`, which every app version, old ones included, plays as a normal voice bubble;
  - the type is cleaned, and the server accepts the Firefox form too.
- **Voice notes and camera photos go straight into the message queue:**
  - shown at once with a clock;
  - kept on the phone;
  - sent in the background;
  - never twice;
  - in private and group chats.
- **Message queue:** network trouble and a busy server never make a message "Failed": it keeps waiting and trying. Only a real refusal shows Failed, with the reason and Retry / Delete. Waiting messages say "Waiting for connection" while offline.
- **Photos, videos and documents:**
  - a cut-off upload waits ("Waiting for connection" / "Waiting to send…") and finishes by itself;
  - each send is kept on the phone with its files until it is sent or cancelled, and carries on after a refresh, a crash or closing the app;
  - files already uploaded are not uploaded again, and parts already saved are not sent again;
  - one tab works on a send at a time;
  - logout removes what was kept.
- **Lists retry quietly** and, when offline, wait for the internet before saying anything.
- **Channel reactions** show at once and are saved in the background.
- **No raw error text** anywhere in Echat Chat screens: every message goes through the friendly-message helper.
- **Calls checked:** they only show real permission messages ("Allow camera access…"), which people need. Nothing changed there.

### Files modified (Echat Chat)

- **Server:**
  - `server/security.ts`: voice note type check;
  - `server/diagLog.ts`, `server.ts` (`/api/diag`): shared with main Echat.
- **App:**
  - `src/services/voiceSend.ts`: new;
  - `outbox.ts`, `mediaSend.ts`, `retry.ts`: retry.ts new, shared;
  - `src/pages/MessagesPage.tsx`;
  - `src/components/chat/GroupChat.tsx`, `OfflineQueue.tsx`, `media/UploadTray.tsx`, `media/ChatMediaLibrary.tsx`, `media/PhotoEditor.tsx`, `media/VideoTrimmer.tsx`, `ViewOnce.tsx`, `ChatActions.tsx`, `ChatSettingsSheets.tsx`, `info/ContactInfo.tsx`, `info/ChatInfoParts.tsx`;
  - `src/messenger/EchatChatParts.tsx`, `channels/Channels.tsx`, `chats/Broadcasts.tsx`, `updates/UpdatesScreens.tsx`, `ChatSettingsHub.tsx`, `main.tsx`;
  - `src/context/AuthContext.tsx`: resumes kept sends after sign-in.

### Tests performed (Echat Chat)

- `chatReliability` (server, 4 tests):
  - the Firefox voice type is accepted;
  - the 3 MB limit is confirmed, and a voice note sent as a link is accepted;
  - the developer log removes personal data, drops bad notes and refuses other websites.
- `browserChatVoice`. Each voice note arrives exactly once, with no error on screen:
  - a real recording (pretend microphone), checked to be at voice quality;
  - a Firefox-typed note;
  - a 2.6 MB note (uploaded once, sent as a link);
  - offline, then the app closed and opened again;
  - the server refusing twice (never shown as Failed; the developer log line is checked);
  - a group chat note.
- `browserChatMediaResume`:
  - an upload cut off half way, then the app closed and opened again: only the missing file is uploaded, and the message arrives once with both files;
  - an offline document, then a restart: arrives once;
  - logout removes the kept copy.
- `browserChatMedia` (updated): a cut-off document finishes by itself, once.
- `browserReliabilityFinal` (chat part): a text, a voice note and a document on slow mobile data, then a voice note and a text whose connection is cut right after Send. Each arrives exactly once, nothing is left waiting, and nothing alarming is on screen.
- **Existing tests still passing:** the main browser test (offline queue: "Waiting for connection", saved on the phone, sent once), group chats, Live Connect.
- **Full suite:**
  - after Stage 1: 347 of 348. The one failure was the Live Connect "invite" case, which is known to time out under heavy load, and it passed on its own;
  - after Stage 3: 354 of 354.

---

## Test conditions covered

| Condition | Where it is tested |
|---|---|
| Stable connection | every test |
| Mobile data (slow) | `browserReliabilityFinal`: Chrome throttled to 400 ms delay, ~400 kbit/s down, ~200 kbit/s up |
| No internet | `browserChatVoice`, `browserChatMediaResume`, `browser` (offline queue), `browserMainReliability`, `browserPostOnce` |
| Disconnection during an upload | `browserChatMediaResume`, `browserChatMedia`, `browserMediaOnce` |
| Disconnection right after Send | `browserReliabilityFinal` (both apps) |
| Reconnection | all of the offline tests above |
| Temporary server failures | `browserChatVoice` (503 twice), `browserMainReliability` (503 twice) |
| App refresh | `browserPostOnce` (comment survives a refresh) |
| App restart (closed and opened again) | `browserChatVoice`, `browserChatMediaResume` |
| Repeated requests never duplicate | `chatReliability`, `mainReliability`, all browser tests above ("exactly once") |
| Developers can diagnose | `chatReliability` (log line content and cleaning), `browserChatVoice` (real retry logged) |

These are tests in a real Chrome browser on this computer with simulated networks. They are not tests on a real phone on Orange or Africell data.

## Remaining deployment requirements and unresolved items

1. **Nothing to set up for this work.** No new keys, no paid services, no database changes, no Firebase changes. The developer log uses the existing Render log.
2. **Background sending needs the app open.** Waiting messages and uploads are sent while Echat or Echat Chat is open (in front or in a background tab). Phones do not reliably let websites send with the app fully closed. They go the next time the app is opened.
   **Stage A of background sending (2026-12-28, Echat Chat messages):**
   - On Android Chrome and the Echat Android app, waiting messages are sent by the service worker when the internet comes back, even with Echat closed. This covers text, small voice notes and camera photos, and cards except events with a photo (`public/bg-send.js`, `src/services/backgroundSend.ts`).
   - When it sends:
     - only while no Echat window is open and visible;
     - only for the signed-in account, and only for people who chose "remember me";
     - with the same IDs as the app, so never twice, and in the order written.
   - It uses the short-lived sign-in token the app leaves when you leave the app, which expires within an hour. No password or long-lived key is copied. After that hour, messages go when the app opens.
   - Uploads (long voice notes, event photos) still wait for the app, which is Stage B.

   **Stage B1 + B2 of background sending (2026-12-28, Echat Chat):**
   - **B1:** an event photo picked offline is made smaller when it is queued (at most 1920×1080, JPEG), not later when it is sent.
   - **B2:** the background sender now also uploads long voice notes and event photos up to **5 MB**, then sends the message once with the link.
     - It uses the normal media store first, then the Echat server's upload relay.
     - It works on mobile data, but not when Data Saver is on.
     - Anything over 5 MB still waits for the app.
     - Each queued item is locked while it is sent, so the app and the background sender never send it twice.
     - A finished upload's link is saved on the phone, so it is never uploaded again.
   - Off switch for uploads only: `BACKGROUND_UPLOADS=off` on Render. `BACKGROUND_SEND=off` also turns uploads off.
   - Chat photos, videos, documents (B3) and channels (B4) are not done yet.
   - Tested in `browserBackgroundUploads`.
   - All test browsers now block real internet addresses. One earlier test run had sent a fake, empty voice file to the real media store.
   - **Real-phone test 1 (2026-12-28):**
     - Result: a 2-minute voice note queued offline did not arrive within 3 minutes with Echat closed. It went when Echat was reopened.
     - Likely cause: the background sender's first try failed because the connection was not quite back yet, or the server was still waking up. After a failed try, Chrome waits 5 minutes or more before the next.
     - Fix:
       - The background sender now tries again by itself within the same run (after 3, 8 and 15 s).
       - Every request has a time limit.
       - It checks quickly whether the media store can be reached before uploading, so a blocked network can't make it hang.
       - It stops starting new items near Chrome's 3-minute limit.
       - It writes one developer-log line per run (`[diag]`, op `run`) with counts only: waiting, sent, why held, server tries, seconds.
       - The app also leaves a fresh sign-in token if less than 30 minutes is left.
     - **Repeat (2026-12-28), same result.** No access to the Render log from the development computer. Added a self-check:
       - The phone records when the app asked for a background send. If the request could not be made, it records why: not supported, background sync off, not "remember me", or an error.
       - It also records each time the phone woke the background sender and how far it got: window open, server unreachable (with tries), sign-in ended, done (with how many were sent).
       - The next time Echat Chat opens with messages still waiting, one `[diag]` line (op `report`) gives this. For example: `asked 6m ago offline: asked; woke 0x: never` means the phone never woke the sender.
       - Times and counts only.
     - The voice note arriving as "view once" came from the account's **View Once** switch (Advanced Security), which applies to every voice note and photo sent. It was not caused by the queue.
   - Off switch: set `BACKGROUND_SEND=off` on Render (checked at `/api/client-config`).
   - iPhone and Firefox are unchanged.
   - Tested in `browserBackgroundSend`, and on a real Android phone on 2026-12-28: a text and a poll sent offline arrived once each after the connection returned, without reopening Echat. It also worked with battery saver on: the message arrived once, without reopening Echat.
3. **Older app versions on phones** keep their old behaviour until they take the update. Their voice notes may still fail over 3 MB, but they can play the new long voice notes sent as links.
4. **Echat Chat message cards (done after the report, 2026-12-28).** Locations, polls, contacts and events now wait in the message queue like normal messages:
   - "Waiting for connection", with what they are ("Poll: …", "Contact: …");
   - kept on the phone, so they survive closing the app;
   - sent once, in order, when the connection returns, each with its own ID (a cut-off send is saved once).

   **Event photos offline (also done, 2026-12-28):**
   - A photo picked with no connection, or whose upload is cut off, stays on the phone. The form says "Uploads when you're back online".
   - The event waits in the queue with its photo. When the connection returns, the photo is uploaded once and the event is sent once with it.
   - **Changing an event that was already sent, offline (also done, 2026-12-28).** The change waits in the queue, with a new photo if one was picked, and the card says "Your changes will be saved when you're back online". When the connection returns, the photo uploads once and the event is changed once.
     - On the server, an edit that changes nothing (a repeat after a lost answer) saves nothing and notifies nobody.
     - A change to a cancelled event is refused, not retried.
     - The background sender also saves waiting changes that have no new photo.

   Tested in `browserChatCardsOffline`. Still needs a connection:
   - **a live location:** it shares your position as it moves, so it can't start later. It says "Live location needs a connection. Share your current location instead…";
   - **the map, place search and street address** in the location sheet. "Current location" still works from the phone's GPS.
4b. **Echat Chat channel updates and channel statuses (done after the report, 2026-12-28).** They wait offline like messages:
   - "Waiting for connection" above the channel's box, or under Status on Updates, with Delete;
   - kept on the phone with their photos, videos and documents, so they survive closing the app;
   - posted by themselves when back online, one at a time per channel and in the order written;
   - each with its own ID, so a cut-off send is posted once, and files already uploaded are never uploaded again.

   A real refusal shows Failed with the reason, Retry and Delete. The channels you run are remembered on the phone, so a channel status can be written offline. Tested in `browserChannelsOffline`.
5. **Main Echat screens that showed a pop-up on any failure (done after the report, 2026-12-28).**
   - Now retried quietly:
     - saving Settings (privacy, birthday reminders, Reels, profile details);
     - Unblock;
     - approving or declining group and page posts;
     - deleting a job;
     - loading a post's viewers.

     A repeat that finds a declined post or deleted job already gone counts as done.
   - Fixed: Unblock used to show the person as unblocked even when saving failed. Now it puts them back on the list and says so.
   - The older desktop chat window, with its pop-ups and stand-in "beep", was never opened. It has been removed (2026-12-28), along with its voice recorder. Nothing changed for users. The server's `/api/messages` route stays for other parts of the app.
   - **Creating a group or a page, and Save post (also done, 2026-12-28).**
     - A new group or page carries one ID. A repeat (a lost answer, a double tap) returns the one already made, never a second.
     - Save post now sends "saved" or "not saved". A repeat changes nothing, and older app versions still flip.
     - All three retry quietly. Tested in `mainReliability` and `browserMainReliability`.
   - Still one try, with a friendly message: deleting your account, and admin actions.

   Tested in `browserMainReliability` (Settings case).
6. **Account IDs inside the live video room** remain a separate later stage (see `docs/ECHAT-CHAT-GOLIVE-SELFCHAT.md`, section 11).
