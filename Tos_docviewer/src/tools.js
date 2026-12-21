/* 만들기 · 변환 도구들 — 사진→PDF, PDF 합치기, PDF 페이지 편집, PDF 서명·도장, 문서 작성→PDF */
import {
  $, $$, esc, toast, openSheet, closeSheet, icon, baseName, fmtBytes, fmtNum, todayISO, stampCompact,
  blobToDataURL, loadImage, dataURLToBytes, canvasToBlob, logAitEvent, logAitScreen,
} from './util.js';
import { saveResultBlob } from './viewer.js';
import { blocksToPdfBytes } from './pdf-layout.js';
import { apiConvertPdfToDocx } from './api.js';

export const TOOLS = [
  { id: 'topdf', title: '문서·도면 → PDF', short: 'HWPX·DOCX·XLSX·DXF → PDF', desc: '한글·워드·엑셀·텍스트·캐드 도면 파일을 골라 바로 PDF로 저장해요', icon: 'pdf', tone: '' },
  { id: 'pdftoword', title: 'PDF → Word(.docx)', short: 'PDF를 편집 가능한 Word로', desc: 'PDF의 글자·문단·페이지를 뽑아 편집 가능한 .docx로 만들어요 (홈서버)', icon: 'doc', tone: 'violet' },
  { id: 'photos', title: '사진 → PDF', short: '사진 여러 장을 PDF 하나로', desc: '현장 사진을 순서대로 묶어 PDF 한 파일로 만들어요', icon: 'image', tone: 'green' },
  { id: 'merge', title: 'PDF 합치기', short: 'PDF 여러 개를 하나로', desc: '도면·견적서·확인서 PDF를 순서대로 합쳐요', icon: 'merge', tone: '' },
  { id: 'pages', title: 'PDF 페이지 편집', short: '삭제 · 추출 · 순서', desc: '필요한 페이지만 추출하거나 빼고 순서를 바꿔요', icon: 'pdf', tone: 'red' },
  { id: 'sign', title: 'PDF 서명 · 도장', short: '손글씨 서명 · 확인 도장', desc: 'PDF 위에 서명이나 확인 도장을 찍어 저장해요', icon: 'sign', tone: 'amber' },
  { id: 'write', title: '문서 작성 → PDF', short: '작업일지 · 확인서', desc: '현장 작업일지·확인서를 빠르게 쓰고 PDF로 저장해요', icon: 'write', tone: 'violet' },
];

const el = {};
let cur = null; // 현재 도구 상태
let activeToolId = null;

export function initTools() {
  // v1.0.6: 자체 헤더·뒤로가기 버튼 제거. 뒤로가기는 토스 내비게이션 바·시스템 뒤로가기(backEvent)로 closeTool된다.
  // 각 도구의 제목과 설명은 본문 맨 위의 .tpanel-head에 이미 들어 있다.
  el.panel = document.getElementById('scrTool');
  el.body = document.getElementById('toolBody');
}

export function isToolOpen() { return !!activeToolId; }
export function getActiveToolId() { return activeToolId; }

export function closeTool() {
  activeToolId = null;
  cur = null;
  el.body.innerHTML = '';
  el.panel.classList.remove('is-open');
  el.panel.setAttribute('aria-hidden', 'true');
}

export function openTool(id) {
  // '문서·도면 → PDF'는 별도 패널 없이 바로 파일 선택기를 열고 PDF로 저장한다.
  if (id === 'topdf') {
    if (typeof window !== 'undefined' && typeof window.__fileviewStartDocToPdf === 'function') window.__fileviewStartDocToPdf();
    return;
  }
  activeToolId = id;
  cur = null;
  el.panel.classList.add('is-open');
  el.panel.setAttribute('aria-hidden', 'false');
  el.body.scrollTop = 0;
  if (id === 'photos') initPhotosTool();
  else if (id === 'pdftoword') initPdfToWordTool();
  else if (id === 'merge') initMergeTool();
  else if (id === 'pages') initPagesTool();
  else if (id === 'sign') initSignTool();
  else if (id === 'write') initWriteTool();
  if (typeof window !== 'undefined' && window.__aitLog) logAitScreen('fileview_tool_' + id);
}

function pickFiles(accept, multiple = false) {
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.id = 'toolFileInput';
    inp.accept = accept || '';
    inp.multiple = !!multiple;
    inp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;width:1px;height:1px';
    document.body.appendChild(inp);
    let settled = false;
    const finish = (files) => { if (settled) return; settled = true; setTimeout(() => { try { inp.remove(); } catch (e) {} }, 50); resolve(files); };
    inp.addEventListener('change', () => finish(Array.from(inp.files || [])));
    inp.addEventListener('cancel', () => finish([]));
    inp.click();
  });
}

