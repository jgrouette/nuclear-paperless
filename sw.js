// Offline support. The page itself is fetched fresh whenever there's a connection
// (so updates show immediately) and falls back to the saved copy when offline.
const CACHE = 'nuclear-paperless-v175';
const SHELL = ['./', 'index.html', 'manifest.json', 'favicon-atom-64.png', 'icon-atom-180.png', 'icon-atom-512.png', 'icons-lib.js', 'qr-lib.js', 'food-lib.json'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  const isPage = req.mode === 'navigate' || /\/(index\.html)?$/.test(new URL(req.url).pathname);
  if (isPage){
    // network first, short timeout, then cache
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await Promise.race([fetch(req, {cache:'no-store'}), new Promise((_, rej) => setTimeout(() => rej('timeout'), 4000))]);
        if (res.ok) cache.put('index.html', res.clone());
        return res;
      } catch { return (await cache.match('index.html')) || (await cache.match('./')) || Response.error(); }
    })());
    return;
  }
  e.respondWith(caches.match(req, {ignoreSearch: true}).then(hit => {
    const net = fetch(req).then(res => { if (res.ok) caches.open(CACHE).then(c => c.put(req, res.clone())); return res; }).catch(() => hit);
    return hit || net;
  }));
});
// Reminders (update 108): show the notification; when the app is on screen it plays its own chime instead of the standard sound
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil((async () => {
    const cs = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    const vis = cs.find(c => c.visibilityState === 'visible');
    if (vis && d.ding !== undefined) vis.postMessage({type:'ding', n:d.ding});
    await self.registration.showNotification(d.title || 'Nuclear Paperless', {body:d.body || '', tag:d.tag || 'np', icon:'icon-atom-180.png', silent: !!(vis && d.ding !== undefined)});
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window', includeUncontrolled:true}).then(cs => cs.length ? cs[0].focus() : self.clients.openWindow('./')));
});
