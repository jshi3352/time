/* ═══════════════════════════════════════════════════════════════════════
   동네톡 홈 카테고리·관심사 필터 드롭다운 개편 정적 검증 (외부 의존성 없음)
   실행: node tests/filter-dropdowns.test.js   (저장소 루트 dtalk-server 에서, 또는 어디서든)
   · 예전 카테고리·관심사 칩 줄(#cat-chips / #tag-chips)이 완전히 사라졌는지
   · 한 줄에 나란히 놓인 드롭다운 2개(#cat-select · #tag-select)와 옵션(전체 + CATS / TAGS)이 있는지
   · 성별 칩(#gender-filter) · 반경(#radius-seg) · 정렬(#sort-chips)은 그대로 유지되는지
   · app.js 의 필터 상태 동기화(syncFilterChips) · 변경 리스너 · 홈 모드 전환이 드롭다운을 쓰는지
   · styles.css 의 50/50 그리드 · 활성(.is-on) 강조 · 버전(sw dongnetalk-v32 · ?v=20261228-6)
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8');

let pass = 0, fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(label + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''));
  console.log('  ✗ ' + label + (extra !== undefined ? '  ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''));
  return false;
}
function section(t) { console.log('\n■ ' + t); }

const html = read('index.html');
const ajs = read('app.js');
const css = read('styles.css');
const sw = read('sw.js');

/* ── 1. 마크업 ─────────────────────────────────────────────── */
section('1. 홈 필터 마크업 — 칩 줄 제거 · 드롭다운 2개');
ok(!html.includes('id="cat-chips"'), 'index.html 에 예전 #cat-chips 칩 줄 없음');
ok(!html.includes('id="tag-chips"'), 'index.html 에 예전 #tag-chips 칩 줄 없음');
ok(html.includes('id="filter-selects"'), 'index.html 에 드롭다운 한 줄 컨테이너 #filter-selects');
ok(html.includes('id="cat-select"') && /<select[^>]*id="cat-select"/.test(html), '카테고리 <select id="cat-select"> 존재');
ok(html.includes('id="tag-select"') && /<select[^>]*id="tag-select"/.test(html), '관심사 <select id="tag-select"> 존재');
ok(/<div class="filter-selects"[^>]*id="filter-selects"|id="filter-selects"/.test(html), '#filter-selects 하나의 행');
ok(html.includes('aria-label="카테고리·관심사 필터"'), '#filter-selects aria-label');

// 순서: 성별 칩 줄 바로 다음에 드롭다운 한 줄
const gEnd = html.indexOf('id="gender-filter"');
const fStart = html.indexOf('id="filter-selects"');
const fEnd = html.indexOf('</div>', fStart);
const rStart = html.indexOf('id="room-section"');
ok(gEnd > -1 && fStart > gEnd, '드롭다운 줄은 성별 칩(#gender-filter) 아래');
ok(fStart < rStart, '드롭다운 줄은 방 목록(#room-section) 위');
ok(html.slice(gEnd, fStart).indexOf('</div>') !== -1, '성별 칩 div 가 드롭다운 줄 앞에서 닫힘');

