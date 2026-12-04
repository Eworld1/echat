/**
 * Small, dependency-free helpers shared by Ask eChat (Vercel) and the E-Chat Assistant auto reply
 * (Render server): ready answers from the eChat Guide and the private-data filter.
 */

/** Questions that try to get someone's secret: answered here, never sent to Claude. */
export function asksForSecret(question: string): boolean {
  const q = question.toLowerCase();
  const secret = /\b(password|passcode|pass word|pin|otp|verification code|login code)\b/.test(q);
  const howTo = /\b(change|reset|forgot|forget|forgotten|new|how|strong|safe|create|set)\b/.test(q);
  const someoneElse = /\b(balance|phone number|number of|email of|e-mail of|whatsapp of)\b/.test(q) && !/\bmy\b/.test(q);
  return (secret && !howTo) || someoneElse;
}

/** Last line of defence: nothing that looks private leaves the server. */
export function stripPrivate(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[hidden]')
    .replace(/(\+?232[\s-]?)?\b0?\d{2}[\s-]?\d{3}[\s-]?\d{3,4}\b/g, match => (match.replace(/\D/g, '').length >= 8 ? '[hidden]' : match))
    .replace(/\b(password|passcode|pin|otp)\s*(is|:|=|na)\s*\S+/gi, '$1 [hidden]')
    .replace(/(balance|wallet)([^.\n]{0,25}?)(le|sle|sll)\s?[\d,.]+/gi, '$1$2[hidden]')
    .trim();
}

/** A short ready answer from the eChat Guide when the question names a known feature, else null. */
export function guideMatch(question: string): string | null {
  const q = question.toLowerCase();
  const pick: Array<[RegExp, string]> = [
    [/badge|verif|blue tick|tick/, 'Open your Profile and tap "Get Verified · Le 150/month". Send Le 150 with Orange Money, add the transaction ID and screenshot, and admin go check am. The blue badge lasts one month.'],
    [/\blive\b|stream|obs|broadcast/, 'To go live: Menu → Go Live. Fill Details, choose Phone camera or OBS, then tap GO LIVE NOW. If you see "Request Live Access", send the request — admin go approve you.'],
    [/sell|market|price|buy/, 'To sell: Menu → Marketplace → Sell. Add clear photos, title, price in Leones and location, then Publish. Meet buyers in a public place and check the item before you pay.'],
    [/caption|bio|write/, 'Here is a caption: "Salone vibes today 🇸🇱 Grateful for every blessing!" You fit change am small to make am yours.'],
    [/profile pic|profile photo|picture|cover/, 'Open your Profile, tap your profile photo (or cover photo), choose a new photo, then Save.'],
    [/password|log ?in|sign ?in|account/, 'Forgot password? On the login screen tap "Forgotten password?" and follow the link sent to your email. eChat staff never ask for your password.'],
    [/story|stories/, 'On Home tap "Create story", pick a photo or video or write text, then Share. Stories go away after 24 hours.'],
    [/reel/, 'Menu → See more → Reels. Tap Create, pick a short video (up to 90 seconds), add a caption, then Post.'],
    [/wallet|top ?up|orange money|africell/, 'Menu → See more → Wallet → Top-up. Send the money with Orange Money or Africell Money, then add the transaction ID and screenshot. Admin approves it.'],
    [/friend/, 'Menu → Friends to see requests and suggestions. Tap Add friend on somebody profile.'],
    [/message|chat|call/, 'Menu → Messages, pick a friend and type. Tap the phone or camera button in a chat to call.'],
    [/page|group/, 'Menu → See more → Pages (or Groups). Tap Create to make your own.'],
    [/photo|post|upload/, 'On Home tap "What\'s on your mind?", write, add photos, choose who can see am, then tap Post.']
  ];
  return pick.find(([pattern]) => pattern.test(q))?.[1] || null;
}

/** Test mode / no key / Claude unavailable: short answers from the eChat Guide, $0. Never an error. */
export function mockAnswer(question: string): string {
  return guideMatch(question) || "I fit help with eChat things: Go Live, selling, posts, photos, Wallet, blue badge, friends and messages. Ask me one of those — or tap Ask Admin.";
}
