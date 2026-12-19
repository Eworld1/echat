# Echat Chat — install detection and call history

Spec of 2026-12-19: "PWA installation detection & complete call history fix". Three stages:

| Stage | What | Commit |
|---|---|---|
| 1 | Install promotions disappear once Echat Chat is installed on the device | `744862a` |
| 2 | Every 1-to-1 call is saved in call history (server + MongoDB) | `0fbd7b2` |
| 3 | WhatsApp-style Calls tab | `e88f94a` |
| + | Group calls in call history | `30c714d` |

## 1. The two problems

**Install button still showing.** Echat Chat counted as installed only when it was opened from its own icon (`/chat?source=pwa`). Opening the installed app any other way showed Install again, for example from a link or from main Echat. The ⋮ menu item "Install Echat Chat" had no check at all. The Install button in main Echat's "Open in Echat Chat for faster chat?" popup had none either.

**Calls tab empty.** The phones connect 1-to-1 calls through a Firestore document `calls/{id}`:
- the caller creates it (`ringing`);
- the receiver answers or declines it;
- whoever hangs up writes the end and the length.

The server's call history listened for a different set of signals: socket events (`call:initiate`, `call:answer`, …) that the app never sends. So nothing was saved, and Calls always said "No calls yet". The missed-call chat items ("Missed video call") came from a separate path, so they still appeared in chats.

## 2. Files

**Stage 1**
- `src/services/chatInstall.ts`: install detection and the `useChatInstalled()` hook
- `src/messenger/MessengerApp.tsx`: header button, menu item and Settings row only when not installed
- `src/messenger/InstallChatSheet.tsx`
- `src/components/OpenMessengerPrompt.tsx`: no Install button when installed
- `src/pages/Settings.tsx`: card reads "Installed on this device"
- `public/manifest.webmanifest`: `related_applications` lists Echat Chat
- `tests/regression/browser.test.mjs`

**Stage 2**
- New: `server/callHistory.ts` turns a Firestore call into one history row, and recovers missed calls from old chat items
- New: `src/services/callHistory.ts` is the phone's report queue, with retry
- `server.ts`: `GET /api/calls` (paging, first-visit import, refresh of open calls) and `POST /api/calls/sync`
- `server/db.ts`: `upsertCallLog`, `getCallLog`, `callLogsFor(user, limit, before)`; no 90-day pruning
- `server/types.ts`: `CallLog` fields; `User.callHistoryImportedAt`
- `server/socket.ts`: the older socket call path also saves the call length
- `src/context/SocketContext.tsx`: reports every call change, and passes on the `call_history_changed` signal
- `src/services/api.ts`: `getCallHistory(before)`, `syncCalls(ids)`
- Tests: `tests/regression/callhistory.test.mjs` (new), `tests/regression/social.test.mjs`
- Test setup: `tests/harness/stack.mjs` builds the test website against the same emulator database the test server reads (as in production)

**Stage 3**
- `src/messenger/EchatChatParts.tsx`: the new `CallsTab`
- `tests/regression/browser.test.mjs`

## 3. Front end

**Install state** is kept per device, in that browser's storage, never on the account. It is "installed" when any of these is true:
- this window is the installed app: `display-mode: standalone` or iOS `navigator.standalone`, on `/chat`, not inside the Echat Android app, and either opened from its icon or the device already confirmed the install;
- the browser fired `appinstalled`;
- Chrome's `getInstalledRelatedApps()` lists Echat Chat.

It is checked again on load, when the app comes back to the screen, and when the display mode changes. It becomes "not installed" again when:
- Chrome offers the install again (`beforeinstallprompt` on `/chat`), or
- `getInstalledRelatedApps()` stops listing Echat Chat on a device where it listed it before.

**Call reporting.** After each change to a call, the phone queues the call id and tells the server. The changes are: started, rang on the receiver, answered, rejected, busy, failed, ended.
- The queue lives in this phone's storage (`echat_call_sync_queue`, at most 50).
- It is resent when the network comes back, when the app opens, and when Calls opens.

