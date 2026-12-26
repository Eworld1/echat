# Echat Live Connect (Echat Chat): live broadcasting from chats

Scope: Echat Chat only (`/chat`). The main Echat app, Echat Live and Echat Conference (calls) are not changed.

## Architecture

- **Video:** LiveKit (an SFU), the same setup as Echat Conference (the LIVEKIT_* keys on Render).
  - The broadcaster sends camera and microphone once, and LiveKit relays them to every viewer.
  - Viewers get **watch-only** tickets (`canPublish: false`, `canPublishData: false`), so they can't send video, audio or data.
  - The LiveKit keys never leave the server.
- **Server:** `server/liveConnect.ts`, routes under `/api/live-connect`. They need sign-in, with a Firebase token like the other private chat routes.
  - The server decides who may watch:
    - people in the chat the live started from: the 1-to-1 partner, or the group's members (when "People in this chat" is on);
    - friends the broadcaster picked. Only real friends or people in the chat are accepted, never a stranger by id;
    - never anyone in a block either way.
  - Anyone else gets "This live has ended" (404), so a private live is never confirmed to outsiders.
  - One live at a time per person.
  - The broadcaster's app checks in about every 21 s. After 75 s of silence the live ends by itself.
  - Someone removed from or leaving the group is taken out of its live. If the broadcaster leaves the group, the live ends.
- **Live news (socket):** `live_connect_started` / `_updated` / `_ended` go only to people allowed to watch. In the app they arrive as the `echat:live-connect` event.
- **App:**
  - `src/services/liveConnect.ts`: API calls, the session store and `useChatLive`.
  - `src/components/chat/liveconnect/`:
    - `LiveConnectHost`: the setup sheet, the opening screen, the summary and the viewer's "ended" screen. It is mounted lazily in MessengerApp.
    - `LiveConnectScreen`: livekit-client, loaded lazily.
    - `LiveChatBar`: the LIVE bar in a chat.

## Stage 1 (core)

- **Where:** "Go live" at the top of the ⋮ menu in 1-to-1 chats and groups (Echat Chat only). The call buttons are untouched.
- **Setup:**
  - an optional title;
  - **Who can watch**: "People in this chat" (on by default), plus "Also invite friends";
  - a line that says exactly how many people can watch, and that the live is never public.
- **Live screen:**
  - full-screen video;
  - the broadcaster's photo, name and title;
  - a red **LIVE** mark with a timer;
  - the viewer count (tap it for who is watching);
  - broadcaster controls: flip camera, microphone, camera, **End live** (with a confirmation).
  - Viewers only watch, with a "Turn on sound" button when the phone blocks sound.
- **In the chat:** "<Name> is live", with the title, the number watching and a **Watch** button. It appears and disappears live.
- **End:**
  - The broadcaster sees a summary: duration, people who watched, most watching at once, people who could watch.
  - "Most watching at once" comes from the live's LiveKit room, and the server caps it at the number who really joined. No estimates.
  - Viewers see "This live has ended".

## Tests

- `tests/regression/liveConnect.test.mjs` (server, fake LiveKit, real signed tickets):
  - who may watch, strangers dropped, outsiders get 404, blocked people refused;
  - watch-only tickets;
  - counts, and the summary capped at real joins;
  - one live at a time;
  - a group member removed loses access;
  - a quiet broadcaster's live ends by itself.
- `tests/regression/browserLiveConnect.test.mjs`: **real video and sound** through a real LiveKit server on the test computer, with 4 + 2 Chrome browsers.
  - The broadcaster goes live from the chat menu and invites a friend.
  - The partner sees LIVE at once and watches; the video moves and the sound is measured.
  - The friend watches; the viewer count and the audience list are checked.
  - The outsider sees nothing.
  - A viewer leaves and the count drops.
  - The broadcaster ends: the summary shows 2/2/2, and the viewer sees "ended".
  - Messaging still works afterwards.
  - A group live is watched from the group's LIVE bar.
- Real phones on real networks still need the user's check.

## Stage 2 (live interaction)

