// 엑셀(.xlsx) 파일을 만든다. 외부 라이브러리 없이 이 기기 안에서만 만든다.
// 칸: 글자·숫자 그대로, 또는 { v: 값, s: 모양 }. 글자는 언제나 글자로 들어가 수식으로 실행되지 않는다.
const S = { text: 0, head: 1, won: 2, date: 3, bold: 4, wonBold: 5, title: 6, pct: 7, pctBold: 8 };
const enc = new TextEncoder();
const xml = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const col = i => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26);
export const xDate = d => ({ v: Math.round((Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8)) - Date.UTC(1899, 11, 30)) / 86400000), s: 'date' });

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// 압축하지 않는 zip
function zip(files) {
  const parts = [], dir = []; let at = 0, dirLen = 0;
  for (const [name, text] of files) {
    const n = enc.encode(name), b = enc.encode(text), crc = crc32(b);
    const head = (sig, size, central) => {
      const v = new DataView(new ArrayBuffer(size)); let p = 0;
      const u2 = x => { v.setUint16(p, x, true); p += 2; }, u4 = x => { v.setUint32(p, x, true); p += 4; };
      u4(sig); if (central) u2(20);
      u2(20); u2(0x0800); u2(0); u2(0); u2(0x21); u4(crc); u4(b.length); u4(b.length); u2(n.length); u2(0);
      if (central) { u2(0); u2(0); u2(0); u4(0); u4(at); }
      return new Uint8Array(v.buffer);
    };
    dir.push(head(0x02014b50, 46, true), n); dirLen += 46 + n.length;
    parts.push(head(0x04034b50, 30, false), n, b); at += 30 + n.length + b.length;
  }
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, dirLen, true); e.setUint32(16, at, true);
  return [...parts, ...dir, new Uint8Array(e.buffer)];
}

