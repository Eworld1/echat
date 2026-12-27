# Echat Chat: Go Live, Message Yourself and Share Live, final report

Scope: Echat Chat only (`/chat`, `src/messenger/`, the shared chat screens in their Echat Chat mode).
The main Echat app's feed, Reels, Marketplace, navigation and Go Live were not changed.
Built in 4 stages, each tested, published and checked live:

| Stage | What | Commit |
|---|---|---|
| 1 | You (Message yourself) | 89251fe |
| 2 | Go live from the Chats ⋮ menu (preview, Friends / Link access / Private) | 0bbafa3 |
| 3 | Share Live (link page, copy, share, send in Echat Chat, Watch live in chats) | 49b12b0 |
| 4 | Watching without an account (opt-in), tests, this report | (this commit) |

## Status at a glance

**Fully implemented and tested**
- Message yourself: one private chat per person; notes, links, photos, videos, documents and voice notes;
  forward into it (it says who wrote the original); search; delete one; clear; on all my devices.
- Go live from the ⋮ menu: camera preview, front / back camera, microphone and camera on / off, title,
  Friends / Link access / Private, viewer count, "joined" / "left", comments, pause, end and summary.
- Share live: link, Copy, the phone's share menu, Send in Echat Chat, invite friends, "Watch live" on
  links in chats, a page for people who are not signed in, ended links.
- Watching without an account (when the broadcaster turns it on): video, sound, comments to read.
- Server-side access checks for every viewer; network drops; the end of a live for everyone.

**Implemented, awaiting outside configuration**
- Nothing new. Go live uses the LiveKit keys already set on Render for Echat Conference and Live Connect
  (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET). If those are ever removed, Go live says "not
  available right now" instead of failing silently.
- "Share to other apps" uses the phone's own share menu. Browsers without one (most computers) show only
  Copy and Send in Echat Chat.

**Not implemented**
- Recording lives for later (needs LiveKit recording plus paid storage; not asked for here).
- Links inside chat messages are plain text in every chat (they were before too). Live links get their own
  "Watch live" button; other links are listed under Media, links and docs.
- Inside the live's video room (LiveKit), the app of someone watching without an account could technically
  read the Echat account ids and names of people in that room (the same ids used in public profile links;
  no emails or phone numbers). Echat itself never sends visitors any ids. Fully hiding them needs the
  room to use separate per-live names for everyone. Decided on 27 December: leave it for now; it is
  planned as its own later stage (see section 11).

## 1. Files and components created

- `src/components/chat/liveconnect/MenuGoLive.tsx`: the Go live preview and choices (+ the guest switch).
- `src/components/chat/liveconnect/LiveShare.tsx`: the Share live sheet.
- `src/components/chat/liveconnect/LiveLinkButton.tsx`: "Watch live" under a live link in a chat.
- `src/messenger/LiveLinkLanding.tsx`: the link's page for people who are not signed in.
- `src/messenger/GuestLiveScreen.tsx`: watching without an account (loaded only when used).
- `src/services/liveGuest.ts`: the requests a visitor makes.
- Tests: `selfChat`, `browserSelfChat`, `liveMenu`, `browserLiveMenu`, `liveGuests`, `browserLiveGuest`.

## 2. Existing files changed

- Server: `server.ts` (messages to yourself; the link page passes the sign-in check only after the token is
  checked; the visitor key header), `server/persistence.ts` (who wrote a message forwarded to yourself),
  `server/liveConnect.ts` (⋮ menu lives, audiences, the link page, visitors).
- App: `src/pages/MessagesPage.tsx` (the self chat in the list and chat, "Watch live"),
  `src/components/chat/ForwardSheet.tsx`, `ChatActions.tsx`, `GroupChat.tsx` (forward to yourself),
  `src/services/api.ts`, `chatCards.ts`, `chatBackup.ts`, `src/services/liveConnect.ts`,
  `src/components/chat/liveconnect/LiveConnectHost.tsx`, `LiveConnectScreen.tsx`, `src/messenger/MessengerApp.tsx`.
- Older tests updated for the new menu item (`browserStatusPrivacy`: 8 items), the Share sheet
  (`browserLiveConnect`: Invite friends is one tap further), and a timing-safe "too fast" check in the
  main Echat live test (`browserLiveFinal`, test only).

## 3. Database changes

- No new collections, no migrations, nothing deleted or rewritten.
- Messages to yourself are ordinary private messages whose sender and receiver are both you (so there is
  exactly one such chat per person and nobody else can read it), saved as already read. A message forwarded
  into it may carry `forwardedFrom: { name }`, set by the server.
- Lives are kept in the Render server's memory (as before for Live Connect), not in a database. Video never
  touches the database.

## 4. New APIs

| Route | Who | What |
|---|---|---|
| `POST /api/dm/<my id>` | me | a message to myself (existing route, now allowed for myself) |
| `POST /api/live-connect` with `source.kind = 'menu'` | signed in | go live from the ⋮ menu; `audience: friends / link`, `guests` |
| `GET /api/live-connect/public/<live>` | anyone | the link page: name, photo, title, state (Link access, or lives I may watch) |
| `POST /api/live-connect/public/<live>/watch` | no account | a watch-only ticket and a private key (when allowed) |
| `GET /api/live-connect/public/<live>/comments` | visitor key | comments to read, the count, still on |
| `POST /api/live-connect/public/<live>/leave` | visitor key | gives the place back |
| `POST /api/live-connect/<live>/guests` | the broadcaster | let people without an account watch, or not |

