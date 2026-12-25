// 카드·은행 문자에서 금액, 가게, 날짜, 할부를 뽑는다. 문자는 이 기기 안에서만 읽고 어디에도 보내지 않는다.
const ISSUERS = [
  [/KB\]?\s*국민|국민카드|KB/i, '국민'], [/신한/, '신한'], [/삼성/, '삼성'], [/현대/, '현대'], [/롯데/, '롯데'], [/하나/, '하나'],
  [/우리/, '우리'], [/농협|NH/i, '농협'], [/비씨|BC/i, '비씨'], [/씨티/, '씨티'], [/카카오/, '카카오'], [/토스/, '토스'], [/기업|IBK/i, '기업'], [/케이뱅크/, '케이뱅크']
];
const CARD = /[\[(]?\s*(?:KB\]?\s*국민|KB|국민|신한|삼성|현대|롯데|하나|우리|NH\s*농협|NH|농협|비씨|BC|씨티|카카오|토스|IBK\s*기업|IBK|기업|케이)\s*(?:뱅크|은행)?\s*(?:체크|신용)?\s*(?:카드[^\n]{0,12}?승인|카드\s*[\d*]*|(?=[\[(\d*]))\s*[\])]?(?:\([\d*]+\))?/i;

const GUESS = [
  [/스타벅스|커피|카페|이디야|투썸|메가엠지씨|메가MGC|빽다방|컴포즈|할리스|폴바셋|배스킨|던킨|파리바게|뚜레쥬르|베이커리/i, '카페/간식'],
  [/택시|버스|철도|코레일|SRT|티머니|주유|칼텍스|오일뱅크|에너지|주차|하이패스|도로공사|카카오T|교통/i, '교통'],
  [/병원|의원|약국|치과|한의원|안과/i, '의료/건강'],
  [/통신|텔레콤|SKT|LGU|유플러스|관리비|전기|가스|수도/i, '주거/통신'],
  [/CGV|메가박스|롯데시네마|넷플릭스|유튜브|서점|문고|노래/i, '문화/여가'],
  [/다이소|올리브영/i, '생활용품'],
  [/쿠팡(?!이츠)|11번가|G마켓|지마켓|옥션|네이버페이|무신사|백화점|아울렛/i, '쇼핑'],
  [/이마트|홈플러스|롯데마트|하나로|코스트코|마트|GS25|CU|씨유|세븐일레븐|배달|배민|우아한|요기요|쿠팡이츠|식당|김밥|치킨|피자|버거|맥도날드|국밥|분식|갈비|반점/i, '식비']
];
export const guessCat = name => GUESS.find(([re]) => re.test(name))?.[1] || '';

const num = s => Number(s.replace(/\D/g, ''));
const pad = n => String(n).padStart(2, '0');

// today 는 'YYYY-MM-DD'. 읽지 못하면 { err } 를 돌려준다
export function parseSms(raw, today) {
  let s = String(raw || '').normalize('NFC').replace(/\r/g, '').replace(/[＊✱]/g, '*').replace(/[ \t\u00a0]+/g, ' ').trim();
  if (!s) return { err: '복사한 문자가 없어요. 문자를 길게 눌러 복사한 뒤 다시 눌러 주세요.' };
  if ((s.match(/Web\s*발신/gi) || []).length > 1) return { err: '문자는 한 건씩 복사해 주세요.' };
  if (/취소/.test(s)) return { err: '취소 문자예요. 원래 내역을 찾아 삭제해 주세요.' };
  if (/거절|한도\s*초과|잔액\s*부족/.test(s)) return { err: '승인되지 않은 결제 문자예요.' };
  s = s.replace(/\[?\s*Web\s*발신\s*\]?/gi, '\n');

  const issuer = ISSUERS.find(([re]) => re.test(s))?.[1] || '';
  const check = /체크/.test(s);
  // 누적·잔액 같은 금액은 결제 금액이 아니니 먼저 지운다
  s = s.replace(/(?:총\s*)?(?:누적|잔액|잔여|한도|사용\s*가능|포인트|적립)[^\d\n]{0,8}\n?\s*-?[\d,]+\s*(?:원|P|점)?/gi, '\n');

  let a = 0, k = 'out', bank = false;
  const io = /(입금|출금|이체)\s*:?\s*([\d,]+)\s*원?/.exec(s) || /([\d,]+)\s*원?\s*(입금|출금|이체)/.exec(s);
  const won = /(\d[\d,]*)\s*원/.exec(s);
  if (io && /승인/.test(s) === false) {
    const inFirst = /\D/.test(io[1].replace(/,/g, ''));
    a = num(inFirst ? io[2] : io[1]); bank = true;
    k = (inFirst ? io[1] : io[2]) === '입금' ? 'in' : 'out';
    s = s.replace(io[0], '\n');
  } else if (won) { a = num(won[1]); s = s.replace(won[0], '\n'); }
  if (!(a > 0)) return { err: '금액을 찾지 못했어요. 카드 승인 문자인지 확인해 주세요.' };

  // 날짜: 시각이 붙은 것을 먼저 찾는다. 해는 문자에 없으니 오늘보다 뒤면 작년으로 본다
  let d = today, dated = false;
  const dm = /(?:\d{2,4}[\/.-])?(\d{1,2})\s*[\/.월-]\s*(\d{1,2})일?\s*(?:\([가-힣]\))?\s*\d{1,2}:\d{2}(?::\d{2})?/.exec(s) || /(\d{1,2})\s*[\/월]\s*(\d{1,2})일?/.exec(s);
  if (dm) {
    const y = +today.slice(0, 4), mk = yy => yy + '-' + pad(dm[1]) + '-' + pad(dm[2]);
    const v = mk(y) > today ? mk(y - 1) : mk(y), t = new Date(+v.slice(0, 4), dm[1] - 1, +dm[2]);
    if (t.getMonth() === dm[1] - 1 && t.getDate() === +dm[2]) { d = v; dated = true; s = s.replace(dm[0], '\n\u0001\n'); }
  }

  const im = /(\d{1,2})\s*개월/.exec(s), n = im ? Math.max(1, +im[1]) : 1;
  s = s.replace(/\(?\s*(?:할부)?\s*\d{1,2}\s*개월\s*(?:할부)?\s*\)?|\(?\s*일시불\s*\)?/g, '\n')
    .replace(CARD, '\n')
    .replace(/[가-힣]\*+[가-힣]*\s*님?|[가-힣]{2,4}\s*(?:고객)?님/g, '\n') // 이름
    .replace(/[\d*-]*\*[\d*-]*/g, '\n')                                   // 카드·계좌 번호
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, '\n')
    .replace(/[^\n]*(?:https?:|문의)[^\n]*/g, '\n')
    .replace(/(^|[\s\])])(?:체크카드|신용카드|체크|신용|승인|사용|결제|국내|출금|입금|이체)(?=[\s\[(]|$)/gm, '$1\n');
  const pick = t => t.split('\n').map(x => x.replace(/^[\s\/,.:\[\])-]+|[\s\/,.:\[(-]+$/g, '')).find(x => /[가-힣A-Za-z]/.test(x)) || '';
  const [before, after = ''] = s.split('\u0001');
  const t = (pick(after) || pick(before)).slice(0, 100);
  return { k, a, d, dated, t, n, issuer, check, bank };
}
