/* PDF → 편집 가능한 Word(.docx) 변환
 * - 텍스트 추출: pdfjs-dist (Mozilla PDF.js, Node 레거시 빌드)
 * - 문서 생성: docx (Office Open XML)
 * 스캔 이미지만 있는 PDF처럼 추출할 글자가 없으면 명확한 한국어 사유와 함께 실패한다. */
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Document, Packer, Paragraph, TextRun, PageBreak, HeadingLevel, AlignmentType, Footer, PageNumber } from 'docx';
import { ConvertError } from './errors.js';

// pdfjs-dist는 첫 PDF 변환 요청 때 동적으로 불러온다(DWG WASM 초기화 순서 보호).
let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs').catch((e) => { pdfjsPromise = null; throw e; });
  return pdfjsPromise;
}

const require = createRequire(import.meta.url);
const PDFJS_DIR = path.dirname(require.resolve('pdfjs-dist/package.json'));
const STANDARD_FONTS_URL = pathToFileURL(path.join(PDFJS_DIR, 'standard_fonts') + path.sep).href;

const FONT = { ascii: 'Malgun Gothic', eastAsia: 'Malgun Gothic', hAnsi: 'Malgun Gothic', cs: 'Malgun Gothic' };
const LIST_RE = /^([•·▪◦□■○●※]|[-*–—]\s|\d+[.)]\s|\d+\s*[-–]\s?[가-힣]|[①-⑳]|[가-힣][.)]\s|제\s*\d+\s*[장절항])/;

/* 한 페이지의 텍스트 아이템 → 줄(Line) 목록 */
function itemsToLines(items) {
  const lines = [];
  for (const it of items) {
    if (!it || typeof it.str !== 'string' || !it.str.length) continue;
    const tr = it.transform || [1, 0, 0, 1, 0, 0];
    const x = Number(tr[4]) || 0;
    const y = Number(tr[5]) || 0;
    const fs = Math.hypot(tr[2], tr[3]) || Math.abs(fsOf(it)) || 10;
    const w = Number(it.width) || 0;
    const str = it.str.replace(/\u00a0/g, ' ');
    const tol = Math.max(1, fs * 0.45);
    let line = null;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 6; i--) {
      if (Math.abs(lines[i].y - y) <= tol) { line = lines[i]; break; }
    }
    if (!line) {
      line = { y, fs, items: [], text: '', x1: x, x2: x + w };
      lines.push(line);
    }
    line.items.push({ x, w, str, fs });
    line.x1 = Math.min(line.x1, x);
    line.x2 = Math.max(line.x2, x + w);
  }
  const out = [];
  for (const ln of lines) {
    ln.items.sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd = null;
    for (const it of ln.items) {
      if (prevEnd != null) {
        const gap = it.x - prevEnd;
        if ((gap > it.fs * 0.28 || gap < -it.fs * 1.5) && !/\s$/.test(text) && !/^\s/.test(it.str)) text += ' ';
      }
      text += it.str;
      prevEnd = it.x + it.w;
    }
    text = text.replace(/[ \t]+/g, ' ').trim();
    if (!text) continue;
    const fsW = ln.items.reduce((s, it) => s + it.fs * Math.max(1, it.str.trim().length), 0);
    const lenW = ln.items.reduce((s, it) => s + Math.max(1, it.str.trim().length), 0);
    out.push({ text, y: ln.y, fs: lenW ? fsW / lenW : ln.fs, x1: ln.x1, x2: ln.x2 });
  }
  return out;
}
function fsOf(it) { return Number(it.height) || 0; }

function weightedMedian(values, weights) {
  if (!values.length) return 0;
  const arr = values.map((v, i) => ({ v, w: weights[i] || 1 })).sort((a, b) => a.v - b.v);
  const total = arr.reduce((s, x) => s + x.w, 0);
  let acc = 0;
  for (const x of arr) { acc += x.w; if (acc >= total / 2) return x.v; }
  return arr[arr.length - 1].v;
}

/* 줄 목록 → 문단 목록 (문단 구분 · 제목 판별) */
function linesToParagraphs(lines) {
  if (!lines.length) return [];
  const bodyFs = weightedMedian(lines.map((l) => l.fs), lines.map((l) => Math.max(1, l.text.length))) || 10;
  const pageRight = lines.reduce((m, l) => Math.max(m, l.x2), 0);
  const paras = [];
  let cur = null;
  for (const ln of lines) {
    const isHeading = ln.fs >= bodyFs * 1.3 && ln.text.length <= 90;
    let newPara = !cur;
    if (cur && !newPara) {
      const gap = cur.lastY - ln.y;
      const prev = cur.lastLine;
      if (cur.heading || isHeading) newPara = true;
      else if (gap > bodyFs * 2.0 || gap < -bodyFs * 0.5) newPara = true;
      else if (LIST_RE.test(ln.text)) newPara = true;
      else if (prev && prev.x2 < pageRight - bodyFs * 2.5 && prev.text.length < 70) newPara = true;
    }
    if (newPara) {
      if (cur) paras.push(cur);
      cur = { text: ln.text, heading: isHeading, lastY: ln.y, lastLine: ln };
    } else {
      const prevText = cur.text;
      const joinSpace = !/\s$/.test(prevText) && !/^\s/.test(ln.text);
      cur.text = prevText + (joinSpace ? ' ' : '') + ln.text;
      cur.lastY = ln.y;
      cur.lastLine = ln;
    }
  }
  if (cur) paras.push(cur);
  return paras.map((p) => ({ text: p.text, heading: p.heading }));
}

