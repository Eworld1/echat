# Echat Chat — Updates tab, Phase 1: menu, Status privacy, sharing

Date: 21 December 2026. Phase 2 (Chats menu) and Phase 3 (Linked Devices) are **not** started.

## 1. What was built

### Updates tab ⋮ menu
The ⋮ button at the top of the Updates tab now shows these items first:

| Item | What it does |
|---|---|
| Create channel | Opens the existing "New channel" form. |
| Status privacy | Opens the new Status privacy screen. |
| Starred | Opens a list of starred messages from all chats. |
| Events | Opens a list of events from all chats and groups. |
| Settings | Opens the Settings tab. |

The items that were already in the menu (Open Echat, Settings, Install, Log out) are still there, under a line.

### Status privacy screen
- **My contacts.** Contacts means people who are friends both ways, with nobody blocked.
- **My contacts except…** Shows how many people are excluded, with an Edit button. The picker has search, lets you tick several people, untick people, and save.
- **Only share with…** Shows how many people are chosen, with an Edit button. It needs at least one person.
- **Close friends.** Use "Include people" or Edit to choose them.
  - When you post a status, every status composer has a **Share with: My status privacy | Close friends** choice. This covers photo/video, voice, text, and stickers & polls statuses.
  - Close-friends statuses have a green star on the story card and a "Close friends" label in the viewer.
- **Allow sharing switch:** "Let people who can see your status reshare and forward it."
- **EWorld Story switch:** "Automatically share my EChat Chat status to my EWorld story."
- **Note at the bottom, word for word:** "Changes to your privacy settings won’t affect statuses you shared already."
- **Only Me conflict.** If Security & Privacy › Status is set to Only Me, the screen says so. Choosing an option on this screen turns Only Me off.
- **States.** The screen has loading, error with Retry, empty, and "Saved" states.

### Reshare and forward a status
- In the status viewer, Share now offers two new actions:
  - **Reshare to my status.** The new status says "Reshared from <name>" and uses your own audience.
  - **Forward to chats.** You can pick people or groups, up to 5 at a time. The photo, video or voice note is sent with "Status from <name>".
- If the owner turned sharing off for that status, the Share button is not shown, and the server refuses reshare or forward requests.
- The owner can always forward their own status.

### Share EChat or EWorld posts
- The feed's Share window has two new buttons that work separately from each other:
  - **Share to EChat Chat Status**
  - **Share to EWorld Story**
- Each one shows a preview of the post with "Shared from <author>'s post", lets you add a caption, and then shares.
- Text, photo (up to 10) and video posts are supported.
- **What can be shared:** a public post, or your own post unless it is set to Only me. Friends-only posts by other people can't be shared.
- **No duplicates:** pressing Share again after a failure never creates a second status.

### Where a status shows
- A status made in Echat Chat shows in Updates. It also shows on the EWorld stories row when the EWorld Story switch is on.
- **It is one status shown in two places, not a copy.** So there are no duplicates and no loops, and both places have exactly the same audience.
- Stories made on EWorld still show in both places, as before.
- "Share to EWorld Story" from the feed shows on EWorld only.

## 2. Security and privacy (checked on the server)
- **The server decides who can see each new status.** It uses your saved choices at the moment you post: My contacts, except, only, or close friends. That list is saved on the status itself, so later changes don't affect statuses already shared.
- **Firestore statuses** (photo, video, voice): Firestore rules only let people on that list read them.
- **Server statuses** (text):
  - The server checks every list request and every view request.
  - Opening one directly by its ID returns "not available" to anyone not on the list. Before this change, the view endpoint answered anyone who had the ID.
- **The audience list is never sent to viewers.**
- **Your lists are private.** Excluded people and close friends are never sent with your profile to other people.
- **Reshare, forward and share-post all go through the server.**
  - Reshare and forward check, again, that you can see the status right now, that it hasn't expired, that nobody is blocked, and that sharing was allowed.
  - Share-post checks the post's own privacy and its author's Posts setting.
  - Forward then sends through the normal message route, so blocking, "who can message me" and group rules still apply.
- **Limits:**
  - **Rate limits:** 60 shares per 10 minutes and 120 privacy changes per 10 minutes, per person.
  - **Input checks:** only people from your contacts can be put in a list, and the server checks every value it is sent.

## 3. Files changed
- **Server**
  - New: `server/statusPrivacy.ts`.
  - Changed: `server.ts` (story routes, wiring, rate limits), `server/types.ts`, `server/db.ts` (lists hidden from others; saving story extras), `server/chatStars.ts` (all chats), `server/chatEvents.ts` (events list), `server/chatCards.ts`.
