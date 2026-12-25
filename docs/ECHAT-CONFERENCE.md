# Echat Chat — Echat Conference (group and 1-to-1 calls)

Spec of 2026-12-24: "ECHAT CHAT — ECHAT CONFERENCE". It covers professional 1-to-1 and group audio/video calling, and applies to Echat Chat only. The main Echat app and Echat Live are unchanged.

Four stages, each published only after the full test suite passed:

| Stage | What | Commit |
|---|---|---|
| 1 | Group voice / video calls in Echat Chat groups, on LiveKit | `05c10f0` |
| 2 | Ringing: incoming group call screen, notification, ring again | `893f7d8` |
| 3 | Group calls in the Calls tab | `3891819` |
| 4 | 1-to-1 call screen polish + group calls open instantly + this report | this commit |

## 1. What existed before

- **1-to-1 calls** (audio and video) already worked:
  - WebRTC between the two phones, with the call set up through a Firestore `calls/{id}` document;
  - Metered TURN on Render, and the Echat server relay as a fallback.
- **Group calls** were a mesh, where every phone sends to every other phone, with a maximum of 8 people. They could only start with "Add person" during a 1-to-1 call. Group chats had no call button.
- **Calls tab and call history** already existed.
- **LiveKit** was already set up on Render for Go Live and Echat Learning classes.

## 2. Decisions

- **Group calls use LiveKit (the owner chose this).** Each phone sends its audio and video once, and LiveKit passes it on to everyone else. This scales to large groups, unlike the mesh. Cost: LiveKit Cloud bills per participant-minute on the owner's account.
- **1-to-1 calls stay on the existing WebRTC system.** It is tested and works; only its screen was redesigned.
- **Main app untouched.** MessagesPage and GroupChat are shared with the main app's Messages, so the conference UI only switches on inside Echat Chat (`chatApp` / `variant="messenger"`). The 1-to-1 call screen is shared too, so its new design applies only under `/chat`.

## 3. How it works

**Server** (`server/conference.ts`; routes under `/api/chat-groups/:id/conference`):
- **Status:** `GET` says whether a call is on in this group.
- **Start:** `POST` starts one, or joins the call already on. One call per group.
- **Join and leave:** `/join` and `/leave` (leave with `declined: true` means "said no to the ring").
- **Ring again:** `/ring`. Only someone in the call can use it, only for members not in the call, at most once per person every 20 seconds.
- **End:** `/end`. Only the person who started the call, or a group admin, can end it for everyone.
- **Access:** only group members can see, start or join a group's call. Each person gets a short LiveKit ticket for that one call room; the LiveKit keys never reach a phone.
- **Leaving the group:** someone who leaves or is removed from the group is taken out of its call, including the LiveKit room.
- **Empty calls:** a call with nobody in it for 2 minutes ends by itself.
- **Live updates:** members get `conference_started`, `conference_updated` and `conference_ended` over the socket, plus a push notification when a call starts.
- **Call history:** each call is one `CallLog` row with `conference: { groupId, groupName }`. The row is updated as people join, leave or decline.

**App:**
- `src/services/conference.ts`: the API, and the one-call-at-a-time session. `beginConference` opens the call screen at once and sets up the call behind it.
- `src/components/chat/conference/ConferenceHost.tsx`: mounted in Echat Chat. It rings on any tab, shows the "Connecting…" screen, and keeps the call open while you move between chats.
- `src/components/chat/conference/ConferenceScreen.tsx`, the call itself:
  - tiles that reflow for 1, 2, 4 or more people;
  - a green ring on whoever is talking, mic-off marks and connection bars;
  - speaker choice, camera, flip, mute, participants (with Ring / Ring everyone), and Leave / End for everyone;
  - "Reconnecting…" during network drops.
- **Group chat header** (`GroupChat.tsx`): one call button (Voice call / Video call), or a green Join while a call is on.
- **Calls tab** (`src/messenger/EchatChatParts.tsx`): the group's name and photo; outgoing, incoming, rejected or missed; your time in the call; Join while live; call the group again.
- **1-to-1 call screen** (`src/components/CallScreen.tsx`, Echat Chat only): plain dark screen, an incoming screen like the group one, one row of buttons.