function safeFileName(s, fallback = '파일뷰_문서') {
  const v = String(s || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim();
  return v || fallback;
}

function ensurePdfExt(name) {
  return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
}

function pdfjsReady() {
  if (!window.pdfjsLib) throw new Error('PDF 모듈을 불러오지 못했어요');
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdfjs/pdf.worker.min.js';
  return window.pdfjsLib;
}

function pdfLoadingTask(bytes) {
  const pdfjsLib = pdfjsReady();
  return pdfjsLib.getDocument({
    data: new Uint8Array(bytes).slice(0),
    cMapUrl: './vendor/pdfjs/cmaps/', cMapPacked: true,
    standardFontDataUrl: './vendor/pdfjs/standard_fonts/', isEvalSupported: false,
  }).promise;
}

/* ══════════════════════════════════════════════════════════
   PDF → Word(.docx) 변환 (홈서버)
   ══════════════════════════════════════════════════════════ */
function initPdfToWordTool() {
  cur = { id: 'pdftoword', file: null, busy: false };
  el.body.innerHTML = `
    <div class="tpanel-head"><h2>PDF → Word(.docx)</h2><p>PDF에서 글자·문단·페이지를 뽑아 한글·워드에서 편집할 수 있는 Word 문서(.docx)로 만들어요.</p></div>
    <button class="big-add" id="p2wPick">${icon('plus')}<span>PDF 파일 고르기</span></button>
    <div id="p2wFileBox" hidden></div>
    <div class="tcard" id="p2wOpts" hidden style="margin-top:12px">
      <h3>변환하기 <small>홈서버 처리 · 저장 안 함</small></h3>
      <button class="btn primary" id="p2wGo">${icon('doc')}Word(.docx)로 변환</button>
      <div class="p2w-err" id="p2wErr" hidden></div>
      <p class="p2w-note">글자를 선택·복사할 수 있는 PDF만 변환돼요. 스캔 이미지만 있는 PDF는 변환할 수 없어요. 보낸 파일은 변환 직후 홈서버에서 지워지고 저장되지 않습니다.</p>
    </div>`;
  el.body.querySelector('#p2wPick').addEventListener('click', pickPdfToWord);
  el.body.querySelector('#p2wGo').addEventListener('click', runPdfToWord);
}

async function pickPdfToWord() {
  const files = await pickFiles('.pdf,application/pdf', false);
  const f = files && files[0];
  if (!f) return;
  if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { toast('PDF 파일만 변환할 수 있어요'); return; }
  if (!cur || cur.id !== 'pdftoword') return;
  cur.file = f;
  const box = el.body.querySelector('#p2wFileBox');
  const opts = el.body.querySelector('#p2wOpts');
  const err = el.body.querySelector('#p2wErr');
  if (err) err.hidden = true;
  box.hidden = false;
  box.innerHTML = `<div class="p2w-file"><span class="pf-ic">${icon('pdf')}</span><span class="pf-tx"><b>${esc(f.name)}</b><small>${esc(fmtBytes(f.size))} · PDF</small></span></div>`;
  opts.hidden = false;
  el.body.querySelector('#p2wGo').disabled = false;
}

async function runPdfToWord() {
  if (!cur || cur.id !== 'pdftoword' || !cur.file || cur.busy) return;
  const f = cur.file;
  const btn = el.body.querySelector('#p2wGo');
  const err = el.body.querySelector('#p2wErr');
  cur.busy = true;
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner" style="width:18px;height:18px;border-width:2px"></span>변환 중…`; }
  if (err) err.hidden = true;
  toast('PDF를 Word 문서로 변환하는 중…', 1800);
  try {
    const { blob, meta, fileName } = await apiConvertPdfToDocx(f, f.name || '문서.pdf');
    logAitEvent('fileview_tool_use', { tool: 'pdftoword' });
    logAitEvent('fileview_export', { mode: 'server', format: 'docx' });
    await saveResultBlob(fileName, blob, {
      title: 'Word 문서(.docx)로 변환했어요',
      note: '한글·워드에서 바로 편집할 수 있는 .docx 파일이에요.',
      extra: `${meta.pages || '?'}쪽 · ${meta.paragraphs || 0}문단 · ${Number(meta.chars || 0).toLocaleString()}자`,
    });
  } catch (e) {
    const msg = (e && e.message) ? e.message : 'PDF를 Word로 변환하지 못했어요.';
    if (err) { err.textContent = msg; err.hidden = false; }
    toast(msg.length > 44 ? 'PDF를 Word로 변환하지 못했어요' : msg);
  } finally {
    cur.busy = false;
    if (btn) { btn.disabled = false; btn.innerHTML = `${icon('doc')}Word(.docx)로 변환`; }
  }
}

/* ══════════════════════════════════════════════════════════
   1) 사진 여러 장 → PDF 1개
   ══════════════════════════════════════════════════════════ */
function initPhotosTool() {
  cur = { id: 'photos', items: [] };
  el.body.innerHTML = `
    <div class="tpanel-head"><h2>사진 → PDF</h2><p>카톡으로 받은 현장 사진 여러 장을 순서대로 묶어 PDF 하나로 만들어요.</p></div>
    <button class="big-add" id="addPhotos">${icon('plus')}<span>사진 추가</span></button>
    <div id="photoList" class="file-list" style="margin-top:12px"></div>
    <div class="tcard" id="photoOpts" hidden style="margin-top:12px">
      <h3>PDF 설정</h3>
      <label class="field"><span>파일 이름</span><input type="text" id="photoPdfName" value="사진모음_${stampCompact()}" autocomplete="off"></label>
      <label class="field"><span>페이지 크기</span>
        <select id="photoFit">
          <option value="a4margin">A4 · 여백 있음 (보기 편해요)</option>
          <option value="a4full">A4 · 꽉 차게</option>
          <option value="orig">원본 이미지 비율 그대로</option>
        </select>
      </label>
      <button class="btn primary" id="makePhotoPdf">${icon('pdf')}PDF 만들기</button>
    </div>`;
  el.body.querySelector('#addPhotos').addEventListener('click', addPhotos);
  el.body.querySelector('#makePhotoPdf').addEventListener('click', makePhotoPdf);
  renderPhotoList();
}

async function addPhotos() {
  const files = (await pickFiles('image/*', true)).filter(f => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));
  if (!files.length) return;
  toast(`${files.length}장 불러오는 중…`, 900);
  for (const f of files) {
    try {
      const item = await preparePhoto(f);
      cur.items.push(item);
    } catch (e) { toast(`사진을 읽지 못했어요: ${f.name}`); }
  }
  renderPhotoList();
}

async function preparePhoto(file) {
  const rawUrl = await blobToDataURL(file);
  const img = await loadImage(rawUrl);
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const maxDim = 2400;
  const sc = Math.min(1, maxDim / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * sc)), h = Math.max(1, Math.round(ih * sc));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  const isPng = /png/i.test(file.type) || /\.png$/i.test(file.name);
  const mime = isPng ? 'image/png' : 'image/jpeg';
  const embedDataUrl = c.toDataURL(mime, 0.9);
  return { name: file.name || `사진_${cur.items.length + 1}.jpg`, w, h, mime, embedDataUrl };
}

function renderPhotoList() {
  if (!cur || cur.id !== 'photos') return;
  const listEl = el.body.querySelector('#photoList');
  const opts = el.body.querySelector('#photoOpts');
  const addBtn = el.body.querySelector('#addPhotos');
  if (!listEl) return;
  if (!cur.items.length) {
    listEl.innerHTML = `<div class="empty-box"><span class="eb-ic">${icon('image')}</span>아직 사진이 없어요.<br>위의 <b>사진 추가</b>를 눌러 사진을 골라 주세요.</div>`;
    opts.hidden = true;
    addBtn.querySelector('span').textContent = '사진 추가';
    return;
  }
  opts.hidden = false;
  addBtn.querySelector('span').textContent = '사진 더 추가';
  listEl.innerHTML = cur.items.map((it, i) => `
    <div class="file-row" data-idx="${i}">
      <div class="file-thumb"><img src="${it.embedDataUrl}" alt=""></div>
      <div class="file-info"><b>${i + 1}. ${esc(it.name)}</b><small>${it.w}×${it.h}px · ${it.mime === 'image/png' ? 'PNG' : 'JPG'}</small></div>
      <div class="file-ctrls">
        <button class="mini-btn" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="위로">▲</button>
        <button class="mini-btn" data-act="down" ${i === cur.items.length - 1 ? 'disabled' : ''} aria-label="아래로">▼</button>
        <button class="mini-btn danger" data-act="del" aria-label="빼기">✕</button>
      </div>
    </div>`).join('');
  listEl.querySelectorAll('[data-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.closest('.file-row').dataset.idx);
      const act = btn.dataset.act;
      if (act === 'up' && idx > 0) { [cur.items[idx - 1], cur.items[idx]] = [cur.items[idx], cur.items[idx - 1]]; }
      else if (act === 'down' && idx < cur.items.length - 1) { [cur.items[idx + 1], cur.items[idx]] = [cur.items[idx], cur.items[idx + 1]]; }
      else if (act === 'del') { cur.items.splice(idx, 1); }
      renderPhotoList();
    });
  });
}

