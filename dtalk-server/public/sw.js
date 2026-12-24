/* 동네톡 · 서비스워커
   업데이트 때마다 브라우저·Cloudflare 캐시 때문에 옛 app.js/CSS가 뜨지 않도록,
   HTML·JS·CSS 같은 정적 코드는 항상 네트워크에서 no-store 로 새로 받아요.
   캐시는 오프라인일 때만 쓰는 최소 폴백이고, 새 버전이 설치되면 이전 캐시는 즉시 삭제합니다.
   Web Push 수신(push)과 알림 클릭(notificationclick) 핸들러를 미리 넣어 두어,
   홈서버에 Web Push(VAPID)를 붙이면 이 파일을 고치지 않고 그대로 쓸 수 있습니다. */
const CACHE = 'dongnetalk-v22';
const ASSETS = ['./', './index.html', './styles.css', './qr.js', './app.js', './admin.html', './admin.css', './admin.js', './manifest.webmanifest', './icon.svg', './guidelines.html', './fonts/pretendard.css', './fonts/PretendardVariable.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(ASSETS.map((u) =>
        fetch(new Request(u, { cache: 'no-store' }))
          .then((r) => (r && r.ok ? c.put(u, r.clone()) : null))
          .catch(() => null)
      )))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'SKIP_WAITING' || (e.data && e.data.type === 'SKIP_WAITING')) self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // API·WebSocket 응답은 캐시하지 않고 항상 서버에서 읽어요 (오프라인 폴백도 정적 자산만)
  if (url.pathname.indexOf('/api/') === 0) return;
  // APK 다운로드(/download/…)는 서비스워커 캐시를 거치지 않고 서버에서 바로 받아요
  if (url.pathname.indexOf('/download/') === 0) return;

  const ext = (url.pathname.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
  const isCode = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.webmanifest' || req.mode === 'navigate';

  if (isCode) {
    // Network-Only: 캐시에서 먼저 돌려주지 않고 항상 네트워크에서 새 파일을 받아요 (HTTP 캐시도 무시)
    e.respondWith(
      fetch(req, { cache: 'no-store' }).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() =>
        // 오프라인일 때만 최소 폴백 (버전 쿼리가 붙은 요청도 이전 프리캐시에서 찾도록 ignoreSearch)
        caches.match(req, { ignoreSearch: true }).then((hit) => hit || caches.match('./index.html'))
      )
    );
    return;
  }

  // 이미지·아이콘 등: 네트워크 우선, 실패 시에만 캐시
  e.respondWith(
    fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }))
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
