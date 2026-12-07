// 설정 파일은 브라우저가 옛날 것을 붙잡고 있지 않게 매번 새로 읽는다 (오프라인이면 저장본)
const firebaseConfig = await import('./firebase-config.js?v=' + Date.now())
  .catch(() => import('./firebase-config.js'))
  .then(m => m.firebaseConfig)
  .catch(() => null);

import { holidayNames } from './holidays.js';

const FB_VER = '10.12.2';
const DEMO = !firebaseConfig || !firebaseConfig.apiKey;
const CATS = [{ k: 'w', n: '업무' }, { k: 'd', n: '마감' }, { k: 'p', n: '개인' }, { k: 'e', n: '기타' }];
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
const CHECK = '<svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3L13 4.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const catOk = c => CATS.some(x => x.k === c) ? c : 'e';
// 분류 이름: 내 할 일은 users/{uid}.cats, 팀은 teams/{id}.cats 에 저장 (없으면 기본 이름)
let myCats = {}, myColors = {};
const curTeam = () => cur !== 'me' && teams.find(x => x.id === cur);
const catNames = () => { const t = curTeam(); return (t ? t.cats : myCats) || {}; };
// 분류 색: 글자가 잘 보이는 색 12가지 중에서 고른다 (t = 칩 글자색)
const PALETTE = [
  { c: '#3fb59a', t: '#ffffff', n: '초록' }, { c: '#e5525f', t: '#ffffff', n: '빨강' }, { c: '#f2c84b', t: '#3b2f00', n: '노랑' },
  { c: '#dfe1e4', t: '#3d4146', n: '회색' }, { c: '#3b82f6', t: '#ffffff', n: '파랑' }, { c: '#8b5cf6', t: '#ffffff', n: '보라' },
  { c: '#ec4899', t: '#ffffff', n: '분홍' }, { c: '#f97316', t: '#ffffff', n: '주황' }, { c: '#15803d', t: '#ffffff', n: '진초록' },
  { c: '#38bdf8', t: '#06283d', n: '하늘' }, { c: '#a16207', t: '#ffffff', n: '갈색' }, { c: '#334155', t: '#ffffff', n: '먹색' }
];
const DEF_COLOR = { w: '#3fb59a', d: '#e5525f', p: '#f2c84b', e: '#dfe1e4' };
const catColors = () => { const t = curTeam(); return (t ? t.colors : myColors) || {}; };
const colorOf = k => { const c = catColors()[k]; return PALETTE.some(p => p.c === c) ? c : DEF_COLOR[k]; };
// 정한 색을 CSS 변수로 (정하지 않은 칸은 기본 스타일 그대로: 회색은 어두운 화면에서 어둡게)
function applyColors() {
  const st = document.documentElement.style, cc = catColors();
  for (const c of CATS) {
    const p = PALETTE.find(x => x.c === cc[c.k]);
    if (p && p.c !== DEF_COLOR[c.k]) { st.setProperty('--' + c.k, p.c); st.setProperty('--' + c.k + 't', p.t); }
    else { st.removeProperty('--' + c.k); st.removeProperty('--' + c.k + 't'); }
  }
}
const catName = k => String(catNames()[k] || CATS.find(x => x.k === k).n).slice(0, 12);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const lsGet = (k, def) => { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch { return def; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 */ } };
// 알림: 몇 분 전에 알릴지 (-1 = 알림 없음). 시간이 없는 할 일은 그날 오전 9시를 기준으로 한다.
const RMS = [{ v: -1, n: '알림 없음' }, { v: 0, n: '정시 알림' }, { v: 10, n: '10분 전' }, { v: 30, n: '30분 전' }, { v: 60, n: '1시간 전' }, { v: 1440, n: '하루 전' }];
const rmOk = v => RMS.some(x => x.v === +v) ? +v : -1;
const tmOk = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '') ? s : '';
const fireAt = o => {
  if (o.rm < 0 || o.done) return 0;
  const [h, mi] = (o.tm || '09:00').split(':').map(Number);
  const d = parse(o.d); d.setHours(h, mi, 0, 0);
  return d.getTime() - o.rm * 60000;
};
const clean = o => ({ t: String(o.t || '').slice(0, 200), d: String(o.d || ''), c: catOk(o.c), done: !!o.done, at: +o.at || 0, by: o.by || '', byName: o.byName || '', tm: tmOk(o.tm), rm: rmOk(o.rm ?? -1), fa: +o.fa || 0 });
const BELL = '<svg class="bell" viewBox="0 0 16 16" aria-label="알림 예약됨"><path d="M8 1.5a4.5 4.5 0 0 0-4.5 4.5v2.6L2.2 11h11.6l-1.3-2.4V6A4.5 4.5 0 0 0 8 1.5zM6.3 12.5a1.8 1.8 0 0 0 3.4 0z" fill="currentColor"/></svg>';

