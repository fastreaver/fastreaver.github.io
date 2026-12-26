// 설정 파일은 브라우저가 옛날 것을 붙잡고 있지 않게 매번 새로 읽는다 (오프라인이면 저장본)
const firebaseConfig = await import('./firebase-config.js?v=' + Date.now())
  .catch(() => import('./firebase-config.js'))
  .then(m => m.firebaseConfig)
  .catch(() => null);

import { holidayNames } from './holidays.js';
import { parseSms, guessCat } from './sms.js';
import { makeXlsx, ledgerBook } from './xlsx.js';

const FB_VER = '10.12.2';
const qs = new URLSearchParams(location.search);
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
// 체험 모드: 설정이 없거나, 내 컴퓨터에서 ?demo 로 열었을 때. 서버에 아무것도 보내지 않는다.
const DEMO = !firebaseConfig?.apiKey || (LOCAL && qs.has('demo'));

const MAX_AMT = 9999999999;
const DEF_CATS = {
  out: ['식비', '카페/간식', '생활용품', '교통', '주거/통신', '의료/건강', '쇼핑', '문화/여가', '경조사', '기타'],
  in: ['급여', '부수입', '용돈', '이자/배당', '기타수입'],
  pay: ['체크카드', '신용카드', '현금', '계좌이체']
};
const KIND = { out: '지출', in: '수입' }, CLS = { out: 'expense', in: 'income' };

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const fmt = n => n.toLocaleString('ko-KR');
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const lsGet = (k, def) => { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch { return def; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 */ } };
const isDate = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || ''); return !!m && ymd(new Date(+m[1], m[2] - 1, +m[3])) === s; };
const valid = o => o && (o.k === 'out' || o.k === 'in') && Number.isInteger(o.a) && o.a > 0 && o.a <= MAX_AMT && isDate(o.d);
const cut = (s, n) => String(s ?? '').trim().slice(0, n);
const clean = o => ({
  k: o.k, a: o.a, d: o.d, c: cut(o.c, 20), t: cut(o.t, 100) || cut(o.c, 20) || '내역', p: cut(o.p, 20), m: cut(o.m, 200),
  g: cut(o.g, 40), gi: Math.trunc(+o.gi) || 0, gn: Math.trunc(+o.gn) || 0, at: +o.at || 0, by: o.by || '', byName: cut(o.byName, 50)
});

/* ───────── 저장소: 체험 모드(이 기기) ───────── */
function demoBackend() {
  const KEY = 'gagyebu-demo-v2';
  const st = lsGet(KEY, { entries: { me: {} }, books: {}, cats: null });
  const subs = new Set();
  const save = () => { lsSet(KEY, st); subs.forEach(f => f()); };
  const sub = f => { subs.add(f); f(); return () => subs.delete(f); };
  const me = { uid: 'demo', name: '체험 사용자', email: '이 기기에만 저장돼요' };
  return {
    demo: true,
    onUser(cb) { setTimeout(() => cb(me), 0); },
    async signIn() {}, async signOut() {},
    watchBooks(uid, cb) { return sub(() => cb(Object.entries(st.books).map(([id, b]) => ({ id, ...b })))); },
    watchEntries(key, from, to, cb) { return sub(() => cb(Object.fromEntries(Object.entries(st.entries[key] || {}).filter(([, o]) => o.d >= from && o.d <= to)), false)); },
    async putMany(key, m) { Object.assign(st.entries[key] ||= {}, m); save(); },
    async delMany(key, ids) { for (const id of ids) delete st.entries[key]?.[id]; save(); },
    async all(key) { return { ...(st.entries[key] || {}) }; },
    async groupIds(key, g) { return Object.entries(st.entries[key] || {}).filter(([, o]) => o.g === g).map(([id]) => id); },
    watchMyCats(uid, cb) { return sub(() => cb(st.cats)); },
    async saveCats(key, cats) { if (key === 'me') st.cats = cats; else st.books[key].cats = cats; save(); },
    async createBook(name) { const id = 'demo' + newId(); st.books[id] = { name, owner: 'demo', members: ['demo'], names: { demo: me.name }, createdAt: Date.now() }; save(); return id; },
    async joinBook() { throw Object.assign(new Error('demo'), { code: 'demo' }); },
    async renameBook(id, name) { st.books[id].name = name; save(); },
    async leaveBook(id) { delete st.books[id]; delete st.entries[id]; save(); }
  };
}

/* ───────── 저장소: Firebase (완료각과 같은 프로젝트, 다른 컬렉션) ─────────
   내 가계부: ledgerUsers/{uid}/entries   함께 쓰는 가계부: books/{id}/entries */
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
  const root = key => key === 'me' ? F.doc(db, 'ledgerUsers', me.uid) : F.doc(db, 'books', key);
  const col = key => F.collection(root(key), 'entries');
  // 한 번에 400건씩 나눠 쓴다
  async function batched(list, fn) {
    const jobs = [];
    for (let i = 0; i < list.length; i += 400) {
      const b = F.writeBatch(db);
      list.slice(i, i + 400).forEach(x => fn(b, x));
      jobs.push(b.commit());
    }
    await Promise.all(jobs);
  }
  const delMany = (key, ids) => { const c = col(key); return batched(ids, (b, id) => b.delete(F.doc(c, id))); };
  const all = async key => Object.fromEntries((await F.getDocsFromServer(col(key))).docs.map(d => [d.id, d.data()]));
  A.getRedirectResult(auth).catch(() => {});
  return {
    demo: false,
    onUser(cb) {
      A.onAuthStateChanged(auth, u => {
        me = u ? { uid: u.uid, name: (u.displayName || (u.email || '').split('@')[0] || '사용자').slice(0, 50), email: u.email || '' } : null;
        cb(me);
      });
    },
    async signIn() {
      const p = new A.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      try { await A.signInWithPopup(auth, p); }
      catch (e) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) await A.signInWithRedirect(auth, p);
        else throw e;
      }
    },
    signOut() { return A.signOut(auth); },
    watchBooks(uid, cb, err) {
      return F.onSnapshot(F.query(F.collection(db, 'books'), F.where('members', 'array-contains', uid)), s => cb(s.docs.map(d => ({ id: d.id, ...d.data() }))), err);
    },
    // 고른 한 해만 읽는다 (내역이 쌓여도 무료 사용량을 적게 쓰도록)
    watchEntries(key, from, to, cb, err) {
      return F.onSnapshot(F.query(col(key), F.where('d', '>=', from), F.where('d', '<=', to)), { includeMetadataChanges: true },
        s => cb(Object.fromEntries(s.docs.map(d => [d.id, d.data()])), s.metadata.fromCache), err);
    },
    putMany(key, m) { const c = col(key); return batched(Object.entries(m), (b, [id, o]) => b.set(F.doc(c, id), o)); },
    delMany, all,
    async groupIds(key, g) { return (await F.getDocs(F.query(col(key), F.where('g', '==', g)))).docs.map(d => d.id); },
    watchMyCats(uid, cb, err) { return F.onSnapshot(root('me'), s => cb(s.data()?.cats || null), err); },
    saveCats(key, cats) { return key === 'me' ? F.setDoc(root(key), { cats }) : F.updateDoc(root(key), { cats }); },
    async createBook(name) {
      const ref = F.doc(F.collection(db, 'books'));
      await F.setDoc(ref, { name, owner: me.uid, members: [me.uid], names: { [me.uid]: me.name }, createdAt: Date.now() });
      return ref.id;
    },
    async joinBook(id) {
      const ref = root(id), s = await F.getDoc(ref);
      if (!s.exists()) throw Object.assign(new Error('없는 코드'), { code: 'not-found' });
      if (!s.data().members.includes(me.uid)) await F.updateDoc(ref, { members: F.arrayUnion(me.uid), ['names.' + me.uid]: me.name });
      return s.data().name;
    },
    renameBook(id, name) { return F.updateDoc(root(id), { name }); },
    async leaveBook(id, isLast) {
      if (!isLast) return F.updateDoc(root(id), { members: F.arrayRemove(me.uid), ['names.' + me.uid]: F.deleteField() });
      // 마지막 사람이 나가면 내역을 모두 지운 뒤 가계부를 지운다
      await delMany(id, Object.keys(await all(id)));
      await F.deleteDoc(root(id));
    }
  };
}

/* ───────── 화면 상태 ───────── */
let B = null, user = null, books = [], myCats = null;
let cur = lsGet('gagyebu-cur', 'me');
let entries = {}, fromCache = true, loadErr = false;
let unsubE = null, unsubB = null, unsubC = null, watching = '';
let lastDec = [], unsubP = null, watchingP = ''; // 1월 그래프에서 견줄 작년 12월 내역
let todayS = ymd(new Date()), year = +todayS.slice(0, 4), month = +todayS.slice(5, 7);
let tab = 'input', stat = 'month', day = ''; // stat: 통계 종류(month/year), day: 달력에서 고른 날(빈 값이면 한 달 전체)
let kind = 'out', editing = null, toastT = 0, deferredInstall = null;
const pendingJoin = (qs.get('join') || '').trim();

const curBook = () => books.find(b => b.id === cur);
const ym = () => year + '-' + pad(month);
function names(k) {
  const saved = (cur === 'me' ? myCats : curBook()?.cats)?.[k];
  const list = Array.isArray(saved) ? saved.filter(s => typeof s === 'string' && s) : [];
  return list.length ? list : DEF_CATS[k].slice();
}
const monthList = () => Object.entries(entries).filter(([, o]) => o.d.startsWith(ym())).map(([id, o]) => ({ id, ...o })).sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : b.at - a.at);
const total = (list, k) => list.reduce((s, o) => s + (o.k === k ? o.a : 0), 0);

