/* ─────────────────────────────────────────────────────────────
   fileview-server — 파일뷰(FileView) 홈서버 (포트 3002)
   · Tos_docviewer 빌드(dist) → public/ 정적 서빙
   · POST /api/convert/hwp          구형 .hwp → 문단·표 구조 JSON(+HTML)
   · POST /api/convert/pdf-to-docx  PDF → 편집 가능한 .docx 파일
   · POST /api/convert/dwg          .dwg → .dxf 텍스트 (LibreDWG WASM)
   · GET  /health                   상태 확인
   업로드 파일은 메모리에서만 처리하고 임시 파일을 만들지 않는다(최대 30MB).
   ───────────────────────────────────────────────────────────── */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertHwp } from './lib/hwp.js';
import { convertPdfToDocx } from './lib/pdf-to-docx.js';
import { convertDwgToDxf, warmupDwg } from './lib/dwg.js';
import { ConvertError } from './lib/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 3002;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_UPLOAD_BYTES = Math.max(1024 * 1024, Number(process.env.MAX_UPLOAD_MB || 30) * 1024 * 1024);
const MAX_DXF_BYTES = 80 * 1024 * 1024;
const SERVICE_VERSION = '1.1.1';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.dxf': 'application/dxf; charset=utf-8', '.pdf': 'application/pdf',
};

/* ───────────── 공통 도우미 ───────────── */
function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-File-Name');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-FileView-Meta, Content-Length');
  res.setHeader('Access-Control-Max-Age', '86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { ok: false, error: code, message });
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limit) {
        settled = true;
        reject(new ConvertError('payload_too_large', `파일이 너무 커요. 최대 ${Math.round(limit / 1024 / 1024)}MB까지 변환할 수 있어요.`, 413));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!settled) { settled = true; reject(e); } });
    req.on('aborted', () => { if (!settled) { settled = true; reject(new ConvertError('upload_aborted', '업로드가 중간에 끊겼어요.', 400)); } });
  });
}

function fileNameFrom(req, url) {
  let raw = url.searchParams.get('name') || req.headers['x-file-name'] || '';
  try { raw = decodeURIComponent(String(raw)); } catch (e) { /* 원문 유지 */ }
  raw = String(raw).replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/]/g, '_').trim();
  return raw.slice(0, 180);
}

function baseNameNoExt(name) {
  const b = path.basename(String(name || ''));
  const i = b.lastIndexOf('.');
  return (i > 0 ? b.slice(0, i) : b).trim() || '문서';
}

