/* 파일뷰(fileview) — 앱 진입점: 테마 · 탭 · 홈/도구/사용법 · 파일 열기 라우팅 · 안드로이드 브리지 */
import './style.css';
import {
  $, $$, esc, icon, toast, openSheet, closeSheet, isSheetOpen, confirmSheet, baseName, extOf, kindOfExt, KIND_LABEL, kindIcon,
  fmtBytes, timeAgo, getRecent, addRecent, clearRecent, readFileBuffer, decodeText,
  logAitEvent, logAitScreen,
} from './util.js';
import * as Viewer from './viewer.js';
import { initViewer, openCanvasFile, showDoc, showNotice, showBusy, closeViewer, isViewerOpen, getViewerState, debugRedrawNow } from './viewer.js';
import * as Tools from './tools.js';
import { openTool, closeTool, isToolOpen, TOOLS, getActiveToolId } from './tools.js';
import { parseHwpx, parseDocx, parseXlsx, parseCsvText, parseMarkdown, parsePlainText } from './doc-model.js';
import { API_BASE, apiUrl, apiConvertHwp, apiConvertDwg, apiHealth } from './api.js';

const THEME_KEY = 'fileview_theme_v1';

const DRAWVIEW_NOTICE = '지원 형식: DXF · DWG · PDF · PNG · JPG · WEBP · HWPX · HWP · DOCX · XLSX · CSV · TXT · MD. DWG와 구형 HWP는 홈서버가 자동 변환해서 바로 열어 줍니다';

/* ───────────── 테마 ───────────── */
function currentTheme() { return document.documentElement.dataset.theme || 'light'; }
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#070C16' : '#F2F5F9');
  const btn = document.getElementById('btnTheme');
  if (btn) btn.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon');
  debugRedrawNow();
}
function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch (e) {}
  if (saved !== 'dark' && saved !== 'light') {
    saved = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  applyTheme(saved);
  document.getElementById('btnTheme').addEventListener('click', () => applyTheme(currentTheme() === 'dark' ? 'light' : 'dark'));
}

/* ───────────── 홈 / 도구 / 사용법 콘텐츠 ─────────────
   v1.0.6: 앱 제목·로고가 든 자체 상단 헤더(appbar)는 두지 않는다.
   토스 미니앱에서는 공통 내비게이션 바가 앱 로고·이름·뒤로가기를 이미 보여 준다. */
const QUICK = [
  { tool: 'topdf', title: '문서·도면 → PDF', desc: 'HWPX·DOCX·XLSX·DXF를 고르면 바로 PDF', icon: 'pdf', tone: 'c-violet' },
  { tool: 'pdftoword', title: 'PDF → Word', desc: '편집 가능한 .docx로 변환', icon: 'doc', tone: 'c-violet' },
  { tool: 'photos', title: '사진 → PDF', desc: '사진 여러 장을 PDF 하나로', icon: 'image', tone: 'c-green' },
  { tool: 'pages', title: 'PDF 페이지 편집', desc: '삭제 · 추출 · 순서 바꾸기', icon: 'pdf', tone: 'c-red' },
  { tool: 'sign', title: 'PDF 서명·도장', desc: '손글씨 서명, 확인 도장', icon: 'sign', tone: 'c-amber' },
  { tool: 'write', title: '문서 작성 → PDF', desc: '작업일지 · 확인서 빠르게', icon: 'write', tone: '' },
];

const FORMATS = [
  ['dxf', '캐드 도면 (.dxf)'], ['dwg', '캐드 원본 (.dwg · 자동 변환)'], ['pdf', 'PDF (글자 검색 OK)'], ['img', '사진 (PNG·JPG·WEBP)'],
  ['doc', '한글 (.hwpx)'], ['hwp', '구형 한글 (.hwp · 자동 변환)'], ['word', '워드 (.docx)'], ['xls', '엑셀 (.xlsx·.xls·.csv)'],
  ['txt', '텍스트 (.txt·.md)'],
];

// 홈서버 자동 변환으로 바로 열게 된 원본과, 어떤 환경이 필요한지 안내
const CONVERT_DIRECTIONS = [
  { ext: 'DWG', tone: 'dwg', name: '.dwg 캐드 원본', save: '파일뷰가 <em>자동으로 DXF 변환</em>해서 바로 열어요 · 홈서버' },
  { ext: 'HWP', tone: 'hwp', name: '구형 .hwp 한글 문서', save: '파일뷰가 <em>자동으로 읽어</em> 문단·표 그대로 보여줘요 · 홈서버' },
];