function refreshStatus() {
  const b = curBook();
  $('st').classList.toggle('ok', !B.demo && !loadErr && navigator.onLine && !fromCache);
  $('st').textContent = B.demo ? '체험 모드 · 이 기기에만 저장돼요'
    : loadErr ? '내역을 불러오지 못했어요. 새로고침해 주세요.'
    : !navigator.onLine ? '오프라인 · 연결되면 자동으로 올라가요'
    : fromCache ? '동기화하는 중…'
    : b ? '동기화됨 · ' + b.members.length + '명이 함께 쓰는 가계부' : '동기화됨 · 나만 보는 가계부';
}
function toast(msg) {
  $('toast').textContent = msg; $('toast').classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('show'), 3000);
}
function fail(e) {
  console.error(e);
  const c = e?.code || '';
  toast(c.includes('permission') ? '권한이 없어요. 함께 쓰는 가계부에서 빠졌는지 확인해 주세요.'
    : c.includes('exhausted') ? '오늘 무료 사용량을 넘었어요. 내일 다시 시도해 주세요.'
    : '처리하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.');
}
function closeModal() { $('modalBackdrop').classList.remove('show'); }
function openModal(title, desc, buttons, isRow) {
  $('modalTitle').textContent = title; $('modalDesc').textContent = desc;
  const box = $('modalActions');
  box.className = 'modal-actions' + (isRow ? ' row' : ''); box.innerHTML = '';
  for (const [label, cls, fn] of buttons) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'modal-btn ' + cls; b.textContent = label;
    b.onclick = () => { closeModal(); if (fn) fn(); };
    box.append(b);
  }
  $('modalBackdrop').classList.add('show');
  box.querySelector('.cancel').focus();
}

/* ───────── 구독 ───────── */
function watch() {
  const key = cur + '/' + year;
  if (watching === key) return;
  watching = key;
  if (unsubE) unsubE();
  stopLastDec();
  entries = {}; fromCache = true; loadErr = false;
  unsubE =B.watchEntries(cur, year + '-01-01', year + '-12-31', (m, cache) => {
    if (watching !== key) return;
    entries = Object.fromEntries(Object.entries(m).filter(([, o]) => valid(o)).map(([id, o]) => [id, clean(o)]));
    fromCache = cache;
    if (!cache || Object.keys(entries).length) countUse();
    if (editing && !entries[editing.id]) stopEdit();
    render();
  }, e => { console.error(e); loadErr = true; watching = ''; refreshStatus(); });
}
function stopLastDec() {
  if (unsubP) unsubP();
  unsubP = null; watchingP = ''; lastDec = [];
}
// 1월 그래프를 열 때만 작년 12월 한 달을 더 읽는다. 못 읽어도 비교만 빠지고 나머지는 그대로 쓴다
function watchLastDec() {
  const key = cur + '/' + year, pre = year - 1 + '-12-';
  if (watchingP === key) return;
  stopLastDec();
  watchingP = key;
  unsubP = B.watchEntries(cur, pre + '01', pre + '31', m => {
    if (watchingP !== key) return;
    const had = lastDec.length;
    lastDec = Object.values(m).filter(valid).map(clean);
    if ((had || lastDec.length) && tab === 'stats' && stat === 'graph' && month === 1) renderLine(monthList());
  }, e => console.error(e));
}
function pick(id) {
  if (id !== 'me' && !books.some(b => b.id === id)) id = 'me';
  cur = id; lsSet('gagyebu-cur', cur);
  $('bookErr').textContent = '';
  resetFilter(); stopEdit(); watch(); render();
  if (id !== 'me') $('bcName').value = curBook().name;
}
function go(y, m) {
  year = y; month = m; day = '';
  watch(); render(); scrollPill();
}
function scrollPill() {
  const w = $('monthPills'), p = w.children[month - 1];
  if (p) w.scrollTo({ left: p.offsetLeft - w.offsetLeft - (w.clientWidth - p.offsetWidth) / 2, behavior: 'smooth' });
}

/* ───────── 자주 쓰는 순서 ───────── */
// 올해와 작년에 쓴 횟수를 이 기기에 적어 두고 많이 쓴 이름부터 보여 준다 (1월에도 순서가 이어지게). 할부는 한 번으로 센다
let useCount = lsGet('gagyebu-use', {});
function countUse() {
  const y = +todayS.slice(0, 4); if (year !== y && year !== y - 1) return;
  const n = { out: {}, in: {}, payout: {}, payin: {} }, add = (o, k) => { o[k] = (o[k] || 0) + 1; };
  for (const o of Object.values(entries)) if (o.gi <= 1) { add(n[o.k], o.c); add(n['pay' + o.k], o.p); }
  const old = useCount[cur] || {};
  useCount[cur] = { [y]: old[y], [y - 1]: old[y - 1], [year]: n };
  lsSet('gagyebu-use', useCount);
}
function ranked(k, forKind = kind) {
  const key = k === 'pay' ? 'pay' + forKind : k, ys = Object.values(useCount[cur] || {}), n = s => ys.reduce((a, u) => a + (u?.[key]?.[s] || 0), 0);
  if (isHand(k)) return names(k);
  return names(k).sort((a, b) => n(b) - n(a)); // 횟수가 같으면 설정에 있는 순서 그대로
}

// 순서를 직접 정할지는 이 기기에 적어 둔다. 정한 순서 자체는 이름 목록과 함께 서버에 저장된다
let handMode = lsGet('gagyebu-hand', {}), dragging = false;
const isHand = k => !!handMode[cur]?.[k];
function setHand(k, on) {
  if (isHand(k) === on) return;
  (handMode[cur] ||= {})[k] = on; lsSet('gagyebu-hand', handMode);
  payAuto = catAuto = true;
  // 결제수단 순서를 손댄 적이 없으면, 늘 먼저 고르던 신용카드를 맨 위에 두고 시작한다
  const list = names(k);
  if (on && k === 'pay' && list.join() === DEF_CATS.pay.join()) saveNames(k, ['신용카드', ...list.filter(n => n !== '신용카드')]); else render();
  toast(on ? '맨 위에 있는 항목이 먼저 선택돼요.' : '많이 쓴 순서로 보여 드려요.');
}
function dragRow(e) {
  const grip = e.target.closest('.tag-grip'); if (!grip || e.button) return;
  e.preventDefault();
  const row = grip.closest('.tag-chip'), box = row.parentElement, k = row.querySelector('[data-tk]').dataset.tk, key = cur, before = names(k).join('\n');
  dragging = true; row.classList.add('drag');
  const move = ev => {
    const y = ev.clientY, mid = r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; };
    // 잡은 줄은 그대로 두고 옆줄을 옮긴다 (잡은 줄을 옮기면 손가락을 놓친 것으로 처리된다)
    while (row.previousElementSibling && y < mid(row.previousElementSibling)) row.after(row.previousElementSibling);
    while (row.nextElementSibling && y > mid(row.nextElementSibling)) row.before(row.nextElementSibling);
    if (y < 80) scrollBy(0, -12); else if (y > innerHeight - 120) scrollBy(0, 12);
  };
  const on = [['pointermove', move], ['pointerup', end], ['pointercancel', end]];
  function end(ev) {
    for (const [t, f] of on) document.removeEventListener(t, f);
    dragging = false; row.classList.remove('drag');
    const list = [...box.children].map(r => r.dataset.name);
    // 끄는 사이에 다른 기기에서 목록이 바뀌었으면 덮어쓰지 않는다
    if (ev.type === 'pointerup' && cur === key && names(k).join('\n') === before && list.join('\n') !== before) saveNames(k, list); else render();
  }
  for (const [t, f] of on) document.addEventListener(t, f);
}

/* ───────── 저장 ───────── */
// 화면은 바로 바꾸고, 서버 응답은 기다리지 않는다 (오프라인에서도 쓰도록)
function putMany(m) {
  for (const [id, o] of Object.entries(m)) { m[id] = clean(o); if (o.d.startsWith(year + '-')) entries[id] = m[id]; else delete entries[id]; }
  B.putMany(cur, m).catch(fail);
}
function delMany(ids) {
  for (const id of ids) delete entries[id];
  if (editing && ids.includes(editing.id)) stopEdit();
  B.delMany(cur, ids).catch(fail);
  render();
}
async function askDelete(id) {
  const o = entries[id], key = cur; if (!o) return;
  let ids = [];
  // 할부는 다른 해의 회차까지 찾아야 해서 저장소에 물어본다
  if (o.g) { try { ids = await B.groupIds(key, o.g); } catch (e) { return fail(e); } }
  if (cur !== key) return;
  if (ids.length > 1) {
    openModal('할부 내역 삭제', "'" + o.t + "' 항목은 총 " + ids.length + '건으로 연결된 할부 내역입니다. 어떻게 삭제할까요?', [
      ['이 회차만 삭제', 'danger-soft', () => { delMany([id]); toast('선택한 할부 회차를 삭제했습니다.'); }],
      ['할부 전체 삭제 (' + ids.length + '건)', 'danger', () => { delMany(ids); toast('할부 전체(' + ids.length + '건)를 삭제했습니다.'); }],
      ['취소', 'cancel']
    ]);
  } else {
    openModal('내역 삭제', "'" + o.t + "' (" + fmt(o.a) + '원) 내역을 삭제할까요?', [
      ['취소', 'cancel'], ['삭제', 'danger', () => { delMany([id]); toast('내역을 삭제했습니다.'); }]
    ], true);
  }
}