/* ───────── 저장소: 체험 모드(이 기기) ───────── */
function demoBackend() {
  const KEY = 'gachi-demo-v1';
  const st = lsGet(KEY, { todos: { me: {} }, teams: {} });
  const subs = new Set();
  const save = () => { lsSet(KEY, st); subs.forEach(f => f()); };
  const me = { uid: 'demo', name: '체험 사용자', email: '이 기기에만 저장돼요', photo: '' };
  return {
    demo: true,
    onUser(cb) { setTimeout(() => cb(me), 0); },
    async signIn() {}, async signOut() {},
    watchTeams(uid, cb) {
      const f = () => cb(Object.entries(st.teams).map(([id, t]) => ({ id, ...t })));
      subs.add(f); f(); return () => subs.delete(f);
    },
    watchTodos(key, cb) {
      const f = () => cb({ ...(st.todos[key] || {}) }, false);
      subs.add(f); f(); return () => subs.delete(f);
    },
    async putTodo(key, id, o) { (st.todos[key] ||= {})[id] = o; save(); },
    async delTodo(key, id) { if (st.todos[key]) delete st.todos[key][id]; save(); },
    async createTeam(name) { const id = 'demo' + newId(); st.teams[id] = { name, owner: 'demo', members: ['demo'], names: { demo: me.name } }; st.todos[id] = {}; save(); return id; },
    async joinTeam() { throw new Error('demo'); },
    async renameTeam(id, name) { st.teams[id].name = name; save(); },
    async leaveTeam(id) { delete st.teams[id]; delete st.todos[id]; save(); },
    async setReminder() {}, async delReminder() {},
    async enablePush() { return 'demo'; }, async dropPush() {},
    watchProfile(uid, cb) { const f = () => cb({ cats: { ...(st.cats || {}) }, colors: { ...(st.colors || {}) } }); subs.add(f); f(); return () => subs.delete(f); },
    async saveCats(key, cats, colors) { if (key === 'me') { st.cats = cats; st.colors = colors; } else { st.teams[key].cats = cats; st.teams[key].colors = colors; } save(); }
  };
}

/* ───────── 저장소: Firebase ───────── */
async function firebaseBackend() {
  const base = `https://www.gstatic.com/firebasejs/${FB_VER}/`;
  const [{ initializeApp }, A, F] = await Promise.all([
    import(base + 'firebase-app.js'), import(base + 'firebase-auth.js'), import(base + 'firebase-firestore.js')
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  let db;
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch { db = F.getFirestore(app); }
  let me = null;
  const col = key => key === 'me' ? F.collection(db, 'users', me.uid, 'todos') : F.collection(db, 'teams', key, 'todos');
  A.getRedirectResult(auth).catch(() => {});
  return {
    demo: false,
    onUser(cb) {
      A.onAuthStateChanged(auth, u => {
        me = u ? { uid: u.uid, name: u.displayName || (u.email || '').split('@')[0] || '사용자', email: u.email || '', photo: u.photoURL || '' } : null;
        cb(me);
      });
    },
    async signIn() {
      const p = new A.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      try { await A.signInWithPopup(auth, p); }
      catch (e) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) await A.signInWithRedirect(auth, p);
        else throw e;
      }
    },
    signOut() { return A.signOut(auth); },

    // 알림 예약: reminders/{목록_할일id} 에 적어 두면 GitHub Actions 가 시간이 되면 보낸다
    setReminder(key, id, o) {
      return F.setDoc(F.doc(db, 'reminders', key + '_' + id), {
        team: key === 'me' ? '' : key, owner: me.uid, todo: id, fireAt: o.fa, t: o.t, tm: o.tm, d: o.d, rm: o.rm
      });
    },
    delReminder(key, id) { return F.deleteDoc(F.doc(db, 'reminders', key + '_' + id)); },

    watchProfile(uid, cb) {
      return F.onSnapshot(F.doc(db, 'users', uid), s => { const d = s.data() || {}; cb({ cats: d.cats || {}, colors: d.colors || {} }); }, e => console.error(e));
    },
    saveCats(key, cats, colors) {
      return key === 'me' ? F.setDoc(F.doc(db, 'users', me.uid), { cats, colors }, { merge: true }) : F.updateDoc(F.doc(db, 'teams', key), { cats, colors });
    },

    // 이 기기에서 알림 받기: 권한(perm 은 미리 요청해 둔 Promise) → FCM 토큰 → pushTokens 에 저장
    async enablePush(perm) {
      if (!firebaseConfig.vapidKey) return 'nokey';
      if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
      const M = await import(base + 'firebase-messaging.js');
      if (!(await M.isSupported().catch(() => false))) return 'unsupported';
      if ((await perm) !== 'granted') return 'denied';
      const reg = await navigator.serviceWorker.register('sw.js');
      await navigator.serviceWorker.ready;
      const token = await M.getToken(M.getMessaging(app), { vapidKey: firebaseConfig.vapidKey, serviceWorkerRegistration: reg });
      if (!token) return 'fail';
      const old = lsGet('gachi-token', '');
      if (old && old !== token) await F.deleteDoc(F.doc(db, 'pushTokens', old)).catch(() => {});
      await F.setDoc(F.doc(db, 'pushTokens', token), { uid: me.uid, at: Date.now(), ua: navigator.userAgent.slice(0, 150) });
      lsSet('gachi-token', token);
      return 'on';
    },
    async dropPush() {
      const tok = lsGet('gachi-token', '');
      if (tok) await F.deleteDoc(F.doc(db, 'pushTokens', tok)).catch(() => {});
      lsSet('gachi-token', '');
    },
    watchTeams(uid, cb, err) {
      const q = F.query(F.collection(db, 'teams'), F.where('members', 'array-contains', uid));
      return F.onSnapshot(q, s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err);
    },
    watchTodos(key, cb, err) {
      return F.onSnapshot(col(key), { includeMetadataChanges: true }, s => {
        const m = {};
        s.docs.forEach(d => { m[d.id] = d.data(); });
        cb(m, s.metadata.fromCache);
      }, err);
    },
    putTodo(key, id, o) { return F.setDoc(F.doc(col(key), id), o); },
    delTodo(key, id) { return F.deleteDoc(F.doc(col(key), id)); },
    async createTeam(name) {
      const ref = F.doc(F.collection(db, 'teams'));
      await F.setDoc(ref, { name, owner: me.uid, members: [me.uid], names: { [me.uid]: me.name }, createdAt: Date.now() });
      return ref.id;
    },
    async joinTeam(id) {
      const ref = F.doc(db, 'teams', id);
      const s = await F.getDoc(ref);
      if (!s.exists()) { const e = new Error('없는 코드'); e.code = 'not-found'; throw e; }
      if ((s.data().members || []).includes(me.uid)) return s.data().name;
      await F.updateDoc(ref, { members: F.arrayUnion(me.uid), ['names.' + me.uid]: me.name });
      return s.data().name;
    },
    renameTeam(id, name) { return F.updateDoc(F.doc(db, 'teams', id), { name }); },
    async leaveTeam(id, isLast, todoIds) {
      const ref = F.doc(db, 'teams', id);
      if (isLast) {
        // 마지막 팀원이 나가면 팀과 할 일을 모두 지운다 (한 번에 최대 450개씩)
        const ids = [...todoIds];
        while (ids.length > 449) {
          const b = F.writeBatch(db);
          ids.splice(0, 449).forEach(t => b.delete(F.doc(col(id), t)));
          await b.commit();
        }
        const b = F.writeBatch(db);
        ids.forEach(t => b.delete(F.doc(col(id), t)));
        b.delete(ref);
        await b.commit();
      } else {
        await F.updateDoc(ref, { members: F.arrayRemove(me.uid), ['names.' + me.uid]: F.deleteField() });
      }
    }
  };
}