function renderHome() {
  document.getElementById('openIc').innerHTML = icon('folder');
  document.getElementById('docPdfIc').innerHTML = icon('pdf');
  document.getElementById('btnDocToPdf').addEventListener('click', startDocToPdf);
  for (const id of ['lockIc', 'lockIc2']) { const e = document.getElementById(id); if (e) e.innerHTML = icon('lock'); }

  const qg = document.getElementById('quickGrid');
  qg.innerHTML = QUICK.map(q => `
    <button class="quick-card ${q.tone}" data-tool="${q.tool}">
      <span class="qc-ic">${icon(q.icon)}</span>
      <b>${esc(q.title)}</b>
      <small>${esc(q.desc)}</small>
    </button>`).join('');
  qg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (b) openToolPanel(b.dataset.tool);
  });

  document.getElementById('fmtChips').innerHTML = FORMATS.map(([k, label]) => `<span class="fmt-chip ${k}"><i></i>${esc(label)}</span>`).join('');
  document.getElementById('fmtConvert').innerHTML = CONVERT_DIRECTIONS.map(c => `
    <div class="fmt-conv-row">
      <span class="fmt-conv-ext ${c.tone}">${esc(c.ext)}</span>
      <span class="fmt-conv-tx"><b>${esc(c.name)}</b>${c.save}</span>
    </div>`).join('');

  const tl = document.getElementById('toolList');
  tl.innerHTML = TOOLS.map(t => `
    <button class="tool-card c-${t.tone}" data-tool="${t.id}">
      <span class="tc-ic">${icon(t.icon)}</span>
      <span class="tc-tx"><b>${esc(t.title)}</b><small>${esc(t.desc)}</small></span>
      <span class="tc-arrow">›</span>
    </button>`).join('');
  tl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (b) openToolPanel(b.dataset.tool);
  });

  document.getElementById('recentSec').hidden = true;
  document.getElementById('btnClearRecent').addEventListener('click', () => { clearRecent(); renderRecent(); });
  renderRecent();
}

function renderRecent() {
  const list = getRecent();
  const sec = document.getElementById('recentSec');
  const ul = document.getElementById('recentList');
  if (!list.length) { sec.hidden = true; return; }
  sec.hidden = false;
  ul.innerHTML = list.map(r => `
    <li class="recent-item">
      <span class="recent-ic">${icon(kindIcon(r.kind))}</span>
      <span class="recent-tx"><b>${esc(r.name)}</b><small>${esc(KIND_LABEL[r.kind] || '파일')} · ${esc(fmtBytes(r.size))}</small></span>
      <span class="recent-meta">${esc(timeAgo(r.at))}</span>
    </li>`).join('');
}

