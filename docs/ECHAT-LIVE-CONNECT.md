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

## Next stages

2. Comments and reactions, pin/delete, remove/block a viewer, report.
3. Notifications (once each, respecting mute), joining from a notification, share invitation.
4. Guest live (invite a guest on camera), pause/resume, network-drop tests, final report.