/* ───────── 화면 상태 ───────── */
let B = null, user = null;
let teams = [], cur = lsGet('gachi-cur', 'me');
let items = {}, unsubTodos = null, unsubTeams = null, unsubProfile = null, fromCache = true;
let todayS = ymd(new Date()), sel = todayS;
let view = new Date(); view.setDate(1);
let cat = 'w', editing = null, lastDel = null, toastT = 0, deferredInstall = null;
const qs = new URLSearchParams(location.search);
const pendingJoin = (qs.get('join') || '').trim();
const openAt = { l: (qs.get('l') || '').replace(/[^A-Za-z0-9_-]/g, ''), d: /^\d{4}-\d\d-\d\d$/.test(qs.get('d') || '') ? qs.get('d') : '' };

function status(cls, txt) { const s = $('st'); s.className = 'status ' + cls; s.innerHTML = '<b></b>' + esc(txt); }
function refreshStatus() {
  if (B.demo) return status('off', '체험 모드 · 이 기기에만 저장돼요');
  if (!navigator.onLine) return status('off', '오프라인 · 연결되면 자동으로 올라가요');
  if (fromCache) return status('', '동기화하는 중…');
  const t = teams.find(x => x.id === cur);
  status('ok', t ? '동기화됨 · 팀원 ' + (t.members || []).length + '명이 같이 보는 목록' : '동기화됨 · 나만 보는 목록');
}
function toast(msg, undo) {
  $('tm').textContent = msg;
  $('undo').hidden = !undo;
  $('toast').classList.toggle('plain', !undo);
  $('toast').classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('on'), 5000);
}
function fail(e) {
  console.error(e);
  const c = e && e.code || '';
  if (c.includes('permission')) toast('권한이 없어요. 팀에서 빠졌는지 확인해 주세요.');
  else if (c.includes('quota') || c.includes('resource-exhausted')) toast('무료 사용량을 넘었어요. 내일 다시 시도해 주세요.');
  else toast('저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
}

/* ───────── 목록 / 구독 ───────── */
function renderLists() {
  const btns = [{ id: 'me', name: '내 할 일' }, ...teams.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))];
  $('lists').innerHTML = btns.map(b => '<button class="lb' + (b.id === cur ? ' on' : '') + '" data-list="' + esc(b.id) + '">' + esc(b.name) + '</button>').join('') +
    '<button class="lb add" data-list="+">+ 팀</button>';
  $('teamBtn').hidden = cur === 'me';
}
function pick(id) {
  if (id !== 'me' && !teams.some(t => t.id === id)) id = 'me';
  if (id === cur && unsubTodos) return;
  cur = id; lsSet('gachi-cur', cur);
  if (unsubTodos) unsubTodos();
  items = {}; editing = null; fromCache = true; catEdit = false;
  renderLists(); render(); refreshStatus();
  unsubTodos = B.watchTodos(cur, (m, cache) => {
    const next = {};
    for (const [k, v] of Object.entries(m)) if (v && typeof v.t === 'string' && /^\d{4}-\d\d-\d\d$/.test(v.d || '')) next[k] = clean(v);
    items = next; fromCache = cache;
    if (editing && !items[editing]) editing = null;
    refreshStatus();
    if (!document.activeElement || !document.activeElement.closest('.ed')) render();
  }, e => { fail(e); status('', '목록을 불러오지 못했어요'); });
}

