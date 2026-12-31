/* ═══════════════════════════════════════════════════════════════════════
   🌐 브라우저 모니터 — 홈서버 browser-agent(3006) 서버 내부 프록시 도우미
   · dtalk-server 가 127.0.0.1:3006 (BROWSER_AGENT_URL) 로만 호출한다
   · BROWSER_AGENT_TOKEN 은 서버 내부 Authorization 헤더에만 쓰고
     응답·활동 로그·오류 메시지·콘솔 어디에도 남기지 않는다
   · 로그인 확인 결과는 메모리에 캐시, 활동 로그는 메모리 링 버퍼 최대 30건
     (서버 재시작 시 비워짐 — DB 저장 없음)
   · 모든 메서드는 { httpStatus, body } 를 반환해 server.js 가 그대로 응답한다
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

/* 로그인 상태를 확인하는 5개 서비스 — browser-agent /api/check-logins 의 service id 와 같은 순서 */
const BROWSER_SERVICES = [
  { id: 'youtube', label: '유튜브' },
  { id: 'instagram', label: '인스타' },
  { id: 'coupang', label: '쿠팡' },
  { id: 'toss', label: '토스' },
  { id: 'naver', label: '네이버' }
];

const BROWSER_LOGIN_STATUSES = ['signed_in', 'signed_out', 'unknown', 'error'];
const BROWSER_ACTIVITY_LIMIT = 30;
const BROWSER_TAB_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const BROWSER_DEFAULT_URL = 'http://127.0.0.1:3006';
const BROWSER_TIMEOUTS = { status: 6000, checkLogins: 120000, screenshot: 30000, closeTab: 15000 };
const BROWSER_MAX_SCREENSHOT_B64 = 16 * 1024 * 1024; /* base64 문자 수 상한 (약 12MB PNG) */

/* 활동 로그 문자열에서 비밀값 흔적을 지운다 — 토큰·Bearer·쿠키·비밀번호·긴 hex */
const SECRET_KV_RE = /\b(token|password|passwd|cookie|secret|authorization|session|api[_-]?key)\b(\s*[=:]\s*)[^\s;,&\]]+/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi;
const LONG_HEX_RE = /\b[a-f0-9]{40,}\b/gi;

function scrubString(value, maxLen, tokenValue) {
  let s = String(value == null ? '' : value);
  const token = String(tokenValue || '');
  if (token.length >= 8) s = s.split(token).join('[REDACTED]');
  s = s.replace(BEARER_RE, 'Bearer [REDACTED]');
  s = s.replace(SECRET_KV_RE, '$1$2[REDACTED]');
  s = s.replace(LONG_HEX_RE, '[REDACTED]');
  const limit = Number(maxLen) > 0 ? Number(maxLen) : 300;
  return s.length > limit ? s.slice(0, limit) : s;
}

/* 브라우저로 열리는 http/https URL 만 통과 — 탭 목록 표시용(클릭 이동에는 쓰지 않음) */
function sanitizeUrl(raw, tokenValue) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch (e) { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) { u.username = ''; u.password = ''; }
  return scrubString(u.toString(), 500, tokenValue);
}

/* 탭 ID 검증 — SSRF·인젝션 방지를 위해 영문·숫자·_·- 8~64자만 허용 */
function isValidTabId(tabId) {
  return typeof tabId === 'string' && BROWSER_TAB_ID_RE.test(tabId);
}

/* 환경변수에서 browser-agent 접속 정보를 읽는다 (값은 절대 밖으로 내보내지 않는다) */
function agentConfig(env) {
  const e = env || process.env || {};
  let url = String(e.BROWSER_AGENT_URL || BROWSER_DEFAULT_URL).trim().replace(/\/+$/, '');
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') url = BROWSER_DEFAULT_URL;
  } catch (e) { url = BROWSER_DEFAULT_URL; }
  const token = String(e.BROWSER_AGENT_TOKEN || '').trim();
  return { url, token, configured: token.length > 0 };
}

function summarizeLogins(results) {
  const list = Array.isArray(results) ? results : [];
  const summary = { total: list.length, signed_in: 0, signed_out: 0, unknown: 0, error: 0 };
  list.forEach((r) => {
    const st = r && BROWSER_LOGIN_STATUSES.indexOf(r.status) !== -1 ? r.status : 'unknown';
    summary[st] += 1;
  });
  summary.okCount = summary.signed_in;
  return summary;
}

