# Echat Chat — Channels and message translation

Spec of 2026-12-19: "Echat Chat – Channels and multilingual message translation". Both features are **only in Echat Chat** (`/chat`). The main Echat social app has neither.

| Stage | What | Commit |
|---|---|---|
| 1 | Plan and decisions | — |
| 2 | Channels server: database, routes, permissions, tests | `37e441a` |
| 3 | Updates tab: Status on top, Channels below | `4a92227` |
| 4 | Message translation (MyMemory) | `1cc6147` |
| 4+ | Translation upgrade: backup provider, retry, no daily caps of Echat's own. Translate on channel updates. Stage 5 test | `26a1d87` |
| 5 | Everything tested together on two phones (in `26a1d87`) | `26a1d87` |
| 6 | This document | this commit |

Decisions made by the owner:
- **Channels placement:** WhatsApp-style. The Status tab became **Updates**, with Status on top and Channels below.
- **Translation provider:**
  - Google Cloud Translation was chosen first. It was replaced by **MyMemory**, because Google needs billing with a credit card.
  - On 2026-12-20 the owner asked for an automatic backup when MyMemory is unavailable. **Claude** (Anthropic) is the backup. Google and LibreTranslate can be switched on later.
- **No daily translation limits of Echat's own.** Only the providers' real limits apply, plus per-minute abuse protection.

---

## 1. Channels

### What people can do

| Who | Can |
|---|---|
| Anyone signed in | Find and search public channels, open them, read updates, follow / unfollow, create a channel |
| Follower | React (one reaction per update), mute or unmute notifications, translate an update, report an update or the channel |
| Admin (picked by the owner) | Post updates (text, photos, videos, documents), edit own updates, edit channel info, step down |
| Owner | Everything an admin can do, plus: add and remove admins (chosen from followers), delete any update, delete the channel |
| Echat team (platform admins) | See reports, close them, suspend or restore a channel, hide or restore an update |

Followers never see each other: only the follower count is public. The owner can search followers only to pick admins.

### Rules and limits (server-side)
- Channel name:
  - 3–60 characters;
  - no links;
  - "Echat" or "EWORLD" only for the Echat team.
- Description: up to 500 characters. Updates: up to 4,000 characters and up to 10 photos, videos or documents.
- Per person:
  - 3 new channels a day, 10 channels owned at most;
  - 500 channels followed at most, 60 follows an hour;
  - 20 updates a minute, 120 reactions a minute;
  - 10 reports an hour.
- Per channel: 50 updates a day, 30 info edits an hour, 10 admins.
- The same text posted twice within 10 minutes is refused.
- A suspended channel cannot post, is hidden from search, and shows followers a "suspended by Echat" notice.

### Where it lives

| Part | File |
|---|---|
| Server routes, permissions, limits | `server/channels.ts` |
| Storage | `server/learning/store.ts` (`createStoreFactory`) |
| App API calls | `src/services/channels.ts` |
| Screens | `src/messenger/channels/Channels.tsx` (loaded only when Updates is opened) |
| Updates tab, unread dot | `src/messenger/EchatChatParts.tsx` (`UpdatesTab`, `useChannelsUnread`) |
| Opening a channel from a notification | `src/messenger/MessengerApp.tsx`, `public/firebase-messaging-sw.js` |
| Live updates | `src/context/SocketContext.tsx` |

### MongoDB collections

All are new and separate from existing data:

| Collection | Holds | Fixed id |
|---|---|---|
| `echat_channels` | Name, description, photo, owner, admins, status, counts | — |
| `echat_channelFollows` | Who follows what, notifications on or muted, last seen | `f_<channel>_<user>` |
| `echat_channelPosts` | Updates; deleted or hidden ones are kept with a state, never erased | — |
| `echat_channelReactions` | One reaction per person per update | `r_<post>_<user>` |
| `echat_channelReports` | Reports, with a copy of what was reported | `rep_<channel>_<post or c>_<reporter>` |

Without `MONGO_URI` (development), the same code stores JSON files under the data folder.

### Routes

All routes need sign-in.

