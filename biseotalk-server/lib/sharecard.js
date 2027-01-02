'use strict';

/**
 * 비서톡 — 읽기 전용 회의록 공유 카드 도우미 (2027-01-01 A+B 개선 5)
 *  · 회의록 본문에서 [결론 / 담당자 / 기한 / 다음 행동] 구간을 뽑아 요약 카드로 보여 준다.
 *  · 공유 카드 HTML 은 서버에서 완성해 내려주며, 인라인 스크립트/핸들러 없이 CSP(script-src 'self') 를 지킨다.
 *  · 공유 카드에는 방 열쇠(k=)·초대 코드·봇 토큰·다른 방 메시지를 절대 넣지 않는다.
 */
const markdownLib = require('../public/markdown.js');
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

function escapeHtml(s) {
  return markdownLib.escapeHtml(s);
}

const SECTION_LABELS = {
  conclusion: '결론',
  assignee: '담당자',
  due: '기한',
  actions: '다음 행동',
};

function emptyHighlights() {
  return { conclusion: [], assignee: [], due: [], actions: [] };
}

function sectionKeyOf(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  if (!n) return '';
  if (/^(결론|요약|핵심\s*결론|최종\s*결론)$/.test(n)) return 'conclusion';
  if (/^(담당자|담당|배정)$/.test(n)) return 'assignee';
  if (/^(기한|마감|마감일|일정)$/.test(n)) return 'due';
  if (/^(다음\s*행동|할\s*일(\s*체크\s*리스트)?|해야\s*할\s*일|액션\s*아이템|action\s*items?|to\s*-?\s*do|todo)$/i.test(n)) return 'actions';
  return '';
}

/** 한 줄이 섹션 제목인지 판별 → { key, rest } 또는 null */
function matchHeading(line) {
  let s = String(line || '').trim();
  if (!s) return null;
  let hadMarker = false;
  // 마크다운 제목 / 굵게 / 대괄호 표기
  const m = /^(#{1,6}\s+|\*\*|__|\[)?\s*(.+?)\s*(\*\*|__|\])?\s*[:：]?\s*$/.exec(s);
  if (!m) return null;
  if (m[1] || m[3]) hadMarker = true;
  const inner = m[2].replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const key = sectionKeyOf(inner);
  if (!key) {
    // "[결론] 이번 주는 …" 처럼 제목 + 내용이 같은 줄에 있는 경우
    const inline = /^[\[【]\s*(결론|담당자|기한|다음\s*행동|할\s*일)\s*[\]】]\s*(.*)$/.exec(s);
    if (inline) {
      const k2 = sectionKeyOf(inline[1]);
      if (k2) return { key: k2, rest: inline[2].trim() };
    }
    const boldInline = /^\*\*(결론|담당자|기한|다음\s*행동|할\s*일)\*\*\s*[:：]?\s*(.*)$/.exec(s);
    if (boldInline) {
      const k3 = sectionKeyOf(boldInline[1]);
      if (k3) return { key: k3, rest: boldInline[2].trim() };
    }
    return null;
  }
  if (!hadMarker && !/[:：]$/.test(s) && !/^(결론|담당자|기한|다음\s*행동|다음행동|할\s*일)$/.test(inner)) return null;
  return { key, rest: '' };
}

function cleanItem(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^[-*•]\s*/, '');
  s = s.replace(/^\[\s*[xX✓✔]?\s*\]\s*/, '');
  s = s.replace(/^\d+[.)]\s*/, '');
  s = s.replace(/\*\*/g, '').replace(/__/g, '').trim();
  return s;
}

/** 회의록 본문 → { conclusion, assignee, due, actions } 문자열 배열 */
function parseSummaryHighlights(body) {
  const out = emptyHighlights();
  const lines = String(body || '').split(/\r?\n/);
  let cur = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const h = matchHeading(line);
    if (h) {
      cur = h.key;
      if (h.rest) {
        const it = cleanItem(h.rest);
        if (it && out[cur].length < 8) out[cur].push(it);
      }
      continue;
    }
    const titleLike = /^(#{1,6}\s+|\*\*[^*]+\*\*\s*$|__[^_]+__\s*$)/.test(line);
    if (titleLike) { cur = ''; continue; }
    if (!cur) continue;
    if (out[cur].length >= 8) continue;
    if (!/^([-*•]\s+|\[\s*[xX✓✔]?\s*\]|\d+[.)]\s+)/.test(line)) continue;
    const it = cleanItem(line);
    if (!it) continue;
    if (/^[(（].*[)）]$/.test(it)) continue; // 자리표시 안내 줄
    if (/YYYY[-./]MM[-./]DD/i.test(it)) continue;
    out[cur].push(it.slice(0, 200));
  }
  return out;
}