**Calls tab**
- Each row: profile photo (grey icon when there is none or it is private), name, arrow, label, time, and length for answered calls.
- Labels:

  | Call | Label |
  |---|---|
  | Answered | Incoming / Outgoing voice or video call |
  | Missed (incoming) | Missed voice / video call, in red |
  | Rejected | Rejected · … |
  | Rejected by the other person | Rejected by them · … |
  | Cancelled (outgoing; incoming shows as Missed) | Cancelled · … |
  | Failed | Call failed · … |
  | No answer (outgoing) | Not answered · … |
- Day headings: Today, Yesterday, weekday, then the full date.
- All / Missed filter.
- "Load older calls": 30 per page, no repeats.
- Tap a call to open that chat. The phone or camera button calls back with the same kind of call.
- Loading rows, an empty state, offline and error messages with Try again, and a note when call history can't be saved.
- Refreshes live when a call is saved on any of your phones or the other person's.

## 4. Back end

**`POST /api/calls/sync {ids: string[]}`** (max 20). For each id, the server:
1. reads `calls/{id}` itself with Firebase Admin;
2. checks the signed-in person is its caller or receiver;
3. saves one row with the same id.

Each id gets a result: `saved`, `unchanged`, `not_found`, `not_yours` or `invalid` (`unavailable` or `error` when the server can't read Firestore). A phone can never write call history directly. When a row changes, both people get the socket event `call_history_changed`.

**`GET /api/calls?limit=30&before=<startedAt>`** returns `{calls, hasMore, warnings?}`, newest first, only the signed-in person's calls.
- Each call: `id`, `partner`, `direction`, `callType`, `status`, `startedAt`, `answeredAt`, `endedAt`, `duration`.
- On the person's first visit, their past calls are copied in once (see section 6).
- Calls still "ringing", or answered and not ended, are read from Firestore again (max 5 per request). So a call whose end never reached the server is brought up to date.

Both routes sit behind the existing private-route check: the Firebase ID token must match the user. A missing or invalid token gets 401.

**How a Firestore call becomes a status**

| Firestore | Saved status |
|---|---|
| `answered`, ended with a length > 0 | answered, with that length |
| `answered`, not ended | answered, no length yet |
| `answered`, ended with length 0 (never connected) | failed |
| `declined` (reason `declined`) | rejected |
| `declined` (reason `no_permission`) | failed |
| `missed` (reason `cancelled`) | cancelled |
| `missed` (reason `failed`) | failed |
| `missed` (no_answer, unavailable, busy) | missed |
| `ringing`, ended by the receiver | failed |
| `ringing` for more than 2 minutes | missed |

Lengths are the ones the phones measured. Nothing is guessed.

## 5. MongoDB / data

- Call rows live in the server store's existing `callLogs` collection, saved to MongoDB like every other collection (`server/persistence.ts`). There is one row per call id.
- New optional fields: `duration`, `reason`, `callerName`, `receiverName`, `updatedAt`.
- Status gains `rejected` and `failed`. Older `declined` rows are shown as rejected.
- `callerName` and `receiverName` are used only when the person has no profile on the server. Otherwise the profile is used, respecting their photo privacy.
- New optional user field: `callHistoryImportedAt`.
- No new index: rows are served from the server's memory, which is loaded from MongoDB at startup.
- Nothing was deleted or rewritten. The old 90-day pruning of call rows was removed.

## 6. Old calls

- Firestore keeps every call document: the security rules say `allow delete: if false`.
- On each person's first Calls visit, the server copies in all of their calls from Firestore, up to 1,000 as caller and 1,000 as receiver.
- It then looks at old "Missed … call" chat items. These are written by the caller's phone when nobody answers. An item is skipped if a saved call matches it: same two people, same call type, within 3 minutes. Any other item is added as a missed call at the chat item's own time, with id `chatmissed_<message id>`, so it is never added twice.

## 7. Configuration

Nothing new. The server reads Firestore with the existing `FIREBASE_SERVICE_ACCOUNT_JSON` on Render, the same key used for push notifications and Wallet.

If that key is missing:
- `/api/calls/sync` answers 503;
- the Calls tab shows "New calls can't be saved right now";
- calls themselves still work.

## 8. Tests

**API (`callhistory.test.mjs`)**
- Every kind of call in the table above, for both people.
- Strangers see nothing and can't save; no login gets 401; bad ids are refused.
- Paging, and the first-visit import.
- Chat-item recovery without duplicates.
- A live call reported again and again (still one row), its real length, and the socket signal to the other person.
- A call whose end was never reported is healed when the list loads.

**Browser, two real browsers calling each other** (fake camera and microphone, real WebRTC):
- a voice call rejected;
- a voice call cancelled by the caller (missed for the receiver);
- a video call answered and talked for 3 seconds.

All three are saved for both people with the right status and length, and show in the receiver's Calls tab.

**Browser, Calls tab:** 35 past calls checked for:
- photo and name, arrows and labels;
- missed calls in red;
- time and length (1:05);
- day headings;
- call-back type;
- Load older (30, then 35);
- the Missed filter (12);
- tap opens the chat.

**Browser, install:**
- not installed: Install offered in the header, menu and Settings;
- installed: gone everywhere, including the installed app opened from a link and main Echat's popup and Settings;
- another device on the same account still sees Install.

## 9. Limits

- **iPhone / iPad:** a home-screen app has its own storage, separate from Safari. Inside the app there is no Install, but Safari can't know the app is there. Safari has no `appinstalled` event and no `getInstalledRelatedApps()`.
- **Uninstalling:** Chrome on Android can report it (Install comes back). Other browsers can't. There, Install comes back only when the browser offers the install again.
- **Echat Android app (Play):** a Trusted Web Activity shares Chrome's storage, so an install recorded in Chrome or in Echat Chat counts there too.
- **Very old calls:** if a missed call has neither a Firestore record nor a chat item, nothing is invented for it.

## 10. Group calls (added after the spec, `30c714d`)

A group call starts when someone in a 1-to-1 call taps **Add person**. The live-call server runs the room (`server/socket.ts`), so it records the call itself, with no report from a phone:
- **One row per group call** in `callLogs`, with an id the server makes (`group_<random>`), never the room name a phone chose. `callerId` is who started it and `receiverId` is empty.
- `group.participants` lists everyone invited, each with `outcome` (`invited`, `joined`, `no_answer`, `declined`, `busy`), `invitedBy`, `invitedAt`, `joinedAt` (first join) and `leftAt`.
- It is saved when the call starts, when someone is invited, joins, declines, stops ringing or leaves, and when the call ends. Each time, everyone in it gets `call_history_changed`.

**What each person sees in `GET /api/calls`**
- Fields: `group.people` (everyone else, with their outcome and who started it), `direction`, and `status` for them.

  | For me | Status |
  |---|---|
  | I joined | answered, with my own time from first join to last leave |
  | I declined | rejected |
  | No answer, busy, or the call ended while ringing | missed |
  | Still ringing | ringing |
- Only people in the call see the row.

**Calls tab**
- Two faces, the first names ("Ana, Ben +2"), and "Incoming / Outgoing group voice / video call".
- Tapping the row (or the people button) opens a sheet listing everyone, each with what happened, a **Message** button and a **Call** button. The phone's Back button closes the sheet.
- To call the group again: call one person, then tap Add person. That is the only way to start a group call today.

**Tests**
- `callhistory.test.mjs` uses five real socket connections: a host, the 1-to-1 partner, someone who joins and leaves, someone who declines, and someone still ringing when the call ends. It also checks that an outsider sees nothing.
- The browser Calls tab test checks the group row, the people sheet, and Back closing it.

**Limit:** group calls that took place before `30c714d` were not saved anywhere, so they can't be recovered.
