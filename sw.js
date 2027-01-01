// Offline support. The page itself is fetched fresh whenever there's a connection
// (so updates show immediately) and falls back to the saved copy when offline.
const CACHE = 'nuclear-paperless-v179';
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
// Scrambled mode (update 178): reminder names arrive scrambled and are opened here, on the device
async function openReminder(x){
  const db = await new Promise((ok, no) => { const q = indexedDB.open('dayline'); q.onupgradeneeded = () => q.transaction.abort(); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
  const c = await new Promise((ok, no) => { const q = db.transaction('meta').objectStore('meta').get('safe'); q.onsuccess = () => ok(q.result?.value); q.onerror = () => no(q.error); }); db.close();
  if (!c?.master) return '';
  const un = t => Uint8Array.from(atob(t.replace(/-/g,'+').replace(/_/g,'/') + '==='.slice((t.length+3)%4)), ch => ch.charCodeAt(0)), te = new TextEncoder();
  const k0 = await crypto.subtle.importKey('raw', un(c.master), 'HKDF', false, ['deriveBits']);
  const k = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({name:'HKDF', hash:'SHA-256', salt:new Uint8Array(0), info:te.encode('np-data')}, k0, 256), 'AES-GCM', false, ['decrypt']);
  const b = un(x); return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM', iv:b.subarray(0,12), additionalData:te.encode('rem')}, k, b.subarray(12)));
}
// Reminders (update 108): show the notification; when the app is on screen it plays its own chime instead of the standard sound
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch {}
  e.waitUntil((async () => {
    if (d.x) d.body = await openReminder(d.x).catch(() => '') || 'Something on your Day Plan is coming up';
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
