const V = 'app-10', FILES = ['./', 'index.html', 'db.js', 'supabase.js', 'manifest.webmanifest', 'art/icon-192.png', 'art/dobby.webp', 'art/people.bin?2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('app-') && x !== V).map(x => caches.delete(x))))); self.clients.claim(); });
// Network first, so a new version shows at once; the saved copy is only for no connection.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); } return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('./'))));
});
// Notifications. The text comes from the family's own server function.
self.addEventListener('push', e => {
  let m = {}; try { m = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(m.title || 'הרשימה שלנו', { body: m.body || '', tag: m.tag, renotify: !!m.tag, icon: 'art/icon-192.png', lang: 'he', dir: 'rtl' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(l => l.length ? l[0].focus() : self.clients.openWindow('./')));
});