```
GET    /api/channels/mine                      my channels (followed + owned), unread counts
GET    /api/channels/discover?q=               search / suggestions
POST   /api/channels                           create
GET    /api/channels/:id                       one channel as I see it
PATCH  /api/channels/:id                       edit info (owner, admins)
DELETE /api/channels/:id                       delete (owner)
POST   /api/channels/:id/follow                follow
DELETE /api/channels/:id/follow                unfollow
PATCH  /api/channels/:id/notifications         { notify: 'all' | 'muted' }
POST   /api/channels/:id/seen                  mark updates seen
GET    /api/channels/:id/posts?before=         30 per page, newest first
POST   /api/channels/:id/posts                 post an update (owner, admins)
PATCH  /api/channels/:id/posts/:postId         edit (author)
DELETE /api/channels/:id/posts/:postId         delete (author or owner)
POST   /api/channels/:id/posts/:postId/react   { emoji } or null to remove
GET    /api/channels/:id/followers?q=          owner only, to pick admins
POST   /api/channels/:id/admins                add admin (owner)
DELETE /api/channels/:id/admins/:userId        remove admin (owner) or step down (self)
POST   /api/channels/:id/report                { reason, postId?, note? }
GET    /api/admin/channels/reports             Echat team
POST   /api/admin/channels/reports/:id/close   Echat team
POST   /api/admin/channels/:id/moderate        { action: 'suspend' | 'restore' }
POST   /api/admin/channels/:id/posts/:postId/moderate   { action: 'hide' | 'restore' }
```

Live socket events (they become the window event `echat:channel-event`):
- `channel_post`
- `channel_post_updated`
- `channel_post_deleted`
- `channel_post_reactions`
- `channel_updated`
- `channel_deleted`

Push notifications to followers who have notifications on use:
- kind `channel`;
- link `/chat?tab=updates&channel=<id>`;
- tag `channel-<id>`.

---

## 2. Message translation

### What people can do
- **Translate a message.** Hold someone's message in a chat or group, or an update in a channel, and tap **Translate**. The bubble shows the translation with "Translated from French · **Show original**".
- **Translate automatically.** In **Settings → Translation**, messages in other languages arrive already translated.
- **My language.** Choose English, French, Portuguese, Spanish or Arabic. The choice is saved on the account (chat settings), so it follows the person to every phone.
- **Translate before sending.** Type a message, tap the translate button next to Send, pick a language, and check the preview. Then tap **Use translation** or **Keep mine**.
- **Arabic** is shown right to left: in bubbles, in the preview and in the typing box.
- **Messages are never changed.** The other person always sees exactly what they wrote. A translation is only shown on the reader's own screen.
- **When translation fails,** a small grey note says "Translation unavailable right now" and offers **Retry**. Sending, receiving, calls and notifications never depend on translation.

### How one translation is made (server)
1. **Cache.** The same words in the same language are never translated twice.
   - Translations are kept in memory and in MongoDB `echat_translations`; MongoDB deletes them after 30 days by itself (TTL index).
   - Only the translation is stored, never who asked for it.
2. **Already in the reader's language?** A quick check on the server answers most chat messages without asking any service:
   - common words for English, French, Spanish and Portuguese;
   - the alphabet for Arabic.
   It only says "yes" when it is sure; anything unclear goes to a provider.
3. **Providers, in order.**
   - A temporary failure (network, time-out, "too many requests right now", service down) is retried once, then the next provider is tried.
   - A provider that reports its **quota** is used up is skipped until it's available again. That's 1 hour, or the time MyMemory gives in "next available in N hours".
   - A provider that fails 3 times in a row rests for 1 minute. A wrong key rests it for 10 minutes and is written to the Render log.
4. **Every provider failed:** the app gets code `unavailable` (or `quota`) and shows the grey note. Nothing is ever made up.

Abuse protection: up to 60 requests and about 30,000 characters per person **per minute**. Every request is also checked:
- up to 25 messages;
- up to 5,000 characters each, 12,000 in total;
- only offered languages.

There are **no daily limits** of Echat's own.

| Provider | Used when | Notes |
|---|---|---|
| MyMemory | First (default) | Free, no key. About 5,000 characters a day for the whole server, or about 50,000 with `MYMEMORY_EMAIL`. Text is sent in the request body (never in the address), split into pieces under its 500-byte limit. Rejects Krio. |
| Claude (Anthropic) | Backup | Uses `ANTHROPIC_API_KEY`, the same key the Auto Assistant uses. Model `claude-haiku-5-5`. Paid per use, and used only when MyMemory can't translate. |
| Google Cloud Translation | Optional | Needs `GOOGLE_TRANSLATE_API_KEY` (billing on Google Cloud). |
| LibreTranslate | Optional | Needs `LIBRETRANSLATE_URL` (and `LIBRETRANSLATE_API_KEY` if required). |

