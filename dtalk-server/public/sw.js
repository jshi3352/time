/* 동네톡 · 서비스워커 (프로토타입)
   정적 자산만 캐시하고, 네트워크를 우선으로 두어 새 배포가 바로 반영되게 합니다.
   Web Push 수신(push)과 알림 클릭(notificationclick) 핸들러를 미리 넣어 두어,
   홈서버에 Web Push(VAPID)를 붙이면 이 파일을 고치지 않고 그대로 쓸 수 있습니다. */
const CACHE = 'dongnetalk-v8';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './admin.html', './admin.css', './admin.js', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // API·WebSocket 응답은 캐시하지 않고 항상 서버에서 읽어요 (오프라인 폴백도 정적 자산만)
  if (new URL(req.url).pathname.indexOf('/api/') === 0) return;
  e.respondWith(
    fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
  );
});

/* ── Web Push 수신 ─────────────────────────────────────────
   서버(홈서버)는 아래 모양의 JSON을 보냅니다.
   { title, body, roomId, talkId, url }  — roomId/talkId/url 은 모두 선택
   예) {"title":"동네톡 · 성정동 저녁 같이 먹을 사람","body":"성정동주민: 7시에 봬요","roomId":"demo-cheonan-seobuk-1"}
   VAPID 키는 서버 .env 의 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (무료) 를 씁니다. */
self.addEventListener('push', (e) => {
  let payload = {};
  try {
    payload = e.data ? (e.data.json ? e.data.json() : JSON.parse(e.data.text())) : {};
  } catch (err) {
    payload = { body: e.data ? e.data.text() : '' };
  }
  const title = payload.title || '동네톡';
  const roomId = payload.roomId || '';
  const talkId = payload.talkId || '';
  const target = payload.url || (roomId
    ? './?room=' + encodeURIComponent(roomId)
    : talkId ? './?talk=' + encodeURIComponent(talkId) : './');
  const opts = {
    body: payload.body || '새 답장이 도착했어요',
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: payload.tag || ('dongnetalk-reply-' + (roomId || talkId || 'demo')),
    renotify: true,
    data: { roomId, talkId, url: target }
  };
  e.waitUntil(self.registration.showNotification(title, opts));
});

/* 알림 클릭 — 열려 있는 창이 있으면 그 창을 쓰고, 없으면 새로 연다 */
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const roomId = data.roomId || '';
  const talkId = data.talkId || '';
  const url = new URL(data.url || (roomId
    ? './?room=' + encodeURIComponent(roomId)
    : talkId ? './?talk=' + encodeURIComponent(talkId) : './'), self.location.href).href;

  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const sameApp = list.filter((c) => c.url.indexOf(self.registration.scope) === 0);
      const focused = sameApp.find((c) => c.focused) || sameApp[0];
      if (focused) {
        return Promise.resolve()
          .then(() => (focused.navigate ? focused.navigate(url) : null))
          .catch(() => {
            try { focused.postMessage({ type: 'dongnetalk-open-room', roomId: roomId }); } catch (err) {}
            return null;
          })
          .then(() => focused.focus().catch(() => null));
      }
      return self.clients.openWindow(url);
    })
  );
});

/* 구독이 서버 쪽에서 바뀐 경우(브라우저가 구독을 갱신) — 홈서버의 /api/push/subscribe 로 다시 등록 */
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil(
    self.registration.pushManager.subscribe(e.oldSubscription ? e.oldSubscription.options : { userVisibleOnly: true })
      .then((sub) => fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(sub.toJSON())
      }))
      .catch(() => {})
  );
});