async function makePhotoPdf() {
  if (!cur || cur.id !== 'photos') return;
  if (!cur.items.length) { toast('먼저 사진을 추가해 주세요'); return; }
  const btn = el.body.querySelector('#makePhotoPdf');
  btn.disabled = true;
  try {
    toast('PDF 만드는 중…', 1200);
    const { PDFDocument } = window.PDFLib;
    const doc = await PDFDocument.create();
    const fit = el.body.querySelector('#photoFit').value;
    const A4P = [595.28, 841.89], A4L = [841.89, 595.28];
    for (const it of cur.items) {
      const bytes = dataURLToBytes(it.embedDataUrl);
      const img = it.mime === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      let pw, ph, margin;
      if (fit === 'orig') {
        pw = it.w * 0.75; ph = it.h * 0.75; margin = 0;
      } else {
        const land = it.w > it.h;
        [pw, ph] = land ? A4L : A4P;
        margin = fit === 'a4full' ? 0 : 24;
      }
      const page = doc.addPage([pw, ph]);
      const sc = Math.min((pw - margin * 2) / it.w, (ph - margin * 2) / it.h);
      const dw = it.w * sc, dh = it.h * sc;
      page.drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
    }
    const bytes = await doc.save();
    const rawName = el.body.querySelector('#photoPdfName').value.trim() || `사진모음_${stampCompact()}`;
    const name = ensurePdfExt(safeFileName(rawName));
    await saveResultBlob(name, new Blob([bytes], { type: 'application/pdf' }), { title: 'PDF로 저장했어요', note: `사진 ${cur.items.length}장을 PDF 하나로 묶었어요.`, extra: `${cur.items.length}쪽` });
    logAitEvent('fileview_tool_use', { tool: 'photos' });
  } catch (e) {
    toast('PDF를 만들지 못했어요: ' + (e && e.message ? e.message : e));
  } finally { btn.disabled = false; }
}

/* ══════════════════════════════════════════════════════════
   2) PDF 합치기
   ══════════════════════════════════════════════════════════ */
function initMergeTool() {
  cur = { id: 'merge', items: [] };
  el.body.innerHTML = `
    <div class="tpanel-head"><h2>PDF 합치기</h2><p>PDF 여러 개를 고른 순서대로 하나로 합쳐요. 순서는 ▲▼로 바꿀 수 있어요.</p></div>
    <button class="big-add" id="addMerge">${icon('plus')}<span>PDF 추가</span></button>
    <div id="mergeList" class="file-list" style="margin-top:12px"></div>
    <div class="tcard" id="mergeOpts" hidden style="margin-top:12px">
      <h3>합친 PDF 설정</h3>
      <label class="field"><span>파일 이름</span><input type="text" id="mergeName" value="합친문서_${stampCompact()}" autocomplete="off"></label>
      <button class="btn primary" id="doMerge">${icon('merge')}하나로 합치기</button>
    </div>`;
  el.body.querySelector('#addMerge').addEventListener('click', addMergeFiles);
  el.body.querySelector('#doMerge').addEventListener('click', doMergePdfs);
  renderMergeList();
}

async function addMergeFiles() {
  const files = (await pickFiles('application/pdf,.pdf', true)).filter(f => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) return;
  for (const f of files) {
    try {
      const buf = await f.arrayBuffer();
      const { PDFDocument } = window.PDFLib;
      const src = await PDFDocument.load(buf.slice(0), { ignoreEncryption: true });
      cur.items.push({ name: f.name, bytes: new Uint8Array(buf), pageCount: src.getPageCount(), size: f.size });
    } catch (e) {
      toast(`PDF를 읽지 못했어요: ${f.name}`);
    }
  }
  renderMergeList();
}

function renderMergeList() {
  if (!cur || cur.id !== 'merge') return;
  const listEl = el.body.querySelector('#mergeList');
  const opts = el.body.querySelector('#mergeOpts');
  const addBtn = el.body.querySelector('#addMerge');
  if (!listEl) return;
  if (!cur.items.length) {
    listEl.innerHTML = `<div class="empty-box"><span class="eb-ic">${icon('merge')}</span>아직 PDF가 없어요.<br>위의 <b>PDF 추가</b>를 눌러 PDF를 골라 주세요.</div>`;
    opts.hidden = true;
    addBtn.querySelector('span').textContent = 'PDF 추가';
    return;
  }
  addBtn.querySelector('span').textContent = 'PDF 더 추가';
  opts.hidden = false;
  const total = cur.items.reduce((s, it) => s + it.pageCount, 0);
  listEl.innerHTML = cur.items.map((it, i) => `
    <div class="file-row" data-idx="${i}">
      <div class="file-thumb" style="color:#FF8A8A">${icon('pdf', 24)}</div>
      <div class="file-info"><b>${i + 1}. ${esc(it.name)}</b><small>${it.pageCount}쪽 · ${fmtBytes(it.size)}</small></div>
      <div class="file-ctrls">
        <button class="mini-btn" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="위로">▲</button>
        <button class="mini-btn" data-act="down" ${i === cur.items.length - 1 ? 'disabled' : ''} aria-label="아래로">▼</button>
        <button class="mini-btn danger" data-act="del" aria-label="빼기">✕</button>
      </div>
    </div>`).join('') + `<p class="sheet-sub" style="margin:4px 4px 0">총 ${cur.items.length}개 파일 · ${total}쪽</p>`;
  listEl.querySelectorAll('[data-act]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.closest('.file-row').dataset.idx);
      const act = btn.dataset.act;
      if (act === 'up' && idx > 0) [cur.items[idx - 1], cur.items[idx]] = [cur.items[idx], cur.items[idx - 1]];
      else if (act === 'down' && idx < cur.items.length - 1) [cur.items[idx + 1], cur.items[idx]] = [cur.items[idx], cur.items[idx + 1]];
      else if (act === 'del') cur.items.splice(idx, 1);
      renderMergeList();
    });
  });
}

