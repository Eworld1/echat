/**
 * Echat Help Center (Echat Chat > Settings > Help and feedback). Plain Echat wording; every article describes
 * how the app really works today. New features add their article here.
 */
export interface HelpArticle {
  id: string;
  title: string;
  /** One line under the title in the list. */
  summary: string;
  sections: { heading?: string; text: string[] }[];
  /** Extra words people may search for. */
  keywords?: string;
}

export const HELP_ARTICLES: HelpArticle[] = [
  {
    id: 'camera-effects',
    title: 'Camera effects in video calls',
    summary: 'Blur your background, touch up or brighten your picture, or add a filter.',
    keywords: 'camera effects video call blur background filter touch up low light privacy',
    sections: [
      { heading: 'What you can use', text: ['Background blur keeps you sharp and blurs what is behind you.', 'Touch-up makes your picture a little softer and brighter. Low light brightens a dark room.', 'Filters: Warm, Cool, Black & white and Vivid.', 'You only see the effects your phone can do. Some older phones and browsers can\'t use background blur.'] },
      { heading: 'Use an effect during a call', text: ['In a video call, tap More, then Camera effects, and choose one. Tap None to turn it off.', 'In a group call, tap the camera effects button at the top. The effect stays on when you switch between the front and back camera.'] },
      { heading: 'Turn camera effects on or off', text: ['Go to Settings > Privacy > Allow camera effects. When it is off, no effect is used in any call, and an effect that is on stops at once.'] },
      { heading: 'Your privacy', text: ['Effects change your picture on your own phone before it is sent. Nothing extra is uploaded. Background blur downloads a small model from Google the first time you use it.'] },
    ],
  },
  {
    id: 'silence-unknown-callers',
    title: 'Silence unknown callers',
    summary: 'Calls from people who aren\'t your contacts don\'t ring. You still see them.',
    keywords: 'calls silence unknown callers spam ring quiet privacy contacts',
    sections: [
      { heading: 'What it does', text: ['When it is on, a call from someone who isn\'t in your contacts doesn\'t ring and no call screen opens. Your contacts are the people who are friends with you on Echat.', 'Calls from your contacts ring as usual.'] },
      { heading: 'Turn it on or off', text: ['Go to Settings > Privacy > Calls and turn on Silence unknown callers. Turn it off the same way, and every allowed call rings again.', 'It is saved on your account, so it works on every phone where you use Echat.'] },
      { heading: 'When an unknown person calls', text: ['Your phone stays quiet. If Echat is open, you see a short note: "Silenced a call from…". If Echat is closed, you get a quiet notification with no sound.', 'The caller isn\'t told. For them, the call rings until they hang up or nobody answers.'] },
      { heading: 'Where to find silenced calls', text: ['Open the Calls tab. Silenced calls say "Silenced voice call" or "Silenced video call" and also appear under Missed. Tap the call button to call the person back.'] },
      { heading: 'Want to stop someone calling at all?', text: ['Use Settings > Privacy > Calls > Who can call me (Everyone, My contacts, My contacts except…, Nobody), or block the person. Those calls never reach you.'] },
    ],
  },
  {
    id: 'start-chat',
    title: 'Start a chat or a group',
    summary: 'Message one person, or make a group with several people.',
    keywords: 'new chat group message pencil',
    sections: [
      { heading: 'A chat with one person', text: ['On Chats, tap the green pencil button (or the + at the top).', 'Pick the person. The chat opens and you can start typing.'] },
      { heading: 'A group', text: ['Tap the pencil button, then New group.', 'Choose the people and give the group a name.'] },
    ],
  },
  {
    id: 'offline',
    title: 'Use Echat Chat without internet',
    summary: 'Saved chats open offline, and messages wait until you are back online.',
    keywords: 'offline no internet queue network data',
    sections: [
      { text: ['Chats you have opened before are saved on your phone, so you can read them without internet.', 'Messages you write while offline wait in the queue. They are sent once, in order, when you are back online. Nothing is sent twice.'] },
    ],
  },
  {
    id: 'encryption',
    title: 'How your messages are protected',
    summary: 'Encrypted on the way to Echat. Not end-to-end encrypted.',
    keywords: 'encryption secure security https end-to-end',
    sections: [
      { text: ['Your messages travel to Echat over an encrypted connection (HTTPS) and are kept on Echat\'s servers.', 'They are not end-to-end encrypted. Backups you make in Settings > Chats > Chat backup are locked with your own password on your phone.'] },
    ],
  },
  {
    id: 'chat-lock',
    title: 'Lock Echat or a single chat',
    summary: 'Use a PIN, or your fingerprint where your phone supports it.',
    keywords: 'lock pin fingerprint app lock chat lock password',
    sections: [
      { heading: 'Turn it on', text: ['Go to Settings > Security > App lock and chat lock and create a PIN.', 'To lock one chat, open it, tap the menu and choose Lock chat.'] },
      { heading: 'Forgot your PIN?', text: ['On the lock screen, tap Forgot PIN? Log out. Log in again with your Echat password, then make a new PIN.'] },
    ],
  },
  {
    id: 'downloads',
    title: 'Photos or videos don\'t load by themselves',
    summary: 'Check Automatic downloads and Data Saver.',
    keywords: 'download photo video media data saver automatic',
    sections: [
      { text: ['Go to Settings > Storage and data > Automatic downloads and check the switches for Wi-Fi and mobile data.', 'If Data Saver is on, nothing downloads by itself. Tap a photo or video to download it.'] },
    ],
  },
  {
    id: 'backup',
    title: 'Back up and restore your chats',
    summary: 'Save your chats in a file locked with your password.',
    keywords: 'backup restore export file password',
    sections: [
      { heading: 'Back up', text: ['Go to Settings > Chats > Chat backup and restore.', 'Choose a password of at least 8 characters and tap Back up to a file. Keep the password safe: without it, nobody can open the file, not even Echat.'] },
      { heading: 'Restore', text: ['On the same page, tap Choose a backup file, type the password and tap Open backup to read your chats.'] },
    ],
  },
  {
    id: 'block-report',
    title: 'Block or report someone',
    summary: 'Stop someone contacting you, or tell the Echat team.',
    keywords: 'block report abuse spam unblock',
    sections: [
      { heading: 'Block', text: ['Open the chat, tap the menu and choose Block. They can\'t message or call you.', 'To unblock, go to Settings > Privacy > Blocked contacts.'] },
      { heading: 'Report', text: ['Open the chat, tap the menu and choose Report. To report one message, press and hold it and tap Report.'] },
    ],
  },
];

export const helpArticle = (id: string) => HELP_ARTICLES.find(article => article.id === id) || null;

export function searchHelp(query: string): HelpArticle[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return HELP_ARTICLES;
  return HELP_ARTICLES.filter(article => {
    const text = `${article.title} ${article.summary} ${article.keywords || ''} ${article.sections.map(section => `${section.heading || ''} ${section.text.join(' ')}`).join(' ')}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}