const GUIDES = [
  {
    no: '1', title: '어떤 파일을 열 수 있나요?',
    body: `<p><b>바로 열 수 있는 파일</b></p>
      <table>
        <tr><td>캐드 도면</td><td><b>DXF(.dxf)</b> — 레이어·블록·치수까지 그대로 보여요.</td></tr>
        <tr><td>캐드 원본</td><td><b>DWG(.dwg)</b> — 홈서버가 자동으로 DXF로 바꿔서 열어요.</td></tr>
        <tr><td>PDF</td><td>PDF 문서·도면을 쪽 넘기며 보고, 도면 번호도 검색해요.</td></tr>
        <tr><td>사진</td><td>PNG · JPG · WEBP</td></tr>
        <tr><td>한글</td><td><b>HWPX(.hwpx)</b> — 한글 2014 이후의 새 문서 형식이에요.</td></tr>
        <tr><td>구형 한글</td><td><b>HWP(.hwp)</b> — 홈서버가 읽어 문단·표 그대로 보여 줘요.</td></tr>
        <tr><td>엑셀</td><td><b>XLSX(.xlsx)</b> 최신 엑셀, <b>XLS(.xls)</b> 예전 엑셀, <b>CSV(.csv)</b> 쉼표로 구분된 표</td></tr>
        <tr><td>워드</td><td><b>DOCX(.docx)</b></td></tr>
        <tr><td>텍스트</td><td>TXT · MD</td></tr>
      </table>
      <p><b>한글 — HWPX와 구형 HWP는 무엇이 다른가요?</b></p>
      <ul>
        <li><b>HWPX</b>는 요즘 한글(2014 이상)이 쓰는 새 형식이라 파일뷰에서 <b>바로 열려요</b>.</li>
        <li><b>구형 HWP</b>는 예전 한글·관공서·현장에서 자주 보는 옛 형식이에요. 이제 파일뷰가 <b>홈서버에서 자동으로 읽어</b> 문단과 표를 그대로 보여 줘요(인터넷 필요). 암호가 걸렸거나 배포용(보안) 문서는 한글에서 HWPX·PDF로 저장해 열어 주세요.</li>
      </ul>
      <p><b>캐드 — DXF와 DWG는 무엇이 다른가요?</b></p>
      <ul>
        <li><b>DXF</b>는 여러 캐드 프로그램이 서로 주고받는 공개 도면 형식이라 파일뷰에서 <b>바로 열려요</b>.</li>
        <li><b>DWG</b>는 오토캐드의 원본 도면 형식이에요. 이제 파일뷰가 <b>홈서버에서 DXF로 자동 변환</b>해 바로 열어 주고, 레이어·치수·마킹도 그대로 돼요(인터넷 필요). 일부 최신·3D 전용 객체나 암호가 걸린 도면은 캐드에서 DXF·PDF로 저장해 열어 주세요.</li>
      </ul>
      <p><b>어떻게 여나요?</b> 카톡에서 파일을 받은 뒤 <b>다른 앱으로 열기 → 파일뷰</b>를 고르거나, 파일뷰 첫 화면의 <span class="kbd">파일 열기</span> 버튼으로 골라 주세요. PC에서는 파일을 화면에 끌어다 놓아도 열려요.</p>
      <p>DWG · 구형 HWP · PDF→Word 변환은 홈서버에서 처리한 뒤 파일을 저장하지 않고 바로 지워요. 나머지 열기·변환·저장은 이 기기 안에서만 처리돼요.</p>`,
  },
  {
    no: '2', title: '도면에 표시하고 저장하기',
    body: `<ol><li><b>이동</b>을 누르면 한 손가락으로 끌어 옮기고, 두 손가락으로 벌려 확대·축소해요.</li>
      <li><b>펜</b>에서 색(빨강·파랑·노랑·검정)과 굵기를 고르고 도면 위에 그려요.</li>
      <li><b>도형</b>에서 사각형·동그라미·화살표를 그리고, <b>메모</b>를 눌러 위치를 누르면 글자를 넣어요. 메모 입력 창과 메모 도구 옵션에서 글자 크기(작게·보통·크게·아주 크게, PDF에서는 <b>원본 크기</b> ±1px 미세 조절), 글자 두께(얇게·보통·굵게), 글자 색을 고를 수 있어요. 두께 기본값은 깔끔한 <b>보통</b>이에요.</li>
      <li><b>지우개</b>를 누르고 가릴 영역을 사각형으로 끌면 기존 글자·표시를 덮어 가려요. 덮개 색은 자동(주변색)·흰색·어두운색 중에 고를 수 있어요. PDF에서는 덮은 영역과 겹치는 원본 글자 크기를 자동으로 감지해 <b>같은 크기로 글자 쓰기</b> 버튼이 나타나고, 누르면 그 자리에 원본과 같은 크기·검은색으로 새 글자를 바로 넣을 수 있어요.</li>
      <li>오른쪽 위 <b>저장</b>을 눌러 <b>PNG(고화질)</b> 또는 <b>PDF</b>로 저장해요. 지우개와 새로 쓴 글자도 저장 결과에 그대로 반영됩니다.</li></ol>
      <p>실수했으면 <span class="kbd">↶</span> 실행취소를 누르세요. DXF 도면은 <b>레이어</b> 버튼으로 레이어를 켜고 끌 수 있고, <b>배경</b>으로 다크/라이트를 바꿀 수 있어요.</p>`,
  },
  {
    no: '3', title: 'PDF 도면 번호·글자 검색',
    body: `<p><b>도면 번호 찾기</b> · PDF를 연 뒤 상단 툴바의 <span class="kbd">🔍 검색</span> 버튼(PC에서는 <span class="kbd">Ctrl+F</span>)을 누르면 검색 바가 열려요. <b>A-101</b> 같은 도면 번호나 키워드를 입력하면 전체 페이지에서 대소문자 구분 없이 찾아요.</p>
      <ol><li>검색 결과는 <b>현재 위치 / 전체 건수 · 페이지</b>(예: <span class="kbd">1 / 4 · 12p</span>)로 표시돼요.</li>
      <li><b>Enter</b> 또는 <b>↓</b> 버튼으로 다음 결과, <b>Shift+Enter</b> 또는 <b>↑</b> 버튼으로 이전 결과로 바로 이동해요. 결과가 다른 페이지에 있으면 그 페이지로 넘어가고, 찾은 글자가 화면 가운데에 오도록 맞춰 줘요.</li>
      <li>찾은 위치에는 <b>반투명 노란 하이라이트</b>, 현재 보고 있는 결과에는 <b>주황색 테두리</b>가 표시돼요.</li>
      <li>스캔 이미지만 들어 있어 글자를 추출할 수 없는 PDF는 "텍스트 정보가 없는 이미지 PDF라 문자 검색을 할 수 없습니다"라고 안내해요.</li></ol>`,
  },
  {
    no: '4', title: '비례 치수 재기 (기준 길이 설정)',
    body: `<ol><li>아래 도구에서 <b>치수</b>를 눌러요.</li>
      <li>길이를 아는 선의 <b>양 끝 두 점</b>을 차례로 눌러요 (예: 실제 1000mm 벽면).</li>
      <li>실제 길이를 <b>1000</b>처럼 입력하고 단위(mm·cm·m)를 고른 뒤 <b>기준 설정</b>을 눌러요.</li>
      <li>이제 아무 두 점을 눌러도 실제 길이가 <b>mm 단위</b>로 자동 표시돼요.</li></ol>
      <p>DXF 도면은 도면 단위(mm 등)를 알고 있으면 <b>도면 단위 그대로 기준으로 설정</b> 버튼 한 번이면 돼요. 기준을 바꾸려면 <b>기준 다시 설정</b>을 누르세요.</p>`,
  },
  {
    no: '5', title: '문서·도면 → PDF · PDF → Word · 사진 → PDF · PDF 편집',
    body: `<p><b>문서·도면 → PDF</b> · 첫 화면 파일 열기 바로 아래의 <span class="kbd">문서·도면 → PDF</span> 버튼, 빠른 작업 카드, 또는 <b>변환</b> 탭의 같은 버튼을 누르면 파일 선택기가 바로 열려요. 한글(HWPX·구형 HWP)·워드(DOCX)·엑셀(XLSX·XLS·CSV)·텍스트(TXT·MD)·캐드 도면(DXF·DWG) 파일을 고르면 해당 화면으로 열리면서 <b>바로 PDF로 저장</b>돼요. DWG·구형 HWP는 홈서버에서 먼저 변환해요. 결과 창을 닫으면 열린 문서·도면을 그대로 보거나 메모를 더 그릴 수 있어요.</p>
      <p><b>PDF → Word(.docx) 변환</b> · <b>변환</b> 탭의 <b>PDF → Word(.docx)</b>를 누르고 PDF를 고르면 글자·문단·페이지를 뽑아 편집 가능한 Word 문서(.docx)로 만들어 저장해요. 스캔 이미지만 있는 PDF는 변환할 수 없어요.</p>
      <p><b>사진 → PDF</b> · 사진 여러 장을 고르고 ▲▼로 순서를 바꾼 뒤 PDF 하나로 묶어요.</p>
      <p><b>PDF 합치기</b> · PDF 여러 개를 순서대로 합쳐요.</p>
      <p><b>PDF 페이지 편집</b> · 페이지를 눌러 선택한 뒤 <b>추출</b>하거나 <b>삭제</b>하고, ▲▼로 순서를 바꿔 새 PDF로 저장해요.</p>`,
  },
  {
    no: '6', title: 'PDF 서명 · 도장, 문서 작성',
    body: `<p><b>PDF 서명 · 도장</b> · PDF를 고른 뒤 <b>서명 그리기</b>로 손글씨 서명을 그리거나 확인·승인·완료 도장을 눌러 추가해요. 페이지 위에서 끌어 위치를 옮기고, 크기 슬라이더로 크기를 맞춘 뒤 저장하면 원본 PDF에 서명이 들어가요.</p>
      <p><b>문서 작성 → PDF</b> · 현장 작업일지·확인서 서식을 골라 내용을 적고 A4 PDF로 저장해요. TXT·MD 문서는 문서 화면에서 <b>텍스트 편집</b>으로 고친 뒤 PDF로 저장할 수 있어요.</p>`,
  },
  {
    no: '7', title: '오프라인 · 개인정보',
    body: `<p>파일뷰는 <b>로그인도, 광고도 없어요</b>. DXF·PDF·사진·HWPX·DOCX·XLSX의 열기·변환·저장은 <b>이 기기 안에서만</b> 처리해요.</p>
      <p><b>DWG 도면 변환, 구형 HWP 열기, PDF → Word(.docx) 변환</b>은 홈서버(filevew.apexscalping.com)에서 처리해요. 보낸 파일은 변환 직후 서버에서 지우고 저장하지 않아요. 인터넷이 없으면 이 세 가지 변환만 잠시 쓸 수 없어요.</p>
      <p>필요한 라이브러리와 한글 글꼴도 앱 안에 들어 있어 <b>인터넷이 없어도</b> 현장에서 그대로 동작해요(위 세 가지 온라인 변환 제외).</p>`,
  },
];

