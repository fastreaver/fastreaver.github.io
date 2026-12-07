// 대한민국 공휴일 계산 (관공서의 공휴일에 관한 규정 기준)
// - 양력 공휴일은 고정 날짜
// - 설날·추석·부처님오신날은 브라우저에 들어 있는 한국 음력(dangi) 달력으로 계산
// - 대체공휴일 규칙(2023년 개정)
//     설날·추석 연휴: 일요일이나 다른 공휴일과 겹치면 연휴 다음 첫 평일
//     어린이날·삼일절·광복절·개천절·한글날·부처님오신날·성탄절: 토·일요일이나 다른 공휴일과 겹치면 다음 첫 평일
//     신정·현충일: 대체공휴일 없음
// - 선거일·임시공휴일은 아래 EXTRA 에 직접 적는다

const SOLAR = [
  ['01-01', '신정', false],
  ['03-01', '삼일절', true],
  ['05-05', '어린이날', true],
  ['06-06', '현충일', false],
  ['08-15', '광복절', true],
  ['10-03', '개천절', true],
  ['10-09', '한글날', true],
  ['12-25', '성탄절', true]
];

// 선거일·임시공휴일 (새로 정해지면 여기에 추가)
const EXTRA = {
  '2025-01-27': '임시공휴일',
  '2025-06-03': '대통령 선거일',
  '2026-06-03': '지방선거일',
  '2028-04-12': '국회의원 선거일'
};

const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

let lunarFmt = null;
try { lunarFmt = new Intl.DateTimeFormat('en-u-ca-dangi', { month: 'numeric', day: 'numeric' }); }
catch { lunarFmt = null; }

// 그해 음력 m월 d일에 해당하는 양력 날짜 (윤달 제외)
function lunarToSolar(year, m, d) {
  if (!lunarFmt || lunarFmt.resolvedOptions().calendar !== 'dangi') return null;
  for (let t = new Date(year, 0, 1); t.getFullYear() === year; t = addDays(t, 1)) {
    let mm = '', dd = '';
    for (const p of lunarFmt.formatToParts(t)) { if (p.type === 'month') mm = p.value; else if (p.type === 'day') dd = p.value; }
    if (mm === String(m) && dd === String(d)) return t;
  }
  return null;
}

const cache = {};

// year 의 공휴일: Map('YYYY-MM-DD' → ['설날', ...])
export function holidaysOf(year) {
  if (cache[year]) return cache[year];
  const map = new Map();
  const add = (d, name) => { const k = ymd(d); map.set(k, [...(map.get(k) || []), name]); };
  const singles = []; // 대체공휴일 대상 (하루짜리)
  const periods = []; // 대체공휴일 대상 (설·추석 3일 연휴의 가운데 날)

  for (const [md, name, sub] of SOLAR) {
    const d = new Date(year + '-' + md + 'T00:00:00');
    add(d, name);
    if (sub) singles.push(d);
  }
  const seol = lunarToSolar(year, 1, 1);
  if (seol) { add(addDays(seol, -1), '설날 연휴'); add(seol, '설날'); add(addDays(seol, 1), '설날 연휴'); periods.push(seol); }
  const buddha = lunarToSolar(year, 4, 8);
  if (buddha) { add(buddha, '부처님오신날'); singles.push(buddha); }
  const chuseok = lunarToSolar(year, 8, 15);
  if (chuseok) { add(addDays(chuseok, -1), '추석 연휴'); add(chuseok, '추석'); add(addDays(chuseok, 1), '추석 연휴'); periods.push(chuseok); }
  for (const [k, name] of Object.entries(EXTRA)) if (k.startsWith(year + '-')) add(new Date(k + 'T00:00:00'), name);

  const isOff = d => d.getDay() === 0 || d.getDay() === 6 || map.has(ymd(d));
  const nextWorkday = d => { let t = addDays(d, 1); while (isOff(t)) t = addDays(t, 1); return t; };

  // 날짜별로 "대체공휴일 대상 공휴일이 몇 개, 대체일은 어느 날 뒤에" 를 모은다
  const elig = new Map(); // ymd → { date, n, single, after }
  const mark = (d, after, single) => {
    const k = ymd(d), e = elig.get(k) || { date: d, n: 0, single: false, after: d };
    e.n += 1; e.single = e.single || single; if (after > e.after) e.after = after;
    elig.set(k, e);
  };
  for (const d of singles) mark(d, d, true);
  for (const mid of periods) { const end = addDays(mid, 1); for (const d of [addDays(mid, -1), mid, end]) mark(d, end, false); }

  // 하루에 쉴 수 있는 칸: 평일 1, 일요일 0, 토요일은 설·추석만 있으면 1(토요일은 대체 안 됨) 아니면 0
  // 잃어버린 공휴일 수만큼 대체공휴일 (예: 2025-05-05 어린이날+부처님오신날 → 5/6 하루)
  const subs = [];
  for (const e of [...elig.values()].sort((a, b) => a.date - b.date)) {
    const names = map.get(ymd(e.date)) || [];
    const dow = e.date.getDay();
    const slot = dow === 0 ? 0 : dow === 6 ? (e.single ? 0 : 1) : 1;
    const lost = Math.max(0, Math.min(e.n, names.length - slot));
    for (let i = 0; i < lost; i++) subs.push(e.after);
  }
  for (const after of subs) add(nextWorkday(after), '대체공휴일');

  cache[year] = map;
  return map;
}

export const holidayNames = d => holidaysOf(d.getFullYear()).get(ymd(d)) || [];
