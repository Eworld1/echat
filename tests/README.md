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

The test copy runs eChat Learning **switched on**, with a test platform admin (`learning.admin@gmail.com`, made with a test-only bootstrap password) for moderation. The off and admins-only switches are tested in `learning/module.test.mjs`, and the browser test checks the hidden case by answering "switched off" for one browser. Only one run at a time (a lock file stops a second one).

## What is covered

| File | Checks |
|---|---|
| `regression/accounts.test.mjs` | sign-up with an emailed code; sign-up the way the app does it; duplicate / stolen ids refused; login (right and wrong password); sessions stay valid; expired / forged logins refused; "log out of all other devices"; profiles (view, edit, only the owner); friend request + accept |
| `regression/social.test.mjs` | posts in the feed; post page; comments + reactions + notifications; "only me" posts stay private; stories; groups (create, join, post, approval, comment); private messages (send, live delivery, list, read receipt, nobody else can read) |
| `regression/learning.test.mjs` | eChat Learning through the real server and login: open to signed-in people only, eChat's login checks apply, a course from creation to joining with the code, moderation recorded in the audit log, Learning data kept apart from eChat user records |
| `learning/courses.test.mjs` | courses: create (draft), input checks, invite codes stored scrambled, drafts hidden (404, never 403), publish, Browse + search + categories, join (open or with code, any case/spacing), joining twice at once, learners can't see the class list / edit / invite / manage, every role's powers, a course always keeps a course admin, removed members can't rejoin, new code stops the old one, wrong-code limit, platform admin moderation (suspend / restore / remove, reason, audit, no access to the class list), delete |
| `learning/module.test.mjs` | the Learning module on its own: permissions for every course role, platform admins can't open student work, the switch (off / admins / on), input cleaning and limits, private notifications, audit log for admins only, too many changes (429), storage down (503). |
| `regression/browser.test.mjs` | sign-up on the real screen + email verification link; staying logged in after reopening; logging in again (wrong password refused); Home, Messages, Profile, Notifications, Settings and Marketplace on phone, tablet and computer: content shows, no crashes, nothing wider than the screen; Learning switched off = no menu item and "not available"; a teacher on a phone creates, publishes and shares a course; a learner on a computer joins with the code; the teacher on a tablet makes them a teaching assistant (still saved after reopening); every Learning page on phone, tablet and computer |

`harness/` holds the test copy (`stack.mjs`), helpers (`client.mjs`) and the test-only server preload (`preload.mjs`).

## Learning on a real MongoDB (production storage)

Production keeps Learning in MongoDB. To run **every** Learning test (courses, files, assignments, quizzes,
classes, progress) on MongoDB instead of JSON files:

```
ECHAT_TEST_MONGO_URI='mongodb+srv://…' node --test tests/learning/
```

Each test server gets a brand-new database named `echat_learning_test_…`, which is deleted at the end.
Nothing else in that MongoDB is read or changed, but a separate, free test cluster is still the safest choice.
