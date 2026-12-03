/* Service Worker: network-first + cache fallback (app shell). WebSocket دست‌نخورده. */
const CACHE = 'mafia-voice-v1';
const SHELL = [
  '/', '/play', '/narrator', '/help', '/audio-test', '/manifest.webmanifest',
  '/css/app.css', '/js/ui.js', '/js/net.js', '/js/audio.js', '/js/i18n.js',
  '/vendor/qrcode.js', '/assets/logo.svg', '/assets/icon-192.png', '/assets/icon-512.png',
  '/assets/fonts/Vazirmatn-var.woff2', '/assets/fonts/Vazirmatn-Regular.woff2', '/assets/fonts/Vazirmatn-Bold.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  // WS و مسیرهای API زنده توسط SW کش نمی‌شوند
  if (url.pathname === '/ws' || url.pathname === '/health' || url.pathname === '/stats') return;

  e.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('/')))
  );
});