function renderGuide() {
  document.getElementById('guideList').innerHTML = GUIDES.map((g, i) => `
    <details class="guide-item" ${i === 0 ? 'open' : ''}>
      <summary><span class="gno">${esc(g.no)}</span><span>${esc(g.title)}</span><span class="gchev">›</span></summary>
      <div class="guide-body">${g.body}</div>
    </details>`).join('');
}

/* ───────────── 탭 전환 ───────────── */
const NAV_DEFS = [
  { id: 'home', label: '홈', icon: 'home' },
  { id: 'tools', label: '변환', icon: 'tools' },
  { id: 'guide', label: '사용법', icon: 'book' },
];

function initNav() {
  const nav = document.getElementById('bottomNav');
  nav.innerHTML = NAV_DEFS.map(n => `<button data-nav="${n.id}" class="${n.id === 'home' ? 'on' : ''}">${icon(n.icon)}<span>${n.label}</span></button>`).join('');
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-nav]');
    if (b) showTab(b.dataset.nav);
  });
}

function showTab(name) {
  document.querySelectorAll('.screen[data-screen]').forEach(s => s.classList.toggle('is-active', s.dataset.screen === name));
  document.querySelectorAll('#bottomNav [data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === name));
  window.scrollTo(0, 0);
}

/* ───────────── 도구 패널 ───────────── */
function openToolPanel(id) {
  openTool(id);
}

/* ───────────── 파일 열기 ───────────── */
function triggerOpenFile() {
  const inp = document.getElementById('globalFileInput');
  if (!inp) return;
  inp.value = '';
  inp.click();
}

async function openFile(file) {
  if (!file) return;
  try {
    const buf = await readFileBuffer(file);
    await openFileData(file.name || '이름 없는 파일', buf, file.size || buf.byteLength);
  } catch (e) {
    showNotice({ title: '파일을 읽지 못했어요', message: (e && e.message) ? e.message : '파일을 여는 중 문제가 생겼어요.', kind: 'error', fileName: file.name, onOpenOther: triggerOpenFile });
  }
}

async function openFileData(name, arrayBuffer, size, opts = {}) {
  const ext = extOf(name);
  const kind = kindOfExt(ext);
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  addRecent({ name, kind, size: size || bytes.byteLength });
  renderRecent();
  if (window.__aitLog) logAitEvent('fileview_open_file', { kind });
  const savePdfNow = async () => {
    if (!opts.toPdf) return;
    // 화면이 먼저 그려진 뒤 바로 PDF로 변환·저장한다.
    await new Promise(r => setTimeout(r, 140));
    try {
      await Viewer.convertCurrentToPdf();
      logAitEvent('fileview_tool_use', { tool: 'topdf' });
    } catch (e) { toast('PDF로 저장하지 못했어요: ' + (e && e.message ? e.message : e)); }
  };

  if (kind === 'dwg' || kind === 'hwp') {
    showBusy({
      title: kind === 'dwg' ? 'DWG 도면 변환 중' : '구형 HWP 문서 여는 중',
      message: kind === 'dwg' ? '홈서버에서 DWG → DXF로 변환하는 중…' : '홈서버에서 HWP 문서를 읽는 중…',
      fileName: name,
    });
    if (window.__aitLog) logAitEvent('fileview_server_convert_start', { kind });
    try {
      if (kind === 'dwg') {
        const r = await apiConvertDwg(bytes, name);
        if (!r || !r.dxf) throw new Error('DWG 도면을 DXF로 바꾸지 못했어요. 캐드에서 DXF·PDF로 저장해 열어 주세요.');
        const dxfBytes = new TextEncoder().encode(r.dxf);
        const meta = r.meta || {};
        await openCanvasFile({
          name, size: size || bytes.byteLength, kind: 'dxf',
          bytes: dxfBytes.buffer.slice(dxfBytes.byteOffset, dxfBytes.byteOffset + dxfBytes.byteLength),
          metaPrefix: `DWG→DXF 자동 변환${meta.sourceVersionLabel ? ' · ' + meta.sourceVersionLabel : ''}`,
        });
        toast(`DWG 도면을 DXF로 자동 변환해서 열었어요${meta.entities ? ` · 도형 ${meta.entities}개` : ''}`);
        logAitEvent('fileview_server_convert', { kind: 'dwg' });
        await savePdfNow();
      } else {
        const r = await apiConvertHwp(bytes, name);
        const blocks = (Array.isArray(r.blocks) && r.blocks.length) ? r.blocks : [{ type: 'para', text: '(본문이 비어 있어요)' }];
        const meta = r.meta || {};
        const doc = {
          title: baseName(name),
          meta: `HWP 문서 · ${fmtBytes(size || bytes.byteLength)} · 구형 HWP 자동 변환(${meta.version || '5.0'})${meta.tables ? ` · 표 ${meta.tables}개` : ''}${meta.paragraphs ? ` · 문단 ${meta.paragraphs}개` : ''}`,
          blocks,
        };
        showDoc(doc, {
          name, size: size || bytes.byteLength, kind: 'hwp', rawText: r.text || '', editable: false,
          headerNote: `구형 HWP 자동 변환${meta.version ? ` (${meta.version})` : ''} · 표 ${meta.tables || 0}개`,
        });
        logAitEvent('fileview_server_convert', { kind: 'hwp' });
        await savePdfNow();
      }
    } catch (e) {
      const msg = (e && e.message) ? e.message : (kind === 'dwg' ? 'DWG 도면을 여는 중 문제가 생겼어요.' : '구형 HWP 문서를 여는 중 문제가 생겼어요.');
      showNotice({
        title: kind === 'dwg' ? 'DWG 도면을 열지 못했어요' : '구형 HWP 문서를 열지 못했어요',
        message: msg,
        kind,
        fileName: name,
        tip: kind === 'dwg'
          ? '캐드 프로그램에서 DXF · PDF로 저장해 다시 보내 주시면 바로 열려요.'
          : '한글에서 HWPX · PDF로 저장해 다시 보내 주시면 바로 열려요.',
        onOpenOther: triggerOpenFile,
      });
    }
    return;
  }

  if (kind === 'dxf' || kind === 'pdf' || kind === 'image') {
    try {
      await openCanvasFile({ name, size: size || bytes.byteLength, bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), kind });
    } catch (e) {
      showNotice({ title: '파일을 열지 못했어요', message: (e && e.message) ? e.message : '파일을 해석하지 못했어요.', kind: 'error', fileName: name, onOpenOther: triggerOpenFile });
      return;
    }
    if (kind !== 'pdf') await savePdfNow();
    return;
  }

  try {
    let doc = null;
    let rawText = '';
    let editable = false;
    const metaLine = (k) => `${KIND_LABEL[k]} · ${fmtBytes(size || bytes.byteLength)}`;
    if (kind === 'hwpx') {
      const blocks = await parseHwpx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      doc = { title: baseName(name), meta: metaLine(kind) + ' · 한글(HWPX)', blocks };
    } else if (kind === 'docx') {
      const blocks = await parseDocx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      doc = { title: baseName(name), meta: metaLine(kind) + ' · Word(DOCX)', blocks };
    } else if (kind === 'xlsx' || kind === 'csv') {
      const sheets = kind === 'xlsx'
        ? parseXlsx(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
        : parseCsvText(decodeText(bytes));
      doc = { title: baseName(name), meta: metaLine(kind) + (sheets.length > 1 ? ` · 시트 ${sheets.length}개` : ''), sheets };
    } else if (kind === 'txt' || kind === 'md') {
      rawText = decodeText(bytes);
      editable = true;
      doc = { title: baseName(name), meta: metaLine(kind) + ' · 텍스트 편집 후 PDF 저장 가능', blocks: kind === 'md' ? parseMarkdown(rawText) : parsePlainText(rawText) };
    } else {
      showNotice({
        title: '이 파일 형식은 아직 열 수 없어요',
        message: DRAWVIEW_NOTICE,
        kind: 'info', fileName: name, onOpenOther: triggerOpenFile,
      });
      return;
    }
    showDoc(doc, { name, size: size || bytes.byteLength, kind, rawText, editable });
    await savePdfNow();
  } catch (e) {
    showNotice({ title: '문서를 열지 못했어요', message: (e && e.message) ? e.message : '문서를 해석하지 못했어요.', kind: 'error', fileName: name, onOpenOther: triggerOpenFile });
  }
}

/* ───────────── 문서·도면 → PDF (파일을 고르면 바로 PDF로 저장) ───────────── */
const DOC_TO_PDF_ACCEPT = '.hwpx,.docx,.xlsx,.xls,.csv,.txt,.md,.dxf,.dwg,.hwp';

function startDocToPdf() {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.id = 'docToPdfInput';
  inp.accept = DOC_TO_PDF_ACCEPT;
  inp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;width:1px;height:1px';
  document.body.appendChild(inp);
  let settled = false;
  const cleanup = () => { if (settled) return; settled = true; setTimeout(() => { try { inp.remove(); } catch (e) {} }, 80); };
  inp.addEventListener('change', () => {
    const f = inp.files && inp.files[0];
    cleanup();
    if (f) openFileForPdf(f);
  });
  inp.addEventListener('cancel', cleanup);
  inp.click();
}

async function openFileForPdf(file) {
  if (!file) return;
  try {
    const buf = await readFileBuffer(file);
    await openFileData(file.name || '이름 없는 파일', buf, file.size || buf.byteLength, { toPdf: true });
  } catch (e) {
    showNotice({ title: '파일을 읽지 못했어요', message: (e && e.message) ? e.message : '파일을 여는 중 문제가 생겼어요.', kind: 'error', fileName: file.name, onOpenOther: triggerOpenFile });
  }
}

function initFileInputs() {
  const inp = document.getElementById('globalFileInput');
  document.getElementById('btnOpenFile').addEventListener('click', triggerOpenFile);
  inp.addEventListener('change', () => {
    const files = Array.from(inp.files || []);
    if (files.length > 1) toast('파일은 한 번에 하나씩 열려요. 첫 번째 파일을 열게요.', 2200);
    if (files[0]) openFile(files[0]);
  });

  // PC 끌어다 놓기
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { dragDepth++; e.preventDefault(); } });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  window.addEventListener('dragleave', (e) => { dragDepth = Math.max(0, dragDepth - 1); });
  window.addEventListener('drop', (e) => {
    dragDepth = 0;
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    openFile(e.dataTransfer.files[0]);
  });
}

