# eChat regression tests

Checks that existing eChat features still work before anything new (like eChat Learning) is published.
Every run uses a **private test copy**: Firebase emulators, a fresh test database and a test inbox.
It never touches the live site, real accounts or real keys.

## Run

```bash
npm run test:regression            # server tests (about 10 seconds after start-up)
npm run test:regression -- --web   # + the website in Chrome on phone, tablet and computer sizes (about 2 minutes)
```

Needs:
- **Node 22** (as on Render). On Node 20, run once: `npm install --no-save --legacy-peer-deps @google-cloud/firestore@9.4.0`.
- **Java**: the Firebase emulators start automatically (`npx firebase-tools@13.29.1`), or reuse running ones on ports 9099 and 8085.
- **Chrome** for `--web` (set `CHROME_PATH` if it isn't in the usual place).
- `openssl` (makes a throw-away test key).

Output goes to `tests/.run/` (not saved in git): `server.log`, `mails.jsonl` (emails the test server "sent") and `screens/` (screenshots).

The test copy runs eChat Learning in **admins only** mode with a test platform admin (`learning.admin@gmail.com`, made with a test-only bootstrap password), so both the hidden and the visible cases are checked. Only one run at a time (a lock file stops a second one).

## What is covered

| File | Checks |
|---|---|
| `regression/accounts.test.mjs` | sign-up with an emailed code; sign-up the way the app does it; duplicate / stolen ids refused; login (right and wrong password); sessions stay valid; expired / forged logins refused; "log out of all other devices"; profiles (view, edit, only the owner); friend request + accept |
| `regression/social.test.mjs` | posts in the feed; post page; comments + reactions + notifications; "only me" posts stay private; stories; groups (create, join, post, approval, comment); private messages (send, live delivery, list, read receipt, nobody else can read) |
| `regression/learning.test.mjs` | eChat Learning through the real server and login: hidden from regular people (switch: admins only), open for the platform admin, profile saved, expired / forged logins refused |
| `learning/module.test.mjs` | the Learning module on its own: permissions for every course role, platform admins can't open student work, the switch (off / admins / on), input cleaning and limits, private notifications, audit log for admins only, too many changes (429), storage down (503). Also runs against a real MongoDB when `ECHAT_TEST_MONGO_URI` points at a throw-away database |
| `regression/browser.test.mjs` | sign-up on the real screen + email verification link; staying logged in after reopening; logging in again (wrong password refused); Home, Messages, Profile, Notifications, Settings and Marketplace on phone, tablet and computer: content shows, no crashes, nothing wider than the screen; Learning hidden for regular people; for the admin: Learning in the menu / sidebar, the dashboard and its sections, editing the learning profile and finding it saved after reopening |

`harness/` holds the test copy (`stack.mjs`), helpers (`client.mjs`) and the test-only server preload (`preload.mjs`).