// 할 일 저장 + 알림 예약 맞추기. prev = 바꾸기 전 값(없으면 새 할 일)
async function put(id, o, prev) {
  o = clean(o);
  o.fa = fireAt(o);
  const key = cur;
  items[id] = o; render();
  try {
    await B.putTodo(key, id, o);
    if (o.fa > Date.now()) { if (!prev || prev.fa !== o.fa || prev.t !== o.t) await B.setReminder(key, id, o); }
    else if (prev && prev.fa) await B.delReminder(key, id);
  } catch (e) { fail(e); }
}
async function del(id) {
  const prev = items[id], key = cur;
  delete items[id]; render();
  try {
    await B.delTodo(key, id);
    if (prev && prev.fa) await B.delReminder(key, id);
  } catch (e) { fail(e); }
}

// 알림 권한 요청은 버튼을 누른 그 순간에 해야 해서, 기다리지 않고 바로 부른다
let pushState = lsGet('gachi-push', '');
function askPush(quiet) {
  if (B.demo) { if (!quiet) toast('체험 모드에서는 알림이 오지 않아요'); return; }
  if (!('Notification' in window)) { if (!quiet) toast(/iPhone|iPad/.test(navigator.userAgent) ? '아이폰은 홈 화면에 추가한 앱에서만 알림을 받을 수 있어요' : '이 브라우저는 알림을 지원하지 않아요'); return; }
  const perm = Notification.permission === 'default' ? Notification.requestPermission() : Promise.resolve(Notification.permission);
  return B.enablePush(perm).then(s => {
    pushState = s; lsSet('gachi-push', s);
    if (quiet) return s;
    if (s === 'denied') toast('알림이 막혀 있어요. 브라우저 설정에서 이 사이트 알림을 허용해 주세요.');
    else if (s === 'nokey') toast('알림 설정(웹 푸시 키)이 아직 안 되어 있어요');
    else if (s === 'unsupported') toast('이 기기·브라우저는 알림을 지원하지 않아요');
    else if (s === 'fail') toast('알림을 켜지 못했어요. 잠시 후 다시 시도해 주세요.');
    return s;
  }).catch(e => { console.error(e); if (!quiet) toast('알림을 켜지 못했어요'); });
}
const pushReady = () => pushState === 'on' && 'Notification' in window && Notification.permission === 'granted';

/* ───────── 달력 / 하루 목록 ───────── */
// 끝낸 일은 아래로, 종일 일정 먼저, 그다음 시간 순
const sorted = list => list.sort((a, b) => (a.done - b.done) || (a.tm || '').localeCompare(b.tm || '') || (a.at - b.at));
const rmSelect = (id, v) => '<select id="' + id + '" aria-label="알림">' + RMS.map(r => '<option value="' + r.v + '"' + (r.v === v ? ' selected' : '') + '>' + r.n + '</option>').join('') + '</select>';
const onDay = s => sorted(Object.entries(items).filter(([, o]) => o.d === s).map(([id, o]) => ({ id, ...o })));

function renderCal() {
  const y = view.getFullYear(), m = view.getMonth();
  $('ttl').textContent = y + '년 ' + (m + 1) + '월';
  const first = new Date(y, m, 1).getDay();
  const cells = Math.ceil((first + new Date(y, m + 1, 0).getDate()) / 7) * 7;
  const byDay = {};
  for (const o of Object.values(items)) (byDay[o.d] ||= []).push(o);
  const max = window.innerWidth < 600 ? 3 : 4;
  let h = '';
  for (let i = 0; i < cells; i++) {
    const d = new Date(y, m, 1 - first + i), s = ymd(d), list = sorted(byDay[s] || []), hol = holidayNames(d);
    const cls = ['c', d.getMonth() !== m && 'out', d.getDay() === 0 && 'sun', d.getDay() === 6 && 'sat', hol.length && 'hol', s === todayS && 'today', s === sel && 'sel'].filter(Boolean).join(' ');
    h += '<button class="' + cls + '" data-d="' + s + '" aria-label="' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일' + (hol.length ? ' ' + hol.join(', ') : '') + ', 할 일 ' + list.length + '개"><span class="n">' + d.getDate() + '</span>' +
      (hol.length ? '<span class="hname">' + hol.join('·') + '</span>' : '') +
      list.slice(0, max).map(o => '<span class="chip ' + o.c + (o.done ? ' x' : '') + '">' + (o.tm ? '<b>' + esc(o.tm) + '</b> ' : '') + esc(o.t) + '</span>').join('') +
      (list.length > max ? '<span class="more">+' + (list.length - max) + '</span>' : '') + '</button>';
  }
  $('grid').innerHTML = h;
}