/* ───────────── 뒤로가기 / 안드로이드 브리지 ───────────── */
function setupBackHandling() {
  // 뒤로가기(토스 내비게이션 바 뒤로가기·graniteEvent.backEvent / 안드로이드 시스템 뒤로가기):
  // 열린 시트 → 뷰어 → 도구 패널 → (홈이 아닌 탭이면) 홈 탭 순으로 한 단계씩 되돌리고,
  // 홈 첫 화면이면 'exit'를 돌려 미니앱을 닫는다.
  window.__handleAndroidBack = function () {
    if (isSheetOpen()) { closeSheet(); return 'handled'; }
    if (isViewerOpen()) { closeViewer(); return 'handled'; }
    if (isToolOpen()) { closeTool(); return 'handled'; }
    const active = document.querySelector('.screen.is-active[data-screen]');
    if (active && active.dataset.screen !== 'home') { showTab('home'); return 'handled'; }
    return 'exit';
  };
}

function setupAndroidBridge() {
  const B = window.AndroidBridge;
  if (!B) return;
  window.__androidIncomingFile = function () {
    try {
      if (typeof B.hasPendingFile !== 'function' || !B.hasPendingFile()) return;
      const raw = B.takePendingFile();
      if (!raw) return;
      const f = JSON.parse(raw);
      if (!f || !f.base64) return;
      const bin = atob(f.base64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      openFileData(f.name || '공유한 파일', bytes.buffer, bytes.byteLength);
    } catch (e) { toast('공유한 파일을 열지 못했어요'); }
  };
  // 페이지 로드 직후 들어온 공유 파일이 있으면 바로 연다
  setTimeout(() => { try { window.__androidIncomingFile(); } catch (e) {} }, 120);
}

/* ───────────── 토스 분석 이벤트 큐 (없는 환경에서는 조용히 보관만) ───────────── */
let tossModPromise = null;
function loadTossModule() {
  if (!tossModPromise) {
    try { tossModPromise = import('@apps-in-toss/web-framework').catch(() => null); }
    catch (e) { tossModPromise = Promise.resolve(null); }
  }
  return tossModPromise;
}

// 토스 앱 시스템 뒤로가기: 열린 시트·뷰어·도구가 있으면 닫고, 없으면 미니앱 화면을 닫는다.
function setupTossBack(mod) {
  try {
    const ge = mod && mod.graniteEvent;
    if (!ge || typeof ge.addEventListener !== 'function') return;
    ge.addEventListener('backEvent', {
      onEvent: () => {
        const r = typeof window.__handleAndroidBack === 'function' ? window.__handleAndroidBack() : 'exit';
        if (r !== 'handled') {
          try { const p = mod.closeView && mod.closeView(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) {}
        }
      },
      onError: () => {},
    });
  } catch (e) { /* 토스 앱 밖(일반 브라우저·안드로이드 WebView)에서는 조용히 무시 */ }
}

function setupTossAnalytics() {
  if (window.__aitLog) return;
  const pending = [];
  window.__aitLogQueue = pending;
  window.__aitLogReady = false;
  const push = (type, name, params) => { if (pending.length < 100) pending.push({ type, name: String(name || ''), params: params || {} }); };
  window.__aitLog = {
    screen: (name, params) => push('screen', name, params),
    click: (name, params) => push('click', name, params),
    event: (name, params) => push('event', name, params),
  };
  window.__fileviewTossModule = loadTossModule;
  window.__aitLog.screen('fileview_main');
  loadTossModule().then((mod) => {
    setupTossBack(mod);
    const Analytics = mod && mod.Analytics;
    if (!Analytics) return;
    const send = (fn, payload) => { try { const r = fn && fn(payload); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (e) {} };
    window.__aitLog = {
      screen: (name, params) => send(Analytics.screen, { log_name: name, ...(params || {}) }),
      click: (name, params) => send(Analytics.click, { log_name: name, ...(params || {}) }),
      event: (name, params) => send(Analytics.log, { log_name: name, log_type: 'event', params: params || {} }),
    };
    (window.__aitLogQueue || []).splice(0).forEach((item) => { const fn = window.__aitLog[item.type]; if (typeof fn === 'function') fn(item.name, item.params); });
    window.__aitLogReady = true;
  });
}

/* ───────────── 부팅 ───────────── */
function boot() {
  initTheme();
  initViewer();
  Tools.initTools();
  initNav();
  renderHome();
  renderGuide();
  initFileInputs();
  setupBackHandling();
  setupTossAnalytics();
  setupAndroidBridge();

  window.__fileviewStartDocToPdf = startDocToPdf;

  // 테스트·검증용 훅
  window.__fileview = {
    openFileData, openFile, openTool: openToolPanel, closeTool, showTab, triggerOpenFile, startDocToPdf,
    getViewerState, debugRedrawNow, Viewer, Tools, DRAWVIEW_NOTICE,
    api: { API_BASE, apiUrl, apiConvertHwp, apiConvertDwg, apiHealth },
  };
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
