/* 문서 블록 → 한글 글꼴을 포함한 A4 PDF (pdf-lib + fontkit, 오프라인) */
import { mdInlineToPlain } from './doc-model.js';
import { KS_CHARS, FULL_CHARS } from './font-charset.js';

const A4 = { w: 595.28, h: 841.89 };
const M = { l: 50, r: 50, t: 54, b: 54 };

const FONT_FILES = {
  ks: './vendor/fonts/NotoSansKR-KS.ttf',       // KS X 1001 한글 2,350자 + 기호 (566KB)
  full: './vendor/fonts/NotoSansKR-DocViewer.ttf', // 모든 한글 음절 11,172자 + 기호 (2.6MB)
};
const _fontBytes = {};
const _charSets = {};

function charSet(kind) {
  if (!_charSets[kind]) _charSets[kind] = new Set(Array.from(kind === 'ks' ? KS_CHARS : FULL_CHARS));
  return _charSets[kind];
}

export async function loadKoreanFontBytes(kind = 'ks') {
  if (_fontBytes[kind]) return _fontBytes[kind];
  const res = await fetch(FONT_FILES[kind]);
  if (!res.ok) throw new Error('한글 글꼴 파일을 불러오지 못했어요');
  _fontBytes[kind] = new Uint8Array(await res.arrayBuffer());
  return _fontBytes[kind];
}

/**
 * pdf-lib 1.17 의 폰트 부분집합(subset:true)은 글리프가 많은 한글 글꼴에서 일부 글자가 빠지는 문제가 있어,
 * 미리 만들어 둔 경량 한글 글꼴을 통째로(subset:false) 넣는다. 대부분의 문서는 KS X 1001(566KB)만으로 충분하고,
 * 그 밖의 희귀 음절이 들어 있으면 전체 음절 글꼴(2.6MB)로 자동 전환한다.
 */
export function pickFontKind(allText) {
  const ks = charSet('ks');
  for (const ch of Array.from(allText)) {
    if (ch === '\n' || ch === '\r' || ch === '\t') continue;
    if (!ks.has(ch)) return 'full';
  }
  return 'ks';
}

function sanitizeStr(str, set) {
  let out = '';
  for (const ch of Array.from(String(str == null ? '' : str))) {
    if (ch === '\n' || ch === '\r' || ch === '\t' || set.has(ch)) out += ch;
    else if (ch.trim() === '') out += ' ';
    else out += '□';
  }
  return out;
}

function collectBlockText(blocks) {
  const parts = [];
  for (const b of blocks || []) {
    if (b.text) parts.push(b.text);
    if (b.items) parts.push(...b.items);
    if (b.rows) for (const r of b.rows) for (const c of r) parts.push(c && typeof c === 'object' ? c.text : c);
  }
  return parts.map(x => String(x == null ? '' : x)).join('');
}

function sanitizeBlocks(blocks, set) {
  const conv = (s) => sanitizeStr(s, set);
  return (blocks || []).map(b => {
    const nb = { ...b };
    if (nb.text != null) nb.text = conv(nb.text);
    if (nb.items) nb.items = nb.items.map(conv);
    if (nb.rows) nb.rows = nb.rows.map(r => r.map(c => (c && typeof c === 'object') ? { ...c, text: conv(c.text) } : conv(c)));
    return nb;
  });
}

export async function createPdfWithKoreanFont(kind = 'ks') {
  const { PDFDocument } = window.PDFLib;
  const doc = await PDFDocument.create();
  const fk = window.fontkit || (typeof fontkit !== 'undefined' ? fontkit : null);
  if (!fk) throw new Error('글꼴 모듈을 불러오지 못했어요');
  doc.registerFontkit(fk);
  const font = await doc.embedFont(await loadKoreanFontBytes(kind), { subset: false });
  return { doc, font };
}

function tokenize(para) {
  return para.match(/[A-Za-z0-9@._+\-\/:]+|\s+|[\s\S]/gu) || [para];
}

export function wrapText(font, text, size, maxW) {
  const out = [];
  for (const paraRaw of String(text == null ? '' : text).split('\n')) {
    const para = paraRaw.replace(/\t/g, '    ');
    if (!para) { out.push(''); continue; }
    const tokens = tokenize(para);
    let line = '';
    for (const tk of tokens) {
      if (/^\s+$/.test(tk) && !line) continue;
      if (font.widthOfTextAtSize(line + tk, size) <= maxW) { line += tk; continue; }
      if (line) {
        out.push(line.replace(/\s+$/, ''));
        line = '';
        if (/^\s+$/.test(tk)) continue;
      }
      if (font.widthOfTextAtSize(tk, size) > maxW) {
        let part = '';
        for (const ch of Array.from(tk)) {
          if (part && font.widthOfTextAtSize(part + ch, size) > maxW) { out.push(part); part = ''; }
          part += ch;
        }
        line = part;
      } else {
        line = tk;
      }
    }
    out.push(line.replace(/\s+$/, ''));
  }
  return out;
}

