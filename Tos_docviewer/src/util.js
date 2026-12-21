/* 공통 유틸 · 아이콘 · 시트/토스트 · 다운로드 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function pad2(n) { return String(n).padStart(2, '0'); }

export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function stampCompact(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

export function extOf(name) {
  const m = /\.([^./\\]+)$/.exec(String(name || '').toLowerCase());
  return m ? m[1] : '';
}

export function baseName(name) {
  return String(name || '').replace(/\.[^.]+$/, '');
}

export function fmtBytes(n) {
  if (!n && n !== 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtNum(n, digits = 0) {
  if (!isFinite(n)) return '-';
  return Number(n).toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function timeAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000) return '방금 전';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}분 전`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}시간 전`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

/* ─────────────── SVG 아이콘 ─────────────── */
const I = {
  folder: '<path d="M3 7.5A2 2 0 0 1 5 5.5h4l2 2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M6 2.5h8l4 4v15H6z"/><path d="M14 2.5v4h4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 18 5-5 3.5 3.5L16 13l4 4"/>',
  pdf: '<path d="M6 2.5h8l4 4v15H6z"/><path d="M14 2.5v4h4"/><path d="M8.5 17v-4h1.2a1.5 1.5 0 0 1 0 3H8.5"/><path d="M14.5 13v4"/><path d="M13 15h3"/>',
  dxf: '<path d="M3.5 4.5h17v15h-17z"/><path d="M3.5 9.5h17"/><path d="M9 4.5v15"/><path d="M9 15h11.5"/><circle cx="15.5" cy="12.3" r="1.4"/>',
  doc: '<path d="M6 2.5h8l4 4v15H6z"/><path d="M14 2.5v4h4"/><path d="M9 12h6M9 15.5h6M9 19h4"/>',
  sheet: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M3.5 9.5h17M3.5 15h17M9 4v16M15 4v16"/>',
  txt: '<path d="M5 6V4.5h14V6"/><path d="M12 4.5v15"/><path d="M9 19.5h6"/>',
  pen: '<path d="M3.5 20.5l3.8-.8L20 7a1.6 1.6 0 0 0 0-2.3l-.7-.7A1.6 1.6 0 0 0 17 4L4.3 16.7z"/><path d="m15 6 3 3"/>',
  shapes: '<rect x="3.5" y="9" width="11" height="11" rx="1.5"/><circle cx="16" cy="8.5" r="4.5"/>',
  text: '<path d="M4.5 7V4.5h15V7"/><path d="M12 4.5v15"/><path d="M9 19.5h6"/>',
  ruler: '<path d="M3 17 17 3l4 4L7 21z"/><path d="m7 13 2 2M10.5 9.5l2 2M14 6l2 2"/>',
  hand: '<path d="M12 2.5v19M2.5 12h19"/><path d="m9 5.5 3-3 3 3M9 18.5l3 3 3-3M5.5 9l-3 3 3 3M18.5 9l3 3-3 3"/>',
  eraser: '<path d="M9 20.5 3.6 15.1a1.8 1.8 0 0 1 0-2.6L13.4 2.7a1.8 1.8 0 0 1 2.6 0l4.3 4.3a1.8 1.8 0 0 1 0 2.6L10.5 20.5z"/><path d="m7.7 8.3 7.7 7.7"/><path d="M9 20.5h11"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  trash: '<path d="M3.5 6h17"/><path d="M8.5 6V4h7v2"/><path d="m6.5 6 1 14.5h9L17.5 6"/><path d="M10 10.5v6M14 10.5v6"/>',
  layers: '<path d="M12 3 2.5 8 12 13l9.5-5z"/><path d="m2.5 13 9.5 5 9.5-5"/>',
  contrast: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor" stroke="none"/>',
  download: '<path d="M12 3.5v12"/><path d="m7 11 5 5 5-5"/><path d="M4.5 20.5h15"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrowUp: '<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14"/><path d="m6 13 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.5L19.5 7"/>',
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  tools: '<rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2"/><rect x="13" y="3.5" width="7.5" height="7.5" rx="2"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="2"/><path d="M16.75 13.5v6M13.75 16.5h6"/>',
  book: '<path d="M4 5.5A2 2 0 0 1 6 3.5h14v17H6a2 2 0 0 1-2-2z"/><path d="M4 17.5a2 2 0 0 1 2-2h14"/>',
  merge: '<path d="M8 3.5h7l4 4v9H8z"/><path d="M15 3.5v4h4"/><path d="M5 8.5v12h10"/>',
  sign: '<path d="M3.5 19.5c3-1 4-6 6.5-6s1.5 5 4 5 2.5-4 4.5-4 1.5 3 3 3"/><path d="M4 21.5h16.5"/>',
  stamp: '<circle cx="12" cy="10" r="5.5"/><circle cx="12" cy="10" r="2.2"/><path d="M5 20.5h14"/>',
  write: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/><path d="M4 20h16"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m12.5 6.5 4 4"/>',
  moon: '<path d="M20.5 13.5A8.5 8.5 0 1 1 10.5 3.5a7 7 0 0 0 10 10z"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10.5" rx="2.2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  warning: '<path d="M12 3 2.5 20h19z"/><path d="M12 9.5v5"/><circle cx="12" cy="17.3" r=".6" fill="currentColor"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  chevronR: '<path d="m9 5 7 7-7 7"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  share: '<path d="M12 3v12"/><path d="m8 7 4-4 4 4"/><path d="M5 12v8h14v-8"/>',
  checkSquare: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="m8 12.5 3 3 5.5-6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  grip: '<circle cx="9" cy="6" r="1" fill="currentColor"/><circle cx="15" cy="6" r="1" fill="currentColor"/><circle cx="9" cy="12" r="1" fill="currentColor"/><circle cx="15" cy="12" r="1" fill="currentColor"/><circle cx="9" cy="18" r="1" fill="currentColor"/><circle cx="15" cy="18" r="1" fill="currentColor"/>',
};

