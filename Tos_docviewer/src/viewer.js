/* 뷰어 — DXF/이미지/PDF 캔버스 뷰어 + 마킹 + 비례 치수 측정 + 내보내기(PNG/PDF) + 문서(HTML) 뷰어/알림 */
import {
  $, esc, toast, openSheet, closeSheet, isSheetOpen, confirmSheet, downloadBlob, blobToDataURL,
  loadImage, canvasToBlob, dataURLToBytes, icon, baseName, fmtBytes, fmtNum, KIND_LABEL,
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
  { id: 'measure', label: '치수', icon: 'ruler' },
];
// 메모 글자 크기 4단계 — 화면·PNG·PDF 모두 같은 배율로 그려진다.
const MEMO_BASE_PX = 15;
const MEMO_SIZES = [
  { id: 'sm', label: '작게', mul: 0.72 },
  { id: 'md', label: '보통', mul: 1.0 },
  { id: 'lg', label: '크게', mul: 1.6 },
  { id: 'xl', label: '아주 크게', mul: 2.3 },
];
function memoSizeDef(id) { return MEMO_SIZES.find(s => s.id === id) || MEMO_SIZES[1]; }
// 메모 글자 두께 3단계 — 입력 시트 미리보기 · 캔버스 · PNG/PDF 저장 모두 같은 두께로 그려진다.
// css: 글꼴 굵기, stroke: 글자 크기 대비 외곽선 두께(0이면 외곽선 없음), strokeAlpha: 어두운 외곽선(배경과 무관하게 또렷하게), previewStroke: 시트 미리보기용 같은 색 외곽선(px)
const MEMO_WEIGHTS = [
  { id: 'thin', label: '얇게', css: 300, stroke: 0, strokeAlpha: 0, previewStroke: 0 },
  { id: 'normal', label: '보통', css: 500, stroke: 0.045, strokeAlpha: 0.42, previewStroke: 0.4 },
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
  scale: null, pendingP1: null,
  pointers: new Map(), gesture: null,
  hintTimer: null, rafId: 0, dragPdfItem: null,
  busy: false,
};

const el = {};
let inited = false;