function itemRow(o, overdue) {
  if (editing === o.id) {
    return '<li class="it"><form class="ed" data-ed="' + esc(o.id) + '"><input type="text" id="et" maxlength="200" value="' + esc(o.t) + '" aria-label="할 일 고치기">' +
      '<div class="opts"><input type="date" id="edt" value="' + esc(o.d) + '" aria-label="날짜"><input type="time" id="etm" value="' + esc(o.tm) + '" aria-label="시간 (비우면 종일)">' +
      rmSelect('erm', o.rm) + '<select id="ec" aria-label="분류">' +
      CATS.map(c => '<option value="' + c.k + '"' + (c.k === o.c ? ' selected' : '') + '>' + esc(catName(c.k)) + '</option>').join('') +
      '</select></div><button class="go" type="submit">저장</button></form></li>';
  }
  const meta = [o.tm && '<b>' + esc(o.tm) + '</b>', cur !== 'me' && o.byName && esc(o.byName)].filter(Boolean).join(' · ');
  const bell = o.fa > Date.now() && !o.done ? '<span class="rmd" title="' + esc(RMS.find(r => r.v === o.rm).n) + '">' + BELL + '</span>' : '';
  return '<li class="it' + (o.done ? ' done' : '') + '"><button class="ck" data-ck="' + esc(o.id) + '" aria-label="' + (o.done ? '완료 취소' : '완료') + '">' + CHECK + '</button>' +
    '<span class="dot ' + o.c + '" title="' + esc(catName(o.c)) + '"></span>' +
    '<button class="tx" data-tx="' + esc(o.id) + '"><span>' + esc(o.t) + '</span>' + (meta ? '<small>' + meta + '</small>' : '') + '</button>' + bell +
    (overdue ? '<span class="when">' + esc(o.d.slice(5).replace('-', '/')) + '</span><button class="mv" data-mv="' + esc(o.id) + '">오늘로</button>' : '') +
    '<button class="ic" data-del="' + esc(o.id) + '" aria-label="삭제">×</button></li>';
}

function renderDay() {
  const d = parse(sel);
  const hol = holidayNames(d);
  $('dh').textContent = (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + DOW[d.getDay()] + '요일' + (sel === todayS ? ' · 오늘' : '') + (hol.length ? ' · ' + hol.join(', ') : '');
  const list = onDay(sel), doneN = list.filter(o => o.done).length;
  $('ds').textContent = list.length ? '할 일 ' + list.length + '개 중 ' + doneN + '개 끝냄' : '';
  $('nd').value = sel;
  $('list').innerHTML = list.length ? list.map(o => itemRow(o, false)).join('') : '<li class="empty">이 날은 할 일이 없어요. 위에서 추가해 보세요.</li>';
  const over = Object.entries(items).filter(([, o]) => !o.done && o.d < todayS).map(([id, o]) => ({ id, ...o })).sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : a.at - b.at);
  $('over').innerHTML = over.length ? '<h3>지난 날짜의 못 끝낸 일 ' + over.length + '개</h3><ul>' + over.map(o => itemRow(o, true)).join('') + '</ul>' : '';
  const e = $('et');
  if (e && !(document.activeElement && document.activeElement.closest('.ed'))) { e.focus(); e.select(); }
}
const PEN = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.2 2.3l2.5 2.5-8 8H3.2v-2.5zM10 3.5l2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';
let catEdit = false, colorDraft = {};
const swatches = k => '<div class="sw" role="radiogroup" aria-label="' + esc(catName(k)) + ' 색">' +
  PALETTE.map(p => '<button type="button" role="radio" aria-checked="' + (colorDraft[k] === p.c) + '" aria-label="' + p.n + '" title="' + p.n + '" data-sw="' + k + '" data-c="' + p.c + '" style="background:' + p.c + '"></button>').join('') + '</div>';
function renderCats(force) {
  if (catEdit && !force) return; // 이름을 고치는 중에는 화면을 다시 그리지 않는다
  if (catEdit) {
    $('cats').innerHTML = '<form class="catform" id="catForm">' +
      CATS.map(c => '<div class="cb"><label class="ci"><span class="dot" data-dot="' + c.k + '" style="background:' + colorDraft[c.k] + '"></span><input type="text" maxlength="12" data-cat="' + c.k + '" value="' + esc(catName(c.k)) + '" aria-label="' + c.n + ' 분류 이름"></label>' + swatches(c.k) + '</div>').join('') +
      '<p class="cnote">' + (cur === 'me' ? '내 할 일에서만 바뀌어요.' : '이 팀의 팀원 모두에게 바뀌어요.') + ' 이름을 비워 두면 기본 이름으로 돌아가요.</p>' +
      '<div class="line"><button class="go" type="submit">저장</button><button class="ghost" type="button" id="catCancel">취소</button></div></form>';
    return;
  }
  $('cats').innerHTML = CATS.map(c => '<label><input type="radio" name="cat" value="' + c.k + '"' + (c.k === cat ? ' checked' : '') + '><span class="dot ' + c.k + '"></span>' + esc(catName(c.k)) + '</label>').join('') +
    '<button type="button" class="pen" id="catEditBtn" aria-label="분류 이름·색 바꾸기" title="분류 이름·색 바꾸기">' + PEN + '</button>';
}
function render() { applyColors(); renderCal(); renderDay(); renderCats(); }