To add another service (for example Microsoft Translator), write one function that returns a `TranslationProvider` in `server/translation.ts`. Then add its name to `makeProvider`. Nothing else changes.

### Where it lives

| Part | File |
|---|---|
| Providers, chain, cache, limits, routes | `server/translation.ts` |
| Saved "my language" and "automatic" (`translate` in chat settings) | `server/chatSettings.ts` |
| App: grouping requests, waiting after failures, error wording | `src/services/translation.ts` |
| App: translation line in bubbles, Translate menu item, translate-before-sending panel | `src/components/chat/MessageTranslation.tsx` |
| Bubble and typing box | `src/pages/MessagesPage.tsx` |
| Translate in group menus | `src/components/chat/GroupChat.tsx` |
| Translate on updates | `src/messenger/channels/Channels.tsx` |
| Settings → Translation, privacy note | `src/messenger/ChatSettingsHub.tsx` |
| Switched on for Echat Chat only (`TranslateProvider`) | `src/messenger/MessengerApp.tsx` |

Routes (sign-in needed):

```
GET  /api/translate/languages   { enabled, provider, providers, languages: [{ code, name, native, beta, rtl }] }
POST /api/translate             { texts: string[], target, source? } -> { target, translations: [{ text, detected, same }] }
```

`GET /api/health` includes `translation`. It shows which providers are on, in order, whether each is ready or paused (and why), and whether a MyMemory contact email is set. It never shows a key or the email itself.

### Privacy
- Phones never talk to a translation service directly, and keys never leave the server.
- Only the words of the message are sent. The name, account and chat partner are not.
- Message text is never written to the server log, and never put in a web address.
- MyMemory is a public translation memory and may keep the words it translates. Settings → Translation tells people this and advises against translating passwords, codes or very private details.

---

## 3. Deploying

### Render (server)

Render deploys automatically on every push to `main`. Translation environment variables (Render → the service → Environment):

