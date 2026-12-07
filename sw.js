/* Irrigua — service worker
   Páginas: busca na internet primeiro (assim uma versão nova aparece logo) e usa a cópia guardada sem internet.
   Fotos, fontes e arquivos fixos: usa a cópia guardada e atualiza quando der. */
var CACHE = 'irrigua-v18';
var SHELL = [
  './', 'index.html', 'especies.js', 'conceito.html', 'icone.svg', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png',
  'fotos/aglaonema.jpg', 'fotos/palmeira.jpg', 'fotos/lirio.jpg', 'fotos/comigo.jpg', 'fotos/bambu.jpg', 'fotos/dracena.jpg'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  var sameOrigin = url.origin === self.location.origin;
  var isFont = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  // fotos das espécies vindas do iNaturalist: guardadas para funcionar sem internet
  var isPhoto = /(^|\.)inaturalist\.org$|inaturalist-open-data\.s3\.amazonaws\.com$/.test(url.hostname) && url.hostname !== 'api.inaturalist.org';
  // fotos do jardim guardadas na conta (Supabase Storage); o resto do Supabase (login, dados) nunca passa pelo cache
  var isCloudPhoto = /\.supabase\.co$/.test(url.hostname) && url.pathname.indexOf('/storage/v1/object/public/') === 0;
  if (!sameOrigin && !isFont && !isPhoto && !isCloudPhoto) return;

  var isPage = req.mode === 'navigate' || (sameOrigin && /\.(html|js|json|webmanifest)$/.test(url.pathname)) || url.pathname.endsWith('/');
  if (isPage) {
    e.respondWith(fetch(req).then(function (res) {
      var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); });
      return res;
    }).catch(function () {
      return caches.match(req).then(function (r) { return r || caches.match('index.html'); });
    }));
    return;
  }
  e.respondWith(caches.match(req).then(function (hit) {
    var net = fetch(req).then(function (res) {
      if (res && (res.ok || res.type === 'opaque')) { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return res;
    }).catch(function () { return hit; });
    return hit || net;
  }));
});

// ---------- lembretes ----------
self.addEventListener('push', function (e) {
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Irrigua', {
    body: d.body || '',
    tag: d.tag || 'irrigua',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: d.url || './' }
  }));
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var alvo = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (lista) {
    for (var i = 0; i < lista.length; i++) {
      var c = lista[i];
      if (c.url.indexOf(self.registration.scope) === 0 && 'focus' in c) { if ('navigate' in c) c.navigate(alvo).catch(function () {}); return c.focus(); }
    }
    return self.clients.openWindow(alvo);
  }));
});