- **App**
  - New:
    - `src/services/statusPrivacy.ts`
    - `src/messenger/updates/StatusPrivacy.tsx`
    - `src/messenger/updates/UpdatesScreens.tsx`
    - `src/components/reels/StatusAudiencePicker.tsx`
    - `src/components/reels/StatusShareActions.tsx`
  - Changed:
    - Echat Chat shell: `MessengerApp.tsx`, `EchatChatParts.tsx`, `channels/Channels.tsx`
    - Stories: `StoriesBar.tsx`, `reels/StoryComposer.tsx`, `reels/CreateStudio.tsx`, `reels/ReelSheets.tsx`, `reels/StoryViewer.tsx`, `CreateStoryModal.tsx`, `services/reels/reelsStore.ts`
    - Sharing and chats: `SharePostModal.tsx`, `pages/MessagesPage.tsx`, `chat/GroupChat.tsx`
    - Other: `services/api.ts`, `types/index.ts`
- **Tests**
  - New: `tests/regression/statusPrivacy.test.mjs` (5 server tests), `tests/regression/browserStatusPrivacy.test.mjs` (2 browser tests).

## 4. APIs

| Method + path | Purpose |
|---|---|
| `GET /api/status-privacy` | Read my settings and my contacts. |
| `PUT /api/status-privacy` | Save my settings. |
| `GET /api/status-audience?surface=chat\|eworld&closeFriends=1` | The audience the server works out for a new status. |
| `POST /api/statuses/reshare` | Reshare a status. |
| `POST /api/statuses/forward` | Forward a status to chats. |
| `POST /api/statuses/share-post` | Share a feed post to a status or story. |
| `GET /api/chat-stars?all=1&before=` | Starred messages from all chats, in pages. |
| `GET /api/chat-events` | My events from all chats. |

**Changed:**
- `GET /api/stories` now checks the audience saved on each status.
- `POST /api/stories` now accepts `surface` and `closeFriends`.
- `POST /api/stories/:id/view` now refuses people who aren't allowed to see the status.

## 5. Database changes
All changes only add things. Nothing is deleted or renamed.
- **User record:** new field `statusPrivacy`, private to its owner.
- **Statuses** (Firestore `stories` and server stories): new optional fields `placements`, `closeFriends`, `allowSharing`, `statusAudience`/`audience`, `resharedFrom`, `sharedPost`, `allowedViewers` (server stories), `requestKey`.
  - Old statuses don't have these fields and behave exactly as before.
- **MongoDB:** new collection `echat_eventIndex` (lists events per chat). It is filled from new events, and filled once from saved event reminders for older events.
- **New index:** `echat_chatStars {uid, starredAt}`.
- **Undoing it:** none of the new fields are needed by older code. Deploying the previous version and dropping `echat_eventIndex` reverses everything.
- **Firestore rules:** unchanged, no rules deploy needed.

## 6. Tests
- **New server tests:** 5, using 3 to 5 accounts each, all passing. They cover:
  - each privacy option, close friends, and the EWorld switch;
  - Only Me;
  - excluded people and strangers opening statuses directly by ID;
  - reshare and forward with sharing ON and OFF, for both kinds of status;
  - duplicate retries;
  - feed post sharing rules;
  - Starred and Events from all chats.
- **New browser tests:** 2, in real Chrome on phone, tablet and desktop with 3 to 5 accounts, all passing. They cover:
  - the menu;
  - the Status privacy screen, saved and still there after a reload;
  - Back;
  - Starred opening an old message;
  - Events with an answer saved from the list;
  - Create channel and Settings;
  - the Share button hidden when sharing is OFF;
  - reshare from the viewer;
  - the close-friends star;
  - Echat-Chat-only statuses missing from the EWorld row;
  - a feed post shared to a status with a caption and the author credit.
- **Full suite:**
  - **Run L:** 244 of 244 passed.
  - **Run K:** 243 of 244. The one failure was the older Share Contact phone-picker step, which waits only 5 seconds and isn't touched by Phase 1. It passed in run L.
  - **Run M:** 83 of 83 passed, then it hung on `tests/learning/progress.test.mjs` (eChat Learning, not changed here) and was stopped. Published on your decision.
- **To fix later:** `tests/learning/progress.test.mjs` can hang forever and needs a time limit. It was not changed in this phase.

## 7. Known limits
- **Photo and video links (Cloudinary) are public links.** The app only gives a status's link to the people allowed to see it, and the server checks every status request. But anyone who already has a link can open it outside Echat. Making Cloudinary media private is still your decision, because it changes an outside service.
- **Forwarded or reshared photos keep the same file.** A forwarded status becomes a normal chat message. As with any message, someone could screenshot it.
- **A reshare** copies the photos, video or voice, the caption and the music. It does not copy polls or stickers.
- **Voice posts** can't be shared to a status yet.
- **The Events screen** lists events and lets you answer them. Creating events from that screen is in Phase 2; for now, events are still made inside a chat with + › Event.
