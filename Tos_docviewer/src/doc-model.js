/* 문서 모델 — HWPX · DOCX · XLSX · CSV · TXT · MD 를 공통 블록으로 파싱하고 HTML로 렌더링 */
import { esc, decodeText } from './util.js';

/* ───────────── 인라인 마크다운 ───────────── */
export function mdInlineToHtml(s) {
  let t = esc(String(s == null ? '' : s));
  // 코드
  t = t.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
  // 굵게 / 기울임
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|\s)\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  // 링크 [text](url)
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return t;
}

export function mdInlineToPlain(s) {
  return String(s == null ? '' : s)
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)\*([^*\s][^*]*)\*/g, '$1$2')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 ($2)');
}

/* ───────────── 마크다운 → 블록 ───────────── */
export function parseMarkdown(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  let list = null;
  let inCode = false;
  let code = [];
  let tableRows = null;

  const flushPara = () => {
    if (para.length) {
      blocks.push({ type: 'para', text: para.join('\n'), md: true });
      para = [];
    }
  };
  const flushList = () => { if (list) { blocks.push(list); list = null; } };
  const flushTable = () => {
    if (tableRows && tableRows.length) {
      const clean = tableRows.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r));
      const rows = clean.map(r => {
        const cells = r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => ({ text: c.trim(), colSpan: 1 }));
        return cells;
      }).filter(r => r.length);
      if (rows.length) blocks.push({ type: 'table', rows, md: true });
    }
    tableRows = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\t/g, '  ');
    if (/^```/.test(line.trim())) {
      if (inCode) { blocks.push({ type: 'code', text: code.join('\n') }); code = []; inCode = false; }
      else { flushPara(); flushList(); flushTable(); inCode = true; }
      continue;
    }
    if (inCode) { code.push(raw); continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushPara(); flushList();
      if (!tableRows) tableRows = [];
      tableRows.push(line);
      continue;
    } else if (tableRows) { flushTable(); }

    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) { flushPara(); flushList(); blocks.push({ type: 'heading', level: h[1].length, text: h[2].trim(), md: true }); continue; }
    if (/^\s*([-*_])\s*\1\s*\1[\s-*_]*$/.test(line) || /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushPara(); flushList(); blocks.push({ type: 'hr' }); continue; }
    const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const ordered = !!ol;
      if (!list || list.ordered !== ordered) { flushList(); list = { type: 'list', ordered, items: [] }; }
      list.items.push((ul || ol)[1]);
      continue;
    }
    const bq = /^\s*>\s?(.*)$/.exec(line);
    if (bq) { flushPara(); flushList(); blocks.push({ type: 'quote', text: bq[1], md: true }); continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(line);
  }
  if (inCode) blocks.push({ type: 'code', text: code.join('\n') });
  flushPara(); flushList(); flushTable();
  return blocks;
}

export function parsePlainText(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  const flush = () => { if (para.length) { blocks.push({ type: 'para', text: para.join('\n') }); para = []; } };
  for (const line of lines) {
    if (!line.trim()) { flush(); continue; }
    para.push(line);
  }
  flush();
  return blocks;
}

/* ───────────── XML helpers ───────────── */
function parseXml(str) {
  const dom = new DOMParser().parseFromString(str, 'application/xml');
  const err = dom.getElementsByTagName('parsererror');
  if (err && err.length) {
    const dom2 = new DOMParser().parseFromString(str, 'text/xml');
    if (dom2.getElementsByTagName('parsererror').length) throw new Error('문서 XML을 해석하지 못했어요');
    return dom2.documentElement;
  }
  return dom.documentElement;
}
const ln = (el) => el.localName || String(el.nodeName || '').split(':').pop();
const kids = (el) => Array.from(el.children || []);
function attrAny(el, names) {
  if (!el || !el.attributes) return null;
  for (const a of Array.from(el.attributes)) {
    const local = a.localName || String(a.name).split(':').pop();
    if (names.includes(local)) return a.value;
  }
  return null;
}

/* ───────────── HWPX ───────────── */
function hwpxCellText(tc) {
  const parts = [];
  const walk = (node) => {
    for (const c of kids(node)) {
      const n = ln(c);
      if (n === 'tbl') continue;
      if (n === 'p') {
        let buf = '';
        const w2 = (nn) => {
          for (const cc of kids(nn)) {
            const k = ln(cc);
            if (k === 'tbl') continue;
            if (k === 't') buf += cc.textContent;
            else if (k === 'lineBreak') buf += '\n';
            else if (k === 'tab') buf += '\t';
            else if (k !== 'ctrl') w2(cc);
          }
        };
        w2(c);
        if (buf.trim()) parts.push(buf);
      } else if (n === 't') {
        if (c.textContent) parts.push(c.textContent);
      } else if (n !== 'ctrl' && n !== 'secPr' && n !== 'cellAddr' && n !== 'cellSpan' && n !== 'cellSz') {
        walk(c);
      }
    }
  };
  walk(tc);
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function parseHwpxTable(tbl) {
  const rows = [];
  for (const tr of kids(tbl).filter(c => ln(c) === 'tr')) {
    const row = [];
    for (const tc of kids(tr).filter(c => ln(c) === 'tc')) {
      let colSpan = 1;
      const cs = kids(tc).find(c => ln(c) === 'cellSpan') || (tc.getAttribute && tc.getAttribute('colSpan') ? tc : null);
      if (cs) {
        const v = parseInt(attrAny(cs, ['colSpan']) || cs.getAttribute('colSpan') || '1', 10);
        if (v > 1) colSpan = v;
      }
      row.push({ text: hwpxCellText(tc), colSpan });
    }
    if (row.length) rows.push(row);
  }
  return { type: 'table', rows };
}

function collectHwpxParagraph(p, out) {
  let buf = '';
  const flush = () => {
    const t = buf.replace(/[ \t]+\n/g, '\n').trim();
    if (t) out.push({ type: 'para', text: t });
    buf = '';
  };
  const walk = (node) => {
    for (const c of kids(node)) {
      const n = ln(c);
      if (n === 'tbl') { flush(); out.push(parseHwpxTable(c)); continue; }
      if (n === 't') { buf += c.textContent; continue; }
      if (n === 'lineBreak') { buf += '\n'; continue; }
      if (n === 'tab') { buf += '    '; continue; }
      if (n === 'ctrl' || n === 'secPr') continue;
      if (n === 'p') {
        if (buf && !/\n$/.test(buf)) buf += '\n';
        walk(c);
        continue;
      }
      walk(c);
    }
  };
  walk(p);
  flush();
}

function collectHwpxSection(root, out) {
  for (const c of kids(root)) {
    const n = ln(c);
    if (n === 'p') collectHwpxParagraph(c, out);
    else if (n === 'tbl') out.push(parseHwpxTable(c));
    else if (kids(c).length) collectHwpxSection(c, out);
  }
}

export async function parseHwpx(buffer) {
  if (typeof JSZip === 'undefined') throw new Error('HWPX 해석 모듈을 불러오지 못했어요');
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files).filter(n => /^Contents\/section\d+\.xml$/i.test(n)).sort((a, b) => {
    const na = parseInt((a.match(/(\d+)\.xml$/) || [0, 0])[1], 10);
    const nb = parseInt((b.match(/(\d+)\.xml$/) || [0, 0])[1], 10);
    return na - nb;
  });
  if (!names.length) throw new Error('HWPX 본문(section)을 찾지 못했어요');
  const blocks = [];
  for (const n of names) {
    const xml = await zip.files[n].async('string');
    const root = parseXml(xml);
    collectHwpxSection(root, blocks);
  }
  // 빈 문단(간격)은 스페이서로 바꿔 과도한 여백 방지
  return blocks.length ? blocks : [{ type: 'para', text: '(본문이 비어 있어요)' }];
}

/* ───────────── DOCX ───────────── */
function docxPText(p) {
  let buf = '';
  const walk = (node) => {
    for (const c of kids(node)) {
      const n = ln(c);
      if (n === 't') buf += c.textContent;
      else if (n === 'br' || n === 'cr') buf += '\n';
      else if (n === 'tab') buf += '    ';
      else if (n === 'delText') continue;
      else if (n === 'pPr' || n === 'rPr') continue;
      else walk(c);
    }
  };
  walk(p);
  return buf;
}

function docxCellText(tc) {
  const parts = [];
  const walk = (node) => {
    for (const c of kids(node)) {
      const n = ln(c);
      if (n === 'p') { const t = docxPText(c).trim(); if (t) parts.push(t); }
      else if (n === 'tbl') { /* 중첩 표는 셀 텍스트만 합친다 */ for (const t of Array.from(c.getElementsByTagName('*')).filter(e => ln(e) === 't')) { /* handled below */ } }
      else if (n !== 'tcPr') walk(c);
    }
  };
  walk(tc);
  return parts.join('\n').trim();
}

function parseDocxTable(tbl) {
  const rows = [];
  for (const tr of kids(tbl).filter(c => ln(c) === 'tr')) {
    const row = [];
    for (const tc of kids(tr).filter(c => ln(c) === 'tc')) {
      let colSpan = 1;
      const tcPr = kids(tc).find(c => ln(c) === 'tcPr');
      if (tcPr) {
        const gs = kids(tcPr).find(c => ln(c) === 'gridSpan');
        if (gs) { const v = parseInt(attrAny(gs, ['val']) || '1', 10); if (v > 1) colSpan = v; }
      }
      row.push({ text: docxCellText(tc), colSpan });
    }
    if (row.length) rows.push(row);
  }
  return { type: 'table', rows };
}

export async function parseDocx(buffer) {
  if (typeof JSZip === 'undefined') throw new Error('DOCX 해석 모듈을 불러오지 못했어요');
  const zip = await JSZip.loadAsync(buffer);
  const f = zip.file('word/document.xml');
  if (!f) throw new Error('DOCX 본문(word/document.xml)을 찾지 못했어요');
  const root = parseXml(await f.async('string'));
  const body = kids(root).find(c => ln(c) === 'body');
  if (!body) throw new Error('DOCX 본문을 찾지 못했어요');
  const blocks = [];
  for (const el of kids(body)) {
    const n = ln(el);
    if (n === 'p') {
      const text = docxPText(el).replace(/\t/g, '    ');
      let style = '';
      const pPr = kids(el).find(c => ln(c) === 'pPr');
      if (pPr) {
        const ps = kids(pPr).find(c => ln(c) === 'pStyle');
        if (ps) style = attrAny(ps, ['val']) || '';
      }
      if (!text.trim()) { if (blocks.length && blocks[blocks.length - 1].type !== 'spacer') blocks.push({ type: 'spacer' }); continue; }
      if (/^title$/i.test(style)) blocks.push({ type: 'title', text: text.trim() });
      else if (/^heading\s*1$/i.test(style) || /^heading1$/i.test(style) || /^제목\s*1$/.test(style)) blocks.push({ type: 'heading', level: 1, text: text.trim() });
      else if (/^heading\s*2$/i.test(style) || /^heading2$/i.test(style) || /^제목\s*2$/.test(style)) blocks.push({ type: 'heading', level: 2, text: text.trim() });
      else if (/^heading/i.test(style)) blocks.push({ type: 'heading', level: 3, text: text.trim() });
      else blocks.push({ type: 'para', text });
    } else if (n === 'tbl') {
      blocks.push(parseDocxTable(el));
    }
  }
  return blocks.length ? blocks : [{ type: 'para', text: '(본문이 비어 있어요)' }];
}

/* ───────────── XLSX / CSV ───────────── */
export function parseXlsx(buffer) {
  if (typeof XLSX === 'undefined') throw new Error('XLSX 해석 모듈을 불러오지 못했어요');
  const wb = XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: true });
  return workbookToSheets(wb);
}

export function parseCsvText(text) {
  if (typeof XLSX === 'undefined') throw new Error('CSV 해석 모듈을 불러오지 못했어요');
  const wb = XLSX.read(String(text), { type: 'string', cellDates: true });
  return workbookToSheets(wb);
}

function workbookToSheets(wb) {
  const sheets = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    let rows;
    try { rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false }); }
    catch (e) { rows = []; }
    // 뒤쪽 빈 행 정리
    while (rows.length && rows[rows.length - 1].every(c => c == null || String(c).trim() === '')) rows.pop();
    if (!rows.length) continue;
    const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
    rows = rows.map(r => {
      const out = [];
      for (let i = 0; i < maxCols; i++) out.push({ text: r[i] == null ? '' : String(r[i]), colSpan: 1 });
      return out;
    });
    sheets.push({ name, rows });
  }
  if (!sheets.length) sheets.push({ name: '시트1', rows: [] });
  return sheets;
}

/* ───────────── HTML 렌더링 ───────────── */
export function renderBlocksHtml(blocks) {
  const out = [];
  for (const b of blocks) {
    switch (b.type) {
      case 'title': out.push(`<h2 class="doc-h1">${b.md ? mdInlineToHtml(b.text) : esc(b.text)}</h2>`); break;
      case 'heading':
        out.push(b.level <= 1 ? `<h2>${b.md ? mdInlineToHtml(b.text) : esc(b.text)}</h2>` : `<h3>${b.md ? mdInlineToHtml(b.text) : esc(b.text)}</h3>`);
        break;
      case 'para': out.push(`<p class="para">${b.md ? mdInlineToHtml(b.text) : esc(b.text)}</p>`); break;
      case 'quote': out.push(`<blockquote>${b.md ? mdInlineToHtml(b.text) : esc(b.text)}</blockquote>`); break;
      case 'list':
        out.push(`<${b.ordered ? 'ol' : 'ul'}>${b.items.map(it => `<li>${b.md ? mdInlineToHtml(it) : esc(it)}</li>`).join('')}</${b.ordered ? 'ol' : 'ul'}>`);
        break;
      case 'code': out.push(`<pre><code>${esc(b.text)}</code></pre>`); break;
      case 'hr': out.push('<hr>'); break;
      case 'spacer': out.push('<div style="height:10px"></div>'); break;
      case 'table': out.push(renderTableHtml(b.rows, b.md, b.hwp ? { hwp: true } : null)); break;
      default: break;
    }
  }
  return out.join('\n');
}

export function renderTableHtml(rows, md, opts) {
  if (!rows || !rows.length) return '';
  // 구형 HWP 표: 병합(rowSpan·colSpan)을 그대로 살리고, 병합으로 가려진 자리(hidden)는 건너뛴다.
  if (opts && opts.hwp) {
    const body = rows.map((row) => `<tr>${(row || []).filter((c) => c && !c.hidden).map((c) => {
      const cs = c.colSpan > 1 ? ` colspan="${c.colSpan}"` : '';
      const rs = c.rowSpan > 1 ? ` rowspan="${c.rowSpan}"` : '';
      const txt = esc(String(c.text == null ? '' : c.text)).replace(/\n/g, '<br>');
      return `<td${cs}${rs}>${txt || '&nbsp;'}</td>`;
    }).join('')}</tr>`).join('');
    return `<table class="hwp-table"><tbody>${body}</tbody></table>`;
  }
  const head = rows[0];
  const body = rows.slice(1);
  const cell = (c, tag) => {
    const cs = c.colSpan > 1 ? ` colspan="${c.colSpan}"` : '';
    const txt = md ? mdInlineToHtml(c.text) : esc(c.text);
    return `<${tag}${cs}>${txt || '&nbsp;'}</${tag}>`;
  };
  return `<table><thead><tr>${head.map(c => cell(c, 'th')).join('')}</tr></thead>` +
    (body.length ? `<tbody>${body.map(r => `<tr>${r.map(c => cell(c, 'td')).join('')}</tr>`).join('')}</tbody>` : '') + '</table>';
}

export function renderDocHtml(doc) {
  if (doc.sheets) {
    const tabs = doc.sheets.length > 1
      ? `<div class="doc-tabs">${doc.sheets.map((s, i) => `<button class="doc-tab ${i === 0 ? 'on' : ''}" data-sheet="${i}">${esc(s.name)}</button>`).join('')}</div>`
      : '';
    const tables = doc.sheets.map((s, i) => `
      <div class="doc-sheet" data-sheet="${i}" ${i === 0 ? '' : 'hidden'}>
        ${doc.sheets.length > 1 ? `<p class="doc-sheet-meta">시트 · ${esc(s.name)} · ${s.rows.length}행</p>` : ''}
        ${s.rows.length ? renderTableHtml(s.rows, false) : '<p class="doc-empty">(비어 있는 시트예요)</p>'}
      </div>`).join('');
    return `<h1 class="doc-title">${esc(baseTitle(doc))}</h1><p class="doc-file">${esc(doc.meta || '')}</p>${tabs}${tables}`;
  }
  return `<h1 class="doc-title">${esc(doc.title || '문서')}</h1><p class="doc-file">${esc(doc.meta || '')}</p>` + renderBlocksHtml(doc.blocks || []);
}

function baseTitle(doc) {
  return doc.title || '문서';
}

/** HTML 문서 뷰어에서 시트 탭 클릭 처리 */
export function attachDocTabHandlers(container) {
  container.querySelectorAll('.doc-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = btn.dataset.sheet;
      container.querySelectorAll('.doc-tab').forEach(b => b.classList.toggle('on', b === btn));
      container.querySelectorAll('.doc-sheet').forEach(s => { s.hidden = s.dataset.sheet !== idx; });
      container.closest('.doc-scroll')?.scrollTo({ top: 0 });
    });
  });
}

/** 문서를 PDF 레이아웃용 블록 목록으로 (표는 문자열 셀 배열) */
export function docToPdfBlocks(doc) {
  if (doc.sheets) {
    const blocks = [];
    doc.sheets.forEach((s) => {
      blocks.push({ type: 'heading', level: 1, text: `${doc.sheets.length > 1 ? `시트 · ${s.name}` : (doc.title || '시트')}` });
      blocks.push({ type: 'table', rows: s.rows, plain: true });
      blocks.push({ type: 'spacer' });
    });
    return blocks;
  }
  return (doc.blocks || []).map(b => {
    if (b.type === 'table' && b.hwp && Array.isArray(b.rows)) {
      // PDF 레이아웃은 colSpan만 지원: rowSpan으로 가려진 칸은 빈 칸으로 펴서 행을 맞춘다.
      const rows = b.rows.map((row) => (row || []).map((c) => (c && !c.hidden) ? { text: String(c.text == null ? '' : c.text), colSpan: c.colSpan || 1 } : { text: '', colSpan: 1 }));
      return { type: 'table', rows, md: false };
    }
    return { ...b, md: !!b.md };
  });
}
