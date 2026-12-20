# Echat Chat — Location sharing and Polls

Spec of 2026-12-20: "Echat Chat – Location sharing and Poll features". Both features exist **only in Echat Chat** (`/chat`). They are reached from the **+** (attach) button in 1-to-1 and group chats. The main Echat app has no Location or Poll button. If a poll arrives there, it shows read-only with "Open Echat Chat to vote".

## 1. What people can do

### Location (+ → Location)
| Choice | What happens |
|---|---|
| Send your current location | Map preview, the street address (when found), the accuracy. Sent only when the person taps it. |
| Share live location (15 minutes, 1 hour, 8 hours) | A live card with "Sharing live", time left and "Updated … ago". The position updates while Echat Chat is open on the sender's phone. |
| Search for a place or address | Results list → pick one → it shows on the map → "Send this location". |
| Drop a pin | Tap the map (or drag the pin) → the address is looked up → "Send this location". |
| Cancel | The back arrow or the phone's Back closes the screen and sends nothing. |

The location card shows:
- a map picture, the place name and address;
- the sender's name (in groups) and the time;
- **Open in Maps**: Google Maps everywhere, Apple Maps on iPhone, "Other map app" on Android.

Tapping the map opens Google Maps.

The live card lets the sender **Stop sharing** (with a confirmation). The other people in the chat get "… stopped sharing live location".

### Poll (+ → Poll, in groups and 1-to-1 chats)
- **Question:** required, up to 200 characters.
- **Options:** 2 to 12, each up to 100 characters. Empty or duplicate options are refused.
- **Switches:** Allow multiple answers, and Anonymous voting.
- **The card:** question, options, tick or checkbox, count, bar and %, "N people voted", live results.
- **Voting:**
  - Tap to vote. Tap another option to change your vote, or the same one to take it back.
  - Multiple-answer polls say that percentages can add up to more than 100%.
  - Percent = people who picked that option ÷ people who voted.
- **Who voted:** non-anonymous polls show voter names under each option. Anonymous polls show totals only.
- **End poll:** the poll's creator, or a group admin. After a confirmation the poll shows **Ended** and "Final results", and voting is closed.

### Message actions
| Action | Location | Poll |
|---|---|---|
| Reply | Yes (quote says "Location: …" / "Live location") | Yes (quote says "Poll: question") |
| Reactions | Yes | Yes |
| Forward | Places and pins: yes, as a normal location. **Live locations can't be forwarded** (the server refuses too) | Yes: a **new poll** with the same question, options and settings, a new id, the forwarder as creator, **zero votes** |
| Delete for me | Yes. If the sender hides their own live location, sharing stops | Yes |
| Delete for everyone | Yes (sender; group admins in groups). Coordinates are wiped and live sharing stops | Yes. Poll data and votes are wiped |
| Edit | No (text messages only) | No |

## 2. Files

**New**
- `server/chatCards.ts`:
  - checks for locations and polls;
  - what each viewer may see;
  - vote / end-poll / live-update / stop routes;
  - the live-session timer;
  - place search and address proxy.
- `src/services/chatCards.ts`:
  - sending cards, votes, place search;
  - the phone's location (permission, errors, help text per phone);
  - the live-sharing watcher.
- `src/components/chat/ChatCardBubbles.tsx`: the location card, live card and poll card (main chunk, small).
- `src/components/chat/ChatCardSheets.tsx`: the Send location screen (Leaflet map) and the Create poll screen. This is a lazy chunk, loaded only when opened.
- `tests/regression/chatCards.test.mjs`: 17 server tests, including MongoDB.
- This document.

**Changed**
- `server.ts`:
  - private messages accept `sharedLocation` / `poll`;
  - per-viewer presentation;
  - delete wipes the cards and stops live sharing;
  - routes registered;
  - `/api/chat-cards` and `/api/places` are private.
- `server/chatGroups.ts`: the same for group messages; each member gets their own view of a poll.
- `server/persistence.ts`: `location?` and `poll?` on message records.
- `server/messagePreview.ts`: previews "Location: …", "Live location", "Poll: …".
- `src/pages/MessagesPage.tsx`:
  - cards in bubbles;
  - Location / Poll in + (Echat Chat only);
  - send, forward rules, "stopped sharing" notice.
- `src/components/chat/GroupChat.tsx`: the same for groups; admins can end polls.
- `src/services/api.ts`: message type.
- `src/context/SocketContext.tsx`: the `live_location_stopped` event.
- `src/context/AuthContext.tsx`: logout stops any live sharing on that phone.
- `src/messenger/MessengerApp.tsx`: reopening Echat Chat resumes unfinished live sharing (only if location is still allowed).
- `package.json`: **leaflet** (free, open-source map library) and its types.
- `tests/harness/fakeTranslate.mjs`: a fake OpenStreetMap place service for tests.
- `tests/regression/browser.test.mjs`: the browser test.

