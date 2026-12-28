/* Echat service worker: makes the app installable and fast, never touches live data. */

// Background sending of waiting chat messages (Android Background Sync). If it can't load, this worker
// still works exactly as before (the app then sends waiting messages when it opens).
try { importScripts('/bg-send.js'); } catch (error) { /* not available: nothing else changes */ }
const VERSION = 'echat-v10';
const STATIC_CACHE = `${VERSION}-static`;
const OFFLINE_URL = '/offline.html';
const PRECACHE = [OFFLINE_URL, '/echat-logo.png', '/echat-logo-256.png', '/echat-logo-192.png', '/logo-mark-blue.svg', '/logo-blue.svg', '/logo-192.png', '/logo-512.png', '/apple-touch-icon.png', '/favicon.svg', '/manifest.webmanifest'];

// Echat Chat (/chat, and the older /messenger) opens with no internet: its page and the build files it loads
// are kept here too, so "Open saved chats" works offline even on a phone that never opened Echat Chat before.
// (Once Echat Chat is opened, its own worker, /chat-sw.js with scope /chat, takes over that address.)
const CHAT_SHELL = '/chat.html';
const OLD_CHAT_SHELL = '/messenger.html';
let chatShellSavedAt = 0;
const saveChatShell = async () => {
  if (Date.now() - chatShellSavedAt < 30 * 60 * 1000) return;
  chatShellSavedAt = Date.now();
  const cache = await caches.open(STATIC_CACHE);
  const res = await fetch(CHAT_SHELL, { cache: 'no-store' });
  if (!res.ok) return;
  const html = await res.clone().text();
  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
  await Promise.all(assets.map((url) => cache.match(url).then((hit) => hit || cache.add(url)).catch(() => {})));
  await cache.put(CHAT_SHELL, res);
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => saveChatShell().catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Only Echat's own older caches: Echat Chat's caches (echat-chat-*, echat-messenger-*) belong to its worker.
      .then((keys) => Promise.all(keys.filter((k) => /^echat-v\d+-/.test(k) && !k.startsWith(`${VERSION}-`)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Never cache API calls, uploads, sockets or other sites: they must always be live.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/') || url.pathname === '/ws') return;

  // Page loads: network first. Offline: Echat Chat opens with its saved chats; other pages show the offline page.
  if (req.mode === 'navigate') {
    const isChat = url.pathname === '/chat' || url.pathname.startsWith('/chat/') || url.pathname === CHAT_SHELL;
    const isOldChat = url.pathname === '/messenger' || url.pathname.startsWith('/messenger/') || url.pathname === OLD_CHAT_SHELL;
    event.respondWith(
      fetch(req)
        .then((res) => { if (res.ok) event.waitUntil(saveChatShell().catch(() => {})); return res; })
        .catch(() => (isChat || isOldChat ? caches.match(CHAT_SHELL).then((hit) => hit || caches.match(OFFLINE_URL)) : caches.match(OFFLINE_URL)))
    );
    return;
  }

  // Built assets (hashed file names) and icons: cache first, fill the cache as they are used.
  if (url.pathname.startsWith('/assets/') || /\.(png|svg|jpg|jpeg|webp|woff2?|mp3)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(STATIC_CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        });
      })
    );
  }
});

// Push notifications live in /firebase-messaging-sw.js (its own small worker). Importing it here keeps
// working for phones that subscribed through this worker before the split.
importScripts('/firebase-messaging-sw.js');