// 카테고리 옵션 = 전체 + CATS
const catBlock = html.slice(html.indexOf('id="cat-select"'), html.indexOf('</select>', html.indexOf('id="cat-select"')));
const CATS = ['동네수다', '맛집/카페', '운동/산책', '정보/나눔', '번개모임'];
const catOpts = [...catBlock.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
ok(catOpts[0] === '전체', '카테고리 첫 옵션 = 전체 (기본값)', catOpts);
ok(CATS.every((c) => catOpts.includes(c)), '카테고리 옵션에 기존 카테고리 5종 모두 포함', catOpts);
ok(catOpts.length === CATS.length + 1, '카테고리 옵션 수 = 1 + 5', catOpts.length);

// 관심사 옵션 = 전체 + TAGS (#표시)
const tagBlock = html.slice(html.indexOf('id="tag-select"'), html.indexOf('</select>', html.indexOf('id="tag-select"')));
const TAGS = ['산책', '맛집', '운동', '동네소식', '취미', '반려동물'];
const tagOpts = [...tagBlock.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
ok(tagOpts[0] === '전체', '관심사 첫 옵션 = 전체 (기본값)', tagOpts);
ok(TAGS.every((t) => tagOpts.includes(t)), '관심사 옵션에 기존 태그 6종 모두 포함', tagOpts);
ok(TAGS.every((t) => tagBlock.includes('>#' + t + '<')), '관심사 옵션 문구는 #태그 형식', tagBlock.slice(0, 120));
ok(tagOpts.length === TAGS.length + 1, '관심사 옵션 수 = 1 + 6', tagOpts.length);
ok(!timingDefault(html), 'select 기본 선택은 전체');

function timingDefault(h) {
  // 첫 옵션(전체)이 selected 로 지정되지 않는 한 브라우저 기본값은 첫 옵션(전체)이다
  return /<option value="(?!전체)[^"]+"[^>]*selected/.test(h);
}

// 유지해야 할 기존 필터
ok(html.includes('id="gender-filter"') && html.includes('data-gender="M"') && html.includes('data-gender="F"') && html.includes('data-gender=""'), '성별 칩 줄(전체·남자방·여자방) 유지');
ok(html.includes('id="radius-seg"') && html.includes('data-radius="all"') && html.includes('data-radius="3000"'), '반경 세그먼트 유지');
ok(html.includes('id="sort-chips"') && html.includes('data-sort="near"') && html.includes('data-sort="active"'), '거리·정렬 바 유지');
ok(html.includes('id="create-cats"'), '방 만들기 카테고리 칩(#create-cats)은 그대로 유지');
ok(html.includes('id="create-tags"') && html.includes('id="profile-tags"') && html.includes('id="welcome-tags"') && html.includes('id="talk-tags"'), '프로필·방·토크 관심사 태그 칩들은 그대로 유지');

// 드롭다운 두 개가 같은 행(같은 부모 안)인지 — 사이에 다른 div 시작이 없어야 함
const between = html.slice(html.indexOf('id="cat-select-wrap"'), html.indexOf('id="tag-select-wrap"'));
ok(between !== '' && !/<div/i.test(between), '두 드롭다운이 한 줄(같은 컨테이너·사이에 별도 div 없음)');

/* ── 2. app.js ─────────────────────────────────────────────── */
section('2. app.js — 필터 로직');
ok(!ajs.includes('cat-chips') && !ajs.includes('tag-chips'), 'app.js 에 예전 #cat-chips · #tag-chips 참조 없음');
ok(ajs.includes("$('#cat-select')") && ajs.includes("$('#tag-select')"), 'app.js 가 #cat-select · #tag-select 를 참조');
ok(ajs.includes("catSelect.addEventListener('change'") && ajs.includes("tagSelect.addEventListener('change'"), '드롭다운 change 리스너 연결');
ok(ajs.includes('filters.cat = catSelect.value'), '카테고리 변경 → filters.cat');
ok(ajs.includes('filters.tag = tagSelect.value'), '관심사 변경 → filters.tag');
ok(ajs.includes('function syncFilterChips'), 'syncFilterChips 함수 유지');
ok(ajs.includes('catSel.value = filters.cat') && ajs.includes('tagSel.value = filters.tag'), 'syncFilterChips 가 드롭다운 값 동기화');
ok(ajs.includes("catWrap.classList.toggle('is-on'") && ajs.includes("tagWrap.classList.toggle('is-on'"), '비-전체 선택 시 활성(.is-on) 강조');
ok(ajs.includes('ensureSelectOptions') && ajs.includes("['전체'].concat(CATS)") && ajs.includes("['전체'].concat(TAGS)"), '옵션을 CATS·TAGS 배열과 동기화');
ok(ajs.includes("var cats = $('#cat-select-wrap')") && ajs.includes('cats.hidden = talksMode'), '동네 토크 탭에서는 카테고리 드롭다운 숨김(기존 동작 유지)');
ok(ajs.includes("classList.toggle('is-single', talksMode)"), '동네 토크 탭에서는 관심사 드롭다운만 전체 폭으로');
ok(ajs.includes('if (filters.cat !== \'전체\' && r.cat !== filters.cat) return false;'), '방 목록 카테고리 필터 로직 유지');
ok(ajs.includes('if (filters.tag !== \'전체\' && roomTags(r).indexOf(filters.tag) === -1) return false;'), '방 목록 관심사 필터 로직 유지');
ok(ajs.includes('if (filters.tag !== \'전체\' && (t.tags || []).indexOf(filters.tag) === -1) return false;'), '동네 토크 관심사 필터 로직 유지');
ok(ajs.includes('filters = { radius: \'all\', cat: \'전체\', tag: \'전체\', sort: \'near\', gender: \'\' }'), '필터 초기화 객체 유지');

/* ── 3. styles.css ─────────────────────────────────────────── */
section('3. styles.css — 드롭다운 디자인');
ok(!css.includes('#cat-chips') && !css.includes('#tag-chips'), 'styles.css 에 예전 #cat-chips · #tag-chips 규칙 없음');
ok(css.includes('.filter-selects{display:grid;grid-template-columns:1fr 1fr'), '드롭다운 한 줄 50/50 그리드');
ok(css.includes('.filter-selects.is-single{grid-template-columns:1fr}'), '토크 탭 단일 컬럼 규칙');
ok(/\.filter-select\{[^}]*height:42px/.test(css), '드롭다운 높이 42px (모바일 탭 편한 높이)');
ok(css.includes('appearance:none'), '네이티브 select 화살표 제거');
ok(css.includes('.filter-select-chev'), '커스텀 셰브론(▾) 스타일');
ok(css.includes('.filter-select.is-on{'), '선택 시 활성 강조 스타일');
ok(css.includes('@media (max-width:359px)') && css.includes('.filter-select-k{font-size:10px}'), '359px 이하 소형 화면 보정');
ok(/\.chip\.tag-chip\{/.test(css), '프로필·방·토크 태그 칩(.chip.tag-chip) 스타일은 유지');

/* ── 4. 버전 ──────────────────────────────────────────────── */
section('4. 버전·캐시');
ok(sw.includes("const CACHE = 'dongnetalk-v32'"), 'sw.js 캐시 dongnetalk-v32');
ok(html.includes('styles.css?v=20261228-6') && html.includes('app.js?v=20261228-6'), 'index.html 자산 ?v=20261228-6');
const admin = read('admin.html');
ok(admin.includes('styles.css?v=20261228-6') && admin.includes('admin.css?v=20261231-2') && admin.includes('admin.js?v=20261231-2'), 'admin.html 자산 ?v=20261228-6 (공유 styles.css 변경 반영)');

console.log('\n────────────────────────────────────────');
console.log('통과 ' + pass + ' · 실패 ' + fail);
if (fail) {
  console.log('실패 목록:');
  failures.forEach((f) => console.log('  - ' + f));
  process.exitCode = 1;
} else {
  console.log('모든 카테고리·관심사 필터 드롭다운 정적 검증 통과 ✅');
}
