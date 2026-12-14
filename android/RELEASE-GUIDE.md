# Echat for Android: release guide

Echat for Android is a **Trusted Web Activity (TWA)**: the app opens https://echat-ivory.vercel.app full screen in Chrome, with no address bar. Every website update reaches the app straight away. You only need a new AAB when something in this `android/` folder changes (icon, name, version, Android settings).

| Setting | Value |
|---|---|
| App name | Echat |
| Package (application ID) | `com.echat.app` |
| Opens | `https://echat-ivory.vercel.app/home?source=android` |
| Version | `versionName 1.0.0`, `versionCode 1` (in `app/build.gradle`) |
| Target / compile API | 36 (Android 16) · min API 24 (Android 7) |
| Permissions | Internet, Notifications (Android 13+ asks the user) |

---

## 1. The signing key (upload key)

Your upload key already exists. **Do not make a new one.** Google Play links your app to this key the first time you upload, and every later update must be signed with the same key.

- Key file: `~/echat-keys/echat-upload.jks` (alias `echat`)
- Its passwords are in `android/keystore.properties`. That file is listed in `.gitignore` and is never sent to GitHub.
- Upload key fingerprint (public, safe to share): `SHA-256 7C:4A:E9:FB:3D:E9:E8:8E:6D:70:37:3B:05:0C:90:0B:B6:86:23:C9:32:61:0B:28:44:32:DA:78:61:40:FC:04`

### Keep it safe

1. **Make two backups today.** Copy the whole `~/echat-keys` folder and `android/keystore.properties` to:
   - a USB stick kept at home, and
   - a private cloud folder that only you can open (Google Drive or iCloud, with 2-step verification turned on).
2. Write the key password on paper and keep it with the USB stick. Don't keep it in email, WhatsApp or a screenshot.
3. Never put the `.jks` file or the passwords in GitHub, in chat messages, or on any website. Never send them to anyone, including developers or support staff.
4. Choose **Play App Signing** when Play Console offers it (it is the default). Google then keeps the real app-signing key. Your upload key only proves that uploads come from you. If you ever lose the upload key, you can ask Google to reset it from Play Console → Test and release → App integrity. Without Play App Signing, a lost key means you can never update the app again.

### Making a brand-new key (only if you ever have to start again)

```bash
~/echat-android-tools/jdk-17.0.13+11/Contents/Home/bin/keytool -genkeypair -v \
  -keystore ~/echat-keys/echat-upload.jks -alias echat \
  -keyalg RSA -keysize 2048 -validity 10000
```

Then write `android/keystore.properties` with `storeFile=`, `storePassword=`, `keyAlias=echat` and `keyPassword=` lines. A new key also means a new fingerprint, so add it to `public/.well-known/assetlinks.json`.

---

## 2. Building a new AAB

```bash
cd ~/Downloads/echat-main/android
export JAVA_HOME=~/echat-android-tools/jdk-17.0.13+11/Contents/Home
./gradlew --no-daemon clean bundleRelease
```

- Result: `android/app/build/outputs/bundle/release/app-release.aab` (already signed)
- For every new upload, raise `versionCode` by 1 in `app/build.gradle` (1 → 2 → 3). Change `versionName` too if you like (1.0.1). Play refuses a version code it has already seen.
- Phone test copy: run `./gradlew assembleRelease` and copy `app/build/outputs/apk/release/app-release.apk` to the phone to install it.

---

## 3. One step after your first upload (important)

When you choose Play App Signing, Google signs the app that people download with **Google's** key, not yours. Android then has to find Google's fingerprint in `public/.well-known/assetlinks.json`. If it isn't there, the app from the Play Store shows a browser address bar at the top.

1. Play Console → your app → **Test and release → App integrity → App signing**.
2. Copy the **SHA-256 certificate fingerprint** under "App signing key certificate".
3. Add it to `public/.well-known/assetlinks.json` next to the upload key's fingerprint (keep both), then publish the website.
4. Check: https://developers.google.com/digital-asset-links/tools/generator (site `echat-ivory.vercel.app`, package `com.echat.app`, the Google fingerprint).

You don't need a new AAB for this.

---

## 4. Publishing on Google Play: step by step

### Before you start: new personal developer accounts

- **Identity check.** Google checks your name, address and ID, and your phone number and email. Use your real legal details. Approval can take a few days.
- **Closed test before production.** Personal accounts made after 13 November 2023 must run a **closed test with at least 12 testers who stay opted in for 14 days in a row**. Only then can you apply for production access, by answering Google's questions about the test. Start early: invite family, friends and team members who have Android phones and a Google account.
- Use a phone with the Play Console app to get alerts about reviews and policy emails.

### Step-by-step

1. **Create the app.** Play Console → *Create app*.
   - App name: `Echat`
   - Default language: English (United Kingdom) or English (United States)
   - App or game: *App*
   - Free or paid: *Free*. This can't be changed to paid later.
   - Tick the declarations and press *Create app*.
2. **Set up your app (Dashboard).** Work through every item in the *App content* tasks below. Each one shows a green tick when it's done.
3. **Privacy policy:** `https://echat-ivory.vercel.app/privacy`
4. **App access.** Choose *All or some functionality is restricted* and give Google a **reviewer login**: an ordinary eChat account (email and password) that you made only for Google's review. Write: "Log in with the email and password below. No other code is needed." Keep that account working; don't delete it or change its password.
5. **Ads:** *No, my app does not contain ads.*
6. **Content rating.** Fill in the IARC questionnaire honestly. Category: *Social / Communication*. Answer **Yes** to:
   - users can talk to each other (chat, calls, live streams);
   - users can share photos and videos;
   - the app has digital purchases or money features (wallet, Marketplace Buy Now).
   The questionnaire may ask about location sharing; answer it from what eChat really does (sellers type a town name, nothing is tracked).