async function doMergePdfs() {
  if (!cur || cur.id !== 'merge') return;
  if (cur.items.length < 2) { toast('PDF를 2개 이상 추가해 주세요'); return; }
  const btn = el.body.querySelector('#doMerge');
  btn.disabled = true;
  try {
    toast('합치는 중…', 1200);
    const { PDFDocument } = window.PDFLib;
    const out = await PDFDocument.create();
    for (const it of cur.items) {
      const src = await PDFDocument.load(it.bytes.slice().buffer, { ignoreEncryption: true });
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach(p => out.addPage(p));
    }
    const bytes = await out.save();
    const name = ensurePdfExt(safeFileName(el.body.querySelector('#mergeName').value.trim() || `합친문서_${stampCompact()}`));
    await saveResultBlob(name, new Blob([bytes], { type: 'application/pdf' }), { title: '하나로 합쳤어요', note: `PDF ${cur.items.length}개를 하나로 합쳐 저장했어요.`, extra: `${out.getPageCount()}쪽` });
    logAitEvent('fileview_tool_use', { tool: 'merge' });
  } catch (e) {
    toast('합치지 못했어요: ' + (e && e.message ? e.message : e));
  } finally { btn.disabled = false; }
}

/* ══════════════════════════════════════════════════════════
   3) PDF 페이지 편집 (삭제 · 추출 · 순서)
   ══════════════════════════════════════════════════════════ */
function initPagesTool() {
  cur = { id: 'pages', fileName: '', bytes: null, numPages: 0, order: [], selected: new Set(), thumbs: [], busy: false };
  el.body.innerHTML = `
    <div class="tpanel-head"><h2>PDF 페이지 편집</h2><p>페이지를 골라 빼거나 추출하고, ▲▼로 순서를 바꿔 새 PDF로 저장해요.</p></div>
    <button class="big-add" id="pickPagesPdf">${icon('plus')}<span>PDF 고르기</span></button>
    <div id="pagesArea"></div>`;
  el.body.querySelector('#pickPagesPdf').addEventListener('click', pickPagesPdf);
}

async function pickPagesPdf() {
  const files = (await pickFiles('application/pdf,.pdf', false)).filter(f => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) return;
  const f = files[0];
  const area = el.body.querySelector('#pagesArea');
  area.innerHTML = `<div class="tcard"><div class="empty-box"><span class="spinner" style="margin:0 auto 10px;border-color:var(--line-2);border-top-color:var(--accent)"></span>페이지 미리보기를 만드는 중…</div></div>`;
  try {
    const buf = await f.arrayBuffer();
    cur.fileName = f.name; cur.bytes = new Uint8Array(buf); cur.selected = new Set(); cur.thumbs = [];
    const pdf = await pdfLoadingTask(cur.bytes);
    cur.numPages = pdf.numPages;
    cur.order = Array.from({ length: cur.numPages }, (_, i) => i);
    renderPagesArea();
    for (let i = 0; i < cur.numPages; i++) {
      const page = await pdf.getPage(i + 1);
      const vp = page.getViewport({ scale: 0.42 });
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
      const cx = c.getContext('2d');
      cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: cx, viewport: vp }).promise;
      cur.thumbs[i] = c.toDataURL('image/jpeg', 0.72);
      updatePageCard(i);
    }
    try { pdf.destroy(); } catch (e) {}
    updatePagesActions();
  } catch (e) {
    area.innerHTML = `<div class="tcard"><div class="empty-box">${esc(e && e.message === 'PDF 모듈을 불러오지 못했어요' ? e.message : 'PDF를 열지 못했어요. 손상되었거나 암호가 걸린 파일일 수 있어요.')}</div></div>`;
  }
}

function renderPagesArea() {
  const area = el.body.querySelector('#pagesArea');
  area.innerHTML = `
    <div class="tcard" style="margin-top:12px">
      <h3>${esc(cur.fileName)} <small>${cur.numPages}쪽</small></h3>
      <div class="chips" style="margin-bottom:10px">
        <button class="chip" id="pgSelAll">전체 선택</button>
        <button class="chip" id="pgSelNone">선택 해제</button>
      </div>
      <div class="page-grid" id="pgGrid">
        ${cur.order.map(pid => `
          <div class="page-card" data-pid="${pid}">
            <div class="pc-check">${icon('check')}</div>
            <img src="${cur.thumbs[pid] || ''}" alt="${pid + 1}쪽" style="width:100%;display:block;border-radius:9px;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.15);min-height:120px">
            <div class="pc-bar">
              <span class="pc-no">${pid + 1}쪽</span>
              <button class="mini-btn" data-act="up" aria-label="페이지 위로 이동">▲</button>
              <button class="mini-btn" data-act="down" aria-label="페이지 아래로 이동">▼</button>
            </div>
          </div>`).join('')}
      </div>
      <p class="sheet-sub" style="margin:10px 2px 0">페이지를 눌러 선택하세요. 선택한 페이지를 <b>추출</b>하거나 <b>삭제</b>할 수 있어요.</p>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn secondary sm" id="pgExtract">${icon('download')}선택 페이지 추출</button>
        <button class="btn danger sm" id="pgDelete">${icon('trash')}선택 페이지 삭제</button>
      </div>
    </div>`;
  area.querySelector('#pgSelAll').addEventListener('click', () => { cur.order.forEach(i => cur.selected.add(i)); renderPagesArea(); });
  area.querySelector('#pgSelNone').addEventListener('click', () => { cur.selected.clear(); renderPagesArea(); });
  area.querySelector('#pgGrid').addEventListener('click', (e) => {
    const card = e.target.closest('.page-card');
    if (!card) return;
    const pid = Number(card.dataset.pid);
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const pos = cur.order.indexOf(pid);
      if (actBtn.dataset.act === 'up' && pos > 0) { [cur.order[pos - 1], cur.order[pos]] = [cur.order[pos], cur.order[pos - 1]]; }
      else if (actBtn.dataset.act === 'down' && pos < cur.order.length - 1) { [cur.order[pos + 1], cur.order[pos]] = [cur.order[pos], cur.order[pos + 1]]; }
      renderPagesArea();
      return;
    }
    if (cur.selected.has(pid)) cur.selected.delete(pid); else cur.selected.add(pid);
    card.classList.toggle('sel', cur.selected.has(pid));
    updatePagesActions();
  });
  area.querySelector('#pgExtract').addEventListener('click', () => extractPages(false));
  area.querySelector('#pgDelete').addEventListener('click', () => extractPages(true));
  // 썸네일이 나중에 도착하면 이미지 채우기
  cur.order.forEach(pid => updatePageCard(pid));
  cur.order.forEach(pid => { const card = area.querySelector(`.page-card[data-pid="${pid}"]`); if (card) card.classList.toggle('sel', cur.selected.has(pid)); });
  updatePagesActions();
}