function multiLineRuns(text, opts = {}) {
  const parts = String(text || '').split('\n');
  const runs = [];
  parts.forEach((line, i) => {
    if (i > 0) runs.push(new TextRun({ break: 1 }));
    runs.push(new TextRun({ text: line, font: FONT, size: opts.size || 22, bold: !!opts.bold, color: opts.color || '1F2937' }));
  });
  return runs;
}

export async function convertPdfToDocx(buffer, fileName = '') {
  if (!buffer || buffer.length < 8) {
    throw new ConvertError('pdf_empty', '파일이 비어 있어요. PDF 파일인지 확인해 주세요.', 400);
  }
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new ConvertError('pdf_invalid', '올바른 PDF 파일이 아니에요. 파일 앞부분에 %PDF 서명이 없어요.', 400);
  }

  let pdfjs;
  try { pdfjs = await loadPdfjs(); } catch (e) { throw new ConvertError('pdf_engine_failed', 'PDF 해석 모듈을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.', 500); }

  let pdf;
  try {
    const task = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      standardFontDataUrl: STANDARD_FONTS_URL,
      verbosity: 0,
    });
    pdf = await task.promise;
  } catch (e) {
    const name = e && e.name;
    if (name === 'PasswordException' || /password/i.test(String(e && e.message))) {
      throw new ConvertError('pdf_encrypted', '암호가 걸린 PDF예요. 암호를 푼 뒤 다시 시도해 주세요.', 422);
    }
    throw new ConvertError('pdf_invalid', 'PDF를 열지 못했어요. 손상되었거나 암호가 걸린 파일일 수 있어요.', 422);
  }

  const numPages = pdf.numPages || 0;
  if (!numPages) {
    try { await pdf.destroy(); } catch (e) {}
    throw new ConvertError('pdf_invalid', 'PDF에 페이지가 없어요.', 422);
  }
  if (numPages > 800) {
    try { await pdf.destroy(); } catch (e) {}
    throw new ConvertError('pdf_too_many_pages', `페이지가 너무 많아요(${numPages}쪽). 800쪽 이하의 PDF만 변환할 수 있어요.`, 422);
  }

  const pages = [];
  let totalChars = 0, totalParas = 0;
  try {
    for (let i = 1; i <= numPages; i++) {
      const page = await pdf.getPage(i);
      const tc = await page.getTextContent();
      const lines = itemsToLines((tc && tc.items) || []);
      const paragraphs = linesToParagraphs(lines);
      const chars = paragraphs.reduce((s, p) => s + p.text.replace(/\s/g, '').length, 0);
      totalChars += chars;
      totalParas += paragraphs.length;
      pages.push({ page: i, paragraphs, chars });
      try { page.cleanup(); } catch (e) {}
    }
  } catch (e) {
    throw new ConvertError('pdf_extract_failed', 'PDF에서 글자를 읽는 중 문제가 생겼어요. 손상된 PDF일 수 있어요.', 422);
  } finally {
    try { await pdf.destroy(); } catch (e) {}
  }

  if (totalChars === 0) {
    throw new ConvertError(
      'pdf_no_text',
      '텍스트 정보가 없는 이미지(스캔) PDF라 Word로 변환할 수 없어요. 글자를 선택·복사할 수 있는 PDF만 변환할 수 있습니다.',
      422
    );
  }

  const children = [];
  pages.forEach((pg, idx) => {
    if (idx > 0) children.push(new Paragraph({ children: [new PageBreak()] }));
    if (!pg.paragraphs.length) {
      children.push(new Paragraph({ children: [new TextRun({ text: '(이 페이지에는 추출된 글자가 없습니다)', font: FONT, size: 20, color: '9CA3AF', italics: true })] }));
      return;
    }
    for (const p of pg.paragraphs) {
      if (p.heading) {
        children.push(new Paragraph({
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 200, after: 100 },
          children: multiLineRuns(p.text, { size: 28, bold: true, color: '1D4ED8' }),
        }));
      } else {
        children.push(new Paragraph({
          spacing: { after: 120, line: 300 },
          alignment: AlignmentType.LEFT,
          children: multiLineRuns(p.text, { size: 22 }),
        }));
      }
    }
  });

  const baseTitle = String(fileName || 'PDF 문서').replace(/\.pdf$/i, '') || 'PDF 문서';
  const doc = new Document({
    creator: '파일뷰 (FileView)',
    title: baseTitle,
    description: 'FileView PDF → Word(.docx) 변환 문서',
    styles: {
      default: {
        document: { run: { font: FONT, size: 22 }, paragraph: { spacing: { line: 300, after: 120 } } },
        heading2: { run: { font: FONT, size: 28, bold: true, color: '1D4ED8' }, paragraph: { spacing: { before: 200, after: 100 } } },
      },
    },
    sections: [{
      properties: {},
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [new TextRun({ children: ['페이지 ', PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES], font: FONT, size: 16, color: '94A3B8' })],
          })],
        }),
      },
      children,
    }],
  });

  const out = await Packer.toBuffer(doc);
  return {
    buffer: Buffer.isBuffer(out) ? out : Buffer.from(out),
    meta: {
      pages: numPages,
      paragraphs: totalParas,
      chars: totalChars,
      pagesWithText: pages.filter((p) => p.chars > 0).length,
      fileName: baseTitle,
    },
  };
}
