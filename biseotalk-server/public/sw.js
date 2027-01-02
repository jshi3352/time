'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 (BiseoTalk) Service Worker — v3 진짜 웹 푸시 + 2027-01-02 PWA 캐시
   · 서버(VAPID + aes128gcm)가 보낸 암호문 푸시를 복호화해 알림으로 표시
   · 알림 클릭 → 이미 열린 비서톡 창이 있으면 포커스, 없으면 해당 방으로 이동
   · PWA: HTML 은 Network-First(오프라인 시 offline.html), 정적 자산만 Cache-First
     — /api/*, /admin*, /s/*, /ads.txt, /ws, POST 등 비-GET 요청은 절대 캐시하지 않는다.
   ═══════════════════════════════════════════════════════════════════════ */

const SW_CACHE = 'biseotalk-static-20270102-14';
const OFFLINE_URL = '/offline.html';
const PRECACHE_URLS = [
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(SW_CACHE);
      await Promise.all(PRECACHE_URLS.map((u) => cache.add(u).catch(() => undefined)));
    } catch (e) { /* 캐시 실패해도 설치는 계속 */ }
    try { await self.skipWaiting(); } catch (e) { /* ignore */ }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('biseotalk-') && k !== SW_CACHE).map((k) => caches.delete(k)));
    } catch (e) { /* ignore */ }
    try { await self.clients.claim(); } catch (e) { /* ignore */ }
  })());
});

/** 절대 캐시하면 안 되는 주소 — API·관리자·공유 카드·ads.txt·소켓 */
function isNeverCachedPath(pathname) {
  if (pathname.startsWith('/api/')) return true;
  if (pathname === '/api') return true;
  if (pathname === '/admin.html' || pathname.startsWith('/admin')) return true;
  if (pathname.startsWith('/s/')) return true;
  if (pathname === '/ads.txt') return true;
  if (pathname === '/ws') return true;
  if (pathname === '/sw.js') return true;
  return false;
}

/** Cache-First 대상: 아이콘·매니페스트·버전 쿼리가 붙은 CSS/JS 정적 자산만 */
function isStaticAsset(url) {
  const p = url.pathname;
  if (p.startsWith('/icons/')) return true;
  if (p === '/manifest.webmanifest') return true;
  if (/\.(?:css|js)$/i.test(p) && url.searchParams.has('v')) return true;
  return false;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return; // POST·PUT·PATCH·DELETE 등은 캐시하지 않음
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return; // 외부(AdSense 등) 요청은 건드리지 않음
  const path = url.pathname;
  if (isNeverCachedPath(path)) return; // 네트워크 그대로

  const isHtml = req.mode === 'navigate' || path === '/' || path === '/index.html' || /\.html?$/i.test(path);
  if (isHtml) {
    // HTML 은 Network-First — 성공한 응답을 캐시에 넣지 않고, 실패 시 오프라인 안내로
    event.respondWith((async () => {
      try {
        return await fetch(req);
      } catch (e) {
        try {
          const cached = await caches.match(OFFLINE_URL);
          if (cached) return cached;
        } catch (e2) { /* ignore */ }
        return new Response('<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>오프라인 · 비서톡</title></head><body style="font-family:sans-serif;padding:24px;text-align:center"><h1>지금은 오프라인 상태예요</h1><p>인터넷 연결이 돌아오면 다시 시도해 주세요.</p></body></html>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }

  if (isStaticAsset(url)) {
    // 정적 자산만 Cache-First
    event.respondWith((async () => {
      try {
        const cached = await caches.match(req);
        if (cached) return cached;
      } catch (e) { /* ignore */ }
      try {
        const res = await fetch(req);
        if (res && res.ok && res.status === 200) {
          try {
            const cache = await caches.open(SW_CACHE);
            cache.put(req, res.clone()).catch(() => undefined);
          } catch (e2) { /* ignore */ }
        }
        return res;
      } catch (e3) {
        try {
          const fallback = await caches.match(req);
          if (fallback) return fallback;
        } catch (e4) { /* ignore */ }
        return new Response('', { status: 504, statusText: 'offline' });
      }
    })());
    return;
  }
  // 그 밖의 요청은 기본 네트워크 처리
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    try { data = { body: event.data ? event.data.text() : '' }; } catch (e2) { data = {}; }
  }
  const title = String((data && data.title) || '비서톡');
  const body = String((data && data.body) || '새 메시지가 도착했어요.');
  const ICON_URL = '/icons/icon-192.png';
  const options = {
    body,
    icon: ICON_URL,
    badge: ICON_URL,
    // 같은 방(tag)의 다음 알림도 조용히 덮어쓰지 않고 다시 울리게 한다 (Android Chrome 은 renotify:true 가 없으면 소리·진동·팝업이 안 난다)
    tag: String((data && data.tag) || 'biseo'),
    renotify: true,
    vibrate: [120, 60, 120],
    timestamp: Date.now(),
    data: { url: String((data && data.url) || '/'), roomId: (data && data.roomId) || '' },
  };
  event.waitUntil((async () => {
    try {
      await self.registration.showNotification(title, options);
    } catch (e) {
      // 아주 오래된 브라우저가 확장 옵션(renotify·vibrate 등)을 거부하면 핵심 옵션만으로 한 번 더 시도
      try {
        await self.registration.showNotification(title, { body, icon: ICON_URL, badge: ICON_URL, tag: options.tag, data: options.data });
      } catch (e2) { /* 알림 표시 자체가 불가한 환경은 조용히 무시 */ }
    }
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      try {
        const u = new URL(c.url);
        if (u.origin === self.location.origin) {
          if (typeof c.navigate === 'function' && target !== '/') { try { await c.navigate(target); } catch (e) { /* 무시 */ } }
          if (typeof c.focus === 'function') return c.focus();
        }
      } catch (e) { /* 다음 창 */ }
    }
    if (self.clients.openWindow) return self.clients.openWindow(target);
    return undefined;
  })());
});