/* ───────── 팀 시트 ───────── */
const inviteLink = id => location.origin + location.pathname + '?join=' + encodeURIComponent(id);
function openTeam(mode) {
  $('teamErr').textContent = '';
  const t = mode === 'cur' ? teams.find(x => x.id === cur) : null;
  $('teamCur').hidden = !t; $('teamNew').hidden = !!t;
  if (t) {
    $('tcName').textContent = t.name;
    $('tcLink').textContent = B.demo ? '체험 모드에서는 초대할 수 없어요' : inviteLink(t.id);
    $('tcCopy').hidden = B.demo;
    $('tcCopy').textContent = navigator.share ? '공유' : '복사';
    $('tcNew').value = t.name;
    const names = t.names || {};
    $('tcMembers').innerHTML = (t.members || []).map(u => '<div>' + esc(names[u] || '이름 없음') + (u === user.uid ? ' <span>(나)</span>' : '') + (u === t.owner ? ' <span>· 만든 사람</span>' : '') + '</div>').join('');
    $('tcLeave').textContent = (t.members || []).length <= 1 ? '팀 지우기 (할 일도 모두 지워져요)' : '이 팀에서 나가기';
  }
  $('tnCode').disabled = B.demo;
  $('tnCode').placeholder = B.demo ? '체험 모드에서는 쓸 수 없어요' : '초대 코드 또는 링크';
  $('teamDlg').showModal();
}
async function doJoin(raw) {
  const m = String(raw).match(/join=([A-Za-z0-9_-]+)/);
  const id = (m ? m[1] : raw).trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw Object.assign(new Error('bad'), { code: 'bad-code' });
  const name = await B.joinTeam(id);
  toast('"' + name + '" 팀에 들어왔어요');
  setTimeout(() => pick(id), 300);
}
function joinErr(e) {
  return e.code === 'bad-code' || e.code === 'not-found' ? '초대 코드를 찾을 수 없어요. 링크 전체를 다시 붙여 넣어 보세요.' : '들어가지 못했어요. 잠시 후 다시 시도해 주세요.';
}

