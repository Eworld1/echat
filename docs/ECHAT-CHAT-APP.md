# Echat Chat — separate installable app

Echat Chat is now its own app. It lives at **/chat** on the same website as Echat, has its own name, icon, install and offline cache, and uses the same accounts and server as Echat.

- Live: https://echat-ivory.vercel.app/chat
- Commits: `c472753` (step 1, own app), `b54d42a` (step 2, real install), `20ac909` (fix: false update message)

## 1. Summary

| | Main Echat | Echat Chat |
|---|---|---|
| Address | `/` (home at `/home`) | `/chat` |
| Name on phone | Echat | Echat Chat |
| Icon | Echat icon | Official green Echat Chat logo (supplied by the owner, not redrawn) |
| Manifest | `/manifest.webmanifest` | `/chat/manifest.webmanifest` (id `/chat`, scope `/chat`, start `/chat?source=pwa`, standalone, theme `#0B5C3F`) |
| Service worker | `/sw.js`, scope `/` | `/chat-sw.js`, scope `/chat` |
| Offline cache names | `echat-v10-*` | `echat-chat-v1-*` |
| Login, accounts, messages | shared | shared |

The old `/messenger` address still works, so old links and old installs keep working.

## 2. Files

**Created**
- `chat.html`: the page for Echat Chat (manifest, iOS icon, splash with the logo)
- `public/chat/manifest.webmanifest`: Echat Chat's install details
- `public/chat/icon-192.png`, `icon-512.png`, `icon-maskable-192.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `favicon-48.png`, `logo-256.png`: icons made from the official logo
- `public/chat-sw.js`: Echat Chat's own service worker
- `brand/echat-chat-logo-original.jpg`: the original logo, kept unchanged
- `scripts/make-chat-icons.mjs`: makes the icon sizes from the original (`node scripts/make-chat-icons.mjs brand/echat-chat-logo-original.jpg public/chat`)
- `src/messenger/chatBase.ts`: works out whether the app is at `/chat` or `/messenger`, and where the logo is
- `src/services/chatInstall.ts`: install detection and the right install path for each device
- `src/messenger/InstallChatSheet.tsx`: the install screen

**Modified**
- `public/sw.js`: main worker only clears its own old caches and never touches Echat Chat's caches
- `public/offline.html`: links to `/chat`
- `vercel.json`: `/chat` routes, headers for the chat worker and manifest
- `vite.config.ts`, `tests/harness/stack.mjs`: build and serve `chat.html`
- `src/messenger/main.tsx`: registers the right worker for `/chat` or `/messenger`
- `src/messenger/MessengerApp.tsx`: uses `/chat`, shows the logo and the install screen, opens a tab from `?tab=`
- `src/messenger/EchatChatParts.tsx`: header logo and the Settings Install row
- `src/components/AuthModal.tsx`: Echat Chat branding on the login screen
- `src/components/LeftSidebar.tsx`, `src/components/OpenMessengerPrompt.tsx`, `src/pages/Settings.tsx`: main Echat links now open `/chat`
- `src/hooks/useInstallPrompt.ts`: says whether the browser can show its install prompt
- `src/services/appUpdate.ts`: update check reads the right page, so Echat Chat no longer shows a false "New update available"
- `tests/regression/browser.test.mjs`: new tests (see section 6)

## 3. How the two apps stay separate

- **Different manifest id and scope.** The phone treats them as two apps with two icons. Links inside `/chat` stay in Echat Chat; everything else belongs to Echat.
- **Different service workers.** Each worker has its own scope and cache names, and each only deletes its own old caches. Updating one never empties the other.
- **Separate install record.** Echat Chat only counts as installed when the browser confirms it (`appinstalled`, a running installed window, or `getInstalledRelatedApps`). The browser offering to install again resets it.
- **Separate updates.** Each app checks its own page for new versions. Updates never log you out or force a reload.

## 4. How shared login works

- Both apps are on the same website, so they share one Firebase login and one server session. There is no second user database.
- Logging in to one logs you in to the other. Logging out from one logs out both.
- On the first direct open, Echat Chat may show "Continue as (name)". This is one tap to confirm the account.
- Messages, groups, calls, settings and privacy are all saved on the same account, so both apps show the same data.

## 5. Browser limits

- **Echat Android app (from Play):** it can't install another app. The install screen sends you to Chrome instead.
- **Android Chrome, Edge, Samsung Internet:** real one-tap install.
- **iPhone/iPad:** Apple has no install button for websites. You must use Safari → Share → Add to Home Screen. Other iPhone browsers are told to open Safari.
- **Desktop Chrome/Edge:** install from the button or the address-bar icon.
- **Firefox and desktop Safari:** can't install websites as apps. Echat Chat still works in the tab.
- **Opening from main Echat:** if Echat Chat is installed, a link from the Echat website opens `/chat` in the same tab. The browser decides whether to open the installed app.
- **Alerts:** Echat Chat's message tones and pop-ups only show while Echat Chat is open. Push notifications still come from Echat.
- **Name:** the phone shows "Echat Chat". This matches the logo's wording. It can be changed to "EChat Chat" in the manifest if wanted.

## 6. Tests

All tests run in a real headless Chrome against a local copy of the full stack.

- **Two apps side by side:** both manifests load with the right id, scope and icons. Both workers register with their own scopes. Both caches exist at once. Echat Chat shows no false update message. `/messenger` still works.
- **Install:** Chrome's own checks (`Page.getAppManifest`, `getInstallabilityErrors`) report no errors for `/chat`. The install screen is tested for the Echat Android app (Open in Chrome), a normal browser (Install now, then waiting for confirmation), and already running as the app (no install button).
- **Full suite** (last run, twice): 151 tests, 149 passed, 0 failed, 2 skipped (those 2 need MongoDB). `tsc` 0 errors; ESLint 0 errors.

## 7. Install Echat Chat on an Android phone

**From Chrome (easiest)**
1. Open **Chrome** on the phone.
2. Go to **echat-ivory.vercel.app/chat**.
3. Log in if asked.
4. Tap **Install Echat Chat** on the install screen. You can also open Chrome's **⋮** menu and tap **Install app** or **Add to Home screen → Install**.
5. Tap **Install** in Chrome's box.
6. Wait a few seconds. The green Echat Chat icon appears on the home screen and in the app drawer.
7. Tap the icon. Echat Chat opens full screen, with your chats.

**From the Echat Android app**
1. Open Echat. Go to Echat Chat → **Settings** → **Install Echat Chat**.
2. Tap **Open in Chrome**.
3. Continue from step 4 above.

**If there is no Install option**
- Update Chrome from the Play Store.
- Check that the address is `/chat`, not `/messenger` or the main site.
- If Echat Chat is already installed, Chrome will not offer it again. Look for the icon in the app drawer.

**To remove it:** long-press the icon → **Uninstall** (or App info → Uninstall). Your account and messages are not deleted.
