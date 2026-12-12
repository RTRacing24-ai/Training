// Offline cache for the app shell. Bump VERSION whenever any app file changes.
const VERSION = 'trainlog-v27';
const FILES = ['./', 'index.html', 'style.css', 'js/db.js', 'js/sync.js', 'js/app.js', 'manifest.webmanifest',
               'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => {
  // cache:'reload' skips the browser's HTTP cache so a new version always gets fresh files.
  e.waitUntil(caches.open(VERSION).then(c => Promise.all(FILES.map(f => c.add(new Request(f, { cache: 'reload' })))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return; // never touch GitHub API calls
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