function updatePageCard(pid) {
  const area = el.body.querySelector('#pagesArea');
  if (!area) return;
  const card = area.querySelector(`.page-card[data-pid="${pid}"]`);
  if (!card) return;
  const im = card.querySelector('img');
  if (im && cur.thumbs[pid] && !im.src.startsWith('data:')) im.src = cur.thumbs[pid];
  const pos = cur.order.indexOf(pid);
  const upBtn = card.querySelector('[data-act="up"]'), dnBtn = card.querySelector('[data-act="down"]');
  if (upBtn) upBtn.disabled = pos <= 0;
  if (dnBtn) dnBtn.disabled = pos >= cur.order.length - 1;
  card.classList.toggle('sel', cur.selected.has(pid));
}

function updatePagesActions() {
  const area = el.body.querySelector('#pagesArea');
  if (!area) return;
  const ex = area.querySelector('#pgExtract'), del = area.querySelector('#pgDelete');
  if (ex) ex.disabled = cur.selected.size === 0;
  if (del) del.disabled = cur.selected.size === 0 || cur.selected.size >= cur.numPages;
}

async function extractPages(isDelete) {
  if (cur.busy) return;
  const sel = cur.selected;
  if (!sel.size) return;
  if (isDelete && sel.size >= cur.numPages) { toast('모든 페이지는 삭제할 수 없어요. 최소 1쪽은 남겨 주세요.'); return; }
  cur.busy = true;
  try {
    toast(isDelete ? '선택한 페이지를 빼는 중…' : '선택한 페이지를 뽑는 중…', 1200);
    const { PDFDocument } = window.PDFLib;
    const src = await PDFDocument.load(cur.bytes.slice().buffer, { ignoreEncryption: true });
    const indices = cur.order.filter(i => (isDelete ? !sel.has(i) : sel.has(i)));
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, indices);
    copied.forEach(p => out.addPage(p));
    const bytes = await out.save();
    const base = baseName(cur.fileName);
    const name = `${base}_${isDelete ? '삭제' : '추출'}.pdf`;
    await saveResultBlob(name, new Blob([bytes], { type: 'application/pdf' }), {
      title: isDelete ? '페이지를 삭제했어요' : '페이지를 추출했어요',
      note: isDelete ? `${sel.size}쪽을 빼고 ${indices.length}쪽으로 새 PDF를 만들었어요.` : `선택한 ${indices.length}쪽만 새 PDF로 만들었어요.`,
      extra: `${indices.length}쪽`,
    });
    logAitEvent('fileview_tool_use', { tool: 'pages' });
    // 한 번 저장하고 나면 선택을 비워 다음 작업을 바로 고를 수 있게 한다
    cur.selected.clear();
    renderPagesArea();
  } catch (e) {
    toast('PDF를 만들지 못했어요: ' + (e && e.message ? e.message : e));
  } finally { cur.busy = false; }
}

/* ══════════════════════════════════════════════════════════
   4) PDF 서명 · 도장
   ══════════════════════════════════════════════════════════ */
const SIGN_SCALE = 1.5;

function initSignTool() {
  cur = { id: 'sign', fileName: '', bytes: null, pdf: null, numPages: 0, pageIndex: 0, bases: {}, placements: {}, selId: null, seq: 0, drag: null, busy: false };
  el.body.innerHTML = `
    <div class="tpanel-head"><h2>PDF 서명 · 도장</h2><p>PDF 페이지 위에 손글씨 서명이나 확인 도장을 올려 놓고 저장해요.</p></div>
    <button class="big-add" id="pickSignPdf">${icon('plus')}<span>PDF 고르기</span></button>
    <div id="signArea"></div>`;
  el.body.querySelector('#pickSignPdf').addEventListener('click', pickSignPdf);
}

async function pickSignPdf() {
  const files = (await pickFiles('application/pdf,.pdf', false)).filter(f => /pdf/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) return;
  const f = files[0];
  const area = el.body.querySelector('#signArea');
  area.innerHTML = `<div class="tcard" style="margin-top:12px"><div class="empty-box"><span class="spinner" style="margin:0 auto 10px;border-color:var(--line-2);border-top-color:var(--accent)"></span>PDF를 여는 중…</div></div>`;
  try {
    const buf = await f.arrayBuffer();
    cur.fileName = f.name; cur.bytes = new Uint8Array(buf);
    cur.pdf = await pdfLoadingTask(cur.bytes);
    cur.numPages = cur.pdf.numPages;
    cur.pageIndex = 0; cur.bases = {}; cur.placements = {}; cur.selId = null;
    await ensureSignBase(0);
    renderSignArea();
    el.body.querySelector('#pickSignPdf').querySelector('span').textContent = `${f.name} · 다른 PDF 고르기`;
  } catch (e) {
    area.innerHTML = `<div class="tcard" style="margin-top:12px"><div class="empty-box">PDF를 열지 못했어요. 손상되었거나 암호가 걸린 파일일 수 있어요.</div></div>`;
  }
}

async function ensureSignBase(i) {
  if (cur.bases[i]) return cur.bases[i];
  const page = await cur.pdf.getPage(i + 1);
  const vp = page.getViewport({ scale: SIGN_SCALE });
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.floor(vp.width)); c.height = Math.max(1, Math.floor(vp.height));
  const cx = c.getContext('2d');
  cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: cx, viewport: vp }).promise;
  cur.bases[i] = { canvas: c, w: c.width, h: c.height };
  if (!cur.placements[i]) cur.placements[i] = [];
  return cur.bases[i];
}