/* ───────── 이벤트 ───────── */
function bind() {
  $('login').onclick = async () => {
    $('loginErr').textContent = '';
    try { await B.signIn(); }
    catch (e) { if (e.code !== 'auth/popup-closed-by-user') $('loginErr').textContent = '로그인하지 못했어요 (' + (e.code || e.message) + ')'; }
  };
  $('lists').addEventListener('click', e => {
    const b = e.target.closest('[data-list]'); if (!b) return;
    if (b.dataset.list === '+') openTeam('new'); else pick(b.dataset.list);
  });
  $('grid').addEventListener('click', e => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    sel = b.dataset.d; editing = null;
    const d = parse(sel);
    if (d.getMonth() !== view.getMonth() || d.getFullYear() !== view.getFullYear()) view = new Date(d.getFullYear(), d.getMonth(), 1);
    render();
    if (window.innerWidth < 900) $('day').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('prev').onclick = () => { view = new Date(view.getFullYear(), view.getMonth() - 1, 1); renderCal(); };
  $('next').onclick = () => { view = new Date(view.getFullYear(), view.getMonth() + 1, 1); renderCal(); };
  $('today').onclick = () => { todayS = ymd(new Date()); sel = todayS; view = new Date(); view.setDate(1); editing = null; render(); };
  $('teamBtn').onclick = () => openTeam('cur');
  $('cats').addEventListener('change', e => { if (e.target.name === 'cat') cat = e.target.value; });
  $('cats').addEventListener('click', e => {
    const sw = e.target.closest('[data-sw]');
    if (e.target.closest('#catEditBtn')) {
      colorDraft = Object.fromEntries(CATS.map(c => [c.k, colorOf(c.k)]));
      catEdit = true; renderCats(true);
      const i = $('cats').querySelector('input'); if (i) { i.focus(); i.select(); }
    } else if (sw) {
      // 색 고르기: 저장 전까지는 편집 화면의 점만 바뀐다
      colorDraft[sw.dataset.sw] = sw.dataset.c;
      $('cats').querySelector('[data-dot="' + sw.dataset.sw + '"]').style.background = sw.dataset.c;
      for (const b of sw.parentElement.children) b.setAttribute('aria-checked', String(b === sw));
    } else if (e.target.closest('#catCancel')) { catEdit = false; renderCats(true); }
  });
  $('cats').addEventListener('submit', async e => {
    e.preventDefault();
    const cats = {};
    for (const i of $('cats').querySelectorAll('input[data-cat]')) {
      const v = i.value.trim().slice(0, 12);
      if (v && v !== CATS.find(c => c.k === i.dataset.cat).n) cats[i.dataset.cat] = v;
    }
    const colors = {};
    for (const c of CATS) if (colorDraft[c.k] && colorDraft[c.k] !== DEF_COLOR[c.k]) colors[c.k] = colorDraft[c.k];
    const key = cur;
    catEdit = false;
    if (key === 'me') { myCats = cats; myColors = colors; } else { const t = teams.find(x => x.id === key); if (t) { t.cats = cats; t.colors = colors; } }
    render();
    try { await B.saveCats(key, cats, colors); toast('분류 이름과 색을 저장했어요'); } catch (err) { fail(err); }
  });
  $('add').addEventListener('submit', e => {
    e.preventDefault();
    const t = $('nt').value.trim(); if (!t) return;
    const rm = rmOk($('nrm').value);
    if (rm >= 0 && !pushReady()) askPush();
    const o = { t: t.slice(0, 200), d: $('nd').value || sel, tm: tmOk($('ntm').value), rm, c: cat, done: false, at: Date.now() };
    if (cur !== 'me') { o.by = user.uid; o.byName = user.name; }
    if (rm >= 0 && fireAt(clean(o)) <= Date.now()) toast('알림 시간이 이미 지나서 알림은 오지 않아요');
    put(newId(), o, null);
    $('nt').value = ''; $('ntm').value = ''; $('nrm').value = '-1'; $('nt').focus();
  });
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-ck],[data-tx],[data-del],[data-mv]'); if (!t) return;
    const id = t.dataset.ck || t.dataset.tx || t.dataset.del || t.dataset.mv, o = items[id]; if (!o) return;
    if (t.dataset.ck) put(id, { ...o, done: !o.done }, o);
    else if (t.dataset.tx) { editing = id; renderDay(); }
    else if (t.dataset.mv) put(id, { ...o, d: todayS }, o);
    else { lastDel = { key: cur, id, o }; del(id); toast('"' + (o.t.length > 14 ? o.t.slice(0, 14) + '…' : o.t) + '" 삭제함', true); }
  });
  document.addEventListener('submit', e => {
    const f = e.target.closest('[data-ed]'); if (!f) return;
    e.preventDefault();
    const id = f.dataset.ed, o = items[id]; editing = null;
    if (!o) return renderDay();
    const t = $('et').value.trim(), d = $('edt').value || o.d, c = catOk($('ec').value), tm = tmOk($('etm').value), rm = rmOk($('erm').value);
    if (!t) { lastDel = { key: cur, id, o }; del(id); toast('삭제함', true); return; }
    if (rm >= 0 && rm !== o.rm && !pushReady()) askPush();
    if (t !== o.t || d !== o.d || c !== o.c || tm !== o.tm || rm !== o.rm) put(id, { ...o, t: t.slice(0, 200), d, c, tm, rm }, o); else renderDay();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && editing) { editing = null; renderDay(); } });
  $('undo').onclick = () => {
    if (lastDel && lastDel.key === cur) put(lastDel.id, lastDel.o, null);
    lastDel = null; $('toast').classList.remove('on');
  };

  // 팀 시트
  $('teamClose').onclick = () => $('teamDlg').close();
  $('tnCreate').addEventListener('submit', async e => {
    e.preventDefault();
    const n = $('tnName').value.trim(); if (!n) return;
    try { const id = await B.createTeam(n.slice(0, 30)); $('tnName').value = ''; $('teamDlg').close(); toast('"' + n + '" 팀을 만들었어요. 팀 설정에서 초대 링크를 보내세요.'); setTimeout(() => pick(id), 300); }
    catch (err) { console.error(err); $('teamErr').textContent = '팀을 만들지 못했어요.'; }
  });
  $('tnJoin').addEventListener('submit', async e => {
    e.preventDefault();
    try { await doJoin($('tnCode').value); $('tnCode').value = ''; $('teamDlg').close(); }
    catch (err) { console.error(err); $('teamErr').textContent = joinErr(err); }
  });
  $('tcCopy').onclick = async () => {
    const link = $('tcLink').textContent, t = teams.find(x => x.id === cur);
    try {
      if (navigator.share) await navigator.share({ title: '같이할일 초대', text: '"' + (t ? t.name : '') + '" 팀 할 일 목록에 초대합니다.', url: link });
      else { await navigator.clipboard.writeText(link); toast('초대 링크를 복사했어요'); }
    } catch { /* 취소 */ }
  };
  $('tcRename').addEventListener('submit', async e => {
    e.preventDefault();
    const n = $('tcNew').value.trim(); if (!n) return;
    try { await B.renameTeam(cur, n.slice(0, 30)); $('tcName').textContent = n; toast('팀 이름을 바꿨어요'); }
    catch (err) { console.error(err); $('teamErr').textContent = '이름을 바꾸지 못했어요.'; }
  });
  $('tcLeave').onclick = async () => {
    const t = teams.find(x => x.id === cur); if (!t) return;
    const last = (t.members || []).length <= 1;
    if (!confirm(last ? '"' + t.name + '" 팀과 할 일을 모두 지울까요? 되돌릴 수 없어요.' : '"' + t.name + '" 팀에서 나갈까요? 다시 들어오려면 초대 링크가 필요해요.')) return;
    try { await B.leaveTeam(t.id, last, Object.keys(items)); $('teamDlg').close(); pick('me'); toast(last ? '팀을 지웠어요' : '팀에서 나왔어요'); }
    catch (err) { console.error(err); $('teamErr').textContent = '처리하지 못했어요. 잠시 후 다시 시도해 주세요.'; }
  };

  // 내 계정
  const showPush = () => {
    const on = pushReady();
    $('pushTxt').textContent = B.demo ? '체험 모드에서는 알림이 오지 않아요.'
      : on ? '이 기기에서 알림을 받아요. 앱을 닫아도 와요 (몇 분 늦을 수 있어요).'
      : '이 기기에서는 아직 알림을 받지 않아요.';
    $('pushOn').hidden = on || B.demo;
    $('pushTest').hidden = !on;
  };
  $('meBtn').onclick = () => { $('meName').textContent = user.name; $('meMail').textContent = user.email; $('installBox').hidden = !deferredInstall; showPush(); $('meDlg').showModal(); };
  $('meClose').onclick = () => $('meDlg').close();
  $('pushOn').onclick = async () => { const s = await askPush(); if (s === 'on') toast('알림을 켰어요'); showPush(); };
  $('pushTest').onclick = async () => {
    try {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification('같이할일', { body: '알림이 이렇게 보여요', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' });
    } catch (e) { console.error(e); toast('시험 알림을 띄우지 못했어요'); }
  };
  $('logout').onclick = async () => { $('meDlg').close(); await B.dropPush(); pushState = ''; lsSet('gachi-push', ''); await B.signOut(); };
  $('installBtn').onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('meDlg').close(); };
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; });

  window.addEventListener('online', refreshStatus);
  window.addEventListener('offline', refreshStatus);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ymd(new Date()) !== todayS) { todayS = ymd(new Date()); render(); } });
  let narrow = window.innerWidth < 600;
  const ro = new ResizeObserver(() => { if ((window.innerWidth < 600) !== narrow) { narrow = !narrow; renderCal(); } });
  ro.observe(document.body);
}