## 3. Database changes (backward-compatible, nothing deleted)
- **Private and group messages:** two new optional fields, `location` and `poll`.
  - Old messages are unchanged.
  - Older app versions show these messages as an empty bubble until they update.
- **`location`:**
  - Saved: `{ lat, lng, name?, address?, source: current|place|pin|live, live?: { startedAt, expiresAt, updatedAt, accuracy?, endedAt?, endReason? } }`.
  - Live sharing keeps **only the newest position**, never a history.
  - When it ends, `lat`, `lng`, `name` and `address` are **removed**, keeping only "ended".
- **`poll`:**
  - Saved: `{ id, question, options[{id,text}], multiple, anonymous, creatorId, createdAt, votes: { personId: [optionIds] }, endedAt?, endedBy? }`.
  - The server must know who voted so that a vote can be changed and never counted twice. For anonymous polls this is **never sent to anyone**.
- **New collection `echat_liveLocations`:** `{ id = messageId, kind, messageId, senderId, expiresAt }`, with an index on `expiresAt`.
  - One row per running live share, removed when it ends.
  - After a server restart it is used to end shares on time.
  - It holds no coordinates.

## 4. API and real time
| Route | Who | What |
|---|---|---|
| `POST /api/dm/:userId` `{ sharedLocation }` or `{ poll }` | sender | New location / poll message (also `replyToId`, `clientId`, `forwarded`). The field is `sharedLocation` because the server's form check treats `location` as a profile text field. |
| `POST /api/chat-groups/:id/messages` (same body) | group member | The same in a group (also respects "only admins can send"). |
| `POST /api/chat-cards/:messageId/vote` `{ optionIds }` | people in that chat | Vote / change / take back (`[]`). 409 `poll-ended` after the end. |
| `POST /api/chat-cards/:messageId/end-poll` | creator, or group admin | End once (second time 409). |
| `POST /api/chat-cards/:messageId/live` `{ lat, lng, accuracy }` | the sender only | New live position. 410 `live-ended` after Stop or expiry. Updates closer than 4 s apart are ignored. |
| `POST /api/chat-cards/:messageId/stop-live` | the sender only | Stop now; tells the chat. |
| `GET /api/places/search?q=&lat=&lng=` | signed in | Place search (20 a minute per person). |
| `GET /api/places/reverse?lat=&lng=` | signed in | Street address for a spot. |

**Real time:** the existing WebSocket is used.
- Private chats: `direct_message`, `direct_message_updated`.
- Groups: `chat_group_message`, `chat_group_message_updated`.
- Live sharing: the new `live_location_stopped` event.

Every person gets their own copy, so a poll carries their own choice and never anyone else's in an anonymous poll.

**Votes at the same moment:** they are queued one at a time per message, and each change re-reads the saved poll. 12 votes at once all counted in the tests.

**Live updates from the phone:**
- The browser's `watchPosition`.
- Sent at most every 15 s, and only when the phone moved 15 m or more (else a refresh once a minute).
- The newest spot is never lost.
- Stops by itself at the end time, on Stop, on logout, or when the server says it ended.

**Automatic end:** enforced by the **server**.
- Each share has a timer, rebuilt from `echat_liveLocations` after a restart.
- The server refuses updates after `expiresAt`, even if the timer has not run yet.
- It never shows coordinates for an ended share.

## 5. Security and privacy
- **Permission:**
  - The phone's location is read only after the person taps "Use my location", "Send your current location" or "Share live location".
  - If permission was already given, the screen shows where they are, but **nothing is sent until they tap Send**.
  - A blocked permission is never asked again automatically. The screen explains how to allow it on iPhone, Android or a computer, with "Try again".
  - "Location not available" and "took too long" have their own messages. Search and pin still work.
- **Who can see it:**
  - Only the two people in a private chat, or the members of a group (from when they joined), receive or can reach a location or poll.
  - Everyone else gets "not found" from every route.
  - Everything is checked on the server.
- **No public links:** coordinates are never put in a public URL. Open in Maps passes them to the map app the person chose.
- **Third parties:**
  - Map pictures come from free OpenStreetMap tiles. Each phone that shows a map asks OpenStreetMap for the tiles around that spot, so OpenStreetMap sees roughly which area is being viewed.
  - Place search and address lookup go **through Echat's server** to OpenStreetMap Nominatim. Addresses are rounded to about 10 m. The app name is sent, with no personal details.
  - No account, key or payment is needed.
- **Live sharing:**
  - Stops on Stop, at the end time, when the message is deleted, or when the sender hides it.
  - Ended shares can never be restarted (only a new share can be started).
  - Forwarding a live location is impossible.