/* ───────── 그리기 ───────── */
// 금액이 길면 글씨를 줄여 한 줄에 맞춘다
const lenOf = (i, o) => { const n = Math.max(...[i, o, i - o].map(v => fmt(v).length)); return n > 11 ? 'xl' : n > 9 ? 'l' : ''; };
function render() {
  const sel = $('selBook');
  sel.hidden = !books.length;
  sel.innerHTML = [{ id: 'me', name: '내 가계부' }, ...books.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))].map(b => '<option value="' + esc(b.id) + '">' + esc(b.name) + '</option>').join('');
  sel.value = cur;
  const now = +todayS.slice(0, 4), from = Math.min(now - 5, year), to = Math.max(now + 5, year);
  $('selYear').innerHTML = Array.from({ length: to - from + 1 }, (_, i) => '<option value="' + (from + i) + '">' + (from + i) + '년</option>').join('');
  $('selYear').value = year;
  const isYear = tab === 'stats' && stat === 'year';
  [...$('monthPills').children].forEach((p, i) => { p.classList.toggle('active', !isYear && i + 1 === month); p.setAttribute('aria-pressed', !isYear && i + 1 === month); });
  // 통계 종류를 바꿔도 버튼 자리가 움직이지 않게, 연간 합계도 월 합계와 같은 자리에 같은 크기로 둔다
  const list = monthList(), inc = total(list, 'in'), out = total(list, 'out');
  $('lblSumIncome').textContent = month + '월 수입'; $('lblSumExpense').textContent = month + '월 지출'; $('lblSumBalance').textContent = month + '월 잔액';
  $('valSumIncome').textContent = fmt(inc) + '원'; $('valSumExpense').textContent = fmt(out) + '원'; $('valSumBalance').textContent = fmt(inc - out) + '원';
  $('monthlySummaryCards').dataset.len = lenOf(inc, out);
  $('monthlySummaryCards').classList.toggle('hidden', tab === 'settings' || isYear);
  for (const p of document.querySelectorAll('.tab-panel')) p.classList.toggle('active', p.id === 'tab-' + tab);
  for (const b of document.querySelectorAll('.nav-btn')) { b.classList.toggle('active', b.dataset.tab === tab); b.toggleAttribute('aria-current', b.dataset.tab === tab); }

  // 입력 탭에서는 입력칸이 먼저 보이도록 합계를 입력칸 다음에 둔다
  const sum = $('monthlySummaryCards'), next = tab === 'input' ? $('txList').closest('.card') : $('tab-input');
  if (sum.nextElementSibling !== next) next.before(sum);
  renderForm();
  if (tab !== 'settings') renderFilter();
  if (tab === 'input') renderList(list);
  else if (tab === 'stats') {
    for (const b of $('statTabs').children) b.setAttribute('aria-pressed', b.dataset.stat === stat);
    $('statMonth').hidden = stat !== 'month'; $('statYear').hidden = $('annualSummaryCards').hidden = !isYear; $('statGraph').hidden = stat !== 'graph';
    if (isYear) renderAnnual(); else if (stat === 'graph') renderGraph(list); else { renderCal(list); renderDetail(list); renderStat('Exp', list, 'out'); renderStat('Inc', list, 'in'); }
  }
  else renderSettings();
  refreshStatus();
}

const txHtml = (list, empty) => list.length ? list.map(o => '<div class="tx-item ' + CLS[o.k] + '"><div class="tx-left"><div class="tx-meta"><span>' + o.d + '</span><span class="tx-cat-badge">' + esc(o.c) + '</span><span>' + esc(o.p) + '</span>' +
  (o.gn > 1 ? '<span class="tx-inst-badge">할부 ' + o.gi + '/' + o.gn + '</span>' : '') + (cur !== 'me' && o.byName ? '<span>' + esc(o.byName) + '</span>' : '') + '</div>' +
  '<div class="tx-desc">' + esc(o.t) + '</div>' + (o.m ? '<div class="tx-memo">' + esc(o.m) + '</div>' : '') + '</div>' +
  '<div class="tx-right"><div class="tx-amount ' + CLS[o.k] + '">' + (o.k === 'in' ? '+' : '-') + fmt(o.a) + '원</div><div class="tx-actions">' +
  '<button type="button" class="btn-sm edit" data-edit="' + esc(o.id) + '">수정</button><button type="button" class="btn-sm delete" data-del="' + esc(o.id) + '">삭제</button></div></div></div>').join('')
  : '<div class="empty-state">' + empty + '</div>';
/* ───────── 필터 ───────── */
// 목록만 거른다. 위쪽 합계와 달력, 분류별 통계는 늘 전체 금액이다
const FLT0 = { q: '', range: '', k: '', c: '', p: '', who: '' };
let flt = { ...FLT0 }, fltOpen = false;
const fltOn = () => Object.values(flt).some(Boolean);
const yearList = () => Object.entries(entries).map(([id, o]) => ({ id, ...o })).sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : b.at - a.at);
function applyFilter(list) {
  const q = flt.q.trim().toLowerCase(), n = /^[\d,]+원?$/.test(q) ? q.replace(/\D/g, '') : '';
  return list.filter(o => (!flt.k || o.k === flt.k) && (!flt.c || o.c === flt.c) && (!flt.p || o.p === flt.p) && (!flt.who || o.byName === flt.who) &&
    (!q || (o.t + ' ' + o.m + ' ' + o.c + ' ' + o.p).toLowerCase().includes(q) || (n && String(o.a).includes(n))));
}
function renderFilter() {
  const card = $(tab === 'input' ? 'txList' : 'detList');
  if ($('fltSum').nextElementSibling !== card) card.before($('fltBox'), $('fltSum'));
  const all = Object.values(entries), uniq = a => [...new Set(a.filter(Boolean))];
  const opts = (id, first, list, v) => {
    if (v && !list.includes(v)) list = [...list, v];
    const h = '<option value="">' + first + '</option>' + list.map(n => '<option value="' + esc(n) + '">' + esc(n) + '</option>').join('');
    if ($(id).dataset.html !== h) { $(id).innerHTML = h; $(id).dataset.html = h; }
    $(id).value = v;
  };
  const ks = flt.k ? [flt.k] : ['out', 'in'], who = cur === 'me' ? [] : uniq(all.map(o => o.byName));
  opts('fltCat', '모든 분류', uniq([...ks.flatMap(k => ranked(k)), ...all.filter(o => ks.includes(o.k)).map(o => o.c)]), flt.c);
  opts('fltPay', '모든 결제수단', uniq([...ranked('pay', flt.k || 'out'), ...all.map(o => o.p)]), flt.p);
  opts('fltWho', '모든 사람', who, flt.who);
  $('fltWho').hidden = who.length < 2 && !flt.who;
  $('fltRange').value = flt.range; $('fltRange').options[0].text = month + '월' + (tab === 'stats' && day ? ' ' + +day.slice(8) + '일' : ''); $('fltRange').options[1].text = year + '년 전체';
  $('fltKind').value = flt.k;
  if ($('fltQ').value !== flt.q) $('fltQ').value = flt.q;
  for (const b of $('monthlySummaryCards').children) if (b.dataset.sum) b.setAttribute('aria-pressed', flt.k === b.dataset.sum);
  $('fltBox').hidden = !fltOpen; $('fltSum').hidden = !fltOn();
  for (const b of document.querySelectorAll('.flt-btn')) { b.classList.toggle('on', fltOn()); b.setAttribute('aria-expanded', fltOpen); }
}
function fltSummary(list) {
  const out = total(list, 'out'), inc = total(list, 'in');
  $('fltText').textContent = list.length + '건' + (out || !inc ? ' · 지출 ' + fmt(out) + '원' : '') + (inc ? ' · 수입 ' + fmt(inc) + '원' : '');
}
function resetFilter() { flt = { ...FLT0 }; fltOpen = false; }
function renderLists() {
  const list = monthList();
  renderFilter();
  if (tab === 'input') renderList(list); else if (tab === 'stats') renderDetail(list);
}
function renderList(list) {
  if (flt.range) list = yearList();
  list = applyFilter(list); fltSummary(list);
  $('listTitle').textContent = (flt.range ? year + '년' : month + '월') + (flt.k ? ' ' + KIND[flt.k] : '') + ' 내역';
  $('listCount').textContent = list.length + '건';
  $('txList').innerHTML = txHtml(list, fltOn() ? '조건에 맞는 내역이 없습니다.' : '등록된 내역이 없습니다. 새 내역을 입력해 보세요.');
}
// 달력 아래 상세 내역: 날을 고르면 그날만, 아니면 한 달 전체
function renderDetail(list) {
  if (flt.range) list = yearList(); else if (day) list = list.filter(o => o.d === day);
  list = applyFilter(list); fltSummary(list);
  $('calTitle').textContent = year + '년 ' + month + '월';
  $('detTitle').textContent = (flt.range ? year + '년 ' : month + '월 ' + (day ? +day.slice(8) + '일 ' : '')) + (flt.k ? KIND[flt.k] + ' ' : '') + '상세 내역';
  $('detCount').textContent = list.length + '건';
  $('detAll').hidden = !day || !!flt.range;
  $('detList').innerHTML = txHtml(list, fltOn() ? '조건에 맞는 내역이 없습니다.' : day ? '이 날은 내역이 없습니다.' : '이 달은 내역이 없습니다.');
}
const short = n => n >= 1000000 ? fmt(Math.floor(n / 10000)) + '만' : fmt(n);
function renderCal(list) {
  const byDay = {};
  for (const o of list) (byDay[o.d] ||= []).push(o);
  let h = ['일', '월', '화', '수', '목', '금', '토'].map(d => '<span>' + d + '</span>').join('') + '<i></i>'.repeat(new Date(year, month - 1, 1).getDay());
  for (let i = 1, n = new Date(year, month, 0).getDate(); i <= n; i++) {
    const d = new Date(year, month - 1, i), s = ymd(d), l = byDay[s] || [], out = total(l, 'out'), inc = total(l, 'in'), hol = holidayNames(d).join('·');
    const cls = ['cal-day', (d.getDay() === 0 || hol) ? 'sun' : d.getDay() === 6 && 'sat', s === todayS && 'today', s === day && 'sel'].filter(Boolean).join(' ');
    h += '<button type="button" class="' + cls + '" data-day="' + s + '" aria-pressed="' + (s === day) + '" aria-label="' + i + '일' + (hol ? ' ' + esc(hol) : '') + (inc ? ', 수입 ' + fmt(inc) + '원' : '') + (out ? ', 지출 ' + fmt(out) + '원' : '') + '"><b>' + i + '</b>' +
      (hol ? '<small class="hol">' + esc(hol) + '</small>' : '') + (inc ? '<small class="income">+' + short(inc) + '</small>' : '') + (out ? '<small class="expense">-' + short(out) + '</small>' : '') + '</button>';
  }
  $('cal').innerHTML = h;
}