/* ───────── 로그인 상태 ───────── */
function onUser(u) {
  user = u;
  if (unsubTodos) { unsubTodos(); unsubTodos = null; }
  if (unsubTeams) { unsubTeams(); unsubTeams = null; }
  if (unsubProfile) { unsubProfile(); unsubProfile = null; }
  myCats = {}; myColors = {};
  if (u) unsubProfile = B.watchProfile(u.uid, p => { myCats = p.cats; myColors = p.colors; if (cur === 'me' && !document.activeElement?.closest('.ed')) render(); });
  $('gate').hidden = !!u; $('app').hidden = !u;
  if (!u) { teams = []; items = {}; return; }
  $('meBtn').innerHTML = u.photo ? '<img alt="" referrerpolicy="no-referrer" src="' + esc(u.photo) + '">' : esc(u.name.slice(0, 1));
  let first = true;
  unsubTeams = B.watchTeams(u.uid, list => {
    teams = list;
    if (first) {
      first = false;
      // 알림을 눌러 열었으면 그 목록·날짜로
      if (openAt.l) cur = openAt.l;
      if (openAt.d) { sel = openAt.d; const d = parse(sel); view = new Date(d.getFullYear(), d.getMonth(), 1); }
      if (openAt.l || openAt.d) history.replaceState(null, '', location.pathname);
      pick(cur);
      // 이미 알림을 허용한 기기면 토큰을 조용히 새로 고친다
      if (!B.demo && 'Notification' in window && Notification.permission === 'granted') askPush(true);
      if (pendingJoin && !B.demo) {
        history.replaceState(null, '', location.pathname);
        doJoin(pendingJoin).catch(e => { console.error(e); toast(joinErr(e)); });
      }
    } else if (cur !== 'me' && !teams.some(t => t.id === cur)) { pick('me'); toast('그 팀 목록에서 빠졌어요'); }
    else { renderLists(); refreshStatus(); if (cur !== 'me' && !document.activeElement?.closest('.ed')) render(); }
  }, e => { console.error(e); if (first) { first = false; pick('me'); } });
}

async function start() {
  // 팀 설정 버튼은 HTML 대신 여기서 만든다 (nav 맨 앞)
  const tb = document.createElement('button');
  tb.id = 'teamBtn'; tb.textContent = '팀 설정'; tb.hidden = true;
  document.querySelector('.nav').prepend(tb);
  renderCats();
  try { B = DEMO ? demoBackend() : await firebaseBackend(); }
  catch (e) {
    console.error(e);
    $('gate').hidden = false;
    $('login').disabled = true;
    $('loginErr').textContent = '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 열어 주세요.';
    return;
  }
  bind();
  B.onUser(onUser);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}
start();