function normalizeLoginResults(results, tokenValue) {
  const list = Array.isArray(results) ? results.slice(0, 20) : [];
  return list.map((r) => {
    const x = r && typeof r === 'object' ? r : {};
    const status = BROWSER_LOGIN_STATUSES.indexOf(x.status) !== -1 ? x.status : 'unknown';
    const known = BROWSER_SERVICES.filter((s) => s.id === x.service)[0];
    return {
      service: known ? known.id : scrubString(x.service || '', 30, tokenValue),
      label: known ? known.label : scrubString(x.service || '', 30, tokenValue),
      status,
      evidence: scrubString(x.evidence || '', 80, tokenValue),
      url: sanitizeUrl(x.url, tokenValue),
      title: scrubString(x.title || '', 120, tokenValue),
      elapsedMs: Number(x.elapsedMs) || 0
    };
  });
}

function errorLabel(code) {
  switch (code) {
    case 'browser_agent_not_configured': return '토큰 미설정';
    case 'browser_agent_auth_failed': return '토큰 인증 실패';
    case 'browser_agent_unreachable': return 'browser-agent 연결 실패';
    case 'cdp_not_connected': return 'Chrome 연결 끊김';
    case 'tab_not_found': return '탭을 찾을 수 없음';
    case 'invalid_tab_id': return '잘못된 탭 ID';
    case 'screenshot_failed': return '캡처 실패';
    case 'timeout': return '시간 초과';
    default: return scrubString(code || 'error', 60);
  }
}

function failureMessage(code) {
  switch (code) {
    case 'browser_agent_not_configured': return '홈서버 browser-agent 토큰(BROWSER_AGENT_TOKEN)이 설정되지 않았어요';
    case 'browser_agent_auth_failed': return '홈서버 browser-agent 토큰이 올바르지 않아요';
    case 'browser_agent_unreachable': return '홈서버 browser-agent가 꺼져 있어요';
    case 'cdp_not_connected': return '홈서버 Chrome에 연결되어 있지 않아요 (Chrome 창이 꺼져 있어요)';
    case 'tab_not_found': return '선택한 탭을 Chrome에서 찾지 못했어요 (이미 닫혔을 수 있어요)';
    case 'screenshot_failed': return 'Chrome이 화면을 캡처하지 못했어요';
    case 'invalid_tab_id': return '탭 ID 형식이 올바르지 않아요';
    default: return 'browser-agent 요청을 처리하지 못했어요';
  }
}

/* upstream(browser-agent) 오류 응답 코드 → dtalk 응답 HTTP 상태 */
function mapUpstreamFailure(status, error) {
  if (error === 'cdp_not_connected') return 503;
  if (error === 'tab_not_found') return 404;
  if (error === 'invalid_tab_id' || error === 'invalid_url') return 400;
  if (status === 503) return 503;
  return 502;
}