let openCat = ''; // 분류별 통계에서 펼쳐 둔 분류 ('out:식비' 꼴)
function renderStat(id, list, k) {
  const sum = total(list, k), m = new Map();
  for (const o of list) if (o.k === k) m.set(o.c, (m.get(o.c) || 0) + o.a);
  $('stats' + id + 'Title').textContent = month + '월 분류별 ' + KIND[k];
  $('stats' + id + 'Body').innerHTML = m.size ? [...m].sort((a, b) => b[1] - a[1]).map(([c, v]) => {
    const pct = v / sum * 100, key = k + ':' + c, open = openCat === key;
    return '<div class="stat-row"><button type="button" class="stat-btn" data-cat="' + esc(key) + '" aria-expanded="' + open + '"><span class="stat-top"><span class="stat-name">' + esc(c) + '</span><span>' + fmt(v) + '원 (' + (pct < 1 ? '1% 미만' : Math.round(pct) + '%') + ')</span></span><span class="stat-bar-bg"><span class="stat-bar-fill ' + CLS[k] + '" style="width:' + pct.toFixed(1) + '%"></span></span></button>' +
      (open ? '<div class="tx-list stat-list">' + txHtml(list.filter(o => o.k === k && o.c === c)) + '</div>' : '') + '</div>';
  }).join('') : '<div class="empty-state">해당 월의 ' + KIND[k] + ' 내역이 없습니다.</div>';
}

function renderAnnual() {
  const inc = Array(12).fill(0), out = Array(12).fill(0), mat = new Map(names('out').map(c => [c, Array(12).fill(0)]));
  for (const o of Object.values(entries)) {
    const i = +o.d.slice(5, 7) - 1;
    if (o.k === 'in') { inc[i] += o.a; continue; }
    out[i] += o.a;
    if (!mat.has(o.c)) mat.set(o.c, Array(12).fill(0));
    mat.get(o.c)[i] += o.a;
  }
  const add = a => a.reduce((x, y) => x + y, 0), rate = (i, o) => i > 0 ? Math.round((i - o) / i * 100) + '%' : '-';
  const ti = add(inc), to = add(out), tr = (cls, cells) => '<tr class="' + cls + '">' + cells.map(c => '<td>' + c + '</td>').join('') + '</tr>';
  $('annTotInc').textContent = fmt(ti) + '원'; $('annTotExp').textContent = fmt(to) + '원'; $('annTotBal').textContent = fmt(ti - to) + '원'; $('annTotRate').textContent = rate(ti, to);
  $('annualSummaryCards').dataset.len = lenOf(ti, to);
  $('annMonthlyTitle').textContent = year + '년 월별 요약';
  const avg = n => fmt(Math.round(n / 12));
  $('annMonthlyBody').innerHTML = tr('row-highlight', ['연간 합계', fmt(ti), fmt(to), fmt(ti - to), rate(ti, to)]) + tr('row-avg', ['월 평균', avg(ti), avg(to), avg(ti - to), rate(ti, to)]) +
    inc.map((v, i) => tr('', ['<button type="button" class="month-link" data-goto="' + (i + 1) + '">' + (i + 1) + '월</button>', fmt(v), fmt(out[i]), fmt(v - out[i]), rate(v, out[i])])).join('');
  const only = $('chkAnnualOnlyUsed').checked;
  $('annCatMatrixBody').innerHTML = tr('row-highlight', ['합계', fmt(to), ...out.map(fmt)]) +
    [...mat].filter(([, a]) => !only || add(a)).map(([c, a]) => tr('', [esc(c), '<strong>' + fmt(add(a)) + '</strong>', ...a.map(v => v ? fmt(v) : '-')])).join('');
}