| Variable | Needed? | What it does |
|---|---|---|
| `MYMEMORY_EMAIL` | Recommended (**set**) | Your contact email for MyMemory. Raises its allowance from about 5,000 to about 50,000 characters a day. |
| `ANTHROPIC_API_KEY` | Recommended (**not set yet**) | Switches on the Claude backup (it's also used by the Auto Assistant). Without it there is no backup. |
| `TRANSLATE_PROVIDER` | Optional | First provider: `mymemory` (default), `claude`, `google`, `libretranslate`, or `off` to hide translation. |
| `TRANSLATE_FALLBACKS` | Optional | Backups, in order. Default `claude,google,libretranslate`; only those that are set up are used. |
| `TRANSLATE_CLAUDE_MODEL` | Optional | Default `claude-haiku-5-5`. |
| `MYMEMORY_KEY` | Optional | A MyMemory key, if you make one. |
| `GOOGLE_TRANSLATE_API_KEY` | Optional | Switches on Google as a provider. |
| `LIBRETRANSLATE_URL`, `LIBRETRANSLATE_API_KEY` | Optional | Switches on LibreTranslate. |

The following are for tests only. Never set them on Render:
- `TRANSLATE_QUOTA_PAUSE_MS`, `TRANSLATE_BUSY_PAUSE_MS`, `TRANSLATE_RETRY_DELAY_MS`;
- `MYMEMORY_ENDPOINT`, `GOOGLE_TRANSLATE_ENDPOINT`;
- `TRANSLATE_ANTHROPIC_API_KEY`, `TRANSLATE_CLAUDE_BASE_URL`.

Channels need no new variables. They use the existing `MONGO_URI`, push and socket set-up. The new collections and indexes are created by themselves on first use.

After changing a variable, Render restarts the service. Check it worked: open `https://echat-iunx.onrender.com/api/health` and look at `translation`:
- `"providers":[{"id":"mymemory","ready":true},{"id":"claude","ready":true}]` means the backup is on;
- `"contactEmail":true` means the MyMemory email is set.

### Vercel (website)

Vercel deploys automatically on every push to `main`. It needs no new variables. Phones get the new version through the usual "New update available → Refresh" notice (never a forced reload).

### Rolling back
- Translation can be turned off without code: set `TRANSLATE_PROVIDER=off` on Render. The Translate options disappear from the app.
- Channels can be undone by reverting the commits above. The collections can stay: nothing else reads them.

---

## 4. Tests

Run before every publish (twice, both clean): `npm run test:regression -- --web`. Latest result: **191 tests, 191 passed, 0 failed, twice** (2026-12-20).

The tests use local stand-ins in `tests/harness/fakeTranslate.mjs` (MyMemory, Claude, Google). Real services are never called by tests.

**`tests/regression/channels.test.mjs`:**
- create rules;
- daily and owned limits;
- follow and unfollow;
- posts, paging, edit and delete rights;
- reactions;
- admins;
- reports and moderation;
- suspended channels;
- a real MongoDB store test (when `ECHAT_TEST_MONGO_URI` is set).

**`tests/regression/translation.test.mjs`:**
- languages offered;
- cache (no repeat calls);
- English, French, Spanish, Portuguese and Arabic in both directions;
- long messages split under 500 bytes and put back together in order;
- "already in my language" without any provider call;
- request checks;
- retry of a temporary failure;
- a MyMemory busy moment going to the backup, not counted as a daily limit;
- MyMemory quota → backup takes over → MyMemory used again after its pause;
- all providers down → friendly "unavailable", nothing cached, Retry asks again;
- per-minute abuse limits and no daily cap;
- saved settings;
- each provider on its own;
- a real MongoDB TTL index test.

**`tests/regression/browser.test.mjs`** (real Chrome):
- Channels on phone and desktop (create, post, edit, follow, live update, translate, react, report, info, Back);
- translation on phone and desktop (Translate, Show original, before sending, Arabic right to left, grey unavailable note with Retry, sending the original when translation fails, automatic in chats and groups, none in the main app);
- **Stage 5:** two phones together — chat, live translation, an answered voice call and the Calls tab, group, Status, channel translate, Back, and no app errors.

The real services were also tried by hand on 2026-12-19 with harmless test phrases (MyMemory):

| Test phrase | Result |
|---|---|
| English→French | "Bonjour, comment va la famille ?" |
| French→English, language detected | "Hello, my friend" |
| English→Arabic | "أراك غدًا" |
| Spanish→Portuguese, language detected | "Onde fica o mercado?" |

The same tries showed that MyMemory:
- rejects texts over 500 characters;
- rejects "Krio" as an invalid language;
- answers "please select two distinct languages" when the text is already in the target language.

---

## 5. Known limitations
- **No backup until `ANTHROPIC_API_KEY` is on Render.** If MyMemory is down or its allowance is used up, people see "Translation unavailable right now" until it is back.
- **Claude costs money per translation.** It is only used when MyMemory can't translate.
- **MyMemory's free allowance is shared** by everyone on Echat: about 50,000 characters a day with the email. The "already in my language" check and the cache keep most messages from using it.
- **Krio** is not offered: MyMemory rejects it. Claude or Google could handle it later, but the quality should be checked by Krio speakers before advertising it.
- **Machine translation can be wrong** with slang, names and mixed languages.
- **No moderation screen for the Echat team yet.** Channel reports reach the team as notifications, and the moderation routes work, but there is no admin page to manage them.
- **Channels** have no scheduled posts, polls or forwarding of updates into chats yet.

## 6. Phone checklist

Use two phones, A and B, both in Echat Chat.

1. Open Echat Chat on both phones and tap **Refresh** if you see an update notice.
2. **Chat:** A sends B a message. It should appear on B straight away, and B's reply should reach A.
3. **Translate:** A sends "Bonjour, comment ça va ?". On B, hold it, tap **Translate**, then **Show original**.
4. **Automatic:** on B, go to Settings → Translation and turn on **Translate automatically**. A sends "Hola amigo". It should arrive in English.
5. **Before sending:** B types "See you tomorrow", taps the translate button, and picks **Arabic**. The preview should read right to left. Tap **Use translation**, then send.
6. **Busy group:** open a busy group with automatic translation on and scroll. You should not see "free limit" messages.
7. **Calls:** voice call, answered, then hang up. Then a video call. Check the **Calls** tab on both phones.
8. **Group:** send, reply, react, and translate a message.
9. **Status:** A posts a status. On B, open **Updates**; it should be on top.
10. **Channels:** A creates a channel and posts. B follows, opens the update, holds it, taps **Translate**, and reacts. A adds B as admin; B posts.
11. **Back button:** from an open channel, press the phone's Back button twice. You should land on Updates, then Chats.
12. **Notifications:** close Echat Chat on B. A sends a message and a channel update. B should get both notifications, and tapping them should open the right place.
