# Echat Chat — Camera, Gallery, Media Library and Events

Spec of 2026-12-21: "Echat Chat – Complete Camera, Gallery, Media Sharing & Events Upgrade".
This upgrades the existing chat. Nothing was rebuilt or removed.

**Where it appears**
- **Camera, gallery and the upload tray:** private and group chats, in Echat Chat (`/chat`) and in the main app's Messages (they share the message box).
- **Events and "Media, links and docs":** Echat Chat only.
- **Event cards in the main app:** shown read-only, with "Open Echat Chat to answer".

## 1. Camera (+ → Camera, or the camera button)
- Full-screen camera inside the chat, with **Photo** and **Video** modes.
- **Switch camera:** shown only when the device really has more than one camera (checked with `enumerateDevices` after permission).
- **Flash:** the camera torch, shown only on cameras that have one.
- **Photo:** tap the big button. Front-camera photos are saved the right way round (not mirrored), like WhatsApp.
- **Video:** tap to start, tap to stop. The timer shows while recording. It stops by itself at 3 minutes or about 28 MB.
- **Microphone:** asked only when a video starts. With no microphone, the video is recorded without sound and the screen says so.
- **After capture:** the media screen opens (preview, Retake, Edit/Trim, caption, Send).
- **Permission refused, no camera, camera busy, or a browser with no camera access:** a plain message plus **Use phone camera**, which opens the phone's own camera app through a file input with `capture`.
- **Battery:** every camera and microphone stream stops on close, after capture, when the app goes to the background, and when the screen closes.
- **Offline:** camera photos still use the offline queue (sent as before, inside the message, when the phone is back online).

## 2. Gallery (+ → Photo or video)
- Uses the device's own picker (Android, iPhone, tablets, Windows, Mac). Only the files the person picks are read; the gallery is never scanned or uploaded.
- **Selecting:**
  - many photos, many videos, or both together (up to 30 at a time);
  - a count ("3 selected"), numbered thumbnails and a ring on the current one;
  - big preview, with previous / next;
  - **Remove**, **Move earlier / Move later** (and drag on a computer), and **+** to add more.
- **Captions:** a separate caption for each photo or video.
- **Size limits:**
  - photos up to 40 MB (shrunk on the phone before upload, as before);
  - videos up to 30 MB (a longer video can be picked, but Send waits until it is trimmed);
  - documents up to 10 MB.
- **Refused types:** web pages and SVG drawings (they can run code when opened), on the phone and on the server.

## 3. Editing before sending
**Photo editor**
- Crop with a frame you drag (Free, Square, 4:3 or 16:9).
- Rotate left and right, zoom (1–4×), brightness and contrast, and **Reset**.
- Everything happens on the phone; only the finished photo is uploaded.

**Video trimmer**
- Preview the video and see its length.
- Choose the start and end; the preview plays only the chosen part.
- The cut is made on the phone, so the parts cut away are never uploaded.
- **iPhone Safari** can't record a video element, so trimming is not available there. The screen says so and the full video is sent.

**Sending**
- One message holds up to 10 files (more are split into more messages).
- One photo: its caption becomes the message text, so older app versions show it too.
- Several: each keeps its own caption, shown under it in the chat and in the viewer.
- The upload tray above the message box shows each send: thumbnail, "Uploading 45%", a bar, **Cancel** and **Retry**.

## 4. Media, links and docs (chat menu → Media, links and docs; group menu too)
- **Media:** a grid by month with video length badges, and **Newest / Oldest first**.
  - Tap to open the full-screen viewer: swipe or arrows, zoom, play, **Download**, **Share** (the file itself).
  - The viewer shows the caption, the sender and the date.
- **Links:**
  - Every web address written in the chat, plus event meeting links.
  - Each shows its page title and picture where available, the website, who shared it and when.
  - Tap to open it.