/* ───────── 그래프 ───────── */
const PIE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'], PIE_ETC = '#8A90A3', ETC = '\n그 외';
let pieCat = '';
const won = n => { const s = n < 0 ? '-' : '', a = Math.abs(n); return s + (a >= 1e8 ? +(a / 1e8).toFixed(1) + '억' : a >= 1e4 ? fmt(+(a / 1e4).toFixed(1)) + '만' : fmt(a)); };
function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(Math.max(v, 1000)));
  return [1, 2, 4, 6, 8, 10].find(m => m * p >= v) * p;
}
const gridHtml = max => [1, 0.5, 0].map(r => '<span class="g-grid" style="bottom:' + r * 100 + '%"><em>' + won(max * r) + '</em></span>').join('');
function renderGraph(list) {
  if (month === 1) watchLastDec();
  renderBars(); renderPie(list); renderLine(list);
}
function renderBars() {
  const inc = Array(12).fill(0), out = Array(12).fill(0);
  for (const o of Object.values(entries)) (o.k === 'in' ? inc : out)[+o.d.slice(5, 7) - 1] += o.a;
  const top = Math.max(...inc, ...out), m = month - 1;
  $('gBarTitle').textContent = year + '년 월별 수입·지출';
  if (!top) { $('gBar').innerHTML = '<div class="empty-state">' + year + '년에는 내역이 없습니다.</div>'; return; }
  const max = niceMax(top), bar = (v, c) => '<i style="height:' + (v / max * 100).toFixed(2) + '%;background:var(--' + c + '-text)"' + (v ? '' : ' class="zero"') + '></i>';
  $('gBar').innerHTML = '<p class="g-read"><strong>' + month + '월</strong> 수입 ' + fmt(inc[m]) + '원 · 지출 ' + fmt(out[m]) + '원</p><div class="g-plot g-bars">' + gridHtml(max) + '<div class="g-cols">' +
    inc.map((v, i) => '<button type="button" data-gm="' + (i + 1) + '" aria-pressed="' + (i === m) + '" title="' + (i + 1) + '월 수입 ' + fmt(v) + '원, 지출 ' + fmt(out[i]) + '원" aria-label="' + (i + 1) + '월, 수입 ' + fmt(v) + '원, 지출 ' + fmt(out[i]) + '원"><span>' + bar(v, 'inc') + bar(out[i], 'exp') + '</span><b>' + (i + 1) + '</b></button>').join('') +
    '</div></div><p class="g-note">달을 누르면 아래 그래프도 그 달로 바뀌어요.</p>';
}
// 분류 색은 그 해에 많이 쓴 차례로 정해서, 달을 바꿔도 같은 분류는 같은 색이다
function renderPie(list) {
  const yr = new Map(), m = new Map(), sum = total(list, 'out');
  for (const o of Object.values(entries)) if (o.k === 'out') yr.set(o.c, (yr.get(o.c) || 0) + o.a);
  const order = [...yr].sort((a, b) => b[1] - a[1]).map(x => x[0]), main = order.slice(0, order.length > 7 ? 6 : 7);
  for (const o of list) if (o.k === 'out') { const c = main.includes(o.c) ? o.c : ETC; m.set(c, (m.get(c) || 0) + o.a); }
  $('gPieTitle').textContent = month + '월 분류별 지출';
  if (!sum) { $('gPie').innerHTML = '<div class="empty-state">해당 월의 지출 내역이 없습니다.</div>'; return; }
  if (!m.has(pieCat)) pieCat = '';
  const parts = [...main, ETC].filter(c => m.has(c)).map(c => ({ c, v: m.get(c), col: c === ETC ? PIE_ETC : PIE[main.indexOf(c)], name: c === ETC ? '그 외' : c }));
  const pct = v => { const p = v / sum * 100; return p < 1 ? '1% 미만' : Math.round(p) + '%'; }, gap = parts.length > 1 ? 0.7 : 0, on = parts.find(p => p.c === pieCat);
  let at = 0;
  const arcs = parts.map(p => {
    const len = p.v / sum * 100, s = '<circle cx="50" cy="50" r="40" pathLength="100" stroke="' + p.col + '" stroke-dasharray="' + Math.max(len - gap, 0.3).toFixed(2) + ' 100" stroke-dashoffset="' + (-at).toFixed(2) + '" data-gc="' + esc(p.c) + '"' + (on && on !== p ? ' class="dim"' : '') + '><title>' + esc(p.name) + ' ' + fmt(p.v) + '원 (' + pct(p.v) + ')</title></circle>';
    at += len; return s;
  }).join('');
  $('gPie').innerHTML = '<div class="g-pie"><div class="g-donut"><svg viewBox="0 0 100 100" aria-hidden="true">' + arcs + '</svg><div class="g-mid"><span>' + esc(on ? on.name : '전체 지출') + '</span><strong>' + (on ? pct(on.v) : won(sum) + '원') + '</strong></div></div><div class="g-rows">' +
    [...parts].sort((a, b) => (a.c === ETC) - (b.c === ETC) || b.v - a.v).map(p => '<button type="button" data-gc="' + esc(p.c) + '" aria-pressed="' + (p === on) + '"><i style="background:' + p.col + '"></i><span>' + esc(p.name) + '</span><b>' + fmt(p.v) + '원</b><em>' + pct(p.v) + '</em></button>').join('') + '</div></div>';
}
// 지난달 같은 날까지와 견줘 많이 늘거나 준 분류 셋. 1만 원 넘게, 그리고 20% 넘게 달라진 것만 고른다
function changesHtml(now, prev, end) {
  const m = new Map(), upto = l => l.filter(o => o.k === 'out' && +o.d.slice(8) <= end);
  const at = c => m.get(c) || m.set(c, { c, now: 0, prev: 0, big: null }).get(c);
  for (const o of upto(now)) { const x = at(o.c); x.now += o.a; if (!x.big || o.a > x.big.a) x.big = o; }
  for (const o of upto(prev)) at(o.c).prev += o.a;
  const top = [...m.values()].map(x => ({ ...x, diff: x.now - x.prev })).filter(x => Math.abs(x.diff) >= 10000 && Math.abs(x.diff) >= x.prev * 0.2).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 3);
  return '<div class="g-chg"><h3>지난달보다 크게 변한 분류 <small>' + end + '일까지 비교</small></h3>' + (top.length ? top.map(x => {
    const up = x.diff > 0;
    return '<div class="g-chg-row"><span class="g-chg-name"><b>' + esc(x.c) + '</b><small>' + fmt(x.prev) + '원 → ' + fmt(x.now) + '원</small>' + (up && x.big ? '<small>가장 큰 지출: ' + esc(x.big.t) + ' ' + fmt(x.big.a) + '원</small>' : '') + '</span><strong class="' + (up ? 'up' : 'down') + '">' + (up ? '▲ ' : '▼ ') + fmt(Math.abs(x.diff)) + '원 ' + (up ? '늘었어요' : '줄었어요') + '</strong></div>';
  }).join('') : '<p>크게 변한 분류가 없어요.</p>') + '</div>';
}
// 1일부터 쌓인 지출을 지난달과 견준다. 1월은 작년 12월과 견준다
function renderLine(list) {
  const days = m => new Date(year, m, 0).getDate(), n = days(month), key = ym();
  const run = (l, len) => { const a = Array(len).fill(0); for (const o of l) if (o.k === 'out') a[+o.d.slice(8) - 1] += o.a; for (let i = 1; i < len; i++) a[i] += a[i - 1]; return a; };
  const outs = list.filter(o => o.k === 'out'), last = Math.max(0, ...outs.map(o => +o.d.slice(8))), nowM = todayS.slice(0, 7);
  const end = key < nowM ? n : Math.max(last, key === nowM ? +todayS.slice(8) : 0);
  const pre = year + '-' + pad(month - 1) + '-', prev = month > 1 ? Object.values(entries).filter(o => o.d.startsWith(pre)) : lastDec, before = run(prev, days(month - 1)), cum = run(outs, n);
  const had = !!before.at(-1), top = Math.max(cum[n - 1], before.at(-1) || 0);
  $('gLineTitle').textContent = month + '월 지출 흐름';
  if (!top || !end) { $('gLine').innerHTML = '<div class="empty-state">해당 월의 지출 내역이 없습니다.</div>'; return; }
  const max = niceMax(top), x = i => i / 30 * 100, y = v => 100 - v / max * 100, path = a => a.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(2) + ' ' + y(v).toFixed(2)).join('');
  $('gLine').innerHTML = '<div class="g-legend"><span><i class="ln" style="background:var(--exp-text)"></i>' + month + '월</span>' + (had ? '<span><i class="ln" style="background:#7B8296"></i>' + (month > 1 ? month - 1 : '작년 12') + '월</span>' : '') + '</div><p class="g-read" id="gLineRead"></p>' + (had ? changesHtml(list, prev, end) : '') + '<div class="g-plot g-line">' + gridHtml(max) +
    '<div class="g-area"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' + (had ? '<path d="' + path(before) + '" stroke="#7B8296"/>' : '') + '<path d="' + path(cum.slice(0, end)) + '" stroke="var(--exp-text)"/></svg><i class="g-guide"></i>' + (had ? '<i class="g-dot" style="background:#7B8296"></i>' : '') + '<i class="g-dot now" style="background:var(--exp-text)"></i><input type="range" min="1" max="31" step="1" value="' + end + '" aria-label="날짜 고르기"></div>' +
    '<div class="g-days">' + [1, 10, 20, 31].map(i => '<span style="left:' + x(i - 1) + '%">' + i + '일</span>').join('') + '</div></div>';
  const box = $('gLine'), r = box.querySelector('input');
  const show = () => {
    const i = Math.min(+r.value, end), v = cum[i - 1], b = had ? before[Math.min(i, before.length) - 1] : 0, diff = v - b;
    box.querySelector('.g-guide').style.left = x(i - 1) + '%';
    for (const [s, val] of [['.g-dot.now', v], ['.g-dot:not(.now)', b]]) { const e = box.querySelector(s); if (e) { e.style.left = x(i - 1) + '%'; e.style.top = y(val) + '%'; } }
    const txt = i + '일까지 ' + fmt(v) + '원';
    r.setAttribute('aria-valuetext', txt);
    $('gLineRead').innerHTML = '<strong>' + txt + '</strong>' + (had ? '<br>지난달 이맘때' + (diff ? '보다 ' + fmt(Math.abs(diff)) + '원 ' + (diff > 0 ? '더 썼어요' : '덜 썼어요') : '와 똑같이 썼어요') : '');
  };
  r.oninput = show;
  r.onpointermove = e => { if (e.pointerType !== 'mouse') return; const q = r.getBoundingClientRect(); r.value = Math.round((e.clientX - q.left) / q.width * 30) + 1; show(); };
  show();
}

function renderSettings() {
  if (!dragging) for (const [id, k, cls] of [['expCatTags', 'out', 'exp'], ['incCatTags', 'in', 'inc'], ['payTags', 'pay', 'pay']]) {
    const hand = isHand(k), list = names(k);
    for (const b of document.querySelector('[data-order="' + k + '"]').children) b.setAttribute('aria-pressed', (b.dataset.mode === 'hand') === hand);
    $(id).classList.toggle('hand', hand);
    $(id).innerHTML = list.map((n, i) => {
      const at = 'type="button" data-tk="' + k + '" ', e = esc(n);
      return '<span class="tag-chip ' + cls + '" data-name="' + e + '">' + (hand ? '<span class="tag-grip" aria-hidden="true"></span>' : '') + '<span class="tag-name">' + e + '</span>' +
        (hand ? '<button ' + at + 'class="tag-mv" data-mv="-1" aria-label="' + e + ' 위로"' + (i ? '' : ' disabled') + '>▲</button><button ' + at + 'class="tag-mv" data-mv="1" aria-label="' + e + ' 아래로"' + (i < list.length - 1 ? '' : ' disabled') + '>▼</button>' : '') +
        '<button ' + at + 'class="tag-del-btn" data-tag="' + e + '" aria-label="' + e + ' 삭제">×</button></span>';
    }).join('');
  }
  const b = curBook();
  $('bookCur').hidden = !b; $('btnResetAll').hidden = !!b;
  if (b) {
    $('bcLink').textContent = B.demo ? '체험 모드에서는 초대할 수 없어요' : location.origin + location.pathname + '?join=' + encodeURIComponent(b.id);
    $('bcCopy').hidden = B.demo; $('bcCopy').textContent = navigator.share ? '공유' : '복사';
    $('bcMembers').textContent = b.members.map(u => (b.names?.[u] || '이름 없음') + (u === user.uid ? ' (나)' : '')).join(', ');
    $('bcLeave').textContent = b.members.length <= 1 ? '이 가계부 지우기' : '이 가계부에서 나가기';
  }
  $('meName').textContent = user.name; $('meMail').textContent = user.email;
  $('logout').hidden = $('logoutNote').hidden = B.demo; $('installBtn').hidden = !deferredInstall;
}