7. **Target audience.** Ages **18 and over** (eChat's Terms say people must be 18 or older). Don't select children's ages: eChat has open chat, live video and payments.
8. **News app:** No. **Government app:** No. **Financial features:** declare the Wallet and Marketplace payments (mobile money and peer payments) as they really work.
9. **Data safety.** See the table below.
10. **Account deletion URL:** `https://echat-ivory.vercel.app/delete-account.html`
11. **User-generated content.** Confirm that people can **report** and **block** users and content. eChat has both, plus admin moderation.
12. **Main store listing.** Store presence → Main store listing:
    - App name: `Echat` (up to 30 characters)
    - Short description (up to 80 characters), for example: *Chat, call, post and sell with friends and family across Sierra Leone.*
    - Full description: say plainly what eChat does (messages, voice and video calls, posts, stories, reels, groups, pages, Marketplace, Wallet, Live, Learning). Don't use words like "best" or "#1", and don't make promises you can't keep.
    - **App icon:** `~/Desktop/eChat-PlayStore/play-icon-512.png` (512×512)
    - **Feature graphic:** `~/Desktop/eChat-PlayStore/feature-graphic-1024x500.png`
    - **Phone screenshots:** 2 to 8 real screenshots from your phone (Home, Messages, a call, Marketplace, Profile). Use test accounts or blur private messages. Don't show other people's private details.
    - Category: *Social*. Add a contact email; a website is optional.
13. **Upload the AAB.** Test and release → **Testing → Internal testing** → *Create new release*.
    - Accept **Play App Signing**.
    - Upload `~/Desktop/eChat-PlayStore/echat-1.0.0-2026-12-14.aab`.
    - Release notes: "First release of Echat."
    - *Save → Review release → Start rollout to Internal testing*.
14. **Do section 3 above** (add Google's app-signing fingerprint to assetlinks.json).
15. **Test it yourself** through the Internal testing link on your own phone. Check:
    - there's no address bar;
    - you can log in;
    - messages, a call, notifications and Marketplace work;
    - the phone Back button works.
16. **Closed test (new personal accounts).** Testing → Closed testing → create a track, add your **12 or more testers** (a Google Group or an email list), and roll out the same AAB. Testers must accept the link and stay opted in for **14 days**.
17. **Apply for production.** Once the 14 days are done, the Dashboard shows *Apply for production*. Answer the questions about your test.
18. **Production release.** Test and release → Production → *Create new release* → choose the build → countries: Sierra Leone (then add more if you want) → *Start rollout*. The first review usually takes a few days, and it can take up to a week or more.
19. **If Google rejects it.** Read the email and the *Policy status* page, fix exactly what they name, and reply or resubmit. Common reasons are:
    - a reviewer login that doesn't work;
    - a Data safety form that doesn't match the app;
    - a missing account deletion link;
    - screenshots that don't show the real app.

### Data safety form (answer to match what eChat really does)

| Data type | Collected? | Why | Shared with others? |
|---|---|---|---|
| Name, email, phone number | Yes | Account, login, security | No |
| User IDs | Yes | Account | No |
| Photos and videos | Yes (user uploads) | Posts, chats, profile, Marketplace | No* |
| Audio (voice notes, calls) | Yes | Messaging, calls | No* |
| Messages (chats) | Yes | Messaging | No* |
| Other user-generated content (posts, comments, listings) | Yes | App features | No* |
| Approximate location | Only the town people type in themselves (Marketplace, profile) | App features | No |
| Financial info (wallet balance, payments, mobile money transaction IDs) | Yes | Wallet, Marketplace payments | Only with the payment provider, to process payments |
| Device or other IDs (push notification token) | Yes | Notifications | No |
| App activity, crash logs | Answer from what you actually collect | | |

\* Processed by service providers on eChat's behalf, such as Firebase, Cloudinary, MongoDB and Cloudflare R2. Google doesn't count service providers as "sharing".

- Is data encrypted in transit? **Yes** (HTTPS).
- Can users ask for their data to be deleted? **Yes** (in the app, and at the deletion URL).
- If the **Ask eChat AI** helper is on, Google's AI-generated content policy also applies. People must be able to report a bad AI answer.

---

## 5. After the app is live on Play

1. In `src/components/DesktopLanding.tsx`, set `PLAY_STORE_LIVE = true`.
2. In `vercel.json`, point the `/get` redirect to `https://play.google.com/store/apps/details?id=com.echat.app`.
3. Publish the website.

---

## 6. Your checklist in Play Console

- [ ] Developer account identity check finished
- [ ] App created (Echat, free, App)
- [ ] Privacy policy URL
- [ ] App access with a working reviewer login
- [ ] Ads: No
- [ ] Content rating questionnaire
- [ ] Target audience: 18+ (matches the Terms)
- [ ] News: No · Government: No · Financial features declared
- [ ] Data safety form
- [ ] Account deletion URL
- [ ] Store listing: name, short and full description, icon, feature graphic, 2+ phone screenshots, category, contact email
- [ ] AAB uploaded to Internal testing with Play App Signing on
- [ ] Google's app-signing SHA-256 added to `assetlinks.json` and the website published
- [ ] Tested from the Play link on a real phone (no address bar, login, chat, call, notifications, Back)
- [ ] Closed test: 12+ testers, 14 days in a row
- [ ] Applied for production access
- [ ] Production release rolled out
- [ ] `PLAY_STORE_LIVE = true` and the `/get` redirect updated
