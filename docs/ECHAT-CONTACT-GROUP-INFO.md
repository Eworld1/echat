# Echat Chat — Contact info, Group info and faster profiles

Spec of 2026-12-21: "Echat Chat — Fix Contact Info & Group Info (WhatsApp-style)".

## What was wrong
- **Tapping the chat header left Echat Chat.** It loaded the whole main Echat app on the profile page.
- **"Loading profile…" could stay for about a minute, or forever.** In `ProfileView`:
  - the request had **no time limit**;
  - after a failure the page kept the spinner, because it showed whenever there was no data, so the person never saw an error or a Retry;
  - nothing from the last visit was kept, and every edit reloaded the whole page behind a spinner.
- **Group info replaced the chat** instead of opening over it, so going back reloaded the chat at the bottom and the scroll place was lost.

## 1. Contact info (1-to-1 chats, Echat Chat)
Tap the name or photo at the top, or chat menu → **Contact info**. The screen opens **over the chat**: full screen on phones, a side panel on tablets and computers. Back returns to the same chat with the same scroll place and the unsent words, and nothing reloads.

| Part | What it does |
|---|---|
| Profile | Big photo, name, online / last seen, and About. All of these follow the person's privacy settings (the server already hides what they don't share). Echat has no usernames, so none is shown. |
| Audio / Video | The existing Echat call (Contact info closes, the call screen opens). |
| Search | The existing in-chat search. |
| Media, links and docs | Counts and the newest photos, with a tap to open the Media / Links / Docs library from the last update (this chat only, sent and received, newest first, loads more as you scroll, empty states). |
| Starred messages | See section 3. |
| Mute notifications | The existing mute choices: 8 hours, 1 week, Always. Saved on the account. |
| Chat wallpaper | The existing wallpapers. "This chat only" changes only this chat. Saved on the account. |
| Disappearing messages | 24 hours, 7 days, 90 days or Off. The screen explains what it does. Saved on the server, which deletes only messages sent after it is turned on. |
| Security | An honest note: messages travel over HTTPS/TLS, and Echat Chat is **not end-to-end encrypted**. |
| Groups in common | The groups you are both in (only groups you are in). Tap one to open it in Echat Chat. |
| View EWorld Profile | A small button. **The only way** from here to the main Echat profile. |
| Block / Report | Block asks first and uses the existing blocking (Unblock works the same way). Report: choose a reason, confirm, and it goes to the Echat team (the person isn't told). |

## 2. Group info (Echat Chat)
Tap the group name or photo, or group menu → **Group info**. It opens **over the chat** too (it used to replace it). The section rows below were already there; the rest is new.

**Top of the screen**
- Photo, name and description (editing follows "Only admins can edit group info").
- **Created by … · date** (new).
- Member count and admin count.

**Buttons**
- **Search** (in the chat).
- **Add**, for admins only.

**Sections**
- **Media, links and docs** of this group only. Members never see media from before they joined.
- **Starred messages.**
- Mute and wallpaper.
- **Group settings (admins only):** Only admins can send messages; Only admins can edit group info.
- **Members:**
  - a search box (shown when the group has more than 4 people);
  - "Group admin" badges;
  - tap a member for Message, **Voice call**, **Video call** or View EWorld profile, plus Make / remove admin and Remove for admins.
- The Security note.
- Clear chat, **Report group** (reason, then confirm), and Exit group.

**Calls:** Echat can't call a whole group in one tap yet. Group calls start by calling one member and tapping **Add person**, and the screen says so. There are no fake "call group" buttons.

**Permissions:** ordinary members don't see admin controls, and the server refuses admin actions from them anyway (checked in the tests).

## 3. Starred messages (new; did not exist before)
- **Star / Unstar** is in the message menu (hold a message), in Echat Chat 1-to-1 and group chats.
- A small star shows next to the time on starred messages.
- The **Starred messages** list in Contact info / Group info shows newest first. Tap one to go to it in the chat; if it is older than what is loaded, the rest of the chat loads first. Tapping the star unstars it.
- Stars are **private to you** and saved on your account (every device).
- Only messages you can see can be starred. Deleted, cleared or view-once messages drop off the list.

## 4. Faster profile page (main Echat app)
- **Saved copy:** the last copy of a profile (name, photo, About, recent posts) shows **at once**, and the fresh one loads in the background. The saved copies are kept for the last 15 profiles, per account, and cleared at logout.
- **15-second limit:** after 15 s the page shows a clear message with **Retry**, not an endless spinner.
- **Saved copy plus a failed refresh:** the profile stays, with a small note "Showing the saved copy" and Retry.
- **Repeated taps** join the request already running (no duplicate requests).
- **Leaving or changing profile:** a late answer from the old request is ignored.
- **After an edit or a new post,** the page refreshes quietly instead of going blank.

## 5. Database
- **New collection `echat_chatStars`:** one small row per starred message `{ uid, chat, messageId, starredAt }`, indexed on `{uid, chat}`. No other changes; existing records are untouched.
- **Local mode:** `data/chatstars/chatStars.json`.

## 6. APIs
| Route | What |
|---|---|
| `PUT /api/chat-stars/:messageId` `{ on }` | Star / unstar (only messages I can see) |
| `GET /api/chat-stars?chat=dm:<id>\|group:<id>` | My starred messages in that chat, with the messages |
| `GET /api/chat-media/summary?chat=…` | Counts of media / links / docs, the newest 6 photos/videos, and `capped` |
| `GET /api/chat-groups/in-common/:userId` | Groups I share with this person |
| `POST /api/dm/report-user/:userId` `{ reason }` | Report a person to the Echat team |
| `POST /api/chat-groups/:id/report` `{ reason }` | Report a group (members only) |

`/api/chat-stars` was added to the private routes (Firebase token checked).

## 7. Files
**New**
- `server/chatStars.ts`
- `src/services/chatInfo.ts`
- `src/components/chat/info/ContactInfo.tsx`
- `src/components/chat/info/ChatInfoParts.tsx`
- `tests/regression/chatInfo.test.mjs` (3 server tests)
- `tests/regression/browserChatInfo.test.mjs` (3 browser tests: phone, tablet, desktop)

**Changed**
- `server.ts`
- `server/chatMedia.ts`
- `server/chatGroups.ts`
- `src/pages/MessagesPage.tsx`
- `src/components/chat/GroupChat.tsx`
- `src/components/chat/ChatActions.tsx`
- `src/components/ProfileView.tsx`
- `src/services/api.ts`
- `src/context/AuthContext.tsx`

## 8. Tests (spec 1–10)
1. The header opens Contact info and the address doesn't change.
2. The media, links and docs counts and lists show only this chat.
3. Back keeps the draft and the scroll place, with no reload.
4. Audio call opens the existing call screen, and Search works.
5. Mute, wallpaper and disappearing are saved on the account; other chats are untouched.
6. Star from the menu, the list, and opening an old starred message (loads older messages).
7. Group info: members, search, media, starred, report.
8. Slow or dead connection: profile error with Retry, then the saved copy shown at once with no spinner, and the note after the time limit.
9. An ordinary member has no admin tools and the server refuses them; the admin has them.
10. Phone (390 px), tablet (820 px) and desktop (1366 px) screens.

## 9. Limits
- **Group calls:** a whole group can't be called in one tap yet; calls start with one member and then Add person.
- **Main Echat app:** keeps its old behaviour. The chat header still opens the profile there; this spec is for Echat Chat.
- **Very long chats:** the media counts stop at 4,000 messages and show "+".
- **Saved profile copies:** they hold the last 20 posts. Older posts load with the fresh copy.