- **Comments:**
  - Each comment shows name, photo, time ("now", "3m", then the clock), and a **Host** label on the broadcaster's comments.
  - The newest comments are at the bottom, over the video. The broadcaster and everyone watching get them live.
  - **Never twice:** every comment gets an id on the phone, reused on every retry, and the server keeps it once.
  - **No internet:** the comment shows at once on my phone. If the network drops it stays as "Not sent · Tap to try again", and it is sent by itself when the network is back.
  - **Missed comments:** after a drop (socket reconnect, LiveKit reconnect, back online, app back to the front) the phone asks the server for every comment since the last one it has. It also learns about deleted comments and the pin.
  - **Limits:** up to 300 characters, and 6 comments per 10 seconds per person.
- **Reactions:** six reactions (❤️ 👍 😂 😮 👏 🔥) float up the right side.
  - The server gathers them for 0.4 s and sends one message per batch.
  - My own taps float at once on my phone and aren't doubled.
  - Very fast tapping is limited to 20 per 5 s.
- **Pinned comment** (broadcaster): shown under the top bar for everyone; the broadcaster can unpin it.
- **Moderation:** tap a comment for the options.
  - The broadcaster can pin, delete any comment, remove the writer from this live, or remove and block them. Block is the normal Echat block, so they show in Settings > Blocked.
  - A viewer can delete their own comment or report someone else's.
  - The audience list has **Remove** next to each viewer.
  - A removed person is taken out of the LiveKit room at once and sees "You can no longer watch this live".
- **Report:** a viewer can report the live (⋮), and anyone can report a comment. Reasons: nudity, violence, hate, spam, something else. It goes to the Echat admins' bell like other reports, and the person reported isn't told who reported.
- **Summary** now also shows the real number of comments and reactions.
- **Tests:**
  - Server: dedupe by id, catch-up, limits, pin/delete rights, reactions in batches, report reaching the admins, remove and block (in the Blocked list), real counts.
  - Real browsers through local LiveKit: comments both ways with Host label and times, reactions floating on the other phone, pin and delete seen by the viewer, missed comments caught up, an offline comment shown at once and sent exactly once, report, and remove and block from the audience list (the viewer is out and the count drops to 0).

## Stage 3 (notifications and invitations)

- **Phone notification:** "<Name> is live" (or "is live in <group>"), with the title. Tapping it opens the live directly (`/chat?live=<id>`).
  - Each person is told **once per live**.
  - People who muted that chat (the group, or their chat with the broadcaster) get no phone alert.
  - The server logs only counts ("told 2, phone alerts 1"), never names.
- **In-app banner:** "<Name> is live", with the title or "<Name> invited you", and **Watch** / dismiss.
  - Shown once per live.
  - Not for my own live, not while I'm already in a live, not for a muted chat, and not when pop-ups are off (Settings > Notifications).
  - It hides itself after 12 s or when the live ends.
- **Chats list:** a red "Live now" line replaces the last message on the chat with whoever is live (1-to-1 chat or group), and goes when the live ends.
  - A group live also shows in a friend's chat with the broadcaster when that friend was invited without being in the group.
- **Invite friends** (share button on the live screen):
  - The broadcaster can always invite their friends.
  - Viewers can invite their own friends only when the broadcaster turned on "Viewers can invite their friends" at setup (off by default).
  - Never strangers, never people in a block, never someone removed.
  - Each new person is told once, with who invited them.