- **Docs:**
  - Name, type (PDF, Word, Excel, PowerPoint, Text, ZIP, Audio…), size, sender and date.
  - **Download** for all of them. **Open** for PDF (the browser's own viewer) and plain text (shown inside Echat).
- **Loading:** pages of 60, with more loading as you scroll. A new photo appears in an open library without reopening it.
- **Where the items come from:** the chat's own messages, with the same rules as the chat.
  - Not shown: anything deleted for everyone, deleted for me, or cleared, items from before someone joined a group, and view-once photos.
  - Nothing is copied and no extra records are made. Older messages (including camera photos kept inside messages) appear too.

## 5. Events (+ → Event, private and group chats)
**Form**
- Name, date, start time, optional end time, place, meeting link, description, optional photo and "More information".
- The form checks everything; the server checks it again.

**Card**
- A date tile, the name, the time, place and link, who created it, a short description, the counts, and **Going / Interested / Can't go**.
- **View details** opens the full event: everything, your answer, tabs listing who chose what, and **Add to calendar** (`.ics`, works with every calendar).

**Answers**
- Each person has one answer and can change it or take it back (tap it again).
- An answer shows instantly and goes back with a note if saving fails (same design as polls).
- Answers reach everyone in the chat live.

**Creator tools**
- **Edit** (name, time, place, link, details, photo) is for the creator only.
- **Cancel event**: the creator, or a group admin.
- A cancelled event stays in the chat marked Cancelled, and answers close.

**Status:** Upcoming, Happening now, Ended (the end time, or 3 hours after the start), or Cancelled.

**Notifications** (muted chats get no phone notification)
- New event: the normal message notification ("Event: name").
- Changed: "Ama changed the time of the event…". Cancelled: "Ama cancelled the event…". Both go to everyone in the chat except the person who made the change.
- Answers: "Kofi is going to…", sent to the creator.
- Reminder: 1 hour before the start, to the creator and the people who answered Going or Interested.
  - Sent **once**: it is marked as sent before anyone is told, so a server restart never sends it twice.
  - Moving the time sets a new reminder.
- In the app, the same notices show as the small pop-up when you are not in that chat.

## 6. Real time and reliability
- **Live updates:** media and events go out over the existing live connection, and the library refreshes when a new message arrives.
- **Retry:**
  - A failed upload keeps the files already uploaded, so Retry only uploads what is missing.
  - Each message part has its own clientId, so the server saves a retried part only once.
  - When the connection comes back, failed sends start again by themselves.
- **Library loading:** the library reads the chat in pages (200 messages at a time, at most 4,000 per request).

## 7. Security and privacy
- **Who can see what:** every new route checks that the person is in the chat (`PRIVATE_PREFIXES`: `/api/chat-media` added; `/api/chat-cards` already there).
  - Another chat's id gives "not found". Signed-out requests get 401.
- **Server checks on every file:**
  - https or this server's own `/uploads/` links only (never `data:`, `javascript:` or `http:`);
  - at most 10 files per message, each at most 100 MB;
  - a valid file type; HTML, XHTML and SVG are refused;
  - names and captions are cleaned and length-limited.
- **Camera photos kept inside messages** are served only by `/api/chat-media/inline/:id`, after the membership check, with `Cache-Control: private`.
- **Event answers** are saved under the signed-in person's own id. A `userId` in the request is ignored, and outsiders get 404.
- **Event photos** must come from Echat's own uploads (no outside images that could track who opened them).
- **Device access:** camera on open, microphone only when recording, files only when picked.

## 8. Database changes (no migration; old messages untouched)
- **Message `attachments[]`:** new optional `caption`, `duration`, `width` and `height`.
- **New optional `event` field on messages:** private (Mongo `echat` DMs) and group (`echat_groupMessages`), next to `poll` / `location` / `contact`.
- **New small collection `echat_eventReminders`:** one row per event with its reminder time and whether it was sent (index on `remindAt`). Local mode: `data/chatevents/eventReminders.json`.

## 9. APIs
| Route | What |
|---|---|
| `POST /api/dm/:id`, `POST /api/chat-groups/:id/messages` | Now accept `event`, and attachment `caption` / `duration` / `width` / `height`; stricter file checks |
| `POST /api/chat-cards/:id/rsvp` | `{ response: 'going' \| 'maybe' \| 'no' \| null }` |
| `PATCH /api/chat-cards/:id/event` | Edit (creator) |
| `POST /api/chat-cards/:id/cancel-event` | Cancel (creator or group admin) |
| `GET /api/chat-media?chat=dm:<id>\|group:<id>&type=media\|links\|docs&before=&limit=` | The library, newest first, `{ items, nextBefore }` |
| `GET /api/chat-media/inline/:messageId` | A camera photo kept inside a message (members only) |
| Socket `chat_event_notice` | Event changed / cancelled / reminder / answer (for the pop-up) |

## 10. Files
**New (server)**
- `server/chatAttachments.ts`: the shared file rules.
- `server/chatEvents.ts`: event rules, answers, edit, cancel, reminders.
- `server/chatMedia.ts`: the library.

**New (app)**
- `src/services/mediaSend.ts`: the upload queue and its helpers.
- `src/services/chatMedia.ts`: the library client.
- `src/components/chat/media/`: `ChatCamera`, `MediaComposer`, `PhotoEditor`, `VideoTrimmer`, `UploadTray`, `ChatMediaLibrary`.
- `src/components/chat/EventCard.tsx` and `src/components/chat/ChatEventSheets.tsx`.

**New (tests)**
- `tests/regression/chatMediaEvents.test.mjs` (6 server tests).
- `tests/regression/browserChatMedia.test.mjs` (2 two-account browser tests).

**Changed**
- **Server:** `server.ts`, `server/chatCards.ts`, `server/chatGroups.ts`, `server/messagePreview.ts`, `server/persistence.ts`.
- **App:** `src/pages/MessagesPage.tsx`, `src/components/chat/GroupChat.tsx`, `src/components/ChatMediaViewer.tsx`, `src/services/chatCards.ts`, `src/services/api.ts`, `src/types/index.ts`, `src/context/SocketContext.tsx`, `src/context/AuthContext.tsx`.
- **Tests:** `tests/harness/fakeTranslate.mjs` (test-only reminder timing).

**Fixed on the way:** in a private chat you were looking at, new messages still showed a pop-up and sound. Groups already handled this; private chats now do too.

## 11. Known limits
- **Public links to uploaded files:** uploaded photos, videos and documents are still stored on Cloudinary with links that are long and hard to guess but open without signing in (as before this change).
  - Making them fully private needs Cloudinary "authenticated" delivery plus signed links from the server. That is an external-service change for the owner to approve.
  - Camera photos kept inside messages are already private.
- **Video trimming:** not available in iPhone Safari (the full video is sent, and the screen says so).
- **Background uploads:** they run while Echat Chat is open. Closing the app cancels them, and the tray is gone on the next open.
- **Link previews:** they use the existing eChat preview route, which asks microlink.io for page titles (as the chat already did). Addresses that are not public get no preview.
- **Reminder timing:** reminders are timed by the Render server. If it is asleep or restarting at that moment, the reminder goes when it is back, or not at all once the event has started.
- **Bigger videos:** the 30 MB video limit and the 10 MB document limit are the existing upload limits.
