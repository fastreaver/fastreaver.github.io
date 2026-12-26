// 뽀뽀머니 서비스 워커: 앱 화면을 저장해 두고, 인터넷이 없어도 열리게 한다.
// 앱 파일을 고쳐서 다시 올릴 때는 아래 버전 숫자를 하나 올리세요.
// 완료각과 주소(fastreaver.github.io)를 함께 쓰므로 'gagyebu-' 로 시작하는 저장본만 다룬다.
const PREFIX = 'gagyebu-';
const VERSION = PREFIX + 'v14';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'holidays.js', 'sms.js', 'xlsx.js', 'firebase-config.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function save(req, res) {
  if (res.ok || res.type === 'opaque') { const c = await caches.open(VERSION); await c.put(req, res); }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // 우리 앱 파일: 인터넷 먼저, 안 되면 저장본. 주소 뒤의 ?join= 같은 값은 떼고 저장한다
  if (url.origin === location.origin) {
    const key = url.origin + url.pathname;
    e.respondWith((async () => {
      try {
        const res = await fetch(req.url, { cache: 'no-cache' });
        e.waitUntil(save(key, res.clone()));
        return res;
      } catch (err) {
        const c = await caches.open(VERSION);
        const hit = await c.match(key) || (req.mode === 'navigate' && await c.match('index.html'));
        if (hit) return hit;
        throw err;
      }
    })());
    return;
  }

  // 버전이 고정된 Firebase 라이브러리와 글꼴: 저장본 먼저
  if (['www.gstatic.com', 'cdn.jsdelivr.net'].includes(url.hostname)) {
    e.respondWith((async () => {
      const hit = await (await caches.open(VERSION)).match(req);
      if (hit) return hit;
      const res = await fetch(req);
      e.waitUntil(save(req, res.clone()));
      return res;
    })());
  }
  // 그 밖(로그인, 데이터베이스)은 건드리지 않는다
});
