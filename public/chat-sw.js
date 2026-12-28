/* Echat Chat service worker (scope /chat): opens offline with the last saved chats.
   Chats themselves are saved by the app (localStorage); this worker only keeps the app shell. */

// Background sending of waiting chat messages (Android Background Sync). If it can't load, this worker
// still works exactly as before (the app then sends waiting messages when it opens).
try { importScripts('/bg-send.js'); } catch (error) { /* not available: nothing else changes */ }
const VERSION = 'echat-chat-v1';
const SHELL = '/chat.html';
const PRECACHE = [SHELL, '/chat/manifest.webmanifest', '/chat/icon-192.png', '/chat/icon-512.png', '/chat/icon-maskable-192.png', '/chat/icon-maskable-512.png', '/chat/apple-touch-icon.png', '/chat/favicon-48.png'];

// Also save the build files chat.html loads, so the app opens offline right after the first visit.
const precacheBuild = async (cache) => {
  const res = await fetch(SHELL, { cache: 'no-store' });
  if (!res.ok) return;
  const html = await res.clone().text();
  await cache.put(SHELL, res);
  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]))];
  await Promise.all(assets.map((url) => cache.add(url).catch(() => {})));
};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => cache.addAll(PRECACHE).then(() => precacheBuild(cache).catch(() => {})))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('echat-chat-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/') || url.pathname === '/ws') return;

  // Opening Echat Chat: network first (fresh app), saved shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((cache) => cache.put(SHELL, copy)); }
          return res;
        })
        .catch(() => caches.match(SHELL))
    );
    return;
  }

  // Hashed build files and icons never change: cache first.
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/chat/') || /\.(png|svg|woff2?|mp3)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((cache) => cache.put(req, copy)); }
        return res;
      }))
    );
  }
});