export function initViewer() {
  if (inited) return;
  inited = true;
  el.viewer = document.getElementById('scrViewer');
  el.back = document.getElementById('vBack');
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

  // 아이콘 버튼
  el.back.innerHTML = icon('back');
  el.undo.innerHTML = icon('undo');
  el.clear.innerHTML = icon('trash');
  el.zoomIn.textContent = '+';
  el.zoomOut.textContent = '−';

  // 이벤트
  el.back.addEventListener('click', () => closeViewer());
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
      resizeCanvas();
      fitView();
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
  V.scale = null; V.pendingP1 = null; V.pointers.clear(); V.gesture = null; V.busy = false;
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
export async function openCanvasFile({ name, size, bytes, kind }) {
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
    if (kind === 'dxf') await openDxf(name, size, bytes);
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

async function openDxf(name, size, bytes) {
  const model = parseDxfBuffer(bytes);
  V.dxf = model;
  V.content = { w: Math.max(1e-6, model.bounds.maxX - model.bounds.minX), h: Math.max(1e-6, model.bounds.maxY - model.bounds.minY) };
  V.layerVisible = {};
  for (const n of Object.keys(model.layers)) V.layerVisible[n] = model.layers[n].visible !== false;
  V.bg = 'dark';
  updateHeader(`DXF 도면 · ${fmtBytes(size)} · 레이어 ${Object.keys(model.layers).length}개 · 도형 ${model.entities.length}개`);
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
  updateHeader(`PDF · ${fmtBytes(size)} · ${pdf.numPages}쪽`);
  el.dxfHud.hidden = true;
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
  const entry = { canvas, w: canvas.width, h: canvas.height };
  V.pdf.pages[i] = entry;
  return entry;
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
  } else if (a.type === 'text') {
    const fs = Math.max(10 * dpr, a.fs * k);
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
    } else if (g.tool === 'shape') {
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
    setHint('메모를 넣을 위치를 눌러 주세요. 크기·두께·색을 먼저 고를 수 있어요.', 4000);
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
    const memoSizeRow = MEMO_SIZES.map(s => `<button class="size-chip memo-size-opt ${V.memoSize === s.id ? 'on' : ''}" data-memo-size="${s.id}">${esc(s.label)}</button>`).join('');
    const memoWeightRow = MEMO_WEIGHTS.map(w => `<button class="size-chip memo-weight-opt w-${w.id} ${V.memoWeight === w.id ? 'on' : ''}" data-memo-weight="${w.id}">${esc(w.label)}</button>`).join('');
    el.toolOpts.innerHTML = `<span class="opt-label">글자 크기</span>${memoSizeRow}<span class="opt-label" style="margin-left:4px">두께</span>${memoWeightRow}<span class="opt-label" style="margin-left:4px">색</span>${colorRow}`;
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
function promptTextAt(c) {
  let selSize = V.memoSize;
  let selWeight = V.memoWeight;
  let selColor = V.color;
  const sizeBtns = MEMO_SIZES.map(s => `<button type="button" class="chip memo-size-chip ${s.id === selSize ? 'on' : ''}" data-memo-size="${s.id}" aria-pressed="${s.id === selSize}">${esc(s.label)}</button>`).join('');
  const weightBtns = MEMO_WEIGHTS.map(w => `<button type="button" class="chip memo-weight-chip w-${w.id} ${w.id === selWeight ? 'on' : ''}" data-memo-weight="${w.id}" aria-pressed="${w.id === selWeight}">${esc(w.label)}</button>`).join('');
  const colorBtns = COLORS.map(col => `<button type="button" class="color-dot ${col.hex === selColor ? 'on' : ''}" data-memo-color="${col.hex}" title="${col.name}" aria-label="${col.name}"><i style="background:${col.hex}"></i></button>`).join('');
  openSheet({
    title: '메모 입력',
    sub: '도면·사진 위에 표시할 내용을 적어 주세요. 글자 크기·두께·색도 고를 수 있어요.',
    body: `
      <div class="field"><span>메모 내용</span><textarea id="txMemo" rows="3" placeholder="예: 이 구간 배관 교체 확인" style="min-height:84px"></textarea></div>
      <div class="field"><span>글자 크기</span><div class="chips memo-size-chips" id="memoSizeChips">${sizeBtns}</div></div>
      <div class="field"><span>글자 두께</span><div class="chips memo-weight-chips" id="memoWeightChips">${weightBtns}</div></div>
      <div class="field"><span>글자 색</span><div class="memo-color-row" id="memoColorRow">${colorBtns}</div></div>
      <div class="memo-preview-box"><span class="memo-preview-label">미리보기</span><div class="memo-preview" id="memoPreview"></div></div>`,
    actions: [
      {
        label: '메모 추가', kind: 'primary', icon: 'text', keepOpen: true,
        onClick: (ctx) => {
          const ta = ctx.sheet.querySelector('#txMemo');
          const v = (ta.value || '').trim();
          if (!v) { toast('메모 내용을 입력해 주세요'); ta.focus(); return true; }
          const d = memoSizeDef(selSize);
          const wd = memoWeightDef(selWeight);
          V.annos.push({
            type: 'text', x: c[0], y: c[1], text: v, color: selColor,
            size: d.id, mul: d.mul, weight: wd.id,
            fs: (MEMO_BASE_PX * d.mul) / V.view.s, w: 2 / V.view.s,
          });
          V.memoSize = d.id; V.memoWeight = wd.id; V.color = selColor;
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
      const paint = () => {
        const d = memoSizeDef(selSize);
        const wd = memoWeightDef(selWeight);
        prev.textContent = (ta.value || '').trim() || '이 구간 배관 교체 확인';
        prev.style.fontSize = `${Math.round(MEMO_BASE_PX * d.mul * 1.1)}px`;
        prev.style.color = selColor;
        prev.style.fontWeight = String(wd.css);
        prev.style.webkitTextStroke = wd.previewStroke > 0 ? `${wd.previewStroke}px ${selColor}` : '';
        prev.dataset.weight = wd.id;
      };
      const sizeChips = Array.from(ctx.sheet.querySelectorAll('#memoSizeChips [data-memo-size]'));
      sizeChips.forEach(b => b.addEventListener('click', () => {
        selSize = b.dataset.memoSize; V.memoSize = selSize;
        sizeChips.forEach(x => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false'); });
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
}

async function clearAnnos() {
  if (V.mode !== 'canvas') return;
  if (!V.annos.length) { toast('지울 표시가 없어요'); return; }
  const ok = await confirmSheet({ title: '표시를 모두 지울까요?', message: '이 화면에 그린 펜·도형·메모·치수 표시가 모두 사라져요.', okText: '모두 지우기', cancelText: '취소', danger: true });
  if (!ok) return;
  V.annos.length = 0;
  V.annosByPage[V.pdf.pageIndex] = V.annos;
  V.draft = null; V.pendingP1 = null;
  render();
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
    ${!hasAnnos ? '<p class="sheet-sub" style="margin:10px 2px 0">💡 펜·도형·메모·치수로 표시한 뒤 저장하면 표시까지 함께 저장돼요.</p>' : ''}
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
  const doSave = async () => {
    if (isAndroid) {
      dataUrl = dataUrl || await blobToDataURL(blob);
      window.AndroidBridge.saveFile(name, dataUrl);
    } else {
      downloadBlob(name, blob);
    }
  };
  await doSave();
  openSheet({
    className: 'result-sheet',
    body: `<div class="result-card">
      <div class="result-ic">${icon('check')}</div>
      <h3>${esc(info.title || '저장했어요')}</h3>
      <p>${esc(info.note || (isAndroid ? '다운로드 폴더에 저장했어요.' : '다운로드 폴더로 내려받았어요.'))}</p>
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
    const entry = V.pdf.pages[i];
    if (!entry) continue; // 아직 화면에 연 적 없는 페이지는 원본 유지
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
}

/* ───────────── 문서(HTML) 뷰어 ───────────── */
export function showDoc(doc, { name, size, kind, rawText, editable }) {
  resetState();
  V.open = true; V.mode = 'doc'; V.kind = kind; V.name = name; V.size = size;
  V.doc = doc; V.rawText = rawText || ''; V.editable = !!editable; V.editing = false;
  el.viewer.classList.add('is-open');
  el.viewer.setAttribute('aria-hidden', 'false');
  updateHeader(`${KIND_LABEL[kind] || '문서'} · ${fmtBytes(size)}`);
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
        <button class="btn secondary" id="vNoticeBack">닫기</button>
      </div>
    </div>`;
  const openBtn = el.notice.querySelector('#vNoticeOpen');
  const backBtn = el.notice.querySelector('#vNoticeBack');
  openBtn.addEventListener('click', () => { const cb = onOpenOther; closeViewer(); if (cb) cb(); });
  backBtn.addEventListener('click', () => closeViewer());
}

/* ───────────── 테스트/디버그용 ───────────── */
export function debugRedrawNow() {
  if (V.mode === 'canvas' && V.open) paintScene(el.ctx, V.view, { dpr: V.dpr, width: el.canvas.width, height: el.canvas.height, export: false });
}
