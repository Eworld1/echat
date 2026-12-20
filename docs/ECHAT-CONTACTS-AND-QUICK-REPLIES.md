# Echat Chat — Share Contact and Quick Replies

Spec of 2026-12-20: "Echat Chat – Share Contact and Quick Replies". Both features are **only in Echat Chat** (`/chat`).

In the main Echat app:
- **+** has no Contact item, and there is no quick reply button or "/" shortcut.
- A contact card that arrives there shows the name, without action buttons.

## 1. Share Contact (+ → Contact, in 1-to-1 and group chats)

### Choosing
- **Echat contacts:** people from your chats and Echat contacts, with photo and name, a search box and tick boxes. Up to **5** contacts can be sent in one go.
- **From phone contacts:**
  - The phone's own contact picker (Chrome on Android, the Contact Picker API).
  - Opening it is the permission request. Only the contacts the person ticks there come back.
  - The address book is never read or uploaded.
- **No picker** (iPhone, computers, other browsers): the screen says so plainly and shows a **Name + Phone number** form instead.
- **Picker refused:** a plain note explains how to allow Contacts on Android or in other browsers. The Echat contacts list stays usable.
- **Review:** everything chosen is listed under "To send" (removable). Nothing is sent until **Send** is tapped. Each contact goes as its own card.

### The contact card
| | Echat account | Phone contact (not on Echat) |
|---|---|---|
| Shows | Photo (only if their photo privacy allows the person looking), name, "On Echat" | Name, the phone number(s) picked, "Not on Echat yet" |
| Message | Opens the chat with that account | — (no pretend chat) |
| Invite | — | **Invite**: the phone's share sheet with an Echat Chat link; else the invitation is copied |
| Call | An **Echat voice call** (the existing call system) | The phone's dialler (`tel:`) |
| Save | A `.vcf` contact file (name + Echat profile link). Echat never shares Echat phone numbers | A `.vcf` with the name and number(s) |

**Save:**
- Phones that can share files open the share sheet with the `.vcf`, so it can go straight to Contacts.
- Other devices download the file and the card says "Open it to add it to your contacts."

**Message actions:**
- Reply (quote "Contact: name") and Reactions work.
- **Forward:**
  - An Echat account is forwarded by its id. The server fills it in again, so that account's privacy still applies.
  - A phone contact is forwarded with the same name and number.
- **Delete** follows the usual rules (for me / for everyone by the sender, and group admins). Deleting removes the contact data.

### Privacy
- Echat phone numbers and emails are private on the server (only the owner and the Echat team see them). **Echat contact cards never carry a phone number or email.**
- The name and photo come live from the account, and the photo follows that person's **Profile photo** privacy for each viewer.
- **Blocking:** you can't share someone who has blocked you (or whom you blocked).
- **Who can see a card:** only the people in that chat (or group members). Every route checks this on the server.
- **What the server keeps:** only what was picked and sent. Phone numbers are checked (5–15 digits, at most 3 per contact).

## 2. Quick Replies

- **Settings → Quick replies:**
  - See all replies, search, Add, Edit, Delete (with a confirmation).
  - A shortcut is a `/` then up to 30 letters, numbers, `-` or `_`. It is stored in lower case and is unique per account. Messages are up to 1,000 characters.
- **Five starters** (`/hello`, `/price`, `/hours`, `/thanks`, `/delivery`) are made **once**, the first time the list is opened. They can be edited or deleted, and deleted ones never come back.
- **In a chat:**
  - The ⚡ button inside the message box opens the list, with search.
  - Typing `/` at the start of an empty box shows matching shortcuts. Enter or Tab picks the top one, and Escape hides the list.
  - Either way the message goes **into the box only**. The person can change it and must tap Send.
  - Links (`https://…`) and words that match no shortcut type normally. An ordinary `/something` message still sends.
- **`{{name}}`:**
  - Replaced when the reply is put in the box.
  - In a 1-to-1 chat it becomes the other person's first name ("there" if they have no name).
  - In groups it becomes "there", because no one person is picked.
- **Sync and offline:**
  - Replies are saved on the account (MongoDB `echat_quickReplies`, one record per person), so they appear on every phone and computer.
  - A change on one device reaches the others live.
  - A copy stays on the phone, so replies work offline.
  - Changes made offline wait in a small queue and are sent when the connection returns. Each reply has an id from the phone, so a change sent twice never makes a copy.
  - If another device took the same shortcut meanwhile, the change is refused and Settings says so.
  - Logging out removes the account's copy from the phone.

## 3. Files
**New**
- `server/quickReplies.ts`
- `src/services/quickReplies.ts`
- `tests/regression/contactsQuickReplies.test.mjs` (8 server tests)
- this document