## 5. Streaming technology

LiveKit (an SFU), the same as Echat Conference and Live Connect. The broadcaster sends camera and
microphone once; LiveKit sends them to each viewer. The Render server only gives out tickets and keeps the
live's details; it never carries video. Viewers' tickets can only watch.

## 6. Third-party services

- LiveKit Cloud (already in use). Each viewer uses LiveKit minutes; Private lives use none (the preview
  never leaves the phone). Lives open to people without an account can draw more viewers, so they are off
  by default and capped at 50 visitors per live. Your plan's included minutes and current use are in the
  LiveKit Cloud dashboard (Billing / Usage).
- No new services, no new keys.

## 7. Environment variables

None new. Existing on Render: `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (server only; never in the app).

## 8. Security and privacy

- Message yourself: only you are on both sides, so other people's requests for it find nothing
  (tested: they can't read, react, report or delete). Never sends notifications. Kept out of the main
  app's Messages and every other list.
- Every viewer is checked by the server. A Friends live's link gives a stranger nothing ("not available",
  the same as an ended live, so a private live is never confirmed). Blocked and removed people never watch.
- Live ids are long and random (`live_` + 20 hex characters). Links stop working when the live ends.
- The link page and visitors get names, photos and words only, never account ids. A faked sign-in on
  the link page counts as signed out.
- Visitors: off by default; Link access only; watch-only tickets under random names; private keys per
  visit; 6 tickets per address per 10 minutes; at most 50 at once per live; the broadcaster can remove
  one or switch them all off at once; they can't comment or react.
- Private never reaches the server.

## 9. Tests

Full suite before this stage: 336 / 336 (stage 3). This stage's full run: 338 / 340 on a busy machine (about 1 hour). The 2 that failed were rerun on their own and passed: the Share Contact / Quick Replies browser test (1 / 1), and the Go live menu browser test (its browser did not start in time under load; on its own it first timed out waiting for the summary at load 16, then passed 1 / 1 once the machine was quieter). Nothing was changed to make them pass.

Required by the spec, and where each one is proven (real Chrome, phone and computer sizes, real video and
sound through a LiveKit server on the test computer; nothing reaches the real site):

| Check | Test | Result |
|---|---|---|
| One personal chat each; messages send and stay | selfChat, browserSelfChat | passed |
| Forwarding (private and group), says who wrote it | selfChat, browserSelfChat | passed |
| Photos, videos, documents, links, voice | selfChat, browserSelfChat | passed |
| Personal chat private | selfChat | passed |
| Search, delete one, clear | browserSelfChat | passed |
| Start and end a live | browserLiveMenu | passed |
| Camera and microphone permission, front / back switch, microphone off | browserLiveMenu | passed |
| Viewers join allowed lives; count; joins and leaves | liveMenu, browserLiveMenu | passed |
| Live comments | liveMenu, browserLiveMenu, browserLiveGuest (+ the 25 comment tests below) | passed |
| Network drops | browserLiveGuest (visitor), browserLiveConnect (viewer and LiveKit outage) | passed |
| Links made correctly and open | liveMenu, browserLiveMenu | passed |
| Friends watch; people with the link watch; visitors watch when allowed | liveMenu, browserLiveMenu, liveGuests, browserLiveGuest | passed |
| Unauthorised people blocked | liveMenu, liveGuests | passed |
| Ended lives can't be watched | liveMenu, browserLiveMenu, liveGuests, browserLiveGuest | passed |
| Main app untouched (no personal chat there) | browserSelfChat, whole suite | passed |
| 1-to-1 and group messaging, calls, Updates, Channels, Events, Linked devices, Broadcast lists, notifications, sign-in | the whole existing suite | see the full run above |

Live comments (asked for separately on 27 December): all 25 comment tests passed, for the main Echat app
(10: liveChat, liveChatQuota, browserLiveChat, browserLiveFinal) and Echat Chat (15: liveConnect, liveMenu,
browserLiveConnect, browserLiveMenu).

## 10. Still to do by you

- Try it on real phones: go live from ⋮, share the link to someone by WhatsApp, open it signed out.
- Keep an eye on LiveKit minutes in its dashboard if you turn on watching without an account often.

## 11. Later stage (not started): hide account ids inside the video room

Decided on 27 December to leave this for later. Nothing has been changed for it.

- What: inside a live's LiveKit room, everyone (host, viewers, people on camera, visitors) would join under
  a separate name made just for that live, instead of their Echat account id. The server would keep the
  link between the two and never send it to the room.
- Why: today, the app of someone watching without an account could technically read account ids (not
  emails or phone numbers) of the people in that room.
- Touches: server/liveConnect.ts (tickets, viewers, seats, removing people, the summary) and the Live
  Connect screens that find the host and guests by their room name. Echat Chat only.
- Needs: no new service, key or cost. It would need its own tests and a full run before publishing.
