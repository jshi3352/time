'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 💬 피드백 게시판 — 순수 JS (빌드 도구 없음 · CSP script-src 'self')
   · 모든 동적 문자열은 textContent 로만 표시 (HTML 문자열 주입 미사용 → XSS 차단)
   · Google 로그인 세션은 app.js 와 같은 localStorage(biseo.session) 를 공유
     → 로그인한 작성자는 자기 비밀글·댓글을 다시 볼 수 있고, 관리자 댓글에는 '관리자' 배지
   · 샘플/데모 글 없음 — 서버에 실제로 남겨진 글만 표시
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const SESSION_KEY = 'biseo.session';

  const S = {
    session: '',
    user: null,
    isAdmin: false,
    googleEnabled: false,
    posts: [],
    page: 1,
    limit: 10,
    total: 0,
    totalPages: 1,
    category: '',
    status: '',
    lastNick: '',
    loadingList: false,
    loadPending: false,
    submitting: false,
    comments: {}, // postId -> { open, loaded, loading, comments, error }
  };

  const CATS = {
    bug: { label: '🐞 오류 제보', cls: 'bug' },
    feature: { label: '✨ 기능 제안', cls: 'feature' },
    question: { label: '❓ 이용 문의', cls: 'question' },
    praise: { label: '💖 칭찬·후기', cls: 'praise' },
  };
  const STATUS = {
    open: { label: '접수됨', cls: 'open' },
    in_progress: { label: '검토·작업 중', cls: 'in_progress' },
    done: { label: '반영 완료', cls: 'done' },
    closed: { label: '답변 완료', cls: 'closed' },
  };

  /* ── DOM 유틸 (모두 textContent) ─────────────────────────────────── */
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
        else if (k === 'hidden') n.hidden = !!v;
        else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    appendKids(n, kids);
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  function toast(msg) {
    const root = $('#fb-toast');
    if (!root) return;
    const t = el('div', { class: 'fb-toast', text: msg });
    root.append(t);
    setTimeout(() => { try { t.remove(); } catch (e) { /* ignore */ } }, 2800);
  }

  function fmtDateTime(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '';
    const d = new Date(n + 9 * 60 * 60 * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }

  /* ── API ─────────────────────────────────────────────────────────── */
  async function api(path, opts) {
    const o = opts || {};
    const headers = {};
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (S.session) headers.Authorization = 'Bearer ' + S.session;
    let res;
    try {
      res = await fetch(path, { method: o.method || 'GET', headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    } catch (e) {
      const err = new Error('인터넷 연결을 확인해 주세요.');
      err.status = 0; err.code = 'network'; throw err;
    }
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) {
      const err = new Error(data.message || ('요청에 실패했어요 (' + res.status + ')'));
      err.status = res.status; err.code = data.error || ('http_' + res.status); err.data = data;
      throw err;
    }
    return data;
  }

  /* ── 세션 (app.js 와 공유) ───────────────────────────────────────── */
  function setSession(token) {
    S.session = token || '';
    try { if (S.session) localStorage.setItem(SESSION_KEY, S.session); else localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
  }
  function readSession() {
    try { return localStorage.getItem(SESSION_KEY) || ''; } catch (e) { return ''; }
  }
  async function loadMe() {
    if (!S.session) { S.user = null; S.isAdmin = false; return; }
    try {
      const res = await api('/api/me');
      S.user = res.user || null;
      S.isAdmin = !!(S.user && S.user.isAdmin === true);
    } catch (e) {
      if (e.status === 401) { setSession(''); S.user = null; S.isAdmin = false; }
    }
    /* 로그인 직후 계정에 저장된 쿠키 동의를 이 기기에도 적용 (2027-01-03) */
    if (S.user && window.BiseoCookieConsent && typeof window.BiseoCookieConsent.syncFromServer === 'function') {
      try { window.BiseoCookieConsent.syncFromServer(); } catch (e2) { /* ignore */ }
    }
  }
  async function logout() {
    const tok = S.session;
    setSession('');
    S.user = null; S.isAdmin = false; S.comments = {};
    if (tok) { try { await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + tok } }); } catch (e) { /* ignore */ } }
    renderAccount();
    toast('로그아웃했어요.');
    await loadList();
  }

  /* ── 로그인 안내 줄 ──────────────────────────────────────────────── */
  function renderAccount() {
    const box = $('#fb-account');
    if (!box) return;
    clear(box);
    if (S.user) {
      box.append(
        el('span', { class: 'fb-account-user' },
          el('span', { class: 'fb-account-name', text: '👤 ' + (S.user.name || 'Google 사용자') }),
          el('span', { class: 'fb-account-email', text: S.user.email || '' }),
          el('span', { class: 'fb-account-text', text: 'Google 로그인됨 · 내가 쓴 비밀글을 다시 볼 수 있어요.' })
        ),
        el('button', { class: 'fb-account-btn', id: 'fb-logout-btn', type: 'button', onClick: logout }, '로그아웃')
      );
      return;
    }
    box.append(el('span', { class: 'fb-account-text', id: 'fb-account-text', text: 'Google 로그인 없이도 닉네임만으로 글을 남길 수 있어요.' + (S.googleEnabled ? ' 로그인하면 내가 쓴 비밀글을 다시 볼 수 있어요.' : '') }));
    if (S.googleEnabled) {
      box.append(el('a', { class: 'fb-account-btn', id: 'fb-login-link', href: '/api/auth/google/start?next=feedback' }, 'Google 로그인'));
    }
  }

  /* ── 작성 폼 ─────────────────────────────────────────────────────── */
  function setFormMsg(msg, isErr) {
    const m = $('#fb-form-msg');
    if (!m) return;
    m.textContent = msg || '';
    m.className = 'fb-msg' + (isErr ? ' err' : (msg ? ' ok' : ''));
  }
  function updateBodyCount() {
    const bodyEl = $('#fb-body');
    const cnt = $('#fb-body-count');
    if (bodyEl && cnt) cnt.textContent = String(bodyEl.value.length);
  }
  async function submitPost(ev) {
    if (ev) ev.preventDefault();
    if (S.submitting) return;
    const catEl = document.querySelector('input[name="category"]:checked');
    const category = catEl ? catEl.value : '';
    const nameEl = $('#fb-name');
    const titleEl = $('#fb-title');
    const bodyEl = $('#fb-body');
    const emailEl = $('#fb-email');
    const secretEl = $('#fb-secret');
    const hpEl = $('#fb-website');
    const authorName = (nameEl ? nameEl.value : '').trim();
    const title = (titleEl ? titleEl.value : '').trim();
    const body = (bodyEl ? bodyEl.value : '').trim();
    const contactEmail = (emailEl ? emailEl.value : '').trim();
    const isSecret = !!(secretEl && secretEl.checked);
    const website = hpEl ? hpEl.value : '';
    if (!authorName) { setFormMsg('닉네임을 적어 주세요.', true); if (nameEl) nameEl.focus(); return; }
    if (!title) { setFormMsg('제목을 적어 주세요.', true); if (titleEl) titleEl.focus(); return; }
    if (!body) { setFormMsg('내용을 적어 주세요.', true); if (bodyEl) bodyEl.focus(); return; }
    const btn = $('#fb-submit');
    S.submitting = true;
    if (btn) btn.disabled = true;
    setFormMsg('', false);
    try {
      const res = await api('/api/feedback', { method: 'POST', body: { category, authorName, title, body, contactEmail, isSecret, website } });
      if (titleEl) titleEl.value = '';
      if (bodyEl) bodyEl.value = '';
      if (emailEl) emailEl.value = '';
      if (secretEl) secretEl.checked = false;
      updateBodyCount();
      const saved = res && res.post ? res.post : null;
      toast(saved && saved.isSecret && !S.user ? '비밀글로 접수했어요. 로그인 없이 쓴 비밀글은 관리자만 확인할 수 있어요.' : '피드백을 남겼어요. 감사합니다!');
      S.page = 1;
      S.category = '';
      S.status = '';
      const fc = $('#fb-filter-category'); if (fc) fc.value = '';
      const fs = $('#fb-filter-status'); if (fs) fs.value = '';
      await loadList();
      const sec = $('#fb-list-section');
      if (sec && typeof sec.scrollIntoView === 'function') { try { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* ignore */ } }
    } catch (e) {
      setFormMsg(e.message || '피드백을 등록하지 못했어요.', true);
    } finally {
      S.submitting = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ── 목록 ────────────────────────────────────────────────────────── */
  function renderPagination() {
    const nav = $('#fb-pagination');
    if (!nav) return;
    clear(nav);
    if (S.totalPages <= 1) { nav.hidden = true; return; }
    nav.hidden = false;
    nav.append(
      el('button', { class: 'fb-page-btn', type: 'button', disabled: S.page <= 1, onClick: () => gotoPage(S.page - 1) }, '← 이전'),
      el('span', { class: 'fb-page-info', text: S.page + ' / ' + S.totalPages }),
      el('button', { class: 'fb-page-btn', type: 'button', disabled: S.page >= S.totalPages, onClick: () => gotoPage(S.page + 1) }, '다음 →')
    );
  }
  function gotoPage(p) {
    if (p < 1 || p > S.totalPages || p === S.page) return;
    S.page = p;
    loadList().then(() => {
      const sec = $('#fb-list-section');
      if (sec && typeof sec.scrollIntoView === 'function') { try { sec.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* ignore */ } }
    });
  }

  function renderList() {
    const list = $('#fb-list');
    const empty = $('#fb-empty');
    const totalEl = $('#fb-total');
    if (!list) return;
    clear(list);
    if (totalEl) totalEl.textContent = S.total > 0 ? ('총 ' + S.total + '건') : '';
    if (empty) empty.hidden = S.posts.length > 0;
    for (const post of S.posts) list.append(renderPost(post));
    renderPagination();
  }

  function renderPost(post) {
    const cat = CATS[post.category] || { label: post.category || '문의', cls: '' };
    const st = STATUS[post.status] || { label: post.status || '접수됨', cls: '' };
    const badges = el('div', { class: 'fb-badges' },
      el('span', { class: 'fb-badge ' + cat.cls, text: cat.label }),
      el('span', { class: 'fb-status ' + st.cls, text: st.label }),
      post.isSecret ? el('span', { class: 'fb-secret-tag', text: post.locked ? '🔒 비밀글' : '🔓 비밀글 열람 가능' }) : null
    );
    const head = el('div', { class: 'fb-post-head' }, badges, el('span', { class: 'fb-time', text: fmtDateTime(post.createdAt) }));
    const title = el('h3', { class: 'fb-post-title', text: post.title });
    const meta = el('p', { class: 'fb-post-meta' },
      el('span', { class: 'fb-post-author', text: post.authorName || '익명' }),
      post.mine ? el('span', { class: 'fb-mine-tag', text: ' · 내 글' }) : null
    );
    const parts = [head, title, meta];
    if (post.locked || post.masked) {
      parts.push(el('div', { class: 'fb-locked' },
        el('span', { class: 'fb-locked-title', text: '🔒 비밀글입니다.' }),
        el('span', { class: 'fb-locked-hint', text: '작성자 본인(Google 로그인)과 관리자만 내용을 볼 수 있어요.' })
      ));
    } else {
      parts.push(el('p', { class: 'fb-post-body', text: post.body }));
      if (post.adminReply) {
        parts.push(el('div', { class: 'fb-reply' },
          el('div', { class: 'fb-reply-head' },
            el('span', { class: 'fb-reply-badge', text: '🛡️ 관리자 답변' }),
            el('span', { class: 'fb-reply-time', text: fmtDateTime(post.adminRepliedAt) })
          ),
          el('p', { class: 'fb-reply-body', text: post.adminReply })
        ));
      }
    }
    const article = el('article', { class: 'fb-post' + (post.locked ? ' masked' : ''), 'data-post-id': post.id }, parts);
    if (!post.locked) {
      const cState = getCommentState(post.id);
      const count = Number(post.comment_count) || 0;
      const toggle = el('button', {
        class: 'fb-comments-btn', type: 'button', id: 'fb-comments-btn-' + post.id,
        'data-action': 'toggle-comments', 'data-post-id': post.id,
        'aria-expanded': cState.open ? 'true' : 'false',
        onClick: () => toggleComments(post.id),
      }, '💬 댓글 ' + count);
      const foot = el('div', { class: 'fb-post-foot' }, toggle, post.canComment ? null : el('span', { class: 'fb-comments-hint', text: '지금은 댓글을 달 수 없어요.' }));
      const panel = el('div', { class: 'fb-comments', id: 'fb-comments-' + post.id, hidden: !cState.open });
      article.append(foot, panel);
      if (cState.open) {
        refreshCommentsPanel(post.id, panel);
        if (!cState.loaded && !cState.loading) loadComments(post.id);
      }
    }
    return article;
  }

  async function loadList() {
    if (S.loadingList) { S.loadPending = true; return; }
    S.loadingList = true;
    const msg = $('#fb-list-msg');
    if (msg) msg.textContent = '피드백을 불러오는 중…';
    try {
      const qs = new URLSearchParams({ page: String(S.page), limit: String(S.limit) });
      if (S.category) qs.set('category', S.category);
      if (S.status) qs.set('status', S.status);
      const res = await api('/api/feedback?' + qs.toString());
      S.posts = Array.isArray(res.posts) ? res.posts : [];
      S.total = Number(res.total) || 0;
      S.totalPages = Math.max(1, Number(res.totalPages) || 1);
      if (res.viewer) S.isAdmin = !!res.viewer.isAdmin;
      if (S.page > S.totalPages) {
        S.page = S.totalPages;
        S.loadPending = true;
        return;
      }
      if (msg) msg.textContent = '';
      renderList();
    } catch (e) {
      if (msg) msg.textContent = e.message || '피드백 목록을 불러오지 못했어요.';
      S.posts = []; S.total = 0; S.totalPages = 1;
      renderList();
    } finally {
      S.loadingList = false;
      if (S.loadPending) { S.loadPending = false; loadList(); }
    }
  }

  /* ── 댓글 ────────────────────────────────────────────────────────── */
  function getCommentState(postId) {
    if (!S.comments[postId]) S.comments[postId] = { open: false, loaded: false, loading: false, comments: [], error: '' };
    return S.comments[postId];
  }
  function updateToggleLabel(postId) {
    const post = S.posts.find((p) => p.id === postId);
    const btn = document.getElementById('fb-comments-btn-' + postId);
    if (btn && post) btn.textContent = '💬 댓글 ' + (Number(post.comment_count) || 0);
  }
  function toggleComments(postId) {
    const st = getCommentState(postId);
    st.open = !st.open;
    const panel = document.getElementById('fb-comments-' + postId);
    const btn = document.getElementById('fb-comments-btn-' + postId);
    if (panel) panel.hidden = !st.open;
    if (btn) btn.setAttribute('aria-expanded', st.open ? 'true' : 'false');
    if (st.open) {
      refreshCommentsPanel(postId);
      if (!st.loaded && !st.loading) loadComments(postId);
    }
  }
  async function loadComments(postId) {
    const st = getCommentState(postId);
    if (st.loading) return;
    st.loading = true;
    st.error = '';
    refreshCommentsPanel(postId);
    try {
      const res = await api('/api/feedback/' + encodeURIComponent(postId) + '/comments');
      st.comments = Array.isArray(res.comments) ? res.comments : [];
      st.loaded = true;
      const post = S.posts.find((p) => p.id === postId);
      if (post) {
        post.comment_count = Number(res.count) || 0;
        post.commentCount = post.comment_count;
        if (res.canComment === false) post.canComment = false;
      }
      updateToggleLabel(postId);
    } catch (e) {
      st.error = e.message || '댓글을 불러오지 못했어요.';
      st.loaded = false;
    } finally {
      st.loading = false;
      refreshCommentsPanel(postId);
    }
  }

  function renderCommentNode(c) {
    return el('div', { class: 'fb-comment' + (c.isAdmin ? ' admin' : ''), 'data-comment-id': c.id },
      el('div', { class: 'fb-comment-head' },
        el('span', { class: 'fb-comment-who' },
          el('span', { class: 'fb-comment-author', text: c.authorName || '익명' }),
          c.isAdmin ? el('span', { class: 'fb-admin-badge', text: '관리자' }) : null
        ),
        el('span', { class: 'fb-comment-time', text: fmtDateTime(c.createdAt) })
      ),
      el('p', { class: 'fb-comment-body', text: c.body })
    );
  }

  function refreshCommentsPanel(postId, panelOverride) {
    const panel = panelOverride || document.getElementById('fb-comments-' + postId);
    const post = S.posts.find((p) => p.id === postId);
    if (!panel || !post) return;
    const st = getCommentState(postId);
    clear(panel);
    if (st.loading && !st.loaded) {
      panel.append(el('p', { class: 'fb-comments-empty', text: '댓글을 불러오는 중…' }));
      return;
    }
    if (st.error) {
      panel.append(el('p', { class: 'fb-comments-empty', text: st.error }));
    }
    const list = el('div', { class: 'fb-comment-list' });
    if (st.comments.length) {
      for (const c of st.comments) list.append(renderCommentNode(c));
    } else if (st.loaded) {
      list.append(el('p', { class: 'fb-comments-empty', text: '아직 댓글이 없어요. 첫 댓글을 남겨 보세요.' }));
    }
    panel.append(list);
    if (post.canComment === false) {
      panel.append(el('p', { class: 'fb-comments-empty', text: '이 글에는 댓글을 달 수 없어요.' }));
      return;
    }
    const nameInput = el('input', {
      class: 'fb-input fb-comment-name', type: 'text', maxlength: '20', placeholder: '닉네임', 'aria-label': '댓글 닉네임', autocomplete: 'nickname',
      value: ($('#fb-name') && $('#fb-name').value) || (S.user && S.user.name) || S.lastNick || '',
    });
    const bodyInput = el('textarea', { class: 'fb-input fb-comment-input', rows: '2', maxlength: '500', placeholder: '댓글을 남겨 주세요.', 'aria-label': '댓글 내용' });
    const hpInput = el('input', { class: 'fb-comment-hp', type: 'text', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
    const msgEl = el('span', { class: 'fb-comment-msg', role: 'status', 'aria-live': 'polite' });
    const submitBtn = el('button', { class: 'fb-comment-submit', type: 'submit' }, '댓글 등록');
    const form = el('form', { class: 'fb-comment-form' },
      el('div', { class: 'fb-comment-form-top' }, nameInput, bodyInput),
      hpInput,
      el('div', { class: 'fb-comment-foot' },
        el('p', { class: 'fb-comment-warn', text: '⚠️ API 키·웹훅 주소·비밀번호는 적지 마세요.' }),
        submitBtn
      ),
      msgEl
    );
    form.addEventListener('submit', (ev) => submitComment(ev, postId, nameInput, bodyInput, hpInput, submitBtn, msgEl));
    panel.append(form);
  }

  function setSmallMsg(msgEl, msg, isErr) {
    if (!msgEl) return;
    msgEl.textContent = msg || '';
    msgEl.className = 'fb-comment-msg' + (isErr ? ' err' : '');
  }

  async function submitComment(ev, postId, nameInput, bodyInput, hpInput, submitBtn, msgEl) {
    if (ev) ev.preventDefault();
    setSmallMsg(msgEl, '', false);
    const authorName = (nameInput.value || '').trim();
    const body = (bodyInput.value || '').trim();
    const website = hpInput ? hpInput.value : '';
    if (!authorName) { setSmallMsg(msgEl, '닉네임을 적어 주세요.', true); nameInput.focus(); return; }
    if (!body) { setSmallMsg(msgEl, '댓글 내용을 적어 주세요.', true); bodyInput.focus(); return; }
    if (submitBtn.disabled) return;
    submitBtn.disabled = true;
    try {
      await api('/api/feedback/' + encodeURIComponent(postId) + '/comments', { method: 'POST', body: { authorName, body, website } });
      S.lastNick = authorName;
      const st = getCommentState(postId);
      st.open = true;
      st.loaded = false;
      const post = S.posts.find((p) => p.id === postId);
      if (post) { post.comment_count = (Number(post.comment_count) || 0) + 1; post.commentCount = post.comment_count; }
      updateToggleLabel(postId);
      await loadComments(postId);
      toast('댓글을 등록했어요.');
    } catch (e) {
      setSmallMsg(msgEl, e.message || '댓글을 등록하지 못했어요.', true);
      submitBtn.disabled = false;
    }
  }

  /* ── 이벤트 ──────────────────────────────────────────────────────── */
  function bindEvents() {
    const form = $('#fb-form');
    if (form) form.addEventListener('submit', submitPost);
    const bodyEl = $('#fb-body');
    if (bodyEl) bodyEl.addEventListener('input', updateBodyCount);
    const fc = $('#fb-filter-category');
    if (fc) fc.addEventListener('change', () => { S.category = fc.value || ''; S.page = 1; loadList(); });
    const fs = $('#fb-filter-status');
    if (fs) fs.addEventListener('change', () => { S.status = fs.value || ''; S.page = 1; loadList(); });
  }

  /* ── 시작 ────────────────────────────────────────────────────────── */
  async function boot() {
    /* 1) Google 로그인 복귀: /feedback.html?login=세션토큰 → 저장 후 주소에서 제거 */
    try {
      const params = new URLSearchParams(location.search);
      const loginParam = params.get('login');
      if (loginParam) {
        setSession(loginParam);
        params.delete('login');
        const rest = params.toString();
        history.replaceState(null, '', '/feedback.html' + (rest ? '?' + rest : ''));
      } else {
        S.session = readSession();
      }
    } catch (e) { /* ignore */ }

    try {
      const st = await api('/api/auth/status');
      S.googleEnabled = !!st.googleEnabled;
    } catch (e) { S.googleEnabled = false; }

    await loadMe();
    if (S.user) {
      const nameEl = $('#fb-name');
      if (nameEl && !nameEl.value) nameEl.value = S.user.name || '';
    }
    renderAccount();
    updateBodyCount();
    bindEvents();
    await loadList();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