function hasHighlights(h) {
  return !!(h && ['conclusion', 'assignee', 'due', 'actions'].some((k) => h[k] && h[k].length));
}

function fmtKst(ms) {
  const d = new Date((typeof ms === 'number' ? ms : Date.now()) + KST_OFFSET_MS);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}

function excerptOf(text, max) {
  const t = String(text || '').replace(/[#*`>\-\[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cap = max || 150;
  return t.length > cap ? t.slice(0, cap - 1) + '…' : t;
}

function highlightItemsHtml(items) {
  const lis = items.map((it) => '<li>' + escapeHtml(it) + '</li>').join('');
  return '<ul class="share-hl-list">' + lis + '</ul>';
}

function highlightSectionHtml(key, items) {
  if (!items || !items.length) return '';
  const label = SECTION_LABELS[key];
  const icons = { conclusion: '🎯', assignee: '👤', due: '📅', actions: '✅' };
  return '<section class="share-hl-sec share-hl-' + key + '" data-highlight="' + key + '">'
    + '<h2 class="share-hl-title"><span aria-hidden="true">' + icons[key] + '</span> ' + escapeHtml(label) + '</h2>'
    + highlightItemsHtml(items) + '</section>';
}

/** 공개 읽기 전용 공유 카드 HTML (CSP script-src 'self' 유지 · 인라인 스크립트 없음) */
function renderShareHtml(share) {
  const s = share || {};
  const body = String(s.body || '');
  const highlights = parseSummaryHighlights(body);
  const bodyHtml = markdownLib.render(body);
  const title = String(s.roomTitle || '회의록');
  const desc = excerptOf(highlights.conclusion[0] || body, 150) || '비서톡 회의록 공유 카드';
  const v = '20270102-10';
  // 공유 카드 주소(og:url·canonical) — 요청이 들어온 실제 도메인 기준(로컬 개발 http://localhost:포트 도 그대로 동작).
  // · baseUrl 검증: http/https 절대 주소만 허용하고 끝 슬래시는 제거. shareId 는 base64url 문자만 허용.
  const base = typeof s.baseUrl === 'string' && /^https?:\/\/[^\s"'<>]+$/i.test(s.baseUrl) ? s.baseUrl.replace(/\/+$/, '') : '';
  const sid = typeof s.shareId === 'string' && /^[A-Za-z0-9_-]+$/.test(s.shareId) ? s.shareId : '';
  const shareUrl = base && sid ? base + '/s/' + sid : '';
  const hlHtml = hasHighlights(highlights)
    ? '<section class="share-highlights" id="share-highlights" aria-label="회의록 핵심 요약">'
      + ['conclusion', 'assignee', 'due', 'actions'].map((k) => highlightSectionHtml(k, highlights[k])).join('')
      + '</section>'
    : '';
  return '<!DOCTYPE html>\n<html lang="ko">\n<head>\n'
    + '  <meta charset="utf-8">\n'
    + '  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n'
    + '  <meta name="robots" content="noindex">\n'
    + '  <meta name="theme-color" content="#07080F">\n'
    + '  <title>' + escapeHtml(title) + ' · 회의록 공유 카드 · 비서톡</title>\n'
    + '  <meta name="description" content="' + escapeHtml(desc) + '">\n'
    + '  <meta property="og:type" content="article">\n'
    + '  <meta property="og:site_name" content="비서톡">\n'
    + '  <meta property="og:title" content="' + escapeHtml(title) + ' · 회의록 정리">\n'
    + '  <meta property="og:description" content="' + escapeHtml(desc) + '">\n'
    + (shareUrl ? '  <link rel="canonical" href="' + escapeHtml(shareUrl) + '">\n  <meta property="og:url" content="' + escapeHtml(shareUrl) + '">\n' : '')
    + '  <meta name="twitter:card" content="summary">\n'
    + '  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 100 100\'%3E%3Ctext y=\'.9em\' font-size=\'90\'%3E%F0%9F%93%8B%3C/text%3E%3C/svg%3E">\n'
    + '  <script src="/theme.js?v=' + v + '"></script>\n'
    + '  <link rel="stylesheet" href="/share.css?v=' + v + '">\n'
    + '  <link rel="stylesheet" href="/cookie.css?v=' + v + '">\n'
    + '</head>\n<body>\n'
    + '  <div class="share-bg" aria-hidden="true"><span class="share-aurora share-aurora-a"></span><span class="share-aurora share-aurora-b"></span></div>\n'
    + '  <main class="share-wrap" id="share-card">\n'
    + '    <header class="share-top">\n'
    + '      <a class="share-brand" href="/"><span class="share-brand-mark" aria-hidden="true">💬</span><span class="share-brand-name">비서톡</span></a>\n'
    + '      <button id="btn-theme-share" class="share-theme-toggle" type="button" aria-label="다크 모드 토글" title="라이트 모드로 전환" aria-pressed="true"><span class="share-theme-icon" aria-hidden="true">☀️</span><span class="share-theme-text">라이트</span></button>\n'
    + '    </header>\n'
    + '    <article class="share-card">\n'
    + '      <div class="share-badges"><span class="share-badge share-badge-read">🔒 읽기 전용</span><span class="share-badge share-badge-summary">📋 회의록 공유 카드</span></div>\n'
    + '      <h1 class="share-title">' + escapeHtml(title) + '</h1>\n'
    + '      <p class="share-meta">🕒 ' + escapeHtml(fmtKst(s.createdAt)) + ' (한국 시간) · 이 카드는 회의록 요약 스냅샷만 담고 있어요</p>\n'
    + hlHtml
    + '      <section class="share-body-section" id="share-body-section">\n'
    + '        <h2 class="share-body-title">📄 전체 회의록</h2>\n'
    + '        <div class="share-body md" id="share-body">' + bodyHtml + '</div>\n'
    + '      </section>\n'
    + '    </article>\n'
    + '    <a class="share-cta" id="share-cta" href="/">비서톡에서 나만의 AI 회의방 만들기 →</a>\n'
    + '    <div id="ad-slot-share-footer" class="ad-slot ad-slot-share-footer" hidden aria-label="광고"></div>\n'
    + '    <p class="share-foot">비서톡 · 친구도 내 AI 비서들도 한 방에</p>\n'
    + '    <footer class="share-legal" aria-label="약관 및 정책">\n'
    + '      <a href="/privacy.html">개인정보처리방침</a><span aria-hidden="true"> · </span>\n'
    + '      <a href="/terms.html">이용약관</a><span aria-hidden="true"> · </span>\n'
    + '      <a href="/cookies.html">쿠키 안내</a><span aria-hidden="true"> · </span>\n'
    + '      <button id="btn-cookie-settings" class="share-footer-link-btn" type="button">쿠키 설정 변경</button>\n'
    + '    </footer>\n'
    + '  </main>\n'
    + '  <script src="/share.js?v=' + v + '"></script>\n'
    + '  <script src="/cookie.js?v=' + v + '"></script>\n'
    + '  <script src="/ads.js?v=' + v + '"></script>\n'
    + '</body>\n</html>\n';
}

function renderShareNotFoundHtml() {
  return '<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta name="robots" content="noindex"><title>공유 카드를 찾을 수 없어요 · 비서톡</title>'
    + '<script src="/theme.js?v=20270102-10"></script><link rel="stylesheet" href="/share.css?v=20270102-10"></head>'
    + '<body><main class="share-wrap share-missing"><div class="share-card"><div class="share-missing-emoji" aria-hidden="true">🔒</div>'
    + '<h1 class="share-title">공유 카드를 찾을 수 없어요</h1>'
    + '<p class="share-meta">방장이 공유를 취소했거나 주소가 올바르지 않아요.</p>'
    + '<a class="share-cta" href="/">비서톡에서 나만의 AI 회의방 만들기 →</a></div>'
    + '<footer class="share-legal" aria-label="약관 및 정책"><a href="/privacy.html">개인정보처리방침</a><span aria-hidden="true"> · </span><a href="/terms.html">이용약관</a><span aria-hidden="true"> · </span><a href="/cookies.html">쿠키 안내</a></footer>'
    + '</main></body></html>\n';
}

module.exports = { parseSummaryHighlights, hasHighlights, renderShareHtml, renderShareNotFoundHtml, escapeHtml };