/* ───────── 입력 폼 ───────── */
const amount = () => Number($('inpAmount').value.replace(/\D/g, ''));
// 지운 분류를 쓰던 내역을 고칠 때는 그 이름도 고를 수 있게 넣어 준다
function fillSelect(id, list, extra) {
  const el = $(id), prev = el.value;
  if (extra && !list.includes(extra)) list = [extra, ...list];
  const html = list.map(n => '<option>' + esc(n) + '</option>').join('');
  if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; if (list.includes(prev)) el.value = prev; }
}
// 직접 고르기 전에는 지출은 신용카드, 수입은 신용카드가 아닌 첫 결제수단으로 맞춘다
let payAuto = true, catAuto = true; // 분류는 직접 고르기 전까지 가장 많이 쓴 것
const defPay = () => isHand('pay') && kind === 'out' ? names('pay')[0] : ranked('pay').find(n => n.includes('신용카드') === (kind === 'out')) ?? ranked('pay')[0];
function renderForm() {
  $('btnTypeExpense').className = 'type-btn' + (kind === 'out' ? ' active-expense' : '');
  $('btnTypeIncome').className = 'type-btn' + (kind === 'in' ? ' active-income' : '');
  fillSelect('inpCategory', ranked(kind), editing?.o.k === kind ? editing.o.c : '');
  if (catAuto && !editing) $('inpCategory').value = ranked(kind)[0];
  fillSelect('inpPayment', ranked('pay'), editing?.o.p);
  if (payAuto && !editing) $('inpPayment').value = defPay();
  $('formHeading').textContent = editing ? '내역 수정' : '새 내역 입력';
  $('btnSubmitTx').textContent = editing ? '수정 완료' : '내역 추가하기';
  $('btnCancelEdit').classList.toggle('show', !!editing);
  $('btnSms').hidden = !!editing; if (editing) $('smsBox').hidden = true;
  $('tab-input').classList.toggle('editing', !!editing);
  renderInstallment();
}
const canSplit = () => kind === 'out' && !editing && $('inpPayment').value.includes('신용카드');
function renderInstallment() {
  $('installmentBox').classList.toggle('show', canSplit());
  const n = +$('inpInstallment').value, a = amount(), base = Math.floor(a / n), rem = a - base * n;
  $('installmentPreview').textContent = n <= 1 ? '일시불로 1건 저장됩니다.'
    : !a ? n + '개월 자동 분할 (금액을 입력하면 월 납입액이 표시됩니다).'
    : !rem ? '매달 ' + fmt(base) + '원 × ' + n + '개월 자동 저장'
    : '1회차 ' + fmt(base + rem) + '원, 2~' + n + '회차 ' + fmt(base) + '원 (총 ' + fmt(a) + '원)';
}
function clearForm() { for (const id of ['inpDesc', 'inpAmount', 'inpMemo']) $(id).value = ''; $('inpInstallment').value = '1'; payAuto = catAuto = true; }
function stopEdit() { if (editing) { editing = null; clearForm(); } $('inpDate').value = todayS; }
function startEdit(id) {
  const o = entries[id]; if (!o) return;
  editing = { id, o, back: tab }; kind = o.k; tab = 'input'; // 다 고치면 원래 보던 탭으로 돌아간다
  render();
  $('inpDate').value = o.d; $('inpCategory').value = o.c; $('inpPayment').value = o.p;
  $('inpDesc').value = o.t; $('inpAmount').value = fmt(o.a); $('inpMemo').value = o.m;
  scrollTo({ top: 0, behavior: 'smooth' });
}
// n달 뒤 같은 날. 그 달에 없는 날이면 말일
function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number), last = new Date(y, m + n, 0).getDate();
  return ymd(new Date(y, m - 1 + n, Math.min(d, last)));
}
function submitTx() {
  const a = amount(), d = $('inpDate').value, t = $('inpDesc').value.trim();
  if (!isDate(d) || !t || !(a > 0 && a <= MAX_AMT)) return toast('날짜, 내역, 금액을 정확히 입력해 주세요.');
  const o = { k: kind, a, d, t, c: $('inpCategory').value, p: $('inpPayment').value, m: $('inpMemo').value };
  if (editing) {
    putMany({ [editing.id]: { ...editing.o, ...o } });
    tab = editing.back; editing = null;
    toast('내역을 수정했습니다.');
  } else {
    Object.assign(o, { at: Date.now(), by: cur === 'me' ? '' : user.uid, byName: cur === 'me' ? '' : user.name });
    resetFilter(); // 방금 넣은 내역이 필터에 가려지지 않게
    const n = canSplit() ? +$('inpInstallment').value : 1;
    if (n > 1) {
      if (a < n) return toast('할부 금액이 너무 작아요.');
      const g = newId(), base = Math.floor(a / n), m = {};
      for (let i = 0; i < n; i++) m[g + '_' + (i + 1)] = { ...o, a: i ? base : a - base * (n - 1), d: addMonths(d, i), g, gi: i + 1, gn: n };
      putMany(m);
      toast(n + '개월 할부 내역을 자동으로 나눠 저장했습니다.');
    } else { putMany({ [newId()]: o }); toast('내역을 추가했습니다.'); }
  }
  clearForm();
  go(+d.slice(0, 4), +d.slice(5, 7));
  $('inpDate').value = todayS; // 새 입력은 늘 오늘 날짜로 시작
}

/* ───────── 카드 문자로 채우기 ───────── */
function showSmsBox(on) { $('smsBox').hidden = !on; $('inpSms').value = ''; if (on) $('inpSms').focus(); }
async function pasteSms() {
  let s = '';
  try { s = await navigator.clipboard.readText(); } catch { return showSmsBox(true); } // 붙여넣기 권한이 없으면 직접 붙여넣는 칸을 연다
  fillSms(s);
}
const isSms = s => /\d[\d,]*\s*원/.test(s) && /승인|출금|입금/.test(s) && /\d{1,2}[\/월.-]\s*\d{1,2}/.test(s);
function fillSms(raw) {
  const r = parseSms(raw, todayS);
  if (r.err) return toast(r.err);
  showSmsBox(false);
  kind = r.k; clearForm(); renderForm();
  // 결제수단: 카드사 이름이 든 것 → 같은 종류 → 기본값
  const pays = ranked('pay'), type = r.check ? '체크' : r.bank ? '이체' : '신용카드';
  const pay = pays.find(p => r.issuer && p.includes(r.issuer) && p.includes(type)) || pays.find(p => p.includes(type));
  if (pay) { $('inpPayment').value = pay; payAuto = false; }
  // 분류: 같은 가게를 전에 넣은 적이 있으면 그 분류를 따라간다
  const old = Object.values(entries).filter(o => o.k === r.k && o.t === r.t && names(r.k).includes(o.c)).sort((x, y) => y.at - x.at)[0];
  const cat = old?.c || (r.k === 'out' && [guessCat(r.t), '기타'].find(c => names('out').includes(c)));
  if (cat) { $('inpCategory').value = cat; catAuto = false; }
  $('inpAmount').value = fmt(r.a); $('inpDesc').value = r.t; $('inpDate').value = r.d;
  const box = $('inpInstallment'), fits = [...box.options].some(o => +o.value === r.n);
  if (fits) box.value = String(r.n);
  renderInstallment();
  const dup = Object.values(entries).some(o => o.k === r.k && o.d === r.d && o.t === r.t && (o.a === r.a || (o.gn === r.n && r.n > 1)));
  toast(dup ? '이미 넣은 내역 같아요. 확인하고 추가해 주세요.'
    : !fits ? r.n + '개월 할부는 목록에 없어 일시불로 뒀어요.'
    : !r.t ? '가게 이름을 찾지 못했어요. 내역을 적어 주세요.'
    : !r.dated ? '날짜가 없어 오늘로 채웠어요. 확인하고 추가해 주세요.'
    : '문자 내용을 채웠어요. 확인하고 추가해 주세요.');
  if (!r.t) $('inpDesc').focus();
}

function saveNames(k, list) {
  const cats = { out: names('out'), in: names('in'), pay: names('pay'), [k]: list };
  if (cur === 'me') myCats = cats; else curBook().cats = cats;
  B.saveCats(cur, cats).catch(fail);
  render();
}
function addName(input, k) {
  const v = $(input).value.trim().slice(0, 20), list = names(k);
  if (!v) return toast('추가할 이름을 입력해 주세요.');
  if (list.includes(v)) return toast('이미 등록된 항목입니다.');
  if (list.length >= 60) return toast('항목은 60개까지 만들 수 있어요.');
  $(input).value = '';
  saveNames(k, [...list, v]);
  toast("'" + v + "' 항목을 추가했습니다.");
}