- **Notification-link fix:** Echat Chat clears the address bar on start, so the live id is kept for the tab (sessionStorage) and opened once.
- **Tests:**
  - Server: told once, muted chats get no phone alert, invite rules (broadcaster, viewers only when allowed, friends only, no repeats, removed people can't be invited back).
  - Real browsers through local LiveKit: banner and Watch, "Live now" in Chats, no banner for a muted chat, opening the live from the notification link, inviting a friend from the live (banner says who invited, they watch), and "Live now" gone after the end.

## Stage 4 (guest on camera, pause, reconnecting)

- **Guest on camera:** in the audience list the broadcaster taps **On camera** next to someone watching now.
  - That person gets "Join <Name>'s live?" with **Join with camera** / **Not now**. Nobody is ever put on camera without saying yes. "No" tells the broadcaster ("Ama said no."). The question lapses after a minute.
  - On yes, the server asks LiveKit to let that person send camera + microphone (`updateParticipant` permission: camera and microphone only, no data). Their ticket stays watch-only, so a saved ticket can never be used to get on camera later.
  - The screen splits: the broadcaster on top, the guest below with a "Guest" label. Everyone sees and hears both. Guest comments show "Guest".
  - One guest at a time.
  - **Back to watching** (the guest) or **Off camera** (the broadcaster, in the audience list): LiveKit takes the permission back, the camera and sound stop for everyone, and they keep watching.
  - A guest who leaves, is removed, or is taken out of the group is off camera at once.
  - A guest whose phone reconnects is put back on camera by the server (only the current guest).
- **Pause / continue** (broadcaster): the camera and microphone are turned off first, then everyone is told.
  - Viewers see "<Name> paused the live · Stay here. It will continue soon." and a grey PAUSED badge, and hear nothing. Comments keep working.
  - A guest's camera and microphone also go off while paused.
  - The summary shows how long it was paused.
- **Reconnecting:**
  - A short drop: LiveKit reconnects by itself ("Reconnecting…"), then missed comments are fetched.
  - If LiveKit gives up (e.g. the video server restarted): the app gets a fresh ticket and goes back in by itself, for up to 90 s. The broadcaster's camera comes back as it was (still off while paused); a guest is put back on camera.
  - If the live ended meanwhile, the viewer sees "ended". A broadcaster quiet for 75 s still ends the live by itself (stage 1).
- **Summary:** now also "People on camera with you" and "Paused for", when they happened.
- **Bugs found by the real tests and fixed:**
  - When the broadcaster ended, LiveKit closed the room before the server answered, so the phone showed "Your live ended" instead of the summary. Now the phone waits for the summary.
  - Several triggers could turn a guest's microphone on at the same time; now it is one at a time. Sound that stopped coming in is always removed.
  - The test stand-in for LiveKit now passes the server's room calls to the real local LiveKit, so removing, ending and guest permission are proven against real LiveKit.
- **Tests:**
  - Server: only the broadcaster asks, only people watching; nobody can answer for someone else; "no" can't become "yes" later; one guest at a time; tickets stay watch-only; restore only for the current guest; back to watching, off camera, leaving the live; pause only by the broadcaster; guests and pause time in the summary.
  - Real browsers through local LiveKit (the server's room calls go to that real LiveKit too):
    - "no", then "yes";
    - the guest's moving video and sound reach another viewer and the broadcaster;
    - back to watching and off camera stop the guest's video and sound for everyone;
    - pause really stops the broadcaster's camera, with no sound for viewers, then it continues;
    - the video server is **killed and restarted** in the middle of the live: all three phones show "Reconnecting…", come back by themselves with moving video, the viewer count is right and comments still work.

## The 18 required checks

| # | Check | How it was proven |
|---|---|---|
| 1 | Go live from a 1-to-1 chat | real browsers, real LiveKit |
| 2 | Go live from a group | real browsers, real LiveKit |
| 3 | Chat people see LIVE at once | real browsers |
| 4 | Viewers join | real browsers |
| 5 | Real-time video + sound | real browsers: moving video, measured sound |
| 6–7 | Comments both ways (name, Host, time) | real browsers |
| 8 | Reactions | real browsers |
| 9 | Guest on camera (yes / no, both on screen, remove, leave) | real browsers, real LiveKit permission |
| 10 | Pin, delete | real browsers |
| 11 | Remove / block a viewer | real browsers + server |
| 12 | Pause / continue | real browsers (camera really off) + server |
| 13 | Notifications once, mute respected | server (counts) + real browsers (banner); phone delivery needs a real phone |
| 14 | Open from a notification | real browsers (the link) |
| 15 | End + honest summary | real browsers + server |
| 16 | Outsiders and blocked people can't see or watch | server + real browsers |
| 17 | Network drops (comments caught up, offline comment once, video server restart) | real browsers |
| 18 | Messaging still works | real browsers |

**Not proven by the computer:** real phones on real mobile networks, phone notifications arriving, and phone cameras (the tests use Chrome's test camera and a test tone). Those need a check on real phones.
