/* 구형 한글(.hwp, HWP 5.0 OLE2 바이너리) → 문단·표 구조 JSON 변환
 * 라이브러리: hwp-convert (rhwp 파서 구조를 TypeScript로 포팅한 HWP 5.0 파서, MIT)
 * 암호화된 문서 · 배포용(ViewText) · HWP 3.0 은 라이브러리가 명시적 오류를 던진다. */
import {
  detectFormat, parseHwp, hwpToText,
  HwpEncryptedError, HwpUnsupportedError, HwpInvalidFormatError,
} from 'hwp-convert';
import { ConvertError } from './errors.js';

function cleanText(s) {
  return String(s == null ? '' : s)
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n');
}

function cellText(cell) {
  const paras = Array.isArray(cell && cell.paragraphs) ? cell.paragraphs : [];
  const parts = [];
  for (const p of paras) {
    const t = cleanText(p && p.text).trim();
    if (t) parts.push(t);
  }
  return parts.join('\n').trim();
}

function tableToBlock(tbl) {
  const rowCount = Math.max(0, Math.min(2000, Number(tbl.rowCount) || 0));
  const colCount = Math.max(0, Math.min(200, Number(tbl.colCount) || 0));
  if (!rowCount || !colCount) return null;
  const grid = Array.from({ length: rowCount }, () => Array(colCount).fill(null));
  for (const c of Array.isArray(tbl.cells) ? tbl.cells : []) {
    if (!c) continue;
    const r = Number(c.row), col = Number(c.col);
    if (!(r >= 0 && r < rowCount && col >= 0 && col < colCount)) continue;
    grid[r][col] = {
      text: cellText(c),
      colSpan: Math.max(1, Math.min(colCount - col, Number(c.colSpan) || 1)),
      rowSpan: Math.max(1, Math.min(rowCount - r, Number(c.rowSpan) || 1)),
    };
  }
  // 병합으로 비어 있는 자리는 hidden 셀로 채워 행을 사각형으로 만든다(화면에서는 건너뛴다).
  const rows = grid.map((row) => row.map((cell) => cell || { text: '', colSpan: 1, rowSpan: 1, hidden: true }));
  return { type: 'table', rows, hwp: true };
}

function safeParas(paras, out, stats) {
  for (const p of Array.isArray(paras) ? paras : []) {
    if (!p) continue;
    const text = cleanText(p.text).replace(/[ \t]+\n/g, '\n').trim();
    let addedInline = false;
    if (text) {
      out.push({ type: 'para', text });
      stats.paragraphs++;
      stats.chars += text.replace(/\s/g, '').length;
      addedInline = true;
    }
    for (const c of Array.isArray(p.controls) ? p.controls : []) {
      if (!c) continue;
      if (c.kind === 'table') {
        const block = tableToBlock(c);
        if (block) {
          out.push(block);
          stats.tables++;
          stats.chars += block.rows.reduce((s, row) => s + row.reduce((t, cell) => t + (cell.hidden ? 0 : cell.text.replace(/\s/g, '').length), 0), 0);
          addedInline = true;
        }
      } else if (c.kind === 'equation' && c.script) {
        out.push({ type: 'para', text: `[수식] ${cleanText(c.script)}` });
        stats.equations = (stats.equations || 0) + 1;
        addedInline = true;
      } else if (c.kind === 'picture') {
        stats.pictures = (stats.pictures || 0) + 1;
      }
    }
    if (!addedInline) {
      if (out.length && out[out.length - 1].type !== 'spacer') out.push({ type: 'spacer' });
    }
  }
}

export async function convertHwp(buffer) {
  if (!buffer || buffer.length < 8) {
    throw new ConvertError('hwp_empty', '파일이 비어 있어요. 구형 한글(.hwp) 파일인지 확인해 주세요.', 400);
  }
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let fmt = 'unknown';
  try { fmt = detectFormat(bytes); } catch (e) { fmt = 'unknown'; }
  if (fmt !== 'hwp') {
    if (fmt === 'hwp3') {
      throw new ConvertError('hwp_unsupported', '한글 3.0 이하의 아주 오래된 HWP 문서는 지원하지 않아요. 한글에서 HWPX 또는 PDF로 저장해 열어 주세요.', 422);
    }
    if (fmt === 'hwpx') {
      throw new ConvertError('hwp_invalid', '이 파일은 구형 .hwp가 아니라 새 한글 문서(.hwpx)예요. 파일뷰에서 바로 열 수 있어요.', 400);
    }
    throw new ConvertError('hwp_invalid', '올바른 구형 한글(.hwp, HWP 5.0) 파일이 아니에요. 파일이 손상되었거나 다른 형식일 수 있어요.', 400);
  }
  let doc;
  try {
    doc = parseHwp(bytes);
  } catch (e) {
    if (e instanceof HwpEncryptedError || (e && e.name === 'HwpEncryptedError')) {
      throw new ConvertError('hwp_encrypted', '암호가 걸린 HWP 문서는 열 수 없어요. 한글에서 암호를 푼 뒤 다시 저장해 주세요.', 422);
    }
    if (e instanceof HwpUnsupportedError || (e && e.name === 'HwpUnsupportedError')) {
      throw new ConvertError('hwp_unsupported', '배포용(보안) HWP 문서는 지원하지 않아요. 한글에서 "다른 이름으로 저장 → HWPX"로 저장한 뒤 열어 주세요.', 422);
    }
    if (e instanceof HwpInvalidFormatError || (e && e.name === 'HwpInvalidFormatError')) {
      throw new ConvertError('hwp_invalid', 'HWP 문서 구조를 해석하지 못했어요. 파일이 손상되었을 수 있어요.', 422);
    }
    throw new ConvertError('hwp_parse_failed', 'HWP 문서를 해석하는 중 문제가 생겼어요. 파일이 손상되었거나 지원하지 않는 구조일 수 있어요.', 422);
  }

  const stats = { paragraphs: 0, tables: 0, chars: 0, pictures: 0, equations: 0, sections: 0 };
  const blocks = [];
  const sections = Array.isArray(doc.sections) ? doc.sections : [];
  stats.sections = sections.length;
  sections.forEach((sec, si) => {
    if (si > 0 && blocks.length && blocks[blocks.length - 1].type !== 'spacer') blocks.push({ type: 'spacer' });
    safeParas(sec && sec.paragraphs, blocks, stats);
  });
  while (blocks.length && blocks[blocks.length - 1].type === 'spacer') blocks.pop();
  if (!blocks.length) blocks.push({ type: 'para', text: '(본문이 비어 있어요)' });

  let text = '';
  try { text = cleanText(await hwpToText(bytes, { paragraphSeparator: '\n', sectionSeparator: '\n\n' })).trim(); } catch (e) { text = ''; }

  const v = (doc.header && doc.header.version) || {};
  const version = [v.major, v.minor, v.revision, v.build].filter((x) => x != null).join('.') || '5.0';
  const distribution = !!(doc.header && doc.header.flags && doc.header.flags.distribution);

  return {
    ok: true,
    format: 'hwp',
    blocks,
    text: text.slice(0, 200000),
    meta: {
      version,
      distribution,
      sections: stats.sections,
      paragraphs: stats.paragraphs,
      tables: stats.tables,
      pictures: stats.pictures,
      equations: stats.equations,
      chars: stats.chars,
    },
  };
}
