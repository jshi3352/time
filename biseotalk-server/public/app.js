'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 (BiseoTalk) 프론트엔드 — 순수 JS (빌드 도구 없음)
   · 사용자 입력은 항상 textContent 로만 표시 (innerHTML 미사용)
   · API 키는 서버로만 보내고 화면·저장소에 남기지 않는다
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const DAY = 24 * 60 * 60 * 1000;

  /* ── 상태 ─────────────────────────────────────────────────────────── */
  const S = {
    templates: [], providers: [], selectedTemplate: 'travel',
    room: null, me: null, token: '', isOwner: false,
    members: [], assistants: [], externalBots: [], messages: [],
    onlineIds: new Set(), pending: new Map(),
    ws: null, wsAttempts: 0, reconnectTimer: null, left: false,
    modal: null, confirm: null, join: null,
    closedByOwner: false,
  };

  /* ── DOM 유틸 ─────────────────────────────────────────────────────── */
  function appendKids(node, kids) {
    for (const k of kids) {
      if (k === null || k === undefined || k === false) continue;
      if (Array.isArray(k)) appendKids(node, k);
      else node.append(k.nodeType ? k : document.createTextNode(String(k)));
    }
  }
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      for (const k in props) {
        const v = props[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'value') n.value = v;
        else if (k === 'disabled') n.disabled = !!v;
        else if (k === 'checked') n.checked = !!v;
        else if (k === 'selected') n.selected = !!v;
        else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    appendKids(n, kids);
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function fmtTime(ms) {
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function toast(msg) {
    const root = $('#toast-root');
    if (!root) return;
    const t = el('div', { class: 'toast', text: msg });
    root.append(t);
    setTimeout(() => { try { t.remove(); } catch (e) { /* ignore */ } }, 2800);
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 아래 fallback 시도 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }
  function readStoredMember(roomId) {
    try {
      const raw = localStorage.getItem('biseo.member.' + roomId);
      if (!raw) return null;
      const o = JSON.parse(raw);
      return o && o.token ? o : null;
    } catch (e) { return null; }
  }
  function storeMember(roomId, token, me) {
    try { localStorage.setItem('biseo.member.' + roomId, JSON.stringify({ token, memberId: me && me.id, name: me && me.name })); } catch (e) { /* ignore */ }
  }
  function storeOwner(roomId, key) {
    try { localStorage.setItem('biseo.owner.' + roomId, key); } catch (e) { /* ignore */ }
  }
  function cleanupRoomLocal(roomId) {
    try {
      localStorage.removeItem('biseo.owner.' + roomId);
      localStorage.removeItem('biseo.member.' + roomId);
    } catch (e) { /* ignore */ }
  }

  /* ── API ──────────────────────────────────────────────────────────── */
  async function api(path, opts) {
    const o = opts || {};
    const headers = {};
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    const token = o.token !== undefined ? o.token : S.token;
    if (o.auth !== false && token) headers.Authorization = 'Bearer ' + token;
    let res;
    try {
      res = await fetch(path, { method: o.method || 'GET', headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    } catch (e) {
      const err = new Error('인터넷 연결을 확인해 주세요.');
      err.status = 0; err.code = 'network';
      throw err;
    }
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) {
      const err = new Error(data.message || ('요청에 실패했어요 (' + res.status + ')'));
      err.status = res.status;
      err.code = data.error || 'http_' + res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /* ── 화면 전환 ────────────────────────────────────────────────────── */
  function showView(name) {
    const l = $('#view-landing'), j = $('#view-join'), r = $('#view-room');
    if (l) l.hidden = name !== 'landing';
    if (j) j.hidden = name !== 'join';
    if (r) r.hidden = name !== 'room';
    document.body.dataset.view = name;
    try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
  }

  /* ══════════════════════════════════════════════════════════════════
     랜딩 (이름 + 템플릿 + 방 만들기)
     ══════════════════════════════════════════════════════════════════ */
  function showLanding() { showView('landing'); }
  function showLandingError(msg) {
    const box = $('#landing-error');
    if (!box) return;
    box.textContent = msg;
    box.hidden = !msg;
  }
  function renderTemplateGrid() {
    const grid = $('#template-grid');
    if (!grid) return;
    clear(grid);
    for (const t of S.templates) {
      const selected = t.id === S.selectedTemplate;
      grid.append(el('button', {
        class: 'template-card' + (selected ? ' selected' : ''),
        type: 'button', role: 'radio', 'aria-checked': selected ? 'true' : 'false',
        'data-template': t.id, onClick: () => selectTemplate(t.id),
      },
        el('span', { class: 'template-check', 'aria-hidden': 'true' }, '✓'),
        el('span', { class: 'template-emoji', 'aria-hidden': 'true' }, t.emoji),
        el('span', { class: 'template-name', text: t.name }),
        el('span', { class: 'template-tag', text: t.tagline })
      ));
    }
    renderTemplateGuide();
  }
  function selectTemplate(id) {
    S.selectedTemplate = id;
    for (const c of document.querySelectorAll('#template-grid .template-card')) {
      const on = c.getAttribute('data-template') === id;
      c.classList.toggle('selected', on);
      c.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    renderTemplateGuide();
    const tpl = S.templates.find((t) => t.id === id);
    const titleInput = $('#landing-title');
    if (tpl && titleInput) titleInput.placeholder = '비워 두면 "' + tpl.defaultTitle + '"(으)로 만들어져요';
  }
  function renderTemplateGuide() {
    const g = $('#template-guide');
    const tpl = S.templates.find((t) => t.id === S.selectedTemplate);
    if (!g) return;
    if (!tpl) { g.hidden = true; return; }
    clear(g);
    g.append(el('p', { class: 'tg-text', text: tpl.guide }));
    g.append(el('div', { class: 'tg-roles' },
      el('span', { class: 'tg-label', text: '역할 예시' }),
      tpl.roles.map((r) => el('span', { class: 'role-chip', text: r }))
    ));
    g.hidden = false;
  }
  async function createRoom() {
    showLandingError('');
    const nameInput = $('#landing-name');
    const name = nameInput.value.trim();
    if (!name) {
      showLandingError('이름을 먼저 적어 주세요. (예: 성환)');
      nameInput.focus();
      return;
    }
    const btn = $('#btn-create');
    const oldLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = '방을 만드는 중…';
    try {
      const data = await api('/api/rooms', {
        method: 'POST', auth: false,
        body: { name, template: S.selectedTemplate || 'free', title: $('#landing-title').value.trim() },
      });
      storeOwner(data.room.id, data.ownerKey);
      storeMember(data.room.id, data.token, data.me);
      S.token = data.ownerKey;
      S.isOwner = true;
      S.room = null; S.messages = [];
      applyState(data, { replaceMessages: true });
      btn.disabled = false; btn.textContent = oldLabel;
      enterRoomView();
    } catch (e) {
      btn.disabled = false; btn.textContent = oldLabel;
      showLandingError(e.message || '방을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    }
  }

  /* ══════════════════════════════════════════════════════════════════
     초대 링크 입장
     ══════════════════════════════════════════════════════════════════ */
  function showJoinError(msg) {
    const box = $('#join-error');
    if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }
  function showJoinInvalid(msg) {
    const form = $('#join-form'), inv = $('#join-invalid');
    if (form) form.hidden = true;
    if (inv) {
      inv.hidden = false;
      const p = inv.querySelector('.join-invalid-text');
      if (p && msg) p.textContent = msg;
    }
  }
  async function showJoin(roomId, invite) {
    showView('join');
    S.join = { roomId, invite };
    const info = $('#join-info');
    clear(info);
    info.append(el('div', { class: 'join-emoji' }, '💬'));
    info.append(el('p', { class: 'join-sub', text: '초대를 확인하는 중…' }));
    $('#join-form').hidden = true;
    $('#join-invalid').hidden = true;
    showJoinError('');
    try {
      const data = await api('/api/invite/' + encodeURIComponent(roomId) + '?invite=' + encodeURIComponent(invite), { auth: false });
      clear(info);
      if (!data.valid) {
        info.append(el('div', { class: 'join-emoji' }, '🔒'));
        info.append(el('p', { class: 'join-sub', text: '초대 확인' }));
        showJoinInvalid('이 초대 링크는 더 이상 쓸 수 없어요.\n방장에게 새 초대 링크를 받아 주세요.');
        return;
      }
      info.append(el('div', { class: 'join-emoji' }, data.room.emoji || '💬'));
      info.append(el('p', { class: 'join-sub', text: data.room.hostName + '님이 초대했어요' }));
      info.append(el('h1', { class: 'join-title', text: data.room.title }));
      info.append(el('span', { class: 'join-meta', text: data.room.templateName + ' · 멤버 ' + data.room.memberCount + '명' }));
      $('#join-form').hidden = false;
      const nameInput = $('#join-name');
      nameInput.value = '';
      setTimeout(() => { try { nameInput.focus(); } catch (e) { /* ignore */ } }, 60);
    } catch (e) {
      clear(info);
      info.append(el('div', { class: 'join-emoji' }, '🔒'));
      showJoinInvalid(e.status === 404 ? '방을 찾을 수 없어요.\n링크를 다시 확인해 주세요.' : null);
    }
  }
  async function joinRoom() {
    if (!S.join) return;
    showJoinError('');
    const nameInput = $('#join-name');
    const name = nameInput.value.trim();
    if (!name) { showJoinError('이름을 적어 주세요. (예: 민수)'); nameInput.focus(); return; }
    const btn = $('#btn-join');
    const oldLabel = btn.textContent;
    btn.disabled = true; btn.textContent = '들어가는 중…';
    try {
      const data = await api('/api/rooms/' + encodeURIComponent(S.join.roomId) + '/join', {
        method: 'POST', auth: false, body: { name, invite: S.join.invite },
      });
      storeMember(S.join.roomId, data.token, data.me);
      S.token = data.token; S.isOwner = false;
      S.room = null; S.messages = [];
      applyState(data, { replaceMessages: true });
      btn.disabled = false; btn.textContent = oldLabel;
      enterRoomView();
    } catch (e) {
      btn.disabled = false; btn.textContent = oldLabel;
      if (e.code === 'invalid_invite') { showJoinInvalid(e.message); } else { showJoinError(e.message || '입장하지 못했어요.'); }
    }
  }

  /* ══════════════════════════════════════════════════════════════════
     방 화면
     ══════════════════════════════════════════════════════════════════ */
  function providerShort(p) {
    if (p === 'manual') return '복붙 중계';
    if (p === 'external') return '외부 비서';
    const f = S.providers.find((x) => x.id === p);
    return f ? f.short : String(p || 'AI');
  }
  function providerClass(p) { return ['gemini', 'openai', 'claude', 'external'].includes(p) ? p : 'manual'; }
  function providerGlyph(p) {
    if (p === 'gemini') return '✦';
    if (p === 'openai') return '◎';
    if (p === 'claude') return '✳';
    if (p === 'external') return '🔌';
    return '↗';
  }
  /* 외부 비서(피클·뮤즈·클로드·기타) 프리셋 */
  const EXT_PRESETS = [
    { id: 'pickle', emoji: '🥒', name: '피클', sub: '피클 앱', defaultName: '피클' },
    { id: 'muse', emoji: '✨', name: '뮤즈', sub: '뮤즈 앱', defaultName: '뮤즈' },
    { id: 'claude', emoji: '🧠', name: '클로드', sub: 'MCP 연결', defaultName: '클로드' },
    { id: 'custom', emoji: '🤖', name: '기타 비서', sub: '직접 연결', defaultName: '외부 비서' },
  ];
  function extPreset(id) {
    return EXT_PRESETS.find((p) => p.id === id) || EXT_PRESETS[3];
  }
  function fmtAgo(ts) {
    if (!ts) return '아직 없음';
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60 * 1000) return '방금 전';
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + '분 전';
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + '시간 전';
    return Math.floor(diff / 86400000) + '일 전';
  }
  function onlineCount() { return S.onlineIds.size; }
  function leadAssistant() {
    if (!S.room || !S.room.teamLeadId) return null;
    return S.assistants.find((a) => a.id === S.room.teamLeadId) || null;
  }
  function inviteUrl() {
    if (!S.room || !S.room.inviteCode) return '';
    return location.origin + '/?room=' + encodeURIComponent(S.room.id) + '&invite=' + encodeURIComponent(S.room.inviteCode);
  }

  function applyState(data, opts) {
    if (data.room) {
      const prevInvite = S.room && S.room.inviteCode;
      const next = Object.assign({}, S.room || {}, data.room);
      if (!next.inviteCode && prevInvite) next.inviteCode = prevInvite;
      S.room = next;
    }
    if (data.me) S.me = data.me;
    if (Array.isArray(data.members)) S.members = data.members;
    if (Array.isArray(data.assistants)) S.assistants = data.assistants;
    if (Array.isArray(data.externalBots)) S.externalBots = data.externalBots;
    if (Array.isArray(data.messages)) {
      if (opts && opts.replaceMessages) S.messages = data.messages;
      else if (!S.messages.length) S.messages = data.messages;
    }
    if (S.room) renderAllRoom();
  }
  function mergeRoomUpdate(roomUpdate) {
    const prevInvite = S.room && S.room.inviteCode;
    S.room = Object.assign({}, S.room || {}, roomUpdate);
    if (!S.room.inviteCode && prevInvite) S.room.inviteCode = prevInvite;
  }

  function enterRoomView() {
    showView('room');
    renderAllRoom();
    if (S.room) {
      if (S.isOwner && S.token.startsWith('o_')) {
        history.replaceState(null, '', '/?room=' + encodeURIComponent(S.room.id) + '&k=' + encodeURIComponent(S.token));
      } else {
        history.replaceState(null, '', '/?room=' + encodeURIComponent(S.room.id));
      }
      document.title = S.room.title + ' · 비서톡';
      connectWS();
      requestAnimationFrame(() => scrollToBottom(true));
    }
  }
  function renderAllRoom() {
    renderHeader();
    renderGuide();
    renderAssistants();
    renderMessages();
    renderSidebar();
    updateLeadBar();
    if (S.modal && S.modal.type === 'settings') renderSettingsModal();
  }

  function renderHeader() {
    if (!S.room) return;
    const tpl = S.room.templateInfo || { emoji: '💬', name: '' };
    $('#room-emoji').textContent = tpl.emoji;
    $('#room-title').textContent = S.room.title;
    $('#room-template-name').textContent = tpl.name;
    $('#room-online').textContent = '멤버 ' + S.members.length + '명 · 온라인 ' + onlineCount() + '명';
    document.title = S.room.title + ' · 비서톡';
  }

  function renderGuide() {
    const strip = $('#guide-strip');
    if (!strip || !S.room) return;
    const tpl = S.room.templateInfo;
    clear(strip);
    if (!tpl || !tpl.roles || !tpl.roles.length) { strip.hidden = true; return; }
    strip.append(el('span', { class: 'guide-label', text: tpl.emoji + ' ' + tpl.name + ' 역할 예시' }));
    for (const role of tpl.roles) {
      strip.append(el('button', {
        class: 'guide-chip', type: 'button', title: role + ' 역할로 AI 초대하기',
        onClick: () => openAiModal(role),
      }, role));
    }
    strip.append(el('span', { class: 'guide-tip', text: '역할을 누르면 그 역할로 AI를 불러와요' }));
    strip.hidden = false;
  }

  function renderAssistants() {
    const strip = $('#assistant-strip');
    if (!strip) return;
    clear(strip);
    if (!S.assistants.length) { strip.hidden = true; return; }
    for (const a of S.assistants) {
      strip.append(el('button', {
        class: 'assistant-chip', type: 'button', title: '@' + a.name + ' 부르기', 'data-assistant': a.name,
        onClick: () => insertMention(a.name),
      },
        el('span', { class: 'chip-avatar provider-' + providerClass(a.provider) }, providerGlyph(a.provider)),
        el('span', { text: a.name }),
        a.isTeamLead ? el('span', { class: 'chip-crown' }, '👑') : null
      ));
    }
    strip.hidden = false;
  }

  function updateLeadBar() {
    const bar = $('#lead-bar');
    if (!bar) return;
    const lead = leadAssistant();
    const show = !!(lead && lead.connected);
    bar.hidden = !show;
    const note = bar.querySelector('.lead-bar-note');
    if (note && lead) note.textContent = '👑 ' + lead.name + ' 팀장이 다른 비서들 의견을 모아 결론을 써요';
  }

  /* ── 메시지 렌더 ─────────────────────────────────────────────────── */
  function nearBottom() {
    const box = $('#messages');
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  }
  function scrollToBottom(force) {
    const box = $('#messages');
    if (!box) return;
    if (force || nearBottom()) box.scrollTop = box.scrollHeight;
  }
  function emptyState() {
    return el('div', { class: 'empty-state' },
      el('div', { class: 'empty-emoji', 'aria-hidden': 'true' }, '💬'),
      el('h3', { text: '아직 대화가 없어요' }),
      el('p', { text: '첫 마디를 남기거나, [🤖 AI 초대]로\nAI 비서를 불러와 보세요.' })
    );
  }
  function renderMessage(m) {
    const meta = m.meta || {};
    if (m.authorType === 'system') {
      const warn = meta.kind === 'ai_error';
      return el('div', { class: 'msg-row system', 'data-msg-id': m.id },
        el('div', { class: 'sys-line' + (warn ? ' sys-warn' : ''), text: m.body })
      );
    }
    if (m.authorType === 'human') {
      const mine = S.me && m.authorId === S.me.id;
      return el('div', { class: 'msg-row human', 'data-msg-id': m.id },
        el('div', { class: 'msg-col' },
          el('div', { class: 'bubble bubble-human' },
            el('div', { class: 'bubble-head' }, el('span', { class: 'ai-name', text: m.authorName + (mine ? ' (나)' : '') })),
            el('div', { class: 'bubble-body', text: m.body }),
            el('div', { class: 'msg-time', text: fmtTime(m.createdAt) })
          )
        )
      );
    }
    // AI 메시지
    const isConclusion = meta.kind === 'conclusion';
    const isExternal = !!meta.external;
    const provider = meta.provider || 'manual';
    const pc = isExternal ? 'external' : providerClass(provider);
    const extMeta = isExternal ? extPreset(meta.preset) : null;
    const head = el('div', { class: 'bubble-head' },
      el('span', { class: 'ai-name', text: m.authorName }),
      isConclusion ? el('span', { class: 'badge badge-lead', text: '👑 팀장 정리' }) : null,
      meta.kind === 'round' ? el('span', { class: 'badge badge-round', text: '의견' }) : null,
      meta.relay ? el('span', { class: 'badge badge-manual', text: '복붙 중계' }) : null,
      isExternal ? el('span', { class: 'badge badge-external', text: extMeta.emoji + ' ' + extMeta.name + ' · 외부' })
        : ((!meta.relay || provider !== 'manual') ? el('span', { class: 'badge badge-' + pc, text: providerShort(provider) }) : null)
    );
    return el('div', { class: 'msg-row ai', 'data-msg-id': m.id },
      el('div', { class: 'avatar provider-' + pc + (isConclusion ? ' lead' : ''), 'aria-hidden': 'true' }, isConclusion ? '👑' : (isExternal ? extMeta.emoji : providerGlyph(provider))),
      el('div', { class: 'msg-col' },
        el('div', { class: 'bubble bubble-ai' + (isConclusion ? ' bubble-conclusion' : '') },
          head,
          el('div', { class: 'bubble-body', text: m.body }),
          el('div', { class: 'msg-time', text: fmtTime(m.createdAt) })
        )
      )
    );
  }
  function renderMessages() {
    const box = $('#messages');
    if (!box) return;
    const stick = nearBottom();
    clear(box);
    if (!S.messages.length && !S.pending.size) {
      box.append(emptyState());
      return;
    }
    for (const m of S.messages) box.append(renderMessage(m));
    for (const [id, name] of S.pending) {
      box.append(el('div', { class: 'msg-row ai thinking-row', 'data-thinking': id },
        el('div', { class: 'avatar', 'aria-hidden': 'true' }, '✦'),
        el('div', { class: 'msg-col' },
          el('div', { class: 'bubble bubble-ai bubble-thinking' },
            el('div', { class: 'bubble-head' }, el('span', { class: 'ai-name', text: name }), el('span', { class: 'thinking-text', text: name + '가 생각 중…' })),
            el('div', { class: 'dots', 'aria-hidden': 'true' }, el('span', { class: 'dot' }), el('span', { class: 'dot' }), el('span', { class: 'dot' }))
          )
        )
      ));
    }
    if (stick) scrollToBottom(true);
  }
  function addMessage(msg) {
    if (!msg) return;
    if (S.messages.some((m) => m.id === msg.id)) return;
    const stick = nearBottom();
    S.messages.push(msg);
    renderMessages();
    if (stick) scrollToBottom(true);
  }

  /* ── 사이드바 ────────────────────────────────────────────────────── */
  function memberRow(m) {
    const online = (m.online !== undefined ? m.online : S.onlineIds.has(m.id));
    return el('div', { class: 'side-member', 'data-member': m.id },
      el('span', { class: 'presence-dot' + (online ? ' online' : ''), title: online ? '온라인' : '오프라인' }),
      el('span', { class: 'side-m-name', text: m.name }),
      el('span', { class: 'side-m-badges' },
        m.role === 'owner' ? el('span', { class: 'badge badge-owner', text: '방장' }) : null,
        S.me && m.id === S.me.id ? el('span', { class: 'badge badge-me', text: '나' }) : null
      )
    );
  }
  function assistantStatusText(a) {
    if (!a.connected) return '복붙 중계 · 키 없이';
    return a.providerLabel + ' · 🔒 연결됨 ' + a.keyHint;
  }
  function extStatusText(b) {
    const perm = b.permission === 'read_write' ? '읽고 쓰기' : '읽기만';
    const seen = b.lastSeenAt ? '최근 확인 ' + fmtAgo(b.lastSeenAt) : '아직 확인 전';
    return (b.role ? b.role + ' · ' : '') + perm + ' · ' + seen;
  }
  function sideExternalBotRow(b) {
    const meta = extPreset(b.preset);
    const actions = [];
    if (S.isOwner) {
      actions.push(el('button', {
        class: 'mini-btn' + (b.enabled ? '' : ' active'), type: 'button',
        title: b.enabled ? '잠시 끄기' : '다시 켜기', 'aria-label': b.name + (b.enabled ? ' 잠시 끄기' : ' 다시 켜기'),
        onClick: () => toggleExternalBot(b),
      }, b.enabled ? '⏸' : '▶'));
      actions.push(el('button', {
        class: 'mini-btn', type: 'button', title: '연결 해제', 'aria-label': b.name + ' 연결 해제',
        onClick: () => confirmRemoveExternalBot(b),
      }, '✕'));
    }
    return el('div', { class: 'side-assistant side-ext-bot' + (b.enabled ? '' : ' paused'), 'data-ext-bot-id': b.id, 'data-preset': b.preset },
      el('span', { class: 'chip-avatar provider-external', 'aria-hidden': 'true' }, meta.emoji),
      el('div', { class: 'side-a-info' },
        el('div', { class: 'side-a-name' },
          el('span', { text: b.name }),
          el('span', { class: 'badge badge-external', text: meta.emoji + ' ' + meta.name + ' · 외부' }),
          b.enabled ? null : el('span', { class: 'badge badge-paused', text: '일시정지' })
        ),
        el('div', { class: 'side-a-sub ext-sub', text: extStatusText(b) })
      ),
      actions.length ? el('div', { class: 'side-a-actions' }, actions) : null
    );
  }
  function updateExternalBotLocal(bot) {
    if (!bot) return;
    const i = S.externalBots.findIndex((x) => x.id === bot.id);
    if (i >= 0) S.externalBots[i] = bot; else S.externalBots.push(bot);
    renderSidebar();
  }
  async function toggleExternalBot(b) {
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(b.id), { method: 'PATCH', body: { enabled: !b.enabled } });
      updateExternalBotLocal(res.bot);
      toast(res.bot.enabled ? b.name + '을(를) 다시 켰어요.' : b.name + '을(를) 잠시 껐어요.');
    } catch (e) { toast(e.message || '바꾸지 못했어요.'); }
  }
  function confirmRemoveExternalBot(b) {
    openConfirm({
      title: b.name + ' 연결을 해제할까요?',
      text: '이 비서의 방 열쇠는 바로 쓸 수 없게 되고 되돌릴 수 없어요.',
      confirmLabel: '연결 해제',
      onConfirm: async () => {
        await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(b.id), { method: 'DELETE' });
        await refreshState();
        toast(b.name + ' 연결을 해제했어요.');
      },
    });
  }
  function sideAssistantRow(a) {
    const info = el('div', { class: 'side-a-info' },
      el('div', { class: 'side-a-name' }, el('span', { text: a.name }), a.isTeamLead ? el('span', { class: 'badge badge-lead', text: '👑 팀장' }) : null),
      el('div', { class: 'side-a-sub', text: (a.roleDesc ? a.roleDesc + ' · ' : '') + assistantStatusText(a) })
    );
    const actions = [];
    if (S.isOwner) {
      if (a.connected) {
        actions.push(el('button', {
          class: 'mini-btn' + (a.isTeamLead ? ' active' : ''), type: 'button',
          title: a.isTeamLead ? '팀장 해제' : '👑 팀장으로 지정', 'aria-label': a.isTeamLead ? '팀장 해제' : '팀장으로 지정',
          onClick: () => toggleTeamLead(a),
        }, '👑'));
      }
      actions.push(el('button', {
        class: 'mini-btn', type: 'button', title: 'AI 비서 빼기', 'aria-label': a.name + ' 빼기',
        onClick: () => confirmRemoveAssistant(a),
      }, '✕'));
    }
    return el('div', { class: 'side-assistant', 'data-assistant-id': a.id },
      el('span', { class: 'chip-avatar provider-' + providerClass(a.provider), 'aria-hidden': 'true' }, providerGlyph(a.provider)),
      info,
      actions.length ? el('div', { class: 'side-a-actions' }, actions) : null
    );
  }
  function inviteCard() {
    const url = inviteUrl();
    return el('div', { class: 'side-card', id: 'invite-card' },
      el('div', { class: 'side-head' }, el('h2', { text: '초대 링크' })),
      el('div', { class: 'invite-box' },
        el('input', { class: 'invite-input', id: 'invite-url-input', type: 'text', readonly: true, value: url, 'aria-label': '초대 링크' }),
        el('button', {
          class: 'btn btn-soft btn-xs', id: 'btn-copy-invite', type: 'button',
          onClick: async () => {
            const ok = await copyText(inviteUrl());
            toast(ok ? '초대 링크를 복사했어요.' : '복사하지 못했어요. 링크를 길게 눌러 복사해 주세요.');
          },
        }, '복사')
      ),
      el('div', { class: 'invite-actions' },
        el('span', { class: 'invite-note', text: '받은 친구도 이름만 쓰면 들어와요.' }),
        el('button', { class: 'text-btn', id: 'btn-reissue-side', type: 'button', onClick: confirmReissueInvite }, '재발급')
      )
    );
  }
  function renderSidebar() {
    const sb = $('#sidebar');
    if (!sb || !S.room) return;
    clear(sb);
    const aiList = el('div', { id: 'side-assistant-list' });
    const extBots = S.externalBots || [];
    if (!S.assistants.length && !extBots.length) {
      aiList.append(el('p', { class: 'side-empty', text: '아직 AI 비서가 없어요.\n[+ 초대]로 제미나이·챗GPT·클로드를 불러와 보세요.' }));
    } else {
      for (const a of S.assistants) aiList.append(sideAssistantRow(a));
      for (const b of extBots) aiList.append(sideExternalBotRow(b));
    }
    sb.append(el('div', { class: 'side-card' },
      el('div', { class: 'side-head' }, el('h2', { text: 'AI 비서' }), el('button', { class: 'btn btn-soft btn-xs', id: 'side-invite-btn', type: 'button', onClick: () => openAiModal('') }, '+ 초대')),
      aiList
    ));
    const memList = el('div', { id: 'side-member-list' });
    for (const m of S.members) memList.append(memberRow(m));
    sb.append(el('div', { class: 'side-card' },
      el('div', { class: 'side-head' }, el('h2', { text: '멤버' }), el('span', { class: 'side-count', text: S.members.length + '명 · 온라인 ' + onlineCount() + '명' })),
      memList
    ));
    if (S.isOwner && S.room.inviteCode) sb.append(inviteCard());
    const tpl = S.room.templateInfo || { emoji: '💬', name: '' };
    sb.append(el('div', { class: 'side-card' },
      el('div', { class: 'side-head' }, el('h2', { text: '방 정보' })),
      el('p', { class: 'side-foot-note', text: tpl.emoji + ' ' + tpl.name + ' · 대화 보관 ' + S.room.expiresDays + '일\n기간이 지난 메시지는 자동으로 지워져요.' })
    ));
  }

  /* ── 입력/전송 ───────────────────────────────────────────────────── */
  function insertMention(name) {
    const input = $('#composer-input');
    if (!input) return;
    const cur = input.value;
    const needsSpace = cur && !/\s$/.test(cur);
    input.value = cur + (needsSpace ? ' ' : '') + '@' + name + ' ';
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { /* ignore */ }
    autoGrow();
  }
  function autoGrow() {
    const input = $('#composer-input');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 132) + 'px';
  }
  function showComposerAlert(msg) {
    const box = $('#composer-alert');
    if (!box) return;
    clear(box);
    if (!msg) { box.hidden = true; return; }
    box.append(el('span', { 'aria-hidden': 'true' }, '⚠️'), el('span', { text: msg }));
    box.hidden = false;
  }
  async function sendMessage() {
    const input = $('#composer-input');
    const raw = input.value;
    const text = raw.trim();
    if (!text) return;
    showComposerAlert('');
    if (text.length > 4000) { showComposerAlert('메시지가 너무 길어요. 4000자 안으로 적어 주세요.'); return; }
    const btn = $('#btn-send');
    btn.disabled = true;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/messages', { method: 'POST', body: { body: text } });
      input.value = '';
      autoGrow();
      addMessage(res.message);
    } catch (e) {
      if (e.code === 'sensitive_blocked') showComposerAlert(e.message);
      else toast(e.message || '보내지 못했어요.');
    } finally {
      btn.disabled = false;
    }
  }
  async function orchestrate() {
    const input = $('#composer-input');
    const prompt = input.value.trim();
    const btn = $('#btn-orchestrate');
    btn.disabled = true;
    try {
      await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/orchestrate', { method: 'POST', body: { prompt } });
      input.value = '';
      autoGrow();
      toast('🧭 팀장 AI가 정리를 시작했어요.');
    } catch (e) {
      toast(e.message || '정리를 시작하지 못했어요.');
    } finally {
      setTimeout(() => { btn.disabled = false; }, 1500);
    }
  }

  /* ── 팀장 · 비서 관리 ────────────────────────────────────────────── */
  async function toggleTeamLead(a) {
    try {
      const assistantId = a.isTeamLead ? null : a.id;
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/team-lead', { method: 'POST', body: { assistantId } });
      applyState(res);
      toast(assistantId ? a.name + '을(를) 👑 팀장으로 정했어요.' : '팀장을 해제했어요.');
    } catch (e) { toast(e.message || '팀장을 바꾸지 못했어요.'); }
  }
  function confirmRemoveAssistant(a) {
    openConfirm({
      title: a.name + '을(를) 뺄까요?',
      text: '이 비서의 저장된 API 키도 함께 지워지고 되돌릴 수 없어요.',
      confirmLabel: '빼기',
      onConfirm: async () => {
        await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/assistants/' + encodeURIComponent(a.id), { method: 'DELETE' });
        await refreshState();
        toast(a.name + '을(를) 뺐어요.');
      },
    });
  }
  async function refreshState() {
    if (!S.room || !S.token) return;
    try {
      const data = await api('/api/rooms/' + encodeURIComponent(S.room.id));
      S.isOwner = data.me && data.me.role === 'owner';
      applyState(data);
    } catch (e) { /* ignore */ }
  }
  async function reissueInvite() {
    const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/invite/reissue', { method: 'POST' });
    S.room.inviteCode = res.inviteCode;
    renderAllRoom();
    toast('새 초대 링크를 만들었어요. 예전 링크는 이제 쓸 수 없어요.');
  }
  function confirmReissueInvite() {
    openConfirm({
      title: '초대 링크를 다시 만들까요?',
      text: '지금 쓰고 있는 링크는 바로 쓸 수 없게 돼요. 이미 들어온 사람은 그대로 남아 있어요.',
      confirmLabel: '다시 만들기',
      onConfirm: reissueInvite,
    });
  }

  /* ── 모달 공통 ───────────────────────────────────────────────────── */
  function closeModal() {
    const root = $('#modal-root');
    if (root) { root.hidden = true; clear(root); }
    S.modal = null; S.confirm = null;
  }
  function openConfirm(opts) {
    S.confirm = opts;
    const root = $('#modal-root');
    root.hidden = false;
    clear(root);
    const confirmBtn = el('button', { class: 'btn btn-danger', type: 'button', text: opts.confirmLabel || '확인' });
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      try {
        await opts.onConfirm();
        if (S.confirm === opts) closeModal();
      } catch (e) {
        toast(e.message || '실패했어요.');
        confirmBtn.disabled = false;
      }
    });
    root.append(el('div', { class: 'modal modal-sm', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title },
      el('div', { class: 'modal-head' },
        el('div', {}, el('h2', { class: 'modal-title', text: opts.title }), opts.text ? el('p', { class: 'modal-sub', text: opts.text }) : null),
        el('button', { class: 'modal-close', type: 'button', 'aria-label': '닫기', onClick: closeModal }, '✕')
      ),
      el('div', { class: 'modal-body' },
        el('div', { class: 'confirm-actions' },
          el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-confirm-cancel', onClick: closeModal }, '취소'),
          confirmBtn
        )
      )
    ));
  }
  function modalShell(title, sub, buildBody, opts) {
    const root = $('#modal-root');
    root.hidden = false;
    clear(root);
    const modal = el('div', { class: 'modal' + (opts && opts.wide ? ' modal-wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('div', { class: 'modal-head' },
        el('div', {}, el('h2', { class: 'modal-title', text: title }), sub ? el('p', { class: 'modal-sub', text: sub }) : null),
        el('button', { class: 'modal-close', type: 'button', 'aria-label': '닫기', onClick: closeModal }, '✕')
      ),
      buildBody()
    );
    root.append(modal);
    return modal;
  }
  function closeOnBackdrop() {
    const root = $('#modal-root');
    if (!root) return;
    root.addEventListener('click', (ev) => {
      if (ev.target === root && !S.closedByOwner) closeModal();
    });
  }

  /* ── AI 초대 모달 (2탭: 자동 응답 연결 / 복사해서 대화 옮기기) ────── */
  function defaultNameFor(provider) {
    const p = S.providers.find((x) => x.id === provider);
    return p ? p.defaultName : '';
  }
  function buildRelayPrompt(aiName, question) {
    const recent = S.messages.filter((m) => m.authorType === 'human' || m.authorType === 'ai').slice(-20);
    const tpl = S.room && S.room.templateInfo;
    const lines = [];
    lines.push("너는 '" + aiName + "'이야. 아래는 '비서톡' 채팅방의 최근 대화야. 이 대화의 흐름을 이어서 답해 줘.");
    if (S.room) lines.push('[방] ' + S.room.title + (tpl ? ' (' + tpl.name + ')' : ''));
    lines.push('--- 최근 대화 ---');
    if (!recent.length) lines.push('(아직 대화가 없어요)');
    for (const m of recent) lines.push(m.authorName + ': ' + m.body);
    lines.push('---');
    lines.push('요청: ' + (question ? question : '위 대화를 이어서 도와줘.'));
    lines.push('답변은 채팅에 그대로 붙여넣을 수 있는 일반 텍스트로만 써 줘.');
    return lines.join('\n');
  }
  function openAiModal(presetRole) {
    S.modal = { type: 'ai' };
    const tpl = S.room.templateInfo;
    const defaultRoleHint = presetRole || (tpl.roles && tpl.roles[0]) || '무엇이든 도와주기';

    /* 탭 1: 자동 응답 연결 (내 API 키) */
    const provider = { value: 'gemini' };
    const nameInput = el('input', { class: 'input', id: 'ai-name', type: 'text', maxlength: '20', autocomplete: 'off', placeholder: '예: ' + defaultNameFor('gemini') });
    const roleInput = el('input', { class: 'input', id: 'ai-role', type: 'text', maxlength: '100', autocomplete: 'off', value: presetRole || '', placeholder: '예: ' + defaultRoleHint });
    const keyInput = el('input', { class: 'input', id: 'ai-key', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'API 키를 붙여넣으세요' });
    const errBox = el('p', { class: 'form-error', id: 'ai-modal-error', hidden: true });
    const connectBtn = el('button', { class: 'btn btn-primary btn-xl', id: 'btn-ai-connect', type: 'button' }, '연결하기');
    const providerCards = [];
    const providerGrid = el('div', { class: 'provider-grid', role: 'radiogroup', 'aria-label': 'AI 공급자' });
    const providerMeta = [
      { id: 'gemini', emoji: '💎', name: 'Gemini', sub: '무료 키 가능' },
      { id: 'openai', emoji: '🟢', name: 'ChatGPT', sub: 'OpenAI' },
      { id: 'claude', emoji: '🟠', name: 'Claude', sub: 'Anthropic' },
    ];
    /* 공급자별 공식 API 키 발급 바로가기 (선택한 공급자에 맞춰 바뀜) */
    const keyGuides = {
      gemini: {
        href: 'https://aistudio.google.com/apikey',
        label: '구글 AI 스튜디오에서 무료 키 발급 ↗',
        note: '무료 키는 만 18세 이상만 발급받을 수 있고, 입력한 내용이 Google 서비스 개선(학습)에 활용될 수 있어요.',
      },
      openai: { href: 'https://platform.openai.com/api-keys', label: 'OpenAI API 키 발급 페이지 열기 ↗', note: '' },
      claude: { href: 'https://console.anthropic.com/settings/keys', label: 'Anthropic API 키 발급 페이지 열기 ↗', note: '' },
    };
    const keyGuideLink = el('a', {
      class: 'key-guide-link', id: 'ai-key-guide', href: keyGuides.gemini.href,
      target: '_blank', rel: 'noopener noreferrer',
    }, keyGuides.gemini.label);
    const keyGuideNote = el('p', { class: 'key-guide-note', id: 'ai-key-guide-note' }, keyGuides.gemini.note);
    const keyGuide = el('div', { class: 'key-guide', id: 'ai-key-guide-box' },
      el('span', { class: 'key-guide-kicker', text: '키가 없으신가요?' }),
      keyGuideLink,
      keyGuideNote
    );
    function selectProvider(id) {
      const prevDefault = defaultNameFor(provider.value);
      provider.value = id;
      providerCards.forEach((c) => c.classList.toggle('selected', c.getAttribute('data-provider') === id));
      const def = defaultNameFor(id);
      if (!nameInput.value.trim() || nameInput.value.trim() === prevDefault) nameInput.value = '';
      nameInput.placeholder = '예: ' + def;
      const pInfo = S.providers.find((x) => x.id === id);
      keyInput.placeholder = 'API 키를 붙여넣으세요' + (pInfo && pInfo.keyPlaceholder ? ' (' + pInfo.keyPlaceholder + ')' : '');
      const guide = keyGuides[id] || keyGuides.gemini;
      keyGuideLink.href = guide.href;
      keyGuideLink.textContent = guide.label;
      keyGuideNote.textContent = guide.note || '';
      keyGuideNote.hidden = !guide.note;
    }
    for (const pm of providerMeta) {
      const card = el('button', {
        class: 'provider-card' + (pm.id === provider.value ? ' selected' : ''), type: 'button', role: 'radio',
        'data-provider': pm.id, 'aria-checked': pm.id === provider.value ? 'true' : 'false',
        onClick: () => selectProvider(pm.id),
      },
        el('span', { class: 'provider-emoji', 'aria-hidden': 'true' }, pm.emoji),
        el('span', { class: 'provider-name', text: pm.name }),
        el('span', { class: 'provider-sub', text: pm.sub })
      );
      providerCards.push(card);
      providerGrid.append(card);
    }
    connectBtn.addEventListener('click', async () => {
      errBox.hidden = true;
      const prov = provider.value;
      const name = nameInput.value.trim() || defaultNameFor(prov);
      const roleDesc = roleInput.value.trim();
      const apiKey = keyInput.value.trim();
      if (!apiKey) {
        errBox.textContent = 'API 키를 붙여넣어 주세요. 키가 없다면 위의 발급 링크를 눌러 받아 보세요.';
        errBox.hidden = false;
        keyInput.focus();
        return;
      }
      connectBtn.disabled = true;
      connectBtn.textContent = '연결하는 중…';
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/assistants', { method: 'POST', body: { provider: prov, name, roleDesc, apiKey } });
        keyInput.value = '';
        closeModal();
        await refreshState();
        toast(res.assistant.name + '을(를) 방에 불러왔어요. @' + res.assistant.name + ' 으로 불러 보세요.');
      } catch (e) {
        errBox.textContent = e.message || '연결하지 못했어요.';
        errBox.hidden = false;
        connectBtn.disabled = false;
        connectBtn.textContent = '연결하기';
      }
    });
    const panel1 = el('div', { class: 'tab-panel', id: 'panel-ai-key' },
      el('div', { class: 'field' },
        el('span', { class: 'field-label' }, '공급자 선택'),
        providerGrid
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ai-name' }, 'AI 표시 이름'),
        nameInput
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ai-role' }, '역할 설명 ', el('span', { class: 'optional' }, '(선택)')),
        roleInput,
        el('p', { class: 'field-hint', text: '예: ' + (tpl.roles || []).join(' · ') })
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ai-key' }, 'API 키'),
        keyGuide,
        keyInput,
        el('div', { class: 'key-note' }, '🔒 키는 서버에서 암호화(AES-256-GCM)해 저장하고, 화면·응답에 다시 보여주지 않아요.')
      ),
      errBox,
      el('div', { class: 'modal-actions' }, connectBtn)
    );

    /* 탭 2: 복사해서 대화 옮기기 (키 없이) */
    const relayNameInput = el('input', { class: 'input', id: 'relay-name', type: 'text', maxlength: '20', value: '챗GPT', autocomplete: 'off', placeholder: '예: 챗GPT' });
    const presetRow = el('div', { class: 'preset-row' });
    for (const nm of ['챗GPT', '제미나이', '클로드']) {
      const chip = el('button', { class: 'preset-chip' + (nm === '챗GPT' ? ' selected' : ''), type: 'button', 'data-name': nm }, nm);
      chip.addEventListener('click', () => {
        relayNameInput.value = nm;
        presetRow.querySelectorAll('.preset-chip').forEach((c) => c.classList.toggle('selected', c === chip));
      });
      presetRow.append(chip);
    }
    relayNameInput.addEventListener('input', () => {
      presetRow.querySelectorAll('.preset-chip').forEach((c) => c.classList.toggle('selected', c.getAttribute('data-name') === relayNameInput.value.trim()));
    });
    const relayQInput = el('input', { class: 'input', id: 'relay-question', type: 'text', maxlength: '300', autocomplete: 'off', placeholder: '예: 이 대화 이어서 일정 짜 줘' });
    const copyStatus = el('p', { class: 'field-hint', id: 'relay-copy-status', text: '버튼을 누르면 최근 대화 + 요청이 클립보드에 복사돼요.' });
    const relayAnswer = el('textarea', { class: 'input', id: 'relay-answer', rows: '5', maxlength: '4000', placeholder: 'AI가 답한 내용을 여기에 붙여넣으세요' });
    const relayErr = el('p', { class: 'form-error', id: 'relay-error', hidden: true });
    const postBtn = el('button', { class: 'btn btn-primary btn-xl', id: 'btn-relay-post', type: 'button' }, '방에 올리기');
    const step2 = el('div', { class: 'step-box', id: 'relay-step2', hidden: true },
      el('div', { class: 'step-box-title' }, el('span', { class: 'step-num' }, '2'), '답을 방에 올리기'),
      relayAnswer,
      relayErr,
      el('div', { class: 'modal-actions' }, postBtn)
    );
    const copyBtn = el('button', { class: 'btn btn-soft', id: 'btn-relay-copy', type: 'button' }, '📋 대화 복사');
    copyBtn.addEventListener('click', async () => {
      const aiName = relayNameInput.value.trim() || '챗GPT';
      const ok = await copyText(buildRelayPrompt(aiName, relayQInput.value.trim()));
      if (ok) {
        copyStatus.textContent = '복사됐어요! 쓰시는 AI에 붙여넣고, 답을 아래에 붙여넣어 주세요.';
        step2.hidden = false;
        relayErr.hidden = true;
        try { relayAnswer.focus(); } catch (e) { /* ignore */ }
      } else {
        copyStatus.textContent = '복사하지 못했어요. 브라우저에서 클립보드 권한을 허용해 주세요.';
      }
    });
    postBtn.addEventListener('click', async () => {
      relayErr.hidden = true;
      const aiName = relayNameInput.value.trim();
      const answer = relayAnswer.value.trim();
      if (!aiName) { relayErr.textContent = 'AI 이름을 적어 주세요. (예: 챗GPT)'; relayErr.hidden = false; return; }
      if (!answer) { relayErr.textContent = 'AI가 답한 내용을 붙여넣어 주세요.'; relayErr.hidden = false; relayAnswer.focus(); return; }
      postBtn.disabled = true; postBtn.textContent = '올리는 중…';
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/relay', { method: 'POST', body: { assistantName: aiName, body: answer } });
        relayAnswer.value = '';
        closeModal();
        addMessage(res.message);
        toast(aiName + '의 답을 방에 올렸어요.');
      } catch (e) {
        relayErr.textContent = e.message || '올리지 못했어요.';
        relayErr.hidden = false;
        postBtn.disabled = false; postBtn.textContent = '방에 올리기';
      }
    });
    const panel2 = el('div', { class: 'tab-panel', id: 'panel-ai-relay', hidden: true },
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'relay-name' }, 'AI 이름'),
        presetRow,
        relayNameInput
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'relay-question' }, 'AI에게 물어볼 내용 ', el('span', { class: 'optional' }, '(선택)')),
        relayQInput
      ),
      el('div', { class: 'step-box' },
        el('div', { class: 'step-box-title' }, el('span', { class: 'step-num' }, '1'), '대화 복사하기'),
        el('div', { class: 'modal-actions', style: 'margin-top:0' }, copyBtn),
        copyStatus
      ),
      step2,
      el('div', { class: 'key-note', style: 'margin-top:12px' }, '💡 API 키가 없어도 괜찮아요. 평소 쓰는 AI(챗GPT·제미나이·클로드)에 대화를 붙여넣고, 받은 답을 여기에 옮겨 주세요.')
    );

    /* 탭 2: 외부 비서 초대 (피클·뮤즈·클로드·기타) */
    const extSel = { preset: 'pickle', permission: 'read_write' };
    const extNameInput = el('input', { class: 'input', id: 'ext-name', type: 'text', maxlength: '20', autocomplete: 'off', placeholder: '예: 피클', value: '피클' });
    const extRoleInput = el('input', { class: 'input', id: 'ext-role', type: 'text', maxlength: '100', autocomplete: 'off', placeholder: '예: 여행 일정 정리 (선택)' });
    const extErr = el('p', { class: 'form-error', id: 'ext-error', hidden: true });
    const extCreateBtn = el('button', { class: 'btn btn-primary btn-xl', id: 'btn-ext-create', type: 'button' }, '연결 문구 만들기');
    const extPresetGrid = el('div', { class: 'provider-grid ext-preset-grid', role: 'radiogroup', 'aria-label': '외부 비서 고르기' });
    const extPresetCards = [];
    const extPermRow = el('div', { class: 'ext-perm-row', role: 'radiogroup', 'aria-label': '권한' });
    const extPermBtns = [];
    const extResultCard = el('div', { class: 'ext-result-card', id: 'ext-result', hidden: true });
    function selectExtPermission(id) {
      extSel.permission = id;
      extPermBtns.forEach((b) => {
        const on = b.getAttribute('data-perm') === id;
        b.classList.toggle('selected', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    for (const pm of [
      { id: 'read_write', label: '읽고 쓰기', hint: '방 대화를 읽고 답도 남겨요' },
      { id: 'read', label: '읽기만', hint: '방 대화만 읽어요' },
    ]) {
      const btn = el('button', {
        class: 'perm-btn' + (pm.id === extSel.permission ? ' selected' : ''), type: 'button', role: 'radio',
        'data-perm': pm.id, 'aria-checked': pm.id === extSel.permission ? 'true' : 'false', onClick: () => selectExtPermission(pm.id),
      }, el('span', { class: 'perm-title', text: pm.label }), el('span', { class: 'perm-sub', text: pm.hint }));
      extPermBtns.push(btn);
      extPermRow.append(btn);
    }
    function selectExtPreset(id) {
      const prevDefault = extPreset(extSel.preset).defaultName;
      extSel.preset = id;
      extPresetCards.forEach((c) => {
        const on = c.getAttribute('data-ext-preset') === id;
        c.classList.toggle('selected', on);
        c.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      const def = extPreset(id).defaultName;
      if (!extNameInput.value.trim() || extNameInput.value.trim() === prevDefault) extNameInput.value = def;
      extNameInput.placeholder = '예: ' + def;
    }
    for (const p of EXT_PRESETS) {
      const card = el('button', {
        class: 'provider-card' + (p.id === extSel.preset ? ' selected' : ''), type: 'button', role: 'radio',
        'data-ext-preset': p.id, 'aria-checked': p.id === extSel.preset ? 'true' : 'false', onClick: () => selectExtPreset(p.id),
      },
        el('span', { class: 'provider-emoji', 'aria-hidden': 'true' }, p.emoji),
        el('span', { class: 'provider-name', text: p.name }),
        el('span', { class: 'provider-sub', text: p.sub })
      );
      extPresetCards.push(card);
      extPresetGrid.append(card);
    }
    async function createExternalBot() {
      extErr.hidden = true;
      const name = extNameInput.value.trim() || extPreset(extSel.preset).defaultName;
      const role = extRoleInput.value.trim();
      extCreateBtn.disabled = true;
      extCreateBtn.textContent = '만드는 중…';
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots', {
          method: 'POST', body: { name, preset: extSel.preset, role, permission: extSel.permission },
        });
        clear(extResultCard);
        appendKids(extResultCard, [
          el('div', { class: 'ext-result-title', text: '✅ ' + res.bot.name + ' 연결 문구를 만들었어요' }),
          el('p', { class: 'ext-warning', text: '이 문구는 방 열쇠예요. 지금만 보이니 다른 사람에게 보내지 마세요!' }),
          res.bot.preset === 'muse' ? el('p', { class: 'ext-muse-tip', id: 'ext-muse-tip', text: '✨ 뮤즈는 먼저 2~3마디 나눈 뒤 붙여 넣어 주세요.' }) : null,
          el('pre', { class: 'ext-invite-text', id: 'ext-invite-text', text: res.inviteText }),
          el('div', { class: 'ext-copy-row' },
            el('button', {
              class: 'btn btn-primary', id: 'btn-ext-copy-invite', type: 'button',
              onClick: async () => {
                const ok = await copyText(res.inviteText);
                toast(ok ? '한 줄 문구를 복사했어요. 비서 앱 대화창에 붙여 넣어 보세요.' : '복사하지 못했어요. 문구를 길게 눌러 복사해 주세요.');
              },
            }, '📋 한 줄 문구 복사')
          ),
          el('div', { class: 'ext-mcp-row' },
            el('span', { class: 'ext-mcp-label', text: '연결 주소(MCP)' }),
            el('input', { class: 'invite-input', id: 'ext-mcp-url', type: 'text', readonly: true, value: res.endpointUrl, 'aria-label': '연결 주소(MCP)' }),
            el('button', {
              class: 'btn btn-soft btn-xs', id: 'btn-ext-copy-mcp', type: 'button',
              onClick: async () => {
                const ok = await copyText(res.endpointUrl);
                toast(ok ? '연결 주소(MCP)를 복사했어요.' : '복사하지 못했어요.');
              },
            }, '복사')
          ),
          el('p', { class: 'field-hint', text: '창을 닫으면 이 문구는 다시 보이지 않아요. 필요하면 방장이 새로 만들 수 있어요.' })
        ]);
        extResultCard.hidden = false;
        extNameInput.value = extPreset(extSel.preset).defaultName;
        await refreshState();
        toast(res.bot.name + '을(를) 외부 비서로 초대했어요.');
      } catch (e) {
        extErr.textContent = e.message || '외부 비서를 만들지 못했어요.';
        extErr.hidden = false;
      } finally {
        extCreateBtn.disabled = false;
        extCreateBtn.textContent = '연결 문구 만들기';
      }
    }
    extCreateBtn.addEventListener('click', createExternalBot);
    const panelExt = el('div', { class: 'tab-panel', id: 'panel-ai-ext', hidden: true },
      S.isOwner ? [
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, '어떤 비서를 부를까요?'),
          extPresetGrid
        ),
        el('div', { class: 'field' },
          el('label', { class: 'field-label', for: 'ext-name' }, '비서 이름'),
          extNameInput
        ),
        el('div', { class: 'field' },
          el('label', { class: 'field-label', for: 'ext-role' }, '역할 설명 ', el('span', { class: 'optional' }, '(선택)')),
          extRoleInput
        ),
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, '할 수 있는 일'),
          extPermRow
        ),
        extErr,
        el('div', { class: 'modal-actions' }, extCreateBtn),
        extResultCard,
        el('div', { class: 'key-note', style: 'margin-top:12px' }, '💡 피클·뮤즈·클로드 같은 외부 AI 비서를 이 방에 연결해요. [연결 문구 만들기]를 누르면 그 비서 앱 대화창에 붙여 넣을 문구를 만들어 줘요.')
      ] : el('p', { class: 'set-desc', text: '외부 비서 초대는 방장만 만들 수 있어요.' })
    );

    const tabKeyBtn = el('button', { class: 'tab-btn active', type: 'button', id: 'tab-ai-key', role: 'tab', 'aria-selected': 'true' }, '🔑 내 API 키');
    const tabExtBtn = el('button', { class: 'tab-btn', type: 'button', id: 'tab-ai-ext', role: 'tab', 'aria-selected': 'false' }, '🔌 외부 비서 초대');
    const tabRelayBtn = el('button', { class: 'tab-btn', type: 'button', id: 'tab-ai-relay', role: 'tab', 'aria-selected': 'false' }, '📋 복붙 중계');
    function switchTab(which) {
      const map = [['key', tabKeyBtn, panel1], ['ext', tabExtBtn, panelExt], ['relay', tabRelayBtn, panel2]];
      for (const [k, btn, panel] of map) {
        const on = k === which;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
        panel.hidden = !on;
      }
    }
    tabKeyBtn.addEventListener('click', () => switchTab('key'));
    tabExtBtn.addEventListener('click', () => switchTab('ext'));
    tabRelayBtn.addEventListener('click', () => switchTab('relay'));

    modalShell('AI 비서 초대', '내 API 키로 연결하거나, 피클·뮤즈·클로드 같은 외부 비서를 불러와요', () => el('div', { class: 'modal-body' },
      el('div', { class: 'tabs tabs-3', role: 'tablist' }, tabKeyBtn, tabExtBtn, tabRelayBtn),
      panel1, panelExt, panel2
    ));
    selectProvider('gemini');
    selectExtPreset('pickle');
    setTimeout(() => { try { nameInput.focus(); } catch (e) { /* ignore */ } }, 60);
  }

  /* ── 방 설정 모달 ────────────────────────────────────────────────── */
  function openSettings() {
    S.modal = { type: 'settings', confirmDelete: false };
    renderSettingsModal();
  }
  async function deleteRoom() {
    await api('/api/rooms/' + encodeURIComponent(S.room.id), { method: 'DELETE' });
    const id = S.room.id;
    cleanupRoomLocal(id);
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    closeModal();
    goHome();
    toast('방을 없앴어요.');
  }
  function renderSettingsModal() {
    if (!S.modal || S.modal.type !== 'settings' || !S.room) return;
    const room = S.room;
    const tpl = room.templateInfo;
    const body = el('div', { class: 'modal-body' });

    /* 보관 기간 */
    const expSec = el('div', { class: 'set-section' }, el('div', { class: 'set-title' }, el('span', { text: '대화 보관 기간' })));
    if (S.isOwner) {
      const sel = el('select', { class: 'input set-expires', id: 'set-expires', 'aria-label': '대화 보관 기간' },
        [1, 7, 30, 90].map((d) => el('option', { value: String(d), selected: d === room.expiresDays }, d + '일'))
      );
      sel.addEventListener('change', async () => {
        const v = Number(sel.value);
        try {
          const res = await api('/api/rooms/' + encodeURIComponent(room.id), { method: 'PATCH', body: { expiresDays: v } });
          applyState(res);
          toast('보관 기간을 ' + v + '일로 바꿨어요.');
        } catch (e) { toast(e.message || '바꾸지 못했어요.'); sel.value = String(room.expiresDays); }
      });
      expSec.append(el('div', { class: 'set-row' },
        el('p', { class: 'set-desc', text: '기간이 지난 메시지는 자동으로 지워져요. (1일 · 7일 · 30일 · 90일)' }),
        sel
      ));
    } else {
      expSec.append(el('p', { class: 'set-desc', text: '대화 보관 ' + room.expiresDays + '일 · 기간이 지난 메시지는 자동으로 지워져요.' }));
    }
    body.append(expSec);

    /* 초대 링크 (방장) */
    if (S.isOwner && room.inviteCode) {
      const invSec = el('div', { class: 'set-section' }, el('div', { class: 'set-title' }, el('span', { text: '초대 링크' })));
      invSec.append(el('div', { class: 'invite-box' },
        el('input', { class: 'invite-input', id: 'invite-url-input', type: 'text', readonly: true, value: inviteUrl(), 'aria-label': '초대 링크' }),
        el('button', {
          class: 'btn btn-soft btn-xs', id: 'btn-copy-invite', type: 'button',
          onClick: async () => { const ok = await copyText(inviteUrl()); toast(ok ? '초대 링크를 복사했어요.' : '복사하지 못했어요.'); },
        }, '복사')
      ));
      invSec.append(el('div', { class: 'invite-actions' },
        el('span', { class: 'invite-note', text: '링크가 곧 열쇠 · 재발급하면 예전 링크는 바로 무효가 돼요.' }),
        el('button', { class: 'text-btn', id: 'btn-reissue-settings', type: 'button', onClick: confirmReissueInvite }, '재발급')
      ));
      body.append(invSec);
    }

    /* 멤버 */
    const memSec = el('div', { class: 'set-section' },
      el('div', { class: 'set-title' }, el('span', { text: '멤버' }), el('span', { class: 'side-count', text: S.members.length + '명 · 온라인 ' + onlineCount() + '명' }))
    );
    for (const m of S.members) memSec.append(memberRow(m));
    body.append(memSec);

    /* AI 비서 */
    const aiSec = el('div', { class: 'set-section' },
      el('div', { class: 'set-title' }, el('span', { text: 'AI 비서' }), el('span', { class: 'side-count', text: S.assistants.length + '명' }))
    );
    if (!S.assistants.length) aiSec.append(el('p', { class: 'set-desc', text: '아직 AI 비서가 없어요. [🤖 AI 초대]로 불러와 보세요.' }));
    for (const a of S.assistants) {
      const actions = [];
      if (S.isOwner) {
        if (a.connected) {
          actions.push(el('button', { class: 'btn btn-soft btn-xs', type: 'button', onClick: () => toggleTeamLead(a) }, a.isTeamLead ? '팀장 해제' : '👑 팀장으로'));
        }
        actions.push(el('button', { class: 'mini-btn', type: 'button', title: 'AI 비서 빼기', 'aria-label': a.name + ' 빼기', onClick: () => confirmRemoveAssistant(a) }, '✕'));
      }
      aiSec.append(el('div', { class: 'set-assistant', 'data-assistant-id': a.id },
        el('span', { class: 'chip-avatar provider-' + providerClass(a.provider), 'aria-hidden': 'true' }, providerGlyph(a.provider)),
        el('div', { class: 'side-a-info' },
          el('div', { class: 'side-a-name' }, el('span', { text: a.name }), a.isTeamLead ? el('span', { class: 'badge badge-lead', text: '👑 팀장' }) : null),
          el('div', { class: 'side-a-sub', text: (a.roleDesc ? a.roleDesc + ' · ' : '') + assistantStatusText(a) })
        ),
        actions.length ? el('div', { class: 'set-a-actions' }, actions) : null
      ));
    }
    body.append(aiSec);

    /* 위험 구역 (방장) */
    if (S.isOwner) {
      const danger = el('div', { class: 'set-section' },
        el('div', { class: 'danger-zone' },
          el('div', { class: 'danger-title', text: '방 없애기' }),
          el('p', { class: 'danger-text', text: '방·메시지·AI 비서와 암호화된 키가 모두 즉시 지워지고 되돌릴 수 없어요.' })
        )
      );
      const zone = danger.firstChild;
      if (S.modal.confirmDelete) {
        zone.append(el('div', { class: 'confirm-box' },
          el('p', { class: 'confirm-text', text: '정말 이 방을 없앨까요? 되돌릴 수 없어요.' }),
          el('div', { class: 'confirm-actions' },
            el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-delete-cancel', onClick: () => { S.modal.confirmDelete = false; renderSettingsModal(); } }, '취소'),
            el('button', { class: 'btn btn-danger', type: 'button', id: 'btn-delete-confirm', onClick: async (ev) => { ev.target.disabled = true; try { await deleteRoom(); } catch (e) { toast(e.message || '방을 없애지 못했어요.'); ev.target.disabled = false; } } }, '정말 없애기')
          )
        ));
      } else {
        zone.append(el('button', { class: 'btn btn-danger', id: 'btn-delete-room', type: 'button', onClick: () => { S.modal.confirmDelete = true; renderSettingsModal(); } }, '방 없애기'));
      }
      body.append(danger);
    }

    const modal = modalShell('방 설정', tpl.emoji + ' ' + tpl.name + ' · ' + room.title, () => body, { wide: true });
    modal.setAttribute('id', 'settings-modal');
  }

  /* ── WebSocket ───────────────────────────────────────────────────── */
  function connectWS() {
    if (!S.room || !S.token || S.left) return;
    if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = proto + '//' + location.host + '/ws?room=' + encodeURIComponent(S.room.id) + '&token=' + encodeURIComponent(S.token);
    let ws;
    try { ws = new WebSocket(url); } catch (e) { scheduleReconnect(); return; }
    S.ws = ws;
    ws.onopen = () => { S.wsAttempts = 0; };
    ws.onmessage = (ev) => {
      let d = null;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d && d.type) handleWsEvent(d);
    };
    ws.onclose = (ev) => {
      if (S.ws !== ws) return;
      S.ws = null;
      if (S.left || !S.room) return;
      if (ev && ev.code === 4002) { onRoomDeletedByOwner(); return; }
      scheduleReconnect();
    };
    ws.onerror = () => { /* onclose 가 처리 */ };
  }
  function scheduleReconnect() {
    if (S.left || !S.room || S.reconnectTimer) return;
    S.wsAttempts++;
    if (S.wsAttempts > 6) { toast('실시간 연결이 끊겼어요. 화면을 새로고침해 주세요.'); return; }
    const delay = Math.min(1200 * S.wsAttempts, 6000);
    S.reconnectTimer = setTimeout(() => { S.reconnectTimer = null; connectWS(); }, delay);
  }
  function handleWsEvent(d) {
    if (d.type === 'hello') {
      S.onlineIds = new Set(d.onlineMemberIds || []);
      onPresenceChanged();
    } else if (d.type === 'presence') {
      S.onlineIds = new Set(d.onlineMemberIds || []);
      onPresenceChanged();
    } else if (d.type === 'message') {
      addMessage(d.message);
    } else if (d.type === 'ai_status') {
      if (d.state === 'thinking') S.pending.set(d.assistantId, d.name);
      else S.pending.delete(d.assistantId);
      renderMessages();
    } else if (d.type === 'room_updated') {
      mergeRoomUpdate(d.room || {});
      if (Array.isArray(d.members)) S.members = d.members;
      if (Array.isArray(d.assistants)) S.assistants = d.assistants;
      if (Array.isArray(d.externalBots)) S.externalBots = d.externalBots;
      renderAllRoom();
    } else if (d.type === 'ext_bot_seen') {
      const b = (S.externalBots || []).find((x) => x.id === d.botId);
      if (b) { b.lastSeenAt = d.lastSeenAt; renderSidebar(); }
    } else if (d.type === 'messages_expired') {
      const ids = new Set(d.ids || []);
      S.messages = S.messages.filter((m) => !ids.has(m.id));
      renderMessages();
      toast((d.count || ids.size) + '개의 오래된 메시지가 보관 기간이 지나 지워졌어요.');
    } else if (d.type === 'room_deleted') {
      onRoomDeletedByOwner();
    }
  }
  function onPresenceChanged() {
    if (!S.room) return;
    for (const m of S.members) m.online = S.onlineIds.has(m.id);
    renderHeader();
    renderSidebar();
    if (S.modal && S.modal.type === 'settings') renderSettingsModal();
  }
  function onRoomDeletedByOwner() {
    if (S.closedByOwner) return;
    S.closedByOwner = true;
    const id = S.room ? S.room.id : '';
    if (id) cleanupRoomLocal(id);
    S.left = true;
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    closeModal();
    const root = $('#modal-root');
    root.hidden = false;
    clear(root);
    root.append(el('div', { class: 'closed-card', role: 'alertdialog', 'aria-label': '방이 없어졌어요' },
      el('div', { class: 'closed-emoji', 'aria-hidden': 'true' }, '👋'),
      el('h2', { class: 'closed-title', text: '방이 없어졌어요' }),
      el('p', { class: 'closed-text', text: '방장이 이 방을 없앴어요.\n대화와 AI 키도 함께 지워졌어요.' }),
      el('button', { class: 'btn btn-primary btn-xl', type: 'button', id: 'btn-closed-home', onClick: () => { S.closedByOwner = false; goHome(); } }, '처음으로')
    ));
  }
  function goHome() {
    S.left = true;
    if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    S.room = null; S.me = null; S.token = ''; S.isOwner = false;
    S.members = []; S.assistants = []; S.externalBots = []; S.messages = []; S.pending.clear(); S.onlineIds = new Set();
    S.left = false; S.closedByOwner = false;
    document.title = '비서톡 — 친구도 내 AI 비서들도 한 방에';
    history.replaceState(null, '', '/');
    showView('landing');
  }

  /* ══════════════════════════════════════════════════════════════════
     시작
     ══════════════════════════════════════════════════════════════════ */
  async function tryEnterRoom(roomId, token) {
    try {
      const data = await api('/api/rooms/' + encodeURIComponent(roomId), { token });
      S.token = token;
      S.isOwner = !!(data.me && data.me.role === 'owner');
      S.room = null; S.messages = [];
      if (!S.isOwner && token.startsWith('m_')) storeMember(roomId, token, data.me);
      applyState(data, { replaceMessages: true });
      enterRoomView();
      return true;
    } catch (e) {
      if (e.status === 401 || e.status === 404) return false;
      toast(e.message || '방에 들어가지 못했어요.');
      return false;
    }
  }

  async function boot() {
    closeOnBackdrop();
    try {
      const tplRes = await api('/api/templates', { auth: false });
      S.templates = tplRes.templates || [];
      S.providers = tplRes.providers || [];
    } catch (e) {
      S.templates = []; S.providers = [];
    }
    renderTemplateGrid();
    selectTemplate(S.selectedTemplate);

    const params = new URLSearchParams(location.search);
    const roomId = params.get('room');
    if (!roomId) { showLanding(); return; }

    const k = params.get('k');
    if (k) storeOwner(roomId, k);
    const ownerKey = k || (function () { try { return localStorage.getItem('biseo.owner.' + roomId) || ''; } catch (e) { return ''; } })();
    const member = readStoredMember(roomId);
    const token = ownerKey || (member && member.token) || '';
    if (token) {
      const ok = await tryEnterRoom(roomId, token);
      if (ok) return;
    }
    const invite = params.get('invite');
    if (invite) { await showJoin(roomId, invite); return; }
    history.replaceState(null, '', '/');
    showLanding();
    if (!token) toast('초대 링크가 필요해요. 받은 링크로 다시 들어와 주세요.');
    else toast('방을 찾을 수 없어요. 링크가 만료되었을 수 있어요.');
  }

  /* ── 이벤트 바인딩 ───────────────────────────────────────────────── */
  function bindEvents() {
    const createBtn = $('#btn-create');
    if (createBtn) createBtn.addEventListener('click', createRoom);
    const nameInput = $('#landing-name');
    if (nameInput) nameInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); createRoom(); } });
    const titleInput = $('#landing-title');
    if (titleInput) titleInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); createRoom(); } });
    const joinBtn = $('#btn-join');
    if (joinBtn) joinBtn.addEventListener('click', joinRoom);
    const joinName = $('#join-name');
    if (joinName) joinName.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); joinRoom(); } });

    const aiBtn = $('#btn-ai-invite');
    if (aiBtn) aiBtn.addEventListener('click', () => openAiModal(''));
    const setBtn = $('#btn-settings');
    if (setBtn) setBtn.addEventListener('click', openSettings);
    const sendBtn = $('#btn-send');
    if (sendBtn) sendBtn.addEventListener('click', sendMessage);
    const orchBtn = $('#btn-orchestrate');
    if (orchBtn) orchBtn.addEventListener('click', orchestrate);
    const composer = $('#composer-input');
    if (composer) {
      composer.addEventListener('input', () => { autoGrow(); showComposerAlert(''); });
      composer.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); sendMessage(); }
      });
    }
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && S.modal) closeModal();
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    boot();
  });
})();