function renderSignArea() {
  const area = el.body.querySelector('#signArea');
  area.innerHTML = `
    <div class="tcard" style="margin-top:12px;padding:10px">
      <div style="border-radius:14px;overflow:hidden;background:#0F1B2E;display:flex;justify-content:center">
        <canvas id="signCanvas" style="max-width:100%;height:auto;display:block;touch-action:none;cursor:grab"></canvas>
      </div>
      <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-top:10px">
        <button class="mini-btn" id="signPrev" aria-label="이전 페이지">‹</button>
        <span id="signPageLabel" style="font-size:12.5px;font-weight:800;min-width:56px;text-align:center">1 / 1</span>
        <button class="mini-btn" id="signNext" aria-label="다음 페이지">›</button>
      </div>
    </div>
    <div class="tcard">
      <h3>서명 · 도장 추가</h3>
      <div class="chips">
        <button class="chip" id="btnDrawSign">${icon('sign')} 서명 그리기</button>
        <button class="chip" id="stamp확인" data-stamp="확인">확인 도장</button>
        <button class="chip" data-stamp="승인">승인 도장</button>
        <button class="chip" data-stamp="완료">완료 도장</button>
      </div>
      <p class="opt-note" id="signTip" style="margin-top:10px">서명이나 도장을 추가한 뒤 페이지 위에서 끌어 원하는 위치에 놓으세요.</p>
    </div>
    <div class="tcard" id="signSelCard" hidden>
      <h3>고른 서명·도장 <small id="signSelName"></small></h3>
      <label class="field"><span>크기</span><input type="range" id="signSize" min="30" max="220" value="100" style="width:100%;accent-color:var(--accent)"></label>
      <button class="btn danger sm" id="signDel">${icon('trash')}이 서명·도장 빼기</button>
    </div>
    <button class="btn primary" id="signSave">${icon('pdf')}서명된 PDF 저장</button>`;

  const cv = area.querySelector('#signCanvas');
  const base = cur.bases[cur.pageIndex];
  cv.width = base.w; cv.height = base.h;
  cv.addEventListener('pointerdown', onSignDown);
  cv.addEventListener('pointermove', onSignMove);
  cv.addEventListener('pointerup', onSignUp);
  cv.addEventListener('pointercancel', onSignUp);
  area.querySelector('#signPrev').addEventListener('click', () => signGotoPage(cur.pageIndex - 1));
  area.querySelector('#signNext').addEventListener('click', () => signGotoPage(cur.pageIndex + 1));
  area.querySelector('#btnDrawSign').addEventListener('click', async () => {
    const dataUrl = await drawSignaturePad();
    if (dataUrl) await addSignImage(dataUrl, '서명');
  });
  area.querySelectorAll('[data-stamp]').forEach(b => b.addEventListener('click', async () => {
    const dataUrl = makeStampDataUrl(b.dataset.stamp);
    await addSignImage(dataUrl, `${b.dataset.stamp} 도장`);
  }));
  area.querySelector('#signSize').addEventListener('input', (e) => {
    const it = getSelectedPlacement(); if (!it) return;
    const ratio = Number(e.target.value) / (it.sliderVal || 100);
    it.sliderVal = Number(e.target.value);
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    it.w *= ratio; it.h *= ratio;
    it.x = cx - it.w / 2; it.y = cy - it.h / 2;
    clampPlacement(it);
    signRedraw();
  });
  area.querySelector('#signDel').addEventListener('click', () => {
    const it = getSelectedPlacement(); if (!it) return;
    const arr = cur.placements[cur.pageIndex] || [];
    const idx = arr.indexOf(it); if (idx >= 0) arr.splice(idx, 1);
    cur.selId = null;
    renderSignArea();
  });
  area.querySelector('#signSave').addEventListener('click', saveSignedPdf);
  updateSignPageUi();
  signRedraw();
}

async function signGotoPage(i) {
  if (i < 0 || i >= cur.numPages || i === cur.pageIndex) return;
  cur.pageIndex = i; cur.selId = null;
  await ensureSignBase(i);
  renderSignArea();
}

function updateSignPageUi() {
  const area = el.body.querySelector('#signArea');
  if (!area) return;
  const lbl = area.querySelector('#signPageLabel'); if (lbl) lbl.textContent = `${cur.pageIndex + 1} / ${cur.numPages}`;
  const prev = area.querySelector('#signPrev'), next = area.querySelector('#signNext');
  if (prev) { prev.disabled = cur.pageIndex <= 0; prev.style.opacity = prev.disabled ? .35 : 1; }
  if (next) { next.disabled = cur.pageIndex >= cur.numPages - 1; next.style.opacity = next.disabled ? .35 : 1; }
  const card = area.querySelector('#signSelCard');
  const it = getSelectedPlacement();
  if (card) card.hidden = !it;
  if (it) {
    area.querySelector('#signSelName').textContent = it.label;
    area.querySelector('#signSize').value = it.sliderVal || 100;
  }
}

function getSelectedPlacement() {
  const arr = cur.placements[cur.pageIndex] || [];
  return arr.find(p => p.id === cur.selId) || null;
}

function clampPlacement(it) {
  const base = cur.bases[cur.pageIndex];
  it.x = Math.max(-it.w * 0.3, Math.min(base.w - it.w * 0.7, it.x));
  it.y = Math.max(-it.h * 0.3, Math.min(base.h - it.h * 0.7, it.y));
}

function signRedraw() {
  const cv = el.body.querySelector('#signCanvas');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const base = cur.bases[cur.pageIndex];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(base.canvas, 0, 0);
  const arr = cur.placements[cur.pageIndex] || [];
  for (const it of arr) {
    ctx.drawImage(it.img, it.x, it.y, it.w, it.h);
    if (it.id === cur.selId) {
      ctx.save();
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = Math.max(2, base.w / 300);
      ctx.setLineDash([8, 6]);
      ctx.strokeRect(it.x - 4, it.y - 4, it.w + 8, it.h + 8);
      ctx.restore();
    }
  }
}

function signPoint(e) {
  const cv = el.body.querySelector('#signCanvas');
  const r = cv.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * cv.width, y: ((e.clientY - r.top) / r.height) * cv.height };
}

function onSignDown(e) {
  e.preventDefault();
  try { e.target.setPointerCapture(e.pointerId); } catch (err) {}
  const p = signPoint(e);
  const arr = cur.placements[cur.pageIndex] || [];
  let hit = null;
  for (let i = arr.length - 1; i >= 0; i--) {
    const it = arr[i];
    if (p.x >= it.x && p.x <= it.x + it.w && p.y >= it.y && p.y <= it.y + it.h) { hit = it; break; }
  }
  if (hit) {
    cur.selId = hit.id;
    cur.drag = { id: hit.id, ox: p.x - hit.x, oy: p.y - hit.y };
    // 맨 위로
    arr.splice(arr.indexOf(hit), 1); arr.push(hit);
  } else {
    cur.selId = null; cur.drag = null;
  }
  updateSignPageUi();
  signRedraw();
}