// sheets: [{ name, widths: [], rows: [[칸]], head: 제목줄 번호(그 줄까지 고정하고 거르기 단추를 단다) }]
export function makeXlsx(sheets) {
  const H = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', P = 'http://schemas.openxmlformats.org/package/2006';
  const sheet = ({ widths, rows, head }, i) => {
    const cell = (c, x, y) => {
      if (c === '' || c == null) return '';
      const { v, s = typeof c === 'number' ? 'won' : 'text' } = typeof c === 'object' ? c : { v: c }, at = ' r="' + col(x) + (y + 1) + '" s="' + S[s] + '"';
      return typeof v === 'number' ? '<c' + at + '><v>' + v + '</v></c>' : '<c' + at + ' t="inlineStr"><is><t xml:space="preserve">' + xml(v) + '</t></is></c>';
    };
    return H + '<worksheet xmlns="' + M + '"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"' + (i ? '' : ' tabSelected="1"') + '>' +
      (head ? '<pane ySplit="' + head + '" topLeftCell="A' + (head + 1) + '" activePane="bottomLeft" state="frozen"/>' : '') + '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/>' +
      '<cols>' + widths.map((w, k) => '<col min="' + (k + 1) + '" max="' + (k + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols>' +
      '<sheetData>' + rows.map((r, y) => '<row r="' + (y + 1) + '">' + r.map((c, x) => cell(c, x, y)).join('') + '</row>').join('') + '</sheetData>' +
      (head ? '<autoFilter ref="A' + head + ':' + col(widths.length - 1) + Math.max(rows.length, head) + '"/>' : '') +
      '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="' + (widths.length > 7 ? 'landscape' : 'portrait') + '" fitToWidth="1" fitToHeight="0"/></worksheet>';
  };
  const font = (x = '', sz = 11) => '<font>' + x + '<sz val="' + sz + '"/>' + (x.includes('color') ? '' : '<color rgb="FF10141F"/>') + '<name val="맑은 고딕"/></font>';
  const xf = (num, f, fill = 0, border = 1, al = '') => '<xf numFmtId="' + num + '" fontId="' + f + '" fillId="' + fill + '" borderId="' + border + '" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"' + (al ? ' applyAlignment="1"><alignment horizontal="' + al + '"/></xf>' : '/>');
  const side = t => '<' + t + ' style="thin"><color rgb="FFDDDFE6"/></' + t + '>';
  const styles = H + '<styleSheet xmlns="' + M + '"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>' +
    '<fonts count="4">' + font() + '<font><b/><sz val="11"/><color rgb="FFD9BC82"/><name val="맑은 고딕"/></font>' + font('<b/>') + font('<b/>', 15) + '</fonts>' +
    '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' + ['FF141A2B', 'FFFBF6EA'].map(c => '<fill><patternFill patternType="solid"><fgColor rgb="' + c + '"/><bgColor indexed="64"/></patternFill></fill>').join('') + '</fills>' +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>' + ['left', 'right', 'top', 'bottom'].map(side).join('') + '<diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="9">' + xf(0, 0) + xf(0, 1, 2, 1, 'center') + xf(3, 0) + xf(164, 0, 0, 1, 'center') + xf(0, 2, 3) + xf(3, 2, 3) + xf(0, 3, 0, 0) + xf(9, 0) + xf(9, 2, 3) + '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const names = sheets.map((s, i) => s.head ? '<definedName name="_xlnm._FilterDatabase" localSheetId="' + i + '" hidden="1">\'' + xml(s.name) + '\'!$A$' + s.head + ':$' + col(s.widths.length - 1) + '$' + Math.max(s.rows.length, s.head) + '</definedName>' : '').join('');
  const T = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  return zip([
    ['[Content_Types].xml', H + '<Types xmlns="' + P + '/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' + T + 'sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="' + T + 'styles+xml"/>' + sheets.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + T + 'worksheet+xml"/>').join('') + '</Types>'],
    ['_rels/.rels', H + '<Relationships xmlns="' + P + '/relationships"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', H + '<workbook xmlns="' + M + '" xmlns:r="' + R + '"><sheets>' + sheets.map((s, i) => '<sheet name="' + xml(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets>' + (names ? '<definedNames>' + names + '</definedNames>' : '') + '</workbook>'],
    ['xl/_rels/workbook.xml.rels', H + '<Relationships xmlns="' + P + '/relationships">' + sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + R + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') + '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + R + '/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', styles],
    ...sheets.map((s, i) => ['xl/worksheets/sheet' + (i + 1) + '.xml', sheet(s, i)])
  ]);
}

const KIND = { out: '지출', in: '수입' };
const sum = (l, k) => l.reduce((s, o) => s + (!k || o.k === k ? o.a : 0), 0);
const group = (l, key) => { const m = new Map(); for (const o of l) m.set(o[key] || '(없음)', [...(m.get(o[key] || '(없음)') || []), o]); return [...m].sort((a, b) => sum(b[1]) - sum(a[1])); };
const b = (v, s = 'bold') => ({ v, s }), h = v => ({ v, s: 'head' });

// list: 내보낼 내역(날짜순). month 가 0 이면 한 해 전체
export function ledgerBook(list, year, month) {
  const inc = sum(list, 'in'), out = sum(list, 'out'), who = new Set(list.map(o => o.byName).filter(Boolean)).size > 0;
  const period = year + '년' + (month ? ' ' + month + '월' : ''), rate = (i, o) => i > 0 ? (i - o) / i : '';
  const heads = ['날짜', '구분', '분류', '내역', '수입', '지출', '결제수단', '할부', '비고', ...(who ? ['입력한 사람'] : [])];
  const detail = {
    name: '내역', head: 1, widths: [13, 8, 14, 30, 14, 14, 16, 10, 26, ...(who ? [14] : [])],
    rows: [heads.map(h), ...list.map(o => [xDate(o.d), KIND[o.k], o.c, o.t, o.k === 'in' ? o.a : '', o.k === 'out' ? o.a : '', o.p, o.gn > 1 ? o.gi + '/' + o.gn : '', o.m, ...(who ? [o.byName] : [])])]
  };
  const part = (title, k, key) => {
    const l = list.filter(o => o.k === k), t = sum(l);
    return l.length ? [[], [h(title), h('건수'), h('금액'), h('비율')], ...group(l, key).map(([n, x]) => [n, x.length, sum(x), { v: sum(x) / t, s: 'pct' }]), [b('합계'), b(l.length, 'wonBold'), b(t, 'wonBold'), b(1, 'pctBold')]] : [];
  };
  const summary = {
    name: '요약', widths: [22, 14, 16, 12],
    rows: [[{ v: '뽀뽀머니 ' + period, s: 'title' }], [], [h('수입'), h('지출'), h('잔액'), h('저축률')], [b(inc, 'wonBold'), b(out, 'wonBold'), b(inc - out, 'wonBold'), inc ? b(rate(inc, out), 'pctBold') : b('-')],
      ...part('지출 분류', 'out', 'c'), ...part('수입 분류', 'in', 'c'), ...part('지출 결제수단', 'out', 'p')]
  };
  if (month) return [summary, detail];
  const ms = Array.from({ length: 12 }, (_, i) => list.filter(o => +o.d.slice(5, 7) === i + 1));
  const monthly = {
    name: '월별', widths: [10, 16, 16, 16, 12],
    rows: [['월', '수입', '지출', '잔액', '저축률'].map(h), ...ms.map((l, i) => { const a = sum(l, 'in'), c = sum(l, 'out'); return [(i + 1) + '월', a, c, a - c, a ? { v: rate(a, c), s: 'pct' } : '-']; }), [b('합계'), b(inc, 'wonBold'), b(out, 'wonBold'), b(inc - out, 'wonBold'), inc ? b(rate(inc, out), 'pctBold') : b('-')]]
  };
  const matrix = {
    name: '분류별 지출', widths: [18, 15, ...Array(12).fill(12)],
    rows: [['분류', '합계', ...ms.map((_, i) => (i + 1) + '월')].map(h), ...group(list.filter(o => o.k === 'out'), 'c').map(([n, x]) => [n, b(sum(x), 'wonBold'), ...ms.map((_, i) => sum(x.filter(o => +o.d.slice(5, 7) === i + 1)))]), [b('합계'), b(out, 'wonBold'), ...ms.map(l => b(sum(l, 'out'), 'wonBold'))]]
  };
  return [summary, monthly, matrix, detail];
}
