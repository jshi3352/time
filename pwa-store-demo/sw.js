/* PWA 스토어 데모 서비스 워커 — 정적 파일 캐시 + 오프라인 대응 */
var CACHE = 'pwa-store-demo-v18';
var SCOPE_PATH = (function () {
  try { return new URL(self.registration.scope).pathname; } catch (e) { return '/'; }
})();
var ASSETS = [
  './',
  'index.html',
  'install.html',
  'guide.html',
  'register.html',
  'mypage.html',
  'admin.html',
  'css/style.css',
  'css/admin.css',
  'js/qr.js',
  'js/store-data.js',
  'js/apps.js',
  'js/ads.js',
  'js/admin.js',
  'js/detail.js',
  'js/main.js',
  'js/install.js',
  'js/register.js',
  'js/poster.js',
  'js/mypage.js',
  'manifest.webmanifest',
  'icons/store-192.png',
  'icons/store-512.png',
  'icons/app-gongsudiary-512.png',
  'icons/app-happy-bunsik-512.png',
  'icons/app-salon-bom-512.png',
  'icons/app-today-workout-512.png',
  'icons/app-laundry-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(ASSETS).catch(function () { /* 일부 실패는 무시 */ });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) {
        return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf(SCOPE_PATH) !== 0) return;

  // 페이지·코드·스타일은 네트워크 우선(항상 최신), 이미지 등은 캐시 우선 + 백그라운드 갱신
  var dest = req.destination || '';
  if (req.mode === 'navigate' || dest === 'script' || dest === 'style' ||
      dest === 'manifest' || dest === 'document' || dest === 'worker') {
    event.respondWith(
      fetch(req).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match('index.html');
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(function (hit) {
      var network = fetch(req).then(function (res) {
        if (res && res.status === 200 && res.type === 'basic') {
          var copy = res.clone();
          caches.open(CACHE).then(function (cache) { cache.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit || Response.error(); });
      return hit || network;
    })
  );
});