function createBrowserMonitor(opts) {
  const o = opts || {};
  const getEnv = typeof o.getEnv === 'function' ? o.getEnv : function () { return o.env || process.env || {}; };
  const fetchImpl = o.fetchImpl || global.fetch;
  const nowFn = typeof o.now === 'function' ? o.now : function () { return Date.now(); };
  const timeouts = Object.assign({}, BROWSER_TIMEOUTS, o.timeouts || {});
  const limit = Number(o.activityLimit) > 0 ? Number(o.activityLimit) : BROWSER_ACTIVITY_LIMIT;

  const activity = [];        /* 최신 항목이 앞 — 최대 limit 건 */
  let loginCache = null;      /* 마지막 로그인 확인 결과 (메모리) */
  let seq = 0;

  function config() { return agentConfig(getEnv()); }

  function logActivity(action, label, target, ok, detail) {
    const token = config().token;
    seq += 1;
    const entry = {
      id: seq,
      at: nowFn(),
      action: scrubString(action, 40, token),
      label: scrubString(label, 40, token),
      target: scrubString(target, 120, token),
      ok: ok !== false,
      detail: scrubString(detail, 200, token)
    };
    activity.unshift(entry);
    if (activity.length > limit) activity.length = limit;
    return entry;
  }

  /* browser-agent 호출 — 실패는 모두 { ok:false, error, status, message } 로 정규화 */
  async function callAgent(method, pathName, body, timeoutMs) {
    const cfg = config();
    if (!cfg.configured) return { ok: false, error: 'browser_agent_not_configured', status: 503, message: '' };
    const headers = { Authorization: 'Bearer ' + cfg.token };
    const init = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try {
      res = await fetchImpl(cfg.url + pathName, init);
    } catch (e) {
      return { ok: false, error: 'browser_agent_unreachable', status: 502, message: '' };
    }
    let text = '';
    try { text = await res.text(); } catch (e) { text = ''; }
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
    if (!res.ok) {
      let err = data && typeof data.error === 'string' ? data.error : ('agent_http_' + res.status);
      if (res.status === 401 || res.status === 403) err = 'browser_agent_auth_failed';
      return {
        ok: false,
        error: err,
        status: mapUpstreamFailure(res.status, err),
        message: data && typeof data.message === 'string' ? scrubString(data.message, 200, cfg.token) : ''
      };
    }
    return { ok: true, data: data && typeof data === 'object' ? data : {} };
  }

  function loginCacheView() {
    if (!loginCache) return null;
    return {
      at: loginCache.at,
      checkedAt: loginCache.checkedAt,
      summary: loginCache.summary,
      results: loginCache.results.map((r) => Object.assign({}, r))
    };
  }

  function failBody(error, extra) {
    return Object.assign({ ok: false, error, message: failureMessage(error) }, extra || {});
  }

  /* GET /api/admin/browser/status — /health + /api/status 프록시 */
  async function status() {
    const cfg = config();
    const checkedAt = nowFn();
    if (!cfg.configured) {
      return { httpStatus: 503, body: failBody('browser_agent_not_configured', { checkedAt, logins: loginCacheView() }) };
    }
    const results = await Promise.all([
      callAgent('GET', '/health', undefined, timeouts.status),
      callAgent('GET', '/api/status', undefined, timeouts.status)
    ]);
    const h = results[0], s = results[1];
    if (!h.ok || !s.ok) {
      const fail = !h.ok ? h : s;
      const err = fail.error === 'browser_agent_not_configured' ? 'browser_agent_not_configured'
        : fail.error === 'browser_agent_auth_failed' ? 'browser_agent_auth_failed'
          : 'browser_agent_unreachable';
      return {
        httpStatus: err === 'browser_agent_not_configured' ? 503 : 502,
        body: failBody(err, { checkedAt, logins: loginCacheView() })
      };
    }
    const hd = h.data || {};
    const sd = s.data || {};
    const cdp = sd.cdp && typeof sd.cdp === 'object' ? sd.cdp : {};
    const rawTabs = Array.isArray(cdp.tabs) ? cdp.tabs : [];
    const tabs = rawTabs.filter((t) => t && typeof t.id === 'string' && isValidTabId(t.id)).slice(0, 200).map((t) => ({
      id: t.id,
      title: scrubString(t.title || '', 200, cfg.token),
      url: sanitizeUrl(t.url, cfg.token)
    }));
    const chromeFound = hd.chromeFound !== undefined ? !!hd.chromeFound : !!(sd.chrome && sd.chrome.found);
    const cdpConnected = hd.cdpConnected !== undefined ? !!hd.cdpConnected : !!cdp.connected;
    return {
      httpStatus: 200,
      body: {
        ok: true,
        checkedAt,
        agent: {
          service: scrubString(hd.service || sd.service || 'browser-agent', 40, cfg.token),
          version: scrubString(hd.version || sd.version || '', 40, cfg.token),
          port: Number(hd.port || 0) || null,
          uptimeSec: Number(sd.uptimeSec) || 0
        },
        chromeFound,
        cdpConnected,
        chromeBrowser: cdp.browser ? scrubString(cdp.browser, 80, cfg.token) : '',
        tabs,
        tabCount: tabs.length,
        logins: loginCacheView()
      }
    };
  }

  /* POST /api/admin/browser/check-logins — 5개 서비스 로그인 상태 확인 + 캐시 + 활동 로그 */
  async function checkLogins() {
    const cfg = config();
    const at = nowFn();
    if (!cfg.configured) {
      return { httpStatus: 503, body: failBody('browser_agent_not_configured', { checkedAt: at }) };
    }
    const r = await callAgent('POST', '/api/check-logins', {}, timeouts.checkLogins);
    if (!r.ok) {
      const err = r.error === 'agent_http_500' ? 'check_failed' : r.error;
      logActivity('check_logins', '로그인 재확인', BROWSER_SERVICES.length + '개 서비스', false, errorLabel(err));
      return { httpStatus: r.status, body: failBody(err, { checkedAt: at, detail: r.message || undefined }) };
    }
    const d = r.data || {};
    const results = normalizeLoginResults(d.results, cfg.token);
    const summary = summarizeLogins(results);
    loginCache = {
      at,
      checkedAt: typeof d.checkedAt === 'string' ? d.checkedAt : new Date(at).toISOString(),
      summary,
      results
    };
    logActivity('check_logins', '로그인 재확인', results.length + '개 서비스', true, summary.signed_in + '/' + results.length + ' 로그인 유지');
    return {
      httpStatus: 200,
      body: { ok: true, checkedAt: at, summary, results, services: BROWSER_SERVICES }
    };
  }

  /* POST /api/admin/browser/screenshot — tabId 검증 후 PNG(base64) 반환 */
  async function screenshot(tabId) {
    if (!isValidTabId(tabId)) {
      return { httpStatus: 400, body: failBody('invalid_tab_id', { tabId: typeof tabId === 'string' ? tabId.slice(0, 80) : '' }) };
    }
    const cfg = config();
    if (!cfg.configured) {
      return { httpStatus: 503, body: failBody('browser_agent_not_configured', { tabId }) };
    }
    const r = await callAgent('POST', '/api/screenshot', { tabId }, timeouts.screenshot);
    if (!r.ok) {
      const err = r.error === 'agent_http_500' ? 'screenshot_failed' : r.error;
      return { httpStatus: r.status, body: failBody(err, { tabId, detail: r.message || undefined }) };
    }
    const d = r.data || {};
    const b64 = typeof d.dataBase64 === 'string' ? d.dataBase64 : '';
    if (!b64) {
      return { httpStatus: 502, body: failBody('screenshot_failed', { tabId }) };
    }
    if (b64.length > BROWSER_MAX_SCREENSHOT_B64) {
      return { httpStatus: 502, body: failBody('screenshot_failed', { tabId, detail: '이미지가 너무 커요' }) };
    }
    return {
      httpStatus: 200,
      body: {
        ok: true,
        tabId: isValidTabId(d.tabId) ? d.tabId : tabId,
        title: scrubString(d.title || '', 160, cfg.token),
        url: sanitizeUrl(d.url, cfg.token),
        mimeType: 'image/png',
        width: Number(d.width) || null,
        height: Number(d.height) || null,
        sizeBytes: Number(d.sizeBytes) || Math.floor(b64.length * 3 / 4),
        capturedAt: nowFn(),
        dataBase64: b64
      }
    };
  }

  /* POST /api/admin/browser/tabs/close — tabId 검증 후 탭 닫기 + 활동 로그 */
  async function closeTab(tabId, title) {
    if (!isValidTabId(tabId)) {
      return { httpStatus: 400, body: failBody('invalid_tab_id', { tabId: typeof tabId === 'string' ? tabId.slice(0, 80) : '' }) };
    }
    const cfg = config();
    const label = (typeof title === 'string' && title.trim()) ? scrubString(title.trim(), 80, cfg.token) : tabId;
    if (!cfg.configured) {
      return { httpStatus: 503, body: failBody('browser_agent_not_configured', { tabId }) };
    }
    const r = await callAgent('POST', '/api/tabs/close', { tabId }, timeouts.closeTab);
    if (!r.ok) {
      const err = r.error === 'agent_http_500' ? 'close_failed' : r.error;
      logActivity('tab_close', '탭 닫기', label, false, errorLabel(err));
      return { httpStatus: r.status, body: failBody(err, { tabId, detail: r.message || undefined }) };
    }
    logActivity('tab_close', '탭 닫기', label, true, '닫힘');
    return { httpStatus: 200, body: { ok: true, closed: true, tabId } };
  }

  /* GET /api/admin/browser/activity — 최근 활동 로그 (최신순, 최대 30건) */
  function activityView() {
    return {
      ok: true,
      entries: activity.map((e) => Object.assign({}, e)),
      limit,
      count: activity.length,
      note: '서버 메모리에 최근 ' + limit + '건만 보관해요 · 서버가 재시작되면 비워져요'
    };
  }

  return {
    status,
    checkLogins,
    screenshot,
    closeTab,
    activity: activityView,
    /* 테스트·디버그용 읽기 전용 노출 (토큰 없음) */
    _loginCache: loginCacheView,
    _activityCount: function () { return activity.length; }
  };
}

module.exports = {
  BROWSER_SERVICES,
  BROWSER_LOGIN_STATUSES,
  BROWSER_ACTIVITY_LIMIT,
  BROWSER_TAB_ID_RE,
  BROWSER_DEFAULT_URL,
  BROWSER_TIMEOUTS,
  BROWSER_MAX_SCREENSHOT_B64,
  agentConfig,
  isValidTabId,
  scrubString,
  sanitizeUrl,
  summarizeLogins,
  normalizeLoginResults,
  errorLabel,
  failureMessage,
  createBrowserMonitor
};