function onSignMove(e) {
  if (!cur.drag) return;
  e.preventDefault();
  const p = signPoint(e);
  const it = getSelectedPlacement();
  if (!it) return;
  it.x = p.x - cur.drag.ox; it.y = p.y - cur.drag.oy;
  clampPlacement(it);
  signRedraw();
}

function onSignUp() { cur.drag = null; }

async function addSignImage(dataUrl, label) {
  const base = cur.bases[cur.pageIndex];
  const img = await loadImage(dataUrl);
  const isSign = label === '서명';
  const w = base.w * (isSign ? 0.30 : 0.15);
  const h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
  const arr = cur.placements[cur.pageIndex] || (cur.placements[cur.pageIndex] = []);
  const n = arr.length;
  const item = {
    id: 'p' + (++cur.seq), img, dataUrl, label, w, h, sliderVal: 100,
    x: base.w * 0.5 - w / 2 + (n % 3) * 14 - 14,
    y: base.h * (isSign ? 0.64 : 0.3) - h / 2 + (n % 4) * 16 - 16,
  };
  clampPlacement(item);
  arr.push(item);
  cur.selId = item.id;
  updateSignPageUi();
  signRedraw();
  toast(`${label}을(를) 추가했어요. 끌어서 위치를 옮겨 보세요.`);
}

/* 손글씨 서명 패드 */
function drawSignaturePad() {
  return new Promise((resolve) => {
    let settled = false;
    let strokes = [];
    let curStroke = null;
    let penColor = '#0F172A';
    const done = (val) => { if (settled) return; settled = true; resolve(val); };
    openSheet({
      title: '서명 그리기',
      sub: '아래 칸에 손가락이나 펜으로 서명해 주세요.',
      body: `<div class="sigpad">
          <canvas id="sigPad"></canvas>
          <div class="sig-ctrl">
            <span class="opt-label">펜 색</span>
            <button class="color-dot on" data-sigcolor="#0F172A"><i style="background:#0F172A"></i></button>
            <button class="color-dot" data-sigcolor="#1D4ED8"><i style="background:#1D4ED8"></i></button>
            <button class="opt-btn" id="sigClear">지우기</button>
          </div>
        </div>`,
      actions: [
        { label: '이 서명 사용', kind: 'primary', keepOpen: true, onClick: (ctx) => {
            if (!strokes.length) { toast('먼저 서명을 그려 주세요'); return true; }
            const dataUrl = renderSignaturePng(strokes);
            done(dataUrl); closeSheet(); return false;
          } },
        { label: '취소', kind: 'secondary', onClick: () => { done(null); } },
      ],
      onClose: () => { done(null); },
      onMount: (ctx) => {
        const cv = ctx.sheet.querySelector('#sigPad');
        const W = 640, H = 360;
        cv.width = W; cv.height = H;
        const cx = cv.getContext('2d');
        const pos = (e) => { const r = cv.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H]; };
        const redraw = () => {
          cx.setTransform(1, 0, 0, 1, 0, 0);
          cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, W, H);
          cx.lineCap = 'round'; cx.lineJoin = 'round';
          for (const st of strokes) {
            cx.strokeStyle = st.color; cx.lineWidth = 5;
            cx.beginPath();
            st.pts.forEach((p, i) => { if (i === 0) cx.moveTo(p[0], p[1]); else cx.lineTo(p[0], p[1]); });
            if (st.pts.length === 1) cx.lineTo(st.pts[0][0] + 0.01, st.pts[0][1]);
            cx.stroke();
          }
        };
        redraw();
        cv.addEventListener('pointerdown', (e) => {
          e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch (err) {}
          curStroke = { color: penColor, pts: [pos(e)] };
          strokes.push(curStroke);
          redraw();
        });
        cv.addEventListener('pointermove', (e) => {
          if (!curStroke) return;
          e.preventDefault();
          const p = pos(e); const lp = curStroke.pts[curStroke.pts.length - 1];
          if (Math.hypot(p[0] - lp[0], p[1] - lp[1]) > 1.5) { curStroke.pts.push(p); redraw(); }
        });
        const end = () => { curStroke = null; };
        cv.addEventListener('pointerup', end);
        cv.addEventListener('pointercancel', end);
        ctx.sheet.querySelectorAll('[data-sigcolor]').forEach(b => b.addEventListener('click', () => {
          penColor = b.dataset.sigcolor;
          ctx.sheet.querySelectorAll('[data-sigcolor]').forEach(x => x.classList.toggle('on', x === b));
        }));
        ctx.sheet.querySelector('#sigClear').addEventListener('click', () => { strokes = []; curStroke = null; redraw(); });
      },
    });
  });
}

function renderSignaturePng(strokes) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const st of strokes) for (const p of st.pts) { if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0]; if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  const pad = 24;
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
  const scale = Math.min(3, 720 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
  const cx = c.getContext('2d');
  cx.lineCap = 'round'; cx.lineJoin = 'round';
  for (const st of strokes) {
    cx.strokeStyle = st.color; cx.lineWidth = 5 * scale;
    cx.beginPath();
    st.pts.forEach((p, i) => { const x = (p[0] - minX) * scale, y = (p[1] - minY) * scale; if (i === 0) cx.moveTo(x, y); else cx.lineTo(x, y); });
    if (st.pts.length === 1) cx.lineTo((st.pts[0][0] - minX) * scale + 0.01, (st.pts[0][1] - minY) * scale);
    cx.stroke();
  }
  return c.toDataURL('image/png');
}