/* ───────── CSV ───────── */
const CSV_HEAD = ['날짜', '구분', '분류', '내역', '금액', '결제수단', '할부', '비고'];
// 엑셀이 글자를 수식으로 실행하지 않게 = + - @ 로 시작하면 ' 를 붙인다 (불러올 때 뗀다)
const csvCell = v => { let s = String(v ?? ''); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
function saveFile(parts, type, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(parts, { type })); a.download = name;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
// 보고 있는 달(또는 한 해)을 엑셀로. 필터와 상관없이 전체를 담는다
function exportXlsx(m) {
  const list = (m ? monthList() : yearList()).reverse(), what = year + '년' + (m ? ' ' + m + '월' : '');
  if (!list.length) return toast(what + '에는 저장할 내역이 없어요.');
  const book = curBook()?.name.replace(/[\\/:*?"<>|]/g, ' ').trim();
  saveFile(makeXlsx(ledgerBook(list, year, m)), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '뽀뽀머니_' + (book ? book + '_' : '') + what.replace(' ', '_') + '.xlsx');
  toast(what + ' 내역 ' + list.length + '건을 엑셀 파일로 저장했습니다.');
}
async function exportCsv() {
  let m; try { m = await B.all(cur); } catch (e) { return fail(e); }
  const list = Object.values(m).filter(valid).map(clean).sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : a.at - b.at);
  if (!list.length) return toast('백업할 내역이 없어요.');
  const text = '\uFEFF' + [CSV_HEAD, ...list.map(o => [o.d, KIND[o.k], o.c, o.t, o.a, o.p, o.gn > 1 ? '할부 ' + o.gi + '/' + o.gn : '일시불', o.m])].map(r => r.map(csvCell).join(',')).join('\r\n');
  saveFile([text], 'text/csv;charset=utf-8', '뽀뽀머니_백업_' + todayS + '.csv');
  toast(list.length + '건을 CSV 파일로 저장했습니다.');
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell.replace(/\r$/, '')); rows.push(row); }
  return rows;
}
// 내용이 같으면 같은 id → 같은 파일을 다시 불러와도 겹치지 않는다
function hash(s) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(36) + (a >>> 0).toString(36);
}
async function importCsv(file) {
  const buf = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('euc-kr').decode(buf); } // 엑셀에서 다시 저장한 파일
  const rows = parseCsv(text), head = (rows.shift() || []).map(s => s.trim());
  const at = Object.fromEntries(CSV_HEAD.map(n => [n, head.indexOf(n)]));
  if (['날짜', '구분', '금액'].some(n => at[n] < 0)) return toast('가계부 CSV 백업 파일이 아니에요.');
  const seen = {}, nth = s => (seen[s] = (seen[s] || 0) + 1), m = {};
  let bad = 0;
  for (const r of rows) {
    if (r.every(c => !c.trim())) continue;
    const get = n => (r[at[n]] || '').trim().replace(/^'(?=[=+\-@])/, '');
    const dm = /^(\d{4})[-./]\s*(\d{1,2})[-./]\s*(\d{1,2})/.exec(get('날짜')), kindTxt = get('구분');
    const raw = { k: kindTxt === '수입' ? 'in' : kindTxt === '지출' ? 'out' : '', a: Number(get('금액').replace(/[,원\s]/g, '') || NaN), d: dm ? dm[1] + '-' + pad(dm[2]) + '-' + pad(dm[3]) : '' };
    if (!valid(raw)) { bad++; continue; }
    const o = clean({ ...raw, c: get('분류') || '기타', t: get('내역'), p: get('결제수단'), m: get('비고') });
    const inst = /(\d+)\s*\/\s*(\d+)/.exec(get('할부'));
    if (inst && +inst[2] > 1) {
      const s = ['g', o.t, o.c, o.p, inst[2]].join('|');
      Object.assign(o, { gi: +inst[1], gn: +inst[2], g: 'csv' + hash(s + '|' + nth(s + '|' + inst[1])) });
    }
    const sig = [o.d, o.k, o.c, o.t, o.a, o.p, o.gi, o.gn, o.m].join('|');
    const n = nth('e' + sig);
    m['csv' + hash(sig + '|' + n)] = { ...o, at: Date.parse(o.d) + n, by: cur === 'me' ? '' : user.uid, byName: cur === 'me' ? '' : user.name };
  }
  const key = cur, ids = Object.keys(m);
  if (!ids.length) return toast('불러올 내역이 없어요.');
  let old; try { old = await B.all(key); } catch (e) { return fail(e); }
  const fresh = ids.filter(id => !old[id]), note = (ids.length - fresh.length ? ' 이미 있는 ' + (ids.length - fresh.length) + '건은 건너뜁니다.' : '') + (bad ? ' 읽지 못한 ' + bad + '줄은 빠집니다.' : '');
  if (!fresh.length) return toast('이미 모두 불러온 파일이에요.');
  openModal('CSV 불러오기', '"' + (curBook()?.name || '내 가계부') + '"에 ' + fresh.length + '건을 추가할까요?' + note, [
    ['취소', 'cancel'],
    ['불러오기', '', async () => {
      if (cur !== key) return;
      try { await B.putMany(key, Object.fromEntries(fresh.map(id => [id, m[id]]))); } catch (e) { return fail(e); }
      const last = fresh.map(id => m[id].d).sort().at(-1);
      go(+last.slice(0, 4), +last.slice(5, 7));
      toast(fresh.length + '건을 불러왔습니다.');
    }]
  ], true);
}

/* ───────── 함께 쓰기 ───────── */
async function doJoin(raw) {
  const id = (String(raw).match(/join=([A-Za-z0-9_-]+)/)?.[1] || raw).trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw Object.assign(new Error('bad'), { code: 'not-found' });
  const name = await B.joinBook(id);
  toast('"' + name + '" 가계부에 들어왔어요');
  setTimeout(() => pick(id), 300);
}
const joinErr = e => e.code === 'demo' ? '체험 모드에서는 들어갈 수 없어요.' : e.code === 'not-found' ? '초대받은 가계부를 찾을 수 없어요. 링크 전체를 다시 붙여 넣어 보세요.' : '들어가지 못했어요. 잠시 후 다시 시도해 주세요.';

