'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 (BiseoTalk) Service Worker — v3 진짜 웹 푸시
   · 서버(VAPID + aes128gcm)가 보낸 암호문 푸시를 복호화해 알림으로 표시
   · 알림 클릭 → 이미 열린 비서톡 창이 있으면 포커스, 없으면 해당 방으로 이동
   ═══════════════════════════════════════════════════════════════════════ */

self.addEventListener('install', () => { self.skipWaiting(); });

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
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
  const options = {
    body,
    tag: String((data && data.tag) || 'biseo'),
    data: { url: String((data && data.url) || '/'), roomId: (data && data.roomId) || '' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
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