function makeStampDataUrl(text) {
  const S = 320;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, S, S);
  const red = '#D32F2F';
  ctx.strokeStyle = red; ctx.fillStyle = red;
  ctx.lineWidth = 10;
  ctx.beginPath(); ctx.arc(S / 2, S / 2, S / 2 - 14, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(S / 2, S / 2, S / 2 - 30, 0, Math.PI * 2); ctx.stroke();
  // 가운데 글자 (2글자는 크게, 3글자는 살짝 작게)
  const n = Array.from(text).length;
  const fs = n <= 2 ? 118 : 92;
  ctx.font = `900 ${fs}px -apple-system,'Apple SD Gothic Neo','Noto Sans KR','Malgun Gothic',sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, S / 2, S / 2 + fs * 0.04);
  // 위·아래 작은 별 장식
  ctx.font = `700 26px sans-serif`;
  ctx.fillText('★', S / 2, 56);
  ctx.fillText('★', S / 2, S - 52);
  return c.toDataURL('image/png');
}

async function saveSignedPdf() {
  if (cur.busy) return;
  const pagesWith = Object.keys(cur.placements).filter(k => (cur.placements[k] || []).length);
  if (!pagesWith.length) { toast('먼저 서명이나 도장을 추가해 주세요'); return; }
  cur.busy = true;
  const btn = el.body.querySelector('#signSave');
  if (btn) btn.disabled = true;
  try {
    toast('서명을 PDF에 넣는 중…', 1400);
    const { PDFDocument } = window.PDFLib;
    const out = await PDFDocument.load(cur.bytes.slice().buffer, { ignoreEncryption: true });
    const pages = out.getPages();
    let count = 0;
    for (const k of pagesWith) {
      const pi = Number(k);
      const base = cur.bases[pi];
      const pg = pages[pi];
      if (!base || !pg) continue;
      const pw = pg.getWidth(), ph = pg.getHeight();
      const sx = pw / base.w, sy = ph / base.h;
      for (const it of cur.placements[pi]) {
        const png = dataURLToBytes(it.dataUrl);
        const img = await out.embedPng(png);
        pg.drawImage(img, {
          x: it.x * sx,
          y: ph - (it.y + it.h) * sy,
          width: it.w * sx,
          height: it.h * sy,
        });
        count++;
      }
    }
    const bytes = await out.save();
    const name = `${baseName(cur.fileName)}_서명.pdf`;
    await saveResultBlob(name, new Blob([bytes], { type: 'application/pdf' }), {
      title: '서명된 PDF를 저장했어요',
      note: 'PDF 원본에 서명·도장을 얹어 저장했어요.',
      extra: `${count}개 · ${cur.numPages}쪽`,
    });
    logAitEvent('fileview_tool_use', { tool: 'sign' });
  } catch (e) {
    toast('저장하지 못했어요: ' + (e && e.message ? e.message : e));
  } finally {
    cur.busy = false;
    if (btn) btn.disabled = false;
  }
}

/* ══════════════════════════════════════════════════════════
   5) 문서 작성 → PDF
   ══════════════════════════════════════════════════════════ */
const WRITE_TEMPLATES = {
  worklog: {
    label: '현장 작업일지',
    title: '현장 작업일지',
    body: `1. 오늘 한 작업
-

2. 투입 인원
-

3. 사용 자재
-

4. 특이사항 · 안전 확인
-`,
  },
  confirm: {
    label: '작업 확인서',
    title: '작업 확인서',
    body: `작업 장소:
작업 내용:


위와 같이 작업을 완료하였음을 확인합니다.


작업자:            (서명)
확인자:            (서명)`,
  },
  memo: { label: '간단 메모', title: '현장 메모', body: '' },
  blank: { label: '빈 문서', title: '', body: '' },
};

function initWriteTool() {
  cur = { id: 'write', template: 'worklog' };
  const t = WRITE_TEMPLATES.worklog;
  el.body.innerHTML = `
    <div class="tpanel-head"><h2>문서 작성 → PDF</h2><p>현장 작업일지나 확인서를 빠르게 쓰고 A4 PDF로 저장해요.</p></div>
    <div class="tcard">
      <h3>서식 고르기</h3>
      <div class="chips" id="writeTpl">
        ${Object.keys(WRITE_TEMPLATES).map(k => `<button class="chip ${k === 'worklog' ? 'on' : ''}" data-tpl="${k}">${esc(WRITE_TEMPLATES[k].label)}</button>`).join('')}
      </div>
    </div>
    <div class="tcard">
      <label class="field"><span>제목</span><input type="text" id="wdTitle" value="${esc(t.title)}" placeholder="문서 제목"></label>
      <div class="field-row">
        <label class="field"><span>날짜</span><input type="date" id="wdDate" value="${todayISO()}"></label>
        <label class="field"><span>작성자</span><input type="text" id="wdAuthor" placeholder="이름 / 회사"></label>
      </div>
      <label class="field"><span>본문</span><textarea id="wdBody" rows="12" style="min-height:220px">${esc(t.body)}</textarea></label>
      <button class="btn primary" id="wdMake">${icon('pdf')}PDF 만들기</button>
    </div>`;
  el.body.querySelector('#writeTpl').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tpl]'); if (!b) return;
    const key = b.dataset.tpl;
    el.body.querySelectorAll('#writeTpl .chip').forEach(c => c.classList.toggle('on', c === b));
    cur.template = key;
    const tpl = WRITE_TEMPLATES[key];
    el.body.querySelector('#wdTitle').value = tpl.title;
    el.body.querySelector('#wdBody').value = tpl.body;
  });
  el.body.querySelector('#wdMake').addEventListener('click', makeWrittenPdf);
}

async function makeWrittenPdf() {
  if (!cur || cur.id !== 'write') return;
  const btn = el.body.querySelector('#wdMake');
  const title = el.body.querySelector('#wdTitle').value.trim();
  const date = el.body.querySelector('#wdDate').value || todayISO();
  const author = el.body.querySelector('#wdAuthor').value.trim();
  const body = el.body.querySelector('#wdBody').value;
  if (!title && !body.trim()) { toast('제목이나 본문을 적어 주세요'); return; }
  btn.disabled = true;
  try {
    toast('PDF 만드는 중…', 1500);
    const blocks = [];
    blocks.push({ type: 'title', text: title || '현장 문서' });
    blocks.push({ type: 'meta', text: `작성일 ${date}${author ? '  ·  작성자 ' + author : ''}` });
    const lines = body.replace(/\r\n?/g, '\n').split('\n');
    let idx = 0;
    while (idx < lines.length) {
      if (!lines[idx].trim()) { blocks.push({ type: 'spacer' }); idx++; continue; }
      // 연속된 줄은 한 문단으로 묶되 줄바꿈은 유지
      const para = [];
      while (idx < lines.length && lines[idx].trim()) { para.push(lines[idx]); idx++; }
      blocks.push({ type: 'para', text: para.join('\n') });
    }
    blocks.push({ type: 'spacer' });
    blocks.push({ type: 'hr' });
    blocks.push({ type: 'meta', text: `파일뷰 · ${title || '현장 문서'} · ${date}` });
    const bytes = await blocksToPdfBytes(blocks, { footer: title || '현장 문서' });
    const fname = `${safeFileName(title || '현장문서', '현장문서')}_${date.replace(/-/g, '')}.pdf`;
    await saveResultBlob(fname, new Blob([bytes], { type: 'application/pdf' }), { title: 'PDF로 저장했어요', note: '작성한 문서를 A4 PDF로 만들었어요.', extra: '1쪽' });
    logAitEvent('fileview_tool_use', { tool: 'write' });
  } catch (e) {
    toast('PDF를 만들지 못했어요: ' + (e && e.message ? e.message : e));
  } finally { btn.disabled = false; }
}