- **Anonymous polls:** a real server rule. No route and no live update includes voter ids. The tests check every copy.

## 6. Limits and open points
- **Background:** phones pause web apps in the background, so live positions only update while Echat Chat is open on the sender's phone. The card says this. Nothing claims non-stop tracking.
- **Map service:** OpenStreetMap's free tile and search servers are meant for light use.
  - If Echat grows a lot, move to a paid or self-hosted tile and search service. Nothing paid was added.
  - The server sends at most one search a second, caches results for 24 h, and searches only when Search is tapped (not on every letter).
- **Offline:** a location or poll can't be sent offline (it says so). Text, voice notes and photos still queue as before.
- **Older app versions:** these messages show as an empty bubble there. The app updates itself on the next open.
- **Real devices:** browser tests used a phone-size and a computer-size Chrome with simulated GPS. Real Android and iPhone checks are in the phone steps below.

## 7. Tests (see the delivery message for the two runs)
- **`tests/regression/chatCards.test.mjs` (17), location:**
  - current location in a private chat and a group;
  - search, pin;
  - outsiders and non-members refused;
  - checks on bad input;
  - 15 min / 1 h / 8 h;
  - live updates reach the other person live;
  - only the sender may update or stop;
  - Stop;
  - automatic expiry by the server timer;
  - no updates after the end;
  - deleting stops sharing;
  - reply, reactions, forward of a place.
- **`tests/regression/chatCards.test.mjs`, polls:**
  - 2 and 12 options, 13 refused;
  - empty question or option, duplicates, too long;
  - two people vote, change, take back, repeats;
  - single vs multiple;
  - percentages over 100%;
  - anonymous (no voter ids in any route or live copy);
  - non-anonymous voters;
  - 12 votes at the same moment;
  - End (creator / admin only, once, votes frozen, results kept);
  - forward = fresh poll;
  - delete for me / everyone;
  - group admin delete.
- **`tests/regression/chatCards.test.mjs`, MongoDB:** the fields and the `echat_liveLocations` collection on a throw-away MongoDB.
- **Browser test (phone + computer):**
  - permission blocked, GPS unavailable;
  - current location with address and map;
  - Open in Maps link;
  - search, pin;
  - live 15 min ends by itself on both screens;
  - live 1 h started and stopped;
  - live 8 h: the phone moved and the other screen got the new spot, then Stop and the "stopped sharing" notice;
  - Forward hidden on live locations;
  - group poll: empty question, 12-option limit, empty and duplicate options, multiple answers, live %, names, change vote, End;
  - anonymous poll in a private chat;
  - the main app has no Location or Poll and can't vote;
  - no app errors.

## 8. Phone checklist (two phones, A and B, both in Echat Chat)
1. On both phones open Echat Chat and tap **Refresh** if an update notice shows.
2. **A**, private chat with B: **+ → Location**. The first time, tap **Use my location** and choose **Allow**. Check that the map and your street show, then tap **Send your current location**.
3. **B**: the card shows the map, place and time. Tap **Open in Maps** → Google Maps (or Apple Maps on iPhone) opens at that spot.
4. **A**: **+ → Location**, type a place (e.g. "National Stadium") → **Search** → pick it → **Send this location**.
5. **A**: **+ → Location**, tap anywhere on the map → **Send this location**.
6. **A**: **+ → Location → Share live location → 15 minutes → Share live location**. Walk a little with Echat Chat open. On **B** the position moves within about 15–30 s and "Ends in …" counts down.
7. **A**: tap **Stop sharing** → confirm. **B** sees "Live location ended" and "… stopped sharing live location".
8. Start another live share for **15 minutes** and leave it. After 15 minutes both phones show "Live location ended" by themselves.
9. **Permission test:** in your browser or phone settings, block location for Echat Chat → **+ → Location**. You see "Location permission is off" with steps. Allow it again and tap **Try again**.
10. In a **group** with B: **+ → Poll**. Try Send with no question (error), add options up to 12 (Add option disappears), remove some, turn on **Allow multiple answers** → **Send poll**.
11. **B** votes. On A the numbers and % change at once. B taps another option to change, or the same one to take the vote back.
12. Make an **Anonymous** poll. Votes show only totals, with no names, on both phones.
13. **A** (creator): **End poll** → confirm. On B it says **Ended** and options can't be tapped.
14. Hold a poll → **Forward** to someone. It arrives as a new poll with 0 votes. Hold a live location: there is no Forward.
15. Hold a location or poll → **Reply**, a **reaction**, and **Delete for everyone**. All work.
16. In the **main Echat app** (not Echat Chat), open the same chat → **+** has no Location or Poll.
