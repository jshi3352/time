/* 뷰어 — DXF/이미지/PDF 캔버스 뷰어 + 마킹 + 비례 치수 측정 + 내보내기(PNG/PDF) + 문서(HTML) 뷰어/알림 */
import {
  $, esc, toast, openSheet, closeSheet, isSheetOpen, confirmSheet, downloadBlob, blobToDataURL,
  loadImage, canvasToBlob, dataURLToBytes, icon, baseName, fmtBytes, fmtNum, KIND_LABEL,
  logAitEvent, tossSaveBase64,
} from './util.js';
import { parseDxfBuffer, drawDxf, dxfTheme, layerColor } from './dxf.js';
import { blocksToPdfBytes } from './pdf-layout.js';
import { docToPdfBlocks, renderDocHtml, attachDocTabHandlers, parseMarkdown, parsePlainText } from './doc-model.js';

const PDF_RENDER_SCALE = 2.4;
const FONT_STACK = "-apple-system,'Apple SD Gothic Neo','Noto Sans KR','Noto Sans CJK KR','Malgun Gothic',sans-serif";
const DXF_FONT = "system-ui,'Apple SD Gothic Neo','Noto Sans KR','Noto Sans CJK KR','Malgun Gothic',sans-serif";
const COLORS = [
  { name: '빨강', hex: '#EF4444' },
  { name: '파랑', hex: '#3B82F6' },
  { name: '노랑', hex: '#FACC15' },
  { name: '검정', hex: '#1F2937' },
];
const TOOL_DEFS = [
  { id: 'hand', label: '이동', icon: 'hand' },
  { id: 'pen', label: '펜', icon: 'pen' },
  { id: 'shape', label: '도형', icon: 'shapes' },
  { id: 'text', label: '메모', icon: 'text' },
  { id: 'eraser', label: '지우개', icon: 'eraser' },
  { id: 'measure', label: '치수', icon: 'ruler' },
];
// 메모 글자 크기 4단계 + PDF 원본 크기(orig) — 화면·PNG·PDF 모두 같은 배율로 그려진다.
const MEMO_BASE_PX = 15;
const MEMO_SIZES = [
  { id: 'sm', label: '작게', mul: 0.72 },
  { id: 'md', label: '보통', mul: 1.0 },
  { id: 'lg', label: '크게', mul: 1.6 },
  { id: 'xl', label: '아주 크게', mul: 2.3 },
  { id: 'orig', label: '원본 크기', mul: null },
];
function memoSizeDef(id) { return MEMO_SIZES.find(s => s.id === id) || MEMO_SIZES[1]; }
// 지우개(화이트 덮어쓰기) 덮개 색 — 자동(주변색)은 드래그한 사각형 둘레 픽셀의 중앙값으로 정한다.
const ERASER_MODES = [
  { id: 'auto', label: '자동(주변색)' },
  { id: 'white', label: '흰색', hex: '#FFFFFF' },
  { id: 'dark', label: '어두운색', hex: '#0B1220' },
];
const ERASE_DARK_HEX = '#0B1220';
// 메모 글자 두께 3단계 — 입력 시트 미리보기 · 캔버스 · PNG/PDF 저장 모두 같은 두께로 그려진다.
// css: 글꼴 굵기, stroke: 글자 크기 대비 외곽선 두께(0이면 외곽선 없음), strokeAlpha: 어두운 외곽선(배경과 무관하게 또렷하게), previewStroke: 시트 미리보기용 같은 색 외곽선(px)
const MEMO_WEIGHTS = [
  { id: 'thin', label: '얇게', css: 300, stroke: 0, strokeAlpha: 0, previewStroke: 0 },
  { id: 'normal', label: '보통', css: 500, stroke: 0.02, strokeAlpha: 0.26, previewStroke: 0.2 },
  { id: 'bold', label: '굵게', css: 800, stroke: 0.13, strokeAlpha: 0.72, previewStroke: 0.8 },
];
function memoWeightDef(id) { return MEMO_WEIGHTS.find(w => w.id === id) || MEMO_WEIGHTS[1]; }

const V = {
  open: false, mode: null, kind: null, name: '', size: 0,
  bytes: null, blobUrl: null,
  content: { w: 0, h: 0 },
  view: { s: 1, tx: 0, ty: 0 },
  fitS: 1, refS: 1,
  cssW: 0, cssH: 0, dpr: 1,
  annos: [], annosByPage: {}, draft: null,
  dxf: null, bg: 'dark', layerVisible: {}, layersOpen: false,
  img: null,
  pdf: { doc: null, numPages: 0, pageIndex: 0, pages: [] },
  doc: null, rawText: '', editable: false, editing: false,
  tool: 'hand', color: COLORS[0].hex, penSize: 3, shape: 'rect', memoSize: 'md', memoWeight: 'normal',
  eraserMode: 'white', memoOrigAdjust: 0,
  scale: null, pendingP1: null,
  pointers: new Map(), gesture: null,
  hintTimer: null, rafId: 0, dragPdfItem: null,
  busy: false,
  search: defaultSearchState(),
  pdfTextCache: {},
};

function defaultSearchState() {
  return { open: false, query: '', matches: [], index: -1, busy: false, searched: false, navigated: false, hasText: null, noText: false, status: '', token: 0 };
}

const el = {};
let inited = false;

export function initViewer() {
  if (inited) return;
  inited = true;
  el.viewer = document.getElementById('scrViewer');
  el.name = document.getElementById('vName');
  el.meta = document.getElementById('vMeta');
  el.undo = document.getElementById('vUndo');
  el.clear = document.getElementById('vClear');
  el.save = document.getElementById('vSave');
  el.stage = document.getElementById('vstage');
  el.canvas = document.getElementById('vCanvas');
  el.dxfHud = document.getElementById('dxfHud');
  el.layersBtn = document.getElementById('vLayersBtn');
  el.bgBtn = document.getElementById('vBgBtn');
  el.pageNav = document.getElementById('vPageNav');
  el.prevPage = document.getElementById('vPrevPage');
  el.pageLabel = document.getElementById('vPageLabel');
  el.nextPage = document.getElementById('vNextPage');
  el.zoomHud = document.getElementById('vZoomHud');
  el.zoomOut = document.getElementById('vZoomOut');
  el.zoomLabel = document.getElementById('vZoomLabel');
  el.zoomIn = document.getElementById('vZoomIn');
  el.fit = document.getElementById('vFit');
  el.scaleBadge = document.getElementById('vScaleBadge');
  el.hint = document.getElementById('vHint');
  el.layersPanel = document.getElementById('layersPanel');
  el.docScroll = document.getElementById('docScroll');
  el.docPaper = document.getElementById('docPaper');
  el.notice = document.getElementById('vNotice');
  el.loading = document.getElementById('vLoading');
  el.loadingText = document.getElementById('vLoadingText');
  el.vtools = document.getElementById('vtools');
  el.toolRow = document.getElementById('toolRow');
  el.toolOpts = document.getElementById('toolOpts');
  el.ctx = el.canvas.getContext('2d');
  // v1.1.0: PDF 글자 검색 (상단 툴바 검색 버튼 · 검색 바)
  el.searchBtn = document.getElementById('vSearch');
  el.searchBtnIc = document.getElementById('vSearchIc');
  el.searchBar = document.getElementById('pdfSearchBar');
  el.searchInput = document.getElementById('pdfSearchInput');
  el.searchPrev = document.getElementById('pdfSearchPrev');
  el.searchNext = document.getElementById('pdfSearchNext');
  el.searchClose = document.getElementById('pdfSearchClose');
  el.searchStatus = document.getElementById('pdfSearchStatus');
  el.searchIc = document.getElementById('pdfSearchIc');
  if (el.searchBtnIc) el.searchBtnIc.innerHTML = icon('search');
  if (el.searchIc) el.searchIc.innerHTML = icon('search');

  // 아이콘 버튼 (v1.0.6: 자체 뒤로가기 버튼 제거 — 뒤로가기는 토스 내비게이션 바·시스템 뒤로가기로 처리)
  el.undo.innerHTML = icon('undo');
  el.clear.innerHTML = icon('trash');
  el.zoomIn.textContent = '+';
  el.zoomOut.textContent = '−';

  // 이벤트
  el.undo.addEventListener('click', undoAnno);
  el.clear.addEventListener('click', clearAnnos);
  el.save.addEventListener('click', onSaveClick);
  el.zoomIn.addEventListener('click', () => zoomAt(V.cssW / 2, V.cssH / 2, 1.3));
  el.zoomOut.addEventListener('click', () => zoomAt(V.cssW / 2, V.cssH / 2, 1 / 1.3));
  el.fit.addEventListener('click', () => { fitView(); });
  el.prevPage.addEventListener('click', () => gotoPdfPage(V.pdf.pageIndex - 1));
  el.nextPage.addEventListener('click', () => gotoPdfPage(V.pdf.pageIndex + 1));
  el.pageLabel.addEventListener('click', openPagePicker);
  el.layersBtn.addEventListener('click', toggleLayersPanel);
  el.bgBtn.addEventListener('click', toggleBg);

  if (el.searchBtn) {
    el.searchBtn.addEventListener('click', () => togglePdfSearch());
    el.searchClose.addEventListener('click', closePdfSearch);
    el.searchInput.addEventListener('input', onPdfSearchInput);
    el.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); gotoSearchMatch(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Escape') { e.preventDefault(); closePdfSearch(); }
    });
    el.searchPrev.addEventListener('click', () => gotoSearchMatch(-1));
    el.searchNext.addEventListener('click', () => gotoSearchMatch(1));
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F') && V.open && V.kind === 'pdf' && V.mode === 'canvas') {
        e.preventDefault(); openPdfSearch();
      }
    });
  }

  el.canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  el.stage.addEventListener('wheel', onWheel, { passive: false });
  el.canvas.addEventListener('dblclick', onDblClick);
  el.canvas.addEventListener('contextmenu', e => e.preventDefault());

  el.toolRow.addEventListener('click', onToolRowClick);
  el.toolOpts.addEventListener('click', onToolRowClick);
  el.docPaper.addEventListener('click', onToolRowClick);

  // 크기 변화
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      if (!V.open || V.mode !== 'canvas') return;
      const w = el.stage.clientWidth, h = el.stage.clientHeight;
      if (w === V.cssW && h === V.cssH) return;
      const widthChanged = w !== V.cssW;
      resizeCanvas();
      // 도구 옵션 바 높이가 바뀌어 세로 크기만 달라졌을 때는 화면을 다시 맞추지 않아 문서가 튀지 않는다.
      if (widthChanged) fitView(); else render();
    });
    ro.observe(el.stage);
  } else {
    window.addEventListener('resize', () => { if (V.open && V.mode === 'canvas') { resizeCanvas(); fitView(); } });
  }
}

/* ───────────── 상태 초기화 / 닫기 ───────────── */
function resetState() {
  if (V.pdf && V.pdf.doc) { try { V.pdf.doc.destroy(); } catch (e) {} }
  if (V.blobUrl) { try { URL.revokeObjectURL(V.blobUrl); } catch (e) {} }
  V.open = false; V.mode = null; V.kind = null; V.name = ''; V.size = 0; V.bytes = null; V.blobUrl = null;
  V.content = { w: 0, h: 0 }; V.view = { s: 1, tx: 0, ty: 0 }; V.fitS = 1; V.refS = 1;
  V.annos = []; V.annosByPage = {}; V.draft = null;
  V.dxf = null; V.bg = 'dark'; V.layerVisible = {}; V.layersOpen = false; V.img = null;
  V.pdf = { doc: null, numPages: 0, pageIndex: 0, pages: [] };
  V.doc = null; V.rawText = ''; V.editable = false; V.editing = false;
  V.tool = 'hand'; V.color = COLORS[0].hex; V.penSize = 3; V.shape = 'rect'; V.memoSize = 'md'; V.memoWeight = 'normal';
  V.eraserMode = 'white'; V.memoOrigAdjust = 0;
  V.scale = null; V.pendingP1 = null; V.pointers.clear(); V.gesture = null; V.busy = false;
  V.search = defaultSearchState();
  V.pdfTextCache = {};
  if (el.searchBar) el.searchBar.hidden = true;
  if (el.searchInput) el.searchInput.value = '';
  if (el.searchStatus) el.searchStatus.textContent = '';
  if (el.searchBtn) el.searchBtn.hidden = true;
  if (V.hintTimer) { clearTimeout(V.hintTimer); V.hintTimer = null; }
  el.hint.hidden = true;
  el.loading.hidden = true;
  el.layersPanel.hidden = true;
  el.layersPanel.innerHTML = '';
  el.vnotice = el.notice;
  el.notice.hidden = true;
  el.docScroll.hidden = true;
  el.dxfHud.hidden = true;
  el.pageNav.hidden = true;
  el.zoomHud.hidden = false;
  el.scaleBadge.hidden = true;
  el.stage.classList.remove('bg-light');
  el.canvas.style.display = 'block';
  el.vtools.style.display = '';
  el.toolOpts.hidden = true;
  el.toolOpts.innerHTML = '';
  el.toolRow.innerHTML = '';
  el.save.hidden = false;
  el.save.disabled = false;
  el.undo.hidden = false;
  el.clear.hidden = false;
  el.undo.disabled = false;
  el.clear.disabled = false;
}

export function closeViewer() {
  if (!V.open) return;
  resetState();
  el.viewer.classList.remove('is-open');
  el.viewer.setAttribute('aria-hidden', 'true');
}

export function isViewerOpen() { return V.open; }
export function getViewerState() { return V; }

function updateHeader(metaText) {
  el.name.textContent = V.name;
  el.meta.textContent = metaText;
}