/* ───────── 이벤트 ───────── */
function bind() {
  $('monthPills').innerHTML = Array.from({ length: 12 }, (_, i) => '<button type="button" class="month-pill" data-m="' + (i + 1) + '">' + (i + 1) + '월</button>').join('');
  $('login').onclick = async () => {
    $('loginErr').textContent = '';
    try { await B.signIn(); }
    catch (e) { if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)) $('loginErr').textContent = '로그인하지 못했어요 (' + (e.code || e.message) + ')'; }
  };
  $('selBook').onchange = e => pick(e.target.value);
  $('selYear').onchange = e => go(+e.target.value, month);
  $('monthPills').onclick = e => { const b = e.target.closest('[data-m]'); if (b) { if (tab === 'stats' && stat === 'year') stat = 'month'; go(year, +b.dataset.m); } };
  for (const b of document.querySelectorAll('.nav-btn')) b.onclick = () => { tab = b.dataset.tab; render(); scrollTo(0, 0); };

  $('btnTypeExpense').onclick = () => { kind = 'out'; payAuto = catAuto = true; renderForm(); };
  $('btnTypeIncome').onclick = () => { kind = 'in'; payAuto = catAuto = true; renderForm(); };
  $('inpCategory').onchange = () => { catAuto = false; };
  $('inpPayment').onchange = () => { payAuto = false; renderInstallment(); };
  $('inpInstallment').onchange = renderInstallment;
  $('btnSms').onclick = pasteSms;
  $('btnSmsClose').onclick = () => showSmsBox(false);
  $('inpSms').oninput = () => { if ($('inpSms').value.trim()) fillSms($('inpSms').value); };
  // 금액·내역 칸에 카드 문자를 통째로 붙여넣어도 알아서 채운다
  for (const id of ['inpAmount', 'inpDesc']) $(id).onpaste = e => {
    const s = e.clipboardData?.getData('text') || '';
    if (!editing && isSms(s)) { e.preventDefault(); fillSms(s); }
  };
  $('inpDesc').oninput = () => { if (!editing && isSms($('inpDesc').value)) fillSms($('inpDesc').value); };
  $('inpAmount').oninput = () => {
    if (!editing && isSms($('inpAmount').value)) { const s = $('inpAmount').value; $('inpAmount').value = ''; return fillSms(s); }
    // 쉼표를 넣으면서도 커서는 치던 자리에 둔다
    const el = $('inpAmount'), after = el.value.slice(el.selectionStart).replace(/\D/g, '').length;
    const n = el.value.replace(/\D/g, '').replace(/^0+/, '').slice(0, 10);
    el.value = n ? fmt(+n) : '';
    let pos = el.value.length;
    for (let left = after; left > 0 && pos > 0; pos--) if (/\d/.test(el.value[pos - 1])) left--;
    el.setSelectionRange(pos, pos);
    renderInstallment();
  };
  $('txForm').onsubmit = e => { e.preventDefault(); submitTx(); };
  $('btnCancelEdit').onclick = () => { tab = editing?.back || tab; stopEdit(); render(); };
  $('txList').onclick = $('detList').onclick = $('statsExpBody').onclick = $('statsIncBody').onclick = e => {
    const cat = e.target.closest('[data-cat]');
    if (cat) {
      const key = cat.dataset.cat, y = cat.getBoundingClientRect().top;
      openCat = openCat === key ? '' : key; render();
      // 위에 펼쳐져 있던 분류가 접혀도 누른 줄은 제자리에 있게 한다
      const now = [...document.querySelectorAll('[data-cat]')].find(b => b.dataset.cat === key);
      if (now) { scrollBy({ top: now.getBoundingClientRect().top - y, behavior: 'instant' }); now.focus({ preventScroll: true }); }
      return;
    }
    const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
    if (ed) startEdit(ed.dataset.edit); else if (del) askDelete(del.dataset.del);
  };
  $('statTabs').onclick = e => { const b = e.target.closest('[data-stat]'); if (b) { stat = b.dataset.stat; render(); if (stat !== 'year') scrollPill(); } };
  $('statGraph').onclick = e => {
    const m = e.target.closest('[data-gm]'), c = e.target.closest('[data-gc]');
    if (m) { go(year, +m.dataset.gm); $('gBar').querySelector('[data-gm="' + m.dataset.gm + '"]')?.focus({ preventScroll: true }); }
    else if (c) {
      const k = c.dataset.gc; pieCat = pieCat === k ? '' : k; renderPie(monthList());
      [...$('gPie').querySelectorAll('button')].find(b => b.dataset.gc === k)?.focus({ preventScroll: true });
    }
  };
  $('cal').onclick = e => {
    const b = e.target.closest('[data-day]'); if (!b) return;
    const d = b.dataset.day;
    day = day === d ? '' : d; // 같은 날을 다시 누르면 한 달 전체
    flt.range = '';
    render(); $('cal').querySelector('[data-day="' + d + '"]').focus({ preventScroll: true });
  };
  $('detAll').onclick = () => { day = ''; render(); };
  for (const b of document.querySelectorAll('.flt-btn')) b.onclick = () => { fltOpen = !fltOpen; renderFilter(); };
  $('fltQ').oninput = () => { flt.q = $('fltQ').value; renderLists(); };
  for (const [id, k] of [['fltRange', 'range'], ['fltKind', 'k'], ['fltCat', 'c'], ['fltPay', 'p'], ['fltWho', 'who']])
    $(id).onchange = () => { flt[k] = $(id).value; if (k === 'k') flt.c = ''; renderLists(); };
  // 위쪽 합계를 누르면 그 달의 수입·지출만 목록에 보인다. 한 번 더 누르거나 잔액을 누르면 전체
  $('monthlySummaryCards').onclick = e => {
    const b = e.target.closest('[data-sum]'); if (!b) return;
    const k = b.dataset.sum, off = !k || (flt.k === k && !flt.range && !day);
    if (tab === 'stats') stat = 'month'; // 그래프에서 누르면 상세 내역이 있는 화면으로 간다
    flt = { ...FLT0, k: off ? '' : k }; day = '';
    render();
    // 목록이 화면 아래쪽에 있으면 보이게 올린다 (입력 탭은 합계 버튼도 같이 보이게)
    const card = $(tab === 'input' ? 'txList' : 'detList').closest('.card');
    if (card.getBoundingClientRect().top > innerHeight * 0.45) (tab === 'input' ? $('monthlySummaryCards') : card).scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('fltReset').onclick = () => { resetFilter(); renderLists(); };
  // 연별 표에서 달을 누르면 그 달의 월별 통계로
  $('annMonthlyBody').onclick = e => { const b = e.target.closest('[data-goto]'); if (b) { stat = 'month'; go(year, +b.dataset.goto); scrollTo(0, 0); } };
  $('chkAnnualOnlyUsed').onchange = renderAnnual;

  // 설정
  for (const [btn, inp, k] of [['btnAddExpCat', 'inpNewExpCat', 'out'], ['btnAddIncCat', 'inpNewIncCat', 'in'], ['btnAddPay', 'inpNewPay', 'pay']]) {
    $(btn).onclick = () => addName(inp, k);
    $(inp).onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addName(inp, k); } };
  }
  $('tab-settings').addEventListener('click', e => {
    const mv = e.target.closest('[data-mv]');
    if (mv) {
      const k = mv.dataset.tk, l = names(k), name = mv.closest('.tag-chip').dataset.name, i = l.indexOf(name), j = i + +mv.dataset.mv;
      if (i < 0 || j < 0 || j >= l.length) return;
      [l[i], l[j]] = [l[j], l[i]]; saveNames(k, l);
      const row = [...document.querySelectorAll('.tag-list.hand .tag-chip')].find(r => r.dataset.name === name && r.querySelector('[data-tk]').dataset.tk === k);
      (row?.querySelector('[data-mv="' + mv.dataset.mv + '"]:not(:disabled)') || row?.querySelector('[data-mv]:not(:disabled)'))?.focus({ preventScroll: true });
      return;
    }
    const b = e.target.closest('[data-tag]'); if (!b) return;
    const list = names(b.dataset.tk);
    if (list.length <= 1) return toast('최소 1개 이상의 항목은 남겨두어야 합니다.');
    saveNames(b.dataset.tk, list.filter(n => n !== b.dataset.tag));
    toast("'" + b.dataset.tag + "' 항목을 삭제했습니다. 기존 내역은 그대로예요.");
  });
  for (const o of document.querySelectorAll('.order-toggle')) o.onclick = e => { const b = e.target.closest('[data-mode]'); if (b) setHand(o.dataset.order, b.dataset.mode === 'hand'); };
  for (const id of ['expCatTags', 'incCatTags', 'payTags']) $(id).onpointerdown = dragRow;
  $('btnExportCsv').onclick = exportCsv;
  $('btnXlsMonth').onclick = () => exportXlsx(month);
  $('btnXlsYear').onclick = () => exportXlsx(0);
  $('btnImportCsv').onclick = () => $('csvFile').click();
  $('csvFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importCsv(f).catch(fail); };
  $('btnResetAll').onclick = () => openModal('내 가계부 초기화', '모든 해의 수입·지출 내역과 분류 설정을 지울까요? 되돌릴 수 없으니 먼저 CSV로 백업해 두세요.', [
    ['취소', 'cancel'],
    ['초기화', 'danger', async () => {
      if (cur !== 'me') return;
      try { await B.delMany('me', Object.keys(await B.all('me'))); await B.saveCats('me', DEF_CATS); myCats = null; stopEdit(); render(); toast('모든 데이터를 초기화했습니다.'); } catch (e) { fail(e); }
    }]
  ], true);
  $('modalBackdrop').onclick = e => { if (e.target.id === 'modalBackdrop') closeModal(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

  // 함께 쓰기
  const tryBook = async (msg, fn) => { $('bookErr').textContent = ''; try { await fn(); } catch (e) { console.error(e); $('bookErr').textContent = typeof msg === 'function' ? msg(e) : msg; } };
  $('bnCreate').onsubmit = e => {
    e.preventDefault();
    const n = $('bnName').value.trim(); if (!n) return;
    tryBook('만들지 못했어요. 인터넷 연결을 확인해 주세요.', async () => { const id = await B.createBook(n); $('bnName').value = ''; toast('"' + n + '" 가계부를 만들었어요.'); setTimeout(() => pick(id), 300); });
  };
  $('bnJoin').onsubmit = e => { e.preventDefault(); tryBook(joinErr, async () => { await doJoin($('bnCode').value); $('bnCode').value = ''; }); };
  $('bcRename').onsubmit = e => {
    e.preventDefault();
    const n = $('bcName').value.trim(); if (!n) return;
    tryBook('이름을 바꾸지 못했어요.', async () => { await B.renameBook(cur, n); toast('이름을 바꿨어요.'); });
  };
  $('bcCopy').onclick = async () => {
    const url = $('bcLink').textContent;
    try {
      if (navigator.share) await navigator.share({ title: '뽀뽀머니 초대', text: '"' + curBook().name + '" 가계부를 함께 써요.', url });
      else { await navigator.clipboard.writeText(url); toast('초대 링크를 복사했어요'); }
    } catch { /* 취소 */ }
  };
  $('bcLeave').onclick = () => {
    const b = curBook(); if (!b) return;
    const last = b.members.length <= 1;
    openModal(last ? '가계부 지우기' : '가계부에서 나가기', last ? '"' + b.name + '" 가계부와 모든 내역을 지울까요? 되돌릴 수 없어요.' : '"' + b.name + '" 가계부에서 나갈까요? 다시 들어오려면 초대 링크가 필요해요.', [
      ['취소', 'cancel'],
      [last ? '지우기' : '나가기', 'danger', () => tryBook('처리하지 못했어요. 인터넷 연결을 확인해 주세요.', async () => { await B.leaveBook(b.id, last); pick('me'); toast(last ? '가계부를 지웠어요' : '가계부에서 나왔어요'); })]
    ], true);
  };

  $('logout').onclick = () => B.signOut();
  $('installBtn').onclick = async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; render(); };
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; if (user) render(); });
  addEventListener('online', refreshStatus);
  addEventListener('offline', refreshStatus);
  // 자정을 넘겨 다시 열었을 때: 보고 있던 날이 '오늘'이었으면 새 오늘로 옮긴다
  document.addEventListener('visibilitychange', () => {
    const now = ymd(new Date());
    if (document.hidden || now === todayS || !user) return;
    const follow = !day && todayS.startsWith(ym());
    if (!editing && $('inpDate').value === todayS) $('inpDate').value = now;
    todayS = now;
    if (follow) go(+now.slice(0, 4), +now.slice(5, 7)); else render();
  });
}

/* ───────── 시작 ───────── */
function onUser(u) {
  user = u;
  for (const f of [unsubE, unsubB, unsubC]) if (f) f();
  stopLastDec();
  unsubE = unsubB = unsubC = null; watching = ''; myCats = null; books = []; entries = {};
  $('gate').hidden = !!u; $('app').hidden = !u;
  if (!u) return;
  let first = true;
  unsubC = B.watchMyCats(u.uid, c => { myCats = c; if (!first) render(); }, e => console.error(e));
  unsubB = B.watchBooks(u.uid, list => {
    books = list;
    if (first) {
      first = false; pick(cur); scrollPill();
      if (pendingJoin && !B.demo) {
        history.replaceState(null, '', location.pathname);
        doJoin(pendingJoin).catch(e => { console.error(e); toast(joinErr(e)); });
      }
    } else if (cur !== 'me' && !curBook()) pick('me');
    else render();
  }, e => { console.error(e); if (first) { first = false; pick('me'); } });
}

try {
  B = DEMO ? demoBackend() : await firebaseBackend();
  bind();
  B.onUser(onUser);
} catch (e) {
  console.error(e);
  $('gate').hidden = false; $('login').disabled = true;
  $('loginErr').textContent = '서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 열어 주세요.';
}
// 내 컴퓨터에서 미리 볼 때는 옛 파일이 남지 않도록 서비스 워커를 쓰지 않는다
if ('serviceWorker' in navigator && !LOCAL) navigator.serviceWorker.register('sw.js').catch(() => {});