function contentDispositionAsciiName(name, ext) {
  // 헤더는 ASCII만 안전: 한글은 filename* (UTF-8) 로, ASCII 이름은 fallback 으로 함께 보낸다.
  const base = baseNameNoExt(name).replace(/[^\w.\- ]+/g, '').trim().slice(0, 60) || 'fileview';
  const utf = encodeURIComponent(baseNameNoExt(name) + ext).replace(/['()]/g, escape);
  return `attachment; filename="${base}${ext}"; filename*=UTF-8\'\'${utf}`;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function hwpBlocksHtml(blocks) {
  const out = [];
  for (const b of blocks) {
    if (!b) continue;
    if (b.type === 'para') out.push(`<p>${escapeHtml(b.text).replace(/\n/g, '<br>')}</p>`);
    else if (b.type === 'spacer') out.push('<div style="height:10px"></div>');
    else if (b.type === 'table' && Array.isArray(b.rows)) {
      const rows = b.rows.map((row) => `<tr>${row.filter((c) => !c.hidden).map((c) => {
        const cs = c.colSpan > 1 ? ` colspan="${c.colSpan}"` : '';
        const rs = c.rowSpan > 1 ? ` rowspan="${c.rowSpan}"` : '';
        return `<td${cs}${rs}>${escapeHtml(String(c.text || '')).replace(/\n/g, '<br>') || '&nbsp;'}</td>`;
      }).join('')}</tr>`).join('');
      out.push(`<table border="1" cellspacing="0" cellpadding="4">${rows}</table>`);
    }
  }
  return `<div class="hwp-doc">${out.join('\n')}</div>`;
}

/* ───────────── 변환 API ───────────── */
async function handleHwp(req, res, url) {
  const fileName = fileNameFrom(req, url);
  const body = await readBody(req, MAX_UPLOAD_BYTES);
  if (!body.length) throw new ConvertError('empty_body', '파일 내용이 비어 있어요. 구형 한글(.hwp) 파일을 보내 주세요.', 400);
  const result = await convertHwp(body);
  const payload = {
    ok: true,
    format: 'hwp',
    fileName,
    blocks: result.blocks,
    text: result.text,
    html: hwpBlocksHtml(result.blocks),
    meta: { ...result.meta, fileName },
  };
  console.log(`[hwp] ${fileName || '(이름 없음)'} ${body.length}B → 문단 ${result.meta.paragraphs} · 표 ${result.meta.tables} · 글자 ${result.meta.chars} (${result.meta.version})`);
  sendJson(res, 200, payload);
}

async function handlePdfToDocx(req, res, url) {
  const fileName = fileNameFrom(req, url);
  const body = await readBody(req, MAX_UPLOAD_BYTES);
  if (!body.length) throw new ConvertError('empty_body', '파일 내용이 비어 있어요. PDF 파일을 보내 주세요.', 400);
  const { buffer, meta } = await convertPdfToDocx(body, fileName);
  const outName = `${baseNameNoExt(fileName || '문서')}.docx`;
  const metaB64 = Buffer.from(JSON.stringify({ ...meta, fileName: outName }), 'utf8').toString('base64');
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME['.docx']);
  res.setHeader('Content-Length', buffer.length);
  res.setHeader('Content-Disposition', contentDispositionAsciiName(fileName || '문서', '.docx'));
  res.setHeader('X-FileView-Meta', metaB64);
  res.setHeader('Cache-Control', 'no-store');
  res.end(buffer);
  console.log(`[pdf-to-docx] ${fileName || '(이름 없음)'} ${body.length}B → ${outName} ${buffer.length}B · ${meta.pages}쪽 ${meta.paragraphs}문단 ${meta.chars}자`);
}

async function handleDwg(req, res, url) {
  const fileName = fileNameFrom(req, url);
  const body = await readBody(req, MAX_UPLOAD_BYTES);
  if (!body.length) throw new ConvertError('empty_body', '파일 내용이 비어 있어요. AutoCAD(.dwg) 도면 파일을 보내 주세요.', 400);
  const result = await convertDwgToDxf(body, fileName);
  if (Buffer.byteLength(result.dxf, 'utf8') > MAX_DXF_BYTES) {
    throw new ConvertError('dxf_too_large', '도면이 너무 커서 웹에서 열 수 있는 크기를 넘었어요. 캐드 프로그램에서 DXF나 PDF로 나눠 저장해 열어 주세요.', 422);
  }
  console.log(`[dwg] ${fileName || '(이름 없음)'} ${body.length}B → DXF ${result.meta.dxfBytes}B · 도형 ${result.meta.entities}개 (${result.meta.sourceVersionLabel})`);
  if ((url.searchParams.get('format') || '').toLowerCase() === 'dxf') {
    const dxfBuf = Buffer.from(result.dxf, 'utf8');
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME['.dxf']);
    res.setHeader('Content-Length', dxfBuf.length);
    res.setHeader('Content-Disposition', `inline; filename="${(baseNameNoExt(fileName || '도면').replace(/[^\w.\- ]+/g, '') || 'drawing')}.dxf"`);
    res.setHeader('X-FileView-Meta', Buffer.from(JSON.stringify(result.meta), 'utf8').toString('base64'));
    res.setHeader('Cache-Control', 'no-store');
    res.end(dxfBuf);
    return;
  }
  sendJson(res, 200, { ok: true, format: 'dxf', fileName, dxf: result.dxf, meta: result.meta });
}

/* ───────────── 정적 웹 서빙 (public/) ───────────── */
async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('Allow', 'GET, HEAD');
    res.end('Method Not Allowed');
    return;
  }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch (e) { res.statusCode = 400; res.end('Bad Request'); return; }
  if (rel === '/' || rel === '') rel = '/index.html';
  // 경로 탈출 차단: public 폴더 밖으로 나가는 요청은 403
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.statusCode = 403; res.end('Forbidden'); return;
  }
  let stat = null;
  try { stat = await fsp.stat(filePath); } catch (e) { stat = null; }
  let target = filePath;
  if (stat && stat.isDirectory()) { target = path.join(filePath, 'index.html'); try { stat = await fsp.stat(target); } catch (e) { stat = null; } }
  if (!stat || !stat.isFile()) {
    // 확장자가 없는 경로는 index.html 로 폴백, 파일 경로는 404
    if (!path.extname(rel)) {
      target = path.join(PUBLIC_DIR, 'index.html');
      try { stat = await fsp.stat(target); } catch (e) { stat = null; }
    }
    if (!stat || !stat.isFile()) { res.statusCode = 404; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.end('찾을 수 없어요'); return; }
  }
  const ext = path.extname(target).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const isHtml = ext === '.html' || ext === '.htm';
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (isHtml) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
  } else {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) { res.statusCode = 304; res.end(); return; }
  }
  res.setHeader('Content-Length', stat.size);
  res.statusCode = 200;
  if (req.method === 'HEAD') { res.end(); return; }
  await new Promise((resolve) => {
    const stream = fs.createReadStream(target);
    stream.on('error', () => { try { res.destroy(); } catch (e) {} resolve(); });
    stream.on('end', resolve);
    res.on('close', resolve);
    stream.pipe(res);
  });
}