/* ───────────── 뷰어 열기 (캔버스) ───────────── */
export async function openCanvasFile({ name, size, bytes, kind, metaPrefix = '' }) {
  resetState();
  V.open = true; V.mode = 'canvas'; V.kind = kind; V.name = name; V.size = size;
  el.viewer.classList.add('is-open');
  el.viewer.setAttribute('aria-hidden', 'false');
  el.docScroll.hidden = true;
  el.notice.hidden = true;
  el.canvas.style.display = 'block';
  el.vtools.style.display = '';
  el.loading.hidden = false; el.loadingText.textContent = '여는 중…';

  try {
    if (kind === 'dxf') await openDxf(name, size, bytes, metaPrefix);
    else if (kind === 'image') await openImage(name, size, bytes);
    else if (kind === 'pdf') await openPdf(name, size, bytes);
    else throw new Error('지원하지 않는 형식이에요.');
  } catch (e) {
    el.loading.hidden = true;
    resetState();
    el.viewer.classList.remove('is-open');
    throw e;
  }
  el.loading.hidden = true;
  // 레이아웃 반영 후 한 번 더 크기/맞춤 보정
  requestAnimationFrame(() => {
    if (!V.open) return;
    resizeCanvas();
    fitView();
  });
}

function mimeOf(name) {
  const ext = String(name).toLowerCase().split('.').pop();
  return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' }[ext] || 'application/octet-stream';
}

async function openDxf(name, size, bytes, metaPrefix = '') {
  const model = parseDxfBuffer(bytes);
  V.dxf = model;
  V.content = { w: Math.max(1e-6, model.bounds.maxX - model.bounds.minX), h: Math.max(1e-6, model.bounds.maxY - model.bounds.minY) };
  V.layerVisible = {};
  for (const n of Object.keys(model.layers)) V.layerVisible[n] = model.layers[n].visible !== false;
  V.bg = 'dark';
  updateHeader(`${metaPrefix ? metaPrefix + ' · ' : ''}DXF 도면 · ${fmtBytes(size)} · 레이어 ${Object.keys(model.layers).length}개 · 도형 ${model.entities.length}개`);
  el.dxfHud.hidden = false;
  el.pageNav.hidden = true;
  el.stage.classList.remove('bg-light');
  el.layersBtn.innerHTML = `${icon('layers')}<span>레이어</span>`;
  el.bgBtn.innerHTML = `${icon('contrast')}<span>배경</span>`;
  el.save.innerHTML = `${icon('download')}<span>저장</span>`;
  V.tool = 'hand';
  buildLayersPanel();
  prepareCanvas();
  renderToolRow();
  renderToolOpts();
}

async function openImage(name, size, bytes) {
  const blob = new Blob([bytes], { type: mimeOf(name) });
  V.blobUrl = URL.createObjectURL(blob);
  V.img = await loadImage(V.blobUrl);
  V.content = { w: V.img.naturalWidth || V.img.width, h: V.img.naturalHeight || V.img.height };
  updateHeader(`이미지 · ${fmtBytes(size)} · ${V.content.w}×${V.content.h}px`);
  el.dxfHud.hidden = true;
  el.pageNav.hidden = true;
  el.save.innerHTML = `${icon('download')}<span>저장</span>`;
  V.tool = 'hand';
  prepareCanvas();
  renderToolRow();
  renderToolOpts();
}

function setupPdfWorker() {
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
  }
}

async function openPdf(name, size, bytes) {
  if (!window.pdfjsLib) throw new Error('PDF 해석 모듈을 불러오지 못했어요');
  setupPdfWorker();
  V.bytes = new Uint8Array(bytes);
  let pdf;
  try {
    const task = window.pdfjsLib.getDocument({
      data: V.bytes.slice(0),
      cMapUrl: './vendor/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: './vendor/pdfjs/standard_fonts/',
      isEvalSupported: false,
    });
    pdf = await task.promise;
  } catch (err) {
    if (err && (err.name === 'PasswordException' || /password/i.test(String(err.message || '')))) {
      throw new Error('암호가 걸린 PDF예요. 암호를 푼 뒤 다시 열어 주세요.');
    }
    throw new Error('PDF를 열지 못했어요. 손상되었거나 암호가 걸린 파일일 수 있어요.');
  }
  V.pdf = { doc: pdf, numPages: pdf.numPages, pageIndex: 0, pages: [] };
  V.pdfTextCache = {};
  updateHeader(`PDF · ${fmtBytes(size)} · ${pdf.numPages}쪽`);
  el.dxfHud.hidden = true;
  if (el.searchBtn) { el.searchBtn.hidden = false; }
  // v1.1.1: PDF를 열면 글자 검색 바를 기본으로 펼쳐 둔다. 사용자가 ×로 접으면 상단 🔍 검색으로 다시 연다.
  // 검색 바가 자체 줄을 차지하므로(레이아웃) 아래 fitView 가 줄어든 도면 영역에 맞춰 배치한다.
  V.search.open = true;
  updateSearchUi();
  el.stage.classList.remove('bg-light');
  el.save.innerHTML = `${icon('download')}<span>저장</span>`;
  V.tool = 'hand';
  prepareCanvas();
  await renderPdfPageToCache(0);
  V.pdf.pageIndex = 0;
  V.annos = V.annosByPage[0] = V.annosByPage[0] || [];
  const entry = V.pdf.pages[0];
  V.content = { w: entry.w, h: entry.h };
  el.pageNav.hidden = pdf.numPages < 2;
  updatePageNav();
  renderToolRow();
  renderToolOpts();
  resizeCanvas();
  computeFitScales();
  fitView();
}

async function renderPdfPageToCache(i) {
  if (V.pdf.pages[i]) return V.pdf.pages[i];
  const page = await V.pdf.doc.getPage(i + 1);
  const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const c = canvas.getContext('2d');
  c.fillStyle = '#FFFFFF';
  c.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: c, viewport }).promise;
  // 원본 텍스트 아이템(바운딩 박스 + 실제 글자 크기 캔버스 px) 추출 — 지우개 직후 같은 크기로 쓰기·메모 '원본 크기'에 쓴다.
  const textInfo = await extractPdfTextItems(page, viewport);
  const entry = { canvas, w: canvas.width, h: canvas.height, textItems: textInfo.items, bodyFs: textInfo.bodyFs, bodyPt: textInfo.bodyPt };
  V.pdf.pages[i] = entry;
  evictPdfPageCache(i);
  return entry;
}

// 페이지 캔버스 캐시는 한 장에 10MB가 넘어가므로 최근 페이지만 남긴다(모바일 WebView 메모리 보호).
// 표시(annos)가 있는 페이지와 현재 페이지는 남겨 두고, 다시 필요한 페이지는 그때 다시 렌더한다.
const PDF_CACHE_MAX = 5;
function evictPdfPageCache(keepIndex) {
  const keys = Object.keys(V.pdf.pages).map(Number);
  if (keys.length <= PDF_CACHE_MAX) return;
  const keep = new Set([keepIndex, V.pdf.pageIndex]);
  for (const k of keys) {
    if (((V.annosByPage[k] || []).length)) keep.add(k);
  }
  keys.sort((a, b) => a - b);
  let excess = keys.length - PDF_CACHE_MAX;
  for (const k of keys) {
    if (excess <= 0) break;
    if (keep.has(k)) continue;
    delete V.pdf.pages[k];
    excess--;
  }
}

// page.getTextContent() 의 각 아이템을 캔버스(content) 좌표 바운딩 박스와 글자 크기(px)로 바꿔 둔다.
// PDF 11.5pt 는 PDF_RENDER_SCALE(2.4) 배 렌더이므로 27.6px 로 환산된다.
async function extractPdfTextItems(page, viewport) {
  const items = [];
  try {
    const tc = await page.getTextContent();
    const lib = window.pdfjsLib;
    for (const it of (tc && tc.items) || []) {
      if (!it || typeof it.str !== 'string' || !it.str.trim() || !it.transform) continue;
      const tx = lib.Util.transform(viewport.transform, it.transform);
      const fs = Math.hypot(tx[2], tx[3]);
      if (!isFinite(fs) || fs <= 0.5) continue;
      const w = Math.max(1, (it.width || 0) * PDF_RENDER_SCALE);
      const baseline = tx[5];
      const x = tx[4];
      const y = baseline - fs;
      const h = fs * 1.2;
      items.push({ str: it.str.replace(/\u00a0/g, ' ').trim(), x, y, w, h, baseline, fs, pt: fs / PDF_RENDER_SCALE, len: it.str.trim().length });
    }
  } catch (e) { /* 텍스트 추출 실패해도 보기·마킹은 그대로 동작 */ }
  // 페이지 본문 크기 = 글자 수 가중 중앙값 (제목·주석 같은 큰/작은 글씨에 흔들리지 않게)
  let bodyFs = 0;
  if (items.length) {
    const sorted = items.slice().sort((a, b) => a.fs - b.fs);
    const total = sorted.reduce((s, it) => s + Math.max(1, it.len), 0);
    let acc = 0;
    for (const it of sorted) {
      acc += Math.max(1, it.len);
      if (acc >= total / 2) { bodyFs = it.fs; break; }
    }
    if (!bodyFs) bodyFs = sorted[sorted.length - 1].fs;
  }
  return { items, bodyFs, bodyPt: bodyFs ? bodyFs / PDF_RENDER_SCALE : 0 };
}

function pdfPageInfo(pageIndex) {
  if (V.kind !== 'pdf' || !V.pdf.doc) return null;
  const i = pageIndex != null ? pageIndex : V.pdf.pageIndex;
  return V.pdf.pages[i] || null;
}