export function icon(name, size) {
  const inner = I[name] || I.file;
  const sz = size ? ` style="font-size:${size}px"` : '';
  return `<svg class="ic"${sz} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

/* ─────────────── 토스트 ─────────────── */
export function toast(msg, ms = 2600) {
  const host = document.getElementById('toastHost');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 280); }, ms);
}

/* ─────────────── 바텀 시트 ─────────────── */
let sheetCurrent = null;
export function isSheetOpen() { return !!sheetCurrent; }

export function closeSheet() {
  const host = document.getElementById('sheetHost');
  if (sheetCurrent && typeof sheetCurrent.onClose === 'function') {
    try { sheetCurrent.onClose(); } catch (e) { /* ignore */ }
  }
  sheetCurrent = null;
  if (host) { host.classList.remove('open'); host.innerHTML = ''; }
}

export function openSheet({ title = '', sub = '', body = '', actions = [], onMount = null, dismissible = true, className = '' }) {
  const host = document.getElementById('sheetHost');
  closeSheet();
  host.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'sheet-scrim';
  const sheet = document.createElement('div');
  sheet.className = `sheet ${className}`;
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  const acts = (actions || []).map((a, i) =>
    `<button class="btn ${a.kind || 'secondary'} ${a.sm ? 'sm' : ''}" data-act="${i}">${a.icon ? icon(a.icon) : ''}${esc(a.label)}</button>`
  ).join('');
  sheet.innerHTML = `
    <div class="sheet-grab"></div>
    ${title ? `<h3 class="sheet-title">${esc(title)}</h3>` : ''}
    ${sub ? `<p class="sheet-sub">${esc(sub)}</p>` : ''}
    <div class="sheet-body">${body}</div>
    ${acts ? `<div class="sheet-actions ${acts.length > 1 && (actions[0].kind === 'ghost' || actions.every(a => a.row)) ? 'row' : ''}">${acts}</div>` : ''}
  `;
  const ctx = { sheet, wrap, onClose: null, closed: false };
  sheetCurrent = ctx;
  host.appendChild(wrap);
  host.appendChild(sheet);
  host.classList.add('open');
  if (dismissible) {
    wrap.addEventListener('click', () => closeSheet());
  }
  sheet.querySelectorAll('[data-act]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const a = actions[Number(btn.dataset.act)];
      if (!a) return;
      if (a.onClick) {
        const keep = await a.onClick(ctx, btn);
        if (keep !== true && !a.keepOpen) closeSheet();
      } else if (!a.keepOpen) closeSheet();
    });
  });
  if (onMount) onMount(ctx);
  return ctx;
}

export function confirmSheet({ title, message, okText = '확인', cancelText = '취소', danger = false }) {
  return new Promise(resolve => {
    let answered = false;
    openSheet({
      title,
      sub: message,
      actions: [
        { label: okText, kind: danger ? 'danger' : 'primary', onClick: () => { answered = true; resolve(true); } },
        { label: cancelText, kind: 'secondary', onClick: () => { answered = true; resolve(false); } },
      ],
      onClose: () => { if (!answered) resolve(false); },
    });
  });
}

/* ─────────────── 다운로드 도우미 ─────────────── */
export function anchorDownload(name, href) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { try { a.remove(); } catch (e) {} }, 1500);
}

export function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  anchorDownload(name, url);
  setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 60000);
}

export function downloadDataUrl(name, dataUrl) {
  if (window.AndroidBridge && typeof window.AndroidBridge.saveFile === 'function') {
    // 안드로이드 WebView: 브리지가 다운로드 폴더로 직접 저장한다.
    window.AndroidBridge.saveFile(name, dataUrl);
    return;
  }
  anchorDownload(name, dataUrl);
}

export function downloadBytes(name, bytes, mime = 'application/octet-stream') {
  const blob = new Blob([bytes], { type: mime });
  downloadBlob(name, blob);
}

/* ─────────────── 토스 앱인토스 분석 이벤트 (지원하지 않는 환경에서는 조용히 무시) ─────────────── */
export function logAitEvent(name, params) {
  try { if (window.__aitLog && typeof window.__aitLog.event === 'function') window.__aitLog.event(name, params || {}); } catch (e) { /* ignore */ }
}

export function logAitScreen(name, params) {
  try { if (window.__aitLog && typeof window.__aitLog.screen === 'function') window.__aitLog.screen(name, params || {}); } catch (e) { /* ignore */ }
}

/* 토스 앱(앱인토스) WebView 에서는 브라우저 다운로드가 막히므로 네이티브 저장(File.saveBase64)을 먼저 쓴다.
   지원하지 않는 환경(일반 브라우저·구버전 토스앱·안드로이드 WebView)에서는 false를 돌려 기존 다운로드로 넘긴다. */
export async function tossSaveBase64(name, blob) {
  try {
    if (typeof window === 'undefined' || !window.__appsInTossConstants) return false;
    const loader = window.__fileviewTossModule;
    const mod = loader ? await loader() : null;
    const F = mod && mod.File;
    if (!F || !F.saveBase64) return false;
    let supported = false;
    try { supported = F.saveBase64.isSupported ? !!F.saveBase64.isSupported() : true; } catch (e) { supported = false; }
    if (!supported) return false;
    const dataUrl = await blobToDataURL(blob);
    const comma = dataUrl.indexOf(',');
    const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
    await F.saveBase64({ data: b64, fileName: name, mimeType: blob.type || 'application/octet-stream' });
    return true;
  } catch (e) { return false; }
}

export function dataURLToBytes(dataUrl) {
  const comma = dataUrl.indexOf(',');
  const bin = atob(dataUrl.slice(comma + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToDataUrl(bytes, mime = 'image/png') {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

export function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error || new Error('파일을 읽지 못했어요'));
    fr.readAsDataURL(blob);
  });
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이미지를 불러오지 못했어요'));
    img.src = src;
  });
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise(resolve => {
    if (canvas.toBlob) canvas.toBlob(b => resolve(b), type, quality);
    else resolve(null);
  });
}

export function canvasToDataURL(canvas, type = 'image/png', quality) {
  return canvas.toDataURL(type, quality);
}

/** UTF-8 우선, 실패하면 EUC-KR(CP949) 로 읽는다 (현장 문서·CSV·TXT 대응). */
export function decodeText(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    try { return new TextDecoder('euc-kr').decode(bytes); }
    catch (e2) { return new TextDecoder('utf-8').decode(bytes); }
  }
}

export function readFileBuffer(file) {
  if (file.arrayBuffer) return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error || new Error('파일을 읽지 못했어요'));
    fr.readAsArrayBuffer(file);
  });
}

export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error || new Error('파일을 읽지 못했어요'));
    fr.readAsText(file, 'utf-8');
  });
}

/* 최근 연 파일 기록 (파일 내용은 저장하지 않고 이름·종류만) */
const RECENT_KEY = 'fileview_recent_v1';
export function getRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (e) { return []; }
}
export function addRecent(entry) {
  try {
    const list = getRecent().filter(r => !(r.name === entry.name && r.size === entry.size));
    list.unshift({ ...entry, at: Date.now() });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
  } catch (e) { /* 저장 공간 부족 등은 무시 */ }
}
export function clearRecent() {
  try { localStorage.removeItem(RECENT_KEY); } catch (e) {}
}

export function kindOfExt(ext) {
  ext = (ext || '').toLowerCase();
  if (ext === 'dxf') return 'dxf';
  if (ext === 'dwg') return 'dwg';
  if (ext === 'pdf') return 'pdf';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'image';
  if (ext === 'hwpx') return 'hwpx';
  if (ext === 'hwp') return 'hwp';
  if (ext === 'docx') return 'docx';
  if (ext === 'xlsx' || ext === 'xls') return 'xlsx';
  if (ext === 'csv') return 'csv';
  if (ext === 'txt') return 'txt';
  if (ext === 'md' || ext === 'markdown') return 'md';
  return 'unknown';
}

export const KIND_LABEL = {
  dxf: 'DXF 도면', dwg: 'DWG 도면', pdf: 'PDF', image: '이미지',
  hwpx: 'HWPX 문서', hwp: 'HWP 문서', docx: 'DOCX 문서', xlsx: 'XLSX 시트',
  csv: 'CSV 표', txt: '텍스트', md: '마크다운', unknown: '파일',
};

export function kindIcon(kind) {
  return { dxf: 'dxf', dwg: 'dxf', pdf: 'pdf', image: 'image', hwpx: 'doc', hwp: 'doc', docx: 'doc', xlsx: 'sheet', csv: 'sheet', txt: 'txt', md: 'txt' }[kind] || 'file';
}
