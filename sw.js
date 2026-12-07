// 같이할일 서비스 워커: 앱 화면을 저장해 두고, 인터넷이 없어도 열리게 한다.
// 앱 파일을 고쳐서 다시 올릴 때는 아래 버전 숫자를 하나 올리세요.
const VERSION = 'gachi-v4';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'holidays.js', 'firebase-config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 우리 앱 파일: 인터넷 먼저(브라우저 캐시도 건너뛰고 항상 최신), 안 되면 저장본
  if (url.origin === location.origin) {
    e.respondWith(
      fetch(req.url, { cache: 'no-cache' }).then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html')))
    );
    return;
  }

  // 버전이 고정된 Firebase 라이브러리와 글꼴: 저장본 먼저
  if (url.hostname === 'www.gstatic.com' || url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(
      caches.match(req).then(hit => hit || fetch(req).then(res => {
        if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
        return res;
      }))
    );
  }
  // 그 밖(로그인, 데이터베이스)은 건드리지 않는다
});

// 알림 받기: GitHub Actions(scripts/send_reminders.py)가 FCM 으로 보낸 data 메시지를 화면에 띄운다
self.addEventListener('push', e => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { data: { body: e.data ? e.data.text() : '' } }; }
  const d = p.data || p.notification || p;
  e.waitUntil(self.registration.showNotification(d.title || '같이할일', {
    body: d.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    data: { url: d.url || './' }
  }));
});

// 알림을 누르면 그 날짜·목록으로 앱을 연다
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope) && 'focus' in c) {
        return c.focus().then(w => (w && 'navigate' in w) ? w.navigate(url) : w);
      }
    }
    return self.clients.openWindow(url);
  }));
});