function medianOf(list) {
  if (!list.length) return 0;
  const a = list.slice().sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// 탭한 위치 근처(또는 위)의 원본 텍스트 글자 크기 — 없으면 페이지 본문 크기
function detectOrigAt(cx, cy) {
  const inf = pdfPageInfo();
  if (!inf) return null;
  const items = inf.textItems || [];
  let best = null, bestD = Infinity;
  for (const it of items) {
    const qx = Math.max(it.x, Math.min(cx, it.x + it.w));
    const qy = Math.max(it.y, Math.min(cy, it.y + it.h));
    const d = Math.hypot(cx - qx, cy - qy);
    if (d < bestD) { bestD = d; best = it; }
  }
  const limit = Math.max(22, (inf.bodyFs || 24) * 0.9);
  if (best && bestD <= limit) {
    const sameLine = items.filter(it => Math.abs((it.y + it.h / 2) - (best.y + best.h / 2)) < best.fs * 0.7
      && it.x < best.x + best.w + best.fs * 2 && it.x + it.w > best.x - best.fs * 2);
    const fs = medianOf((sameLine.length ? sameLine : [best]).map(it => it.fs)) || best.fs;
    return { fs, pt: fs / PDF_RENDER_SCALE, text: best.str, matched: true, src: 'near' };
  }
  if (inf.bodyFs) return { fs: inf.bodyFs, pt: inf.bodyPt, text: '', matched: false, src: 'body' };
  return null;
}

// 지우개 사각형과 겹치는 원본 텍스트의 크기(겹치는 글자가 없으면 페이지 본문 크기)
function detectOrigForRect(rx1, ry1, rx2, ry2) {
  const inf = pdfPageInfo();
  if (!inf) return null;
  const x1 = Math.min(rx1, rx2), x2 = Math.max(rx1, rx2), y1 = Math.min(ry1, ry2), y2 = Math.max(ry1, ry2);
  const hits = [];
  for (const it of inf.textItems || []) {
    const ix = Math.min(x2, it.x + it.w) - Math.max(x1, it.x);
    const iy = Math.min(y2, it.y + it.h) - Math.max(y1, it.y);
    if (ix > 1.5 && iy > 1.5) hits.push({ it, area: ix * iy });
  }
  if (hits.length) {
    // 겹친 면적 가중 중앙값 — 여러 줄에 걸쳐도 대표 크기를 얻는다
    const sorted = hits.slice().sort((a, b) => a.it.fs - b.it.fs);
    const total = sorted.reduce((s, h) => s + h.area, 0);
    let acc = 0, fs = sorted[0].it.fs, main = sorted[0].it;
    for (const h of sorted) {
      acc += h.area;
      if (acc >= total / 2) { fs = h.it.fs; main = h.it; break; }
    }
    const mainHit = sorted.slice().sort((a, b) => b.area - a.area)[0].it;
    return { fs, pt: fs / PDF_RENDER_SCALE, text: mainHit.str, matched: true, src: 'overlap', count: hits.length };
  }
  if (inf.bodyFs) return { fs: inf.bodyFs, pt: inf.bodyPt, text: '', matched: false, src: 'body' };
  return null;
}

function fmtPt(pt) {
  if (!pt || !isFinite(pt)) return '';
  return `${pt < 10 ? fmtNum(pt, 1) : fmtNum(pt, pt % 1 ? 1 : 0)}pt`;
}

// 지우개 드래그가 끝나면 덮개 색(자동이면 주변색)을 확정하고, PDF면 겹친 원본 글자 크기를 기억한다.
function finalizeErase(d) {
  const cw = V.content.w || 1e9, ch = V.content.h || 1e9;
  const cx = (v) => Math.max(0, Math.min(cw, v)), cy = (v) => Math.max(0, Math.min(ch, v));
  d.x1 = cx(d.x1); d.x2 = cx(d.x2); d.y1 = cy(d.y1); d.y2 = cy(d.y2);
  d.mode = V.eraserMode;
  if (V.eraserMode === 'white') d.color = '#FFFFFF';
  else if (V.eraserMode === 'dark') d.color = ERASE_DARK_HEX;
  else d.color = sampleSurroundColor(d.x1, d.y1, d.x2, d.y2);
  d.autoColor = V.eraserMode === 'auto';
  if (V.kind === 'pdf') {
    const info = detectOrigForRect(d.x1, d.y1, d.x2, d.y2);
    if (info) { d.origFs = info.fs; d.origPt = info.pt; d.origText = info.text || ''; d.origMatched = !!info.matched; d.origCount = info.count || 0; }
    V.memoOrigAdjust = 0;
  }
}

// 바로 직전에 그린 표시가 지우개(원본 글자 크기 감지됨)면 '같은 크기로 글자 쓰기' 버튼을 보여 준다.
function lastEraseWriteTarget() {
  const a = V.annos[V.annos.length - 1];
  return (a && a.type === 'erase' && a.origFs) ? a : null;
}

// 지우개 '자동(주변색)': 덮을 사각형 둘레(바깥 띠) 픽셀의 중앙값 색
function sampleSurroundColor(rx1, ry1, rx2, ry2) {
  const x1 = Math.max(0, Math.min(rx1, rx2)), x2 = Math.min(V.content.w, Math.max(rx1, rx2));
  const y1 = Math.max(0, Math.min(ry1, ry2)), y2 = Math.min(V.content.h, Math.max(ry1, ry2));
  if (V.kind === 'dxf') return dxfTheme(V.bg).bg;
  let src = null;
  if (V.kind === 'pdf') { const e = pdfPageInfo(); if (e) src = e.canvas; }
  else if (V.kind === 'image' && V.img) src = V.img;
  if (!src) return '#FFFFFF';
  const rw = Math.max(1, x2 - x1), rh = Math.max(1, y2 - y1);
  const pad = Math.max(8, Math.min(26, Math.min(rw, rh) * 0.45));
  const sx1 = Math.max(0, x1 - pad), sy1 = Math.max(0, y1 - pad);
  const sx2 = Math.min(V.content.w, x2 + pad), sy2 = Math.min(V.content.h, y2 + pad);
  const sw = sx2 - sx1, sh = sy2 - sy1;
  if (sw < 2 || sh < 2) return '#FFFFFF';
  const tw = Math.max(8, Math.min(96, Math.round(sw))), th = Math.max(8, Math.min(96, Math.round(sh)));
  try {
    const tc = document.createElement('canvas');
    tc.width = tw; tc.height = th;
    const tctx = tc.getContext('2d', { willReadFrequently: true });
    // 원본이 캔버스(PDF 페이지·이미지)면 그 픽셀을 그대로 줄여 읽는다
    if (src.width && src.height) tctx.drawImage(src, sx1 * src.width / V.content.w, sy1 * src.height / V.content.h, sw * src.width / V.content.w, sh * src.height / V.content.h, 0, 0, tw, th);
    else tctx.drawImage(src, sx1, sy1, sw, sh, 0, 0, tw, th);
    const data = tctx.getImageData(0, 0, tw, th).data;
    const rs = [], gs = [], bs = [];
    for (let py = 0; py < th; py++) {
      for (let px = 0; px < tw; px++) {
        const cx = sx1 + (px + 0.5) * sw / tw, cy = sy1 + (py + 0.5) * sh / th;
        if (cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2) continue; // 사각형 안쪽은 제외, 둘레만
        const i = (py * tw + px) * 4;
        if (data[i + 3] < 16) continue;
        rs.push(data[i]); gs.push(data[i + 1]); bs.push(data[i + 2]);
      }
    }
    if (!rs.length) return V.kind === 'pdf' ? '#FFFFFF' : '#FFFFFF';
    const toHex = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return ('#' + toHex(medianOf(rs)) + toHex(medianOf(gs)) + toHex(medianOf(bs))).toUpperCase();
  } catch (e) {
    return V.kind === 'dxf' ? dxfTheme(V.bg).bg : '#FFFFFF';
  }
}

function updatePageNav() {
  el.pageLabel.textContent = `${V.pdf.pageIndex + 1} / ${V.pdf.numPages}`;
  el.prevPage.disabled = V.pdf.pageIndex <= 0;
  el.nextPage.disabled = V.pdf.pageIndex >= V.pdf.numPages - 1;
  el.prevPage.style.opacity = el.prevPage.disabled ? .35 : 1;
  el.nextPage.style.opacity = el.nextPage.disabled ? .35 : 1;
}

async function gotoPdfPage(i) {
  if (V.kind !== 'pdf' || !V.pdf.doc) return;
  if (i < 0 || i >= V.pdf.numPages || i === V.pdf.pageIndex) return;
  if (V.busy) return;
  V.busy = true;
  el.loading.hidden = false; el.loadingText.textContent = `${i + 1}쪽 불러오는 중…`;
  try {
    await renderPdfPageToCache(i);
    V.annosByPage[V.pdf.pageIndex] = V.annos;
    V.pdf.pageIndex = i;
    V.annos = V.annosByPage[i] = V.annosByPage[i] || [];
    const entry = V.pdf.pages[i];
    V.content = { w: entry.w, h: entry.h };
    updatePageNav();
    computeFitScales();
    fitView();
  } catch (e) {
    toast('페이지를 불러오지 못했어요');
  } finally {
    el.loading.hidden = true;
    V.busy = false;
  }
}

function openPagePicker() {
  if (V.kind !== 'pdf') return;
  const n = V.pdf.numPages;
  const buttons = Array.from({ length: n }, (_, i) => `<button class="chip ${i === V.pdf.pageIndex ? 'on' : ''}" data-pg="${i}">${i + 1}쪽</button>`).join('');
  openSheet({
    title: '페이지 고르기', sub: `전체 ${n}쪽 중 이동할 페이지를 눌러 주세요.`,
    body: `<div class="chips" id="pgPicker">${buttons}</div>`,
    onMount: (ctx) => {
      ctx.sheet.querySelectorAll('[data-pg]').forEach(b => b.addEventListener('click', () => { closeSheet(); gotoPdfPage(Number(b.dataset.pg)); }));
    },
  });
}

/* ───────────── 캔버스 크기/맞춤 ───────────── */
function prepareCanvas() {
  resizeCanvas();
  computeFitScales();
}

function resizeCanvas() {
  const w = el.stage.clientWidth || 1, h = el.stage.clientHeight || 1;
  V.cssW = w; V.cssH = h;
  V.dpr = Math.min(window.devicePixelRatio || 1, 3);
  const pw = Math.max(1, Math.round(w * V.dpr)), ph = Math.max(1, Math.round(h * V.dpr));
  if (el.canvas.width !== pw || el.canvas.height !== ph) { el.canvas.width = pw; el.canvas.height = ph; }
}

function computeFitScales() {
  const cw = V.content.w || 1, ch = V.content.h || 1;
  V.refS = Math.min(390 / cw, 640 / ch);
}

function fitView() {
  if (V.mode !== 'canvas') return;
  resizeCanvas();
  const W = V.cssW, H = V.cssH;
  const cw = V.content.w || 1, ch = V.content.h || 1;
  const s = Math.min((W * 0.94) / cw, (H * 0.9) / ch);
  V.fitS = s;
  V.view.s = s;
  V.view.tx = (W - cw * s) / 2;
  V.view.ty = (H - ch * s) / 2;
  updateZoomLabel();
  render();
}

function updateZoomLabel() {
  const rel = V.fitS ? V.view.s / V.fitS : 1;
  el.zoomLabel.textContent = `${Math.round(rel * 100)}%`;
}

function zoomAt(px, py, factor) {
  const s0 = V.view.s;
  const minS = V.fitS * 0.2, maxS = Math.max(V.fitS * 160, 30);
  const s = Math.min(maxS, Math.max(minS, s0 * factor));
  const r = s / s0;
  V.view.tx = px - (px - V.view.tx) * r;
  V.view.ty = py - (py - V.view.ty) * r;
  V.view.s = s;
  updateZoomLabel();
  render();
}

/* ───────────── 렌더링 ───────────── */
function stageBg() {
  if (V.kind === 'dxf') return dxfTheme(V.bg).bg;
  return document.documentElement.dataset.theme === 'dark' ? '#0C1424' : '#DCE3EC';
}

function render() {
  if (!V.open || V.mode !== 'canvas') return;
  if (V.rafId) return;
  V.rafId = requestAnimationFrame(() => {
    V.rafId = 0;
    if (!V.open || V.mode !== 'canvas') return;
    paintScene(el.ctx, V.view, { dpr: V.dpr, width: el.canvas.width, height: el.canvas.height, export: false });
  });
}

function paintScene(ctx, view, o) {
  const dpr = o.dpr || 1;
  const W = o.width, H = o.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  const bg = o.export ? (V.kind === 'dxf' ? dxfTheme(V.bg).bg : '#FFFFFF') : stageBg();
  if (!o.annosOnly) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
  }

  const k = view.s * dpr;
  if (o.annosOnly) {
    // 표시(주석)만 투명 배경에 그린다 — 원본 PDF 페이지 위에 겹쳐 원본 글자·벡터를 살린다.
  } else if (V.kind === 'dxf' && V.dxf) {
    const b = V.dxf.bounds;
    const M = { a: k, b: 0, c: 0, d: -k, e: view.tx * dpr - k * b.minX, f: k * b.maxY + view.ty * dpr };
    drawDxf(ctx, V.dxf, M, {
      theme: dxfTheme(V.bg),
      lw: o.export ? o.lw : 1.25 * dpr,
      layerVisible: (n) => V.layerVisible[n] !== false,
      fontFamily: DXF_FONT,
    });
  } else if (V.kind === 'image' && V.img) {
    ctx.setTransform(k, 0, 0, k, view.tx * dpr, view.ty * dpr);
    ctx.imageSmoothingEnabled = true;
    try { ctx.imageSmoothingQuality = 'high'; } catch (e) {}
    ctx.drawImage(V.img, 0, 0, V.content.w, V.content.h);
  } else if (V.kind === 'pdf') {
    const pi = o.pageIndex != null ? o.pageIndex : V.pdf.pageIndex;
    const entry = V.pdf.pages[pi];
    if (entry) {
      ctx.setTransform(k, 0, 0, k, view.tx * dpr, view.ty * dpr);
      ctx.imageSmoothingEnabled = true;
      try { ctx.imageSmoothingQuality = 'high'; } catch (e) {}
      ctx.drawImage(entry.canvas, 0, 0, entry.w, entry.h);
    }
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  if (!o.export && V.kind === 'pdf' && V.search.open && V.search.matches.length) {
    drawSearchHighlights(ctx, view, dpr, o.pageIndex != null ? o.pageIndex : V.pdf.pageIndex);
  }

  const annos = o.export ? (o.annos || []) : [...V.annos, ...(V.draft ? [V.draft] : [])];
  for (const a of annos) drawAnno(ctx, a, view, dpr, o);
  if (!o.export && V.tool === 'measure' && V.pendingP1) drawPendingMarker(ctx, V.pendingP1, view, dpr);
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export function fmtLength(mm, unit = 'mm', isBase) {
  if (mm == null || !isFinite(mm)) return '';
  let txt;
  if (unit === 'cm') txt = `${fmtNum(mm / 10, 1)} cm`;
  else if (unit === 'm') txt = `${fmtNum(mm / 1000, 3)} m`;
  else txt = `${fmtNum(mm, mm < 100 ? 1 : 0)} mm`;
  return isBase ? `기준 ${txt}` : txt;
}

function drawAnno(ctx, a, view, dpr, o) {
  const k = view.s * dpr;
  const X = (x) => x * k + view.tx * dpr;
  const Y = (y) => y * k + view.ty * dpr;
  if (!a) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.globalAlpha = 1;

  if (a.type === 'stroke') {
    ctx.strokeStyle = a.color;
    ctx.lineWidth = Math.max(1.2 * dpr, a.w * k);
    ctx.beginPath();
    const pts = a.pts || [];
    pts.forEach((p, i) => { const x = X(p[0]), y = Y(p[1]); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    if (pts.length === 1) { ctx.lineTo(X(pts[0][0]) + 0.01, Y(pts[0][1])); }
    ctx.stroke();
  } else if (a.type === 'rect') {
    ctx.strokeStyle = a.color;
    ctx.lineWidth = Math.max(1.2 * dpr, a.w * k);
    const x1 = X(Math.min(a.x1, a.x2)), y1 = Y(Math.min(a.y1, a.y2));
    const w = Math.abs(a.x2 - a.x1) * k, h = Math.abs(a.y2 - a.y1) * k;
    ctx.strokeRect(x1, y1, w, h);
  } else if (a.type === 'ellipse') {
    ctx.strokeStyle = a.color;
    ctx.lineWidth = Math.max(1.2 * dpr, a.w * k);
    const cx = X((a.x1 + a.x2) / 2), cy = Y((a.y1 + a.y2) / 2);
    const rx = Math.abs(a.x2 - a.x1) * k / 2, ry = Math.abs(a.y2 - a.y1) * k / 2;
    ctx.beginPath();
    if (ctx.ellipse) ctx.ellipse(cx, cy, Math.max(0.1, rx), Math.max(0.1, ry), 0, 0, Math.PI * 2);
    else ctx.arc(cx, cy, Math.max(rx, ry), 0, Math.PI * 2);
    ctx.stroke();
  } else if (a.type === 'arrow') {
    ctx.strokeStyle = a.color;
    ctx.fillStyle = a.color;
    ctx.lineWidth = Math.max(1.2 * dpr, a.w * k);
    const x1 = X(a.x1), y1 = Y(a.y1), x2 = X(a.x2), y2 = Y(a.y2);
    ctx.beginPath();
    ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(10 * dpr, a.w * k * 4.2);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(ang - 0.42), y2 - headLen * Math.sin(ang - 0.42));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(ang + 0.42), y2 - headLen * Math.sin(ang + 0.42));
    ctx.stroke();
  } else if (a.type === 'erase') {
    // 지우개(화이트 덮어쓰기): 불투명 사각형으로 기존 글자·표시를 가린다.
    const x = X(Math.min(a.x1, a.x2)), y = Y(Math.min(a.y1, a.y2));
    const w = Math.abs(a.x2 - a.x1) * k, h = Math.abs(a.y2 - a.y1) * k;
    ctx.fillStyle = a.color || '#FFFFFF';
    ctx.fillRect(x, y, w, h);
  } else if (a.type === 'text') {
    // '원본 크기' 메모는 화면 배율이 낮을 때도 원본 글자와 같은 비례로 보이도록 최소 크기 제한을 낮춘다.
    const minFs = (a.size === 'orig' ? 2 : 10) * dpr;
    const fs = Math.max(minFs, a.fs * k);
    const wd = memoWeightDef(a.weight);
    ctx.font = `${wd.css} ${fs}px ${FONT_STACK}`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const lines = String(a.text || '').split('\n');
    const lh = fs * 1.28;
    const x = X(a.x), y = Y(a.y);
    const hasStroke = wd.stroke > 0;
    if (hasStroke) {
      ctx.lineWidth = Math.max(0.8 * dpr, fs * wd.stroke);
      ctx.strokeStyle = `rgba(6,12,24,${wd.strokeAlpha})`;
    }
    for (let i = 0; i < lines.length; i++) {
      if (hasStroke) ctx.strokeText(lines[i], x, y + i * lh);
      ctx.fillStyle = a.color;
      ctx.fillText(lines[i], x, y + i * lh);
    }
  } else if (a.type === 'measure') {
    const col = a.base ? '#F59E0B' : '#FACC15';
    const x1 = X(a.x1), y1 = Y(a.y1), x2 = X(a.x2), y2 = Y(a.y2);
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const px = -uy, py = ux;
    const tick = Math.max(7 * dpr, (a.tick || 0) * k / 2);
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = Math.max(1.6 * dpr, (a.w || 0) * k);
    if (a.base) ctx.setLineDash([7 * dpr, 5 * dpr]);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(x1 - px * tick, y1 - py * tick); ctx.lineTo(x1 + px * tick, y1 + py * tick);
    ctx.moveTo(x2 - px * tick, y2 - py * tick); ctx.lineTo(x2 + px * tick, y2 + py * tick);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(x1, y1, Math.max(2.2 * dpr, tick * 0.32), 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x2, y2, Math.max(2.2 * dpr, tick * 0.32), 0, Math.PI * 2); ctx.fill();

    const label = a.label || fmtLength(a.mm, V.scale ? V.scale.unit : 'mm', a.base);
    if (label) {
      const fs = Math.max(11 * dpr, (a.fs || 0) * k);
      ctx.font = `800 ${fs}px ${FONT_STACK}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      const tw = ctx.measureText(label).width;
      const padX = fs * 0.5, padY = fs * 0.32;
      const bw = tw + padX * 2, bh = fs + padY * 2;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      let cx = mx + px * (bh * 0.5 + 8 * dpr);
      let cy = my + py * (bh * 0.5 + 8 * dpr);
      // 캔버스 밖으로 나가면 반대쪽으로
      const Wd = o.width || ctx.canvas.width, Hd = o.height || ctx.canvas.height;
      if (cx - bw / 2 < 2 || cx + bw / 2 > Wd - 2) cx = mx - px * (bh * 0.5 + 8 * dpr);
      if (cy - bh / 2 < 2 || cy + bh / 2 > Hd - 2) cy = my - py * (bh * 0.5 + 8 * dpr);
      cx = Math.min(Math.max(cx, bw / 2 + 2), Wd - bw / 2 - 2);
      cy = Math.min(Math.max(cy, bh / 2 + 2), Hd - bh / 2 - 2);
      ctx.save();
      roundRectPath(ctx, cx - bw / 2, cy - bh / 2, bw, bh, bh * 0.34);
      ctx.fillStyle = 'rgba(9,16,30,0.9)';
      ctx.fill();
      ctx.lineWidth = Math.max(1, 1.2 * dpr);
      ctx.strokeStyle = col;
      ctx.stroke();
      ctx.fillStyle = a.base ? '#FDE68A' : '#FFF7D6';
      ctx.fillText(label, cx, cy + fs * 0.04);
      ctx.restore();
    }
  }
  ctx.restore();
}

function drawPendingMarker(ctx, p, view, dpr) {
  const k = view.s * dpr;
  const x = p[0] * k + view.tx * dpr, y = p[1] * k + view.ty * dpr;
  ctx.save();
  ctx.beginPath(); ctx.arc(x, y, 7 * dpr, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(250,204,21,0.25)'; ctx.fill();
  ctx.lineWidth = 2 * dpr; ctx.strokeStyle = '#FACC15'; ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, 2.5 * dpr, 0, Math.PI * 2); ctx.fillStyle = '#FACC15'; ctx.fill();
  ctx.restore();
}

/* ───────────── 포인터 / 제스처 ───────────── */
function getPos(e) {
  const r = el.stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function toContent(x, y) {
  return [(x - V.view.tx) / V.view.s, (y - V.view.ty) / V.view.s];
}

function onPointerDown(e) {
  if (!V.open || V.mode !== 'canvas') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  try { el.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const p = getPos(e);
  V.pointers.set(e.pointerId, p);
  if (V.pointers.size === 2) {
    const [a, b] = Array.from(V.pointers.values());
    V.gesture = { type: 'pinch', d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), v0: { ...V.view } };
    V.draft = null;
    return;
  }
  if (V.pointers.size > 2) return;
  if (V.tool === 'hand' || e.pointerType === 'touch' && V.tool === 'hand') {
    V.gesture = { type: 'pan', sx: p.x, sy: p.y, tx0: V.view.tx, ty0: V.view.ty, moved: false };
    return;
  }
  const [cx, cy] = toContent(p.x, p.y);
  const k = V.view.s;
  if (V.tool === 'pen') {
    V.draft = { type: 'stroke', color: V.color, w: V.penSize / k, pts: [[cx, cy]] };
    V.gesture = { type: 'draw', tool: 'pen', start: p };
  } else if (V.tool === 'shape') {
    V.draft = { type: V.shape, color: V.color, w: V.penSize / k, x1: cx, y1: cy, x2: cx, y2: cy };
    V.gesture = { type: 'draw', tool: 'shape', start: p };
  } else if (V.tool === 'eraser') {
    const guess = V.eraserMode === 'white' ? '#FFFFFF' : V.eraserMode === 'dark' ? ERASE_DARK_HEX : (V.kind === 'dxf' ? dxfTheme(V.bg).bg : '#FFFFFF');
    V.draft = { type: 'erase', color: guess, x1: cx, y1: cy, x2: cx, y2: cy };
    V.gesture = { type: 'draw', tool: 'eraser', start: p };
  } else if (V.tool === 'text') {
    V.gesture = { type: 'tap', tool: 'text', start: p, sc: [cx, cy] };
  } else if (V.tool === 'measure') {
    V.gesture = { type: 'tap', tool: 'measure', start: p, sc: [cx, cy] };
  }
  render();
}

function onPointerMove(e) {
  if (!V.open || V.mode !== 'canvas') return;
  if (!V.pointers.has(e.pointerId)) return;
  const p = getPos(e);
  V.pointers.set(e.pointerId, p);
  const g = V.gesture;
  if (!g) return;
  if (g.type === 'pinch') {
    if (V.pointers.size < 2) return;
    const [a, b] = Array.from(V.pointers.values());
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const r = d / g.d0;
    const minS = V.fitS * 0.2, maxS = Math.max(V.fitS * 160, 30);
    const s = Math.min(maxS, Math.max(minS, g.v0.s * r));
    const rr = s / g.v0.s;
    V.view.s = s;
    V.view.tx = mid.x - (mid.x - g.v0.tx) * rr;
    V.view.ty = mid.y - (mid.y - g.v0.ty) * rr;
    updateZoomLabel();
    render();
    return;
  }
  if (g.type === 'pan') {
    V.view.tx = g.tx0 + (p.x - g.sx);
    V.view.ty = g.ty0 + (p.y - g.sy);
    if (Math.abs(p.x - g.sx) + Math.abs(p.y - g.sy) > 4) g.moved = true;
    render();
    return;
  }
  if (g.type === 'draw' && V.draft) {
    const [cx, cy] = toContent(p.x, p.y);
    if (g.tool === 'pen') {
      const pts = V.draft.pts;
      const last = pts[pts.length - 1];
      if (Math.hypot((cx - last[0]) * V.view.s, (cy - last[1]) * V.view.s) > 1.1) pts.push([cx, cy]);
    } else if (g.tool === 'shape' || g.tool === 'eraser') {
      V.draft.x2 = cx; V.draft.y2 = cy;
    }
    render();
    return;
  }
  if (g.type === 'tap') {
    const moved = Math.hypot(p.x - g.start.x, p.y - g.start.y) > 8;
    g.moved = moved;
    if (g.tool === 'measure' && moved) {
      const [cx, cy] = toContent(p.x, p.y);
      V.draft = makeMeasureDraft(g.sc, [cx, cy]);
      render();
    }
  }
}

function makeMeasureDraft(p1, p2) {
  const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  const s = V.view.s;
  return {
    type: 'measure', x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1],
    mm: V.scale ? dist * V.scale.mmPerUnit : null,
    label: V.scale ? undefined : '기준선',
    w: 2.5 / s, tick: 18 / s, fs: 13 / s,
  };
}

function drawPendingClear() { V.pendingP1 = null; }

function onPointerUp(e) {
  if (!V.open || V.mode !== 'canvas') return;
  if (!V.pointers.has(e.pointerId)) return;
  const p = getPos(e);
  V.pointers.delete(e.pointerId);
  const g = V.gesture;
  if (!g) return;
  if (V.pointers.size === 1 && g.type === 'pinch') {
    const rest = Array.from(V.pointers.values())[0];
    V.gesture = { type: 'pan', sx: rest.x, sy: rest.y, tx0: V.view.tx, ty0: V.view.ty, moved: true };
    return;
  }
  if (g.type === 'pinch') { if (V.pointers.size === 0) V.gesture = null; return; }
  if (g.type === 'pan') { V.gesture = null; return; }
  if (g.type === 'draw') {
    const d = V.draft; V.draft = null; V.gesture = null;
    if (!d) return;
    if (d.type === 'stroke') {
      if (d.pts.length === 1) d.pts.push([d.pts[0][0] + 0.0005, d.pts[0][1] + 0.0005]);
      V.annos.push(d);
    } else if (d.type === 'erase') {
      const wCss = Math.abs(d.x2 - d.x1) * V.view.s, hCss = Math.abs(d.y2 - d.y1) * V.view.s;
      if (Math.max(wCss, hCss) >= 8) {
        finalizeErase(d);
        V.annos.push(d);
        if (d.origFs) {
          setHint(`덮었어요. 원본 글자 크기 <b>${fmtPt(d.origPt)}</b> 감지 — 옵션 바의 <b>같은 크기로 글자 쓰기</b>를 누르면 바로 입력할 수 있어요.`, 6000);
        } else {
          setHint('지우개로 영역을 덮었어요. 실행취소로 되돌릴 수 있어요.', 2600);
        }
        renderToolOpts();
      }
    } else {
      const wCss = Math.abs(d.x2 - d.x1) * V.view.s, hCss = Math.abs(d.y2 - d.y1) * V.view.s;
      if (Math.max(wCss, hCss) >= 8) V.annos.push(d);
    }
    render();
    return;
  }
  if (g.type === 'tap') {
    const moved = Math.hypot(p.x - g.start.x, p.y - g.start.y) > 8;
    V.gesture = null;
    if (g.tool === 'text') {
      if (g.moved || moved) { V.draft = null; render(); return; }
      promptTextAt(g.sc);
    } else if (g.tool === 'measure') {
      let c2 = null;
      if (g.moved || moved) {
        c2 = toContent(p.x, p.y);
      }
      V.draft = null;
      if (c2) {
        // 한 번에 그은 경우
        V.pendingP1 = null;
        handleMeasurePair(g.sc, c2);
      } else if (!V.pendingP1) {
        V.pendingP1 = g.sc;
        setHint(V.scale ? '첫 번째 점을 찍었어요. 두 번째 점을 눌러 주세요.' : '기준선의 두 번째 점을 눌러 주세요.', 6000);
      } else {
        const p1 = V.pendingP1;
        V.pendingP1 = null;
        handleMeasurePair(p1, g.sc);
      }
    }
    render();
  }
}

function onPointerCancel(e) {
  if (!V.pointers.has(e.pointerId)) return;
  V.pointers.delete(e.pointerId);
  V.draft = null;
  if (V.pointers.size === 0) V.gesture = null;
  render();
}

function onWheel(e) {
  if (!V.open || V.mode !== 'canvas') return;
  e.preventDefault();
  const p = getPos(e);
  const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
  zoomAt(p.x, p.y, f);
}

function onDblClick(e) {
  if (!V.open || V.mode !== 'canvas') return;
  if (V.tool !== 'hand') return;
  const p = getPos(e);
  zoomAt(p.x, p.y, 1.8);
}

/* ───────────── 도구 막대 ───────────── */
function renderToolRow() {
  if (V.mode !== 'canvas') return;
  el.toolRow.innerHTML = TOOL_DEFS.map(t =>
    `<button class="tool-btn ${V.tool === t.id ? 'on' : ''}" data-tool="${t.id}">${icon(t.icon)}<span>${t.label}</span></button>`
  ).join('');
}

function onToolRowClick(e) {
  const tb = e.target.closest ? e.target.closest('[data-tool]') : null;
  if (tb) { setTool(tb.dataset.tool); return; }
  const col = e.target.closest ? e.target.closest('[data-color]') : null;
  if (col) { V.color = col.dataset.color; renderToolOpts(); return; }
  const msz = e.target.closest ? e.target.closest('[data-memo-size]') : null;
  if (msz && el.toolOpts.contains(msz)) { V.memoSize = msz.dataset.memoSize; renderToolOpts(); return; }
  const mwt = e.target.closest ? e.target.closest('[data-memo-weight]') : null;
  if (mwt && el.toolOpts.contains(mwt)) { V.memoWeight = mwt.dataset.memoWeight; renderToolOpts(); return; }
  const em = e.target.closest ? e.target.closest('[data-eraser-mode]') : null;
  if (em && el.toolOpts.contains(em)) { V.eraserMode = em.dataset.eraserMode; renderToolOpts(); return; }
  const ew = e.target.closest ? e.target.closest('[data-erase-write]') : null;
  if (ew && el.toolOpts.contains(ew)) { const t = lastEraseWriteTarget(); if (t) writeAfterErase(t); return; }
  const oa = e.target.closest ? e.target.closest('[data-orig-adjust]') : null;
  if (oa && el.toolOpts.contains(oa)) {
    V.memoOrigAdjust = Math.max(-20, Math.min(40, (V.memoOrigAdjust || 0) + Number(oa.dataset.origAdjust)));
    renderToolOpts(); return;
  }
  const sz = e.target.closest ? e.target.closest('[data-size]') : null;
  if (sz) { V.penSize = Number(sz.dataset.size); renderToolOpts(); return; }
  const sh = e.target.closest ? e.target.closest('[data-shape]') : null;
  if (sh) { V.shape = sh.dataset.shape; renderToolOpts(); return; }
  const rs = e.target.closest ? e.target.closest('[data-recal]') : null;
  if (rs) { V.scale = null; V.pendingP1 = null; V.annos = V.annos.filter(a => !a.base); updateScaleUi(); renderToolOpts(); setHint('기준 길이를 아는 선의 양 끝을 차례로 눌러 주세요.', 5000); render(); return; }
  const docact = e.target.closest ? e.target.closest('[data-docact]') : null;
  if (docact) {
    if (docact.dataset.docact === 'pdf') exportDocPdf();
    else if (docact.dataset.docact === 'edit') startDocEdit();
    else if (docact.dataset.docact === 'apply') applyDocEdit();
    else if (docact.dataset.docact === 'cancel') { V.editing = false; renderDocMode(); renderDocToolRow(); }
    return;
  }
}

export function setTool(tool) {
  V.tool = tool;
  V.pendingP1 = null; V.draft = null; V.gesture = null;
  if (V.pointers.size) V.pointers.clear();
  if (tool === 'measure') {
    if (!V.scale) setHint('기준 길이를 아는 선의 양 끝을 차례로 눌러 주세요 (예: 벽면 1000mm)', 7000);
    else setHint('두 점을 차례로 누르거나 길게 이어 그어 길이를 재세요.', 4000);
  } else if (tool === 'text') {
    setHint(V.kind === 'pdf' ? '메모를 넣을 위치를 눌러 주세요. 원본 크기를 고르면 누른 자리 글자 크기에 맞춰 써요.' : '메모를 넣을 위치를 눌러 주세요. 크기·두께·색을 먼저 고를 수 있어요.', 4000);
  } else if (tool === 'eraser') {
    setHint(V.kind === 'pdf' ? '지우개로 가릴 영역을 사각형으로 끌어 주세요. 덮은 뒤 같은 크기로 글자를 바로 쓸 수 있어요.' : '지우개로 가릴 영역을 사각형으로 끌어 주세요. 자동(주변색)이면 바탕색에 맞춰 덮어요.', 4500);
  } else clearHint();
  renderToolRow();
  renderToolOpts();
  render();
}

function renderToolOpts() {
  if (V.mode !== 'canvas') { el.toolOpts.hidden = true; return; }
  if (V.tool === 'hand') { el.toolOpts.hidden = true; el.toolOpts.innerHTML = ''; return; }
  el.toolOpts.hidden = false;
  const colorRow = COLORS.map(c => `<button class="color-dot ${V.color === c.hex ? 'on' : ''}" data-color="${c.hex}" title="${c.name}" aria-label="${c.name}"><i style="background:${c.hex}"></i></button>`).join('');
  const sizeRow = [2, 4, 7].map(n => `<button class="size-chip ${V.penSize === n ? 'on' : ''}" data-size="${n}">${n === 2 ? '얇게' : n === 4 ? '보통' : '굵게'}</button>`).join('');
  if (V.tool === 'pen') {
    el.toolOpts.innerHTML = `<span class="opt-label">색</span>${colorRow}<span class="opt-label" style="margin-left:6px">굵기</span>${sizeRow}`;
  } else if (V.tool === 'shape') {
    const shapes = [['rect', '사각형'], ['ellipse', '동그라미'], ['arrow', '화살표']].map(([id, lb]) => `<button class="seg-chip ${V.shape === id ? 'on' : ''}" data-shape="${id}">${lb}</button>`).join('');
    el.toolOpts.innerHTML = `${shapes}<span class="opt-label">색</span>${colorRow}`;
  } else if (V.tool === 'text') {
    const visibleSizes = MEMO_SIZES.filter(s => s.id !== 'orig' || V.kind === 'pdf');
    if (V.kind !== 'pdf' && V.memoSize === 'orig') V.memoSize = 'md';
    const memoSizeRow = visibleSizes.map(s => `<button class="size-chip memo-size-opt ${V.memoSize === s.id ? 'on' : ''}" data-memo-size="${s.id}">${esc(s.label)}</button>`).join('');
    const memoWeightRow = MEMO_WEIGHTS.map(w => `<button class="size-chip memo-weight-opt w-${w.id} ${V.memoWeight === w.id ? 'on' : ''}" data-memo-weight="${w.id}">${esc(w.label)}</button>`).join('');
    let origCtl = '';
    if (V.kind === 'pdf' && V.memoSize === 'orig') {
      const inf = pdfPageInfo();
      const baseFs = inf && inf.bodyFs ? inf.bodyFs : 0;
      if (baseFs) {
        const eff = Math.max(6, baseFs + (V.memoOrigAdjust || 0));
        origCtl = `<span class="opt-note orig-note">원본 ${fmtPt(eff / PDF_RENDER_SCALE)} · ${fmtNum(eff, eff % 1 ? 1 : 0)}px</span><button class="size-chip orig-step" data-orig-adjust="-1" aria-label="1px 작게">−</button><button class="size-chip orig-step" data-orig-adjust="1" aria-label="1px 크게">+</button>`;
      }
    }
    el.toolOpts.innerHTML = `<span class="opt-label">글자 크기</span>${memoSizeRow}<span class="opt-label" style="margin-left:4px">두께</span>${memoWeightRow}<span class="opt-label" style="margin-left:4px">색</span>${colorRow}${origCtl}`;
  } else if (V.tool === 'eraser') {
    const modeRow = ERASER_MODES.map(m => `<button class="size-chip eraser-mode-opt ${V.eraserMode === m.id ? 'on' : ''}" data-eraser-mode="${m.id}">${esc(m.label)}</button>`).join('');
    const te = lastEraseWriteTarget();
    const writeBtn = te ? `<button class="opt-btn erase-write-btn" data-erase-write="1">${icon('text')}같은 크기로 글자 쓰기${te.origPt ? ` · ${fmtPt(te.origPt)}` : ''}</button>` : '';
    el.toolOpts.innerHTML = `<span class="opt-label">덮개 색</span>${modeRow}${writeBtn}`;
  } else if (V.tool === 'measure') {
    if (V.scale) {
      const scaleNote = V.kind === 'dxf'
        ? `비례 치수 ON · 1 도면단위 = ${fmtNum(V.scale.mmPerUnit, V.scale.mmPerUnit < 1 ? 4 : 2)} mm`
        : '비례 치수 ON · 기준에 맞춰 실제 길이를 자동 환산해요';
      el.toolOpts.innerHTML = `<span class="opt-note" style="color:var(--good);background:var(--good-soft)">${scaleNote}</span><button class="opt-btn" data-recal="1">기준 다시 설정</button>`;
    } else {
      el.toolOpts.innerHTML = `<span class="opt-note">① 기준 길이를 아는 선의 양 끝을 차례로 누르세요</span><span class="opt-note">② 실제 길이를 입력하면 이후 길이가 자동 환산돼요</span>`;
    }
  }
  updateScaleUi();
}

function updateScaleUi() {
  if (V.scale && V.mode === 'canvas') {
    el.scaleBadge.hidden = false;
    el.scaleBadge.textContent = V.kind === 'dxf'
      ? `📐 비례 치수 ON · 1단위=${fmtNum(V.scale.mmPerUnit, V.scale.mmPerUnit < 1 ? 4 : 2)}mm`
      : `📐 비례 치수 ON · 실제 길이 표시`;
  } else {
    el.scaleBadge.hidden = true;
  }
}

function setHint(html, ms = 3500) {
  el.hint.innerHTML = html;
  el.hint.hidden = false;
  if (V.hintTimer) clearTimeout(V.hintTimer);
  if (ms > 0) V.hintTimer = setTimeout(() => { el.hint.hidden = true; V.hintTimer = null; }, ms);
}
function clearHint() {
  if (V.hintTimer) { clearTimeout(V.hintTimer); V.hintTimer = null; }
  el.hint.hidden = true;
}

/* ───────────── 메모 / 치수 ───────────── */
// 지우개 직후: 덮은 자리 바로 위에 원본과 같은 글자 크기·검정으로 메모 입력 시트를 연다.
function writeAfterErase(a) {
  const x1 = Math.min(a.x1, a.x2), x2 = Math.max(a.x1, a.x2);
  const y1 = Math.min(a.y1, a.y2), y2 = Math.max(a.y1, a.y2);
  const fs = Math.max(6, a.origFs + (V.memoOrigAdjust || 0));
  // 덮개 사각형 안에서 세로 가운데 정렬, 가로는 왼쪽 끝에 맞춘다.
  const pos = [x1 + Math.min(4, Math.max(0, (x2 - x1) * 0.02)), (y1 + y2) / 2 - fs * 0.5];
  promptTextAt(pos, {
    presetSize: 'orig', presetColor: '#1F2937', presetWeight: 'normal', fromErase: true,
    origInfo: { fs: a.origFs, pt: a.origPt, text: a.origText || '', matched: !!a.origMatched, src: 'erase' },
  });
}

function promptTextAt(c, o = {}) {
  const isPdf = V.kind === 'pdf';
  // 원본 크기: 지우개 직후에는 그 지우개가 감지한 크기, 일반 메모 탭에서는 탭한 위치 근처 텍스트 크기
  let origInfo = o.origInfo || (isPdf ? detectOrigAt(c[0], c[1]) : null);
  if (isPdf && !origInfo) {
    const inf = pdfPageInfo();
    if (inf && inf.bodyFs) origInfo = { fs: inf.bodyFs, pt: inf.bodyPt, text: '', matched: false, src: 'body' };
  }
  let selSize = o.presetSize || V.memoSize;
  if (!isPdf && selSize === 'orig') selSize = 'md';
  let selWeight = o.presetWeight || V.memoWeight;
  let selColor = o.presetColor || V.color;
  let adjust = o.origInfo ? 0 : Math.max(-20, Math.min(40, V.memoOrigAdjust || 0));
  const origBase = origInfo && origInfo.fs ? origInfo.fs : 0;
  const origReadout = () => origBase ? `${fmtPt((origBase + adjust) / PDF_RENDER_SCALE)} · ${fmtNum(origBase + adjust, (origBase + adjust) % 1 ? 1 : 0)}px` : '원본 크기를 찾지 못했어요';
  const shortStr = (s) => (s && s.length > 26 ? s.slice(0, 26) + '…' : (s || ''));
  const origSrcText = () => {
    if (!origInfo) return '이 PDF에서 원본 글자 크기를 찾지 못했어요.';
    if (origInfo.src === 'erase') return origInfo.text ? `지우개로 덮은 글자(‘${shortStr(origInfo.text)}’)와 같은 크기` : '지우개로 덮은 영역의 본문 글자 크기 기준';
    if (origInfo.matched && origInfo.text) return `누른 위치 근처 글자(‘${shortStr(origInfo.text)}’)와 같은 크기`;
    return '누른 위치에 원본 글자가 없어 이 쪽 본문 글자 크기 기준';
  };
  const visibleSizes = MEMO_SIZES.filter(s => s.id !== 'orig' || isPdf);
  const sizeBtns = visibleSizes.map(s => `<button type="button" class="chip memo-size-chip ${s.id === selSize ? 'on' : ''}" data-memo-size="${s.id}" aria-pressed="${s.id === selSize}">${esc(s.label)}</button>`).join('');
  const weightBtns = MEMO_WEIGHTS.map(w => `<button type="button" class="chip memo-weight-chip w-${w.id} ${w.id === selWeight ? 'on' : ''}" data-memo-weight="${w.id}" aria-pressed="${w.id === selWeight}">${esc(w.label)}</button>`).join('');
  const colorBtns = COLORS.map(col => `<button type="button" class="color-dot ${col.hex === selColor ? 'on' : ''}" data-memo-color="${col.hex}" title="${col.name}" aria-label="${col.name}"><i style="background:${col.hex}"></i></button>`).join('');
  openSheet({
    title: o.fromErase ? '같은 크기로 글자 쓰기' : '메모 입력',
    sub: o.fromErase ? '지우개로 덮은 자리에 원본 글자와 같은 크기로 새 내용을 써 넣어요.' : '도면·사진 위에 표시할 내용을 적어 주세요. 글자 크기·두께·색도 고를 수 있어요.',
    body: `
      <div class="field"><span>메모 내용</span><textarea id="txMemo" rows="3" placeholder="예: 이 구간 배관 교체 확인" style="min-height:84px"></textarea></div>
      <div class="field"><span>글자 크기</span><div class="chips memo-size-chips" id="memoSizeChips">${sizeBtns}</div></div>
      ${isPdf ? `<div class="field" id="origSizeField" ${selSize === 'orig' ? '' : 'hidden'}>
        <span>원본 글자 크기</span>
        <div class="orig-size-row">
          <button type="button" class="orig-step-btn" data-orig-step="-1" aria-label="1px 작게" ${origBase ? '' : 'disabled'}>−</button>
          <b class="orig-size-val" id="origSizeVal">${esc(origReadout())}</b>
          <button type="button" class="orig-step-btn" data-orig-step="1" aria-label="1px 크게" ${origBase ? '' : 'disabled'}>+</button>
          <small class="orig-size-src" id="origSizeSrc">${esc(origSrcText())}</small>
        </div>
      </div>` : ''}
      <div class="field"><span>글자 두께</span><div class="chips memo-weight-chips" id="memoWeightChips">${weightBtns}</div></div>
      <div class="field"><span>글자 색</span><div class="memo-color-row" id="memoColorRow">${colorBtns}</div></div>
      <div class="memo-preview-box"><span class="memo-preview-label">미리보기</span><div class="memo-preview" id="memoPreview"></div></div>`,
    actions: [
      {
        label: o.fromErase ? '이 크기로 글자 넣기' : '메모 추가', kind: 'primary', icon: 'text', keepOpen: true,
        onClick: (ctx) => {
          const ta = ctx.sheet.querySelector('#txMemo');
          const v = (ta.value || '').trim();
          if (!v) { toast('메모 내용을 입력해 주세요'); ta.focus(); return true; }
          let fsVal, sizeId = selSize, mulVal;
          if (selSize === 'orig' && origBase) {
            fsVal = Math.max(6, origBase + adjust);
            mulVal = fsVal / MEMO_BASE_PX;
          } else {
            const d = memoSizeDef(selSize === 'orig' ? 'md' : selSize);
            sizeId = d.id; mulVal = d.mul;
            fsVal = (MEMO_BASE_PX * d.mul) / V.view.s;
          }
          const wd = memoWeightDef(selWeight);
          const anno = {
            type: 'text', x: c[0], y: c[1], text: v, color: selColor,
            size: sizeId, mul: mulVal, weight: wd.id,
            fs: fsVal, w: 2 / V.view.s,
          };
          if (sizeId === 'orig') { anno.origPt = fsVal / PDF_RENDER_SCALE; anno.origText = origInfo ? origInfo.text : ''; }
          V.annos.push(anno);
          if (o.fromErase) logAitEvent('fileview_eraser_replace', { has_text: !!(origInfo && origInfo.text && String(origInfo.text).trim()) });
          V.memoSize = sizeId; V.memoWeight = wd.id; V.color = selColor;
          if (sizeId === 'orig') V.memoOrigAdjust = adjust;
          closeSheet();
          renderToolOpts();
          render();
          return false;
        },
      },
      { label: '취소', kind: 'secondary' },
    ],
    onMount: (ctx) => {
      const ta = ctx.sheet.querySelector('#txMemo');
      const prev = ctx.sheet.querySelector('#memoPreview');
      const prevBox = prev ? prev.parentElement : null;
      const prevLabel = prevBox ? prevBox.querySelector('.memo-preview-label') : null;
      const origField = ctx.sheet.querySelector('#origSizeField');
      const origVal = ctx.sheet.querySelector('#origSizeVal');
      const isDarkColor = (hex) => {
        const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
        if (!m) return false;
        const n = parseInt(m[1], 16);
        const lum = 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
        return lum < 110;
      };
      const paint = () => {
        const wd = memoWeightDef(selWeight);
        prev.textContent = (ta.value || '').trim() || '이 구간 배관 교체 확인';
        if (selSize === 'orig' && origBase) {
          prev.style.fontSize = `${Math.max(12, Math.round((origBase + adjust) * V.view.s * 1.1))}px`;
        } else {
          const d = memoSizeDef(selSize === 'orig' ? 'md' : selSize);
          prev.style.fontSize = `${Math.round(MEMO_BASE_PX * (d.mul || 1) * 1.1)}px`;
        }
        prev.style.color = selColor;
        prev.style.fontWeight = String(wd.css);
        prev.style.webkitTextStroke = wd.previewStroke > 0 ? `${wd.previewStroke}px ${selColor}` : '';
        prev.dataset.weight = wd.id;
        // 검정 같은 어두운 글자는 미리보기 박스를 밝게 바꿔 잘 보이게 한다.
        if (prevBox) {
          const dark = isDarkColor(selColor);
          prevBox.style.background = dark ? '#F8FAFC' : '#0F1B2E';
          prevBox.style.borderColor = dark ? '#CBD5E1' : '#22365E';
          if (prevLabel) prevLabel.style.color = dark ? '#475569' : '#8FB8FF';
        }
        if (origField) origField.hidden = selSize !== 'orig';
        if (origVal) origVal.textContent = origReadout();
      };
      const sizeChips = Array.from(ctx.sheet.querySelectorAll('#memoSizeChips [data-memo-size]'));
      sizeChips.forEach(b => b.addEventListener('click', () => {
        selSize = b.dataset.memoSize; V.memoSize = selSize;
        sizeChips.forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); });
        paint();
      }));
      const stepBtns = Array.from(ctx.sheet.querySelectorAll('[data-orig-step]'));
      stepBtns.forEach(b => b.addEventListener('click', () => {
        if (!origBase) return;
        adjust = Math.max(-20, Math.min(40, adjust + Number(b.dataset.origStep)));
        V.memoOrigAdjust = adjust;
        paint();
      }));
      const weightChips = Array.from(ctx.sheet.querySelectorAll('#memoWeightChips [data-memo-weight]'));
      weightChips.forEach(b => b.addEventListener('click', () => {
        selWeight = b.dataset.memoWeight; V.memoWeight = selWeight;
        weightChips.forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); });
        paint();
      }));
      const colorDots = Array.from(ctx.sheet.querySelectorAll('#memoColorRow [data-memo-color]'));
      colorDots.forEach(b => b.addEventListener('click', () => {
        selColor = b.dataset.memoColor; V.color = selColor;
        colorDots.forEach(x => x.classList.toggle('on', x === b));
        paint();
      }));
      ta.addEventListener('input', paint);
      paint();
      setTimeout(() => { try { ta.focus(); } catch (e) {} }, 60);
    },
  });
}

function unitFactor(unit) { return unit === 'cm' ? 10 : unit === 'm' ? 1000 : 1; }

function dxfUnitHint() {
  if (V.kind !== 'dxf' || !V.dxf || V.dxf.insunits == null) return null;
  const u = Number(V.dxf.insunits);
  const map = { 1: { f: 25.4, n: '인치' }, 2: { f: 304.8, n: '피트' }, 4: { f: 1, n: 'mm' }, 5: { f: 10, n: 'cm' }, 6: { f: 1000, n: 'm' } };
  if (!map[u]) return null;
  return { mmPerUnit: map[u].f, label: `도면 단위(${map[u].n}) 그대로 기준으로 설정` };
}

function handleMeasurePair(p1, p2) {
  const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  if (dist * V.view.s < 5) return;
  if (!V.scale) {
    openCalibration(p1, p2, dist);
  } else {
    const mm = dist * V.scale.mmPerUnit;
    const s = V.view.s;
    V.annos.push({ type: 'measure', x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], mm, w: 2.5 / s, tick: 18 / s, fs: 13 / s });
    setHint(`측정: <b>${fmtLength(mm, V.scale.unit)}</b> — 화면에 표시했어요.`, 3000);
    render();
  }
}

function openCalibration(p1, p2, dist) {
  const hint = dxfUnitHint();
  openSheet({
    title: '기준 길이 입력',
    sub: '두 점 사이의 실제 길이를 입력하면, 이후 재는 길이를 자동으로 환산해 드려요.',
    body: `
      <div class="field">
        <span>두 점 사이의 실제 길이</span>
        <div style="display:flex;gap:8px">
          <input id="calVal" type="number" inputmode="decimal" placeholder="예: 1000" style="flex:1 1 auto">
          <select id="calUnit" style="width:96px;flex:0 0 96px">
            <option value="mm">mm</option><option value="cm">cm</option><option value="m">m</option>
          </select>
        </div>
        <small class="hint">화면에서 찍은 기준선의 길이: ${fmtNum(dist, Math.abs(dist) < 10 ? 2 : 1)} 도면단위</small>
      </div>
      ${hint ? `<button class="btn secondary sm" id="calAuto" style="margin-top:4px">${esc(hint.label)}</button>` : ''}
    `,
    actions: [
      {
        label: '이 길이를 기준으로 설정', kind: 'primary', keepOpen: true,
        onClick: (ctx) => {
          const raw = ctx.sheet.querySelector('#calVal').value;
          const val = parseFloat(raw);
          if (!raw || !isFinite(val) || val <= 0) { toast('실제 길이를 숫자로 입력해 주세요'); return true; }
          const unit = ctx.sheet.querySelector('#calUnit').value;
          applyCalibration(p1, p2, dist, val * unitFactor(unit), unit);
          closeSheet();
          return false;
        },
      },
      { label: '취소', kind: 'secondary' },
    ],
    onMount: (ctx) => {
      const val = ctx.sheet.querySelector('#calVal');
      const auto = ctx.sheet.querySelector('#calAuto');
      if (auto && hint) {
        auto.addEventListener('click', () => {
          applyCalibration(p1, p2, dist, dist * hint.mmPerUnit, 'mm');
          closeSheet();
        });
      }
      setTimeout(() => { try { val.focus(); } catch (e) {} }, 60);
    },
  });
}

function applyCalibration(p1, p2, dist, actualMM, unit) {
  V.scale = { mmPerUnit: actualMM / dist, unit };
  const s = V.view.s;
  V.annos.push({ type: 'measure', x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], mm: actualMM, w: 2.5 / s, tick: 18 / s, fs: 13 / s, base: true });
  V.pendingP1 = null;
  updateScaleUi();
  renderToolOpts();
  setHint('비례 치수 설정 완료! 이제 두 점을 찍으면 실제 길이가 표시돼요.', 4000);
  toast('비례 치수 설정 완료');
  render();
}

/* ───────────── 실행취소 / 초기화 ───────────── */
function undoAnno() {
  if (V.mode !== 'canvas') return;
  if (!V.annos.length) { toast('되돌릴 표시가 없어요'); return; }
  V.annos.pop();
  if (V.pendingP1) V.pendingP1 = null;
  render();
  renderToolOpts();
}

async function clearAnnos() {
  if (V.mode !== 'canvas') return;
  if (!V.annos.length) { toast('지울 표시가 없어요'); return; }
  const ok = await confirmSheet({ title: '표시를 모두 지울까요?', message: '이 화면에 그린 펜·도형·메모·지우개·치수 표시가 모두 사라져요.', okText: '모두 지우기', cancelText: '취소', danger: true });
  if (!ok) return;
  V.annos.length = 0;
  V.annosByPage[V.pdf.pageIndex] = V.annos;
  V.draft = null; V.pendingP1 = null;
  render();
  renderToolOpts();
}

/* ───────────── 레이어 / 배경 ───────────── */
function toggleLayersPanel() {
  if (V.kind !== 'dxf') return;
  V.layersOpen = !V.layersOpen;
  el.layersPanel.hidden = !V.layersOpen;
  if (V.layersOpen) buildLayersPanel();
}

function buildLayersPanel() {
  if (!V.dxf) return;
  const theme = dxfTheme(V.bg);
  const names = Object.keys(V.dxf.layers).sort((a, b) => (V.dxf.layers[b].count || 0) - (V.dxf.layers[a].count || 0));
  const on = names.filter(n => V.layerVisible[n] !== false).length;
  el.layersPanel.innerHTML = `
    <h4>레이어 <span>켜짐 ${on} / ${names.length}</span></h4>
    ${names.map(n => {
      const L = V.dxf.layers[n];
      const col = layerColor(L, theme);
      return `<div class="layer-row">
        <input type="checkbox" id="ly_${esc(n)}" data-layer="${esc(n)}" ${V.layerVisible[n] !== false ? 'checked' : ''}>
        <span class="layer-swatch" style="background:${col}"></span>
        <label for="ly_${esc(n)}">${esc(n)}</label>
        <small>${L.count || 0}</small>
      </div>`;
    }).join('')}
    <div class="layer-actions">
      <button data-lyact="all">모두 켜기</button>
      <button data-lyact="none">모두 끄기</button>
    </div>`;
  el.layersPanel.querySelectorAll('input[data-layer]').forEach(cb => {
    cb.addEventListener('change', () => {
      V.layerVisible[cb.dataset.layer] = cb.checked;
      const h = el.layersPanel.querySelector('h4 span');
      if (h) h.textContent = `켜짐 ${names.filter(n => V.layerVisible[n] !== false).length} / ${names.length}`;
      render();
    });
  });
  el.layersPanel.querySelectorAll('[data-lyact]').forEach(b => {
    b.addEventListener('click', () => {
      const val = b.dataset.lyact === 'all';
      names.forEach(n => { V.layerVisible[n] = val; });
      buildLayersPanel();
      render();
    });
  });
  el.layersBtn.classList.toggle('on', V.layersOpen);
}

function toggleBg() {
  if (V.kind !== 'dxf') return;
  V.bg = V.bg === 'dark' ? 'light' : 'dark';
  el.stage.classList.toggle('bg-light', V.bg === 'light');
  if (V.layersOpen) buildLayersPanel();
  render();
}

/* ───────────── 저장 / 내보내기 ───────────── */
// '문서·도면 → PDF'에서 파일을 고른 직후 바로 PDF로 저장할 때 쓴다.
export async function convertCurrentToPdf() {
  if (V.mode === 'doc') { await exportDocPdf(); return; }
  if (V.mode === 'canvas') { await exportAsPdf(); return; }
}

function onSaveClick() {
  if (V.mode === 'doc') { exportDocPdf(); return; }
  if (V.mode !== 'canvas') return;
  const hasAnnos = V.annos.length > 0;
  const isPdf = V.kind === 'pdf';
  const body = `
    <div class="file-list">
      <button class="tool-card" id="svPng">${icon('image')}<span class="tc-tx"><b>PNG 이미지로 저장</b><small>${isPdf ? '현재 페이지를' : '도면·사진을'} 고화질 PNG로 저장해요</small></span><span class="tc-arrow">›</span></button>
      <button class="tool-card" id="svPdf">${icon('pdf')}<span class="tc-tx"><b>PDF로 저장</b><small>${isPdf ? '표시한 페이지를 원본 PDF에 합쳐 저장해요' : 'A4 PDF로 저장해요'}</small></span><span class="tc-arrow">›</span></button>
    </div>
    ${!hasAnnos ? '<p class="sheet-sub" style="margin:10px 2px 0">💡 펜·도형·메모·지우개·치수로 표시한 뒤 저장하면 표시까지 함께 저장돼요.</p>' : ''}
  `;
  openSheet({
    title: '저장하기', sub: `${V.name}${isPdf ? ` · ${V.pdf.pageIndex + 1}쪽` : ''}`, body,
    onMount: (ctx) => {
      ctx.sheet.querySelector('#svPng').addEventListener('click', () => { closeSheet(); exportPng(); });
      ctx.sheet.querySelector('#svPdf').addEventListener('click', () => { closeSheet(); exportAsPdf(); });
    },
  });
}

export async function saveResultBlob(name, blob, info = {}) {
  const isAndroid = !!(window.AndroidBridge && typeof window.AndroidBridge.saveFile === 'function');
  let dataUrl = null;
  let savedVia = isAndroid ? 'android' : 'download';
  const doSave = async () => {
    if (isAndroid) {
      dataUrl = dataUrl || await blobToDataURL(blob);
      window.AndroidBridge.saveFile(name, dataUrl);
    } else if (await tossSaveBase64(name, blob)) {
      savedVia = 'toss';
    } else {
      downloadBlob(name, blob);
    }
  };
  await doSave();
  const defaultNote = savedVia === 'android' ? '다운로드 폴더에 저장했어요.'
    : savedVia === 'toss' ? '기기에 파일로 저장했어요.' : '다운로드 폴더로 내려받았어요.';
  openSheet({
    className: 'result-sheet',
    body: `<div class="result-card">
      <div class="result-ic">${icon('check')}</div>
      <h3>${esc(info.title || '저장했어요')}</h3>
      <p>${esc(info.note || defaultNote)}</p>
      <div class="result-name">${icon('file')}<span>${esc(name)}</span></div>
      <div class="result-meta">${esc(fmtBytes(blob.size))}${info.extra ? ' · ' + esc(info.extra) : ''}</div>
    </div>`,
    actions: [
      { label: '다시 저장', kind: 'secondary', icon: 'download', keepOpen: true, onClick: async () => { await doSave(); toast('다시 저장했어요'); return true; } },
      { label: '닫기', kind: 'primary' },
    ],
  });
}

async function buildExportCanvas({ pageIndex, annos, contentW, contentH }) {
  const cw = contentW || V.content.w, ch = contentH || V.content.h;
  const longSide = Math.max(cw, ch) || 1;
  const es = Math.min(4, 3200 / longSide);
  const W = Math.max(1, Math.round(cw * es)), H = Math.max(1, Math.round(ch * es));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  const lw = Math.max(1, 1.25 * es / (V.refS || es));
  paintScene(ctx, { s: es, tx: 0, ty: 0 }, { dpr: 1, width: W, height: H, export: true, lw, annos: annos || [], pageIndex });
  return c;
}

async function exportPng() {
  if (V.busy) return;
  V.busy = true;
  try {
    toast('고화질 PNG 만드는 중…', 1000);
    const c = await buildExportCanvas({ annos: V.annos });
    const blob = await canvasToBlob(c, 'image/png');
    if (!blob) throw new Error('PNG를 만들지 못했어요');
    const suffix = V.kind === 'pdf' ? `_p${V.pdf.pageIndex + 1}_마킹` : '_마킹';
    const name = baseName(V.name) + suffix + '.png';
    await saveResultBlob(name, blob, { title: 'PNG로 저장했어요', note: '표시까지 함께 저장한 고화질 이미지예요.', extra: `${c.width}×${c.height}px` });
    logAitEvent('fileview_export', { mode: 'canvas', format: 'png' });
  } catch (e) {
    toast('PNG를 만들지 못했어요: ' + (e && e.message ? e.message : e));
  } finally { V.busy = false; }
}

async function exportAsPdf() {
  if (V.busy) return;
  V.busy = true;
  try {
    if (V.kind === 'pdf') { await exportAnnotatedPdf(); return; }
    toast('PDF 만드는 중…', 1200);
    const { PDFDocument } = window.PDFLib;
    const c = await buildExportCanvas({ annos: V.annos });
    const pngBytes = dataURLToBytes(c.toDataURL('image/png'));
    const doc = await PDFDocument.create();
    const img = await doc.embedPng(pngBytes);
    const W = c.width, H = c.height;
    const landscape = W > H;
    const pw = landscape ? 841.89 : 595.28, ph = landscape ? 595.28 : 841.89;
    const page = doc.addPage([pw, ph]);
    const margin = 20;
    const sc = Math.min((pw - margin * 2) / W, (ph - margin * 2) / H);
    const dw = W * sc, dh = H * sc;
    page.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
    const bytes = await doc.save();
    const hasMark = V.annos.length > 0;
    const name = baseName(V.name) + (hasMark ? '_마킹' : '') + '.pdf';
    await saveResultBlob(name, new Blob([bytes], { type: 'application/pdf' }), { title: 'PDF로 저장했어요', note: hasMark ? '표시한 화면을 A4 PDF로 저장했어요.' : '도면·사진을 A4 PDF로 저장했어요.', extra: '1쪽' });
    logAitEvent('fileview_export', { mode: 'canvas', format: 'pdf' });
  } catch (e) {
    toast('PDF를 만들지 못했어요: ' + (e && e.message ? e.message : e));
  } finally { V.busy = false; }
}

async function exportAnnotatedPdf() {
  const annotated = Object.keys(V.annosByPage).filter(k => (V.annosByPage[k] || []).length).map(Number).sort((a, b) => a - b);
  if (!annotated.length) { toast('표시한 내용이 없어요. 먼저 펜·도형으로 표시해 주세요.'); return; }
  toast('표시를 원본 PDF에 합치는 중…', 1400);
  const { PDFDocument } = window.PDFLib;
  const pdfDoc = await PDFDocument.load(V.bytes.slice().buffer, { ignoreEncryption: true });
  const pages = pdfDoc.getPages();
  for (const i of annotated) {
    if (i >= pages.length) continue;
    // 화면에 연 적이 없거나 캐시에서 밀려난 페이지는 그때 다시 렌더해 표시를 얹는다
    let entry = V.pdf.pages[i];
    if (!entry) {
      try { entry = await renderPdfPageToCache(i); } catch (e) { entry = null; }
    }
    if (!entry) continue;
    // 표시(펜·도형·메모·치수)만 투명 PNG 로 그려 원본 페이지 위에 얹는다 → 원본 글자·벡터·링크 그대로 유지
    const es = Math.min(3, 2400 / Math.max(entry.w, entry.h));
    const W = Math.round(entry.w * es), H = Math.round(entry.h * es);
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    paintScene(ctx, { s: es, tx: 0, ty: 0 }, { dpr: 1, width: W, height: H, export: true, lw: 1, annos: V.annosByPage[i], pageIndex: i, annosOnly: true });
    const pngBytes = dataURLToBytes(c.toDataURL('image/png'));
    const img = await pdfDoc.embedPng(pngBytes);
    const pg = pages[i];
    pg.drawImage(img, { x: 0, y: 0, width: pg.getWidth(), height: pg.getHeight() });
  }
  const bytes = await pdfDoc.save();
  const name = baseName(V.name) + '_마킹.pdf';
  await saveResultBlob(name, new Blob([bytes], { type: 'application/pdf' }), { title: 'PDF로 저장했어요', note: '표시한 페이지를 원본 PDF에 합쳐 저장했어요.', extra: `${V.pdf.numPages}쪽` });
  logAitEvent('fileview_export', { mode: 'canvas', format: 'pdf' });
}

/* ───────────── 문서(HTML) 뷰어 ───────────── */
export function showDoc(doc, { name, size, kind, rawText, editable, headerNote = '' }) {
  resetState();
  V.open = true; V.mode = 'doc'; V.kind = kind; V.name = name; V.size = size;
  V.doc = doc; V.rawText = rawText || ''; V.editable = !!editable; V.editing = false;
  el.viewer.classList.add('is-open');
  el.viewer.setAttribute('aria-hidden', 'false');
  updateHeader(`${KIND_LABEL[kind] || '문서'} · ${fmtBytes(size)}${headerNote ? ' · ' + headerNote : ''}`);
  el.canvas.style.display = 'none';
  el.dxfHud.hidden = true; el.pageNav.hidden = true; el.zoomHud.hidden = true; el.scaleBadge.hidden = true;
  el.layersPanel.hidden = true; el.notice.hidden = true;
  el.docScroll.hidden = false;
  el.docScroll.scrollTop = 0;
  el.toolOpts.hidden = true; el.toolOpts.innerHTML = '';
  el.save.innerHTML = `${icon('pdf')}<span>PDF 저장</span>`;
  el.undo.hidden = true; el.clear.hidden = true;
  renderDocMode();
  renderDocToolRow();
}

function renderDocMode() {
  if (!V.doc) return;
  if (V.editing) {
    el.docPaper.innerHTML = `
      <div class="doc-editor">
        <div class="doc-sheet-meta">텍스트 편집 · 수정한 뒤 [적용]을 누르면 문서가 바뀌고 PDF로 저장할 수 있어요.</div>
        <textarea id="docEditor" spellcheck="false">${esc(V.rawText)}</textarea>
        <div class="doc-edit-bar">
          <button class="btn secondary sm" data-docact="cancel">취소</button>
          <button class="btn primary sm" data-docact="apply">적용</button>
        </div>
      </div>`;
    const ta = el.docPaper.querySelector('#docEditor');
    ta.addEventListener('input', () => { V.rawText = ta.value; });
    return;
  }
  el.docPaper.innerHTML = renderDocHtml(V.doc);
  attachDocTabHandlers(el.docPaper);
}

function renderDocToolRow() {
  if (V.mode !== 'doc') return;
  const editBtn = V.editable ? `<button class="tool-btn" data-docact="edit">${icon('edit')}<span>텍스트 편집</span></button>` : '';
  el.toolRow.innerHTML = `<button class="tool-btn" data-docact="pdf">${icon('pdf')}<span>PDF로 저장</span></button>${editBtn}`;
}

function startDocEdit() {
  if (!V.editable) return;
  V.editing = true;
  renderDocMode();
  el.docScroll.scrollTop = 0;
  const ta = el.docPaper.querySelector('#docEditor');
  if (ta) { try { ta.focus(); } catch (e) {} }
}

function applyDocEdit() {
  const ta = el.docPaper.querySelector('#docEditor');
  const text = ta ? ta.value : V.rawText;
  V.rawText = text;
  V.doc.blocks = V.kind === 'md' ? parseMarkdown(text) : parsePlainText(text);
  V.editing = false;
  renderDocMode();
  el.docScroll.scrollTop = 0;
  toast('수정한 내용을 반영했어요. PDF로 저장해 보세요.');
}

export async function exportDocPdf() {
  if (!V.doc || V.busy) return;
  V.busy = true;
  try {
    el.loading.hidden = false; el.loadingText.textContent = '한글 글꼴로 PDF를 만드는 중…';
    const blocks = docToPdfBlocks(V.doc);
    const bytes = await blocksToPdfBytes(blocks, { footer: V.name });
    el.loading.hidden = true;
    const name = baseName(V.name) + '.pdf';
    await saveResultBlob(name, new Blob([bytes], { type: 'application/pdf' }), { title: 'PDF로 저장했어요', note: '문서를 A4 PDF로 만들었어요.' });
    logAitEvent('fileview_export', { mode: 'document', format: 'pdf' });
  } catch (e) {
    el.loading.hidden = true;
    toast('PDF를 만들지 못했어요: ' + (e && e.message ? e.message : e));
  } finally { V.busy = false; }
}

/* ───────────── 안내(지원 예정/오류) 화면 ───────────── */
export function showNotice({ title, message, kind = 'info', fileName = '', onOpenOther = null, tip = '' }) {
  resetState();
  V.open = true; V.mode = 'notice'; V.kind = kind; V.name = fileName || title;
  el.viewer.classList.add('is-open');
  el.viewer.setAttribute('aria-hidden', 'false');
  updateHeader(fileName ? `안내 · ${fileName}` : '안내');
  el.canvas.style.display = 'none';
  el.dxfHud.hidden = true; el.pageNav.hidden = true; el.zoomHud.hidden = true; el.scaleBadge.hidden = true;
  el.layersPanel.hidden = true; el.docScroll.hidden = true;
  el.vtools.style.display = 'none';
  el.undo.hidden = true; el.clear.hidden = true; el.save.hidden = true;
  el.notice.hidden = false;
  el.notice.innerHTML = `
    <div class="vnotice-card">
      <div class="vnotice-ic">${icon(kind === 'error' ? 'warning' : kind === 'dwg' || kind === 'hwp' ? 'dxf' : 'doc')}</div>
      <h3>${esc(title)}</h3>
      <p class="vnotice-msg">${esc(message)}</p>
      ${tip ? `<p>${esc(tip)}</p>` : ''}
      <div class="vnotice-actions">
        <button class="btn primary" id="vNoticeOpen">${icon('folder')} 다른 파일 열기</button>
        <button class="btn secondary" id="vNoticeBack">홈으로</button>
      </div>
    </div>`;
  const openBtn = el.notice.querySelector('#vNoticeOpen');
  const backBtn = el.notice.querySelector('#vNoticeBack');
  openBtn.addEventListener('click', () => { const cb = onOpenOther; closeViewer(); if (cb) cb(); });
  backBtn.addEventListener('click', () => closeViewer());
}

/* ───────────── 변환 중 화면 (홈서버 변환 대기) ───────────── */
export function showBusy({ title = '변환 중…', message = '', fileName = '' } = {}) {
  resetState();
  V.open = true; V.mode = 'busy'; V.kind = 'busy'; V.name = fileName || title;
  el.viewer.classList.add('is-open');
  el.viewer.setAttribute('aria-hidden', 'false');
  updateHeader(fileName ? `변환 중 · ${fileName}` : title);
  el.canvas.style.display = 'none';
  el.dxfHud.hidden = true; el.pageNav.hidden = true; el.zoomHud.hidden = true; el.scaleBadge.hidden = true;
  el.layersPanel.hidden = true; el.notice.hidden = true; el.docScroll.hidden = true;
  el.vtools.style.display = 'none';
  el.undo.hidden = true; el.clear.hidden = true; el.save.hidden = true;
  el.loading.hidden = false;
  el.loadingText.textContent = message || title;
}
export function updateBusyText(text) {
  if (V.mode === 'busy' && el.loadingText) el.loadingText.textContent = text;
}

/* ───────────── PDF 글자 검색 (v1.1.0) ─────────────
   pdfjs getTextContent()의 텍스트 아이템을 줄 단위로 합쳐 대소문자를 무시하고 찾는다.
   찾은 위치는 캔버스(content 좌표)에 반투명 하이라이트로 그려 확대·이동을 따라간다. */
const DASH_RE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
function normSearchChar(ch) {
  let n = ch;
  try { if (ch.normalize) n = ch.normalize('NFKC'); } catch (e) { /* 무시 */ }
  return n.replace(DASH_RE, '-').toLowerCase();
}
function normalizeSearchQuery(q) {
  let out = '';
  const s = String(q || '').replace(/\u00a0/g, ' ');
  for (const ch of s) out += normSearchChar(ch);
  return out.replace(/\s+/g, ' ').trim();
}

function searchLinesFromItems(items) {
  const lines = [];
  for (const it of items || []) {
    if (!it || !it.str || !it.str.trim()) continue;
    const tol = Math.max(3, (it.fs || 12) * 0.5);
    let line = null;
    for (let k = lines.length - 1; k >= 0 && k >= lines.length - 8; k--) {
      if (Math.abs(lines[k].baseline - it.baseline) <= tol) { line = lines[k]; break; }
    }
    if (!line) { line = { baseline: it.baseline, items: [] }; lines.push(line); }
    line.items.push(it);
  }
  for (const ln of lines) ln.items.sort((a, b) => a.x - b.x);
  return lines;
}

function buildLineNorm(line) {
  let norm = '';
  const map = [];
  let raw = '';
  line.items.forEach((it, idx) => {
    if (idx > 0) {
      const prev = line.items[idx - 1];
      const gap = it.x - (prev.x + prev.w);
      if (gap > (it.fs || 12) * 0.22 && !/\s$/.test(raw) && !/^\s/.test(it.str)) {
        norm += ' '; map.push(null); raw += ' ';
      }
    }
    raw += it.str;
    for (let o = 0; o < it.str.length; o++) {
      const n = normSearchChar(it.str[o]);
      for (let j = 0; j < n.length; j++) {
        const c = n[j];
        if (/\s/.test(c)) {
          if (!norm.length || norm[norm.length - 1] === ' ') continue;
          norm += ' '; map.push({ i: idx, o, len: it.str.length });
        } else {
          norm += c; map.push({ i: idx, o, len: it.str.length });
        }
      }
    }
  });
  return { norm, map, raw };
}

function findMatchesInItems(items, normQuery, pageIndex) {
  const out = [];
  if (!normQuery) return out;
  for (const line of searchLinesFromItems(items)) {
    const ln = buildLineNorm(line);
    if (!ln.norm) continue;
    let from = 0;
    while (from <= ln.norm.length - normQuery.length) {
      const at = ln.norm.indexOf(normQuery, from);
      if (at < 0) break;
      const end = at + normQuery.length;
      // 일치 구간을 텍스트 아이템별 사각형으로 분해
      const groups = [];
      for (let k = at; k < end; k++) {
        const m = ln.map[k];
        if (!m) continue;
        let g = groups[groups.length - 1];
        if (!g || g.i !== m.i) { g = { i: m.i, o1: m.o, o2: m.o + 1 }; groups.push(g); }
        else { g.o1 = Math.min(g.o1, m.o); g.o2 = Math.max(g.o2, m.o + 1); }
      }
      const rects = [];
      for (const g of groups) {
        const it = line.items[g.i];
        if (!it) continue;
        const len = Math.max(1, it.str.length);
        const x1 = it.x + it.w * (g.o1 / len);
        const x2 = it.x + it.w * (g.o2 / len);
        rects.push({ x: x1 - 1.5, y: it.y - 1.5, w: Math.max(3, x2 - x1 + 3), h: Math.max(6, (it.h || it.fs * 1.2)) + 3 });
      }
      if (rects.length) out.push({ pageIndex, rects, text: ln.raw.trim().slice(0, 120), at });
      from = at + Math.max(1, normQuery.length);
    }
  }
  return out;
}

async function getPageTextItemsForSearch(i) {
  if (V.pdfTextCache && V.pdfTextCache[i]) return V.pdfTextCache[i];
  if (V.pdf.pages[i] && Array.isArray(V.pdf.pages[i].textItems)) {
    V.pdfTextCache[i] = V.pdf.pages[i].textItems;
    return V.pdfTextCache[i];
  }
  const page = await V.pdf.doc.getPage(i + 1);
  const viewport = page.getViewport({ scale: PDF_RENDER_SCALE });
  const info = await extractPdfTextItems(page, viewport);
  try { page.cleanup(); } catch (e) {}
  if (!V.pdfTextCache) V.pdfTextCache = {};
  V.pdfTextCache[i] = info.items || [];
  return V.pdfTextCache[i];
}

function updateSearchUi() {
  if (!el.searchBar) return;
  const st = V.search;
  el.searchBar.hidden = !st.open;
  const hasMatches = st.searched && st.matches.length > 0 && st.index >= 0;
  let text = st.status || '';
  if (hasMatches) text = `${st.index + 1} / ${st.matches.length} · ${st.matches[st.index].pageIndex + 1}p`;
  if (el.searchStatus) {
    el.searchStatus.textContent = text;
    el.searchStatus.classList.toggle('warn', !!(st.noText || (st.searched && !st.busy && !st.matches.length && st.query && st.query.trim())));
  }
  const canNav = st.searched && st.matches.length > 0 && !st.busy;
  if (el.searchPrev) el.searchPrev.disabled = !canNav;
  if (el.searchNext) el.searchNext.disabled = !canNav;
  if (el.searchBtn) el.searchBtn.classList.toggle('on', !!st.open);
}

function isViewAtFit() {
  return V.fitS > 0 && Math.abs(V.view.s - V.fitS) <= Math.max(1e-6, V.fitS * 0.002);
}

function refitAfterSearchToggle(atFit) {
  // 검색 바를 열고 닫으면 도면 영역 높이가 바뀐다. 사용자가 확대·이동하지 않은 '맞춤' 상태일 때만 새 영역에 다시 맞춘다.
  if (!atFit) { render(); return; }
  requestAnimationFrame(() => { if (V.open && V.mode === 'canvas') fitView(); });
}

function openPdfSearch() {
  if (V.kind !== 'pdf' || !V.pdf.doc || V.mode !== 'canvas') return;
  const atFit = isViewAtFit();
  V.search.open = true;
  updateSearchUi();
  refitAfterSearchToggle(atFit);
  setTimeout(() => { try { el.searchInput.focus(); el.searchInput.select(); } catch (e) {} }, 40);
}

function closePdfSearch() {
  if (!V.search.open) return;
  const atFit = isViewAtFit();
  V.search.token++;
  V.search.open = false;
  V.search.busy = false;
  updateSearchUi();
  refitAfterSearchToggle(atFit);
}

function togglePdfSearch() { if (V.search.open) closePdfSearch(); else openPdfSearch(); }

let searchDebounce = 0;
function onPdfSearchInput() {
  const q = (el.searchInput && el.searchInput.value) || '';
  if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = 0; }
  const st = V.search;
  st.token++;
  st.query = q; st.matches = []; st.index = -1; st.searched = false; st.navigated = false; st.busy = false; st.noText = false; st.status = '';
  if (!q.trim()) { updateSearchUi(); render(); return; }
  updateSearchUi();
  searchDebounce = setTimeout(() => { searchDebounce = 0; runPdfSearch(q); }, 200);
}

async function runPdfSearch(rawQuery) {
  if (V.kind !== 'pdf' || !V.pdf.doc) return;
  const normQuery = normalizeSearchQuery(rawQuery);
  const st = V.search;
  if (!normQuery) return;
  const token = ++st.token;
  st.query = rawQuery; st.matches = []; st.index = -1; st.searched = false; st.navigated = false; st.noText = false; st.busy = true; st.status = '검색 중…';
  updateSearchUi(); render();
  const matches = [];
  let hasText = false;
  let done = 0;
  try {
    for (let i = 0; i < V.pdf.numPages; i++) {
      if (V.search !== st || token !== st.token) return;
      const items = await getPageTextItemsForSearch(i);
      if (V.search !== st || token !== st.token) return;
      if (!hasText && items.some((it) => it && it.str && it.str.trim())) hasText = true;
      const found = findMatchesInItems(items, normQuery, i);
      for (const m of found) matches.push(m);
      done++;
      st.status = `검색 중… ${done}/${V.pdf.numPages}쪽`;
      updateSearchUi();
      if (i % 3 === 2) await new Promise((r) => setTimeout(r, 0));
    }
  } catch (e) {
    if (V.search !== st || token !== st.token) return;
    st.busy = false; st.searched = true;
    st.status = '검색하는 중 문제가 생겼어요. 다시 시도해 주세요.';
    updateSearchUi(); return;
  }
  if (V.search !== st || token !== st.token) return;
  st.busy = false; st.searched = true; st.hasText = hasText; st.matches = matches;
  if (!hasText) {
    st.noText = true; st.index = -1;
    st.status = '텍스트 정보가 없는 이미지 PDF라 문자 검색을 할 수 없습니다';
    updateSearchUi(); render(); return;
  }
  if (!matches.length) {
    st.index = -1;
    st.status = `"${String(rawQuery).trim()}" 검색 결과가 없습니다`;
    updateSearchUi(); render(); return;
  }
  st.index = 0; st.navigated = false;
  updateSearchUi(); render();
}

async function gotoSearchMatch(dir) {
  if (V.kind !== 'pdf' || !V.pdf.doc) return;
  const st = V.search;
  if (searchDebounce) { clearTimeout(searchDebounce); searchDebounce = 0; if (el.searchInput && el.searchInput.value.trim()) await runPdfSearch(el.searchInput.value); }
  if (st.busy) return;
  if (!st.searched) {
    if (!String(el.searchInput && el.searchInput.value || st.query || '').trim()) return;
    await runPdfSearch((el.searchInput && el.searchInput.value) || st.query);
  }
  if (V.search !== st || !st.matches.length) return;
  if (!st.navigated) {
    st.navigated = true;
    st.index = dir >= 0 ? Math.max(0, st.index) : st.matches.length - 1;
  } else {
    st.index = (st.index + dir + st.matches.length) % st.matches.length;
  }
  updateSearchUi();
  await focusSearchMatch(st.matches[st.index]);
  if (V.search === st) updateSearchUi();
}

async function focusSearchMatch(m) {
  if (!m) return;
  if (m.pageIndex !== V.pdf.pageIndex) await gotoPdfPage(m.pageIndex);
  if (!V.open || V.kind !== 'pdf' || V.pdf.pageIndex !== m.pageIndex) return;
  if (!m.rects.length) return;
  let minX = m.rects[0].x, minY = m.rects[0].y, maxX = m.rects[0].x + m.rects[0].w, maxY = m.rects[0].y + m.rects[0].h;
  for (const q of m.rects) { minX = Math.min(minX, q.x); minY = Math.min(minY, q.y); maxX = Math.max(maxX, q.x + q.w); maxY = Math.max(maxY, q.y + q.h); }
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  // 찾은 글자가 눈에 띄게: 너무 축소돼 있으면 약 2배로 키워 보여 주고, 이미 확대돼 있으면 배율은 유지한다.
  const want = Math.max(V.fitS * 2.0, 1e-6);
  const maxS = Math.max(V.fitS * 160, 30);
  if (V.view.s < want) V.view.s = Math.min(want, maxS);
  V.view.tx = V.cssW / 2 - cx * V.view.s;
  V.view.ty = V.cssH / 2 - cy * V.view.s;
  updateZoomLabel();
  render();
}

function drawSearchHighlights(ctx, view, dpr, pageIndex) {
  const st = V.search;
  if (!st.matches.length) return;
  const k = view.s * dpr;
  const ox = view.tx * dpr, oy = view.ty * dpr;
  const active = (st.navigated && st.index >= 0) ? st.matches[st.index] : null;
  ctx.save();
  for (const m of st.matches) {
    if (m.pageIndex !== pageIndex) continue;
    const isActive = active === m;
    for (const r of m.rects) {
      const x = r.x * k + ox, y = r.y * k + oy, w = r.w * k, h = r.h * k;
      ctx.fillStyle = isActive ? 'rgba(249,115,22,.56)' : 'rgba(250,204,21,.42)';
      ctx.fillRect(x, y, w, h);
      if (isActive) {
        ctx.strokeStyle = 'rgba(234,88,12,.95)';
        ctx.lineWidth = Math.max(1.5 * dpr, 2 * dpr);
        ctx.strokeRect(x, y, w, h);
      }
    }
  }
  ctx.restore();
}

/* ───────────── 테스트/디버그용 ───────────── */
export function debugRedrawNow() {
  if (V.mode === 'canvas' && V.open) paintScene(el.ctx, V.view, { dpr: V.dpr, width: el.canvas.width, height: el.canvas.height, export: false });
}
