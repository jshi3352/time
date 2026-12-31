'use strict';
/* ═══════════════════════════════════════════════════════════════════════════
   비서톡(BiseoTalk) 안전 마크다운 렌더러 — XSS 완전 차단
   · 모든 입력은 먼저 HTML escape(& < > " ') 한 뒤, 허용된 제한적 변환만 수행한다.
   · 허용: **굵게**, `인라인 코드`, ```코드블록```, 목록(- / 1.), 제목(#),
           표(|...|), https:// · http:// 링크만.
   · javascript: · data: · vbscript: · HTML 태그는 절대 통과하지 않는다.
   · 브라우저에서는 window.BiseoMarkdown, Node(테스트)에서는 module.exports 로 쓴다.
   ═══════════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BiseoMarkdown = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function escapeHtml(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* 이미 escape 된 문자열에만 적용한다 — 여기서 넣는 태그는 우리가 만든 것뿐이다. */
  function renderInline(escaped) {
    // 체크리스트(- [ ] … / - [x] …) — 글자만 바꿔 표시(HTML 아님)
    let s = escaped.replace(/^\[ \]\s+/, '☐ ').replace(/^\[[xX]\]\s+/, '☑ ');
    const codeSpans = [];
    s = s.replace(/`([^`\n]+)`/g, function (_, c) {
      codeSpans.push(c);
      return '\u0000C' + (codeSpans.length - 1) + '\u0000';
    });
    // [텍스트](https://…) — http(s) 링크만
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_, label, url) {
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    // 맨 URL 도 안전하게 링크로 (이미 만든 <a ...> 안은 건드리지 않는다)
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, function (m, pre, url) {
      return pre + '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a>';
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\u0000C(\d+)\u0000/g, function (_, i) {
      return '<code>' + codeSpans[Number(i)] + '</code>';
    });
    return s;
  }

  function splitRow(line) {
    let t = line.trim();
    if (t.startsWith('|')) t = t.slice(1);
    if (t.endsWith('|')) t = t.slice(0, -1);
    return t.split('|').map(function (c) { return c.trim(); });
  }
  function isTableSep(line) {
    return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.indexOf('|') !== -1;
  }

  function renderTextBlock(text) {
    const lines = text.split('\n');
    const out = [];
    let i = 0;
    let para = [];
    function flushPara() {
      if (!para.length) return;
      out.push('<p>' + para.map(function (l) { return renderInline(escapeHtml(l)); }).join('<br>') + '</p>');
      para = [];
    }
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { flushPara(); i++; continue; }
      // 제목
      const hm = /^(#{1,6})\s+(.*)$/.exec(line);
      if (hm) {
        flushPara();
        const lvl = Math.min(hm[1].length, 6);
        out.push('<h' + lvl + ' class="md-h">' + renderInline(escapeHtml(hm[2])) + '</h' + lvl + '>');
        i++; continue;
      }
      // 표: 헤더 줄 + 구분 줄
      if (line.indexOf('|') !== -1 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        flushPara();
        const head = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') !== -1) { rows.push(splitRow(lines[i])); i++; }
        const html = ['<div class="md-table-wrap"><table class="md-table"><thead><tr>'];
        for (const h of head) html.push('<th>' + renderInline(escapeHtml(h)) + '</th>');
        html.push('</tr></thead><tbody>');
        for (const r of rows) {
          html.push('<tr>');
          for (let c = 0; c < head.length; c++) html.push('<td>' + renderInline(escapeHtml(r[c] || '')) + '</td>');
          html.push('</tr>');
        }
        html.push('</tbody></table></div>');
        out.push(html.join(''));
        continue;
      }
      // 목록 (순서 없는 - / * , 순서 있는 1. )
      const ulm = /^\s*[-*]\s+(.*)$/.exec(line);
      const olm = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (ulm || olm) {
        flushPara();
        const ordered = !!olm;
        const tag = ordered ? 'ol' : 'ul';
        const items = [];
        while (i < lines.length) {
          const m = ordered ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]) : /^\s*[-*]\s+(.*)$/.exec(lines[i]);
          if (!m) break;
          items.push('<li>' + renderInline(escapeHtml(m[1])) + '</li>');
          i++;
        }
        out.push('<' + tag + ' class="md-list">' + items.join('') + '</' + tag + '>');
        continue;
      }
      para.push(line);
      i++;
    }
    flushPara();
    return out.join('');
  }

  /**
   * 안전한 HTML 문자열로 렌더 (escape 먼저 → 제한적 마크다운 변환)
   * @param {string} src
   * @returns {string} sanitized HTML
   */
  function render(src) {
    const text = String(src === undefined || src === null ? '' : src).replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
    if (!text) return '';
    const parts = [];
    const lines = text.split('\n');
    let buf = [];
    let i = 0;
    function flushText() {
      if (!buf.length) return;
      parts.push({ type: 'text', text: buf.join('\n') });
      buf = [];
    }
    while (i < lines.length) {
      if (/^\s*```/.test(lines[i])) {
        flushText();
        const code = [];
        i++;
        while (i < lines.length && !/^\s*```/.test(lines[i])) { code.push(lines[i]); i++; }
        if (i < lines.length) i++; // 닫는 펜스
        parts.push({ type: 'code', text: code.join('\n') });
        continue;
      }
      buf.push(lines[i]);
      i++;
    }
    flushText();
    return parts.map(function (p) {
      if (p.type === 'code') return '<pre class="md-code"><code>' + escapeHtml(p.text) + '</code></pre>';
      return renderTextBlock(p.text);
    }).join('');
  }

  /** 일반 메시지에 마크다운 문법이 보이면 렌더할지 판단 */
  function looksLikeMarkdown(src) {
    const t = String(src || '');
    if (!t) return false;
    return /\*\*[^*\n]+\*\*/.test(t)
      || /`[^`\n]+`/.test(t)
      || /^\s*```/m.test(t)
      || /^\s*#{1,6}\s+\S/m.test(t)
      || /^\s*[-*]\s+\S/m.test(t)
      || /^\s*\d+[.)]\s+\S/m.test(t)
      || /^\s*\|.+\|\s*$/m.test(t)
      || /\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)/.test(t);
  }

  return { escapeHtml: escapeHtml, render: render, looksLikeMarkdown: looksLikeMarkdown };
});
