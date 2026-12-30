/* ── YGO Tracker Service Worker ── */
const CACHE_NAME = 'ygo-tracker-v100';     // the app itself: replaced on every deploy
const LIB_CACHE = 'ygo-lib-1';            // fonts + Firebase SDK: kept across deploys (bump only if they change)
const IMG_CACHE = 'ygo-img-1';            // card art for offline use: kept across deploys
const IMG_MAX = 250;                      // oldest card images go first
const PAGE_TIMEOUT = 3000;                // ms to wait for the network before opening the saved copy

// Core files to cache on install (relative paths work with GitHub Pages subpaths)
const PRECACHE = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png', './leaderboard.js', './archetypes.json'];

self.addEventListener('install', function(e) {
  e.waitUntil(caches.open(CACHE_NAME).then(function(c) { return c.addAll(PRECACHE); }).then(function() { return self.skipWaiting(); }));
});

// Remove old app versions only; the library and image caches survive
self.addEventListener('activate', function(e) {
  e.waitUntil(caches.keys().then(function(keys) {
    return Promise.all(keys.filter(function(k) { return k !== CACHE_NAME && k !== LIB_CACHE && k !== IMG_CACHE; }).map(function(k) { return caches.delete(k); }));
  }).then(function() { return self.clients.claim(); }));
});

function put(name, key, res) { return caches.open(name).then(function(c) { return c.put(key, res); }).catch(function() {}); }

// Network first, but if it takes longer than PAGE_TIMEOUT (or fails) use the saved copy. The late answer still updates the cache.
function networkFirst(e, key) {
  var net = fetch(e.request).then(function(r) {
    if (r.ok) e.waitUntil(put(CACHE_NAME, key, r.clone()));
    return r;
  });
  e.waitUntil(net.catch(function() {}));
  return new Promise(function(resolve, reject) {
    var settled = false, saved = function() { return caches.match(key, { cacheName: CACHE_NAME }); };
    var give = function(r) { if (!settled && r) { settled = true; clearTimeout(t); resolve(r); } };
    var t = setTimeout(function() { saved().then(give); }, PAGE_TIMEOUT);   // nothing saved yet: keep waiting for the network
    net.then(give, function(err) { saved().then(function(r) { if (r) give(r); else if (!settled) { settled = true; clearTimeout(t); reject(err); } }); });
  });
}

/* Card art. images.ygoprodeck.com sends no CORS header, so these responses are "opaque": the browser hides whether they worked
   and can count each one as several MB of storage. So: always ask the network (the browser's own HTTP cache answers repeats),
   keep a copy only for when the network is down, cap the number, and stop well before the storage quota (decks live there too). */
function keepImage(req, res) {
  var est = (self.navigator && navigator.storage && navigator.storage.estimate) ? navigator.storage.estimate() : Promise.resolve({});
  return est.then(function(s) {
    if (s && s.quota && s.usage > s.quota * 0.3) return;
    return caches.open(IMG_CACHE).then(function(c) {
      return c.match(req).then(function(hit) {
        if (hit) return;
        return c.put(req, res).then(function() { return c.keys(); }).then(function(ks) {
          return Promise.all(ks.slice(0, Math.max(0, ks.length - IMG_MAX)).map(function(k) { return c.delete(k); }));
        });
      });
    });
  }).catch(function() {});
}

self.addEventListener('fetch', function(e) {
  if (e.request.method !== 'GET') return;
  var url = new URL(e.request.url);

  if (url.hostname === 'images.ygoprodeck.com') {
    e.respondWith(fetch(e.request).then(function(r) {
      if (r.ok || r.type === 'opaque') e.waitUntil(keepImage(e.request, r.clone()));
      return r;
    }).catch(function() {
      return caches.match(e.request, { cacheName: IMG_CACHE }).then(function(r) { return r || Response.error(); });
    }));
    return;
  }

  // Fonts and the Firebase SDK (versioned URLs): saved copy first
  var isLib = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com' || (url.hostname === 'www.gstatic.com' && url.pathname.indexOf('/firebasejs/') === 0);
  if (isLib) {
    e.respondWith(caches.match(e.request, { cacheName: LIB_CACHE }).then(function(hit) {
      return hit || fetch(e.request).then(function(r) { if (r.ok) e.waitUntil(put(LIB_CACHE, e.request, r.clone())); return r; });
    }));
    return;
  }

  if (url.origin !== self.location.origin) return;
  // The page itself, whatever its ?room= / ?challenge= / ?troom= link, is saved under one key
  if (/(\/|index\.html)$/.test(url.pathname)) { e.respondWith(networkFirst(e, './index.html')); return; }
  if (/(manifest\.json|leaderboard\.js|archetypes\.json)$/.test(url.pathname)) { e.respondWith(networkFirst(e, e.request)); return; }
});
