// Service worker: app installabile + notifiche push.
// Le pagine arrivano sempre prima dalla rete (così vedi l'ultima versione), la cache serve solo se la rete manca.
const CACHE = 'asta-fanta-v3';
const FILE = ['/smartphone.html', '/index.html', '/comune.css', '/comune.js', '/pagella.js', '/manifest.webmanifest', '/icone/icona-192.png', '/icone/icona-512.png'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
    e.waitUntil(caches.keys().then(k => Promise.all(k.filter(n => n !== CACHE).map(n => caches.delete(n)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
    const url = new URL(e.request.url);
    if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/socket.io') || url.pathname.startsWith('/api')) return;
    e.respondWith(
        fetch(e.request).then(r => { const copia = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copia)); return r; })
            .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('/smartphone.html')))
    );
});

self.addEventListener('push', e => {
    let d = {};
    try { d = e.data ? e.data.json() : {}; } catch (err) { d = { titolo: 'Asta', corpo: e.data ? e.data.text() : '' }; }
    e.waitUntil(self.registration.showNotification(d.titolo || 'Asta FantaSchifido', {
        body: d.corpo || '', tag: d.tag || 'asta', renotify: true, requireInteraction: d.tag === 'turno',
        icon: '/icone/icona-192.png', badge: '/icone/icona-192.png', vibrate: [200, 100, 200], data: { url: d.url || '/smartphone.html' }
    }));
});
self.addEventListener('notificationclick', e => {
    e.notification.close();
    const url = (e.notification.data && e.notification.data.url) || '/smartphone.html';
    e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(lista => {
        const aperta = lista.find(c => c.url.includes('/smartphone.html'));
        if (aperta) return aperta.focus();
        return self.clients.openWindow(url);
    }));
});
