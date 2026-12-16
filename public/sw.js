/* Liftverse service worker: offline app shell, cached photos and voices, push notifications. */
const CACHE_VERSION = 'lv-3';
const SHELL = ['/', '/lv-pwa.js', '/manifest.webmanifest', '/icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE_VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  // Photos and voices never change: cache first. Everything else: network first, cache when offline.
  if (/^\/(ph|vox)\//.test(u.pathname)) {
    e.respondWith(caches.open(CACHE_VERSION).then(c => c.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
  e.respondWith(fetch(e.request).then(r => { if (r.ok) caches.open(CACHE_VERSION).then(c => c.put(e.request, r.clone())); return r; })
    .catch(() => caches.match(e.request).then(hit => hit || caches.match('/'))));
});
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'Liftverse', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Liftverse', {
    body: d.body || '', tag: d.tag || 'lv', renotify: true, icon: '/icon-192.png', badge: '/icon-192.png',
    vibrate: d.tag === 'rest' ? [300, 120, 300, 120, 500] : [200, 100, 200], data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) if ('focus' in c) return c.focus();
    return self.clients.openWindow(e.notification.data && e.notification.data.url || '/');
  }));
});