function normCells(row) {
  return (row || []).map(c => (c && typeof c === 'object') ? { text: String(c.text == null ? '' : c.text), colSpan: c.colSpan || 1 } : { text: String(c == null ? '' : c), colSpan: 1 });
}

/**
 * blocks 를 A4 PDF 로 조판한다.
 * block.type: title | heading | para | quote | list | code | hr | spacer | table
 * opts: { footer: '문서 이름', plainMd: true }
 */
export async function blocksToPdfBytes(blocksRaw, opts = {}) {
  const { PDFDocument, rgb } = window.PDFLib;
  // 본문에 들어 있는 글자에 맞는 글꼴을 고르고, 글꼴이 없는 글자는 □ 로 바꾼다.
  const fullText = collectBlockText(blocksRaw) + String(opts.footer || '');
  const fontKind = pickFontKind(fullText);
  const blocks = sanitizeBlocks(blocksRaw, charSet(fontKind));
  opts = { ...opts, footer: sanitizeStr(opts.footer || '', charSet(fontKind)) };
  const { doc, font } = await createPdfWithKoreanFont(fontKind);
  const W = A4.w, H = A4.h;
  const maxW = W - M.l - M.r;

  const ink = rgb(0.07, 0.11, 0.17);
  const body = rgb(0.14, 0.19, 0.26);
  const muted = rgb(0.45, 0.51, 0.6);
  const lineCol = rgb(0.82, 0.86, 0.91);
  const quoteBar = rgb(0.145, 0.388, 0.92);
  const headFill = rgb(0.92, 0.95, 0.985);
  const codeFill = rgb(0.955, 0.965, 0.98);

  const st = { page: null, y: 0, pages: [] };
  const newPage = () => {
    st.page = doc.addPage([W, H]);
    st.pages.push(st.page);
    st.y = M.t;
  };
  newPage();

  const tx = (text, x, yTop, size, color = body) => {
    if (!text) return;
    st.page.drawText(String(text), { x, y: H - yTop - size, size, font, color });
  };
  const ensure = (h) => { if (st.y + h > H - M.b) newPage(); };

  const drawWrapped = (text, size, lineH, color, x = M.l, width = maxW, gapAfter = 0) => {
    const lines = wrapText(font, text, size, width);
    for (const lnText of lines) {
      ensure(lineH);
      if (lnText) tx(lnText, x, st.y, size, color);
      st.y += lineH;
    }
    st.y += gapAfter;
  };

  const drawTable = (rowsRaw) => {
    const rows = (rowsRaw || []).map(normCells).filter(r => r.length);
    if (!rows.length) return;
    // 열 수 계산
    let nCols = 1;
    for (const r of rows) nCols = Math.max(nCols, r.reduce((s, c) => s + c.colSpan, 0));
    const widths = new Array(nCols).fill(40);
    // 각 열의 자연 너비(한 줄 기준, 최대 190pt)
    for (const r of rows) {
      let ci = 0;
      for (const c of r) {
        if (c.colSpan === 1) {
          const first = c.text.split('\n')[0] || '';
          const w = Math.min(190, Math.max(36, font.widthOfTextAtSize(first, 9.5) + 14));
          if (w > widths[ci]) widths[ci] = w;
        }
        ci += c.colSpan;
      }
    }
    const sum = widths.reduce((a, b) => a + b, 0);
    let scaleW = 1;
    if (sum > maxW) scaleW = maxW / sum;
    else if (sum < maxW) scaleW = maxW / sum; // 남는 너비를 비례 배분해 표를 꽉 채운다
    for (let i = 0; i < nCols; i++) widths[i] *= scaleW;

    const size = 9.5, lineH = 13.5, padX = 5, padY = 5;
    // 셀 줄바꿈을 먼저 계산해 행 높이를 구한다 (페이지 넘김 판단에 쓴다)
    const layoutRow = (r) => {
      const cells = [];
      let ci = 0;
      for (const c of r) {
        const colSpan = Math.max(1, c.colSpan);
        const w = widths.slice(ci, ci + colSpan).reduce((a, b) => a + b, 0);
        const lines = wrapText(font, c.text, size, Math.max(20, w - padX * 2));
        cells.push({ ci, colSpan, w, lines });
        ci += colSpan;
      }
      const maxLines = cells.reduce((m, c) => Math.max(m, c.lines.length), 1);
      return { cells, rowH: maxLines * lineH + padY * 2 };
    };
    const drawRowLayout = (lay, isHeader) => {
      const { cells, rowH } = lay;
      const yTop = st.y;
      // 배경/테두리
      if (isHeader) st.page.drawRectangle({ x: M.l, y: H - yTop - rowH, width: maxW, height: rowH, color: headFill });
      for (const c of cells) {
        const x = M.l + widths.slice(0, c.ci).reduce((a, b) => a + b, 0);
        st.page.drawRectangle({ x, y: H - yTop - rowH, width: c.w, height: rowH, borderColor: lineCol, borderWidth: 0.6 });
        let ty = yTop + padY;
        for (const l of c.lines) {
          if (l) tx(l, x + padX, ty, size, isHeader ? ink : body);
          ty += lineH;
        }
      }
      st.y += rowH;
    };
    const headLayout = layoutRow(rows[0]);
    for (let ri = 0; ri < rows.length; ri++) {
      const lay = ri === 0 ? headLayout : layoutRow(rows[ri]);
      // 남은 공간이 부족하면 새 페이지로 넘긴다. 본문 행이면 머리글을 다시 그리고, 행은 딱 한 번만 그린다.
      if (st.y + lay.rowH > H - M.b) {
        newPage();
        if (ri !== 0) drawRowLayout(headLayout, true);
      }
      drawRowLayout(lay, ri === 0);
    }
    st.y += 10;
  };

  for (const b of blocks || []) {
    switch (b.type) {
      case 'title': {
        const size = 21, lineH = 30;
        const text = mdInlineToPlain(b.text || '');
        ensure(lineH + 14);
        st.y += 2;
        for (const l of wrapText(font, text, size, maxW)) { ensure(lineH); tx(l, M.l, st.y, size, ink); st.y += lineH; }
        st.y += 4;
        st.page.drawLine({ start: { x: M.l, y: H - st.y }, end: { x: W - M.r, y: H - st.y }, thickness: 1.6, color: ink });
        st.y += 16;
        break;
      }
      case 'heading': {
        const size = b.level <= 1 ? 15.5 : 13;
        const lineH = size * 1.5;
        st.y += 9;
        ensure(lineH);
        drawWrapped(mdInlineToPlain(b.text || ''), size, lineH, ink, M.l, maxW, 4);
        break;
      }
      case 'para': {
        const text = b.md ? mdInlineToPlain(b.text || '') : (b.text || '');
        drawWrapped(text, 10.5, 16.5, body, M.l, maxW, 6);
        break;
      }
      case 'meta': {
        drawWrapped(b.text || '', 10, 15, muted, M.l, maxW, 10);
        break;
      }
      case 'quote': {
        const size = 10.5, lineH = 16.5;
        const lines = wrapText(font, mdInlineToPlain(b.text || ''), size, maxW - 14);
        const startY = st.y;
        for (const l of lines) { ensure(lineH); if (l) tx(l, M.l + 12, st.y, size, muted); st.y += lineH; }
        st.page.drawRectangle({ x: M.l, y: H - st.y, width: 2.5, height: Math.max(4, st.y - startY), color: quoteBar });
        st.y += 8;
        break;
      }
      case 'list': {
        const size = 10.5, lineH = 16.5;
        const items = b.items || [];
        items.forEach((it, i) => {
          const prefix = b.ordered ? `${i + 1}.` : '•';
          const text = b.md ? mdInlineToPlain(it) : it;
          const lines = wrapText(font, text, size, maxW - 16);
          lines.forEach((l, li) => {
            ensure(lineH);
            if (li === 0) tx(prefix, M.l + 2, st.y, size, b.ordered ? body : quoteBar);
            if (l) tx(l, M.l + 16, st.y, size, body);
            st.y += lineH;
          });
        });
        st.y += 6;
        break;
      }
      case 'code': {
        const size = 9, lineH = 13;
        const lines = String(b.text || '').split('\n');
        const wrapped = [];
        for (const l of lines) {
          const ws = wrapText(font, l || ' ', size, maxW - 20);
          wrapped.push(...(ws.length ? ws : ['']));
        }
        let i = 0;
        while (i < wrapped.length) {
          ensure(20);
          const remain = Math.floor((H - M.b - st.y - 10) / lineH);
          const chunk = wrapped.slice(i, i + Math.max(1, remain));
          const boxH = chunk.length * lineH + 14;
          st.page.drawRectangle({ x: M.l, y: H - st.y - boxH, width: maxW, height: boxH, color: codeFill, borderColor: lineCol, borderWidth: 0.5 });
          let ty = st.y + 7;
          for (const l of chunk) { if (l) tx(l, M.l + 10, ty, size, ink); ty += lineH; }
          st.y += boxH + 4;
          i += chunk.length;
          if (i < wrapped.length) newPage();
        }
        st.y += 6;
        break;
      }
      case 'hr': {
        st.y += 6; ensure(6);
        st.page.drawLine({ start: { x: M.l, y: H - st.y }, end: { x: W - M.r, y: H - st.y }, thickness: 0.8, color: lineCol });
        st.y += 10;
        break;
      }
      case 'spacer': st.y += 8; break;
      case 'table': drawTable(b.rows); break;
      default: break;
    }
  }

  // 꼬리말: 페이지 번호 + 문서 이름
  const total = st.pages.length;
  const footText = opts.footer ? String(opts.footer).slice(0, 60) : '';
  st.pages.forEach((pg, i) => {
    const num = `${i + 1} / ${total}`;
    const wNum = font.widthOfTextAtSize(num, 8.5);
    pg.drawText(num, { x: (W - wNum) / 2, y: H - H + 28, size: 8.5, font, color: muted });
    if (footText) pg.drawText(footText, { x: M.l, y: 28, size: 8.5, font, color: muted });
  });

  return await doc.save();
}