/* ───────────── 요청 라우팅 ───────────── */
async function handle(req, res) {
  const t0 = Date.now();
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { res.statusCode = 400; res.end('Bad Request'); return; }
  const p = url.pathname;
  const isApi = p.startsWith('/api/') || p === '/api';
  if (isApi) setCors(res);

  res.on('finish', () => {
    if (p === '/health' && res.statusCode === 200) return; // 상태 폴링 로그는 남기지 않는다
    console.log(`[${new Date().toISOString()}] ${req.method} ${p} → ${res.statusCode} (${Date.now() - t0}ms)`);
  });

  try {
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }

    if (p === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      sendJson(res, 200, {
        ok: true, service: 'fileview-server', version: SERVICE_VERSION,
        features: ['hwp', 'pdf-to-docx', 'dwg'],
        limits: { maxUploadMB: Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) },
        time: new Date().toISOString(),
      });
      return;
    }

    if (p === '/api/convert/hwp') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST, OPTIONS'); sendError(res, 405, 'method_not_allowed', 'POST 요청만 지원해요.'); return; }
      await handleHwp(req, res, url); return;
    }
    if (p === '/api/convert/pdf-to-docx') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST, OPTIONS'); sendError(res, 405, 'method_not_allowed', 'POST 요청만 지원해요.'); return; }
      await handlePdfToDocx(req, res, url); return;
    }
    if (p === '/api/convert/dwg') {
      if (req.method !== 'POST') { res.setHeader('Allow', 'POST, OPTIONS'); sendError(res, 405, 'method_not_allowed', 'POST 요청만 지원해요.'); return; }
      await handleDwg(req, res, url); return;
    }
    if (isApi) {
      sendError(res, 404, 'not_found', '없는 API 주소예요.');
      return;
    }
    await serveStatic(req, res, url);
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch (err) {} return; }
    if (e instanceof ConvertError) {
      sendError(res, e.status || 422, e.code || 'convert_failed', e.message);
    } else {
      console.error('[오류]', e && e.stack ? e.stack : e);
      sendError(res, 500, 'internal_error', '서버에서 처리하는 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.');
    }
  }
}

const server = http.createServer((req, res) => { handle(req, res); });
server.requestTimeout = 120000;
server.headersTimeout = 65000;
// DWG WASM 엔진을 부팅 때 미리 초기화해 둔다(첫 요청 지연·초기화 순서 문제 방지).
try {
  await warmupDwg();
  console.log('[fileview-server] DWG 변환 엔진(LibreDWG WASM) 준비 완료');
} catch (e) {
  console.warn('[fileview-server] DWG 엔진 초기화 실패 — 첫 변환 요청 때 다시 시도합니다:', e && e.message);
}
server.listen(PORT, HOST, () => {
  console.log(`[fileview-server v${SERVICE_VERSION}] http://${HOST}:${PORT} · public=${PUBLIC_DIR} · 최대 업로드 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`);
});
process.on('SIGTERM', () => { console.log('[fileview-server] SIGTERM → 종료'); server.close(() => process.exit(0)); });
process.on('uncaughtException', (e) => { console.error('[uncaughtException]', e && e.stack ? e.stack : e); });
process.on('unhandledRejection', (e) => { console.error('[unhandledRejection]', e && e.stack ? e.stack : e); });