## 4. Why group calls took about 30 seconds to open (the urgent bug)

On the owner's phone, tapping Voice call showed only a small spinner for about 30 seconds before the group call screen opened. 1-to-1 calls opened at once.

**Why.** A 1-to-1 call shows its screen first and then talks to the network. A group call waited for the network before showing anything:
1. refreshing the login token (a request to Google);
2. the server's "start call" request (create the call, sign the ticket, save history, ring members, send notifications);
3. the first-time download of the call screen code, which includes the LiveKit library (about 232 KB compressed, 1.2 MB unpacked).

Only then did the screen appear. On a fast connection that is about 1 second. On a slow or unstable mobile connection, each step can take many seconds.

The server work itself is quick: it takes well under a second, and notifications are sent without waiting. I could not measure the owner's own network from here.

**Fix:**
- **Instant screen:** tapping Voice call or Video call (or Accept, or call from the Calls tab) opens the call screen immediately, showing the group and "Connecting…". It is built into the call manager, which is already loaded, so it needs no download.
- **Background work:** the server request, the group's member list and the call screen code all load at the same time, behind it.
- **Download ahead:** the call screen code downloads quietly about 1.5 seconds after a group chat opens, so it is usually ready before the tap.
- **Errors:** a failure shows on the call screen ("Group calls are not available right now…"), which then closes back to the chat. There is never a stuck spinner.
- **Double taps:** a second tap does nothing, and only one call is created. The server also allows only one call per group.
- **Closing while connecting:** if you close the screen before the call is set up, the call is ended (or left), so the others don't keep ringing.

**Measured:** time from tapping until the call screen is visible. Real Chrome, slow-3G simulation (400 ms delay, about 1.6 Mbit/s), empty cache. Real local LiveKit.

| Group call | Before | After (first run) | After (full test run) |
|---|---|---|---|
| Voice | 1295 ms | 601 ms | 232 ms |
| Video | 765 ms | 128 ms | 147 ms |

These are times on the test computer. On the owner's phone "before" was about 30 seconds. "After" no longer depends on the network, because the screen appears before any network step.

## 5. Tests

**Server:** `tests/regression/conference.test.mjs`, which uses the test LiveKit stand-in and checks real signed tickets:
- members only, real tickets for one room, one call per group;
- join, leave, end-for-everyone rules and live updates;
- ring-again rules;
- leaving or being removed from the group;
- call history for each person.

**Real calls:** `tests/regression/browserConference.test.mjs`, with three Chrome browsers in one group call through a real LiveKit server run on the test computer. LiveKit v1.14.1 was built from its official source, outside the project, with the owner's approval.
- **Media:** each person receives the other two's video frames and real sound, and the person talking is marked. The test microphone is a tone made in the page.
- **Controls:** mute, camera off, and the participant list.
- **Ringing:** accept, decline then Join, and ring again.
- **Ending:** leave, and end for everyone.
- **Calls tab:** the call appears there afterwards.
- **Opening speed:** the screen must appear in under 1 second for voice and for video.
- **Double tap:** one call.
- **Failure:** the error shows on the call screen, which goes back to the chat.

**1-to-1:** the existing two-phone call test (`browser.test.mjs`) covers decline, cancel and answered calls. It also checks the new Echat Chat incoming screen and the row of call buttons.

**What automated tests cannot prove:** real phones on different real networks (mobile data, Wi-Fi) against the production LiveKit. Only testing on real phones can confirm that.

## 6. To check on phones

1. **Instant open:** in a group, tap the phone icon, then Voice call. The call screen with "Connecting…" should appear at once. Try Video call too.
2. **Ringing:** the other members' phones ring on any Echat Chat tab. Accept, or Decline and then Join.
3. **In the call:** mute, camera, switch camera, the participant list, Ring, and Leave / End for everyone.
4. **Calls tab:** each phone shows the call from its own side; an ignored call is under Missed.
5. **1-to-1:** call one person. The new dark screen opens at once, as before.
6. **App closed:** close Echat Chat on one phone and start a group call. The notification should open the ring.

**Last full test run before publishing Stage 4:** 283 of 283 passed.