**Changed**
- `server/chatCards.ts`:
  - contact checks and the per-viewer view;
  - one shared parser for location / poll / contact in send requests.
- `server.ts`:
  - contacts in private messages;
  - the quick reply routes;
  - per-viewer contact photo;
  - delete wipes the contact.
- `server/chatGroups.ts`: the same for groups.
- `server/persistence.ts`, `server/messagePreview.ts`: "Contact: name".
- `src/services/chatCards.ts`:
  - contact sending and forwarding;
  - the vCard;
  - invite;
  - the phone contact picker.
- `src/components/chat/ChatCardBubbles.tsx`: the contact card.
- `src/components/chat/ChatCardSheets.tsx`: the Share contact screen.
- `src/pages/MessagesPage.tsx`, `src/components/chat/GroupChat.tsx`:
  - + Contact;
  - the ⚡ button and "/" suggestions (Echat Chat only);
  - Forward rules.
- `src/messenger/ChatSettingsHub.tsx`: Settings → Quick replies.
- `src/context/SocketContext.tsx`: the `quick_replies_changed` event.
- `src/context/AuthContext.tsx`: logout clears the phone's copy.
- `src/services/api.ts`: message type.
- `tests/regression/browser.test.mjs`: the browser test.

## 4. Database (backward-compatible, nothing deleted)
- **Messages:** a new optional field `contact`:
  - Echat account: `{ kind: 'echat', userId, name }`. The name is kept for when the account is gone.
  - Phone contact: `{ kind: 'phone', name, phones[], email? }`.
- **New collection `echat_quickReplies`:** `{ id = account id, items: [{ id, shortcut, message, createdAt, updatedAt }] }`.

## 5. API
| Route | What |
|---|---|
| `POST /api/dm/:userId` / `POST /api/chat-groups/:id/messages` with `{ contact }` | Send a contact card (on its own; `replyToId`, `clientId`, `forwarded` as usual). 404 unknown account, 403 blocked. |
| `GET /api/me/quick-replies` | My list (starters made on the first call only). |
| `PUT /api/me/quick-replies/:id` `{ shortcut, message }` | Add or change (id from the phone, `qr_…`). 409 `duplicate-shortcut`. |
| `DELETE /api/me/quick-replies/:id` | Delete (deleting again is fine). |
| Socket `quick_replies_changed` | To the same account's other devices. |

## 6. Limits
- **Phone contact picker:** only Chrome on Android has it. iPhone (any browser) and computers use the typed Name + Number form, and the screen says so.
- **Echat contacts:** they never include a phone number, because there is no setting yet for people to make their number shareable. Call uses an Echat voice call.
- **Save Contact:** on iPhone and Android the share sheet offers Contacts. Elsewhere the `.vcf` is downloaded and has to be opened. No browser can add a contact silently.
- **Invite:** uses the share sheet where there is one, else copies the text.
- **Testing:** the browser test used a stand-in for the Android contact picker (allowed and refused), because test Chrome has none. The share sheets were not tested; the copy and download fallbacks were. Real phones are in the checklist.

## 7. Phone checklist (two phones A and B in Echat Chat, plus a computer)
1. Tap **Refresh** if an update notice shows.
2. **A:** Settings → **Quick replies**. Check the five starters.
   - Add `/price2` with "Hello {{name}}, the price is Le 150. Delivery is available in Freetown."
   - Try adding `/hello` again (refused).
   - Edit one, then delete one.
3. On a **computer** logged in as A: Settings → Quick replies shows the same list. Edit one on the phone and it changes on the computer.
4. **A**, in the chat with B: tap **⚡** → `/price2`. The box says "Hello *B's first name*, …" and **nothing is sent**. Change a word and tap Send.
5. **A:** type `/hel` and pick `/hello`. It goes into the box only. Type a link starting with `https://` and no list appears.
6. **A:** turn on Airplane mode. ⚡ still lists your replies and inserts them. Add a reply in Settings ("Saved on this phone"). Turn Airplane mode off, and it appears on the computer.
7. In a **group**: `/price2` gives "Hello there, …".
8. **A** (Android Chrome): + → **Contact**.
   - Tick an Echat contact, tap **From phone contacts**, pick one person, check the "To send" list, then tap **Send**.
   - On iPhone the screen says the picker isn't available: type a name and number instead.
9. **B:** on the phone contact, tap **Call** (the dialler opens), **Invite** (the share sheet opens) and **Save** (Contacts / the file).
10. **B:** on the Echat contact, tap **Message** (the chat opens) and **Call** (an Echat call).
11. Block contacts for Chrome, then try **From phone contacts** again. You see the explanation, and Echat contacts still work.
12. Hold a contact card → **Forward**, **Reply**, a reaction, and **Delete for everyone**.
13. In the **main Echat app**, + has no Contact and there is no ⚡ button.
