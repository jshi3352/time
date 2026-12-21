/* 파일뷰 홈서버 변환 API 클라이언트 (v1.1.0)
   - 웹(filevew.apexscalping.com · 로컬 개발)에서는 같은 오리진의 /api/...
   - 토스 미니앱 · 안드로이드 WebView 에서는 https://filevew.apexscalping.com/api/...
   서버는 업로드한 파일을 메모리에서만 변환하고 저장하지 않는다. */

export const SERVER_ORIGIN = 'https://filevew.apexscalping.com';
const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function resolveApiBase(loc) {
  if (typeof window !== 'undefined' && window.__FILEVIEW_API_BASE__ != null) {
    return String(window.__FILEVIEW_API_BASE__).replace(/\/+$/, '');
  }
  let l = loc || (typeof location !== 'undefined' ? location : null);
  if (!l) return SERVER_ORIGIN;
  try {
    const q = new URLSearchParams(l.search || '');
    const forced = q.get('api');
    if (forced) return forced === 'same' ? '' : String(forced).replace(/\/+$/, '');
  } catch (e) { /* 무시 */ }
  if (l.protocol === 'http:' || l.protocol === 'https:') {
    const h = String(l.hostname || '').toLowerCase();
    if (h === 'filevew.apexscalping.com' || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return '';
  }
  // apps-in-toss://, file://, https://appassets.androidplatform.net 등 웹 밖 실행 환경
  return SERVER_ORIGIN;
}

export const API_BASE = resolveApiBase();

export function apiUrl(pathname) {
  return `${API_BASE}${pathname.startsWith('/') ? pathname : '/' + pathname}`;
}

export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

async function parseError(res) {
  let j = null;
  try { j = await res.json(); } catch (e) { j = null; }
  if (j && j.message) return new ApiError(j.error || 'server_error', j.message, res.status);
  if (res.status === 413) return new ApiError('payload_too_large', '파일이 너무 커요. 최대 30MB까지 변환할 수 있어요.', 413);
  return new ApiError('http_' + res.status, `서버가 변환을 처리하지 못했어요 (${res.status}).`, res.status);
}

async function postBinary(pathname, blob, name, { timeoutMs = 120000, accept = 'application/json' } = {}) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs) : null;
  const url = apiUrl(pathname) + (pathname.includes('?') ? '&' : '?') + 'name=' + encodeURIComponent(name || '');
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(name || '') },
      body: blob,
      signal: ctrl ? ctrl.signal : undefined,
      mode: API_BASE ? 'cors' : 'same-origin',
      credentials: 'omit',
    });
  } catch (e) {
    if (timer) clearTimeout(timer);
    if (e && e.name === 'AbortError') throw new ApiError('timeout', '서버 응답이 늦어지고 있어요. 인터넷 연결을 확인하고 잠시 뒤 다시 시도해 주세요.', 0);
    throw new ApiError('network', '홈서버에 연결하지 못했어요. 인터넷 연결을 확인하고 잠시 뒤 다시 시도해 주세요.', 0);
  }
  if (timer) clearTimeout(timer);
  if (!res.ok) throw await parseError(res);
  return res;
}

function decodeMetaHeader(res) {
  try {
    const b64 = res.headers.get('X-FileView-Meta') || '';
    if (!b64) return {};
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch (e) { return {}; }
}

/** 구형 HWP → { ok, blocks, text, html, meta } */
export async function apiConvertHwp(buffer, name) {
  const blob = buffer instanceof Blob ? buffer : new Blob([buffer], { type: 'application/octet-stream' });
  const res = await postBinary('/api/convert/hwp', blob, name, { accept: 'application/json' });
  return res.json();
}

/** DWG → { ok, dxf, meta } */
export async function apiConvertDwg(buffer, name) {
  const blob = buffer instanceof Blob ? buffer : new Blob([buffer], { type: 'application/octet-stream' });
  const res = await postBinary('/api/convert/dwg', blob, name, { accept: 'application/json' });
  return res.json();
}

/** PDF → { blob(.docx), meta, fileName } */
export async function apiConvertPdfToDocx(fileOrBlob, name) {
  const fileName = name || (fileOrBlob && fileOrBlob.name) || '문서.pdf';
  const blob = fileOrBlob instanceof Blob ? fileOrBlob : new Blob([fileOrBlob], { type: 'application/pdf' });
  const res = await postBinary('/api/convert/pdf-to-docx', blob, fileName, { accept: MIME_DOCX });
  const out = await res.blob();
  const meta = decodeMetaHeader(res);
  const base = fileName.replace(/\.[^.]+$/, '') || '문서';
  return { blob: out, meta, fileName: meta.fileName || (base + '.docx') };
}

/** GET /health — 앱/테스트에서 서버 상태 확인용 */
export async function apiHealth() {
  try {
    const res = await fetch(apiUrl('/health'), { method: 'GET', mode: API_BASE ? 'cors' : 'same-origin', credentials: 'omit' });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) { return null; }
}
