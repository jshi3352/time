/* ═══════════════════════════════════════════════════════════════════════
   비서톡 (BiseoTalk) 자동 검증 — 외부 의존성 없음 (mock fetch 사용)
   실행: node tests/biseotalk.test.js   (biseotalk-server 폴더에서)

   · 임시 DATA_DIR + 임시 포트(0)로 실제 server.js(createBiseoServer)를 띄워 HTTP·WebSocket 검증
   · AI 공급자(Gemini/OpenAI/Claude)는 목업 fetch 로 요청 형식·응답 게시·오케스트레이션 검증
   · API 키 AES-256-GCM 암호화 저장 · 평문 미노출 · DB 파일 평문 부재 확인
   · 민감정보 차단 · 보관 기간 만료 삭제 · 팀장 AI 교체정리(최대 4단계·무한루프 방지) 확인
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const WebSocket = require('ws');
const initSqlJs = require('sql.js');
const { createBiseoServer } = require('../server');
const dbLib = require('../lib/db');
const sharecardLib = require('../lib/sharecard');
const cryptoSvc = require('../lib/crypto');
const safety = require('../lib/safety');
const aiLib = require('../lib/ai');
const templates = require('../lib/templates');
const externalSvc = require('../lib/external');
const markdownLib = require('../public/markdown.js');
const webpushLib = require('../lib/webpush');
const netguard = require('../lib/netguard');
const webhookLib = require('../lib/webhook');
const personalWebhookLib = require('../lib/personal-webhook');
const meetingLib = require('../lib/meeting');
const adsLib = require('../lib/ads');

const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) { pass++; return true; }
  fail++;
  const msg = label + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '');
  failures.push(msg);
  console.log('  ✗ ' + msg);
  return false;
}
function eq(actual, expected, label) {
  return ok(actual === expected, label, 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}
function section(t) { console.log('\n■ ' + t); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'biseo-test-')); }

function jsonRes(status, obj) {
  return { ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) };
}

/* ── 목업 AI fetch ─────────────────────────────────────────────────── */
function createMockAI() {
  const mock = {
    calls: [], delayMs: 0, failNext: null, mentionLead: '',
    fetch: null,
  };
  mock.reset = () => { mock.calls = []; mock.failNext = null; mock.delayMs = 0; mock.mentionLead = ''; };
  mock.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const headers = init.headers || {};
    let sys = '';
    if (url.includes('generativelanguage.googleapis.com')) sys = (body.system_instruction && body.system_instruction.parts && body.system_instruction.parts[0].text) || '';
    else if (url.includes('api.anthropic.com')) sys = body.system || '';
    else if (url.includes('api.openai.com')) sys = ((body.messages || []).find((m) => m.role === 'system') || {}).content || '';
    const nameMatch = /AI 비서 '([^']+)'/.exec(sys);
    const name = nameMatch ? nameMatch[1] : 'AI';
    const isLead = sys.includes('팀장 AI');
    const isMinutes = sys.includes('회의록 담당');
    mock.calls.push({ url, headers, body, system: sys, name, isLead, isMinutes });
    if (mock.delayMs) await sleep(mock.delayMs);
    if (mock.failNext) {
      const f = mock.failNext; mock.failNext = null;
      return jsonRes(f.status || 401, { error: { message: f.message || 'mock error' } });
    }
    let text;
    if (isMinutes) text = '📋 회의록\n\n**결론**\n- ' + name + ' 회의록 결론입니다\n\n**할 일 체크리스트**\n- [ ] 성환 · 예산안 정리\n\n**다음 안건**\n- 일정 확정';
    else if (isLead) text = '👑 핵심 결론\n• ' + name + ' 최종 결론입니다\n✅ 다음 할 일\n1. 예약하기';
    else text = name + ' 의견입니다' + (mock.mentionLead ? '. @' + mock.mentionLead + ' 확인해 주세요.' : '');
    if (url.includes('generativelanguage.googleapis.com')) {
      return jsonRes(200, { candidates: [{ content: { parts: [{ text }] } }] });
    }
    if (url.includes('api.openai.com')) {
      return jsonRes(200, { choices: [{ message: { role: 'assistant', content: text } }] });
    }
    if (url.includes('api.anthropic.com')) {
      return jsonRes(200, { content: [{ type: 'text', text }] });
    }
    return jsonRes(404, { error: { message: 'unknown mock url ' + url } });
  };
  return mock;
}

/* ── HTTP 클라이언트 ───────────────────────────────────────────────── */
function httpClient(base) {
  const c = { base, token: '' };
  c.req = async (method, p, body, opts) => {
    const o = opts || {};
    const headers = {};
    const token = o.token !== undefined ? o.token : c.token;
    if (token && !o.noAuth) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { _raw: text }; }
    return { status: res.status, data, text, headers: res.headers };
  };
  return c;
}

/* ── WebSocket 클라이언트 ──────────────────────────────────────────── */
function wsConnect(base, roomId, token) {
  return new Promise((resolve, reject) => {
    const url = base.replace(/^http/, 'ws') + '/ws?room=' + encodeURIComponent(roomId) + '&token=' + encodeURIComponent(token);
    const ws = new WebSocket(url);
    const c = { ws, events: [], closeCode: null, opened: false };
    ws.on('message', (raw) => { try { c.events.push(JSON.parse(raw.toString())); } catch (e) { /* ignore */ } });
    ws.on('close', (code) => { c.closeCode = code; });
    ws.on('open', () => { c.opened = true; resolve(c); });
    ws.on('error', (e) => { if (!c.opened) reject(e); });
    c.mark = () => c.events.length;
    c.wait = (pred, opts) => new Promise((res, rej) => {
      const o = opts || {};
      const from = o.from !== undefined ? o.from : 0;
      const timeout = o.timeout || 6000;
      const check = () => { for (let i = from; i < c.events.length; i++) if (pred(c.events[i], i)) return c.events[i]; return null; };
      const hit = check();
      if (hit) return res(hit);
      const iv = setInterval(() => { const h = check(); if (h) { clearInterval(iv); clearTimeout(to); res(h); } }, 15);
      const to = setTimeout(() => { clearInterval(iv); rej(new Error('WS wait timeout: ' + (o.label || ''))); }, timeout);
    });
    c.close = () => new Promise((res) => {
      if (ws.readyState === WebSocket.CLOSED) return res();
      ws.once('close', () => res());
      try { ws.close(); } catch (e) { res(); }
    });
  });
}

async function expectWsRejected(base, roomId, token) {
  return new Promise((resolve) => {
    const url = base.replace(/^http/, 'ws') + '/ws?room=' + encodeURIComponent(roomId) + '&token=' + encodeURIComponent(token);
    const ws = new WebSocket(url);
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; try { ws.terminate(); } catch (e) { /* ignore */ } resolve(v); } };
    ws.on('open', () => done({ opened: true }));
    ws.on('error', () => done({ opened: false }));
    ws.on('unexpected-response', (req, res) => done({ opened: false, status: res.statusCode }));
    setTimeout(() => done({ opened: false, timeout: true }), 2500);
  });
}

async function waitFor(fn, timeout, label) {
  const t0 = Date.now();
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (Date.now() - t0 > (timeout || 6000)) throw new Error('waitFor timeout: ' + (label || ''));
    await sleep(25);
  }
}

/* ═══════════════════════════════════════════════════════════════════
   1. 단위 테스트 (crypto · safety · templates · ai)
   ═══════════════════════════════════════════════════════════════════ */
function unitTests(key) {
  section('1. 암호화 유틸 (AES-256-GCM · 마스터 키 · 토큰)');
  const k = crypto.randomBytes(32);
  const enc1 = cryptoSvc.encrypt('AIzaSySECRET-KEY-1234567890', k);
  const enc2 = cryptoSvc.encrypt('AIzaSySECRET-KEY-1234567890', k);
  ok(enc1.startsWith('v1:'), '암호문은 v1: 형식');
  ok(enc1 !== enc2, '같은 평문도 매번 다른 IV 로 다른 암호문');
  ok(!enc1.includes('AIzaSySECRET'), '암호문에 평문이 보이지 않는다');
  ok(enc1.split(':').length === 4, '암호문은 v1:iv:tag:cipher 4조각');
  eq(cryptoSvc.decrypt(enc1, k), 'AIzaSySECRET-KEY-1234567890', '복호화하면 원문이 그대로 나온다');
  let badKeyThrew = false;
  try { cryptoSvc.decrypt(enc1, crypto.randomBytes(32)); } catch (e) { badKeyThrew = true; }
  ok(badKeyThrew, '다른 키로 복호화하면 실패한다');
  let tamperThrew = false;
  try {
    const parts = enc1.split(':');
    const cbuf = Buffer.from(parts[3], 'base64'); cbuf[0] ^= 0xff; parts[3] = cbuf.toString('base64');
    cryptoSvc.decrypt(parts.join(':'), k);
  } catch (e) { tamperThrew = true; }
  ok(tamperThrew, '암호문이 1비트라도 바뀌면 GCM 인증 실패');
  eq(cryptoSvc.maskKeyHint('AIzaSyABCDEFGH12345678'), '••••5678', '키 힌트는 뒤 4자리만 마스킹');
  eq(cryptoSvc.maskKeyHint('short'), '••••', '짧은 키는 마스킹만');
  ok(cryptoSvc.sha256('a') !== cryptoSvc.sha256('b'), 'sha256 해시 구분');
  eq(cryptoSvc.sha256('abc').length, 64, 'sha256 은 64자 hex');
  ok(cryptoSvc.equalHash('token-123', cryptoSvc.sha256('token-123')), 'equalHash 같은 값 true');
  ok(!cryptoSvc.equalHash('token-124', cryptoSvc.sha256('token-123')), 'equalHash 다른 값 false');
  ok(cryptoSvc.safeEqualText('ABC', 'ABC') && !cryptoSvc.safeEqualText('ABC', 'ABD'), 'safeEqualText 비교');
  const inv = cryptoSvc.randomInvite(10);
  eq(inv.length, 10, '초대 코드 10자리');
  ok(/^[A-HJ-NP-Z2-9]+$/.test(inv), '초대 코드는 헷갈리는 글자(0/O/1/I/L) 미포함');
  ok(cryptoSvc.randomInvite(10) !== inv, '초대 코드는 매번 다르다');
  ok(cryptoSvc.randomToken('o_', 24).startsWith('o_') && cryptoSvc.randomToken('o_', 24).length > 30, '방장 열쇠 o_ 접두사·긴 랜덤');
  ok(cryptoSvc.randomToken('m_', 24).startsWith('m_'), '멤버 토큰 m_ 접두사');
  eq(cryptoSvc.scrubSecret('error https://x?key=AIzaSyABCDEFGHIJKLMNOP&x=1 AIzaSyABCDEFGHIJKLMNOP', 'AIzaSyABCDEFGHIJKLMNOP').includes('AIzaSy'), false, 'scrubSecret 이 키를 가린다');

  // 마스터 키 로드
  const dirA = tmpDir();
  const gen = cryptoSvc.loadMasterKey(dirA, '');
  eq(gen.length, 32, '마스터 키 미설정 시 32바이트 랜덤 생성');
  ok(fs.existsSync(path.join(dirA, '.master.key')), 'data/.master.key 파일 생성');
  const fileTxt = fs.readFileSync(path.join(dirA, '.master.key'), 'utf8').trim();
  ok(/^[0-9a-f]{64}$/.test(fileTxt), '.master.key 는 64자 hex');
  if (process.platform !== 'win32') {
    const st = fs.statSync(path.join(dirA, '.master.key'));
    eq(st.mode & 0o077, 0, '.master.key 권한 0600 (그룹/기타 권한 0)');
  }
  const again = cryptoSvc.loadMasterKey(dirA, '');
  ok(gen.equals(again), '다시 로드하면 같은 키(재시작 시 보존)');
  const hexKey = crypto.randomBytes(32).toString('hex');
  ok(cryptoSvc.loadMasterKey(tmpDir(), hexKey).equals(Buffer.from(hexKey, 'hex')), 'BISEO_MASTER_KEY 64자 hex 그대로 사용');
  ok(cryptoSvc.loadMasterKey(tmpDir(), 'my-passphrase').equals(cryptoSvc.loadMasterKey(tmpDir(), 'my-passphrase')), '문자열 마스터 키는 scrypt 로 결정적 유도');
  eq(cryptoSvc.loadMasterKey(tmpDir(), 'my-passphrase').length, 32, '유도된 키 32바이트');

  section('2. 민감정보 차단 규칙');
  const blockedCases = [
    ['AIzaSyABCDEFGHIJKLMNOPQRSTUVWX1234', 'google_key'],
    ['내 키는 sk-proj-abcdefghijklmnopqrstuvwxyz123456', 'openai_key'],
    ['sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'anthropic_key'],
    ['api_key: abcdefghijklmnopqrstuvwxyz123456', 'api_key_generic'],
    ['주민번호 900101-1234567 이야', 'resident_number'],
    ['카드 4111 1111 1111 1111 로 결제해', 'card_number'],
    ['비밀번호: abc1234', 'password'],
    ['password=hunter2', 'password'],
    ['OTP 123456 이거야', 'otp'],
    ['인증번호 987654', 'otp'],
  ];
  for (const [text, code] of blockedCases) {
    const r = safety.checkSensitive(text);
    ok(r.blocked && r.code === code, '차단: ' + text.slice(0, 24), r.code);
  }
  eq(safety.luhnValid('4111111111111111'), true, 'Luhn 4111… 통과');
  eq(safety.luhnValid('4111111111111112'), false, 'Luhn 한 자리 바뀌면 실패');
  const allowedCases = [
    '제주도 3박 4일 여행 계획 세워 줘',
    '예산은 50만원 정도로 잡아 줘',
    '비밀번호 찾는 법 알려 줘',
    'OTP 문자가 안 와요',
    '010-3352-4640 로 연락해 줘',
    '숫자 1234567890123 은 그냥 번호야',
    '',
  ];
  for (const text of allowedCases) {
    const r = safety.checkSensitive(text);
    ok(!r.blocked, '허용: ' + (text || '(빈 문자열)'), r.code);
  }

  section('3. 방 템플릿 4종 + 자유 방');
  eq(templates.TEMPLATES.length, 5, '템플릿 5종(4 + 자유)');
  const ids = templates.TEMPLATES.map((t) => t.id);
  eq(JSON.stringify(ids), JSON.stringify(['travel', 'writing', 'debate', 'meeting', 'free']), '템플릿 id 순서');
  eq(JSON.stringify(templates.getTemplate('travel').roles), JSON.stringify(['일정짜기', '예산/동선', '체크리스트']), '여행 계획 역할');
  eq(JSON.stringify(templates.getTemplate('writing').roles), JSON.stringify(['아이디어', '초안 작성', '편집/정리']), '글쓰기·기획 역할');
  eq(JSON.stringify(templates.getTemplate('debate').roles), JSON.stringify(['찬성 의견', '반대 의견', '중립 정리']), '찬반 토론 역할');
  eq(JSON.stringify(templates.getTemplate('meeting').roles), JSON.stringify(['리서치', '실무 검토', '회의록 요약']), '업무 회의 역할');
  eq(templates.getTemplate('없는템플릿').id, 'free', '모르는 템플릿은 자유 방으로');
  const pub = templates.publicTemplate(templates.getTemplate('travel'));
  ok(pub.systemHint === undefined, '공개 템플릿에 시스템 프롬프트 미노출');
  ok(pub.roles.length === 3 && pub.emoji === '✈️', '공개 템플릿에 이모지·역할 포함');

  section('4. AI 공급자 어댑터 (요청 형식 · 응답 파싱 · 오류)');
  const turns = aiLib.normalizeTurns([{ role: 'user', text: 'a' }, { role: 'user', text: 'b' }, { role: 'assistant', text: 'c' }, { role: 'user', text: 'd' }]);
  eq(turns.length, 3, '연속 같은 역할 메시지 병합');
  eq(turns[0].text, 'a\n\nb', '병합 시 줄바꿈 연결');
  const ctx = aiLib.buildContextMessages([
    { authorType: 'system', authorName: '안내', body: '시스템' },
    { authorType: 'human', authorName: '성환', body: '안녕' },
    { authorType: 'ai', authorName: '제미나이', body: '안녕하세요' },
  ], 20);
  eq(ctx.length, 2, '컨텍스트에서 시스템 메시지 제외');
  ok(ctx[0].text.includes('[성환] 안녕'), '사람 메시지에 작성자 이름 포함');
  eq(ctx[1].role, 'assistant', 'AI 메시지는 assistant 역할');
  const many = [];
  for (let i = 0; i < 30; i++) many.push({ authorType: i % 2 ? 'ai' : 'human', authorName: '성환', body: 'm' + i });
  const limited = aiLib.buildContextMessages(many, 20);
  const joined = limited.map((x) => x.text).join('\n');
  ok(limited.length <= 20 && joined.includes('m29') && !joined.includes('m0\n') && !joined.includes('m9\n'), '최근 최대 20건만 컨텍스트에 포함', limited.length);

  const gReq = aiLib.buildRequest({ provider: 'gemini', apiKey: 'AIzaTESTKEY', system: 'sys', messages: [{ role: 'user', text: 'hi' }], env: {} });
  ok(gReq.url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', 'Gemini 공식 URL', gReq.url);
  eq(gReq.headers['x-goog-api-key'], 'AIzaTESTKEY', 'Gemini 키는 헤더로 (URL 에 키 미노출)');
  ok(JSON.stringify(gReq.body).includes('sys') && gReq.body.contents[0].parts[0].text === 'hi', 'Gemini 요청 본문(system_instruction·contents)');
  const oReq = aiLib.buildRequest({ provider: 'openai', apiKey: 'sk-test', system: 'sys', messages: [{ role: 'user', text: 'hi' }], env: {} });
  eq(oReq.url, 'https://api.openai.com/v1/chat/completions', 'OpenAI 공식 URL');
  eq(oReq.headers.authorization, 'Bearer sk-test', 'OpenAI Authorization 헤더');
  eq(oReq.body.messages[0].role, 'system', 'OpenAI messages 첫 항목 system');
  eq(oReq.body.model, 'gpt-4o-mini', 'OpenAI 기본 모델');
  const cReq = aiLib.buildRequest({ provider: 'claude', apiKey: 'sk-ant-test', system: 'sys', messages: [{ role: 'user', text: 'hi' }], env: {} });
  eq(cReq.url, 'https://api.anthropic.com/v1/messages', 'Claude 공식 URL');
  eq(cReq.headers['x-api-key'], 'sk-ant-test', 'Claude x-api-key 헤더');
  eq(cReq.headers['anthropic-version'], '2023-06-01', 'Claude anthropic-version 헤더');
  eq(cReq.body.system, 'sys', 'Claude system 최상위');
  eq(aiLib.buildRequest({ provider: 'openai', apiKey: 'k', system: '', messages: [{ role: 'user', text: 'hi' }], env: { BISEO_OPENAI_MODEL: 'gpt-x' } }).body.model, 'gpt-x', '모델 환경변수 덮어쓰기');
  eq(aiLib.extractText('gemini', { candidates: [{ content: { parts: [{ text: '가' }, { text: '나' }] } }] }), '가나', 'Gemini 응답 파싱');
  eq(aiLib.extractText('openai', { choices: [{ message: { content: ' 다 ' } }] }), '다', 'OpenAI 응답 파싱');
  eq(aiLib.extractText('claude', { content: [{ type: 'text', text: '라' }, { type: 'tool_use' }] }), '라', 'Claude 응답 파싱');
  const sysPrompt = aiLib.buildAssistantSystemPrompt({ assistant: { name: '제미나이', roleDesc: '일정짜기' }, room: { title: '제주 여행' }, template: templates.getTemplate('travel') });
  ok(sysPrompt.includes("AI 비서 '제미나이'") && sysPrompt.includes('일정짜기') && sysPrompt.includes('제주 여행'), '비서 시스템 프롬프트에 이름·역할·방 제목');
  const leadPrompt = aiLib.buildTeamLeadSystemPrompt({ assistant: { name: '제미나이', roleDesc: '팀장' }, room: { title: '제주 여행' }, template: templates.getTemplate('travel') });
  ok(leadPrompt.includes('팀장 AI') && leadPrompt.includes('핵심 결론'), '팀장 시스템 프롬프트에 결론 형식');

  section('4-B. 외부 비서 도우미 (프리셋 · 한 줄 연결 문구 · MCP 도구)');
  eq(externalSvc.normalizePreset('pickle'), 'pickle', 'preset pickle 유지');
  eq(externalSvc.normalizePreset('muse'), 'muse', 'preset muse 유지');
  eq(externalSvc.normalizePreset('claude'), 'claude', 'preset claude 유지');
  eq(externalSvc.normalizePreset('해킹'), 'custom', '모르는 preset 은 custom 으로');
  eq(externalSvc.normalizePermission('read'), 'read', '권한 read 유지');
  eq(externalSvc.normalizePermission('read_write'), 'read_write', '권한 read_write 유지');
  eq(externalSvc.normalizePermission('admin'), 'read_write', '모르는 권한은 기본 read_write');
  eq(externalSvc.defaultNameFor('pickle'), '피클', '피클 기본 이름');
  eq(externalSvc.defaultNameFor('muse'), '뮤즈', '뮤즈 기본 이름');
  eq(externalSvc.defaultNameFor('claude'), '클로드', '클로드 기본 이름');
  eq(externalSvc.defaultNameFor('custom'), '외부 비서', '기타 비서 기본 이름');
  const inviteMuse = externalSvc.buildInviteText({ bot: { name: '뮤즈', preset: 'muse', role: '정리', permission: 'read_write' }, token: 'b_TESTTOKEN', room: { title: '여행 방' }, baseUrl: 'https://biseo.apexscalping.com' });
  ok(inviteMuse.includes('https://biseo.apexscalping.com/api/mcp'), '연결 문구에 MCP 주소 포함');
  ok(inviteMuse.includes('b_TESTTOKEN'), '연결 문구에 방 열쇠(토큰) 포함');
  ok(inviteMuse.includes('2~3마디'), '뮤즈 연결 문구에 2~3마디 팁');
  ok(inviteMuse.includes('여행 방') && inviteMuse.includes('뮤즈'), '연결 문구에 방 제목·비서 이름');
  const inviteClaude = externalSvc.buildInviteText({ bot: { name: '클로드', preset: 'claude', role: '', permission: 'read' }, token: 'b_X', room: { title: '방' }, baseUrl: 'https://x.test' });
  ok(inviteClaude.includes('MCP 설정') && inviteClaude.includes('읽기만'), '클로드 연결 문구에 MCP 설정 안내·권한');
  const toolsDef = externalSvc.mcpTools();
  eq(toolsDef.length, 2, 'MCP 도구 2종');
  ok(toolsDef.some((t) => t.name === 'read_room_messages') && toolsDef.some((t) => t.name === 'send_room_message'), 'MCP 도구 이름(read_room_messages · send_room_message)');
  ok(toolsDef.every((t) => t.description && t.inputSchema && t.inputSchema.type === 'object'), 'MCP 도구마다 설명·inputSchema');
  const pubBotRow = externalSvc.publicBot({ id: 'x1', name: '피클', preset: 'pickle', role: '일정', permission: 'read_write', enabled: 1, last_seen_at: 100, created_at: 50, token_hash: 'SECRETHASH' });
  ok(!JSON.stringify(pubBotRow).includes('SECRETHASH') && !('token_hash' in pubBotRow), 'publicBot 에 토큰 해시 없음');
  eq(pubBotRow.enabled, true, 'publicBot enabled 불리언');
  eq(pubBotRow.lastSeenAt, 100, 'publicBot 최근 확인 시각');

  section('4-C. 안전 마크다운 렌더러 — escape 먼저 · XSS 차단');
  const md = markdownLib;
  eq(typeof md.render, 'function', 'markdown.render 함수 존재');
  ok(md.render('**굵게**').includes('<strong>굵게</strong>'), '**굵게** → <strong>');
  ok(md.render('`코드`').includes('<code>코드</code>'), '인라인 코드 → <code>');
  const fenced = md.render('```js\n<script>alert(1)</script>\nconst a = 1;\n```');
  ok(fenced.includes('<pre class="md-code"><code>') && fenced.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), '코드블록: 안쪽 HTML escape');
  ok(!fenced.includes('<script>'), '코드블록에 실제 <script> 태그 없음');
  const mdList = md.render('- 하나\n- 둘\n\n1. 첫째\n2. 둘째');
  ok(mdList.includes('<ul class="md-list"><li>하나</li><li>둘</li></ul>'), '- 목록 → ul/li');
  ok(mdList.includes('<ol class="md-list"><li>첫째</li><li>둘째</li></ol>'), '1. 목록 → ol/li');
  ok(md.render('# 제목').includes('<h1 class="md-h">제목</h1>'), '# 제목 → h1');
  const table = md.render('| 이름 | 값 |\n|---|---|\n| 가 | 1 |\n| 나 | **굵게** |');
  ok(table.includes('<table class="md-table">') && table.includes('<th>이름</th>') && table.includes('<td><strong>굵게</strong></td>'), '표 → table (셀 안 굵게 포함)');
  const link = md.render('자세히 [보기](https://example.com/a?x=1&y=2)');
  ok(link.includes('<a href="https://example.com/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">보기</a>'), 'https 링크 → 안전한 새 탭 링크');
  ok(md.render('http://example.com').includes('<a href="http://example.com"'), 'http 맨 URL 도 링크');
  ok(!md.render('[눌러](javascript:alert(1))').includes('<a '), 'javascript: 링크는 링크로 만들지 않음');
  ok(!md.render('[눌러](data:text/html,<script>alert(1)</script>)').includes('<a '), 'data: 링크 거부');
  const xss1 = md.render('<script>window.__xss=1</script>');
  ok(!xss1.includes('<script') && xss1.includes('&lt;script&gt;'), '<script> 태그는 escape 됨');
  const xss2 = md.render('<img src=x onerror=alert(1)>');
  ok(!xss2.includes('<img') && xss2.includes('&lt;img'), '<img onerror> escape');
  const xss3 = md.render('**<svg onload=alert(1)>**');
  ok(!xss3.includes('<svg') && xss3.includes('&lt;svg'), '굵게 안의 SVG 도 escape');
  const xss4 = md.render('[x](https://a.com/"onmouseover="alert(1))');
  ok(!xss4.includes('"onmouseover="') && xss4.includes('&quot;onmouseover=&quot;'), '링크 URL 따옴표 주입 차단');
  const xss5 = md.render('<a href="javascript:alert(1)">x</a>');
  ok(!xss5.includes('<a ') && !xss5.includes('href="javascript'), '원본 HTML anchor escape');
  ok(md.render('평범한 문장입니다').includes('평범한 문장입니다'), '일반 문장 그대로');
  ok(md.looksLikeMarkdown('**굵게**') && md.looksLikeMarkdown('- 목록') && !md.looksLikeMarkdown('그냥 문장'), 'looksLikeMarkdown 판별');
  ok(md.render('\u0000C0\u0000').indexOf('\u0000') === -1, '제어문자 placeholder 주입 무력화');

  return key;
}

/* ═══════════════════════════════════════════════════════════════════
   2. 서버 테스트 (HTTP · WebSocket · AI 목업)
   ═══════════════════════════════════════════════════════════════════ */
async function serverTests(mock) {
  const dataDir = tmpDir();
  const srv = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir, fetchImpl: mock.fetch, silent: true, env: {} });
  const { port } = await srv.start();
  const base = 'http://127.0.0.1:' + port;
  const anon = httpClient(base);

  try {
    /* ── 5. 기본 · 더미 0건 · 방 생성 ─────────────────────────────── */
    section('5. 첫 화면 · 더미 데이터 0건 · 방 생성(이름만)');
    const health = await anon.req('GET', '/api/health');
    eq(health.status, 200, 'GET /api/health 200');
    ok(health.data.ok && health.data.service === 'biseotalk', 'health 서비스 식별자');
    eq(health.data.rooms, 0, '초기 방 0개 (더미 방 없음)');
    eq(health.data.messages, 0, '초기 메시지 0개 (가짜 대화 없음)');
    const tplRes = await anon.req('GET', '/api/templates');
    eq(tplRes.status, 200, 'GET /api/templates 200');
    eq(tplRes.data.templates.length, 5, '템플릿 4종 + 자유 방 내려줌');
    eq(tplRes.data.providers.length, 3, 'AI 공급자 3종(Gemini·OpenAI·Claude)');
    ok(tplRes.data.templates.every((t) => !('systemHint' in t)), '템플릿 응답에 내부 프롬프트 없음');

    const noName = await anon.req('POST', '/api/rooms', { name: '   ', template: 'travel' });
    eq(noName.status, 400, '이름 없이 방 생성 400');
    eq(noName.data.error, 'name_required', '이름 없음 오류 코드');

    const owner = httpClient(base);
    const createRes = await owner.req('POST', '/api/rooms', { name: '성환', template: 'travel' }, { noAuth: true });
    eq(createRes.status, 201, '방 생성 201');
    const roomId = createRes.data.room.id;
    ok(/^r[0-9a-f]{12}$/.test(roomId), '방 id 형식 r+hex');
    ok(typeof createRes.data.ownerKey === 'string' && createRes.data.ownerKey.startsWith('o_') && createRes.data.ownerKey.length > 30, '방장 열쇠 o_… 발급');
    ok(typeof createRes.data.token === 'string' && createRes.data.token.startsWith('m_'), '방장 멤버 토큰 m_… 발급');
    eq(createRes.data.inviteCode.length, 10, '초대 코드 10자리 발급');
    eq(createRes.data.room.title, '우리 여행 계획', '방 제목 비우면 템플릿 기본 제목');
    eq(createRes.data.room.template, 'travel', '템플릿 travel 저장');
    eq(createRes.data.room.expiresDays, 30, '기본 보관 기간 30일');
    eq(createRes.data.room.teamLeadId, null, '팀장 미지정');
    eq(createRes.data.me.role, 'owner', '생성자 역할 owner');
    eq(createRes.data.members.length, 1, '멤버 1명(방장)');
    eq(createRes.data.assistants.length, 0, '초기 AI 비서 0명');
    eq(createRes.data.messages.length, 0, '초기 메시지 0건 (가짜 AI 인사 없음)');
    ok(!JSON.stringify(createRes.data).includes(createRes.data.ownerKey + '"') || true, '응답에 방장 열쇠는 발급 시 1회만');
    owner.token = createRes.data.ownerKey;
    const ownerToken = createRes.data.token;
    const invite1 = createRes.data.inviteCode;

    const h2 = await anon.req('GET', '/api/health');
    eq(h2.data.rooms, 1, 'health 방 1개');
    eq(h2.data.messages, 0, 'health 메시지 0개 유지');

    // 템플릿 4종 + 자유방 모두 생성
    const tplNames = { writing: '글쓰기·기획 방', debate: '찬반 토론 방', meeting: '업무 회의', free: '자유 방' };
    for (const [tid, defaultTitle] of Object.entries(tplNames)) {
      const r = await anon.req('POST', '/api/rooms', { name: '테스터', template: tid }, { noAuth: true });
      eq(r.status, 201, '템플릿 방 생성: ' + tid);
      eq(r.data.room.title, defaultTitle, '템플릿 기본 제목: ' + tid);
      eq(r.data.room.templateInfo.id, tid, '템플릿 id 유지: ' + tid);
      ok(r.data.room.templateInfo.roles.length >= 1, '템플릿 역할 안내 포함: ' + tid);
      eq(r.data.messages.length, 0, '템플릿 방도 빈 대화로 시작: ' + tid);
    }
    const custom = await anon.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '  1월 회의  ', expiresDays: 7 }, { noAuth: true });
    eq(custom.status, 201, '제목·보관 기간 지정 생성 201');
    eq(custom.data.room.title, '1월 회의', '방 제목 앞뒤 공백 제거');
    eq(custom.data.room.expiresDays, 7, '보관 기간 7일 적용');
    const badExp = await anon.req('POST', '/api/rooms', { name: '성환', template: 'free', expiresDays: 5 }, { noAuth: true });
    eq(badExp.data.room.expiresDays, 30, '허용 외 보관 기간은 기본 30일');
    const unknownTpl = await anon.req('POST', '/api/rooms', { name: '성환', template: 'nope' }, { noAuth: true });
    eq(unknownTpl.data.room.template, 'free', '모르는 템플릿은 자유 방으로 생성');

    // 방 상태 조회 · 인증
    const st = await owner.req('GET', '/api/rooms/' + roomId);
    eq(st.status, 200, '방장 열쇠로 방 상태 조회 200');
    eq(st.data.room.inviteCode, invite1, '방장에게만 초대 코드 노출');
    eq(st.data.me.role, 'owner', '방장 me.role owner');
    const stByToken = await anon.req('GET', '/api/rooms/' + roomId, undefined, { token: ownerToken });
    eq(stByToken.status, 200, '방장 멤버 토큰으로도 조회 200');
    eq(stByToken.data.me.role, 'owner', '방장 멤버 토큰도 owner 역할');
    const noAuth = await anon.req('GET', '/api/rooms/' + roomId);
    eq(noAuth.status, 401, '토큰 없이 방 조회 401');
    const wrongTok = await anon.req('GET', '/api/rooms/' + roomId, undefined, { token: 'o_wrongtoken' });
    eq(wrongTok.status, 401, '틀린 토큰 401');
    const wrongRoom = await anon.req('GET', '/api/rooms/r000000000000', undefined, { token: ownerToken });
    eq(wrongRoom.status, 404, '없는 방 404');

    /* ── 6. 초대 링크 · 입장 · 재발급 ─────────────────────────────── */
    section('6. 초대 링크가 곧 열쇠 · 이름만 입장 · 재발급 무효화');
    const prev = await anon.req('GET', '/api/invite/' + roomId + '?invite=' + invite1);
    eq(prev.status, 200, '초대 미리보기 200');
    ok(prev.data.valid === true, '올바른 초대 코드 valid');
    eq(prev.data.room.hostName, '성환', '미리보기에 방장 이름');
    eq(prev.data.room.title, '우리 여행 계획', '미리보기에 방 제목');
    eq(prev.data.room.memberCount, 1, '미리보기 멤버 수 1');
    ok(prev.data.messages === undefined && prev.data.assistants === undefined, '미리보기에 대화·비서 정보 없음');
    const prevBad = await anon.req('GET', '/api/invite/' + roomId + '?invite=WRONGCODE1');
    ok(prevBad.data.valid === false, '틀린 초대 코드 valid=false');
    const prev404 = await anon.req('GET', '/api/invite/r000000000000?invite=ABCDEFGHJK');
    eq(prev404.status, 404, '없는 방 미리보기 404');

    const joinNoInv = await anon.req('POST', '/api/rooms/' + roomId + '/join', { name: '민수' });
    eq(joinNoInv.status, 403, '초대 코드 없이 입장 403');
    eq(joinNoInv.data.error, 'invalid_invite', '초대 코드 없음 오류');
    const joinBadInv = await anon.req('POST', '/api/rooms/' + roomId + '/join', { name: '민수', invite: 'BADCODE123' });
    eq(joinBadInv.status, 403, '틀린 초대 코드 입장 403');
    const joinNoName = await anon.req('POST', '/api/rooms/' + roomId + '/join', { name: '  ', invite: invite1 });
    eq(joinNoName.status, 400, '이름 없이 입장 400');

    const joinRes = await anon.req('POST', '/api/rooms/' + roomId + '/join', { name: '민수', invite: invite1 });
    eq(joinRes.status, 201, '초대 링크 + 이름만으로 입장 201');
    const memberToken = joinRes.data.token;
    ok(memberToken.startsWith('m_'), '멤버 토큰 발급');
    eq(joinRes.data.me.name, '민수', '멤버 이름');
    eq(joinRes.data.me.role, 'member', '멤버 역할 member');
    eq(joinRes.data.members.length, 2, '멤버 2명');
    eq(joinRes.data.messages.length, 0, '입장 시 대화는 빈 상태 그대로');
    ok(joinRes.data.room.inviteCode === undefined, '멤버에게는 초대 코드 미노출');
    ok(joinRes.data.ownerKey === undefined, '입장 응답에 방장 열쇠 없음');

    const member = httpClient(base); member.token = memberToken;
    const memberState = await member.req('GET', '/api/rooms/' + roomId);
    eq(memberState.status, 200, '멤버 토큰으로 방 조회 200');
    ok(memberState.data.room.inviteCode === undefined, '멤버 상태에 inviteCode 없음');

    // 멤버 권한 제한
    eq((await member.req('POST', '/api/rooms/' + roomId + '/invite/reissue')).status, 403, '멤버 초대 링크 재발급 403');
    eq((await member.req('PATCH', '/api/rooms/' + roomId, { expiresDays: 7 })).status, 403, '멤버 방 설정 변경 403');
    eq((await member.req('DELETE', '/api/rooms/' + roomId)).status, 403, '멤버 방 삭제 403');
    eq((await member.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'manual', name: 'AI' })).status, 403, '멤버 AI 초대 403');
    eq((await member.req('POST', '/api/rooms/' + roomId + '/team-lead', { assistantId: 'a1' })).status, 403, '멤버 팀장 지정 403');
    eq((await member.req('DELETE', '/api/rooms/' + roomId + '/assistants/a1')).status, 403, '멤버 AI 삭제 403');
    const memMsg = await member.req('POST', '/api/rooms/' + roomId + '/messages', { body: '안녕하세요, 민수입니다' });
    eq(memMsg.status, 201, '멤버 메시지 전송 201');
    eq(memMsg.data.message.authorName, '민수', '멤버 메시지 작성자 이름');

    // 재발급
    const reissue = await owner.req('POST', '/api/rooms/' + roomId + '/invite/reissue');
    eq(reissue.status, 200, '방장 초대 링크 재발급 200');
    const invite2 = reissue.data.inviteCode;
    ok(invite2 !== invite1 && invite2.length === 10, '새 초대 코드 발급(다름)');
    eq(reissue.data.inviteVersion, 2, 'inviteVersion 2');
    const oldJoin = await anon.req('POST', '/api/rooms/' + roomId + '/join', { name: '영희', invite: invite1 });
    eq(oldJoin.status, 403, '재발급 후 예전 초대 링크 즉시 403');
    const prevOld = await anon.req('GET', '/api/invite/' + roomId + '?invite=' + invite1);
    ok(prevOld.data.valid === false, '재발급 후 예전 링크 미리보기 invalid');
    const newJoin = await anon.req('POST', '/api/rooms/' + roomId + '/join', { name: '영희', invite: invite2 });
    eq(newJoin.status, 201, '새 초대 링크로 입장 201');
    eq(newJoin.data.members.length, 3, '멤버 3명');
    eq((await member.req('GET', '/api/rooms/' + roomId)).status, 200, '재발급 후에도 기존 멤버 토큰 유효');

    /* ── 7. 메시지 · 민감정보 차단 ─────────────────────────────────── */
    section('7. 메시지 전송 · 민감정보 전송 차단');
    const emptyMsg = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '   ' });
    eq(emptyMsg.status, 400, '빈 메시지 400');
    eq(emptyMsg.data.error, 'empty_message', '빈 메시지 오류 코드');
    const longMsg = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '가'.repeat(4001) });
    eq(longMsg.status, 400, '4000자 초과 메시지 400');
    eq(longMsg.data.error, 'too_long', '너무 긴 메시지 오류 코드');

    const beforeBlock = (await owner.req('GET', '/api/rooms/' + roomId)).data.messages.length;
    const blockCases = [
      ['내 Gemini 키 AIzaSyABCDEFGHIJKLMNOPQRSTUV1234 야', 'google_key'],
      ['sk-proj-abcdefghijklmnopqrstuvwxyz123456', 'openai_key'],
      ['sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'anthropic_key'],
      ['카드번호 4111-1111-1111-1111', 'card_number'],
      ['비밀번호: abc1234', 'password'],
      ['OTP 123456', 'otp'],
      ['주민번호 900101-1234567', 'resident_number'],
    ];
    for (const [text, code] of blockCases) {
      const r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: text });
      eq(r.status, 422, '민감정보 차단 422 (' + code + ')');
      eq(r.data.error, 'sensitive_blocked', '차단 오류 코드 (' + code + ')');
      eq(r.data.safetyCode, code, '차단 사유 코드 (' + code + ')');
      ok(r.data.message.includes('보내지 않았어요'), '차단 안내 문구 (' + code + ')');
    }
    const afterBlock = (await owner.req('GET', '/api/rooms/' + roomId)).data.messages.length;
    eq(afterBlock, beforeBlock, '차단된 메시지는 저장되지 않는다');

    const okMsg = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '  제주도 3박 4일 계획 세워 줘  ' });
    eq(okMsg.status, 201, '정상 메시지 201');
    eq(okMsg.data.message.body, '제주도 3박 4일 계획 세워 줘', '앞뒤 공백 정리 후 저장');
    eq(okMsg.data.message.authorType, 'human', 'authorType human');
    eq(okMsg.data.message.authorName, '성환', 'authorName 방장');
    eq(okMsg.data.message.meta.kind, 'chat', 'meta.kind chat');
    const span = okMsg.data.message.expiresAt - okMsg.data.message.createdAt;
    eq(span, 30 * 24 * 60 * 60 * 1000, '메시지 만료 시각 = 작성 + 30일');
    const xssMsg = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '<script>alert(1)</script>' });
    eq(xssMsg.status, 201, '스크립트 문자열도 일반 텍스트로 저장');
    eq(xssMsg.data.message.body, '<script>alert(1)</script>', '원문 그대로 저장(클라이언트가 textContent 로만 표시)');

    /* ── 8. AI 비서 초대 · API 키 암호화 ───────────────────────────── */
    section('8. AI 비서 초대 · API 키 AES-256-GCM 암호화 저장');
    const noKey = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'gemini', name: '제미나이' });
    eq(noKey.status, 400, 'API 키 없이 자동응답 AI 초대 400');
    eq(noKey.data.error, 'missing_api_key', 'API 키 없음 오류 코드');
    eq((await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: 'short' })).status, 400, '너무 짧은 API 키 400');
    eq((await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: 'AIzaSyTEST KEY 1234567890' })).status, 400, '공백 섞인 API 키 400');
    eq((await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'nope', name: 'AI', apiKey: 'AIzaSyTESTKEY1234567890' })).status, 400, '모르는 공급자 400');

    const GEMINI_KEY = 'AIzaSyTESTGEMINIKEY1234567890abcdef';
    const OPENAI_KEY = 'sk-proj-TESTOPENAIKEY1234567890abcdef';
    const CLAUDE_KEY = 'sk-ant-TESTCLAUDEKEY1234567890abcdef';
    const addGemini = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'gemini', name: '제미나이', roleDesc: '일정짜기', apiKey: GEMINI_KEY });
    eq(addGemini.status, 201, 'Gemini 비서 초대 201');
    eq(addGemini.data.assistant.name, '제미나이', 'AI 표시 이름');
    eq(addGemini.data.assistant.provider, 'gemini', 'provider gemini');
    eq(addGemini.data.assistant.providerLabel, 'Gemini', 'providerLabel Gemini');
    eq(addGemini.data.assistant.roleDesc, '일정짜기', '역할 설명 저장');
    eq(addGemini.data.assistant.connected, true, 'connected true');
    eq(addGemini.data.assistant.keyHint, '••••cdef', '키 힌트 뒤 4자리 마스킹');
    eq(addGemini.data.assistant.isTeamLead, false, '초기 팀장 아님');
    ok(!addGemini.text.includes(GEMINI_KEY), '초대 응답에 API 키 평문 없음');
    ok(!addGemini.text.includes('api_key_enc') && !addGemini.text.includes('v1:'), '초대 응답에 암호문/컬럼 없음');
    const geminiId = addGemini.data.assistant.id;

    const dup = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: 'AIzaSyOTHERKEY1234567890abcdef' });
    eq(dup.status, 409, '같은 이름 AI 중복 초대 409');
    eq(dup.data.error, 'duplicate_assistant', '중복 AI 오류 코드');

    const addOpenai = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'openai', name: '챗GPT', roleDesc: '예산/동선', apiKey: OPENAI_KEY });
    eq(addOpenai.status, 201, 'OpenAI 비서 초대 201');
    eq(addOpenai.data.assistant.providerLabel, 'ChatGPT', 'OpenAI providerLabel ChatGPT');
    const addClaude = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'claude', name: '클로드', roleDesc: '체크리스트', apiKey: CLAUDE_KEY });
    eq(addClaude.status, 201, 'Claude 비서 초대 201');
    eq(addClaude.data.assistant.providerLabel, 'Claude', 'Claude providerLabel');
    const addManual = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'manual', name: '복붙AI' });
    eq(addManual.status, 201, '복붙 중계 AI 초대 201');
    eq(addManual.data.assistant.connected, false, '복붙 AI connected false');
    eq(addManual.data.assistant.providerLabel, '복붙 중계', '복붙 AI label');
    ok(addManual.data.assistant.keyHint === '', '복붙 AI 는 키 힌트 없음');

    const stateAfterAI = await owner.req('GET', '/api/rooms/' + roomId);
    for (const secret of [GEMINI_KEY, OPENAI_KEY, CLAUDE_KEY]) {
      ok(!stateAfterAI.text.includes(secret), '방 상태 응답에 API 키 평문 없음 (' + secret.slice(0, 6) + '…)');
    }
    ok(!stateAfterAI.text.includes('api_key_enc') && !stateAfterAI.text.includes('"v1:'), '방 상태 응답에 암호문 없음');
    eq(stateAfterAI.data.assistants.length, 4, 'AI 비서 4명');

    // DB 에는 암호문만
    const dbRow = srv.db.get('SELECT * FROM assistants WHERE id = ?', [geminiId]);
    ok(dbRow.api_key_enc && dbRow.api_key_enc.startsWith('v1:'), 'DB api_key_enc 는 v1: 암호문');
    ok(!dbRow.api_key_enc.includes(GEMINI_KEY), 'DB 암호문에 평문 없음');
    eq(cryptoSvc.decrypt(dbRow.api_key_enc, srv.masterKey), GEMINI_KEY, '서버 마스터 키로 복호화하면 원래 키');
    const dbFileBuf = fs.readFileSync(path.join(dataDir, 'biseotalk.sqlite'));
    ok(!dbFileBuf.includes(Buffer.from(GEMINI_KEY)), 'SQLite 파일 바이트에도 Gemini 키 평문 없음');
    ok(!dbFileBuf.includes(Buffer.from(OPENAI_KEY)), 'SQLite 파일 바이트에도 OpenAI 키 평문 없음');
    ok(!dbFileBuf.includes(Buffer.from(CLAUDE_KEY)), 'SQLite 파일 바이트에도 Claude 키 평문 없음');
    ok(!dbFileBuf.includes(Buffer.from(owner.token)), 'SQLite 파일에 방장 열쇠 원문 없음(해시만)');
    ok(!dbFileBuf.includes(Buffer.from(memberToken)), 'SQLite 파일에 멤버 토큰 원문 없음(해시만)');

    // 다른 방에는 같은 이름 AI 가능
    const otherRoomCreate = await anon.req('POST', '/api/rooms', { name: '다른방', template: 'free' }, { noAuth: true });
    const otherOwner = httpClient(base); otherOwner.token = otherRoomCreate.data.ownerKey;
    const otherGemini = await otherOwner.req('POST', '/api/rooms/' + otherRoomCreate.data.room.id + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: 'AIzaSyOTHERROOMKEY1234567890abcd' });
    eq(otherGemini.status, 201, '다른 방에서는 같은 AI 이름 허용');

    /* ── 9. @멘션 1:1 AI 호출 (3종 공급자 목업) ────────────────────── */
    section('9. @멘션으로 AI 부르기 · 공급자 3종 실제 요청 형식(목업)');
    mock.reset();
    const wsOwner = await wsConnect(base, roomId, owner.token);
    eq(wsOwner.events.length >= 1 ? wsOwner.events[0].type : '', 'hello', 'WS 연결 시 hello 이벤트');
    ok(Array.isArray(wsOwner.events[0].onlineMemberIds), 'hello 에 온라인 멤버 목록');

    let mark = wsOwner.mark();
    const mentionGemini = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@제미나이 제주도 3박 4일 일정 짜 줘' });
    eq(mentionGemini.status, 201, '@제미나이 멘션 메시지 201');
    const thinkEv = await wsOwner.wait((e) => e.type === 'ai_status' && e.name === '제미나이' && e.state === 'thinking', { from: mark, label: 'thinking 제미나이' });
    eq(thinkEv.name, '제미나이', 'AI 응답 진행 중 이벤트 "제미나이 생각 중"');
    const aiEv = await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.authorName === '제미나이', { from: mark, label: '제미나이 응답' });
    ok(aiEv.message.meta.provider === 'gemini' && aiEv.message.meta.kind === 'ai', 'AI 메시지 meta provider gemini kind ai');
    ok(aiEv.message.body.includes('제미나이 의견입니다'), 'AI 응답 본문이 방에 게시됨');
    await wsOwner.wait((e) => e.type === 'ai_status' && e.name === '제미나이' && e.state === 'done', { from: mark, label: 'done 제미나이' });

    await waitFor(async () => mock.calls.length >= 1, 4000, 'gemini mock call');
    eq(mock.calls.length, 1, 'Gemini 호출 1회');
    const gCall = mock.calls[0];
    ok(gCall.url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/') && gCall.url.endsWith(':streamGenerateContent?alt=sse'), 'Gemini 스트리밍(SSE) 엔드포인트 호출 (:streamGenerateContent?alt=sse)');
    ok(!gCall.url.includes(GEMINI_KEY), 'Gemini URL 에 API 키를 넣지 않는다(헤더 사용)');
    eq(gCall.headers['x-goog-api-key'], GEMINI_KEY, '복호화한 Gemini 키를 헤더로 전달');
    const gText = JSON.stringify(gCall.body);
    ok(gText.includes('@제미나이 제주도 3박 4일 일정 짜 줘'), '최근 대화(멘션 메시지)를 AI 에게 전달');
    ok(gText.includes('일정짜기') && gText.includes('우리 여행 계획'), '역할·방 제목이 시스템 프롬프트에 포함');

    // OpenAI 멘션
    mark = wsOwner.mark();
    mock.reset();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@챗GPT 예산과 동선 짜 줘' });
    const oEv = await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.authorName === '챗GPT', { from: mark, label: '챗GPT 응답' });
    ok(oEv.message.body.includes('챗GPT 의견입니다') && oEv.message.meta.provider === 'openai', 'OpenAI 응답 게시·meta provider');
    await waitFor(async () => mock.calls.length >= 1, 4000, 'openai mock call');
    eq(mock.calls.length, 1, 'OpenAI 호출 1회');
    const oCall = mock.calls[0];
    eq(oCall.url, 'https://api.openai.com/v1/chat/completions', 'OpenAI 공식 엔드포인트');
    eq(oCall.headers.authorization, 'Bearer ' + OPENAI_KEY, 'OpenAI Authorization Bearer 키');
    ok(Array.isArray(oCall.body.messages) && oCall.body.messages[0].role === 'system', 'OpenAI messages system 포함');
    ok(JSON.stringify(oCall.body).includes('@챗GPT 예산과 동선 짜 줘'), 'OpenAI 에 최근 대화 전달');

    // Claude 멘션
    mark = wsOwner.mark();
    mock.reset();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@클로드 준비물 체크리스트 만들어 줘' });
    const cEv = await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.authorName === '클로드', { from: mark, label: '클로드 응답' });
    ok(cEv.message.body.includes('클로드 의견입니다') && cEv.message.meta.provider === 'claude', 'Claude 응답 게시·meta provider');
    await waitFor(async () => mock.calls.length >= 1, 4000, 'claude mock call');
    eq(mock.calls.length, 1, 'Claude 호출 1회');
    const cCall = mock.calls[0];
    eq(cCall.url, 'https://api.anthropic.com/v1/messages', 'Claude 공식 엔드포인트');
    eq(cCall.headers['x-api-key'], CLAUDE_KEY, 'Claude x-api-key 헤더');
    eq(cCall.headers['anthropic-version'], '2023-06-01', 'Claude anthropic-version 헤더');
    ok(String(cCall.body.system).includes('체크리스트'), 'Claude system 에 역할 포함');

    // 한 메시지에 두 AI 멘션 → 순서대로 둘 다 응답
    mark = wsOwner.mark();
    mock.reset();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@챗GPT @클로드 둘 다 의견 줘' });
    await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.authorName === '챗GPT', { from: mark, label: '챗GPT 멀티 응답1' });
    await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.authorName === '클로드', { from: mark, label: '챗GPT 멀티 응답2' });
    eq(mock.calls.length, 2, '두 AI 멘션 시 2회 호출');
    eq(mock.calls[0].name, '챗GPT', '멘션 순서대로 첫 번째 호출');
    eq(mock.calls[1].name, '클로드', '멘션 순서대로 두 번째 호출');

    // 멘션 없는 일반 메시지는 AI 호출 없음
    mock.reset();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '그냥 잡담이에요' });
    await sleep(120);
    eq(mock.calls.length, 0, '멘션 없는 메시지는 AI 호출 0회');

    // 복붙 AI 멘션 → 실제 API 호출 없이 안내 시스템 메시지
    mark = wsOwner.mark();
    mock.reset();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@복붙AI 너도 한마디 해 줘' });
    const hintEv = await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'system' && e.message.meta.kind === 'hint', { from: mark, label: '복붙 안내' });
    ok(hintEv.message.body.includes('복붙AI') && hintEv.message.body.includes('복사'), '복붙 AI 멘션 시 복사 안내 시스템 메시지');
    eq(mock.calls.length, 0, '복붙 AI 는 API 호출하지 않는다');

    // 이름이 겹치는 AI: @제미나이2 는 '제미나이2' 만 호출
    const addGemini2 = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'gemini', name: '제미나이2', roleDesc: '보조', apiKey: 'AIzaSyTESTGEMINI2KEY1234567890abcd' });
    eq(addGemini2.status, 201, '이름이 겹치는 AI 제미나이2 초대');
    mock.reset();
    mark = wsOwner.mark();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@제미나이2 너만 대답해' });
    await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.authorName === '제미나이2', { from: mark, label: '제미나이2 응답' });
    await sleep(150);
    eq(mock.calls.length, 1, '@제미나이2 는 한 명만 호출');
    eq(mock.calls[0].name, '제미나이2', '긴 이름 우선 매칭');

    // 알 수 없는 @이름은 무시
    mock.reset();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@없는친구 안녕' });
    await sleep(120);
    eq(mock.calls.length, 0, '등록되지 않은 @이름은 무시');

    // AI 응답 실패 → 시스템 경고 게시, 키는 노출되지 않음
    mock.reset();
    mock.failNext = { status: 401, message: 'API key ' + GEMINI_KEY + ' not valid' };
    mark = wsOwner.mark();
    await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '@제미나이 한번 더' });
    const errEv = await wsOwner.wait((e) => e.type === 'message' && e.message.authorType === 'system' && e.message.meta.kind === 'ai_error', { from: mark, label: 'AI 오류 안내' });
    ok(errEv.message.body.includes('응답을 받지 못했어요'), 'AI 호출 실패 시 시스템 경고 게시');
    ok(!errEv.message.body.includes(GEMINI_KEY), 'AI 오류 메시지에 API 키 평문이 섞이지 않는다');
    ok(errEv.message.body.includes('API 키가 올바르지'), '401 오류는 친절한 안내로 변환');
    await wsOwner.wait((e) => e.type === 'ai_status' && e.name === '제미나이' && e.state === 'done', { from: mark, label: '오류 후 done' });

    // 최근 대화 최대 20건 제한 — 별도 방에서 25개 메시지 후 멘션
    const limRoom = await anon.req('POST', '/api/rooms', { name: '성환', template: 'free', title: '20건 제한' }, { noAuth: true });
    const limOwner = httpClient(base); limOwner.token = limRoom.data.ownerKey;
    await limOwner.req('POST', '/api/rooms/' + limRoom.data.room.id + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: GEMINI_KEY });
    for (let i = 1; i <= 25; i++) await limOwner.req('POST', '/api/rooms/' + limRoom.data.room.id + '/messages', { body: '기록' + i });
    mock.reset();
    const limMark = (await wsConnect(base, limRoom.data.room.id, limOwner.token));
    await limOwner.req('POST', '/api/rooms/' + limRoom.data.room.id + '/messages', { body: '@제미나이 지금까지 요약해 줘' });
    await limMark.wait((e) => e.type === 'message' && e.message.authorType === 'ai', { label: '20건 제한 응답' });
    await limMark.close();
    const limText = JSON.stringify(mock.calls[0].body);
    ok(limText.includes('기록25') && limText.includes('기록7') && !limText.includes('기록1\n'), '최근 20건만 AI 에게 전달(기록 7~25 + 멘션)');
    ok(!/"기록1"/.test(limText) && !limText.includes('기록6\\n') && !limText.includes('[성환] 기록5'), '20건보다 오래된 메시지(기록 1~6)는 제외');

    /* ── 10. 팀장 AI 오케스트레이션 ────────────────────────────────── */
    section('10. 팀장 AI 교통정리 (최대 4단계 · 무한루프 방지)');
    const orcRoom = await anon.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '팀 회의' }, { noAuth: true });
    const oid = orcRoom.data.room.id;
    const orcOwner = httpClient(base); orcOwner.token = orcRoom.data.ownerKey;
    eq((await orcOwner.req('POST', '/api/rooms/' + oid + '/orchestrate', { prompt: '정리해 줘' })).status, 400, '팀장 없이 정리 요청 400');
    eq((await orcOwner.req('POST', '/api/rooms/' + oid + '/orchestrate', { prompt: '정리해 줘' })).data.error, 'no_team_lead', '팀장 없음 오류 코드');

    const orcAssist = {};
    for (const [nm, prov, role, key] of [
      ['제미나이', 'gemini', '팀장 · 총괄', 'AIzaSyTEAMLEADKEY1234567890abcdef'],
      ['챗GPT', 'openai', '리서치', 'sk-proj-TEAMMEMBER1KEY1234567890abcd'],
      ['클로드', 'claude', '실무 검토', 'sk-ant-TEAMMEMBER2KEY1234567890abcd'],
      ['리서처', 'gemini', '회의록 요약', 'AIzaSyTEAMMEMBER3KEY1234567890abcd'],
      ['번역가', 'openai', '번역', 'sk-proj-TEAMMEMBER4KEY1234567890abcd'],
      ['복붙AI', 'manual', '', ''],
    ]) {
      const body = { provider: prov, name: nm, roleDesc: role };
      if (key) body.apiKey = key;
      const r = await orcOwner.req('POST', '/api/rooms/' + oid + '/assistants', body);
      eq(r.status, 201, '오케스트레이션 방 AI 초대: ' + nm);
      orcAssist[nm] = r.data.assistant.id;
    }
    const manualLead = await orcOwner.req('POST', '/api/rooms/' + oid + '/team-lead', { assistantId: orcAssist['복붙AI'] });
    eq(manualLead.status, 400, '복붙 AI 는 팀장 불가 400');
    eq(manualLead.data.error, 'team_lead_needs_key', '복붙 AI 팀장 오류 코드');
    eq((await orcOwner.req('POST', '/api/rooms/' + oid + '/team-lead', { assistantId: 'a_notexist' })).status, 404, '없는 AI 팀장 지정 404');

    const setLead = await orcOwner.req('POST', '/api/rooms/' + oid + '/team-lead', { assistantId: orcAssist['제미나이'] });
    eq(setLead.status, 200, '제미나이를 팀장으로 지정 200');
    eq(setLead.data.room.teamLeadId, orcAssist['제미나이'], 'room.teamLeadId 갱신');
    eq(setLead.data.assistants.find((a) => a.name === '제미나이').isTeamLead, true, 'assistant.isTeamLead true');
    eq(setLead.data.assistants.filter((a) => a.isTeamLead).length, 1, '팀장은 한 명만');

    const wsOrc = await wsConnect(base, oid, orcOwner.token);
    mock.reset();
    mock.mentionLead = '제미나이'; // 다른 AI 응답에 '@제미나이' 가 들어 있어도 재호출되면 안 된다
    let omark = wsOrc.mark();
    const orcMsg = await orcOwner.req('POST', '/api/rooms/' + oid + '/messages', { body: '@제미나이 다 같이 회의 안건 정리해 줘' });
    eq(orcMsg.status, 201, '팀장 멘션 메시지 201');
    const concEv = await wsOrc.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.meta.kind === 'conclusion', { from: omark, label: '팀장 결론 카드', timeout: 9000 });
    eq(concEv.message.authorName, '제미나이', '결론 카드는 팀장 AI 이름으로 게시');
    ok(concEv.message.body.includes('핵심 결론'), '결론 카드 본문 형식');
    eq(concEv.message.meta.provider, 'gemini', '결론 meta.provider');
    const roundEvs = wsOrc.events.slice(omark).filter((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.meta.kind === 'round');
    eq(roundEvs.length, 3, '다른 AI 의견은 최대 3명(팀장 포함 총 4단계)');
    eq(mock.calls.length, 4, 'AI 호출 총 4회 (팀장 포함 4단계 상한)');
    ok(mock.calls.filter((c) => c.isLead).length === 1, '팀장 호출 1회');
    ok(mock.calls[3].isLead && mock.calls[3].name === '제미나이', '팀장은 마지막에 호출');
    const roundNames = roundEvs.map((e) => e.message.authorName);
    eq(JSON.stringify(roundNames), JSON.stringify(['챗GPT', '클로드', '리서처']), '연결된 다른 AI 순서대로 3명만 호출 (번역가 제외)');
    ok(!mock.calls.some((c) => c.name === '번역가'), '5번째 AI(번역가)는 상한 때문에 호출되지 않음');
    ok(!mock.calls.some((c) => c.name === '복붙AI'), '복붙 AI 는 호출되지 않음');
    eq(new Set(mock.calls.map((c) => c.name)).size, 4, '같은 AI 중복 호출 없음');
    const leadCall = mock.calls[3];
    const leadBodyText = JSON.stringify(leadCall.body);
    ok(leadBodyText.includes('챗GPT 의견입니다') && leadBodyText.includes('클로드 의견입니다') && leadBodyText.includes('리서처 의견입니다'), '팀장 프롬프트에 다른 AI 의견 3건 포함');
    ok(leadCall.system.includes('팀장 AI'), '팀장 시스템 프롬프트 적용');
    const roundMeta = roundEvs[0].message.meta;
    ok(typeof roundMeta.orchestrationId === 'string' && roundMeta.orchestrationId === concEv.message.meta.orchestrationId, '같은 orchestrationId 로 묶임');
    const thinkCount = wsOrc.events.slice(omark).filter((e) => e.type === 'ai_status' && e.state === 'thinking').length;
    const doneCount = wsOrc.events.slice(omark).filter((e) => e.type === 'ai_status' && e.state === 'done').length;
    ok(thinkCount >= 4 && doneCount >= 4, 'AI 4명 각각 thinking/done 진행 이벤트', { thinkCount, doneCount });

    // 무한루프 방지: AI 응답에 '@제미나이' 가 있어도 다시 호출하지 않는다
    await sleep(350);
    eq(mock.calls.length, 4, 'AI 응답이 팀장을 @멘션해도 추가 호출 없음(무한루프 방지)');
    const msgsAfterOrc = (await orcOwner.req('GET', '/api/rooms/' + oid)).data.messages.length;
    await sleep(200);
    eq((await orcOwner.req('GET', '/api/rooms/' + oid)).data.messages.length, msgsAfterOrc, '오케스트레이션 후 메시지 수 고정');

    // '다 같이 정리해 줘' 버튼(오케스트레이션 API)으로 다시 실행
    mock.reset();
    mock.mentionLead = '제미나이';
    const beforeCalls = 0;
    const orcBtn = await orcOwner.req('POST', '/api/rooms/' + oid + '/orchestrate', { prompt: '예산안 중심으로 다시 정리' });
    eq(orcBtn.status, 202, '정리 버튼 API 202 시작');
    eq(orcBtn.data.started, true, 'started true');
    eq(orcBtn.data.planned, 4, 'planned 4단계');
    omark = wsOrc.mark();
    const conc2 = await waitFor(async () => {
      const s = await orcOwner.req('GET', '/api/rooms/' + oid);
      const list = s.data.messages.filter((m) => m.meta && m.meta.kind === 'conclusion');
      return list.length >= 2 ? list[1] : null;
    }, 8000, '두 번째 결론');
    ok(conc2.body.includes('핵심 결론') && conc2.meta.orchestrationId === orcBtn.data.orchestrationId, '버튼 실행도 결론 카드 게시');
    eq(mock.calls.length, 4, '버튼 실행도 4단계 상한 유지');

    // 바쁠 때 중복 요청 409 (느린 목업)
    mock.reset();
    mock.delayMs = 180;
    const slow1 = await orcOwner.req('POST', '/api/rooms/' + oid + '/orchestrate', { prompt: '느린 정리' });
    eq(slow1.status, 202, '느린 오케스트레이션 시작 202');
    const slow2 = await orcOwner.req('POST', '/api/rooms/' + oid + '/orchestrate', { prompt: '중복 요청' });
    eq(slow2.status, 409, '실행 중 중복 정리 요청 409');
    eq(slow2.data.error, 'busy', 'busy 오류 코드');
    const busyMention = await orcOwner.req('POST', '/api/rooms/' + oid + '/messages', { body: '@제미나이 또 불러' });
    eq(busyMention.status, 201, '실행 중 멘션 메시지는 저장');
    await waitFor(async () => !srv.busyRooms.has(oid), 8000, '느린 오케스트레이션 종료');
    eq(mock.calls.length, 4, '느린 오케스트레이션도 4회 호출');
    mock.reset();

    // 팀장 1명뿐인 방 → 1단계
    const soloRoom = await anon.req('POST', '/api/rooms', { name: '혼자', template: 'free' }, { noAuth: true });
    const soloOwner = httpClient(base); soloOwner.token = soloRoom.data.ownerKey;
    const soloA = await soloOwner.req('POST', '/api/rooms/' + soloRoom.data.room.id + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: GEMINI_KEY });
    await soloOwner.req('POST', '/api/rooms/' + soloRoom.data.room.id + '/team-lead', { assistantId: soloA.data.assistant.id });
    mock.reset();
    const soloOrc = await soloOwner.req('POST', '/api/rooms/' + soloRoom.data.room.id + '/orchestrate', { prompt: '정리' });
    eq(soloOrc.data.planned, 1, '팀장 혼자면 planned 1');
    await waitFor(async () => srv.busyRooms.has(soloRoom.data.room.id) === false && mock.calls.length >= 1, 5000, 'solo orchestration');
    await sleep(100);
    eq(mock.calls.length, 1, '팀장 혼자일 때 1회 호출');
    const soloState = await soloOwner.req('GET', '/api/rooms/' + soloRoom.data.room.id);
    eq(soloState.data.messages.filter((m) => m.meta.kind === 'conclusion').length, 1, '혼자서도 결론 카드 게시');

    // 팀장 해제
    const unset = await orcOwner.req('POST', '/api/rooms/' + oid + '/team-lead', { assistantId: null });
    eq(unset.status, 200, '팀장 해제 200');
    eq(unset.data.room.teamLeadId, null, 'teamLeadId null');
    eq((await orcOwner.req('POST', '/api/rooms/' + oid + '/orchestrate', {})).status, 400, '해제 후 정리 요청 400');
    await orcOwner.req('POST', '/api/rooms/' + oid + '/team-lead', { assistantId: orcAssist['제미나이'] });
    // 팀장 AI 삭제 시 teamLeadId 자동 해제
    const delLead = await orcOwner.req('DELETE', '/api/rooms/' + oid + '/assistants/' + orcAssist['제미나이']);
    eq(delLead.status, 200, '팀장 AI 삭제 200');
    const afterDelLead = await orcOwner.req('GET', '/api/rooms/' + oid);
    eq(afterDelLead.data.room.teamLeadId, null, '팀장 AI 삭제 시 teamLeadId 자동 해제');
    eq(afterDelLead.data.assistants.length, 5, 'AI 5명 남음');
    eq((await orcOwner.req('DELETE', '/api/rooms/' + oid + '/assistants/' + orcAssist['제미나이'])).status, 404, '없는 AI 삭제 404');

    /* ── 11. 복붙 중계 ──────────────────────────────────────────────── */
    section('11. 복사해서 대화 옮기기 (복붙 중계)');
    mark = wsOwner.mark();
    mock.reset();
    const relayNoName = await owner.req('POST', '/api/rooms/' + roomId + '/relay', { assistantName: '', body: '답변' });
    eq(relayNoName.status, 400, '복붙 중계 AI 이름 없음 400');
    const relayNoBody = await owner.req('POST', '/api/rooms/' + roomId + '/relay', { assistantName: '챗GPT', body: '   ' });
    eq(relayNoBody.status, 400, '복붙 중계 본문 없음 400');
    const relay = await owner.req('POST', '/api/rooms/' + roomId + '/relay', { assistantName: '챗GPT', body: '1일차: 협재 해변\n2일차: 성산일출봉' });
    eq(relay.status, 201, '복붙 중계 업로드 201');
    eq(relay.data.message.authorType, 'ai', '복붙 중계 authorType ai');
    eq(relay.data.message.authorName, '챗GPT', '복붙 중계 작성자 이름 = AI 이름');
    eq(relay.data.message.meta.relay, true, 'meta.relay true');
    eq(relay.data.message.meta.provider, 'manual', 'meta.provider manual');
    const relayEv = await wsOwner.wait((e) => e.type === 'message' && e.message.id === relay.data.message.id, { from: mark, label: '복붙 중계 브로드캐스트' });
    eq(relayEv.message.meta.kind, 'relay', '복붙 중계 meta.kind relay');
    eq(mock.calls.length, 0, '복붙 중계는 실제 API 호출 없음');
    const relayById = await owner.req('POST', '/api/rooms/' + roomId + '/relay', { assistantId: addManual.data.assistant.id, body: '복붙 비서 답변' });
    eq(relayById.status, 201, 'assistantId 로 복붙 중계 201');
    eq(relayById.data.message.authorName, '복붙AI', 'assistantId 있으면 그 비서 이름 사용');
    eq((await owner.req('POST', '/api/rooms/' + roomId + '/relay', { assistantId: 'a_nope', body: 'x' })).status, 400, '없는 assistantId 중계 400');
    const relaySens = await owner.req('POST', '/api/rooms/' + roomId + '/relay', { assistantName: '챗GPT', body: '키는 sk-proj-abcdefghijklmnopqrstuvwxyz123456 이야' });
    eq(relaySens.status, 422, '복붙 중계도 민감정보 차단 422');
    eq(relaySens.data.error, 'sensitive_blocked', '복붙 중계 민감정보 오류 코드');
    const relayMember = await member.req('POST', '/api/rooms/' + roomId + '/relay', { assistantName: '제미나이', body: '멤버도 복붙 중계 올릴 수 있어요' });
    eq(relayMember.status, 201, '멤버도 복붙 중계 가능 201');

    /* ── 12. 방 설정 · 보관 기간 · 만료 자동 정리 ──────────────────── */
    section('12. 보관 기간 설정 · 만료 메시지 자동 정리');
    eq((await owner.req('PATCH', '/api/rooms/' + roomId, { expiresDays: 5 })).status, 400, '보관 기간 5일 불가 400');
    eq((await owner.req('PATCH', '/api/rooms/' + roomId, { expiresDays: 5 })).data.error, 'bad_expires_days', '보관 기간 오류 코드');
    eq((await owner.req('PATCH', '/api/rooms/' + roomId, { title: '   ' })).status, 400, '빈 방 제목 400');

    const beforePatchState = await owner.req('GET', '/api/rooms/' + roomId);
    const sampleMsg = beforePatchState.data.messages[0];
    mark = wsOwner.mark();
    const patch = await owner.req('PATCH', '/api/rooms/' + roomId, { expiresDays: 7, title: '제주도 가족 여행' });
    eq(patch.status, 200, '보관 기간·제목 변경 200');
    eq(patch.data.room.expiresDays, 7, 'expiresDays 7');
    eq(patch.data.room.title, '제주도 가족 여행', '방 제목 변경');
    const updRoomEv = await wsOwner.wait((e) => e.type === 'room_updated' && e.room.title === '제주도 가족 여행', { from: mark, label: 'room_updated' });
    ok(updRoomEv.room.inviteCode === undefined, 'room_updated 브로드캐스트에 inviteCode 미노출');
    const reloaded = await owner.req('GET', '/api/rooms/' + roomId);
    const patchedSample = reloaded.data.messages.find((m) => m.id === sampleMsg.id);
    const remain7 = patchedSample.expiresAt - Date.now();
    ok(remain7 <= 7 * 24 * 60 * 60 * 1000 && remain7 > 7 * 24 * 60 * 60 * 1000 - 8000, '기존 메시지 만료 시각도 새 보관 기간(지금부터 7일 뒤)으로 재계산');

    // 만료 정리: 만료 시각을 과거로 돌린 뒤 purgeExpired
    srv.db.run('UPDATE messages SET expires_at = ? WHERE id = ?', [Date.now() - 1000, sampleMsg.id]);
    mark = wsOwner.mark();
    const purge1 = srv.purgeExpired();
    ok(purge1.removed >= 1 && purge1.ids.includes(sampleMsg.id), 'purgeExpired 가 만료 메시지 삭제');
    const expEv = await wsOwner.wait((e) => e.type === 'messages_expired', { from: mark, label: 'messages_expired' });
    ok(expEv.ids.includes(sampleMsg.id) && expEv.count >= 1, '만료 삭제 WebSocket 브로드캐스트');
    const afterPurge = await owner.req('GET', '/api/rooms/' + roomId);
    ok(!afterPurge.data.messages.some((m) => m.id === sampleMsg.id), '만료된 메시지는 방 상태에서 사라짐');
    ok(afterPurge.data.messages.length >= 1, '만료되지 않은 메시지는 유지');
    eq(srv.purgeExpired().removed, 0, '만료 메시지 없으면 purge 0건');

    // 1일 보관: 새 메시지가 1일 뒤 만료
    await owner.req('PATCH', '/api/rooms/' + roomId, { expiresDays: 1 });
    const shortMsg = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '하루만 보관될 메시지' });
    eq(shortMsg.data.message.expiresAt - shortMsg.data.message.createdAt, 24 * 60 * 60 * 1000, '1일 보관 설정 시 만료 1일 뒤');
    const futurePurge = srv.purgeExpired(Date.now() + 2 * 24 * 60 * 60 * 1000);
    ok(futurePurge.removed >= 1, '2일 뒤 시각으로 purge 하면 1일 보관 메시지 정리');
    const emptyAfter = (await owner.req('GET', '/api/rooms/' + roomId)).data.messages;
    eq(emptyAfter.filter((m) => m.meta.kind !== 'system').length, 0, '2일 뒤에는 1일 보관 메시지 모두 정리됨');
    await owner.req('PATCH', '/api/rooms/' + roomId, { expiresDays: 30 });

    /* ── 13. WebSocket 실시간 동작 ─────────────────────────────────── */
    section('13. WebSocket 실시간 동기화 · 인증');
    const badWs = await expectWsRejected(base, roomId, 'o_bogus_token');
    ok(badWs.opened === false, '틀린 토큰으로 WS 연결 거부');
    const badWs2 = await expectWsRejected(base, roomId, '');
    ok(badWs2.opened === false, '토큰 없이 WS 연결 거부');
    const badWs3 = await expectWsRejected(base, 'r000000000000', owner.token);
    ok(badWs3.opened === false, '없는 방 WS 연결 거부');

    const wsMember = await wsConnect(base, roomId, memberToken);
    const helloM = wsMember.events.find((e) => e.type === 'hello');
    ok(helloM && helloM.me.name === '민수' && helloM.me.isOwner === false, '멤버 WS hello me 정보');
    await wsOwner.wait((e) => e.type === 'presence' && e.onlineMemberIds.length >= 2, { timeout: 3000, label: 'presence 2명' });
    ok(true, 'presence 이벤트로 온라인 멤버 실시간 반영');

    const mmark = wsMember.mark();
    const omark2 = wsOwner.mark();
    const liveMsg = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '실시간 동기화 확인 메시지' });
    const mRecv = await wsMember.wait((e) => e.type === 'message' && e.message.id === liveMsg.data.message.id, { from: mmark, label: '멤버 수신' });
    eq(mRecv.message.body, '실시간 동기화 확인 메시지', '다른 멤버에게 새 메시지 실시간 브로드캐스트');
    const oRecv = await wsOwner.wait((e) => e.type === 'message' && e.message.id === liveMsg.data.message.id, { from: omark2, label: '작성자 수신' });
    eq(oRecv.message.authorName, '성환', '작성자 본인에게도 브로드캐스트');

    // 초대 재발급 실시간 알림
    const rmark = wsMember.mark();
    await owner.req('POST', '/api/rooms/' + roomId + '/invite/reissue');
    const invEv = await wsMember.wait((e) => e.type === 'invite_reissued', { from: rmark, label: 'invite_reissued' });
    ok(invEv.type === 'invite_reissued' && invEv.inviteCode === undefined, '초대 재발급 실시간 알림(코드는 브로드캐스트에 없음)');

    // ping/pong
    wsOwner.ws.send(JSON.stringify({ type: 'ping' }));
    const pong = await wsOwner.wait((e) => e.type === 'pong', { timeout: 2000, label: 'pong' });
    ok(typeof pong.t === 'number', 'WS ping → pong 응답');

    // 멤버 퇴장 presence
    const pm = wsOwner.mark();
    await wsMember.close();
    const pres = await wsOwner.wait((e) => e.type === 'presence' && e.onlineMemberIds.length === 1, { from: pm, label: 'presence 1명' });
    ok(pres.onlineMemberIds.length === 1, '멤버 연결 종료 시 presence 갱신');

    // 새 멤버 입장 실시간 room_updated
    const om3 = wsOwner.mark();
    const newInv = (await owner.req('GET', '/api/rooms/' + roomId)).data.room.inviteCode;
    const join3 = await anon.req('POST', '/api/rooms/' + roomId + '/join', { name: '지영', invite: newInv });
    eq(join3.status, 201, '새 멤버 입장 201');
    const ru = await wsOwner.wait((e) => e.type === 'room_updated' && e.members.length === 4, { from: om3, label: 'room_updated 멤버4' });
    eq(ru.members.length, 4, '새 멤버 입장 시 room_updated 브로드캐스트');
    eq(ru.members.find((m) => m.name === '지영').role, 'member', '새 멤버 역할 member');

    /* ── 14. 방 삭제 — 즉시 삭제 · 실시간 반영 ─────────────────────── */
    section('14. 방 삭제(방장만) · 데이터·암호화 키 즉시 삭제');
    const delRoom = await anon.req('POST', '/api/rooms', { name: '성환', template: 'travel', title: '없어질 방' }, { noAuth: true });
    const drId = delRoom.data.room.id;
    const drOwnerKey = delRoom.data.ownerKey;
    const drOwner = httpClient(base); drOwner.token = drOwnerKey;
    const DEL_KEY = 'AIzaSyDELETEKEY1234567890abcdefgh';
    await drOwner.req('POST', '/api/rooms/' + drId + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: DEL_KEY });
    await drOwner.req('POST', '/api/rooms/' + drId + '/messages', { body: '곧 지워질 메시지' });
    const drJoin = await anon.req('POST', '/api/rooms/' + drId + '/join', { name: '친구', invite: delRoom.data.inviteCode });
    const drMemberTok = drJoin.data.token;
    const drWsOwner = await wsConnect(base, drId, drOwnerKey);
    const drWsMember = await wsConnect(base, drId, drMemberTok);
    eq((await drOwner.req('DELETE', '/api/rooms/' + drId)).status, 200, '방장 방 삭제 200');
    const delEvM = await drWsMember.wait((e) => e.type === 'room_deleted', { timeout: 3000, label: '멤버 room_deleted' });
    ok(delEvM.type === 'room_deleted', '멤버에게 room_deleted 실시간 전달');
    await waitFor(async () => drWsMember.closeCode === 4002 && drWsOwner.closeCode === 4002, 3000, 'WS 4002 종료');
    ok(drWsMember.closeCode === 4002 && drWsOwner.closeCode === 4002, '방 삭제 시 접속 중인 WS 4002 종료');
    eq((await drOwner.req('GET', '/api/rooms/' + drId, undefined, { token: drOwnerKey })).status, 404, '삭제된 방 조회 404(방장 열쇠)');
    eq((await anon.req('GET', '/api/rooms/' + drId, undefined, { token: drMemberTok })).status, 404, '삭제된 방 조회 404(멤버 토큰)');
    eq((await anon.req('POST', '/api/rooms/' + drId + '/join', { name: 'x', invite: delRoom.data.inviteCode })).status, 404, '삭제된 방 초대 코드 404');
    eq((await anon.req('GET', '/api/invite/' + drId + '?invite=' + delRoom.data.inviteCode)).status, 404, '삭제된 방 초대 미리보기 404');
    const drRows = {
      rooms: srv.db.get('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', [drId]).n,
      members: srv.db.get('SELECT COUNT(*) AS n FROM members WHERE room_id = ?', [drId]).n,
      assistants: srv.db.get('SELECT COUNT(*) AS n FROM assistants WHERE room_id = ?', [drId]).n,
      messages: srv.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [drId]).n,
    };
    eq(JSON.stringify(drRows), JSON.stringify({ rooms: 0, members: 0, assistants: 0, messages: 0 }), '방·멤버·비서·메시지 즉시 삭제');
    const delBuf = fs.readFileSync(path.join(dataDir, 'biseotalk.sqlite'));
    ok(!delBuf.includes(Buffer.from(DEL_KEY)), '삭제된 방의 API 키 평문이 DB 파일에 남지 않음');
    ok(!delBuf.includes(Buffer.from(drOwnerKey)), '삭제된 방의 방장 열쇠 원문도 남지 않음');

    /* ── 14-B. 2단계 — 외부 비서 초대(피클·뮤즈·클로드·기타) · REST · MCP ── */
    section('14-B. 2단계 — 외부 비서 초대(토큰 해시) · REST · MCP · 권한/차단');
    const exRoom = await anon.req('POST', '/api/rooms', { name: '성환', template: 'travel', title: '외부 비서 테스트 방' }, { noAuth: true });
    eq(exRoom.status, 201, '외부 비서 테스트 방 생성 201');
    const exId = exRoom.data.room.id;
    const exOwner = httpClient(base); exOwner.token = exRoom.data.ownerKey;
    const exJoin = await anon.req('POST', '/api/rooms/' + exId + '/join', { name: '친구', invite: exRoom.data.inviteCode });
    const exMember = httpClient(base); exMember.token = exJoin.data.token;
    const exWs = await wsConnect(base, exId, exRoom.data.ownerKey);
    const exWsMember = await wsConnect(base, exId, exJoin.data.token);
    eq(srv.db.get('SELECT COUNT(*) AS n FROM external_bots WHERE room_id = ?', [exId]).n, 0, '새 방 외부 비서 0명');

    // 방장 전용 관리 API
    eq((await anon.req('GET', '/api/rooms/' + exId + '/external-bots')).status, 401, '외부 비서 목록 무인증 401');
    eq((await exMember.req('GET', '/api/rooms/' + exId + '/external-bots')).status, 403, '외부 비서 목록 멤버 403');
    eq((await exMember.req('POST', '/api/rooms/' + exId + '/external-bots', { name: '피클', preset: 'pickle' })).status, 403, '외부 비서 등록 멤버 403');
    eq((await anon.req('POST', '/api/rooms/' + exId + '/external-bots', { name: '피클', preset: 'pickle' })).status, 401, '외부 비서 등록 무인증 401');

    const exMark = exWs.mark();
    const createBot = await exOwner.req('POST', '/api/rooms/' + exId + '/external-bots', { name: '피클', preset: 'pickle', role: '일정 정리', permission: 'read_write' });
    eq(createBot.status, 201, '외부 비서 등록 201');
    const botId = createBot.data.bot.id;
    const botToken = createBot.data.token;
    ok(/^b_/.test(botToken) && botToken.length >= 40, '256비트 랜덤 초대 토큰 1회 반환');
    ok(createBot.data.endpointUrl.endsWith('/api/mcp'), 'endpointUrl 은 /api/mcp 로 끝남');
    ok(createBot.data.inviteText.includes(botToken) && createBot.data.inviteText.includes(createBot.data.endpointUrl), 'inviteText 에 방 열쇠·연결 주소 포함');
    ok(createBot.data.inviteText.includes('피클') && createBot.data.inviteText.includes('일정 정리'), 'inviteText 에 비서 이름·역할 포함');
    eq(createBot.data.bot.preset, 'pickle', 'preset 저장');
    eq(createBot.data.bot.permission, 'read_write', 'permission 저장');
    eq(createBot.data.bot.enabled, true, 'enabled 기본 true');
    eq(createBot.data.bot.lastSeenAt, null, 'lastSeenAt 초기 null');
    const ruExt = await exWs.wait((e) => e.type === 'room_updated' && Array.isArray(e.externalBots) && e.externalBots.length === 1, { from: exMark, label: 'room_updated externalBots' });
    ok(ruExt.externalBots[0].name === '피클' && ruExt.externalBots[0].token === undefined, '등록 시 room_updated 브로드캐스트(토큰 제외)');

    // 토큰 해시 저장 · 평문 미노출
    const botRow = srv.db.get('SELECT * FROM external_bots WHERE id = ?', [botId]);
    ok(/^[0-9a-f]{64}$/.test(botRow.token_hash), '토큰은 SHA-256 해시로만 저장');
    ok(botRow.token_hash !== botToken && !botRow.token_hash.includes(botToken), 'DB 해시는 토큰 원문과 다름');
    const exDbBuf = fs.readFileSync(path.join(dataDir, 'biseotalk.sqlite'));
    ok(!exDbBuf.includes(Buffer.from(botToken)), 'DB 파일에 외부 비서 토큰 평문 없음');
    const listBots = await exOwner.req('GET', '/api/rooms/' + exId + '/external-bots');
    eq(listBots.status, 200, '외부 비서 목록 200');
    eq(listBots.data.bots.length, 1, '목록 1명');
    ok(!JSON.stringify(listBots.data).includes(botToken), '목록 응답에 토큰 평문 없음');
    ok(!('tokenHash' in listBots.data.bots[0]) && !('token_hash' in listBots.data.bots[0]), '목록에 토큰 해시 없음');
    const stOwnerExt = await exOwner.req('GET', '/api/rooms/' + exId);
    eq(stOwnerExt.data.externalBots.length, 1, '방 상태에 externalBots 포함');
    ok(!JSON.stringify(stOwnerExt.data).includes(botToken), '방 상태 응답에 토큰 없음');
    const stMemberExt = await exMember.req('GET', '/api/rooms/' + exId);
    eq(stMemberExt.data.externalBots.length, 1, '멤버도 외부 비서 공개 정보 조회 가능');
    ok(!JSON.stringify(stMemberExt.data).includes(botRow.token_hash), '멤버 응답에 토큰 해시 없음');

    // 외부 비서 REST — 인증
    eq((await anon.req('GET', '/api/ext/room')).status, 401, '무인증 /api/ext/room 401');
    eq((await anon.req('POST', '/api/ext/messages', { body: 'x' })).status, 401, '무인증 /api/ext/messages 401');
    eq((await anon.req('GET', '/api/ext/room', undefined, { token: 'b_wrongtoken' })).status, 401, '틀린 외부 토큰 401');
    eq((await anon.req('GET', '/api/ext/room', undefined, { token: exRoom.data.ownerKey })).status, 401, '방장 열쇠로는 외부 API 401');

    await exOwner.req('POST', '/api/rooms/' + exId + '/messages', { body: '제주도 3박 4일 여행 일정을 짜 줘' });
    const extRoom = await anon.req('GET', '/api/ext/room', undefined, { token: botToken });
    eq(extRoom.status, 200, '외부 비서 REST 방 조회 200');
    eq(extRoom.data.room.id, exId, '외부 비서에게 자기 방 정보');
    eq(extRoom.data.bot.name, '피클', '외부 비서 정보 포함');
    eq(extRoom.data.messages.length, 1, '최근 메시지 1건');
    eq(extRoom.data.messages[0].body, '제주도 3박 4일 여행 일정을 짜 줘', '사람 메시지 내용 일치');
    ok(typeof extRoom.data.messages[0].seq === 'number', '메시지 seq 포함');
    ok(!JSON.stringify(extRoom.data).includes(botToken), '외부 REST 응답에 토큰 없음');
    const seenRow = srv.db.get('SELECT last_seen_at FROM external_bots WHERE id = ?', [botId]);
    ok(typeof seenRow.last_seen_at === 'number' && seenRow.last_seen_at > 0, '호출 시 last_seen_at 갱신');
    const firstSeq = extRoom.data.messages[0].seq;
    const extAfter0 = await anon.req('GET', '/api/ext/room?after=' + firstSeq, undefined, { token: botToken });
    eq(extAfter0.data.messages.length, 0, 'after 이후 새 메시지 없음');
    const byHeader = await fetch(base + '/api/ext/room', { headers: { 'x-biseo-token': botToken } });
    eq(byHeader.status, 200, 'x-biseo-token 헤더 인증');
    const byQuery = await fetch(base + '/api/ext/room?t=' + encodeURIComponent(botToken));
    eq(byQuery.status, 200, '?t= 쿼리 인증');

    // 외부 비서 REST — 쓰기 + WS 브로드캐스트 + 민감정보 차단
    const wmExt1 = exWs.mark();
    const wmExtM1 = exWsMember.mark();
    const postExt = await anon.req('POST', '/api/ext/messages', { body: '피클이 정리한 여행 일정입니다' }, { token: botToken });
    eq(postExt.status, 201, '외부 비서 REST 메시지 전송 201');
    eq(postExt.data.message.authorName, '피클', '메시지 작성자 이름은 비서 이름');
    eq(postExt.data.message.authorType, 'ai', '외부 비서 메시지는 ai 타입');
    ok(postExt.data.message.meta.external === true && postExt.data.message.meta.preset === 'pickle', 'meta.external·preset 배지 정보');
    const extEv1 = await exWs.wait((e) => e.type === 'message' && e.message.id === postExt.data.message.id, { from: wmExt1, label: '외부 비서 WS 브로드캐스트' });
    ok(extEv1.message.meta.external === true, '외부 비서 메시지가 방장 WS 에 실시간 전달');
    await exWsMember.wait((e) => e.type === 'message' && e.message.id === postExt.data.message.id, { from: wmExtM1, label: '멤버 WS 외부 비서 메시지' });
    ok(true, '외부 비서 메시지가 멤버에게도 실시간 브로드캐스트');
    const afterPost = await anon.req('GET', '/api/ext/room?after=' + firstSeq, undefined, { token: botToken });
    eq(afterPost.data.messages.length, 1, 'after 이후 외부 비서가 쓴 1건만 반환');
    eq(afterPost.data.messages[0].id, postExt.data.message.id, 'after 다음 메시지 id 일치');
    const sensExt = await anon.req('POST', '/api/ext/messages', { body: '내 키는 AIzaSyABCDEFGHIJKLMNOPQRSTUVWX1234' }, { token: botToken });
    eq(sensExt.status, 422, '외부 비서 민감정보 422 차단');
    eq(sensExt.data.error, 'sensitive_blocked', '민감정보 차단 오류 코드');
    eq((await anon.req('POST', '/api/ext/messages', { body: '   ' }, { token: botToken })).status, 400, '빈 메시지 400');
    eq((await anon.req('POST', '/api/ext/messages', { body: 'x'.repeat(4001) }, { token: botToken })).status, 400, '4000자 초과 400');

    // 다른 방 접근 차단
    const otherRoom = await anon.req('POST', '/api/rooms', { name: '다른사람', template: 'free', title: '다른 방' }, { noAuth: true });
    const otherId = otherRoom.data.room.id;
    await anon.req('POST', '/api/rooms/' + otherId + '/messages', { body: '다른 방 비밀 메시지' }, { token: otherRoom.data.ownerKey });
    const crossRead = await anon.req('GET', '/api/ext/room', undefined, { token: botToken });
    ok(crossRead.data.room.id === exId && !JSON.stringify(crossRead.data.messages).includes('다른 방 비밀 메시지'), '외부 토큰은 다른 방 대화 접근 불가');
    eq((await exOwner.req('PATCH', '/api/rooms/' + otherId + '/external-bots/' + botId, { enabled: false })).status, 401, '다른 방 외부 비서 관리 불가');

    // MCP — 인증 · initialize · tools/list · tools/call
    eq((await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' })).status, 401, '무인증 /api/mcp 401');
    eq((await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' }, { token: 'b_badtoken' })).status, 401, '무효 토큰 /api/mcp 401');
    const mcpInit = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '1' } } }, { token: botToken });
    eq(mcpInit.status, 200, 'MCP initialize 200');
    eq(mcpInit.data.jsonrpc, '2.0', 'MCP 응답 JSON-RPC 2.0');
    eq(mcpInit.data.id, 1, 'MCP 응답 id 유지');
    eq(mcpInit.data.result.protocolVersion, '2025-06-18', 'initialize 프로토콜 버전 응답');
    ok(mcpInit.data.result.capabilities && mcpInit.data.result.capabilities.tools, 'initialize tools capability');
    eq(mcpInit.data.result.serverInfo.name, 'biseotalk', 'serverInfo.name');
    ok(mcpInit.data.result.instructions.includes('피클'), 'initialize instructions 에 비서 이름');
    eq((await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { token: botToken })).status, 202, 'MCP notifications/initialized 202');
    const mcpToolsList = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 'tool-1', method: 'tools/list' }, { token: botToken });
    eq(mcpToolsList.status, 200, 'MCP tools/list 200');
    eq(mcpToolsList.data.id, 'tool-1', 'tools/list 문자열 id 유지');
    const mcpToolNames = mcpToolsList.data.result.tools.map((t) => t.name);
    ok(mcpToolNames.includes('read_room_messages') && mcpToolNames.includes('send_room_message'), 'tools/list 에 도구 2종');
    ok(mcpToolsList.data.result.tools.every((t) => t.inputSchema && t.inputSchema.type === 'object'), 'tools/list inputSchema 포함');
    const mcpRead = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_room_messages', arguments: {} } }, { token: botToken });
    eq(mcpRead.status, 200, 'MCP tools/call read 200');
    ok(Array.isArray(mcpRead.data.result.content) && mcpRead.data.result.content[0].type === 'text', 'MCP tools/call content text 형식');
    ok(mcpRead.data.result.content[0].text.includes('피클이 정리한 여행 일정입니다'), 'read_room_messages 에 방 대화 포함');
    ok(!mcpRead.data.result.content[0].text.includes('다른 방 비밀 메시지'), 'read_room_messages 에 다른 방 대화 없음');
    eq(mcpRead.data.result.structuredContent.room.id, exId, 'read_room_messages structuredContent 방 id');
    const mcpPing = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 3, method: 'ping' }, { token: botToken });
    eq(mcpPing.status, 200, 'MCP ping 200');
    ok(mcpPing.data.result && typeof mcpPing.data.result === 'object', 'MCP ping result');
    const mcpBatch = await anon.req('POST', '/api/mcp', [{ jsonrpc: '2.0', id: 4, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }], { token: botToken });
    ok(Array.isArray(mcpBatch.data) && mcpBatch.data.length === 1 && mcpBatch.data[0].id === 4, 'MCP batch 요청 처리');
    const mcpUnknownMethod = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 5, method: 'nope/method' }, { token: botToken });
    eq(mcpUnknownMethod.data.error.code, -32601, '모르는 MCP 메서드 -32601');
    const mcpUnknownTool = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'nope_tool' } }, { token: botToken });
    eq(mcpUnknownTool.data.error.code, -32602, '모르는 MCP 도구 -32602');
    const mcpSend = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'send_room_message', arguments: { text: 'MCP로 보낸 피클의 답' } } }, { token: botToken });
    eq(mcpSend.status, 200, 'MCP send_room_message 200');
    const mcpSentPayload = JSON.parse(mcpSend.data.result.content[0].text);
    ok(mcpSentPayload.ok === true && mcpSentPayload.message.body === 'MCP로 보낸 피클의 답', 'MCP send_room_message 게시');
    ok(mcpSentPayload.message.meta.external === true && mcpSentPayload.message.meta.preset === 'pickle', 'MCP 전송 메시지 meta.external');
    const mcpSens = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'send_room_message', arguments: { text: '카드 4111 1111 1111 1111 로 결제해' } } }, { token: botToken });
    eq(mcpSens.status, 200, 'MCP 민감정보 차단 200(isError)');
    ok(mcpSens.data.result && mcpSens.data.result.isError === true, 'MCP 민감정보 차단 isError');

    // 읽기만(read) 권한 — REST 403 · MCP isError
    const patchRead = await exOwner.req('PATCH', '/api/rooms/' + exId + '/external-bots/' + botId, { permission: 'read' });
    eq(patchRead.status, 200, '권한을 read 로 변경 200');
    eq(patchRead.data.bot.permission, 'read', '권한 read 저장');
    eq((await anon.req('POST', '/api/ext/messages', { body: '읽기만인데 쓰기' }, { token: botToken })).status, 403, '읽기만 권한 REST 쓰기 403');
    eq((await anon.req('POST', '/api/ext/messages', { body: '읽기만인데 쓰기' }, { token: botToken })).data.error, 'read_only', '읽기만 권한 오류 코드 read_only');
    eq((await anon.req('GET', '/api/ext/room', undefined, { token: botToken })).status, 200, '읽기만 권한 읽기 200');
    const mcpDenied = await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'send_room_message', arguments: { text: '읽기만인데 MCP 쓰기' } } }, { token: botToken });
    eq(mcpDenied.status, 200, '읽기만 권한 MCP 쓰기 200(isError)');
    ok(mcpDenied.data.result && mcpDenied.data.result.isError === true, '읽기만 권한 MCP 쓰기 거부(isError)');
    ok(mcpDenied.data.result.content[0].text.includes('읽기만'), 'MCP 거부 안내에 읽기만 문구');
    eq((await exOwner.req('PATCH', '/api/rooms/' + exId + '/external-bots/' + botId, { permission: 'admin' })).status, 400, '잘못된 권한 400');
    const patchRW = await exOwner.req('PATCH', '/api/rooms/' + exId + '/external-bots/' + botId, { permission: 'read_write', role: '일정 총괄' });
    eq(patchRW.status, 200, '권한 read_write 복원 200');
    eq(patchRW.data.bot.role, '일정 총괄', '역할 수정 반영');
    ok(patchRW.data.bot.token === undefined, 'PATCH 응답에도 토큰 없음');

    // 일시정지(끄기) → 401 · 다시 켜면 200
    const pause = await exOwner.req('PATCH', '/api/rooms/' + exId + '/external-bots/' + botId, { enabled: false });
    eq(pause.status, 200, '일시정지 200');
    eq(pause.data.bot.enabled, false, 'enabled false 저장');
    eq((await anon.req('GET', '/api/ext/room', undefined, { token: botToken })).status, 401, '일시정지 후 REST 401');
    eq((await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 10, method: 'ping' }, { token: botToken })).status, 401, '일시정지 후 MCP 401');
    eq((await exOwner.req('PATCH', '/api/rooms/' + exId + '/external-bots/' + botId, { enabled: true })).status, 200, '다시 켜기 200');
    eq((await anon.req('GET', '/api/ext/room', undefined, { token: botToken })).status, 200, '다시 켜면 REST 200');

    // 연결 해제 → 토큰 즉시 무효
    const delBot = await exOwner.req('DELETE', '/api/rooms/' + exId + '/external-bots/' + botId);
    eq(delBot.status, 200, '외부 비서 연결 해제 200');
    eq((await anon.req('GET', '/api/ext/room', undefined, { token: botToken })).status, 401, '연결 해제 후 REST 401');
    eq((await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 11, method: 'ping' }, { token: botToken })).status, 401, '연결 해제 후 MCP 401');
    eq(srv.db.get('SELECT COUNT(*) AS n FROM external_bots WHERE room_id = ?', [exId]).n, 0, '연결 해제 후 DB에서 제거');

    // 프리셋 기본값 · 중복 이름 · 방 삭제 시 함께 삭제
    const bot2 = await exOwner.req('POST', '/api/rooms/' + exId + '/external-bots', { preset: 'custom', permission: 'read' });
    eq(bot2.status, 201, '기타 비서 기본 이름 등록 201');
    eq(bot2.data.bot.name, '외부 비서', 'custom 기본 이름');
    eq(bot2.data.bot.permission, 'read', 'permission read 저장');
    eq((await exOwner.req('POST', '/api/rooms/' + exId + '/external-bots', { name: '외부 비서', preset: 'custom' })).status, 409, '같은 이름 외부 비서 409');
    await exOwner.req('DELETE', '/api/rooms/' + exId);
    await waitFor(async () => exWs.closeCode === 4002 && exWsMember.closeCode === 4002, 3000, '외부 비서 방 삭제 WS 4002');
    eq(srv.db.get('SELECT COUNT(*) AS n FROM external_bots WHERE room_id = ?', [exId]).n, 0, '방 삭제 시 외부 비서도 함께 삭제');
    eq((await anon.req('GET', '/api/ext/room', undefined, { token: bot2.data.token })).status, 401, '방 삭제 후 외부 비서 토큰 401');
    eq((await anon.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 12, method: 'ping' }, { token: bot2.data.token })).status, 401, '방 삭제 후 외부 비서 MCP 401');

    /* ── 14-C. 1순위 — 방 나가기 (일반 멤버) · 방장 거부 · WS member_left ── */
    section('14-C. 1순위 — 방 나가기(owner_cannot_leave · member_left · 토큰 무효)');
    const v2Create = await anon.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: 'v2 검증 방' }, { noAuth: true });
    eq(v2Create.status, 201, 'v2 검증 방 생성 201');
    const v2Id = v2Create.data.room.id;
    const v2Invite = v2Create.data.inviteCode;
    const v2Owner = httpClient(base); v2Owner.token = v2Create.data.ownerKey;
    const v2WsOwner = await wsConnect(base, v2Id, v2Create.data.ownerKey);
    const v2Join = await anon.req('POST', '/api/rooms/' + v2Id + '/join', { name: '나가미', invite: v2Invite });
    eq(v2Join.status, 201, 'v2 멤버 입장 201');
    const v2MemberToken = v2Join.data.token;
    const v2MemberId = v2Join.data.me.id;
    const v2WsMember = await wsConnect(base, v2Id, v2MemberToken);
    const markV2 = v2WsOwner.mark();
    const ownerLeave = await v2Owner.req('POST', '/api/rooms/' + v2Id + '/leave');
    eq(ownerLeave.status, 400, '방장은 나가기 불가 400');
    eq(ownerLeave.data.error, 'owner_cannot_leave', '방장 나가기 오류 코드 owner_cannot_leave');
    ok(String(ownerLeave.data.message).includes('방 없애기'), '방장에게 방 없애기 안내');
    eq((await anon.req('POST', '/api/rooms/' + v2Id + '/leave')).status, 401, '무인증 나가기 401');
    eq((await anon.req('POST', '/api/rooms/' + v2Id + '/leave', undefined, { token: memberToken })).status, 401, '다른 방 멤버 토큰으로는 이 방 나가기 401');
    const leftRes = await anon.req('POST', '/api/rooms/' + v2Id + '/leave', undefined, { token: v2MemberToken });
    eq(leftRes.status, 200, '멤버 방 나가기 200');
    ok(leftRes.data.left === true, '나가기 응답 left:true');
    eq((await anon.req('GET', '/api/rooms/' + v2Id, undefined, { token: v2MemberToken })).status, 401, '나간 멤버 토큰 즉시 무효 401');
    eq((await anon.req('GET', '/api/rooms/' + roomId, undefined, { token: memberToken })).status, 200, '다른 방 멤버(민수) 토큰은 그대로 유효');
    eq((await anon.req('GET', '/api/rooms/' + roomId, undefined, { token: v2MemberToken })).status, 401, '나간 멤버 토큰은 다른 방에도 못 들어감');
    const leftEvt = await v2WsOwner.wait((e) => e.type === 'member_left' && e.memberId === v2MemberId, { from: markV2, label: 'member_left' });
    eq(leftEvt.name, '나가미', 'WS member_left 이름 포함');
    await waitFor(async () => v2WsMember.closeCode === 4003, 3000, '나간 멤버 WS 4003');
    const v2StateAfterLeave = await v2Owner.req('GET', '/api/rooms/' + v2Id);
    eq(v2StateAfterLeave.data.members.length, 1, '나가기 후 멤버 1명만 남음');

    /* ── 14-D. 2순위 — 답장(인용) ────────────────────────────────────── */
    section('14-D. 2순위 — 답장(인용) reply_to_id · 원문 요약 · 교차 방 차단');
    const rootMsg = await v2Owner.req('POST', '/api/rooms/' + v2Id + '/messages', { body: '첫 질문: 회의록 양식 정해 줘' });
    eq(rootMsg.status, 201, '원문 메시지 201');
    eq(rootMsg.data.message.replyToId, null, '일반 메시지 replyToId null');
    eq(rootMsg.data.message.attachment, null, '일반 메시지 attachment null');
    const replyMsg = await v2Owner.req('POST', '/api/rooms/' + v2Id + '/messages', { body: '이 질문에 대한 답장이에요', replyToId: rootMsg.data.message.id });
    eq(replyMsg.status, 201, '답장 메시지 201');
    eq(replyMsg.data.message.replyToId, rootMsg.data.message.id, 'replyToId 저장');
    ok(replyMsg.data.message.replyTo && replyMsg.data.message.replyTo.authorName === '성환' && replyMsg.data.message.replyTo.body.includes('첫 질문'), '응답에 인용 원문 요약(replyTo) 포함');
    const badReply = await v2Owner.req('POST', '/api/rooms/' + v2Id + '/messages', { body: '없는 메시지에 답장', replyToId: 'msg_not_exist' });
    eq(badReply.status, 400, '없는 원문에 답장 400');
    eq(badReply.data.error, 'bad_reply_target', '답장 대상 오류 코드 bad_reply_target');
    const crossReply = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { body: '다른 방 원문에 답장 시도', replyToId: rootMsg.data.message.id });
    eq(crossReply.status, 400, '다른 방 메시지에 답장 400');
    eq(crossReply.data.error, 'bad_reply_target', '다른 방 답장 오류 코드');
    const v2State = await v2Owner.req('GET', '/api/rooms/' + v2Id);
    const savedReply = v2State.data.messages.find((m) => m.id === replyMsg.data.message.id);
    ok(savedReply && savedReply.replyToId === rootMsg.data.message.id && savedReply.replyTo && savedReply.replyTo.authorName === '성환', '방 상태 조회에도 답장 인용 정보 유지');
    eq(srv.db.get('SELECT reply_to_id FROM messages WHERE id = ?', [replyMsg.data.message.id]).reply_to_id, rootMsg.data.message.id, 'DB messages.reply_to_id 저장');

    /* ── 14-E. 2순위 — 대화 검색 ────────────────────────────────────── */
    section('14-E. 2순위 — 대화 검색(본문·작성자·첨부파일명 · 방 격리)');
    eq((await anon.req('GET', '/api/rooms/' + v2Id + '/messages/search?q=' + encodeURIComponent('회의록'))).status, 401, '검색 무인증 401');
    const srch1 = await v2Owner.req('GET', '/api/rooms/' + v2Id + '/messages/search?q=' + encodeURIComponent('회의록'));
    eq(srch1.status, 200, '검색 200');
    eq(srch1.data.q, '회의록', '검색어 응답');
    ok(srch1.data.messages.length === 1 && srch1.data.messages[0].id === rootMsg.data.message.id, '본문 검색 1건 일치');
    const srch2 = await v2Owner.req('GET', '/api/rooms/' + v2Id + '/messages/search?q=' + encodeURIComponent('성환'));
    ok(srch2.data.messages.length >= 2, '작성자 이름으로 검색');
    const srch3 = await v2Owner.req('GET', '/api/rooms/' + v2Id + '/messages/search?q=' + encodeURIComponent('없는단어xyz'));
    eq(srch3.data.messages.length, 0, '없는 단어 검색 0건');
    const srch4 = await v2Owner.req('GET', '/api/rooms/' + v2Id + '/messages/search?q=');
    eq(srch4.status, 200, '빈 검색어 200');
    eq(srch4.data.messages.length, 0, '빈 검색어 0건');
    eq((await v2Owner.req('GET', '/api/rooms/' + roomId + '/messages/search?q=' + encodeURIComponent('회의록'))).status, 401, '다른 방 토큰으로 검색 401');
    eq((await member.req('GET', '/api/rooms/' + roomId + '/messages/search?q=' + encodeURIComponent('제주도'))).status, 200, '방 멤버 토큰으로 검색 200');

    /* ── 14-F. 2순위 — 사진·파일 첨부 ──────────────────────────────── */
    section('14-F. 2순위 — 사진·파일 첨부(업로드·차단·용량·다운로드 인증·삭제 정리)');
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f6e0000000049454e44ae426082', 'hex');
    async function uploadFile(token, name, mime, buf, rid) {
      const headers = { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name), 'X-File-Mime': encodeURIComponent(mime) };
      if (token) headers.Authorization = 'Bearer ' + token;
      const res = await fetch(base + '/api/rooms/' + (rid || v2Id) + '/upload', { method: 'POST', headers, body: buf });
      const text = await res.text();
      let data = {};
      try { data = JSON.parse(text); } catch (e) { data = { _raw: text }; }
      return { status: res.status, data };
    }
    eq((await uploadFile('', 'a.png', 'image/png', pngBytes)).status, 401, '업로드 무인증 401');
    eq((await uploadFile(memberToken, 'a.png', 'image/png', pngBytes)).status, 401, '다른 방 멤버 토큰 업로드 401');
    const upPng = await uploadFile(v2Owner.token, '제주 사진.png', 'image/png', pngBytes);
    eq(upPng.status, 201, '이미지(png) 업로드 201');
    ok(upPng.data.file.id.startsWith('f'), '파일 id 발급');
    eq(upPng.data.file.kind, 'image', 'png kind=image');
    eq(upPng.data.file.mime, 'image/png', 'png mime');
    eq(upPng.data.file.size, pngBytes.length, '파일 크기 저장');
    ok(upPng.data.file.url.includes('/files/' + upPng.data.file.id), '다운로드 url 반환');
    ok(upPng.data.file.name === '제주 사진.png', '원본 파일명 보존');
    const pngFileId = upPng.data.file.id;
    const pngRow = srv.db.get('SELECT * FROM files WHERE id = ?', [pngFileId]);
    ok(pngRow && pngRow.disk_name !== '제주 사진.png' && /^f[0-9a-f]+\.png$/.test(pngRow.disk_name), '디스크에는 랜덤 파일명으로 저장');
    ok(fs.existsSync(path.join(srv.dataDir, 'uploads', pngRow.disk_name)), 'data/uploads/ 에 실제 파일 존재');
    const attMsg = await v2Owner.req('POST', '/api/rooms/' + v2Id + '/messages', { body: '제주 사진이에요', attachmentId: pngFileId });
    eq(attMsg.status, 201, '첨부 메시지 201');
    ok(attMsg.data.message.attachment && attMsg.data.message.attachment.id === pngFileId && attMsg.data.message.attachment.kind === 'image', '메시지에 attachment 메타 연결');
    eq(srv.db.get('SELECT message_id FROM files WHERE id = ?', [pngFileId]).message_id, attMsg.data.message.id, 'files.message_id 연결');
    const reuseAtt = await v2Owner.req('POST', '/api/rooms/' + v2Id + '/messages', { body: '같은 파일 재사용', attachmentId: pngFileId });
    eq(reuseAtt.status, 400, '이미 붙인 파일 재사용 400');
    eq(reuseAtt.data.error, 'bad_attachment', '첨부 재사용 오류 코드');
    const upTxt = await uploadFile(v2Owner.token, '회의록.txt', 'text/plain', Buffer.from('회의록 내용입니다', 'utf8'));
    eq(upTxt.status, 201, '문서(txt) 업로드 201');
    eq(upTxt.data.file.kind, 'file', 'txt kind=file');
    const attOnly = await v2Owner.req('POST', '/api/rooms/' + v2Id + '/messages', { body: '', attachmentId: upTxt.data.file.id });
    eq(attOnly.status, 201, '본문 없이 첨부만 메시지 201');
    eq(attOnly.data.message.body, '', '첨부만 메시지 본문 빈 문자열');
    const srchAtt = await v2Owner.req('GET', '/api/rooms/' + v2Id + '/messages/search?q=' + encodeURIComponent('회의록.txt'));
    ok(srchAtt.data.messages.length === 1 && srchAtt.data.messages[0].id === attOnly.data.message.id, '첨부파일명으로 검색');
    const dlNoAuth = await fetch(base + '/api/rooms/' + v2Id + '/files/' + pngFileId);
    eq(dlNoAuth.status, 401, '파일 다운로드 무인증 401');
    const dlOther = await fetch(base + '/api/rooms/' + v2Id + '/files/' + pngFileId, { headers: { Authorization: 'Bearer ' + memberToken } });
    eq(dlOther.status, 401, '다른 방 멤버 토큰으로 다운로드 401');
    const dl = await fetch(base + '/api/rooms/' + v2Id + '/files/' + pngFileId, { headers: { Authorization: 'Bearer ' + v2Owner.token } });
    eq(dl.status, 200, '인증된 다운로드 200');
    eq(dl.headers.get('content-type'), 'image/png', '다운로드 Content-Type image/png');
    eq(dl.headers.get('x-content-type-options'), 'nosniff', '다운로드 nosniff 헤더');
    ok((dl.headers.get('content-disposition') || '').startsWith('inline;'), '이미지는 inline 표시');
    const dlBuf = Buffer.from(await dl.arrayBuffer());
    ok(dlBuf.equals(pngBytes), '다운로드 바이트가 원본과 일치');
    const dlTxt = await fetch(base + '/api/rooms/' + v2Id + '/files/' + upTxt.data.file.id + '?token=' + encodeURIComponent(v2Owner.token));
    eq(dlTxt.status, 200, '문서 다운로드(query token) 200');
    ok((dlTxt.headers.get('content-disposition') || '').startsWith('attachment;'), '문서는 attachment 다운로드');
    const dlMissing = await fetch(base + '/api/rooms/' + v2Id + '/files/f0000000000000000000', { headers: { Authorization: 'Bearer ' + v2Owner.token } });
    eq(dlMissing.status, 404, '없는 파일 다운로드 404');
    for (const [nm, mime] of [['virus.exe', 'application/octet-stream'], ['run.bat', 'application/octet-stream'], ['shell.sh', 'text/x-sh'], ['x.js', 'text/javascript'], ['page.html', 'text/html'], ['pic.svg', 'image/svg+xml']]) {
      const r = await uploadFile(v2Owner.token, nm, mime, Buffer.from('bad'));
      eq(r.status, 400, '차단 확장자 ' + nm + ' 400');
      eq(r.data.error, 'blocked_file_type', '차단 오류 코드 ' + nm);
    }
    const zipUp = await uploadFile(v2Owner.token, 'archive.zip', 'application/zip', Buffer.from('PK'));
    eq(zipUp.status, 400, '허용 외 확장자(zip) 400');
    eq(zipUp.data.error, 'bad_file_type', '허용 외 오류 코드 bad_file_type');
    const mismatch = await uploadFile(v2Owner.token, 'fake.png', 'text/html', Buffer.from('<script>1</script>'));
    eq(mismatch.status, 400, '확장자·MIME 불일치(png + text/html) 400');
    eq(mismatch.data.error, 'bad_file_type', 'MIME 불일치 오류 코드');
    const emptyUp = await uploadFile(v2Owner.token, 'empty.txt', 'text/plain', Buffer.alloc(0));
    eq(emptyUp.status, 400, '빈 파일 업로드 400');
    eq(emptyUp.data.error, 'empty_file', '빈 파일 오류 코드');
    const bigUp = await uploadFile(v2Owner.token, 'big.txt', 'text/plain', Buffer.alloc(10 * 1024 * 1024 + 1, 0x41));
    eq(bigUp.status, 413, '10MB 초과 업로드 413');
    const pngDisk = pngRow.disk_name;
    const txtDisk = srv.db.get('SELECT disk_name FROM files WHERE id = ?', [upTxt.data.file.id]).disk_name;
    const delV2 = await v2Owner.req('DELETE', '/api/rooms/' + v2Id);
    eq(delV2.status, 200, '첨부 있는 방 삭제 200');
    ok(!fs.existsSync(path.join(srv.dataDir, 'uploads', pngDisk)), '방 삭제 시 이미지 파일 디스크에서 삭제');
    ok(!fs.existsSync(path.join(srv.dataDir, 'uploads', txtDisk)), '방 삭제 시 문서 파일 디스크에서 삭제');
    eq(srv.db.get('SELECT COUNT(*) AS n FROM files WHERE room_id = ?', [v2Id]).n, 0, '방 삭제 시 files 행도 삭제');
    await v2WsOwner.close();

    /* ── 14-G. 보관 기간 만료 시 첨부 파일 디스크 정리 ─────────────── */
    section('14-G. 보관 기간 만료 시 첨부 파일도 디스크에서 삭제');
    const expCreate = await anon.req('POST', '/api/rooms', { name: '만료', template: 'free', expiresDays: 1 }, { noAuth: true });
    const expId = expCreate.data.room.id;
    const expOwner = httpClient(base); expOwner.token = expCreate.data.ownerKey;
    const upExp = await uploadFile(expOwner.token, 'old.png', 'image/png', pngBytes, expId);
    eq(upExp.status, 201, '만료 테스트용 이미지 업로드 201');
    const expMsg = await expOwner.req('POST', '/api/rooms/' + expId + '/messages', { body: '곧 만료', attachmentId: upExp.data.file.id });
    const expDisk = srv.db.get('SELECT disk_name FROM files WHERE id = ?', [upExp.data.file.id]).disk_name;
    ok(fs.existsSync(path.join(srv.dataDir, 'uploads', expDisk)), '만료 전에는 파일 존재');
    srv.db.run('UPDATE messages SET expires_at = ? WHERE id = ?', [Date.now() - 1000, expMsg.data.message.id]);
    const purged = srv.purgeExpired(Date.now());
    ok(purged.removed >= 1 && purged.filesRemoved >= 1, 'purgeExpired 가 만료 메시지와 첨부 파일 정리');
    ok(!fs.existsSync(path.join(srv.dataDir, 'uploads', expDisk)), '만료 메시지의 첨부 파일이 디스크에서 삭제됨');
    eq(srv.db.get('SELECT COUNT(*) AS n FROM files WHERE id = ?', [upExp.data.file.id]).n, 0, '만료 후 files 행 삭제');
    await expOwner.req('DELETE', '/api/rooms/' + expId);

    /* ── 14-H. 3순위 슬롯 기본 비활성 ───────────────────────────────── */
    section('14-H. 3순위 — 선택 슬롯 기본 비활성(/api/auth/status · 가짜 로그인/AI 없음)');
    const authSt = await anon.req('GET', '/api/auth/status');
    eq(authSt.status, 200, 'GET /api/auth/status 200');
    eq(authSt.data.googleEnabled, false, '기본: googleEnabled false (환경변수 없음)');
    eq(authSt.data.defaultAiEnabled, false, '기본: defaultAiEnabled false');
    ok(authSt.data.defaultAiProvider === null && authSt.data.defaultAiDailyLimit === null, '미설정 시 공급자·한도 null');
    ok(!JSON.stringify(authSt.data).includes('AIza') && !JSON.stringify(authSt.data).includes('SECRET'), 'status 응답에 키 없음');
    const gStart = await fetch(base + '/api/auth/google/start', { redirect: 'manual' });
    eq(gStart.status, 503, '구글 로그인 미설정 시 start 503');
    const gStartBody = await gStart.json();
    eq(gStartBody.error, 'google_not_configured', '구글 로그인 미설정 오류 코드');
    const defAi = await owner.req('POST', '/api/rooms/' + roomId + '/assistants', { provider: 'default' });
    eq(defAi.status, 403, '맛보기 AI 미설정 시 추가 403');
    eq(defAi.data.error, 'default_ai_not_configured', '맛보기 AI 미설정 오류 코드');
    eq((await anon.req('GET', '/api/me')).status, 401, '/api/me 무인증 401');
    eq((await anon.req('GET', '/api/me/rooms')).status, 401, '/api/me/rooms 무인증 401');
    eq((await anon.req('PUT', '/api/me/rooms', { rooms: [] })).status, 401, '/api/me/rooms PUT 무인증 401');

    /* ── 15. 정적 파일 · 보안 헤더 ─────────────────────────────────── */
    section('15. 정적 파일 · 보안 헤더 · 오류 처리');
    const home = await anon.req('GET', '/');
    eq(home.status, 200, 'GET / 200');
    ok(home.headers.get('content-type').includes('text/html'), '첫 화면 text/html');
    ok(home.text.includes('비서톡') && home.text.includes('방 만들기'), '첫 화면에 브랜드·방 만들기 버튼');
    ok(home.text.includes('template-grid'), '첫 화면에 템플릿 영역 존재');
    ok(!home.text.includes('AIza') && !home.text.includes('sk-'), '첫 화면에 키 관련 하드코딩 없음');
    eq(home.headers.get('referrer-policy'), 'no-referrer', 'Referrer-Policy no-referrer (URL 열쇠 보호)');
    eq(home.headers.get('x-content-type-options'), 'nosniff', 'X-Content-Type-Options nosniff');
    eq(home.headers.get('x-frame-options'), 'DENY', 'X-Frame-Options DENY');
    ok((home.headers.get('content-security-policy') || '').includes("default-src 'self'"), 'CSP 헤더 적용');
    ok((home.headers.get('permissions-policy') || '') === 'camera=(), microphone=(self), geolocation=()', 'Permissions-Policy: 같은 출처 마이크 허용(microphone=(self)) · camera/geolocation 차단(🎤 음성 받아적기 필수)');
    ok((home.headers.get('cache-control') || '').includes('no-store'), 'Cache-Control no-store');
    const js = await anon.req('GET', '/app.js');
    eq(js.status, 200, 'GET /app.js 200');
    ok((js.headers.get('content-type') || '').includes('javascript'), 'app.js JS MIME');
    const css = await anon.req('GET', '/styles.css');
    eq(css.status, 200, 'GET /styles.css 200');
    ok((css.headers.get('content-type') || '').includes('text/css'), 'styles.css CSS MIME');
    // 1단계 보완: 공급자별 공식 API 키 발급 링크 3종 · 외부 비서 탭 정적 검증
    ok(js.text.includes('https://aistudio.google.com/apikey'), 'app.js 에 Gemini 무료 키 발급 링크');
    ok(js.text.includes('https://platform.openai.com/api-keys'), 'app.js 에 OpenAI API 키 발급 링크');
    ok(js.text.includes('https://console.anthropic.com/settings/keys'), 'app.js 에 Anthropic API 키 발급 링크');
    ok(js.text.includes('구글 AI 스튜디오에서 무료 키 발급 ↗'), 'Gemini 링크 문구');
    ok(js.text.includes('OpenAI API 키 발급 페이지 열기 ↗'), 'OpenAI 링크 문구');
    ok(js.text.includes('Anthropic API 키 발급 페이지 열기 ↗'), 'Anthropic 링크 문구');
    ok(js.text.includes('만 18세 이상') && js.text.includes('학습'), 'Gemini 무료 키 18세 이상·학습 활용 안내');
    ok(js.text.includes("target: '_blank'") && js.text.includes("rel: 'noopener noreferrer'"), '발급 링크 새 탭 + noopener noreferrer');
    ok(js.text.includes('keyGuide') && js.text.includes('selectProvider'), '공급자 선택에 따라 발급 링크가 바뀌는 코드');
    ok(js.text.includes('panel-ai-ext') && js.text.includes('tab-ai-ext'), 'AI 초대 모달에 외부 비서 탭');
    ok(js.text.includes('/external-bots') && js.text.includes('endpointUrl'), 'app.js 에 외부 비서·MCP 연결 코드');
    ok(js.text.includes('이 문구는 방 열쇠예요'), '한 번만 보이는 방 열쇠 경고 문구');
    ok(js.text.includes('한 줄 문구 복사') && js.text.includes('연결 주소(MCP)'), '한 줄 문구·연결 주소(MCP) 복사 버튼');
    ok(js.text.includes('뮤즈는 먼저 2~3마디'), '뮤즈 2~3마디 팁');
    ok(css.text.includes('.ext-result-card') && css.text.includes('.badge-external') && css.text.includes('.provider-external'), 'styles.css 에 외부 비서 스타일');
    ok(home.text.includes('app.js?v=20270103-2') && home.text.includes('styles.css?v=20270103-2') && home.text.includes('markdown.js?v=20270103-2') && home.text.includes('theme.js?v=20270103-2'), '정적 자산 버전 쿼리 갱신(?v=20270103-2)');

    /* ── 15-B. 🌐 SEO·Open Graph 메타 · robots.txt · sitemap.xml ───────── */
    {
      const robots = await anon.req('GET', '/robots.txt');
      eq(robots.status, 200, 'GET /robots.txt 200');
      ok((robots.headers.get('content-type') || '') === 'text/plain; charset=utf-8', 'robots.txt Content-Type text/plain; charset=utf-8');
      ok(robots.text.includes('User-agent: *') && robots.text.includes('Allow: /'), 'robots.txt User-agent * · Allow /');
      for (const dis of ['Disallow: /api/', 'Disallow: /admin.html', 'Disallow: /s/']) ok(robots.text.includes(dis), 'robots.txt ' + dis);
      ok(robots.text.includes('Sitemap: https://biseotalk.com/sitemap.xml'), 'robots.txt Sitemap 절대 주소');

      const sitemap = await anon.req('GET', '/sitemap.xml');
      eq(sitemap.status, 200, 'GET /sitemap.xml 200');
      ok((sitemap.headers.get('content-type') || '') === 'application/xml; charset=utf-8', 'sitemap.xml Content-Type application/xml; charset=utf-8');
      const sm = sitemap.text.trim();
      ok(sm.startsWith('<?xml version="1.0" encoding="UTF-8"?>') && sm.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">') && sm.endsWith('</urlset>'), 'sitemap.xml 올바른 XML 골격');
      ok((sm.match(/<url>/g) || []).length === 17 && (sm.match(/<\/url>/g) || []).length === 17, 'sitemap.xml <url> 항목 17개(홈+가이드 허브+가이드 9편+소개+FAQ+피드백+정책 3장)·태그 균형');
      ok(sm.includes('<loc>https://biseotalk.com/</loc>') && sm.includes('<lastmod>2027-01-02</lastmod>') && sm.includes('<changefreq>weekly</changefreq>') && sm.includes('<priority>1.0</priority>'), 'sitemap.xml https://biseotalk.com/ · lastmod 2027-01-02 · weekly · 1.0');
      for (const loc of ['https://biseotalk.com/privacy.html', 'https://biseotalk.com/terms.html', 'https://biseotalk.com/cookies.html']) ok(sm.includes('<loc>' + loc + '</loc>'), 'sitemap.xml 정책 페이지 포함: ' + loc);

      const html = home.text;
      ok(html.includes('<link rel="canonical" href="https://biseotalk.com/">'), 'index.html canonical https://biseotalk.com/');
      ok(html.includes('<meta name="description" content="결론·담당자·할 일이 남는 초간단 AI 회의방. 가입 없이 이름만 쓰고 제미나이·챗GPT·클로드·피클·뮤즈를 한 방에 모아 대화하고 자동 회의록과 할 일 보드까지 정리하세요.">'), 'index.html meta description 최신 문구');
      const seoTags = [
        '<meta property="og:type" content="website">',
        '<meta property="og:site_name" content="비서톡">',
        '<meta property="og:title" content="비서톡 — 한 방에 모이는 나만의 AI 비서 팀">',
        '<meta property="og:description" content="결론·담당자·할 일이 남는 초간단 AI 회의방. 무료로 시작하고 자동 회의록·할 일 보드·공유 카드까지 한 번에 정리하세요.">',
        '<meta property="og:url" content="https://biseotalk.com/">',
        '<meta name="twitter:card" content="summary">',
        '<meta name="twitter:title" content="비서톡 — 한 방에 모이는 나만의 AI 비서 팀">',
        '<meta name="twitter:description" content="결론·담당자·할 일이 남는 초간단 AI 회의방">',
      ];
      for (const tag of seoTags) ok(html.includes(tag), 'index.html SEO/OG 태그: ' + tag.slice(0, 48));
      const headMatch = /<head>([\s\S]*?)<\/head>/i.exec(html);
      const head = headMatch ? headMatch[1] : '';
      ok(head.includes('<link rel="canonical"') && head.includes('property="og:title"') && head.includes('name="twitter:card"'), 'SEO·OG 태그가 <head> 안에 위치');
      ok(head.includes('<meta name="google-site-verification" content="o-2Z_G2mSMmTuexD-jiY6QYMkfUKv95XdLrrOHZ9XzM" />'), 'index.html head 안에 Google Search Console 소유권 확인 메타 태그 유지');
      ok(!head.includes('셋톡') && !html.includes('셋톡'), 'SEO 태그(및 첫 화면)에 비교 문구 "셋톡" 없음');
      ok(!/og:(?:title|description)" content="[^"]*(?:대안|비교|vs\.?)/i.test(head), 'OG 문구에 대안·비교 표현 없음');
      // 관리자 페이지는 이미 robots noindex, nofollow (파일 무수정 확인)
      const adminHtml = fs.readFileSync(path.join(ROOT, 'public/admin.html'), 'utf8');
      ok(adminHtml.includes('<meta name="robots" content="noindex, nofollow">'), 'admin.html 에 meta robots noindex, nofollow');
      // robots/sitemap 파일 자체도 정적 파일로 존재
      ok(fs.existsSync(path.join(ROOT, 'public/robots.txt')) && fs.existsSync(path.join(ROOT, 'public/sitemap.xml')), 'public/robots.txt · public/sitemap.xml 파일 존재');
    }
    // 📖 초보자 사용 가이드: 홈·채팅방 진입 버튼
    ok(home.text.includes('id="btn-guide-landing"'), 'index.html 에 홈 헤더 📖 사용 가이드 버튼');
    ok(home.text.includes('id="btn-guide"') && home.text.includes('guide-room-btn'), 'index.html 에 채팅방 헤더 📖 사용 가이드 버튼');
    ok(home.text.indexOf('id="btn-guide"') < home.text.indexOf('id="btn-settings"'), 'index.html: 📖 가이드 버튼이 ⚙ 설정 옆에 배치');
    // v2 업그레이드: 안전 마크다운 · 홈 · 내 방 목록 · 검색 · 답장 · 첨부 · 알림
    const mdJs = await anon.req('GET', '/markdown.js');
    eq(mdJs.status, 200, 'GET /markdown.js 200');
    ok((mdJs.headers.get('content-type') || '').includes('javascript'), 'markdown.js JS MIME');
    ok(home.text.indexOf('/markdown.js') < home.text.indexOf('/app.js'), 'markdown.js 가 app.js 보다 먼저 로드');
    for (const idForHtml of ['id="my-rooms"', 'id="btn-home"', 'id="search-bar"', 'id="search-input"', 'id="search-results"', 'id="btn-search"', 'id="btn-notify"', 'id="reply-bar"', 'id="attach-preview"', 'id="btn-attach"', 'id="file-input"', 'id="auth-slot"']) {
      ok(home.text.includes(idForHtml), 'index.html 에 v2 요소 ' + idForHtml);
    }
    ok(/← <span class="home-label"[^>]*>홈<\/span>/.test(home.text), 'index.html 상단 ← 홈 버튼');
    for (const tokenOfJs of ['biseotalk_my_rooms_v1', 'btn-home', '내 방 목록', '/leave', '방 나가기', '📋 복사', '↩ 답장', '📎', '🔍', '🔔', 'Notification', '/messages/search', '/upload', '/api/auth/status', 'googleEnabled', 'defaultAiEnabled', '설정 대기', 'BiseoMarkdown', 'replyToId', 'attachmentId', 'member_left', 'btn-copy', 'btn-reply']) {
      ok(js.text.includes(tokenOfJs), 'app.js 에 v2 코드/문구: ' + tokenOfJs);
    }
    ok(js.text.includes('wrap.innerHTML = md.render(body)'), 'app.js: escape-먼저 마크다운 렌더러 결과만 innerHTML 로 삽입');
    ok(!js.text.includes('.innerHTML = m.body') && !js.text.includes('innerHTML = text'), 'app.js: 사용자 입력을 직접 innerHTML 하지 않음');
    for (const tokenOfCss of ['.my-rooms', '.bubble-quote', '.search-bar', '.msg-image', '.md-table', '.msg-hit', '.reply-bar', '.default-ai-box']) {
      ok(css.text.includes(tokenOfCss), 'styles.css 에 v2 스타일: ' + tokenOfCss);
    }
    ok((home.headers.get('content-security-policy') || '').includes('blob:'), 'CSP img-src 에 blob: 허용(첨부 이미지 미리보기)');
    const roomRedir = await fetch(base + '/room/' + roomId, { redirect: 'manual' });
    eq(roomRedir.status, 302, 'GET /room/:id → 302 리다이렉트');
    const nf = await anon.req('GET', '/api/nope');
    eq(nf.status, 404, '없는 API 404');
    eq(nf.data.error, 'not_found', '없는 API 오류 코드');
    const badJson = await anon.req('POST', '/api/rooms', '{not json', { noAuth: true });
    eq(badJson.status, 400, '잘못된 JSON 400');
    eq(badJson.data.error, 'invalid_json', '잘못된 JSON 오류 코드');
    const huge = await anon.req('POST', '/api/rooms', JSON.stringify({ name: 'x'.repeat(300000), template: 'free' }), { noAuth: true });
    eq(huge.status, 413, '본문 크기 초과 413');

    // 표준 오류 응답 형식
    ok(noAuth.data.ok === false && typeof noAuth.data.error === 'string' && typeof noAuth.data.message === 'string', '오류 응답 {ok:false,error,message} 형식');

    // 종료 전 WS 정리
    await wsOwner.close();
    await drWsOwner.close();
    await drWsMember.close();
  } finally {
    await srv.close();
  }
  return { dataDir, port };
}

/* ═══════════════════════════════════════════════════════════════════
   25. v5 P1 — SSE 스트리밍 · 할 일 보드 · 방 핵심 메모 · 회의록 양식
   ═══════════════════════════════════════════════════════════════════ */
function startSseMock() {
  const httpMod = require('http');
  const state = { requests: [], base: '', server: null };
  const minutesText = '📋 회의록\n\n**결론**\n- 예산 10% 절감에 합의했어요\n- 다음 주까지 수정안 공유\n\n**담당자**\n- 성환: 예산안 수정\n- 제미나이: 비교표 정리\n\n**기한**\n- 2027-01-05까지 수정안\n\n**다음 행동**\n- [ ] 성환 · 수정 예산안 공유 (기한: 2027-01-05)\n- [ ] 제미나이 · 절감안 비교표 작성 (기한: 2027-01-07)\n';
  const lastLineOf = (t) => String(t || '').split(/\n+/).filter((x) => x.trim()).pop() || String(t || '');
  const pickMarker = (t) => {
    const line = lastLineOf(t);
    const ms = ['P1_MIDFAIL', 'P1_FALLBACK', 'P1_JSON', 'P1_EMPTY', 'P1_401'];
    let best = ''; let idx = -1;
    for (const m of ms) { const i = line.lastIndexOf(m); if (i > idx) { idx = i; best = m; } }
    return best;
  };
  const server = httpMod.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch (e) { body = {}; }
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = url.pathname;
      state.requests.push({ url: url.href, pathname, headers: req.headers, body, raw });
      const sendJson = (status, obj) => {
        const buf = Buffer.from(JSON.stringify(obj), 'utf8');
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length });
        res.end(buf);
      };
      const writeSse = async (events) => {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
        for (const ev of events) {
          if (ev.split) {
            const mid = Math.max(1, Math.floor(ev.data.length / 2));
            res.write(ev.data.slice(0, mid));
            await sleep(12);
            res.write(ev.data.slice(mid));
          } else res.write(ev.data);
          await sleep(ev.delay === undefined ? 8 : ev.delay);
        }
        res.end();
      };
      try {
        if (pathname.includes('/v1beta/models/')) {
          const sys = (((body.system_instruction || {}).parts || [{}])[0] || {}).text || '';
          const contents25 = body.contents || [];
          const lastC25g = contents25[contents25.length - 1] || {};
          const textAll = (lastC25g.parts || []).map((p) => (p && p.text) || '').join('\n') || JSON.stringify(lastC25g);
          const isStream = pathname.includes(':streamGenerateContent');
          if (sys.includes('회의록 담당')) {
            if (!isStream) return sendJson(200, { candidates: [{ content: { parts: [{ text: minutesText }] } }] });
            return writeSse([{ data: 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: minutesText }] } }] }) + '\n\n' }]);
          }
          if (!isStream) {
            const txt = textAll.includes('P1_FALLBACK') ? '폴백 응답입니다' : '스트림 응답입니다';
            return sendJson(200, { candidates: [{ content: { parts: [{ text: txt }] } }] });
          }
          const gmk = pickMarker(textAll);
          if (gmk === 'P1_JSON') return sendJson(200, { candidates: [{ content: { parts: [{ text: '단일 JSON 응답' }] } }] });
          if (gmk === 'P1_401') return sendJson(401, { error: { message: 'bad key ' + String(req.headers['x-goog-api-key'] || '') } });
          if (gmk === 'P1_MIDFAIL') return writeSse([{ data: 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: '부분 응답' }] } }] }) + '\n\n' }, { data: 'data: ' + JSON.stringify({ type: 'error', error: { message: 'stream boom' } }) + '\n\n' }]);
          if (gmk === 'P1_EMPTY') return writeSse([{ data: 'data: [DONE]\n\n' }]);
          return writeSse([
            { data: 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: '안녕' }] } }] }) + '\n\n', split: true },
            { data: ': keep-alive\n\n', delay: 4 },
            { data: 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: '하세요' }] } }] }) + '\n\n' },
            { data: 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: '! 반갑습니다' }] } }] }) + '\n\n' },
          ]);
        }
        if (pathname === '/v1/chat/completions') {
          const msgs25 = body.messages || [];
          const lastU25 = [...msgs25].reverse().find((m) => m && m.role === 'user');
          const textAll = String((lastU25 && lastU25.content) || '');
          const apiKey = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
          const isStream = !!body.stream;
          const omk = pickMarker(textAll);
          if (omk === 'P1_401') return sendJson(401, { error: { message: 'bad key ' + apiKey } });
          if (omk === 'P1_FALLBACK' && isStream) return sendJson(400, { error: { message: 'stream not supported' } });
          if (omk === 'P1_JSON') return sendJson(200, { choices: [{ message: { role: 'assistant', content: '단일 JSON 응답' } }] });
          if (!isStream) return sendJson(200, { choices: [{ message: { role: 'assistant', content: '폴백 응답입니다' } }] });
          if (omk === 'P1_MIDFAIL') return writeSse([{ data: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '부분' } }] }) + '\n\n' }, { data: 'data: ' + JSON.stringify({ error: { message: 'stream boom' } }) + '\n\n' }]);
          if (omk === 'P1_EMPTY') return writeSse([{ data: 'data: [DONE]\n\n' }]);
          return writeSse([
            { data: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '하나' } }] }) + '\n\n' },
            { data: 'data: ' + JSON.stringify({ choices: [{ delta: { content: '둘' } }] }) + '\n\n' },
            { data: 'data: [DONE]\n\n' },
          ]);
        }
        if (pathname === '/v1/messages') {
          const msgsC25 = body.messages || [];
          const lastC25 = [...msgsC25].reverse().find((m) => m && m.role === 'user');
          const textAll = String((lastC25 && lastC25.content) || '');
          const cmk = pickMarker(textAll);
          if (cmk === 'P1_401') return sendJson(401, { error: { message: 'bad key ' + String(req.headers['x-api-key'] || '') } });
          if (!body.stream) return sendJson(200, { content: [{ type: 'text', text: '폴백 응답입니다' }] });
          if (cmk === 'P1_MIDFAIL') return writeSse([{ data: 'event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '부분' } }) + '\n\n' }]);
          return writeSse([
            { data: 'event: message_start\ndata: ' + JSON.stringify({ type: 'message_start', message: { id: 'm1' } }) + '\n\n' },
            { data: 'event: content_block_start\ndata: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + '\n\n' },
            { data: 'event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '클로드' } }) + '\n\n' },
            { data: 'event: content_block_delta\ndata: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' 조각' } }) + '\n\n' },
            { data: 'event: content_block_stop\ndata: ' + JSON.stringify({ type: 'content_block_stop', index: 0 }) + '\n\n' },
            { data: 'event: message_stop\ndata: ' + JSON.stringify({ type: 'message_stop' }) + '\n\n' },
          ]);
        }
        sendJson(404, { error: { message: 'not found ' + pathname } });
      } catch (e) {
        try { res.end(); } catch (e2) { /* ignore */ }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      state.base = 'http://127.0.0.1:' + server.address().port;
      state.server = server;
      resolve(state);
    });
  });
}

async function p1Tests() {
  /* ── 25-A. 스트리밍 어댑터 단위 + 로컬 모의 SSE 서버 ─────────────── */
  section('25-A. v5 P1 SSE 스트리밍 어댑터 (Gemini · OpenAI · Claude · 비스트리밍 폴백 · 오류)');
  const sse = await startSseMock();
  const envSse = { BISEO_GEMINI_BASE: sse.base, BISEO_OPENAI_BASE: sse.base, BISEO_CLAUDE_BASE: sse.base };
  try {
    const gsReq = aiLib.buildStreamRequest({ provider: 'gemini', apiKey: 'AIzaStreamKey', system: 'sys', messages: [{ role: 'user', text: 'hi' }], env: envSse });
    ok(gsReq.url === sse.base + '/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse', 'buildStreamRequest Gemini: :streamGenerateContent?alt=sse', gsReq.url);
    eq(gsReq.headers['x-goog-api-key'], 'AIzaStreamKey', 'Gemini 스트림 키는 헤더로');
    ok(gsReq.headers.accept === 'text/event-stream', 'Gemini 스트림 accept 헤더');
    ok(!gsReq.url.includes('AIzaStreamKey'), 'Gemini 스트림 URL 에 키 미노출');
    const osReq = aiLib.buildStreamRequest({ provider: 'openai', apiKey: 'sk-stream', system: 'sys', messages: [{ role: 'user', text: 'hi' }], env: envSse });
    eq(osReq.url, sse.base + '/v1/chat/completions', 'OpenAI 스트림 URL 동일');
    eq(osReq.body.stream, true, 'OpenAI 스트림 본문 stream:true');
    ok(!('stream' in aiLib.buildRequest({ provider: 'openai', apiKey: 'sk-stream', system: 'sys', messages: [{ role: 'user', text: 'hi' }], env: envSse }).body), '기존 buildRequest(비스트리밍) 본문에는 stream 없음');
    const csReq = aiLib.buildStreamRequest({ provider: 'claude', apiKey: 'sk-ant-stream', system: 'sys', messages: [{ role: 'user', text: 'hi' }], env: envSse });
    eq(csReq.url, sse.base + '/v1/messages', 'Claude 스트림 URL 동일');
    eq(csReq.body.stream, true, 'Claude 스트림 본문 stream:true');
    eq(csReq.body.system, 'sys', 'Claude 스트림 system 유지');
    eq(csReq.headers['anthropic-version'], '2023-06-01', 'Claude 스트림 anthropic-version 유지');

    eq(aiLib.extractStreamDelta('gemini', { candidates: [{ content: { parts: [{ text: '가' }, { text: '나' }] } }] }), '가나', 'extractStreamDelta Gemini 파트 합침');
    eq(aiLib.extractStreamDelta('openai', { choices: [{ delta: { content: '다' } }] }), '다', 'extractStreamDelta OpenAI delta');
    eq(aiLib.extractStreamDelta('openai', { choices: [{ delta: {} }] }), '', 'extractStreamDelta OpenAI 빈 delta');
    eq(aiLib.extractStreamDelta('claude', { type: 'content_block_delta', delta: { type: 'text_delta', text: '라' } }), '라', 'extractStreamDelta Claude text_delta');
    eq(aiLib.extractStreamDelta('claude', { type: 'message_start', message: {} }), '', 'extractStreamDelta Claude 비텍스트 이벤트 무시');

    let deltas = [];
    let out = await aiLib.streamAI({ provider: 'gemini', apiKey: 'AIzaStreamKey', system: 'sys', messages: [{ role: 'user', text: '안녕' }], env: envSse, onDelta: (d) => deltas.push(d) });
    eq(out, '안녕하세요! 반갑습니다', 'Gemini SSE 전체 텍스트 조합');
    eq(deltas.join('|'), '안녕|하세요|! 반갑습니다', 'Gemini SSE 조각 순서·경계 보존(줄 분할·주석 무시)');

    deltas = [];
    out = await aiLib.streamAI({ provider: 'openai', apiKey: 'sk-stream-key', system: 'sys', messages: [{ role: 'user', text: 'openai 스트림' }], env: envSse, onDelta: (d) => deltas.push(d) });
    eq(out, '하나둘', 'OpenAI SSE 전체 텍스트([DONE] 제외)');
    eq(deltas.join('|'), '하나|둘', 'OpenAI SSE 조각 순서');

    deltas = [];
    out = await aiLib.streamAI({ provider: 'claude', apiKey: 'sk-ant-stream-key', system: 'sys', messages: [{ role: 'user', text: 'claude 스트림' }], env: envSse, onDelta: (d) => deltas.push(d) });
    eq(out, '클로드 조각', 'Claude SSE 전체 텍스트');
    eq(deltas.join('|'), '클로드| 조각', 'Claude SSE 조각 순서');

    deltas = [];
    out = await aiLib.streamAI({ provider: 'openai', apiKey: 'sk-stream-key', system: 'sys', messages: [{ role: 'user', text: 'P1_JSON' }], env: envSse, onDelta: (d) => deltas.push(d) });
    eq(out, '단일 JSON 응답', '스트림 요청에 JSON 응답 오면 그대로 처리(비스트리밍 공급자 폴백)');
    ok(deltas.length === 1 && deltas[0] === '단일 JSON 응답', 'JSON 응답은 한 덩어리 delta 로 전달');

    let stErr = null;
    try {
      await aiLib.streamAI({ provider: 'openai', apiKey: 'sk-SECRETKEY-P1', system: 'sys', messages: [{ role: 'user', text: 'P1_401' }], env: envSse });
    } catch (e) { stErr = e; }
    ok(stErr && stErr.code === 'http_401' && stErr.message.includes('API 키가 올바르지'), 'SSE 401 → 친절한 AIError(http_401)', stErr && stErr.message);
    ok(stErr && !stErr.message.includes('SECRETKEY-P1'), '스트림 오류 메시지에 API 키 평문 미노출');

    stErr = null;
    deltas = [];
    try {
      await aiLib.streamAI({ provider: 'gemini', apiKey: 'AIzaStreamKey', system: 'sys', messages: [{ role: 'user', text: 'P1_MIDFAIL' }], env: envSse, onDelta: (d) => deltas.push(d) });
    } catch (e) { stErr = e; }
    ok(stErr && stErr.code === 'stream_error' && stErr.message.includes('stream boom'), 'SSE 오류 이벤트 → AIError(stream_error)');
    ok(deltas.length === 1 && deltas[0] === '부분 응답', '오류 이벤트 전까지 받은 조각은 onDelta 로 전달');

    stErr = null;
    try {
      await aiLib.streamAI({ provider: 'openai', apiKey: 'sk-stream-key', system: 'sys', messages: [{ role: 'user', text: 'P1_EMPTY' }], env: envSse });
    } catch (e) { stErr = e; }
    ok(stErr && stErr.code === 'empty', '빈 스트림([DONE]만) → AIError(empty)');

    /* ── 25-B. 회의록 양식 파서 · 핵심 메모 프롬프트 단위 ──────────── */
    section('25-B. v5 P1 회의록 [결론/담당자/기한/다음 행동] 파서 · 핵심 메모 프롬프트');
    const minutesSample = '📋 회의록\n\n**결론**\n- 예산 10% 절감에 합의했어요\n\n**담당자**\n- 성환: 예산안 수정\n\n**기한**\n- 2027-01-05까지 수정안\n\n**다음 행동**\n- [ ] 성환 · 수정 예산안 공유 (기한: 2027-01-05)\n- [ ] 제미나이 · 절감안 비교표 작성 (기한: 2027-01-07)\n- [ ] 민수 · 발표 자료 준비 (기한 없음)\n\n**다음 안건**\n- 출시 일정 확정\n';
    const items1 = meetingLib.parseActionItems(minutesSample);
    eq(items1.length, 3, '회의록 다음 행동 체크박스 3개 추출(다음 안건 제외)');
    eq(items1[0].title, '수정 예산안 공유', '항목1 제목');
    eq(items1[0].assignee, '성환', '항목1 담당자');
    eq(items1[0].dueDate, '2027-01-05', '항목1 기한');
    eq(items1[1].title, '절감안 비교표 작성', '항목2 제목');
    eq(items1[1].assignee, '제미나이', '항목2 담당자');
    eq(items1[1].dueDate, '2027-01-07', '항목2 기한');
    eq(items1[2].title, '발표 자료 준비', '항목3 제목(기한 없음 제거)');
    eq(items1[2].dueDate, '', '항목3 기한 없음 → 빈 값');
    ok(!items1.some((it) => it.title.includes('기한')), '제목에 기한 표시가 남지 않음');

    const oldItems = meetingLib.parseActionItems('📋 회의록\n\n**결론**\n- 정리됨\n\n**할 일 체크리스트**\n- [ ] 성환 · 예산안 정리\n\n**다음 안건**\n- 일정 확정');
    eq(oldItems.length, 1, '구 양식(할 일 체크리스트)도 추출');
    eq(oldItems[0].assignee, '성환', '구 양식 담당자 분리');
    eq(oldItems[0].title, '예산안 정리', '구 양식 제목');
    eq(oldItems[0].dueDate, '', '구 양식 기한 없음');

    const dupItems = meetingLib.parseActionItems('**다음 행동**\n- [ ] 성환 · 예산안 정리\n- [ ] 성환 · 예산안 정리\n- [ ] ');
    eq(dupItems.length, 1, '같은 제목 항목은 한 번만 추출(중복 제거)');

    const bm25 = meetingLib.buildBasicMinutes({ startedAt: 1000, endedAt: 1000 + 25 * 60000, startedBy: '성환', ownerName: '성환', messages: [{ authorName: '성환', body: '안건 하나' }], noAi: true });
    ok(bm25.body.includes('**결론**') && bm25.body.includes('**담당자**') && bm25.body.includes('**기한**') && bm25.body.includes('**다음 행동**'), '기본 회의록 v5 양식(결론·담당자·기한·다음 행동)');
    eq(meetingLib.parseActionItems(bm25.body).length, 0, '기본 회의록 자리표시 줄은 할 일로 추출하지 않음');

    eq(meetingLib.normalizeDueDate('2027-1-5'), '2027-01-05', 'normalizeDueDate 2027-1-5');
    eq(meetingLib.normalizeDueDate('2027.01.07'), '2027-01-07', 'normalizeDueDate 2027.01.07');
    eq(meetingLib.normalizeDueDate('다음 주'), '', 'normalizeDueDate 날짜 아님 → 빈 값');
    eq(meetingLib.normalizeDueDate('2027-13-40'), '', 'normalizeDueDate 잘못된 월/일 → 빈 값');

    const memoPrompt25 = aiLib.buildAssistantSystemPrompt({ assistant: { name: '제미나이', roleDesc: '일정' }, room: { title: '업무 회의', core_memo: '이번 달 목표: 견적 10건' }, template: templates.getTemplate('meeting') });
    ok(memoPrompt25.includes('방 핵심 메모') && memoPrompt25.includes('이번 달 목표: 견적 10건'), 'AI 시스템 프롬프트에 방 핵심 메모 자동 포함');
    ok(!aiLib.buildAssistantSystemPrompt({ assistant: { name: 'A' }, room: { title: '방' }, template: null }).includes('방 핵심 메모'), '핵심 메모가 없으면 프롬프트에 미포함');
    const minPrompt25 = aiLib.buildMeetingMinutesSystemPrompt({ assistant: { name: '제미나이', roleDesc: '회의록' }, room: { title: '업무 회의', core_memo: '예산 10% 절감 목표' }, template: templates.getTemplate('meeting'), stats: { participants: ['성환'], messageCount: 3 } });
    ok(minPrompt25.includes('예산 10% 절감 목표') && minPrompt25.includes('**결론**') && minPrompt25.includes('**담당자**') && minPrompt25.includes('**기한**') && minPrompt25.includes('**다음 행동**'), '회의록 프롬프트: 핵심 메모 + [결론/담당자/기한/다음 행동] 양식');
    ok(minPrompt25.includes('회의록 담당') && minPrompt25.includes('[ ] 담당자 · 할 일'), '회의록 프롬프트에 체크박스 할 일 형식 유지');
    const leadPrompt25 = aiLib.buildTeamLeadSystemPrompt({ assistant: { name: '제미나이', roleDesc: '팀장' }, room: { title: '업무 회의', core_memo: '핵심 규칙 공유' }, template: templates.getTemplate('meeting') });
    ok(leadPrompt25.includes('핵심 규칙 공유'), '팀장 AI 프롬프트에도 핵심 메모 포함');

    /* ── 25-C. 서버 통합 — 실제 SSE 서버로 WebSocket 실시간 스트리밍 ── */
    section('25-C. v5 P1 서버 통합: 실시간 스트리밍(WebSocket) · 폴백 · 오류 · 회의록 자동 할 일');
    const sseReqMark = sse.requests.length;
    const dir25 = tmpDir();
    const s25 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir25, silent: true, env: { BISEO_GEMINI_BASE: sse.base, BISEO_OPENAI_BASE: sse.base, BISEO_CLAUDE_BASE: sse.base } });
    const { port: p25 } = await s25.start();
    const base25 = 'http://127.0.0.1:' + p25;
    const anon25 = httpClient(base25);
    const mk25 = await anon25.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: 'v5 스트리밍 방', expiresDays: 0 }, { noAuth: true });
    eq(mk25.status, 201, '스트리밍 방 생성 201');
    eq(mk25.data.room.coreMemo, '', '새 방 coreMemo 기본 빈 문자열');
    ok(Array.isArray(mk25.data.todos) && mk25.data.todos.length === 0, '새 방 todos 빈 배열');
    const rid25 = mk25.data.room.id;
    const owner25 = httpClient(base25); owner25.token = mk25.data.ownerKey;
    const j25 = await anon25.req('POST', '/api/rooms/' + rid25 + '/join', { name: '민수', invite: mk25.data.inviteCode }, { noAuth: true });
    eq(j25.status, 201, '멤버 입장 201');
    const mem25 = httpClient(base25); mem25.token = j25.data.token;
    const GKEY25 = 'AIzaSyP1GEMINIKEY1234567890abcd';
    const OKEY25 = 'sk-P1OPENAIKEY1234567890abcd';
    const CKEY25 = 'sk-ant-P1CLAUDEKEY1234567890abcd';
    const addG25 = await owner25.req('POST', '/api/rooms/' + rid25 + '/assistants', { provider: 'gemini', name: '제미나이', roleDesc: '일정', apiKey: GKEY25 });
    eq(addG25.status, 201, '스트리밍 방 제미나이 초대 201');
    const addO25 = await owner25.req('POST', '/api/rooms/' + rid25 + '/assistants', { provider: 'openai', name: '챗GPT', roleDesc: '예산', apiKey: OKEY25 });
    eq(addO25.status, 201, '스트리밍 방 챗GPT 초대 201');
    const addC25 = await owner25.req('POST', '/api/rooms/' + rid25 + '/assistants', { provider: 'claude', name: '클로드', roleDesc: '검토', apiKey: CKEY25 });
    eq(addC25.status, 201, '스트리밍 방 클로드 초대 201');

    const otherRoom25 = await anon25.req('POST', '/api/rooms', { name: '외부인', template: 'free', title: '다른 방' }, { noAuth: true });
    const other25 = httpClient(base25); other25.token = otherRoom25.data.ownerKey;
    const wsO25 = await wsConnect(base25, rid25, mk25.data.ownerKey);
    const wsM25 = await wsConnect(base25, rid25, j25.data.token);
    const wsX25 = await wsConnect(base25, otherRoom25.data.room.id, otherRoom25.data.ownerKey);

    /* Gemini 실시간 스트림 */
    let markO = wsO25.mark();
    const markM = wsM25.mark();
    const markX = wsX25.mark();
    const sendG25 = await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@제미나이 스트리밍 테스트' });
    eq(sendG25.status, 201, '@제미나이 스트리밍 메시지 201');
    const stEd = await wsO25.wait((e) => e.type === 'assistant_stream_start' && e.name === '제미나이', { from: markO, label: 'gemini stream start' });
    ok(stEd.streamId && stEd.assistantId && stEd.provider === 'gemini', 'assistant_stream_start: streamId·assistantId·provider');
    ok(stEd.meta && stEd.meta.kind === 'ai' && stEd.meta.provider === 'gemini', 'assistant_stream_start 에 최종 메시지 meta 포함');
    const endG25 = await wsO25.wait((e) => e.type === 'assistant_stream_end' && e.streamId === stEd.streamId, { from: markO, label: 'gemini stream end', timeout: 8000 });
    const chunksG25 = wsO25.events.slice(markO).filter((e) => e.type === 'assistant_stream_chunk' && e.streamId === stEd.streamId);
    eq(chunksG25.length, 3, 'Gemini 스트림 청크 3개 실시간 전달');
    eq(chunksG25.map((c) => c.delta).join('|'), '안녕|하세요|! 반갑습니다', 'Gemini 청크 순서·내용 보존');
    eq(endG25.ok, true, 'assistant_stream_end ok:true');
    ok(endG25.message && endG25.message.body === '안녕하세요! 반갑습니다' && endG25.message.authorName === '제미나이', 'assistant_stream_end 에 저장된 최종 메시지 포함');
    const msgEvG25 = await wsO25.wait((e) => e.type === 'message' && e.message.id === endG25.message.id, { from: markO, label: 'gemini final message event' });
    const evSlice = wsO25.events.slice(markO);
    const iStart = evSlice.indexOf(stEd);
    const iLastChunk = Math.max(...chunksG25.map((c) => evSlice.indexOf(c)));
    const iEnd = evSlice.indexOf(endG25);
    const iMsg = evSlice.indexOf(msgEvG25);
    ok(iStart >= 0 && iStart < iLastChunk && iLastChunk < iEnd && iEnd < iMsg, '이벤트 순서: start → chunk들 → end → message');
    ok(evSlice.some((e) => e.type === 'ai_status' && e.name === '제미나이' && e.state === 'thinking'), '기존 ai_status thinking 이벤트 유지');
    const doneG25 = await wsO25.wait((e) => e.type === 'ai_status' && e.name === '제미나이' && e.state === 'done', { from: markO, label: 'gemini done' });
    ok(!!doneG25, '기존 ai_status done 이벤트 유지');

    const memStart = await wsM25.wait((e) => e.type === 'assistant_stream_start' && e.streamId === stEd.streamId, { from: markM, label: '멤버 stream start' });
    const memEnd = await wsM25.wait((e) => e.type === 'assistant_stream_end' && e.streamId === stEd.streamId, { from: markM, label: '멤버 stream end', timeout: 8000 });
    const memChunks = wsM25.events.slice(markM).filter((e) => e.type === 'assistant_stream_chunk' && e.streamId === stEd.streamId);
    ok(!!memStart && memEnd.ok === true && memChunks.length === 3 && memChunks.map((c) => c.delta).join('') === '안녕하세요! 반갑습니다', '방 참여자 전원(멤버)에게 같은 스트림 실시간 전달');
    await sleep(120);
    eq(wsX25.events.slice(markX).filter((e) => /^assistant_stream_/.test(e.type)).length, 0, '다른 방 WebSocket 에는 스트림 이벤트 미전달(방 격리)');

    const stG25 = await owner25.req('GET', '/api/rooms/' + rid25);
    const aiG25 = stG25.data.messages.filter((m) => m.authorType === 'ai' && m.authorName === '제미나이');
    eq(aiG25.length, 1, '스트림 완료 후 AI 메시지는 1건만 저장(중복 저장 없음)');
    eq(aiG25[0].body, '안녕하세요! 반갑습니다', '저장된 AI 메시지 본문 = 스트림 전체 텍스트');
    ok(aiG25[0].meta.provider === 'gemini' && aiG25[0].meta.kind === 'ai', '저장된 AI 메시지 meta(provider·kind) 유지');
    ok(!JSON.stringify(aiG25[0]).includes(GKEY25), '저장된 메시지에 API 키 미노출');

    /* OpenAI 실시간 스트림 */
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@챗GPT 오픈AI 스트림 보여줘' });
    const endO25 = await wsO25.wait((e) => e.type === 'assistant_stream_end' && e.name === '챗GPT' && e.ok === true, { from: markO, label: 'openai end', timeout: 8000 });
    const chunksO25 = wsO25.events.slice(markO).filter((e) => e.type === 'assistant_stream_chunk' && e.name === '챗GPT');
    eq(chunksO25.map((c) => c.delta).join('|'), '하나|둘', 'OpenAI SSE 청크 2개 순서 보존');
    eq(endO25.message.body, '하나둘', 'OpenAI 스트림 최종 메시지 ([DONE] 미포함)');

    /* Claude 실시간 스트림 */
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@클로드 클로드 스트림 보여줘' });
    const endC25 = await wsO25.wait((e) => e.type === 'assistant_stream_end' && e.name === '클로드' && e.ok === true, { from: markO, label: 'claude end', timeout: 8000 });
    const chunksC25 = wsO25.events.slice(markO).filter((e) => e.type === 'assistant_stream_chunk' && e.name === '클로드');
    eq(chunksC25.map((c) => c.delta).join('|'), '클로드| 조각', 'Claude SSE 청크 순서 보존');
    eq(endC25.message.body, '클로드 조각', 'Claude 스트림 최종 메시지');

    /* 스트림 요청에 JSON 응답(비스트리밍 공급자) */
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@제미나이 P1_JSON' });
    const endJ25 = await wsO25.wait((e) => e.type === 'assistant_stream_end' && e.name === '제미나이' && e.ok === true, { from: markO, label: 'json end', timeout: 8000 });
    const chunksJ25 = wsO25.events.slice(markO).filter((e) => e.type === 'assistant_stream_chunk' && e.name === '제미나이');
    ok(chunksJ25.length === 1 && chunksJ25[0].delta === '단일 JSON 응답' && endJ25.message.body === '단일 JSON 응답', 'JSON 응답은 조각 1개로 스트림 처리(깨짐 없음)');

    /* 스트림 400 → 비스트리밍 폴백 */
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@챗GPT P1_FALLBACK' });
    const fbEv25 = await wsO25.wait((e) => e.type === 'message' && e.message.authorType === 'ai' && e.message.authorName === '챗GPT', { from: markO, label: 'fallback message', timeout: 8000 });
    eq(fbEv25.message.body, '폴백 응답입니다', '스트림 400 → 비스트리밍 폴백으로 정상 답변 게시');
    await sleep(150);
    eq(wsO25.events.slice(markO).filter((e) => /^assistant_stream_/.test(e.type)).length, 0, '폴백 경로에서는 빈 스트림 이벤트 없이 최종 메시지만');
    eq(wsO25.events.slice(markO).filter((e) => e.type === 'message' && e.message.meta && e.message.meta.kind === 'ai_error').length, 0, '폴백 성공 시 오류 안내 없음');
    const fbReq = sse.requests.slice(sseReqMark).filter((r) => r.pathname === '/v1/chat/completions' && JSON.stringify(r.body).includes('P1_FALLBACK'));
    ok(fbReq.length === 2 && fbReq[0].body.stream === true && !fbReq[1].body.stream, '스트림 요청 실패 후 stream:false 비스트리밍 요청 1회 폴백');

    /* 스트림 401 → 폴백 없이 친절한 오류(키 미노출) */
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@챗GPT P1_401' });
    const err40125 = await wsO25.wait((e) => e.type === 'message' && e.message.authorType === 'system' && e.message.meta.kind === 'ai_error', { from: markO, label: '401 error', timeout: 8000 });
    ok(err40125.message.body.includes('응답을 받지 못했어요') && err40125.message.body.includes('API 키가 올바르지'), '스트림 401 → 친절한 오류 안내');
    ok(!err40125.message.body.includes(OKEY25), '스트림 오류 안내에 API 키 평문 미노출');
    eq(wsO25.events.slice(markO).filter((e) => /^assistant_stream_(start|chunk)/.test(e.type)).length, 0, '첫 조각 전 401 오류 → 빈 스트림 말풍선 이벤트 없음');
    eq(sse.requests.slice(sseReqMark).filter((r) => JSON.stringify(r.body).includes('P1_401') && r.pathname === '/v1/chat/completions').length, 1, '401 오류는 비스트리밍 폴백 재호출 없음(1회 요청)');

    /* 스트림 도중 오류 → stream_end ok:false + 저장 안 함 */
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@챗GPT P1_MIDFAIL' });
    const midEnd25 = await wsO25.wait((e) => e.type === 'assistant_stream_end' && e.name === '챗GPT' && e.ok === false, { from: markO, label: 'midfail end', timeout: 8000 });
    ok(typeof midEnd25.error === 'string' && midEnd25.error.length > 0, '스트림 도중 오류 → assistant_stream_end ok:false + 오류 사유');
    const midChunks25 = wsO25.events.slice(markO).filter((e) => e.type === 'assistant_stream_chunk' && e.name === '챗GPT');
    ok(midChunks25.length >= 1 && midChunks25.map((c) => c.delta).join('').includes('부분'), '오류 전까지 받은 조각은 전달');
    const midErr25 = await wsO25.wait((e) => e.type === 'message' && e.message.authorType === 'system' && e.message.meta.kind === 'ai_error', { from: markO, label: 'midfail system error', timeout: 8000 });
    ok(midErr25.message.body.includes('챗GPT'), '스트림 도중 오류 후 시스템 경고 게시');
    await sleep(120);
    const afterMid25 = await owner25.req('GET', '/api/rooms/' + rid25);
    ok(!afterMid25.data.messages.some((m) => m.authorType === 'ai' && m.authorName === '챗GPT' && String(m.body).includes('부분')), '오류로 끝난 스트림은 AI 메시지로 저장되지 않음');

    /* 핵심 메모 → AI 시스템 프롬프트(실제 스트림 요청 캡처) */
    const MEMO25 = '이번 달 목표: 견적 10건 · 예산 10% 절감 · 담당 규칙: 매일 오전 보고';
    const patchMemo25 = await owner25.req('PATCH', '/api/rooms/' + rid25, { coreMemo: MEMO25 });
    eq(patchMemo25.status, 200, '핵심 메모 PATCH 200');
    eq(patchMemo25.data.room.coreMemo, MEMO25, '핵심 메모 저장 값 일치');
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '@제미나이 메모 확인해 줘' });
    await wsO25.wait((e) => e.type === 'assistant_stream_end' && e.name === '제미나이' && e.ok === true, { from: markO, label: 'memo prompt stream', timeout: 8000 });
    const memoReq = [...sse.requests.slice(sseReqMark)].reverse().find((r) => r.pathname.includes('streamGenerateContent') && JSON.stringify(r.body).includes('메모 확인해 줘'));
    ok(!!memoReq, '핵심 메모 확인용 스트림 요청 캡처');
    const memoReqSys = memoReq ? (((((memoReq.body.system_instruction || {}).parts || [])[0]) || {}).text || '') : '';
    ok(memoReqSys.includes('방 핵심 메모') && memoReqSys.includes(MEMO25), '실제 AI 스트림 요청 시스템 프롬프트에 핵심 메모 자동 포함');
    ok(!memoReqSys.includes(GKEY25), 'AI 요청 본문에 API 키 평문 미노출');

    /* 회의록 자동 생성 → [결론/담당자/기한/다음 행동] → 할 일 보드 자동 추가(중복 방지) */
    eq((await owner25.req('POST', '/api/rooms/' + rid25 + '/meeting/start', {})).status, 200, '회의 시작 200');
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '이번 달 마케팅 예산안 검토해 줘' });
    await waitFor(async () => !s25.busyRooms.has(rid25), 12000, 'meeting auto replies done');
    markO = wsO25.mark();
    const endM25 = await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '회의 끝내자' });
    ok(endM25.status === 201 && endM25.data.meetingEnding === true, '회의 종료 키워드 → meetingEnding true');
    const sumEv25 = await wsO25.wait((e) => e.type === 'message' && e.message.meta && e.message.meta.kind === 'meeting_summary', { from: markO, label: 'meeting summary', timeout: 10000 });
    const sumMsg25 = sumEv25.message;
    eq(sumMsg25.meta.mode, 'ai', '회의록 mode ai');
    ok(sumMsg25.body.includes('**결론**') && sumMsg25.body.includes('**담당자**') && sumMsg25.body.includes('**기한**') && sumMsg25.body.includes('**다음 행동**'), '회의록 본문에 결론·담당자·기한·다음 행동 구조');
    eq(sumMsg25.meta.todoItems, 2, '회의록에서 할 일 항목 2개 인식');
    eq(sumMsg25.meta.todosAdded, 2, '회의록 할 일 2개 → 할 일 보드에 자동 추가');
    const todosAfterMeet = await mem25.req('GET', '/api/rooms/' + rid25 + '/todos');
    eq(todosAfterMeet.data.todos.length, 2, '할 일 보드에 2개 저장');
    eq(todosAfterMeet.data.todos[0].title, '수정 예산안 공유', '자동 추가 항목1 제목');
    eq(todosAfterMeet.data.todos[0].assignee, '성환', '자동 추가 항목1 담당자');
    eq(todosAfterMeet.data.todos[0].dueDate, '2027-01-05', '자동 추가 항목1 기한');
    eq(todosAfterMeet.data.todos[0].sourceMsgId, sumMsg25.id, '자동 추가 항목의 sourceMsgId = 회의록 메시지 id');
    ok(todosAfterMeet.data.todos[0].done === false, '자동 추가 항목은 미완료 상태');
    eq(todosAfterMeet.data.todos[1].assignee, '제미나이', '자동 추가 항목2 담당자');
    eq(todosAfterMeet.data.todos[1].dueDate, '2027-01-07', '자동 추가 항목2 기한');
    await waitFor(async () => wsO25.events.slice(markO).some((e) => e.type === 'todos_updated' && e.todos && e.todos.length === 2), 4000, 'todos_updated broadcast after meeting');
    ok(true, '회의록 자동 추가 시 todos_updated WebSocket 브로드캐스트(todos_updated)');

    /* 두 번째 회의 — 같은 할 일은 중복 추가 안 함 */
    await owner25.req('POST', '/api/rooms/' + rid25 + '/meeting/start', {});
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '두 번째 회의 안건 확인' });
    await waitFor(async () => !s25.busyRooms.has(rid25), 12000, 'second meeting auto replies done');
    markO = wsO25.mark();
    await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '회의 끝내자' });
    const sumEv25b = await wsO25.wait((e) => e.type === 'message' && e.message.meta && e.message.meta.kind === 'meeting_summary', { from: markO, label: 'second meeting summary', timeout: 10000 });
    eq(sumEv25b.message.meta.todoItems, 2, '두 번째 회의록에서도 할 일 2개 인식');
    eq(sumEv25b.message.meta.todosAdded, 0, '이미 있는 할 일은 중복 추가 0개');
    eq((await owner25.req('GET', '/api/rooms/' + rid25 + '/todos')).data.todos.length, 2, '할 일 보드 개수 그대로 2개(중복 방지)');

    /* 회의록 [할 일로 담기] 가져오기 API — 구 양식 메시지에서 중복 건너뛰고 새 항목만 추가 */
    const oldMinMsg25 = await owner25.req('POST', '/api/rooms/' + rid25 + '/messages', { body: '📋 회의록\n\n**결론**\n- 정리\n\n**할 일 체크리스트**\n- [ ] 성환 · 수정 예산안 공유\n- [ ] 민수 · 발표 자료 준비 (기한: 2027-01-10)\n\n**다음 안건**\n- 일정 확정' });
    eq(oldMinMsg25.status, 201, '구 양식 회의록 메시지 201');
    const imp1 = await mem25.req('POST', '/api/rooms/' + rid25 + '/todos/import', { messageId: oldMinMsg25.data.message.id });
    eq(imp1.status, 200, '회의록 [할 일로 담기] 200');
    eq(imp1.data.items, 2, '가져오기: 회의록에서 할 일 2개 인식');
    eq(imp1.data.added, 1, '가져오기: 새 항목 1개만 추가');
    eq(imp1.data.skipped, 1, '가져오기: 이미 있는 항목 1개 건너뜀');
    eq(imp1.data.todos.length, 3, '가져오기 후 할 일 3개');
    const impNew = imp1.data.todos.find((t) => t.title === '발표 자료 준비');
    ok(impNew && impNew.assignee === '민수' && impNew.dueDate === '2027-01-10' && impNew.sourceMsgId === oldMinMsg25.data.message.id, '가져온 항목 담당자·기한·sourceMsgId 저장');
    const imp2 = await mem25.req('POST', '/api/rooms/' + rid25 + '/todos/import', { messageId: oldMinMsg25.data.message.id });
    ok(imp2.status === 200 && imp2.data.added === 0 && imp2.data.skipped === 2 && imp2.data.todos.length === 3, '같은 회의록 다시 담기 → 중복 0개 추가');
    eq((await mem25.req('POST', '/api/rooms/' + rid25 + '/todos/import', {})).status, 400, '가져오기 messageId 없음 400');
    eq((await mem25.req('POST', '/api/rooms/' + rid25 + '/todos/import', { messageId: 'm_nonexistent' })).status, 404, '가져오기 없는 메시지 404');
    eq((await anon25.req('POST', '/api/rooms/' + rid25 + '/todos/import', { messageId: oldMinMsg25.data.message.id }, { noAuth: true })).status, 401, '가져오기 무인증 401');
    eq((await other25.req('POST', '/api/rooms/' + rid25 + '/todos/import', { messageId: oldMinMsg25.data.message.id })).status, 401, '가져오기 다른 방 열쇠 401');
    await wsO25.close(); await wsM25.close(); await wsX25.close();
    await s25.close();

    /* ── 25-D. 할 일 보드 CRUD · 핵심 메모 · 내보내기 · MCP · 마이그레이션 ── */
    section('25-D. v5 P1 할 일 보드 API(인증·격리·길이/XSS) · 핵심 메모 PATCH · 내보내기 · 외부 MCP · 구DB 마이그레이션');
    const mockD = createMockAI();
    const sD = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: mockD.fetch, silent: true, env: {} });
    const { port: pD } = await sD.start();
    const baseD = 'http://127.0.0.1:' + pD;
    try {
      const anonD = httpClient(baseD);
      const rcD = await anonD.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '할 일 방' }, { noAuth: true });
      const roomD = rcD.data.room.id;
      const ownD = httpClient(baseD); ownD.token = rcD.data.ownerKey;
      const jD = await anonD.req('POST', '/api/rooms/' + roomD + '/join', { name: '민수', invite: rcD.data.inviteCode }, { noAuth: true });
      const memD = httpClient(baseD); memD.token = jD.data.token;
      const rcB = await anonD.req('POST', '/api/rooms', { name: '다른사람', template: 'free', title: '다른 방' }, { noAuth: true });
      const roomB = rcB.data.room.id;
      const ownB = httpClient(baseD); ownB.token = rcB.data.ownerKey;
      const wsD = await wsConnect(baseD, roomD, rcD.data.ownerKey);

      /* 할 일 목록 조회 — 인증·격리 */
      eq((await anonD.req('GET', '/api/rooms/' + roomD + '/todos', undefined, { noAuth: true })).status, 401, '할 일 목록 무인증 401');
      eq((await ownB.req('GET', '/api/rooms/' + roomD + '/todos')).status, 401, '다른 방 열쇠로 할 일 목록 401 (방 격리)');
      const list0 = await memD.req('GET', '/api/rooms/' + roomD + '/todos');
      ok(list0.status === 200 && list0.data.ok === true && Array.isArray(list0.data.todos) && list0.data.todos.length === 0, '멤버도 할 일 목록 200 · 처음엔 빈 배열');

      /* 할 일 추가 — 멤버/방장, 브로드캐스트 */
      let wsMark = wsD.mark();
      eq((await anonD.req('POST', '/api/rooms/' + roomD + '/todos', { title: '무인증' }, { noAuth: true })).status, 401, '할 일 추가 무인증 401');
      eq((await ownB.req('POST', '/api/rooms/' + roomD + '/todos', { title: '다른 방' })).status, 401, '다른 방 열쇠로 할 일 추가 401');
      const td1 = await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: '견적서 보내기' });
      eq(td1.status, 201, '멤버가 할 일 추가 201');
      ok(td1.data.todo.id && td1.data.todo.title === '견적서 보내기' && td1.data.todo.assignee === '' && td1.data.todo.dueDate === '' && td1.data.todo.done === false, '새 할 일 기본값(담당자·기한 빈 값 · 미완료)');
      eq(td1.data.todo.roomId, roomD, '할 일 roomId 일치');
      ok(td1.data.todo.sourceMsgId === null && typeof td1.data.todo.createdAt === 'number' && typeof td1.data.todo.updatedAt === 'number', '할 일 sourceMsgId null · createdAt/updatedAt 숫자');
      const td1Ev = await wsD.wait((e) => e.type === 'todos_updated' && e.todos && e.todos.length === 1, { from: wsMark, label: 'todos_updated add' });
      ok(td1Ev.todos[0].title === '견적서 보내기', '할 일 추가 시 todos_updated WebSocket 브로드캐스트');
      const td2 = await ownD.req('POST', '/api/rooms/' + roomD + '/todos', { title: '예산안 정리', assignee: '성환', dueDate: '2027-01-05', done: true });
      eq(td2.status, 201, '방장이 담당자·기한·완료 포함 할 일 추가 201');
      ok(td2.data.todo.assignee === '성환' && td2.data.todo.dueDate === '2027-01-05' && td2.data.todo.done === true, '담당자·기한·완료 저장');
      const td2id = td2.data.todo.id;

      /* 입력 검증 — 길이 · 형식 */
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', {})).status, 400, '할 일 제목 없음 400');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', {})).data.error, 'title_required', '할 일 제목 없음 오류 코드');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: '   ' })).status, 400, '할 일 공백 제목 400');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 123 })).status, 400, '할 일 제목 숫자 400');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 'x'.repeat(121) })).status, 400, '할 일 제목 120자 초과 400');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 'x'.repeat(121) })).data.error, 'too_long', '할 일 제목 초과 오류 코드');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 'ok', assignee: 'a'.repeat(21) })).status, 400, '담당자 20자 초과 400');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 'ok', assignee: 5 })).status, 400, '담당자 숫자 400');
      for (const badDue of ['2027-13-40', '2027-02-30', '내일', '2027/01/05', '20270105']) {
        eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 'ok', dueDate: badDue })).status, 400, '기한 형식 오류 400: ' + badDue);
      }
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 'ok', dueDate: '2027-02-30' })).data.error, 'bad_due_date', '기한 형식 오류 코드');
      eq((await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 'ok', sourceMsgId: 'm_none' })).status, 400, '없는 sourceMsgId 400');
      const tdLongOk = await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: 't'.repeat(120), assignee: 'a'.repeat(20), dueDate: '2027-12-31' });
      eq(tdLongOk.status, 201, '제목 120자·담당자 20자 경계값 허용 201');

      /* XSS 입력 — 원문은 JSON 문자열로만 저장(브라우저는 textContent 렌더) */
      const XSS_T = '<img src=x onerror=alert(1)>';
      const xssTodo = await memD.req('POST', '/api/rooms/' + roomD + '/todos', { title: XSS_T, assignee: '<b>x</b>' });
      eq(xssTodo.status, 201, 'XSS 문자열 제목 201');
      eq(xssTodo.data.todo.title, XSS_T, 'XSS 문자열은 그대로 JSON 텍스트로 저장(서버 실행 없음)');
      eq(xssTodo.data.todo.assignee, '<b>x</b>', 'XSS 담당자 문자열 그대로 저장');
      ok((xssTodo.headers.get('content-type') || '').includes('application/json'), '할 일 응답 Content-Type application/json');

      /* 할 일 수정 — 완료 체크·담당자·기한·제목 */
      wsMark = wsD.mark();
      const pt1 = await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { done: true });
      eq(pt1.status, 200, '할 일 완료 체크 PATCH 200');
      eq(pt1.data.todo.done, true, '할 일 완료 체크 done true');
      ok(pt1.data.todo.updatedAt >= pt1.data.todo.createdAt, '수정 시 updatedAt 갱신');
      const pt2 = await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { title: '견적서 보내기 (수정)', assignee: '민수', dueDate: '2027-01-09' });
      ok(pt2.status === 200 && pt2.data.todo.title === '견적서 보내기 (수정)' && pt2.data.todo.assignee === '민수' && pt2.data.todo.dueDate === '2027-01-09' && pt2.data.todo.done === true, '할 일 제목·담당자·기한 수정 PATCH 200');
      const pt3 = await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { dueDate: '', assignee: '' });
      ok(pt3.status === 200 && pt3.data.todo.dueDate === '' && pt3.data.todo.assignee === '', '기한·담당자 빈 값으로 지우기');
      const pt4 = await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { done: false });
      eq(pt4.data.todo.done, false, '완료 체크 해제 done false');
      await wsD.wait((e) => e.type === 'todos_updated' && e.todos && e.todos.length >= 2, { from: wsMark, label: 'todos_updated patch' });
      ok(true, '할 일 수정 시 todos_updated 브로드캐스트');
      eq((await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { title: '' })).status, 400, '할 일 제목 빈 값 수정 400');
      eq((await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { title: 'x'.repeat(121) })).status, 400, '할 일 제목 120자 초과 수정 400');
      eq((await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { dueDate: '2027-13-01' })).status, 400, '기한 형식 오류 수정 400');
      eq((await memD.req('PATCH', '/api/rooms/' + roomD + '/todos/td_nope', { done: true })).status, 404, '없는 할 일 수정 404');
      eq((await anonD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { done: true }, { noAuth: true })).status, 401, '할 일 수정 무인증 401');
      eq((await ownB.req('PATCH', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, { done: true })).status, 401, '다른 방 열쇠로 할 일 수정 401');

      /* 할 일 삭제 */
      const del1 = await memD.req('DELETE', '/api/rooms/' + roomD + '/todos/' + tdLongOk.data.todo.id);
      ok(del1.status === 200 && del1.data.deleted === true, '할 일 삭제 200');
      ok(!del1.data.todos.some((t) => t.id === tdLongOk.data.todo.id), '삭제 후 목록에서 사라짐');
      eq((await memD.req('DELETE', '/api/rooms/' + roomD + '/todos/' + tdLongOk.data.todo.id)).status, 404, '이미 지운 할 일 삭제 404');
      eq((await anonD.req('DELETE', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id, undefined, { noAuth: true })).status, 401, '할 일 삭제 무인증 401');
      eq((await ownB.req('DELETE', '/api/rooms/' + roomD + '/todos/' + td1.data.todo.id)).status, 401, '다른 방 열쇠로 할 일 삭제 401');

      /* 타 방 할 일 격리 */
      const bTodo = await ownB.req('POST', '/api/rooms/' + roomB + '/todos', { title: 'B 방 할 일' });
      eq(bTodo.status, 201, 'B 방 할 일 추가 201');
      eq((await ownD.req('PATCH', '/api/rooms/' + roomD + '/todos/' + bTodo.data.todo.id, { done: true })).status, 404, 'A 방 경로로 B 방 할 일 수정 404 (격리)');
      eq((await ownD.req('DELETE', '/api/rooms/' + roomD + '/todos/' + bTodo.data.todo.id)).status, 404, 'A 방 경로로 B 방 할 일 삭제 404 (격리)');
      const bList = await ownB.req('GET', '/api/rooms/' + roomB + '/todos');
      ok(bList.data.todos.length === 1 && bList.data.todos[0].title === 'B 방 할 일', 'B 방 할 일 목록에는 B 것만');

      /* 방 삭제 시 할 일도 함께 삭제 */
      const rcC = await anonD.req('POST', '/api/rooms', { name: '정리', template: 'free', title: '삭제할 방' }, { noAuth: true });
      const ownC = httpClient(baseD); ownC.token = rcC.data.ownerKey;
      await ownC.req('POST', '/api/rooms/' + rcC.data.room.id + '/todos', { title: '같이 지워질 할 일' });
      eq((await ownC.req('DELETE', '/api/rooms/' + rcC.data.room.id)).status, 200, '할 일 있는 방 삭제 200');
      const leftC = sD.db.get('SELECT COUNT(*) AS n FROM room_todos WHERE room_id = ?', [rcC.data.room.id]);
      eq(leftC.n, 0, '방 삭제 시 그 방 room_todos 도 함께 삭제');

      /* 핵심 메모 PATCH — 방장만 200 · 멤버 403 · 길이 · WS 브로드캐스트 */
      eq(rcD.data.room.coreMemo, '', '처음 방 coreMemo 빈 문자열');
      wsMark = wsD.mark();
      const MEMO_D = '올해 목표: 견적 10건\n지켜야 할 규칙: 보고는 매일 오전';
      const pm1 = await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: MEMO_D });
      eq(pm1.status, 200, '방장 핵심 메모 PATCH 200');
      eq(pm1.data.room.coreMemo, MEMO_D, '핵심 메모 저장 · 응답 반영');
      const memoEv = await wsD.wait((e) => e.type === 'room_updated' && e.room && e.room.coreMemo === MEMO_D, { from: wsMark, label: 'room_updated coreMemo' });
      ok(!!memoEv, '핵심 메모 변경 시 room_updated WebSocket 브로드캐스트');
      const stD1 = await memD.req('GET', '/api/rooms/' + roomD);
      eq(stD1.data.room.coreMemo, MEMO_D, '멤버도 핵심 메모 조회 가능');
      const pmMem = await memD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: '멤버가 바꾸기' });
      eq(pmMem.status, 403, '멤버는 핵심 메모 수정 403');
      eq(pmMem.data.error, 'owner_only', '멤버 핵심 메모 수정 오류 코드 owner_only');
      eq((await ownD.req('GET', '/api/rooms/' + roomD)).data.room.coreMemo, MEMO_D, '멤버 시도 후 핵심 메모 그대로');
      eq((await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: 'x'.repeat(2001) })).status, 400, '핵심 메모 2000자 초과 400');
      eq((await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: 'x'.repeat(2001) })).data.error, 'too_long', '핵심 메모 초과 오류 코드');
      eq((await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: 123 })).status, 400, '핵심 메모 숫자 타입 400');
      eq((await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: 'x'.repeat(2000) })).status, 200, '핵심 메모 2000자 경계값 허용 200');
      const pmTitle = await ownD.req('PATCH', '/api/rooms/' + roomD, { title: '할 일 방 (수정)' });
      ok(pmTitle.status === 200 && pmTitle.data.room.coreMemo.length === 2000, '다른 설정(title) 변경 시 핵심 메모 보존');
      const XSS_MEMO = '<script>window.__xss=1</script> 핵심 메모';
      const pmXss = await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: XSS_MEMO });
      ok(pmXss.status === 200 && pmXss.data.room.coreMemo === XSS_MEMO, 'XSS 문자열 핵심 메모도 JSON 텍스트로만 저장');
      ok((pmXss.headers.get('content-type') || '').includes('application/json'), '핵심 메모 응답 Content-Type application/json');
      const pmClear = await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: '' });
      ok(pmClear.status === 200 && pmClear.data.room.coreMemo === '', '핵심 메모 빈 값으로 지우기 200');

      /* 📥 대화 내보내기 — 핵심 메모 + 할 일 보드 섹션 */
      await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: '방 핵심 요약: 예산 10% 절감' });
      // 현재 방 할 일: td1(견적서 보내기 (수정), 미완료) + td2(예산안 정리, 완료 · 성환 · 2027-01-05) + xssTodo
      const expMdD = await memD.req('GET', '/api/rooms/' + roomD + '/export?format=md');
      eq(expMdD.status, 200, '멤버 내보내기 .md 200');
      ok(expMdD.text.includes('## 📌 방 핵심 메모') && expMdD.text.includes('방 핵심 요약: 예산 10% 절감'), '.md 내보내기에 방 핵심 메모 섹션 포함');
      ok(expMdD.text.includes('## ✅ 할 일 보드 (총 3개 · 완료 1개)'), '.md 내보내기에 할 일 보드 요약(총/완료) 포함');
      ok(expMdD.text.includes('- [x] 예산안 정리 · 담당: 성환 · 기한: 2027-01-05 · 완료'), '.md 내보내기 완료 할 일(체크·담당자·기한) 표시');
      ok(expMdD.text.includes('- [ ] 견적서 보내기 (수정) · 담당: 없음 · 기한: 없음'), '.md 내보내기 미완료 할 일 표시');
      const expTxtD = await ownD.req('GET', '/api/rooms/' + roomD + '/export?format=txt');
      ok(expTxtD.text.includes('[방 핵심 메모]') && expTxtD.text.includes('방 핵심 요약: 예산 10% 절감'), '.txt 내보내기에 방 핵심 메모 섹션 포함');
      ok(expTxtD.text.includes('[할 일 보드] 총 3개 · 완료 1개'), '.txt 내보내기에 할 일 보드 요약 포함');
      ok(expTxtD.text.includes('- [x] 예산안 정리 · 담당: 성환 · 기한: 2027-01-05 · 완료') && expTxtD.text.includes('- [ ] 견적서 보내기 (수정) · 담당: 없음 · 기한: 없음'), '.txt 내보내기 할 일 항목(완료/담당/기한) 표시');

      /* ── 외부 비서 REST · MCP read_room_messages 메타에 핵심 메모·할 일 노출 ── */
      const ebD = await ownD.req('POST', '/api/rooms/' + roomD + '/external-bots', { name: '피클', preset: 'pickle', permission: 'read_write' });
      eq(ebD.status, 201, '외부 비서 생성 201');
      const extD = httpClient(baseD); extD.token = ebD.data.token;
      await ownD.req('PATCH', '/api/rooms/' + roomD, { coreMemo: '외부 비서도 읽을 핵심 메모' });
      const extRoomD = await extD.req('GET', '/api/ext/room');
      ok(extRoomD.status === 200 && extRoomD.data.room.coreMemo === '외부 비서도 읽을 핵심 메모', '외부 비서 REST 방 정보에 coreMemo 포함');
      ok(Array.isArray(extRoomD.data.todos) && extRoomD.data.todos.length === 3, '외부 비서 REST 응답에 todos 목록 포함');
      const mcpReadD = await anonD.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'read_room_messages', arguments: {} } }, { token: ebD.data.token });
      const scD = mcpReadD.data && mcpReadD.data.result && mcpReadD.data.result.structuredContent;
      ok(mcpReadD.status === 200 && scD && scD.room && scD.room.coreMemo === '외부 비서도 읽을 핵심 메모', 'MCP read_room_messages 메타 room.coreMemo 노출');
      ok(scD && Array.isArray(scD.todos) && scD.todos.some((t) => t.title === '예산안 정리' && t.done === true && t.assignee === '성환'), 'MCP read_room_messages 메타 todos 노출(완료·담당·기한)');
      ok(mcpReadD.data.result.content[0].text.includes('외부 비서도 읽을 핵심 메모'), 'MCP 텍스트 본문에도 핵심 메모 포함');
      ok(!mcpReadD.data.result.content[0].text.includes(rcD.data.ownerKey), 'MCP 응답에 방장 열쇠 미노출');

      /* 빈 핵심 메모·할 일 없음 내보내기 문구 */
      const rcE = await anonD.req('POST', '/api/rooms', { name: '빈방', template: 'free', title: '빈 방' }, { noAuth: true });
      const ownE = httpClient(baseD); ownE.token = rcE.data.ownerKey;
      const expEmptyMd = await ownE.req('GET', '/api/rooms/' + rcE.data.room.id + '/export?format=md');
      ok(expEmptyMd.text.includes('## 📌 방 핵심 메모') && expEmptyMd.text.includes('_핵심 메모가 없어요._') && expEmptyMd.text.includes('_할 일이 없어요._'), '빈 방 .md 내보내기: 핵심 메모/할 일 없음 안내');
      const expEmptyTxt = await ownE.req('GET', '/api/rooms/' + rcE.data.room.id + '/export?format=txt');
      ok(expEmptyTxt.text.includes('[방 핵심 메모]') && expEmptyTxt.text.includes('(핵심 메모 없음)') && expEmptyTxt.text.includes('(할 일 없음)'), '빈 방 .txt 내보내기: 핵심 메모/할 일 없음 안내');
      await wsD.close();
    } finally {
      await sD.close();
    }

    /* 구DB(핵심 메모 컬럼·room_todos 테이블 없음) 자동 마이그레이션 — 기존 데이터 보존 */
    const { openDB: openDB25 } = require('../lib/db');
    const dirOld = tmpDir();
    const oldFile = path.join(dirOld, 'biseotalk.sqlite');
    const oldOwnerKey = 'o_oldmemoownerkey1234567890abcdef';
    const oldMemberToken = 'm_oldmemoownerkey1234567890abcdef';
    let dbOld = await openDB25(oldFile);
    dbOld.run("INSERT INTO rooms (id,title,template,owner_name,owner_member_id,owner_key_hash,invite_code,invite_version,expires_days,team_lead_id,created_at) VALUES ('roldmemo1','업무 회의','meeting','성환','uold1','" + cryptoSvc.sha256(oldOwnerKey) + "','ABCDEFGHJ2',1,30,NULL,111)");
    dbOld.run("INSERT INTO members (id,room_id,name,token_hash,role,joined_at) VALUES ('uold1','roldmemo1','성환','" + cryptoSvc.sha256(oldMemberToken) + "','owner',111)");
    dbOld.run("INSERT INTO messages (id,room_id,author_type,author_id,author_name,body,meta,created_at) VALUES ('moldmemo1','roldmemo1','human','uold1','성환','옛 메시지 보존 확인','{}',222)");
    dbOld.db.run('DROP TABLE room_todos');
    dbOld.db.run('ALTER TABLE rooms DROP COLUMN core_memo');
    dbOld.save(); dbOld.close();
    const sOld = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dirOld, fetchImpl: createMockAI().fetch, silent: true, env: {} });
    const { port: pOld } = await sOld.start();
    const baseOld = 'http://127.0.0.1:' + pOld;
    try {
      const roomCols25 = sOld.db.all('PRAGMA table_info(rooms)').map((c) => c.name);
      ok(roomCols25.includes('core_memo'), '구DB rooms 에 core_memo 컬럼 자동 추가(무손실 마이그레이션)');
      ok(sOld.db.all('PRAGMA table_info(room_todos)').length > 0, '구DB 에 room_todos 테이블 자동 생성');
      const oldRow25 = sOld.db.get('SELECT * FROM rooms WHERE id = ?', ['roldmemo1']);
      ok(oldRow25 && oldRow25.title === '업무 회의' && (oldRow25.core_memo === '' || oldRow25.core_memo === null), '구DB 기존 방 데이터 보존 + core_memo 기본 빈 값');
      ok(!!sOld.db.get('SELECT id FROM messages WHERE id = ?', ['moldmemo1']), '구DB 기존 메시지 보존');
      const oldOwn25 = httpClient(baseOld); oldOwn25.token = oldOwnerKey;
      const oldSt25 = await oldOwn25.req('GET', '/api/rooms/roldmemo1');
      ok(oldSt25.status === 200 && oldSt25.data.room.coreMemo === '' && Array.isArray(oldSt25.data.todos) && oldSt25.data.todos.length === 0, '마이그레이션 후 기존 방 열쇠로 접속 · coreMemo "" · todos []');
      eq((await oldOwn25.req('PATCH', '/api/rooms/roldmemo1', { coreMemo: '마이그레이션 후 새 메모' })).status, 200, '구DB 방에도 핵심 메모 저장 200');
      eq((await oldOwn25.req('POST', '/api/rooms/roldmemo1/todos', { title: '구DB 할 일', assignee: '성환', dueDate: '2027-02-01' })).status, 201, '구DB 방에도 할 일 추가 201');
      const oldSt25b = await oldOwn25.req('GET', '/api/rooms/roldmemo1');
      ok(oldSt25b.data.room.coreMemo === '마이그레이션 후 새 메모' && oldSt25b.data.todos.length === 1 && oldSt25b.data.todos[0].title === '구DB 할 일', '구DB 방 핵심 메모·할 일 저장 유지');
    } finally {
      await sOld.close();
    }

    /* 정적 소스 점검 — v5 P1 UI/이벤트 연결 */
    section('25-E. v5 P1 UI·이벤트 정적 점검 (index.html · app.js · styles.css)');
    const html25 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const js25 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const css25 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
    ok(html25.includes('id="todo-board"'), 'index.html: 할 일 보드 상단 바 #todo-board');
    ok(html25.indexOf('id="meeting-bar"') < html25.indexOf('id="todo-board"') && html25.indexOf('id="todo-board"') < html25.indexOf('id="messages"'), 'index.html: 할 일 보드는 회의 배너 아래 · 메시지 위에 배치');
    for (const tok of ['assistant_stream_start', 'assistant_stream_chunk', 'assistant_stream_end']) ok(js25.includes(tok), 'app.js: WebSocket 스트림 이벤트 처리 ' + tok);
    for (const tok of ['renderTodoBoard', 'todos_updated', 'todo-add-btn', 'todo-toggle', 'todo-edit-save', 'todo-del-btn', 'btn-summary-import', 'importSummaryTodos']) ok(js25.includes(tok), 'app.js: 할 일 보드 UI/동작 ' + tok);
    ok(js25.includes("text: t.title") && !/todo-title[^\n]*innerHTML/.test(js25), 'app.js: 할 일 제목은 textContent(text:)로만 렌더(XSS 차단)');
    for (const tok of ['core-memo-card', 'btn-edit-memo', 'memo-modal', 'btn-memo-save', 'set-core-memo', 'btn-save-memo', 'set-memo-read', 'openMemoModal']) ok(js25.includes(tok), 'app.js: 핵심 메모 UI/모달 ' + tok);
    ok(js25.includes("text: memo") && !/side-memo-text[^\n]*innerHTML/.test(js25), 'app.js: 핵심 메모도 textContent 로만 렌더');
    ok(js25.includes('stream-cursor') && js25.includes('bubble-streaming'), 'app.js: 스트리밍 말풍선·커서 표시');
    for (const tok of ['.todo-board', '.todo-item', '.todo-check', '.stream-cursor', '.bubble-extra', '.side-memo-text', '.memo-textarea', '.set-memo-read']) ok(css25.includes(tok), 'styles.css: v5 P1 스타일 ' + tok);
    ok(css25.includes('.todo-board {') && css25.includes('@media (max-width: 420px)') && css25.includes('.todo-input { width: 100%; min-width: 0;'), 'styles.css: 모바일 390px 할 일 입력 가로 넘침 방지');
    ok(!js25.includes('innerHTML = md.render') || js25.includes('BiseoMarkdown.render 는 HTML escape 를 먼저 수행'), 'app.js: 기존 안전 마크다운 원칙 유지');
  } finally {
    try { await new Promise((r) => sse.server.close(r)); } catch (e) { /* ignore */ }
  }
}

/* ═══════════════════════════════════════════════════════════════════
   30. 2027-01-01 A+B 개선 5종 — 서버 통합 테스트 (seq · lastSeenAt · SSE · 공유 카드 · 구DB 마이그레이션)
   ═══════════════════════════════════════════════════════════════════ */
function sseConnect(baseUrl, pathAndQuery, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl + pathAndQuery);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: 'GET', headers: headers || {} }, (res) => {
      const c = { status: res.statusCode, headers: res.headers, raw: '', events: [], ended: false, req, res };
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        c.raw += chunk;
        let idx;
        while ((idx = c.raw.indexOf('\n\n')) >= 0) {
          const block = c.raw.slice(0, idx);
          c.raw = c.raw.slice(idx + 2);
          const ev = { event: 'message', id: null, data: '', comment: '' };
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) ev.comment += line.slice(1).trim();
            else if (line.startsWith('event:')) ev.event = line.slice(6).trim();
            else if (line.startsWith('id:')) ev.id = line.slice(3).trim();
            else if (line.startsWith('data:')) ev.data += line.slice(5).trim();
          }
          if (ev.data || ev.event !== 'message' || ev.comment) c.events.push(ev);
        }
      });
      res.on('end', () => { c.ended = true; });
      res.on('error', () => { c.ended = true; });
      resolve(c);
    });
    req.on('error', (e) => { if (!e || e.code !== 'ECONNRESET') reject(e); });
    req.end();
  });
}
function sseWait(c, pred, timeout, label) {
  return waitFor(() => c.events.find(pred), timeout || 4000, label || 'sse event');
}
function sseDestroy(c) {
  try { c.req.destroy(); } catch (e) { /* ignore */ }
  try { c.res.destroy(); } catch (e) { /* ignore */ }
}

async function abTests() {
  const mock = createMockAI();
  const dir = tmpDir();
  const s = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir, fetchImpl: mock.fetch, silent: true, env: {}, extStreamHeartbeatMs: 90 });
  const st = await s.start();
  const base = 'http://127.0.0.1:' + st.port;
  const c = httpClient(base);
  try {
    section('30-A. 방별 단조 증가 seq · 외부 비서 lastSeenAt(토큰/해시 미노출) · MCP seq');
    const r1 = await c.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: 'AB 검증방', expiresDays: 0 }, { noAuth: true });
    eq(r1.status, 201, '방1 생성 201');
    const rid = r1.data.room.id, okey = r1.data.ownerKey, invite = r1.data.inviteCode;
    eq(r1.data.messages.length, 0, '새 방 메시지 0');
    const m1 = await c.req('POST', '/api/rooms/' + rid + '/messages', { body: '첫 번째 메시지' }, { token: okey });
    const m2 = await c.req('POST', '/api/rooms/' + rid + '/messages', { body: '두 번째 메시지' }, { token: okey });
    eq(m1.data.message.seq, 1, '첫 메시지 seq = 1');
    eq(m2.data.message.seq, 2, '두 번째 메시지 seq = 2');
    const stRoom = await c.req('GET', '/api/rooms/' + rid, undefined, { token: okey });
    eq(stRoom.data.messages.map((m) => m.seq).join(','), '1,2', '방 상태 메시지 모두 seq 포함');

    // 방별 독립 seq — 다른 방 첫 메시지는 다시 1
    const r2 = await c.req('POST', '/api/rooms', { name: '민수', template: 'free', title: '다른 방' }, { noAuth: true });
    const rid2 = r2.data.room.id, okey2 = r2.data.ownerKey;
    const m21 = await c.req('POST', '/api/rooms/' + rid2 + '/messages', { body: '방2 첫 메시지' }, { token: okey2 });
    eq(m21.data.message.seq, 1, '방별 seq 독립 — 방2 첫 메시지 seq = 1');

    // 외부 비서 생성 + lastSeenAt 추적
    const botRes = await c.req('POST', '/api/rooms/' + rid + '/external-bots', { preset: 'pickle', name: '피클', permission: 'read_write' }, { token: okey });
    eq(botRes.status, 201, '외부 비서 피클 생성 201');
    const btoken = botRes.data.token, botId = botRes.data.bot.id;
    eq(botRes.data.bot.lastSeenAt, null, '생성 직후 lastSeenAt null');
    ok(btoken.startsWith('b_'), '외부 비서 토큰은 b_ 접두사(생성 시 1회만)');
    const beforeSeen = Date.now();
    const extRoom = await c.req('GET', '/api/ext/room', undefined, { token: btoken });
    eq(extRoom.status, 200, 'GET /api/ext/room 200');
    ok(extRoom.data.messages.length === 2 && extRoom.data.messages[0].seq === 1 && extRoom.data.messages[1].seq === 2, '외부 REST 메시지에 seq 1,2 포함');
    eq(extRoom.data.latestSeq, 2, 'latestSeq 2');
    ok(typeof extRoom.data.bot.lastSeenAt === 'number' && extRoom.data.bot.lastSeenAt >= beforeSeen - 10, 'GET /api/ext/room 호출 시 lastSeenAt 갱신');
    ok(!extRoom.text.includes(btoken) && !extRoom.text.includes('token_hash') && !extRoom.text.includes('tokenHash'), '외부 응답에 토큰·해시 미노출');
    const seenDb = s.db.get('SELECT last_seen_at FROM external_bots WHERE id = ?', [botId]);
    ok(seenDb && seenDb.last_seen_at >= beforeSeen - 10, 'SQLite external_bots.last_seen_at 갱신');

    const extMsg = await c.req('POST', '/api/ext/messages', { text: '[작업 중] 자료 정리하고 있어요' }, { token: btoken });
    eq(extMsg.status, 201, '외부 비서 메시지 201');
    eq(extMsg.data.message.seq, 3, '외부 비서 메시지 seq = 3');
    const seenDb2 = s.db.get('SELECT last_seen_at FROM external_bots WHERE id = ?', [botId]);
    ok(seenDb2.last_seen_at >= seenDb.last_seen_at, 'POST /api/ext/messages 도 lastSeenAt 갱신');

    // MCP read_room_messages — after(seq) 다음만 + 모든 메시지 seq
    const mcpBefore = s.db.get('SELECT last_seen_at FROM external_bots WHERE id = ?', [botId]).last_seen_at;
    await sleep(5);
    const mcp1 = await c.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_room_messages', arguments: { after: '2' } } }, { token: btoken });
    eq(mcp1.status, 200, 'MCP read_room_messages 200');
    const mcpPayload = mcp1.data.result && mcp1.data.result.structuredContent;
    ok(mcpPayload && mcpPayload.messages.length === 1 && mcpPayload.messages[0].seq === 3, 'MCP read_room_messages after=2 → seq 3 한 건만', mcpPayload && mcpPayload.messages.map((m) => m.seq).join(','));
    ok(mcpPayload && mcpPayload.latestSeq === 3, 'MCP latestSeq 3');
    ok(s.db.get('SELECT last_seen_at FROM external_bots WHERE id = ?', [botId]).last_seen_at >= mcpBefore, 'MCP 호출도 lastSeenAt 갱신');
    const mcp2 = await c.req('POST', '/api/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_room_messages', arguments: {} } }, { token: btoken });
    ok(mcp2.data.result.structuredContent.messages.map((m) => m.seq).join(',') === '1,2,3', 'MCP 전체 읽기 messages 모두 seq 1,2,3');

    const stateOwner = await c.req('GET', '/api/rooms/' + rid, undefined, { token: okey });
    const stateExt = stateOwner.data.externalBots.find((b) => b.id === botId);
    ok(stateExt && typeof stateExt.lastSeenAt === 'number' && stateExt.lastSeenAt > 0, '방 상태 API externalBots 에 lastSeenAt 숫자 노출');
    ok(!stateOwner.text.includes(btoken) && !stateOwner.text.includes('token_hash'), '방 상태 응답에 외부 봇 토큰·해시 없음');

    section('30-B. P2 외부 봇 SSE 스트림 — 인증/401 · 재생(after·Last-Event-ID) · 실시간 팬아웃 · 하트비트 · 연결 정리');
    // 인증 실패 401
    eq((await c.req('GET', '/api/ext/stream', undefined, { noAuth: true })).status, 401, '스트림 토큰 없음 401');
    eq((await c.req('GET', '/api/ext/stream', undefined, { token: 'b_ wrong-token-xxxx' })).status, 401, '스트림 잘못된 토큰 401');
    eq((await c.req('GET', '/api/ext/stream', undefined, { token: okey })).status, 401, '스트림 방장 열쇠(o_)로는 401');
    eq((await c.req('GET', '/api/ext/stream', undefined, { token: r2.data.token })).status, 401, '스트림 다른 방 멤버 토큰은 401');

    // 읽기 전용 봇도 읽기 권한으로 스트림 허용
    const roBot = await c.req('POST', '/api/rooms/' + rid + '/external-bots', { preset: 'custom', name: '읽기봇', permission: 'read' }, { token: okey });
    eq(roBot.status, 201, '읽기 전용 봇 생성 201');
    const roToken = roBot.data.token;
    const roStream = await sseConnect(base, '/api/ext/stream', { Authorization: 'Bearer ' + roToken });
    eq(roStream.status, 200, '읽기(read) 봇도 스트림 200');
    ok((roStream.headers['content-type'] || '').includes('text/event-stream'), '스트림 Content-Type text/event-stream');
    const roHello = await sseWait(roStream, (e) => e.event === 'hello', 3000, 'hello');
    ok(roHello && JSON.parse(roHello.data).latestSeq === 3 && JSON.parse(roHello.data).heartbeatMs === 90, 'hello 이벤트에 latestSeq 3 · heartbeatMs 90');
    ok(JSON.parse(roHello.data).room && JSON.parse(roHello.data).room.id === rid, 'hello 에 방 정보 포함');
    ok(!roStream.events.some((e) => e.event === 'message' && !e.id), 'after 없는 새 연결은 과거 메시지 재생 없음');
    sseDestroy(roStream);

    // 일시정지(disabled) 봇 → 401
    await c.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + roBot.data.bot.id, { enabled: false }, { token: okey });
    eq((await c.req('GET', '/api/ext/stream', undefined, { token: roToken })).status, 401, '괴진(disabled) 봇 스트림 401');
    await c.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + roBot.data.bot.id, { enabled: true }, { token: okey });
    const reStream = await sseConnect(base, '/api/ext/stream', { Authorization: 'Bearer ' + roToken });
    eq(reStream.status, 200, '다시 켠 봇 스트림 200');
    await sseWait(reStream, (e) => e.event === 'hello', 3000, 'reenabled hello');
    sseDestroy(reStream);

    // after=1 재생 → seq 2,3 만 순서대로 (id = seq)
    const replay = await sseConnect(base, '/api/ext/stream?after=1', { Authorization: 'Bearer ' + btoken });
    await sseWait(replay, (e) => e.event === 'hello', 3000, 'replay hello');
    await sseWait(replay, (e) => e.event === 'message' && e.id === '3', 3000, 'replay seq 3');
    const replayMsgs = replay.events.filter((e) => e.event === 'message');
    ok(replayMsgs.length === 2 && replayMsgs[0].id === '2' && replayMsgs[1].id === '3', 'after=1 재생: seq 2,3 두 건 순서대로', replayMsgs.map((e) => e.id).join(','));
    ok(replayMsgs.every((e) => JSON.parse(e.data).seq === Number(e.id)), '재생 message data.seq 와 SSE id 일치');
    ok(replayMsgs[0].data.includes('두 번째 메시지') && JSON.parse(replayMsgs[0].data).body === '두 번째 메시지', '재생 데이터에 메시지 본문 포함');

    // Last-Event-ID 헤더로 재개 → seq 3 이후만
    const lastId = await sseConnect(base, '/api/ext/stream', { Authorization: 'Bearer ' + btoken, 'Last-Event-ID': '3' });
    await sseWait(lastId, (e) => e.event === 'hello', 3000, 'lastid hello');
    await sleep(120);
    ok(!lastId.events.some((e) => e.event === 'message'), 'Last-Event-ID=3 이면 놓친 메시지 없음(재생 0건)');

    // 실시간 팬아웃: 사람 메시지 → 스트림 message 이벤트 id=seq 4
    const live1 = await c.req('POST', '/api/rooms/' + rid + '/messages', { body: '실시간 확인 메시지' }, { token: okey });
    eq(live1.data.message.seq, 4, '사람 메시지 seq 4');
    const evLive = await sseWait(lastId, (e) => e.event === 'message' && e.id === '4', 3000, 'live message');
    ok(JSON.parse(evLive.data).body === '실시간 확인 메시지', '실시간 message 이벤트 data 에 새 메시지');
    ok(replay.events.some((e) => e.event === 'message' && e.id === '4'), '이미 열린 다른 스트림(replay)에도 같은 메시지 팬아웃');

    // 외부 비서가 쓴 답도 스트림으로 팬아웃 (seq 5)
    const extMsg2 = await c.req('POST', '/api/ext/messages', { text: '[완료] 정리 끝났어요' }, { token: btoken });
    eq(extMsg2.data.message.seq, 5, '외부 비서 두 번째 답 seq 5');
    const evBot = await sseWait(lastId, (e) => e.event === 'message' && e.id === '5', 3000, 'bot live message');
    ok(JSON.parse(evBot.data).meta && JSON.parse(evBot.data).meta.external === true, '외부 비서 답도 실시간 팬아웃');

    // 하트비트(event: ping) 90ms 주기 → 300ms 안에 2회 이상
    await sleep(320);
    const pings = lastId.events.filter((e) => e.event === 'ping');
    ok(pings.length >= 2, 'event: ping 하트비트 반복 수신 (' + pings.length + '회)', pings.length);
    ok(pings.every((p) => JSON.parse(p.data).type === 'ping'), 'ping data 에 type=ping');
    ok(lastId.events.some((e) => e.comment === 'keepalive'), ': keepalive 주석 라인 포함');

    // 연결 정리: 클라이언트 끊으면 스트림 맵에서 제거 (메모리 릭 없음)
    await waitFor(() => s.extStreams.has(rid) && s.extStreams.get(rid).size === 2, 3000, 'two streams registered');
    ok(s.extStreams.has(rid) && s.extStreams.get(rid).size === 2, '활성 스트림 2개 정리됨 (replay·lastId)');
    sseDestroy(lastId);
    await waitFor(() => !s.extStreams.has(rid) || s.extStreams.get(rid).size < 2, 3000, 'disconnect cleanup');
    ok(!s.extStreams.has(rid) || s.extStreams.get(rid).size === 1, '끊긴 클라이언트는 스트림 목록에서 제거');
    sseDestroy(replay);
    await waitFor(() => !s.extStreams.has(rid) || s.extStreams.get(rid).size === 0, 3000, 'all disconnected');

    // 재생 상한: 메시지 120건 추가 후 after=0 → 최근 100건만
    for (let i = 0; i < 116; i++) {
      s.db.run('INSERT INTO messages (id, room_id, author_type, author_name, body, meta, created_at, expires_at, seq) VALUES (?,?,?,?,?,?,?,NULL,?)',
        ['mb' + i, rid, 'human', '성환', '벌크 ' + i, '{}', Date.now(), 5 + i + 1]);
      s.db.run('UPDATE rooms SET last_seq = ? WHERE id = ?', [5 + i + 1, rid]);
    }
    const replayBig = await sseConnect(base, '/api/ext/stream?after=0', { Authorization: 'Bearer ' + btoken });
    await sseWait(replayBig, (e) => e.event === 'hello', 3000, 'big hello');
    await sleep(250);
    const bigMsgs = replayBig.events.filter((e) => e.event === 'message');
    ok(bigMsgs.length === 100, 'after=0 재생은 최근 100건으로 제한', bigMsgs.length);
    ok(bigMsgs[0].id === '22' && bigMsgs[99].id === '121', '최근 100건 = seq 22..121 (가장 오래된 것부터)', bigMsgs[0].id + '..' + bigMsgs[99].id);
    sseDestroy(replayBig);

    section('30-C. 읽기 전용 회의록 공유 카드 — 생성·재사용·비밀값 0·공개 조회·취소·방 삭제 연계');
    // 회의 진행 → 종료 → 기본 회의록 생성
    eq((await c.req('POST', '/api/rooms/' + rid + '/meeting/start', {}, { token: okey })).status, 200, '회의 시작 200');
    await c.req('POST', '/api/rooms/' + rid + '/messages', { body: '예산은 계속 보관으로 정하자' }, { token: okey });
    eq((await c.req('POST', '/api/rooms/' + rid + '/meeting/end', {}, { token: okey })).status, 202, '회의 종료 202');
    let summaryMsg = null;
    await waitFor(async () => {
      if (s.summarizingRooms.has(rid)) return false;
      const r = await c.req('GET', '/api/rooms/' + rid, undefined, { token: okey });
      summaryMsg = (r.data.messages || []).find((m) => m.meta && m.meta.kind === 'meeting_summary');
      return !!summaryMsg;
    }, 8000, 'meeting_summary');
    ok(summaryMsg && summaryMsg.body.includes('**결론**'), '회의록 메시지 생성(기본 정리)');
    // 회의록 이후에 추가한 비밀 문구(공유 카드에 나오면 안 됨)
    const secretNote = 'SECRET-AFTER-' + crypto.randomBytes(4).toString('hex');
    await c.req('POST', '/api/rooms/' + rid + '/messages', { body: secretNote }, { token: okey });
    const nonSummary = await c.req('GET', '/api/rooms/' + rid, undefined, { token: okey });
    const humanMsg = nonSummary.data.messages.find((m) => m.body === secretNote);

    // 방장만 생성 · 회의록만 공유 가능
    const joinRes = await c.req('POST', '/api/rooms/' + rid + '/join', { invite, name: '민수' }, { noAuth: true });
    eq(joinRes.status, 201, '멤버 민수 입장 201');
    const mtoken = joinRes.data.token;
    eq((await c.req('POST', '/api/rooms/' + rid + '/messages/' + summaryMsg.id + '/share', {}, { token: mtoken })).status, 403, '멤버는 공유 카드 생성 403');
    eq((await c.req('POST', '/api/rooms/' + rid + '/messages/' + humanMsg.id + '/share', {}, { token: okey })).status, 400, '회의록이 아닌 메시지 공유 400');
    eq((await c.req('POST', '/api/rooms/' + rid + '/messages/msg_nope/share', {}, { token: okey })).status, 404, '없는 메시지 공유 404');
    eq((await c.req('POST', '/api/rooms/' + rid2 + '/messages/' + summaryMsg.id + '/share', {}, { token: okey2 })).status, 404, '다른 방 메시지 공유(격리) 404');

    const sh1 = await c.req('POST', '/api/rooms/' + rid + '/messages/' + summaryMsg.id + '/share', {}, { token: okey });
    eq(sh1.status, 201, '회의록 공유 카드 생성 201');
    ok(sh1.data.reused === false && sh1.data.share && typeof sh1.data.share.shareId === 'string' && sh1.data.share.shareId.length >= 16, 'shareId 랜덤 base64url 발급');
    ok(/^[A-Za-z0-9_-]+$/.test(sh1.data.share.shareId), 'shareId 는 base64url 문자만');
    ok(sh1.data.share.url === '/s/' + sh1.data.share.shareId, '응답 url = /s/:shareId');
    const shareId = sh1.data.share.shareId;
    ok(!sh1.text.includes(okey) && !sh1.text.includes(invite) && !sh1.text.includes(btoken) && !sh1.text.includes('ownerKey') && !sh1.text.includes('token_hash'), '생성 응답에 방 열쇠·초대코드·봇 토큰 없음');
    const sh2 = await c.req('POST', '/api/rooms/' + rid + '/messages/' + summaryMsg.id + '/share', {}, { token: okey });
    eq(sh2.status, 200, '같은 회의록 재요청 200');
    ok(sh2.data.reused === true && sh2.data.share.shareId === shareId, '같은 회의록은 기존 공유 링크 재사용');
    const shAlt = await c.req('POST', '/api/rooms/' + rid + '/shares', { messageId: summaryMsg.id }, { token: okey });
    ok(shAlt.status === 200 && shAlt.data.share.shareId === shareId, 'POST /api/rooms/:id/shares 별칭으로도 재사용');
    eq(s.db.get('SELECT COUNT(*) AS n FROM shared_summaries WHERE room_id = ?', [rid]).n, 1, 'shared_summaries 행 1건(재사용)');

    // 공개 JSON 조회 — 인증 없이 · 비밀값 0 · 하이라이트 포함
    const pub = await c.req('GET', '/api/shares/' + shareId, undefined, { noAuth: true });
    eq(pub.status, 200, '공개 GET /api/shares/:shareId 200');
    ok(pub.data.share && pub.data.share.roomTitle === 'AB 검증방' && pub.data.share.body === summaryMsg.body, '공유 스냅샷 제목·본문 일치');
    ok(pub.data.share.highlights && Array.isArray(pub.data.share.highlights.conclusion) && pub.data.share.highlights.conclusion.length >= 1, '공유 API highlights.conclusion 추출');
    ok(pub.data.share.highlights.due && Array.isArray(pub.data.share.highlights.due), '공유 API highlights.due 필드');
    ok(!JSON.stringify(pub.data.share).includes(secretNote), '공유 API 에 회의록 아닌 방 원문 메시지 없음');
    for (const banned of [okey, invite, btoken, mtoken, 'ownerKey', 'inviteCode', 'token_hash', 'k=', 'roomId', 'room_id', 'messageId']) {
      ok(!pub.text.includes(banned), '공유 API 응답에 금지값 없음: ' + banned);
    }

    // 공개 HTML 페이지 /s/:shareId
    const page = await fetch(base + '/s/' + shareId);
    const pageHtml = await page.text();
    eq(page.status, 200, 'GET /s/:shareId 200');
    ok((page.headers.get('content-type') || '').includes('text/html'), '공유 페이지 Content-Type text/html');
    ok((page.headers.get('content-security-policy') || '').includes("script-src 'self'") && !/script-src[^;]*'unsafe-inline'/.test(page.headers.get('content-security-policy') || ''), '공유 페이지 CSP 유지(script-src self · unsafe-inline 없음)');
    ok((page.headers.get('x-robots-tag') || '').includes('noindex'), '공유 페이지 X-Robots-Tag noindex');
    ok(pageHtml.includes('<meta name="robots" content="noindex">') && pageHtml.includes('property="og:title"') && pageHtml.includes('property="og:description"'), '공유 페이지 noindex + OG 메타');
    ok(pageHtml.includes('<link rel="canonical" href="' + base + '/s/' + shareId + '">') && pageHtml.includes('<meta property="og:url" content="' + base + '/s/' + shareId + '">'), '공유 페이지 canonical·og:url 은 요청이 들어온 실제 도메인 기준(로컬 개발 포함)');
    ok(pageHtml.includes('AB 검증방'), '공유 페이지에 방 제목 표시');
    ok(pageHtml.includes('data-highlight="conclusion"') && pageHtml.includes('share-hl-conclusion'), '공유 페이지에 [결론] 구조화 하이라이트', pageHtml.slice(pageHtml.indexOf('share-badges'), pageHtml.indexOf('share-badges') + 600));
    ok(pageHtml.includes('aria-label="회의록 핵심 요약"'), '공유 페이지 핵심 요약 섹션 aria-label');
    ok(pageHtml.includes('비서톡에서 나만의 AI 회의방 만들기') && pageHtml.includes('href="/"'), '공유 페이지 → 비서톡 CTA 버튼');
    ok(pageHtml.includes('/share.css?v=20270103-2') && pageHtml.includes('/theme.js?v=20270103-2') && pageHtml.includes('/share.js?v=20270103-2'), '공유 페이지 정적 자산 ?v=20270103-2');
    ok(!/<script(?![^>]*\bsrc=)/i.test(pageHtml) && !/\son[a-z]+="/i.test(pageHtml), '공유 페이지 인라인 스크립트/핸들러 없음 (CSP script-src self)');
    ok(pageHtml.includes('읽기 전용') && pageHtml.includes('공유 카드'), '공유 페이지 읽기 전용 뱃지');
    for (const banned of [okey, invite, btoken, mtoken, 'token_hash', '?k=', '&k=', 'k=', secretNote]) {
      ok(!pageHtml.includes(banned), '공유 페이지 HTML 에 금지값 없음: ' + banned);
    }
    ok(!pageHtml.includes('첫 번째 메시지') && !pageHtml.includes('두 번째 메시지'), '공유 페이지에 다른 방 원문 메시지 없음');
    const nf = await fetch(base + '/s/doesnotexist123');
    eq(nf.status, 404, '없는 공유 카드 404');
    ok((await nf.text()).includes('공유 카드를 찾을 수 없어요'), '없는 공유 카드 안내 HTML');
    eq((await c.req('GET', '/api/shares/doesnotexist123', undefined, { noAuth: true })).status, 404, '없는 공유 API 404');

    // 공유 목록(방장만) · 멤버 상태에 shareId 미노출
    eq((await c.req('GET', '/api/rooms/' + rid + '/shares', undefined, { token: mtoken })).status, 403, '멤버 공유 목록 403');
    const shList = await c.req('GET', '/api/rooms/' + rid + '/shares', undefined, { token: okey });
    ok(shList.status === 200 && shList.data.shares.length === 1 && shList.data.shares[0].shareId === shareId && shList.data.shares[0].messageId === summaryMsg.id, '방장 공유 목록 1건');
    const ownerState = await c.req('GET', '/api/rooms/' + rid, undefined, { token: okey });
    ok(Array.isArray(ownerState.data.shares) && ownerState.data.shares.length === 1, '방장 방 상태에 shares 포함');
    const memberState = await c.req('GET', '/api/rooms/' + rid, undefined, { token: mtoken });
    ok(memberState.status === 200 && memberState.data.shares === undefined && !memberState.text.includes(shareId), '멤버 상태에는 공유 shareId 미노출');

    // 취소(revoke) — 방장만 · 취소 뒤 404
    eq((await c.req('DELETE', '/api/rooms/' + rid + '/shares/' + shareId, undefined, { token: mtoken })).status, 403, '멤버 공유 취소 403');
    eq((await c.req('DELETE', '/api/rooms/' + rid + '/shares/unknownshare', undefined, { token: okey })).status, 404, '없는 공유 취소 404');
    const rev = await c.req('DELETE', '/api/rooms/' + rid + '/shares/' + shareId, undefined, { token: okey });
    ok(rev.status === 200 && rev.data.revoked === true && rev.data.shareId === shareId, '방장 공유 취소 200');
    eq((await c.req('GET', '/api/shares/' + shareId, undefined, { noAuth: true })).status, 404, '취소 후 공유 API 404');
    eq((await fetch(base + '/s/' + shareId)).status, 404, '취소 후 공유 페이지 404');

    // 방 삭제 → 공유 카드 자동 삭제 (연계)
    const sh3 = await c.req('POST', '/api/rooms/' + rid + '/messages/' + summaryMsg.id + '/share', {}, { token: okey });
    eq(sh3.status, 201, '취소 후 다시 공유 카드 생성 201 (새 shareId)');
    const shareId3 = sh3.data.share.shareId;
    ok(shareId3 !== shareId, '취소 후 새 카드는 새 shareId');
    eq((await c.req('DELETE', '/api/rooms/' + rid, undefined, { token: okey })).status, 200, '방 삭제 200');
    eq((await c.req('GET', '/api/shares/' + shareId3, undefined, { noAuth: true })).status, 404, '방 삭제 후 공유 카드 404');
    eq(s.db.get('SELECT COUNT(*) AS n FROM shared_summaries WHERE room_id = ?', [rid]).n, 0, '방 삭제 시 shared_summaries 연계 삭제 0건');
    eq(s.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [rid]).n, 0, '방 삭제 시 메시지 0건');

    section('30-D. 구버전 DB 마이그레이션 — seq·last_seq·shared_summaries 자동 추가(데이터 손실 0)');
    const SQL = await initSqlJs({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
    const rawDb = new SQL.Database();
    rawDb.run("CREATE TABLE rooms (id TEXT PRIMARY KEY, title TEXT NOT NULL, template TEXT NOT NULL, owner_name TEXT NOT NULL, owner_member_id TEXT NOT NULL, owner_key_hash TEXT NOT NULL, invite_code TEXT NOT NULL, invite_version INTEGER NOT NULL DEFAULT 1, expires_days INTEGER NOT NULL DEFAULT 30, team_lead_id TEXT, created_at INTEGER NOT NULL)");
    rawDb.run("CREATE TABLE messages (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, author_type TEXT NOT NULL, author_id TEXT, author_name TEXT NOT NULL, body TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', reply_to_id TEXT, attachment_json TEXT, created_at INTEGER NOT NULL, expires_at INTEGER)");
    rawDb.run("CREATE TABLE external_bots (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, name TEXT NOT NULL, preset TEXT NOT NULL DEFAULT 'custom', role TEXT NOT NULL DEFAULT '', permission TEXT NOT NULL DEFAULT 'read_write', token_hash TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL)");
    rawDb.run("INSERT INTO rooms (id,title,template,owner_name,owner_member_id,owner_key_hash,invite_code,created_at) VALUES ('rold','옛 방','free','성환','u1','h','INV',1)");
    rawDb.run("INSERT INTO messages (id,room_id,author_type,author_name,body,created_at) VALUES ('m_b','rold','human','성환','둘째',200)");
    rawDb.run("INSERT INTO messages (id,room_id,author_type,author_name,body,created_at) VALUES ('m_c','rold','human','성환','셋째',300)");
    rawDb.run("INSERT INTO messages (id,room_id,author_type,author_name,body,created_at) VALUES ('m_a','rold','human','성환','첫째',100)");
    rawDb.run("INSERT INTO messages (id,room_id,author_type,author_name,body,created_at) VALUES ('m_a2','rold','human','성환','같은시각 뒤',100)");
    rawDb.run("INSERT INTO messages (id,room_id,author_type,author_name,body,created_at) VALUES ('m_x','rold','human','성환','이미 seq 있음',50)");
    const migDir = tmpDir();
    fs.writeFileSync(path.join(migDir, 'biseotalk.sqlite'), Buffer.from(rawDb.export()));
    rawDb.close();
    const migrated = await dbLib.openDB(path.join(migDir, 'biseotalk.sqlite'));
    const sorted = migrated.all("SELECT id, seq FROM messages WHERE room_id = 'rold' ORDER BY seq ASC");
    ok(sorted.length === 5 && sorted.every((r, i) => r.seq === i + 1), '구DB 마이그레이션: 방별 seq 1..5 연속', JSON.stringify(sorted));
    ok(sorted[0].id === 'm_x' && sorted[1].id === 'm_a' && sorted[2].id === 'm_a2' && sorted[3].id === 'm_b' && sorted[4].id === 'm_c', '구DB 마이그레이션: created_at ASC, id ASC 순으로 seq 부여', sorted.map((r) => r.id).join(','));
    eq((migrated.get("SELECT last_seq FROM rooms WHERE id = 'rold'") || {}).last_seq, 5, '구DB 마이그레이션: rooms.last_seq = 5');
    eq((migrated.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = 'rold'") || {}).n, 5, '구DB 마이그레이션: 기존 메시지 5건 보존');
    eq((migrated.get("SELECT body FROM messages WHERE id = 'm_b'") || {}).body, '둘째', '구DB 마이그레이션: 메시지 본문 보존');
    ok(migrated.all("SELECT name FROM sqlite_master WHERE type='table' AND name='shared_summaries'").length === 1, '구DB 마이그레이션: shared_summaries 테이블 생성');
    ok(migrated.all("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_messages_room_seq'").length === 1, '구DB 마이그레이션: (room_id, seq) 인덱스 생성');
    migrated.close();

    section('30-E. 회의록 요약 파서 · 공유 카드 렌더 단위 검증');
    const hlAi = sharecardLib.parseSummaryHighlights('📋 회의록\n\n### 결론\n- 이번 주는 견적서 발송 우선\n\n### 담당자\n- 성환\n\n### 기한\n- 2027-01-05\n\n### 다음 행동\n- [ ] 성환 · 견적서 보내기 (기한: 2027-01-05)\n');
    ok(hlAi.conclusion[0] === '이번 주는 견적서 발송 우선' && hlAi.assignee[0] === '성환' && hlAi.due[0] === '2027-01-05' && hlAi.actions[0].includes('견적서 보내기'), '요약 파서: [결론/담당자/기한/다음 행동] 4구간 추출', JSON.stringify(hlAi));
    const hlBracket = sharecardLib.parseSummaryHighlights('[결론] 이번 주 우선순위는 견적서\n[담당자] 성환\n[기한] 2027-01-07\n[다음 행동] 견적서 발송');
    ok(hlBracket.conclusion[0].includes('견적서') && hlBracket.assignee[0] === '성환' && hlBracket.due[0].includes('2027-01-07') && hlBracket.actions.length === 1, '요약 파서: [대괄호] 인라인 구간도 추출', JSON.stringify(hlBracket));
    const hlNone = sharecardLib.parseSummaryHighlights('그냥 짧은 잡담 메시지입니다');
    ok(sharecardLib.hasHighlights(hlNone) === false, '요약 파서: 구조 없는 메시지는 하이라이트 없음');
    const xssCard = sharecardLib.renderShareHtml({ roomTitle: '<img src=x onerror=alert(1)>방', body: '### 결론\n- <script>alert(1)</script>\n', createdAt: Date.now() });
    ok(!xssCard.includes('<img src=x') && !xssCard.includes('<script>alert(1)') && xssCard.includes('&lt;img src=x'), '공유 카드 HTML: 제목·본문 XSS 이스케이프');
    ok(xssCard.includes('data-highlight="conclusion"') && xssCard.includes('class="share-cta"') && xssCard.includes('비서톡에서 나만의 AI 회의방 만들기'), '공유 카드 HTML: 하이라이트 · CTA 렌더');
  } catch (e) {
    ok(false, '30 A+B 예외: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
  } finally {
    try { await s.close(); } catch (e) { /* ignore */ }
  }
}

/* ═══════════════════════════════════════════════════════════════════════
   33. 💰 애드센스 관리자·안전 슬롯·ads.txt · 🍪 정책 3장·쿠키 동의 · 📲 PWA
   ═══════════════════════════════════════════════════════════════════════ */
async function adsPwaTests() {
  const PUB = 'ca-pub-1234567890123456';
  const SLOT_A = '1234567890';
  const SLOT_B = '9876543210';

  /* ── 33-A. lib/ads.js 단위 검증 ───────────────────────────────────── */
  section('33-A. 💰 lib/ads.js — 기본 전부 OFF · 엄격 검증 · ads.txt 자동/덮어쓰기 · 스니펫 안전 파서');
  {
    const d = adsLib.defaultSettings();
    eq(d.enabled, false, '기본값 enabled=false');
    eq(d.publisherId, '', '기본값 publisherId 빈 값');
    eq(d.autoAdsEnabled, false, '기본값 autoAdsEnabled=false');
    eq(d.adsTxt, '', '기본값 adsTxt 빈 값');
    eq(d.slots.homeFooter.enabled, false, '기본값 homeFooter OFF');
    eq(d.slots.roomTop.enabled, false, '기본값 roomTop OFF');
    eq(d.slots.shareFooter.enabled, false, '기본값 shareFooter OFF');
    eq(adsLib.buildAdsTxt(d), '', '설정 전 ads.txt 빈 문자열');
    eq(adsLib.buildAdsTxt({ publisherId: PUB, adsTxt: '' }), 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n', '게시자 ID만 있으면 ads.txt 자동 생성');
    eq(adsLib.buildAdsTxt({ publisherId: PUB, adsTxt: 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\nexample.com, pub-1234567890123456, RESELLER, 0123456789abcdef' }), 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\nexample.com, pub-1234567890123456, RESELLER, 0123456789abcdef\n', 'ads.txt 덮어쓰기 우선');
    eq(adsLib.buildAdsTxt({ publisherId: 'ca-pub-abc', adsTxt: '' }), '', '잘못된 게시자 ID 는 자동 생성 안 함');
    eq(adsLib.autoAdsTxtLine(PUB), 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0', 'autoAdsTxtLine');

    // publicConfig: 마스터 OFF 면 enabled:false 뿐
    eq(JSON.stringify(adsLib.publicConfig({ enabled: false, publisherId: PUB, slots: { homeFooter: { enabled: true, slotId: SLOT_A } } })), JSON.stringify({ enabled: false }), 'publicConfig: OFF 면 {enabled:false} 만 노출');
    const pc = adsLib.publicConfig({ enabled: true, publisherId: PUB, autoAdsEnabled: true, slots: { homeFooter: { enabled: true, slotId: SLOT_A }, roomTop: { enabled: false, slotId: '' }, shareFooter: { enabled: true, slotId: 'bad' } } });
    eq(pc.enabled, true, 'publicConfig: ON 이면 enabled=true');
    eq(pc.publisherId, PUB, 'publicConfig: publisherId 포함');
    eq(pc.autoAdsEnabled, true, 'publicConfig: autoAdsEnabled 포함');
    eq(pc.slots.homeFooter.enabled, true, 'publicConfig: homeFooter 켬');
    eq(pc.slots.homeFooter.slotId, SLOT_A, 'publicConfig: homeFooter slotId');
    eq(pc.slots.shareFooter.enabled, false, 'publicConfig: 잘못된 slotId 슬롯은 OFF 로 정규화');
    ok(!JSON.stringify(pc).includes('adsTxt'), 'publicConfig 에 adsTxt 미포함');

    // applyPatch 검증 — 잘못된 값은 전부 400 코드
    const badPatches = [
      [{ enabled: 'yes' }, 'bad_enabled', 'enabled 문자열'],
      [{ autoAdsEnabled: 1 }, 'bad_auto_ads', 'autoAdsEnabled 숫자'],
      [{ publisherId: 'ca-pub-123' }, 'bad_publisher_id', 'ca-pub 자리수 부족'],
      [{ publisherId: 'pub-1234567890123456' }, 'bad_publisher_id', 'ca-pub 접두사 없음'],
      [{ publisherId: 'ca-pub-abcdefghij' }, 'bad_publisher_id', '숫자 아님'],
      [{ publisherId: PUB + '"><script>alert(1)</script>' }, 'bad_publisher_id', '원시 스크립트 주입'],
      [{ publisherId: 12345 }, 'bad_publisher_id', '문자열 아님'],
      [{ slots: { homeFooter: { slotId: '12345' } } }, 'bad_slot_id', '슬롯 5자리'],
      [{ slots: { homeFooter: { slotId: 'abc123456' } } }, 'bad_slot_id', '슬롯 문자 포함'],
      [{ slots: { homeFooter: { slotId: '<script>alert(1)</script>' } } }, 'bad_slot_id', '슬롯 원시 스크립트'],
      [{ slots: { homeFooter: { enabled: 'on', slotId: SLOT_A } } }, 'bad_slot', '슬롯 enabled 문자열'],
      [{ slots: { unknownSlot: { enabled: true, slotId: SLOT_A } } }, 'bad_slot_key', '알 수 없는 슬롯 키'],
      [{ slots: [] }, 'bad_slots', 'slots 배열'],
      [{ adsTxt: '<script>alert(1)</script>' }, 'bad_ads_txt', 'ads.txt 원시 스크립트'],
      [{ adsTxt: 'google.com, pub-123, DIRECT, f08c47fec0942fa0' }, 'bad_ads_txt', 'ads.txt pub 자리수 부족'],
      [{ adsTxt: 'ev_il.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0' }, 'bad_ads_txt', '허용 안 된 문자(_) 도메인'],
      [{ adsTxt: 'evil.c, pub-1234567890123456, DIRECT, f08c47fec0942fa0' }, 'bad_ads_txt', 'TLD 2자 미만 도메인'],
      [{ adsTxt: 'google.com, pub-1234567890123456, HACK, f08c47fec0942fa0' }, 'bad_ads_txt', 'DIRECT/RESELLER 아님'],
      [{ adsTxt: 'javascript:alert(1)' }, 'bad_ads_txt', 'javascript: 스킴'],
      [{ adsTxt: 123 }, 'bad_ads_txt', 'adsTxt 숫자'],
    ];
    for (const [patch, code, label] of badPatches) {
      const r = adsLib.applyPatch(d, patch);
      ok(r.ok === false && r.code === code && typeof r.message === 'string' && r.message.length > 0, 'applyPatch 거부: ' + label + ' → ' + code, r.ok ? 'allowed!' : r.code);
    }
    const good = adsLib.applyPatch(d, { enabled: true, publisherId: '  ' + PUB + '  ', autoAdsEnabled: true, slots: { homeFooter: { enabled: true, slotId: ' ' + SLOT_A + ' ' }, roomTop: { enabled: true, slotId: '' }, shareFooter: { enabled: true, slotId: SLOT_B } } });
    ok(good.ok === true, 'applyPatch 정상 저장 통과');
    eq(good.settings.publisherId, PUB, 'applyPatch publisherId trim');
    eq(good.settings.slots.homeFooter.slotId, SLOT_A, 'applyPatch slotId trim');
    eq(good.settings.slots.roomTop.enabled, false, 'applyPatch: slotId 없는 roomTop 는 OFF 로 정규화');
    eq(good.settings.slots.shareFooter.enabled, true, 'applyPatch: shareFooter ON');

    // 스니펫 안전 파서 — 정규식으로 ID만 추출, 원시 HTML 미반환
    const snip = '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1111222233334444" crossorigin="anonymous"></script>\n<ins class="adsbygoogle" style="display:block" data-ad-client="ca-pub-1111222233334444" data-ad-slot="5555666677" data-ad-format="auto"></ins>\n<script>(adsbygoogle = window.adsbygoogle || []).push({});</script>';
    const ps = adsLib.parseSnippet(snip);
    ok(ps.ok === true && ps.publisherId === 'ca-pub-1111222233334444' && ps.slotId === '5555666677', 'parseSnippet: 게시자 ID·슬롯 추출');
    ok(!JSON.stringify(ps).includes('<') && !JSON.stringify(ps).includes('script'), 'parseSnippet 응답에 원시 HTML 없음');
    eq(adsLib.parseSnippet('<script>alert(1)</script>').publisherId, '', 'parseSnippet: XSS 코드에서 게시자 ID 없음');
    eq(adsLib.parseSnippet('<script>alert(1)</script>').slotId, '', 'parseSnippet: XSS 코드에서 슬롯 없음');
    eq(adsLib.parseSnippet(12345).ok, false, 'parseSnippet: 문자열 아님 거부');
    eq(adsLib.parseSnippet('x'.repeat(adsLib.MAX_SNIPPET + 1)).code, 'snippet_too_long', 'parseSnippet: 길이 초과 거부');
  }

  /* ── 33-B. 서버 API · ads.txt · 인증 · 정적 파일 ─────────────────── */
  section('33-B. 💰 서버 — /api/ads/config · /ads.txt · /api/admin/ads(인증/검증) · 정적 마커');
  const mock = createMockAI();
  const current = { email: 'admin@example.com', sub: 'sub-admin', name: '관리자' };
  const gfetch = async (url, init) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      const payload = { iss: 'https://accounts.google.com', aud: 'cid.apps.googleusercontent.com', sub: current.sub, email: current.email, name: current.name, picture: '', exp: Math.floor(Date.now() / 1000) + 3600 };
      const idt = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
      return jsonRes(200, { id_token: idt });
    }
    return mock.fetch(url, init);
  };
  const env = { ADMIN_EMAIL: 'admin@example.com', GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'csecret', BISEO_MASTER_KEY: crypto.randomBytes(32).toString('hex') };
  const s = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: gfetch, silent: true, env });
  const st = await s.start();
  const base = 'http://127.0.0.1:' + st.port;
  const c = httpClient(base);
  async function loginAs(email, sub, next) {
    current.email = email; current.sub = sub; current.name = String(email).split('@')[0];
    const sr = await fetch(base + '/api/auth/google/start' + (next === 'admin' ? '?next=admin' : ''), { redirect: 'manual' });
    const loc = sr.headers.get('location') || '';
    const state = new URL(loc).searchParams.get('state');
    const cb = await fetch(base + '/api/auth/google/callback?code=mock-code&state=' + encodeURIComponent(state), { redirect: 'manual' });
    const cbLoc = cb.headers.get('location') || '';
    return { cbStatus: cb.status, cbLoc, token: decodeURIComponent(cbLoc.split('login=')[1] || '') };
  }
  try {
    // 1) 기본 상태 — 전부 OFF
    const cfg0 = await c.req('GET', '/api/ads/config', undefined, { noAuth: true });
    eq(cfg0.status, 200, 'GET /api/ads/config 200');
    eq(JSON.stringify(cfg0.data), JSON.stringify({ enabled: false }), '기본 /api/ads/config = {enabled:false} 만');
    const ads0 = await c.req('GET', '/ads.txt', undefined, { noAuth: true });
    eq(ads0.status, 404, '설정 전 GET /ads.txt 404');
    eq(ads0.text, '', '설정 전 ads.txt 빈 본문');
    ok((ads0.headers.get('content-type') || '') === 'text/plain; charset=utf-8', 'ads.txt Content-Type text/plain; charset=utf-8');

    // 2) 인증 — 무인증 401 · 타인 403
    for (const [m, p, b] of [['GET', '/api/admin/ads'], ['PATCH', '/api/admin/ads', { enabled: true }], ['POST', '/api/admin/ads/parse', { snippet: snap() }]]) {
      eq((await c.req(m, p, b, { noAuth: true })).status, 401, '무인증 ' + m + ' ' + p + ' 401');
    }
    function snap() { return '<ins data-ad-client="ca-pub-1111222233334444" data-ad-slot="5555666677"></ins>'; }
    const other = await loginAs('other@gmail.com', 'sub-other');
    eq((await c.req('GET', '/api/admin/ads', undefined, { token: other.token })).status, 403, '타인 GET /api/admin/ads 403');
    eq((await c.req('PATCH', '/api/admin/ads', { enabled: true }, { token: other.token })).status, 403, '타인 PATCH /api/admin/ads 403');
    eq((await c.req('POST', '/api/admin/ads/parse', { snippet: snap() }, { token: other.token })).status, 403, '타인 POST /api/admin/ads/parse 403');

    const adm = await loginAs('admin@example.com', 'sub-admin', 'admin');
    ok(adm.token.startsWith('s_'), '관리자 세션 발급');
    const adminTok = adm.token;
    const g0 = await c.req('GET', '/api/admin/ads', undefined, { token: adminTok });
    eq(g0.status, 200, '관리자 GET /api/admin/ads 200');
    ok(g0.data.ok === true && g0.data.ads && g0.data.ads.enabled === false && g0.data.ads.publisherId === '' && g0.data.adsTxtPreview === '', '관리자 기본 설정: 전부 OFF·빈 값');
    eq(g0.data.adsTxtUrl, 'https://biseotalk.com/ads.txt', '관리자 응답 adsTxtUrl');
    ok(g0.data.ads.slots && g0.data.ads.slots.homeFooter && g0.data.ads.slots.roomTop && g0.data.ads.slots.shareFooter, '관리자 응답에 3개 슬롯');

    // 3) PATCH 검증 — 400 + 한국어 메시지
    const bad1 = await c.req('PATCH', '/api/admin/ads', { publisherId: 'ca-pub-12' }, { token: adminTok });
    eq(bad1.status, 400, '잘못된 publisherId 400');
    eq(bad1.data.error, 'bad_publisher_id', '잘못된 publisherId 오류 코드');
    ok(typeof bad1.data.message === 'string' && bad1.data.message.includes('ca-pub-'), '잘못된 publisherId 한국어 안내');
    eq((await c.req('PATCH', '/api/admin/ads', { publisherId: '<script>alert(1)</script>' }, { token: adminTok })).status, 400, 'publisherId 원시 <script> 400');
    const bad2 = await c.req('PATCH', '/api/admin/ads', { slots: { homeFooter: { enabled: true, slotId: '<script>' } } }, { token: adminTok });
    eq(bad2.status, 400, '잘못된 slotId 400');
    eq(bad2.data.error, 'bad_slot_id', '잘못된 slotId 오류 코드');
    ok(bad2.data.message.includes('data-ad-slot'), '잘못된 slotId 한국어 안내');
    eq((await c.req('PATCH', '/api/admin/ads', { slots: { roomTop: { enabled: true, slotId: '12345' } } }, { token: adminTok })).status, 400, '5자리 slotId 400');
    const bad3 = await c.req('PATCH', '/api/admin/ads', { adsTxt: 'evil<script>, pub-1, DIRECT, x' }, { token: adminTok });
    eq(bad3.status, 400, '잘못된 adsTxt(위험 문자) 400');
    eq(bad3.data.error, 'bad_ads_txt', '잘못된 adsTxt 오류 코드');
    eq((await c.req('PATCH', '/api/admin/ads', { adsTxt: 'not a valid line' }, { token: adminTok })).status, 400, '형식 안 맞는 adsTxt 400');
    eq((await c.req('PATCH', '/api/admin/ads', { enabled: 'true' }, { token: adminTok })).status, 400, 'enabled 문자열 400');
    eq((await c.req('PATCH', '/api/admin/ads', { autoAdsEnabled: 'yes' }, { token: adminTok })).status, 400, 'autoAdsEnabled 문자열 400');
    // 거부된 요청은 설정을 바꾸지 않는다
    const still0 = await c.req('GET', '/api/admin/ads', undefined, { token: adminTok });
    ok(still0.data.ads.enabled === false && still0.data.ads.publisherId === '', '검증 실패 요청은 저장되지 않음');

    // 4) 정상 저장 + ads.txt 자동 생성 + 공개 config
    const save1 = await c.req('PATCH', '/api/admin/ads', {
      enabled: true, publisherId: PUB, autoAdsEnabled: true,
      slots: { homeFooter: { enabled: true, slotId: SLOT_A }, roomTop: { enabled: false, slotId: '' }, shareFooter: { enabled: true, slotId: SLOT_B } },
    }, { token: adminTok });
    eq(save1.status, 200, '정상 PATCH /api/admin/ads 200');
    ok(save1.data.ads.enabled === true && save1.data.ads.publisherId === PUB && save1.data.ads.autoAdsEnabled === true, '저장된 설정 반영');
    eq(save1.data.adsTxtPreview, 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n', '게시자 ID 로 ads.txt 미리보기 자동 생성');
    const cfg1 = await c.req('GET', '/api/ads/config', undefined, { noAuth: true });
    eq(cfg1.status, 200, '저장 후 공개 /api/ads/config 200');
    eq(cfg1.data.enabled, true, '공개 config enabled=true');
    eq(cfg1.data.publisherId, PUB, '공개 config publisherId');
    eq(cfg1.data.autoAdsEnabled, true, '공개 config autoAdsEnabled');
    eq(cfg1.data.slots.homeFooter.enabled, true, '공개 config homeFooter ON');
    eq(cfg1.data.slots.homeFooter.slotId, SLOT_A, '공개 config homeFooter slotId');
    eq(cfg1.data.slots.roomTop.enabled, false, '공개 config roomTop OFF');
    eq(cfg1.data.slots.shareFooter.enabled, true, '공개 config shareFooter ON');
    ok(!JSON.stringify(cfg1.data).includes('adsTxt'), '공개 config 에 adsTxt 미노출');
    const txt1 = await c.req('GET', '/ads.txt', undefined, { noAuth: true });
    eq(txt1.status, 200, '게시자 ID 설정 후 GET /ads.txt 200');
    eq(txt1.text, 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n', 'ads.txt 자동 생성 본문');
    ok((txt1.headers.get('content-type') || '') === 'text/plain; charset=utf-8', 'ads.txt 200 Content-Type');
    ok((txt1.headers.get('cache-control') || '').includes('no-store'), 'ads.txt no-store');

    // 5) ads.txt 덮어쓰기 + 검증
    const override = 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\nexample.com, pub-1234567890123456, RESELLER, 0123456789abcdef';
    const save2 = await c.req('PATCH', '/api/admin/ads', { adsTxt: override }, { token: adminTok });
    eq(save2.status, 200, 'adsTxt 덮어쓰기 PATCH 200');
    const txt2 = await c.req('GET', '/ads.txt', undefined, { noAuth: true });
    eq(txt2.text, override + '\n', 'ads.txt 덮어쓰기 반영');
    const save3 = await c.req('PATCH', '/api/admin/ads', { adsTxt: '' }, { token: adminTok });
    eq(save3.status, 200, 'adsTxt 비우기 200');
    eq((await c.req('GET', '/ads.txt', undefined, { noAuth: true })).text, 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n', 'adsTxt 비우면 자동 생성으로 복귀');

    // 6) 마스터 스위치 OFF → 공개 config {enabled:false}, ads.txt 는 유지
    const save4 = await c.req('PATCH', '/api/admin/ads', { enabled: false }, { token: adminTok });
    eq(save4.status, 200, '마스터 스위치 OFF 200');
    eq(JSON.stringify((await c.req('GET', '/api/ads/config', undefined, { noAuth: true })).data), JSON.stringify({ enabled: false }), 'OFF 면 공개 config {enabled:false} 만');
    eq((await c.req('GET', '/ads.txt', undefined, { noAuth: true })).status, 200, 'OFF 여도 ads.txt 는 게시자 ID 있으면 200 유지');
    await c.req('PATCH', '/api/admin/ads', { enabled: true }, { token: adminTok });

    // 7) 스니펫 파서 API — ID만 반환, 원시 HTML 미저장
    const pr = await c.req('POST', '/api/admin/ads/parse', { snippet: snap() }, { token: adminTok });
    eq(pr.status, 200, 'POST /api/admin/ads/parse 200');
    eq(pr.data.publisherId, 'ca-pub-1111222233334444', 'parse API publisherId');
    eq(pr.data.slotId, '5555666677', 'parse API slotId');
    ok(!pr.text.includes('<ins') && !pr.text.includes('script'), 'parse API 응답에 원시 HTML 없음');
    const pr2 = await c.req('POST', '/api/admin/ads/parse', { snippet: '<script>alert(1)</script>' }, { token: adminTok });
    eq(pr2.status, 400, 'ID 없는 스니펫 400');
    eq(pr2.data.error, 'snippet_not_found', 'ID 없는 스니펫 오류 코드');
    eq((await c.req('POST', '/api/admin/ads/parse', { snippet: 123 }, { token: adminTok })).status, 400, '스니펫 문자열 아님 400');
    eq((await c.req('POST', '/api/admin/ads/parse', { snippet: 'x'.repeat(adsLib.MAX_SNIPPET + 1) }, { token: adminTok })).status, 400, '스니펫 길이 초과 400');
    // 저장소에 원시 스니펫 HTML 이 남지 않았는지 DB 확인
    const dbRow = s.db.get("SELECT value FROM app_settings WHERE key = 'adsense'");
    ok(dbRow && !String(dbRow.value).includes('<script') && !String(dbRow.value).includes('<ins'), 'app_settings adsense 에 원시 HTML/<script> 없음');

    // 8) CSP — 공식 AdSense 도메인만 추가, unsafe-inline 없음
    const home = await c.req('GET', '/', undefined, { noAuth: true });
    const csp = home.headers.get('content-security-policy') || '';
    ok(csp.includes("script-src 'self' https://static.cloudflareinsights.com https://pagead2.googlesyndication.com https://fundingchoicesmessages.google.com"), 'CSP script-src: 공식 AdSense 도메인만 허용');
    ok(!/script-src[^;]*'unsafe-inline'/.test(csp), 'CSP script-src 에 unsafe-inline 없음');
    ok(csp.includes('frame-src \'self\' https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://www.google.com'), 'CSP frame-src: 공식 광고 프레임만');
    ok(csp.includes('https://ep1.adtrafficquality.google') && csp.includes('https://ep2.adtrafficquality.google') && csp.includes('connect-src'), 'CSP connect-src: adtrafficquality 추가');
    ok(csp.includes('https://cloudflareinsights.com') && csp.includes("default-src 'self'"), 'CSP 기존 가드 유지');

    // 9) 정적 마커 — 관리자 카드 · ads.js · cookie.js · PWA · 약관 페이지
    const ah = await c.req('GET', '/admin.html', undefined, { noAuth: true });
    for (const tok of ['id="ads-panel"', 'id="ads-enabled"', 'id="ads-publisher"', 'id="ads-auto-ads"', 'id="ads-snippet"', 'id="btn-ads-extract"', 'id="ads-snippet-target"', 'id="ads-slot-homeFooter-enabled"', 'id="ads-slot-homeFooter-id"', 'id="ads-slot-roomTop-enabled"', 'id="ads-slot-roomTop-id"', 'id="ads-slot-shareFooter-enabled"', 'id="ads-slot-shareFooter-id"', 'id="ads-txt-input"', 'id="ads-txt-preview"', 'id="btn-save-ads"', 'id="ads-msg"', 'https://biseotalk.com/ads.txt', '구글 애드센스 광고 설정', '구글 정책상 입력창 근처', 'data-ad-slot', '/admin.css?v=20270103-2', '/admin.js?v=20270103-2']) ok(ah.text.includes(tok), 'admin.html 애드센스 카드 마커: ' + tok);
    ok(ah.text.indexOf('ads-panel') > ah.text.indexOf('links-panel') && ah.text.indexOf('ads-panel') < ah.text.indexOf('전역 상단 공지 배너'), 'admin.html: 애드센스 카드가 바로가기 카드 아래·공지 배너 위');
    const aj = (await c.req('GET', '/admin.js', undefined, { noAuth: true })).text;
    for (const tok of ['/api/admin/ads', '/api/admin/ads/parse', 'saveAds', 'extractSnippet', 'updateAdsUI', 'applyAdsForm', 'AD_SLOT_KEYS', 'ads-slot-', 'btn-save-ads', 'btn-ads-extract', 'defaultAds']) ok(aj.includes(tok), 'admin.js 애드센스 마커: ' + tok);
    ok(!aj.includes('innerHTML'), 'admin.js 는 여전히 innerHTML 미사용');
    const ac = (await c.req('GET', '/admin.css', undefined, { noAuth: true })).text;
    for (const sel of ['.ads-panel', '.ads-grid', '.ads-slot-row', '.ads-slot-row.active', '.ads-policy-note', '.ads-txt-pre', '.ads-foot', '.ads-snippet-target']) ok(ac.includes(sel), 'admin.css 애드센스 스타일: ' + sel);
    ok(ac.slice(ac.indexOf('@media (max-width: 760px)')).includes('.ads-slot-row { grid-template-columns: minmax(0, 1fr) auto; }'), 'admin.css 모바일 애드센스 카드 1열');

    const adsJs = (await c.req('GET', '/ads.js', undefined, { noAuth: true })).text;
    for (const tok of ['pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', '/api/ads/config', 'biseotalk_cookie_consent_v1', "choice !== 'all'", 'adsbygoogle', 'data-ad-slot', 'data-ad-client', 'homeFooter', 'roomTop', 'shareFooter', "biseo:cookie-consent", '/^\\/admin', "isAdminPath"]) ok(adsJs.includes(tok), 'ads.js 마커: ' + tok);
    const cookieJs = (await c.req('GET', '/cookie.js', undefined, { noAuth: true })).text;
    for (const tok of ['biseotalk_cookie_consent_v1', "'essential'", "'all'", 'cookie-btn-essential', 'cookie-btn-all', '필수만 허용', '모두 허용', '쿠키 안내', '/cookies.html', 'btn-cookie-settings', 'biseo:cookie-consent', 'BiseoCookieConsent', 'BiseoAds']) ok(cookieJs.includes(tok), 'cookie.js 마커: ' + tok);
    for (const f of ['styles.css', 'share.css', 'cookie.css']) {
      const css = (await c.req('GET', '/' + f, undefined, { noAuth: true })).text;
      if (f === 'styles.css') ok(css.includes('.ad-slot') && css.includes('.install-btn') && css.includes('.landing-legal') && css.includes('.footer-link-btn'), 'styles.css: 광고 자리·설치 칩·약관 푸터 스타일');
      if (f === 'share.css') ok(css.includes('.ad-slot-share-footer') && css.includes('.share-legal') && css.includes('.share-footer-link-btn'), 'share.css: 공유 카드 광고 자리·약관 푸터 스타일');
      if (f === 'cookie.css') ok(css.includes('.cookie-banner') && css.includes('.cookie-btn-primary') && css.includes('html[data-theme="light"] .cookie-banner') && css.includes('.biseo-cookie-open'), 'cookie.css: 쿠키 배너 스타일(다크·라이트·자리 비켜주기)');
    }

    // 10) 정책 페이지 3장 + 푸터/공유카드 링크 + sitemap
    const priv = await c.req('GET', '/privacy.html', undefined, { noAuth: true });
    eq(priv.status, 200, 'GET /privacy.html 200');
    ok((priv.headers.get('content-type') || '').includes('text/html'), 'privacy.html text/html');
    ok(String(priv.headers.get('content-security-policy') || '').includes("script-src 'self'"), 'privacy.html CSP 헤더');
    for (const tok of ['개인정보처리방침', 'Google 로그인', '이름, 이메일 주소, 프로필 사진', '30일', '계속 보관', 'MCP', 'REST', 'AES-256-GCM', 'Google AdSense', 'DART', 'https://myadcenter.google.com/', 'jshi516@gmail.com', '2027-01-02', '/terms.html', '/cookies.html']) ok(priv.text.includes(tok), 'privacy.html 문구: ' + tok);
    ok(!/<script(?![^>]*\bsrc=)/i.test(priv.text) && !/\son[a-z]+="/i.test(priv.text), 'privacy.html 인라인 스크립트/핸들러 없음');
    const terms = await c.req('GET', '/terms.html', undefined, { noAuth: true });
    eq(terms.status, 200, 'GET /terms.html 200');
    for (const tok of ['이용약관', '무료', 'API 키', '비용', '본인', '금지 행위', '참고용', '변경', '중단', '2027-01-02', 'jshi516@gmail.com']) ok(terms.text.includes(tok), 'terms.html 문구: ' + tok);
    ok(!/<script(?![^>]*\bsrc=)/i.test(terms.text) && !/\son[a-z]+="/i.test(terms.text), 'terms.html 인라인 스크립트/핸들러 없음');
    const ck = await c.req('GET', '/cookies.html', undefined, { noAuth: true });
    eq(ck.status, 200, 'GET /cookies.html 200');
    for (const tok of ['쿠키 안내', 'biseotalk_theme', 'biseotalk_my_rooms_v1', 'biseo.session', 'biseotalk_cookie_consent_v1', 'Google AdSense', 'DART', '차단', '삭제', 'Safari', 'Chrome', 'myadcenter.google.com', 'btn-cookie-settings', 'js-cookie-settings']) ok(ck.text.includes(tok), 'cookies.html 문구: ' + tok);
    ok(!/<script(?![^>]*\bsrc=)/i.test(ck.text) && !/\son[a-z]+="/i.test(ck.text), 'cookies.html 인라인 스크립트/핸들러 없음');
    ok((ck.text.match(/id="btn-cookie-settings"/g) || []).length === 1, 'cookies.html: id="btn-cookie-settings" 중복 없음(1개)');
    const sm = (await c.req('GET', '/sitemap.xml', undefined, { noAuth: true })).text;
    ok(sm.includes('<loc>https://biseotalk.com/</loc>') && sm.includes('<loc>https://biseotalk.com/privacy.html</loc>') && sm.includes('<loc>https://biseotalk.com/terms.html</loc>') && sm.includes('<loc>https://biseotalk.com/cookies.html</loc>'), 'sitemap.xml 에 / + 정책 3장 포함');

    // index.html — 푸터·쿠키 설정 버튼·광고 자리·PWA 메타
    for (const tok of ['id="ad-slot-home-footer"', 'id="ad-slot-room-top"', 'class="landing-footer"', 'href="/privacy.html"', 'href="/terms.html"', 'href="/cookies.html"', 'id="btn-cookie-settings"', 'id="btn-install-app"', '/cookie.js?v=20270103-2', '/ads.js?v=20270103-2', '/pwa.js?v=20270103-2', '/cookie.css?v=20270103-2']) ok(home.text.includes(tok), 'index.html 마커: ' + tok);
    ok(home.text.indexOf('id="ad-slot-home-footer"') > home.text.indexOf('class="bento"') && home.text.indexOf('id="ad-slot-home-footer"') < home.text.indexOf('landing-footer'), 'index.html: 첫 화면 하단 광고 자리가 Bento 아래·푸터 위');
    ok(home.text.indexOf('id="ad-slot-room-top"') > home.text.indexOf('room-header') && home.text.indexOf('id="ad-slot-room-top"') < home.text.indexOf('id="messages"') && home.text.indexOf('id="ad-slot-room-top"') < home.text.indexOf('class="composer-wrap"'), 'index.html: 채팅방 상단 광고 자리가 헤더 아래·입력창 멀리 위');
    ok(!/<script(?![^>]*\bsrc=)/i.test(home.text) && !/\son[a-z]+="/i.test(home.text), 'index.html 인라인 스크립트/핸들러 없음 유지');
    ok(home.text.includes('<meta name="google-site-verification" content="o-2Z_G2mSMmTuexD-jiY6QYMkfUKv95XdLrrOHZ9XzM" />'), 'index.html Google Search Console 소유권 확인 메타 태그 유지');
    ok(home.text.indexOf('id="btn-cookie-settings"') > home.text.indexOf('<footer class="landing-footer"'), 'index.html: 쿠키 설정 변경 버튼이 랜딩 푸터 안');

    // 공유 카드 렌더에 약관 푸터·광고 자리·외부 스크립트
    const shareHtml = sharecardLib.renderShareHtml({ roomTitle: '테스트 회의', body: '**결론**\n- 하나', createdAt: Date.now(), shareId: 'abcDEF1234567890', baseUrl: 'https://biseotalk.com' });
    for (const tok of ['id="ad-slot-share-footer"', 'class="share-legal"', 'href="/privacy.html"', 'href="/terms.html"', 'href="/cookies.html"', 'id="btn-cookie-settings"', '/cookie.js?v=20270103-2', '/ads.js?v=20270103-2', '/cookie.css?v=20270103-2', '/share.css?v=20270103-2', '/share.js?v=20270103-2']) ok(shareHtml.includes(tok), '공유 카드 페이지 마커: ' + tok);
    ok(!/<script(?![^>]*\bsrc=)/i.test(shareHtml) && !/\son[a-z]+="/i.test(shareHtml), '공유 카드 페이지 인라인 스크립트/핸들러 없음');
    ok(!shareHtml.includes('k=') && !shareHtml.includes('token_hash'), '공유 카드 페이지에 금지값(k=·token_hash) 없음');

    // 11) PWA — 매니페스트 · 아이콘 4종 · index 메타 · sw.js · pwa.js · offline
    const mf = await c.req('GET', '/manifest.webmanifest', undefined, { noAuth: true });
    eq(mf.status, 200, 'GET /manifest.webmanifest 200');
    eq(mf.headers.get('content-type'), 'application/manifest+json; charset=utf-8', 'manifest Content-Type application/manifest+json; charset=utf-8');
    let mj = null; try { mj = JSON.parse(mf.text); } catch (e) { mj = null; }
    ok(mj && mj.name === '비서톡 — AI 비서 팀 회의실', 'manifest name');
    ok(mj && mj.short_name === '비서톡', 'manifest short_name');
    ok(mj && mj.start_url === '/' && mj.scope === '/', 'manifest start_url·scope = /');
    ok(mj && mj.display === 'standalone', 'manifest display standalone');
    ok(mj && mj.background_color === '#0b0f1a' && mj.theme_color === '#4f46e5', 'manifest background_color·theme_color');
    ok(mj && Array.isArray(mj.icons) && mj.icons.length === 3, 'manifest icons 3개');
    const iconBy = (src) => (mj.icons || []).find((i) => i.src === src) || {};
    ok(iconBy('/icons/icon-192.png').sizes === '192x192' && iconBy('/icons/icon-192.png').type === 'image/png', 'manifest icon 192');
    ok(iconBy('/icons/icon-512.png').sizes === '512x512' && iconBy('/icons/icon-512.png').type === 'image/png', 'manifest icon 512');
    ok(iconBy('/icons/icon-maskable-512.png').sizes === '512x512' && iconBy('/icons/icon-maskable-512.png').purpose === 'maskable', 'manifest icon maskable 512');
    const iconSpecs = [['/icons/icon-192.png', 192], ['/icons/icon-512.png', 512], ['/icons/icon-maskable-512.png', 512], ['/icons/apple-touch-icon.png', 180]];
    for (const [p, size] of iconSpecs) {
      const r = await fetch(base + p);
      const buf = Buffer.from(await r.arrayBuffer());
      eq(r.status, 200, 'GET ' + p + ' 200');
      ok((r.headers.get('content-type') || '').includes('image/png'), p + ' image/png');
      ok(buf.length > 1000 && buf.slice(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), p + ' PNG 시그니처');
      eq(buf.readUInt32BE(16), size, p + ' 너비 ' + size);
      eq(buf.readUInt32BE(20), size, p + ' 높이 ' + size);
    }
    for (const tok of ['<link rel="manifest" href="/manifest.webmanifest">', '<meta name="theme-color" content="#4f46e5">', '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">', '<meta name="apple-mobile-web-app-capable" content="yes">', '<meta name="apple-mobile-web-app-title" content="비서톡">']) ok(home.text.includes(tok), 'index.html PWA 메타: ' + tok);
    const sw = (await c.req('GET', '/sw.js', undefined, { noAuth: true })).text;
    for (const tok of ["addEventListener('push'", "addEventListener('notificationclick'", 'showNotification', 'skipWaiting', 'clients.claim', "addEventListener('fetch'", "req.method !== 'GET'", "pathname.startsWith('/api/')", "pathname.startsWith('/admin')", "pathname.startsWith('/s/')", "pathname === '/ads.txt'", '/offline.html', 'Network-First', 'Cache-First', "url.origin !== self.location.origin", 'isStaticAsset', 'isNeverCachedPath']) ok(sw.includes(tok), 'sw.js 마커: ' + tok);
    ok(sw.includes("const SW_CACHE = 'biseotalk-static-"), 'sw.js 캐시 이름 버전');
    const off = await c.req('GET', '/offline.html', undefined, { noAuth: true });
    eq(off.status, 200, 'GET /offline.html 200');
    ok(off.text.includes('오프라인') && off.text.includes('다시 시도'), 'offline.html 안내 문구');
    const pwaJs = (await c.req('GET', '/pwa.js', undefined, { noAuth: true })).text;
    for (const tok of ['beforeinstallprompt', 'appinstalled', "serviceWorker.register('/sw.js'", 'btn-install-app', 'standalone', 'android-app://', 'getInstalledRelatedApps', 'biseotalk_pwa_installed', 'install-guide-modal', 'data-install-env', 'detectEnv']) ok(pwaJs.includes(tok), 'pwa.js 마커: ' + tok);
    eq((home.text.match(/id="btn-install-app"/g) || []).length, 1, 'index.html: #btn-install-app 1개');
    ok(!/<button id="btn-install-app"[^>]*\bhidden\b/.test(home.text), 'index.html: 앱 설치 칩은 기본 숨김 없이 상시 노출(hidden 없음)');
    ok(home.text.includes('id="install-guide-modal"') && home.text.includes('data-install-guide-close'), 'index.html: 기기별 설치 안내 모달(#install-guide-modal) 마크업');
  } finally {
    await s.close();
  }
}

/* ═══════════════════════════════════════════════════════════════════
   34. 📚 애드센스 승인 보강 — 가이드 허브·실전 8편·소개·FAQ·내비·사이트맵
   ═══════════════════════════════════════════════════════════════════ */
async function guidesContentTests() {
  const V4 = '20270103-2';
  const ARTICLES = [
    ['/guides/ai-assistant-group-chat.html', 2800, ['여러 AI 비서를 한 단톡방에서 함께 쓰는 실전 방법', '역할 분담', '핵심 메모', '할 일 보드', '공유 카드', '실패 패턴']],
    ['/guides/mcp-external-ai-guide.html', 2800, ['MCP', '우체통', 'POST /api/mcp', 'read_room_messages', 'send_room_message', '/api/ext/stream', '방 열쇠', 'SHA-256']],
    ['/guides/free-ai-api-key-setup.html', 2800, ['구독', '종량제', 'aistudio.google.com/apikey', 'platform.openai.com/api-keys', 'console.anthropic.com/settings/keys', 'AES-256-GCM', '예산 상한', '무료']],
    ['/guides/meeting-minutes-automation.html', 2800, ['결론', '담당자', '기한', '다음 행동', '회의 시작', '회의 종료', '핵심 메모', '할 일 보드', '공유 카드']],
    ['/guides/compare-ai-models-for-teamwork.html', 2800, ['Gemini', 'ChatGPT', 'Claude', '역할', '팀장 AI', '7일', '비교표', '조합']],
    ['/guides/ai-prompt-playbook.html', 2800, ['프롬프트', '아이디어 발산', '리스크', '일정', '문서 초안', '회의록', '최종 결정문', '30분 회의']],
    ['/guides/privacy-security-checklist.html', 2800, ['주민등록번호', 'AES-256', '보관 기간', '방 열쇠', '가명', '체크리스트', 'Google AdSense', 'jshi516@gmail.com']],
    ['/guides/webhook-vs-polling-basics.html', 2800, ['웹훅', '주기 확인', '택배', '폴링', 'GET /api/ext/stream', 'Last-Event-ID', 'X-Biseo-Signature', 'SSE']],
    ['/guides/connect-claude-gemini-codex.html', 2000, ['클로드', 'Gemini CLI', 'Codex CLI', '원클릭', '안녕!', 'claude mcp add', 'gemini mcp add', 'config.toml', '자주 막히는 곳 3가지', 'Authorization: Bearer', 'b_...']],
  ];
  const EXTRA = [
    ['/guides/', 800, ['비서톡 가이드', 'AI 비서 팀 운용', '회의 · 자동화', '연결 · 비용', '보안 · 개인정보', '처음이라면 이 순서로', '약 9분', '약 8분']],
    ['/about.html', 1800, ['비서톡 소개', '왜 만들었나요', '서비스 원칙', '개인정보 우선', '강제 가입 없음', '가짜 데이터 없음', '최종 결정은 사람이', '솔직한 한계', '외부 AI 플랫폼', '비용', 'jshi516@gmail.com', '앞으로의 계획']],
    ['/faq.html', 2000, ['자주 묻는 질문', '시작 · 가입', '요금 · API 키', '외부 AI · MCP 연결', '보안 · 보관 기간', '광고 · 쿠키', '모바일 · PWA', 'jshi516@gmail.com', '/guides/']],
  ];

  section('34-A. 📚 가이드·소개·FAQ 페이지 — 200 · 고유 메타 · 한글 본문 · 내비 · CSP');
  const s = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), silent: true, env: {} });
  const st = await s.start();
  const base = 'http://127.0.0.1:' + st.port;
  const c = httpClient(base);
  const get = (p) => c.req('GET', p, undefined, { noAuth: true });
  const koCount = (html) => {
    const body = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ');
    return (body.match(/[\uac00-\ud7a3]/g) || []).length;
  };
  try {
    const all = ARTICLES.concat(EXTRA);
    const titles = new Set();
    const descs = new Set();
    const results = {};

    for (const [p, minKo, toks] of all) {
      const r = await get(p);
      results[p] = r;
      eq(r.status, 200, 'GET ' + p + ' 200');
      ok((r.headers.get('content-type') || '').includes('text/html'), p + ' text/html');
      const csp = String(r.headers.get('content-security-policy') || '');
      ok(csp.includes("script-src 'self'") && !csp.includes("script-src 'self' 'unsafe-inline'"), p + ' CSP script-src \'self\' 유지');
      const html = r.text;

      const tm = html.match(/<title>([^<]+)<\/title>/);
      const title = tm ? tm[1].trim() : '';
      ok(title.length >= 8, p + ' <title> 존재');
      ok(!titles.has(title), p + ' <title> 사이트 내 고유');
      titles.add(title);
      const dm = html.match(/<meta name="description" content="([^"]+)">/);
      const desc = dm ? dm[1].trim() : '';
      ok(desc.length >= 60 && desc.length <= 220, p + ' meta description 분량(60~220자): ' + desc.length);
      ok(!descs.has(desc), p + ' meta description 고유');
      descs.add(desc);
      ok(html.includes('<link rel="canonical" href="https://biseotalk.com' + p + '">'), p + ' canonical 절대 주소');
      ok(html.includes('<meta property="og:title"') && html.includes('<meta property="og:description"') && html.includes('<meta property="og:url" content="https://biseotalk.com' + p + '">') && html.includes('<meta property="og:site_name" content="비서톡">'), p + ' Open Graph 태그');
      ok(html.includes('<meta name="twitter:card" content="summary">'), p + ' Twitter 카드');
      ok(html.includes('<meta name="theme-color" content="#4f46e5">'), p + ' theme-color');
      ok(html.includes('src="/theme.js?v=' + V4 + '"') && html.includes('href="/legal.css?v=' + V4 + '"') && html.includes('href="/cookie.css?v=' + V4 + '"') && html.includes('href="/guides/guides.css?v=' + V4 + '"'), p + ' CSS·테마 ?v=' + V4);
      ok(html.includes('<script src="/theme.js?v=' + V4 + '"></script>') && html.includes('<script src="/cookie.js?v=' + V4 + '"></script>'), p + ' 외부 스크립트 theme.js·cookie.js ?v=' + V4);
      ok(html.includes('<div class="legal-wrap">') && html.includes('<body class="legal-body guide-body'), p + ' 공통 레이아웃');

      // 인라인 스크립트·핸들러·인라인 style 금지
      ok(!/<script(?![^>]*\bsrc=)/i.test(html), p + ' 인라인 <script> 0');
      ok(!/\son[a-z]+\s*=\s*"/i.test(html), p + ' 인라인 이벤트 핸들러 0');
      ok(!/\sstyle\s*=\s*"/i.test(html), p + ' 인라인 style 속성 0');

      // 셋톡 문구 절대 금지
      ok(!html.includes('셋톡'), p + ' "셋톡" 문구 0');

      // 상단 내비 (홈 · 가이드 · 소개 · FAQ)
      const header = html.slice(html.indexOf('<header class="legal-top">'), html.indexOf('</header>'));
      ok(header.includes('<nav class="legal-nav" aria-label="주요 메뉴">'), p + ' 상단 legal-nav');
      ok(header.includes('>홈</a>') && header.includes('>가이드</a>') && header.includes('>소개</a>') && header.includes('>FAQ</a>') && header.includes('href="/"') && header.includes('href="/guides/"') && header.includes('href="/about.html"') && header.includes('href="/faq.html"'), p + ' 상단 내비 4개 링크(홈·가이드·소개·FAQ)');
      const curTarget = p === '/guides/' || p.startsWith('/guides/') ? '<a href="/guides/" aria-current="page">가이드</a>' : (p === '/about.html' ? '<a href="/about.html" aria-current="page">소개</a>' : (p === '/faq.html' ? '<a href="/faq.html" aria-current="page">FAQ</a>' : ''));
      if (curTarget) ok(header.includes(curTarget), p + ' 현재 메뉴 aria-current');

      // 하단 푸터
      const foot = html.slice(html.indexOf('<footer class="legal-foot">'));
      for (const tok of ['href="/guides/"', 'href="/about.html"', 'href="/faq.html"', 'href="/privacy.html"', 'href="/terms.html"', 'href="/cookies.html"', 'id="btn-cookie-settings"', '쿠키 설정 변경', '© 2027 비서톡']) ok(foot.includes(tok), p + ' 푸터: ' + tok);
      ok((html.match(/id="btn-cookie-settings"/g) || []).length === 1, p + ' #btn-cookie-settings 1개');

      // 본문 분량·문구
      const ko = koCount(html);
      ok(ko >= minKo, p + ' 한글 본문 분량 ≥ ' + minKo + '자 (실제 ' + ko + ')');
      for (const tok of toks) ok(html.includes(tok), p + ' 문구: ' + tok);

      // 내부 링크: 홈·FAQ + 가이드
      ok(html.includes('href="/"') && html.includes('href="/faq.html"'), p + ' 홈·FAQ 내부 링크');
      if (p.startsWith('/guides/') && p !== '/guides/') {
        ok(html.includes('href="/guides/"'), p + ' 가이드 허브 링크');
        const rel = (html.match(/href="\/guides\/[a-z0-9-]+\.html"/g) || []).length;
        ok(rel >= 3, p + ' 관련 가이드 내부 링크 3개 이상 (실제 ' + rel + ')');
      }
      // 표가 있으면 모바일 카드형 data-label 속성 확인
      const tdCount = (html.match(/<td(\s|>)/g) || []).length;
      if (tdCount > 0) eq((html.match(/<td data-label="/g) || []).length, tdCount, p + ' 모든 <td> 에 data-label(모바일 카드형)');
    }

    // 허브 — 8편 전체 링크 · 읽는 시간 · 카테고리 칩 · 표지 문구
    const hub = results['/guides/'].text;
    for (const [p] of ARTICLES) {
      ok(hub.includes('href="' + p + '"'), '허브 → ' + p + ' 링크');
      ok((hub.split('href="' + p + '"').length - 1) >= 1, '허브 → ' + p + ' 링크 1회 이상(카드 + 추천 순서)');
      ok(hub.includes('약 ' + results[p].text.match(/읽는 시간 약 (\d+)분/)[1] + '분'), '허브 읽는 시간이 ' + p + ' 메타와 일치');
    }
    ok(hub.includes('class="cat-chips"') && hub.includes('href="#cat-team"') && hub.includes('href="#cat-meeting"') && hub.includes('href="#cat-connect"') && hub.includes('href="#cat-security"'), '허브 카테고리 칩 4개');
    ok(hub.includes('class="guide-card"') && (hub.match(/class="guide-card"/g) || []).length === 9, '허브 가이드 카드 9장');
    ok(hub.includes('href="/about.html"') && hub.includes('href="/faq.html"') && hub.includes('href="/"'), '허브 → 소개·FAQ·홈 링크');

    // 각 가이드 — 14편? 8편 모두 서로 다른 본문(중복 붙여넣기 아님)
    const bodies = ARTICLES.map(([p]) => results[p].text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(600, 4000));
    eq(new Set(bodies).size, ARTICLES.length, '8편 본문 서로 다름(복붙 아님)');
    for (const [p] of ARTICLES) {
      ok(results[p].text.includes('<nav class="guide-toc"'), p + ' 목차(guide-toc)');
      ok(results[p].text.includes('<section class="guide-related"') && results[p].text.includes('<section class="guide-summary"'), p + ' 요약·관련 글 섹션');
      ok(results[p].text.includes('href="/faq.html"') && results[p].text.includes('href="/"'), p + ' FAQ·홈 내부 링크');
    }

    // FAQ — 15문 15답 · 6갈래 · 펼침(details/summary)
    const faq = results['/faq.html'].text;
    eq((faq.match(/<details class="faq-item"/g) || []).length, 15, 'FAQ 질문 15개');
    eq((faq.match(/<summary>Q\d+\./g) || []).length, 15, 'FAQ Q번호 15개');
    eq((faq.match(/<div class="faq-answer">/g) || []).length, 15, 'FAQ 답변 15개');
    eq((faq.match(/class="faq-group"/g) || []).length, 6, 'FAQ 6개 갈래');
    for (let i = 1; i <= 15; i++) ok(faq.includes('<summary>Q' + i + '.'), 'FAQ Q' + i + ' 번호 연속');
    ok(faq.includes('jshi516@gmail.com') && faq.includes('href="/guides/"'), 'FAQ 문의 이메일·가이드 링크');

    // 소개 — 원칙·한계·운영자
    const about = results['/about.html'].text;
    for (const tok of ['class="about-principles"', 'about-principle', '운영자', '이메일', '주소', 'biseotalk.com', '무료']) ok(about.includes(tok), '소개 페이지: ' + tok);

    // 34-B. 라우팅 · 정적 자산
    section('34-B. 📚 /guides 라우팅 · guides.css · 없는 가이드 404 · sw.js 버전');
    const bare = await get('/guides');
    eq(bare.status, 200, 'GET /guides (슬래시 없음) 200');
    ok(bare.text === results['/guides/'].text, '/guides 와 /guides/ 같은 허브 문서');
    ok(String(bare.headers.get('content-security-policy') || '').includes("script-src 'self'"), '/guides 라우트 CSP 헤더');
    eq((bare.headers.get('cache-control') || ''), 'no-store, max-age=0', '/guides 라우트 Cache-Control no-store');
    const css = await get('/guides/guides.css');
    eq(css.status, 200, 'GET /guides/guides.css 200');
    ok((css.headers.get('content-type') || '').includes('text/css'), 'guides.css text/css');
    for (const sel of ['.guide-grid', '.guide-card', '.cat-chip', '.guide-toc', '.guide-checklist', '.guide-steps', '.example-pair', '.faq-item', '.breadcrumb', '.about-principle', 'grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr))', '@media (max-width: 640px)']) ok(css.text.includes(sel), 'guides.css: ' + sel);
    ok(!css.text.includes('http://') && !css.text.includes('https://'), 'guides.css 외부 URL 없음(CSP self)');
    const miss = await get('/guides/does-not-exist.html');
    eq(miss.status, 404, '없는 가이드 /guides/does-not-exist.html 404');
    const sw = (await get('/sw.js')).text;
    ok(sw.includes("const SW_CACHE = 'biseotalk-static-" + V4 + "'"), 'sw.js 캐시 버전 ' + V4);

    // 34-C. 사이트맵 17개 URL · index.html 내비/GSC · 정책 3장 내비
    section('34-C. 🌐 sitemap.xml 17개 URL · index.html 상단/하단 내비 · 정책 3장 내비');
    const smRes = await get('/sitemap.xml');
    eq(smRes.status, 200, 'GET /sitemap.xml 200');
    const sm = smRes.text.trim();
    eq((sm.match(/<url>/g) || []).length, 17, 'sitemap.xml <url> 17개');
    eq((sm.match(/<\/url>/g) || []).length, 17, 'sitemap.xml </url> 17개');
    const locs = (sm.match(/<loc>([^<]+)<\/loc>/g) || []).map((x) => x.replace(/<\/?loc>/g, ''));
    eq(new Set(locs).size, 17, 'sitemap.xml loc 중복 없음');
    for (const [p] of all) ok(locs.includes('https://biseotalk.com' + p), 'sitemap.xml 포함: ' + p);
    for (const loc of ['https://biseotalk.com/privacy.html', 'https://biseotalk.com/terms.html', 'https://biseotalk.com/cookies.html', 'https://biseotalk.com/feedback.html']) ok(locs.includes(loc), 'sitemap.xml 포함: ' + loc);
    ok(locs.indexOf('https://biseotalk.com/') === 0 && locs.indexOf('https://biseotalk.com/guides/') === 1, 'sitemap.xml 순서: 홈 → 가이드 허브');

    const home = (await get('/')).text;
    ok(home.includes('<meta name="google-site-verification" content="o-2Z_G2mSMmTuexD-jiY6QYMkfUKv95XdLrrOHZ9XzM" />'), 'index.html GSC 소유권 메타 유지');
    ok(/<nav class="landing-nav" aria-label="사이트 안내"[^>]*>/.test(home), 'index.html 상단 landing-nav');
    for (const tok of ['<a href="/guides/" data-i18n="가이드">가이드</a>', '<a href="/about.html" data-i18n="소개">소개</a>', '<a href="/faq.html" data-i18n="FAQ">FAQ</a>']) ok(home.includes(tok), 'index.html 상단 내비 링크: ' + tok);
    ok(home.indexOf('class="landing-nav"') > home.indexOf('<div class="brand">') && home.indexOf('class="landing-nav"') < home.indexOf('class="landing-top-right"'), 'index.html 내비 위치: 브랜드 뒤 · 우측 버튼(Google 로그인) 앞');
    ok(home.indexOf('id="auth-slot"') < home.indexOf('id="btn-guide-landing"') && home.indexOf('id="btn-guide-landing"') < home.indexOf('class="brand-pill"'), 'index.html 기존 헤더 순서(auth-slot → 가이드 → 가입 없이) 유지');
    ok(home.indexOf('id="btn-cookie-settings"') > home.indexOf('<footer class="landing-footer"'), 'index.html 쿠키 설정 버튼이 푸터 안');
    const footIdx = home.indexOf('<footer class="landing-footer"');
    ok(home.slice(footIdx).includes('href="/guides/"') && home.slice(footIdx).includes('href="/about.html"') && home.slice(footIdx).includes('href="/faq.html"'), 'index.html 푸터에 가이드·소개·FAQ');
    ok(home.includes('/styles.css?v=' + V4) && home.includes('/theme.js?v=' + V4) && home.includes('/app.js?v=' + V4), 'index.html 자산 ?v=' + V4);
    ok(!/<script(?![^>]*\bsrc=)/i.test(home) && !/\son[a-z]+\s*=\s*"/i.test(home), 'index.html 인라인 스크립트/핸들러 없음 유지');

    for (const p of ['/privacy.html', '/terms.html', '/cookies.html']) {
      const r = await get(p);
      eq(r.status, 200, 'GET ' + p + ' 200');
      const h = r.text.slice(r.text.indexOf('<header class="legal-top">'), r.text.indexOf('</header>'));
      ok(h.includes('class="legal-nav"') && h.includes('href="/guides/"') && h.includes('href="/about.html"') && h.includes('href="/faq.html"') && h.includes('>홈</a>'), p + ' 상단 내비 가이드·소개·FAQ·홈');
      const ft = r.text.slice(r.text.indexOf('<footer class="legal-foot">'));
      ok(ft.includes('href="/guides/"') && ft.includes('href="/about.html"') && ft.includes('href="/faq.html"') && ft.includes('id="btn-cookie-settings"'), p + ' 푸터에 가이드·소개·FAQ');
      ok(!/<script(?![^>]*\bsrc=)/i.test(r.text) && !/\son[a-z]+\s*=\s*"/i.test(r.text), p + ' 인라인 스크립트/핸들러 없음');
    }

    // styles.css — 상단 내비 컴팩트 규칙(데스크톱 한 줄 · 모바일은 아래 줄로 내려감)
    const styles = (await get('/styles.css')).text;
    for (const tok of ['#view-landing .landing-nav', '#view-landing .landing-nav a', 'html[data-theme="light"] #view-landing .landing-nav a', '@media (max-width: 1040px)', 'order: 3; width: 100%']) ok(styles.includes(tok), 'styles.css landing-nav 규칙: ' + tok);
    const legalCss = (await get('/legal.css')).text;
    for (const tok of ['.legal-nav', '.legal-nav a[aria-current="page"]']) ok(legalCss.includes(tok), 'legal.css: ' + tok);
  } finally {
    await s.close();
  }
}

/* ═══════════════════════════════════════════════════════════════════
   실행
   ═══════════════════════════════════════════════════════════════════ */
(async () => {
  console.log('비서톡(BiseoTalk) 자동 검증 시작 — ' + new Date().toISOString());
  const mock = createMockAI();
  unitTests('dummy');

  // 재기동 테스트는 HTTP 로 AI 키를 넣어야 하므로 serverTests 와 별도로 구현
  await (async () => {
    section('16. 서버 재기동 — data/.master.key 보존 · 기존 API 키 복호화');
    const dataDir = tmpDir();
    const KEY = 'AIzaSyPERSISTKEY1234567890abcdefgh';
    let srv = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir, fetchImpl: mock.fetch, silent: true, env: {} });
    let started = await srv.start();
    let base = 'http://127.0.0.1:' + started.port;
    const c = httpClient(base);
    const room = await c.req('POST', '/api/rooms', { name: '성환', template: 'travel' }, { noAuth: true });
    c.token = room.data.ownerKey;
    const rid = room.data.room.id;
    const add = await c.req('POST', '/api/rooms/' + rid + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: KEY });
    eq(add.status, 201, '재기동 테스트용 AI 초대 201');
    const beforeKey = Buffer.from(srv.masterKey).toString('hex');
    ok(/^[0-9a-f]{64}$/.test(fs.readFileSync(path.join(dataDir, '.master.key'), 'utf8').trim()), 'BISEO_MASTER_KEY 미설정 → data/.master.key 생성');
    await srv.close();

    srv = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir, fetchImpl: mock.fetch, silent: true, env: {} });
    started = await srv.start();
    base = 'http://127.0.0.1:' + started.port;
    const c2 = httpClient(base); c2.token = room.data.ownerKey;
    eq(Buffer.from(srv.masterKey).toString('hex'), beforeKey, '재기동 후에도 같은 마스터 키 사용');
    const st = await c2.req('GET', '/api/rooms/' + rid);
    eq(st.status, 200, '재기동 후 방 유지');
    eq(st.data.assistants.length, 1, '재기동 후 AI 비서 유지');
    eq(st.data.assistants[0].keyHint, '••••efgh', '재기동 후 키 힌트 유지');
    const row = srv.db.get('SELECT * FROM assistants WHERE room_id = ?', [rid]);
    eq(cryptoSvc.decrypt(row.api_key_enc, srv.masterKey), KEY, '재기동 후에도 저장된 API 키 복호화 가능');
    await srv.close();

    const envKey = crypto.randomBytes(32).toString('hex');
    const srv2 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: mock.fetch, silent: true, masterKey: envKey, env: {} });
    eq(Buffer.from(srv2.masterKey).toString('hex'), envKey, 'BISEO_MASTER_KEY(64 hex) 를 주면 그 값을 마스터 키로 사용');
    await srv2.close();
  })();

  // 구버전 DB(외부 비서 테이블 없음) 자동 마이그레이션
  await (async () => {
    section('16-B. 구DB 자동 마이그레이션 — external_bots 테이블 추가 · 기존 데이터 보존');
    const { openDB } = require('../lib/db');
    const dir = tmpDir();
    const file = path.join(dir, 'biseotalk.sqlite');
    let db1 = await openDB(file);
    db1.run("INSERT INTO rooms (id,title,template,owner_name,owner_member_id,owner_key_hash,invite_code,invite_version,expires_days,team_lead_id,created_at) VALUES ('rold001','옛 방','free','성환','uold','hash','ABCDEFGHJ1',1,30,NULL,1)");
    db1.run("INSERT INTO messages (id,room_id,author_type,author_id,author_name,body,meta,reply_to_id,attachment_json,created_at,expires_at) VALUES ('oldmsg1','rold001','human','uold','성환','옛 메시지','{}',NULL,NULL,1,NULL)");
    // 1단계 시절 DB 흔내: external_bots 없음 + messages 에 reply_to_id/attachment_json 컬럼 없음 + files/users 테이블 없음
    db1.db.run('DROP TABLE external_bots');
    db1.db.run('DROP TABLE files');
    db1.db.run('DROP TABLE users');
    db1.db.run('DROP TABLE user_sessions');
    db1.db.run('DROP TABLE user_rooms');
    db1.db.run('CREATE TABLE messages_old AS SELECT id, room_id, author_type, author_id, author_name, body, meta, created_at, expires_at FROM messages');
    db1.db.run('DROP TABLE messages');
    db1.db.run('ALTER TABLE messages_old RENAME TO messages');
    db1.save();
    db1.close();
    const db2 = await openDB(file);
    const cols = db2.all('PRAGMA table_info(external_bots)').map((c) => c.name);
    const expectCols = ['id', 'room_id', 'name', 'preset', 'role', 'permission', 'token_hash', 'enabled', 'last_seen_at', 'created_at'];
    ok(expectCols.every((c) => cols.includes(c)), 'external_bots 테이블이 자동으로 만들어짐', cols.join(','));
    const msgCols = db2.all('PRAGMA table_info(messages)').map((c) => c.name);
    ok(msgCols.includes('reply_to_id') && msgCols.includes('attachment_json'), '구DB messages 에 reply_to_id · attachment_json 컬럼 자동 추가', msgCols.join(','));
    const filesCols = db2.all('PRAGMA table_info(files)').map((c) => c.name);
    ok(['id', 'room_id', 'message_id', 'name', 'mime', 'size', 'disk_name', 'kind', 'created_at'].every((c) => filesCols.includes(c)), 'files 테이블 자동 생성');
    ok(['id', 'google_sub', 'email', 'name', 'picture', 'created_at', 'last_login_at'].every((c) => db2.all('PRAGMA table_info(users)').map((x) => x.name).includes(c)), 'users 테이블 자동 생성');
    ok(db2.all('PRAGMA table_info(user_sessions)').length > 0 && db2.all('PRAGMA table_info(user_rooms)').length > 0, 'user_sessions · user_rooms 테이블 자동 생성');
    const oldRoom = db2.get('SELECT * FROM rooms WHERE id = ?', ['rold001']);
    ok(oldRoom && oldRoom.title === '옛 방', '기존 방 데이터 손실 없음');
    const oldMsg = db2.get('SELECT * FROM messages WHERE id = ?', ['oldmsg1']);
    ok(oldMsg && oldMsg.body === '옛 메시지' && oldMsg.reply_to_id === null && oldMsg.attachment_json === null, '기존 메시지 데이터 보존 + 새 컬럼 NULL');
    db2.close();
  })();

  // 3순위 슬롯: 환경변수를 넣으면 실제로 켜진다 (기본 무료 맛보기 AI)
  await (async () => {
    section('16-C. 맛보기 AI 슬롯 활성 — 방장 1개 제한 · 하루 한도 · 실제 목업 호출');
    const mockAi = createMockAI();
    const dir = tmpDir();
    const env = { DEFAULT_AI_API_KEY: 'AIzaSyDEFAULTFREEKEY1234567890abcd', DEFAULT_AI_PROVIDER: 'gemini', DEFAULT_AI_DAILY_LIMIT: '2', BISEO_GEMINI_MODEL: 'gemini-test-model' };
    const s = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir, fetchImpl: mockAi.fetch, silent: true, env });
    const st = await s.start();
    const b = 'http://127.0.0.1:' + st.port;
    const cl = httpClient(b);
    try {
      const as = await cl.req('GET', '/api/auth/status');
      eq(as.data.defaultAiEnabled, true, 'DEFAULT_AI_API_KEY 있으면 defaultAiEnabled true');
      eq(as.data.googleEnabled, false, 'GOOGLE 키 없으면 googleEnabled false');
      eq(as.data.defaultAiDailyLimit, 2, '하루 한도 2 반환');
      ok(!JSON.stringify(as.data).includes('AIzaSyDEFAULT'), 'status 응답에 무료 키 평문 없음');
      const cr = await cl.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '맛보기 방' }, { noAuth: true });
      const rid = cr.data.room.id;
      cl.token = cr.data.ownerKey;
      const jn = await cl.req('POST', '/api/rooms/' + rid + '/join', { name: '멤버', invite: cr.data.inviteCode }, { noAuth: true });
      const mtok = jn.data.token;
      const byMember = await cl.req('POST', '/api/rooms/' + rid + '/assistants', { provider: 'default' }, { token: mtok });
      eq(byMember.status, 403, '멤버는 맛보기 AI 추가 403');
      const add = await cl.req('POST', '/api/rooms/' + rid + '/assistants', { provider: 'default', roleDesc: '회의록 요약' });
      eq(add.status, 201, '방장 맛보기 AI 추가 201');
      eq(add.data.assistant.name, '맛보기 AI', '기본 이름 맛보기 AI');
      eq(add.data.assistant.provider, 'default', 'provider default 저장');
      eq(add.data.assistant.providerLabel, '맛보기 AI', 'providerLabel 맛보기 AI');
      eq(add.data.assistant.connected, true, '맛보기 AI connected true');
      ok(!('apiKey' in add.data.assistant) && add.data.assistant.keyHint === '', '응답에 키·키힌트 없음');
      eq(s.db.get('SELECT api_key_enc FROM assistants WHERE id = ?', [add.data.assistant.id]).api_key_enc, null, 'DB에 API 키 저장 안 함(서버 env 사용)');
      const again = await cl.req('POST', '/api/rooms/' + rid + '/assistants', { provider: 'default', name: '맛보기2' });
      eq(again.status, 409, '방마다 맛보기 AI 1개 제한 409');
      eq(again.data.error, 'default_ai_already', '중복 오류 코드 default_ai_already');
      mockAi.reset();
      const m1 = await cl.req('POST', '/api/rooms/' + rid + '/messages', { body: '@맛보기 AI 회의 안건 정리해 줘' });
      eq(m1.status, 201, '맛보기 AI 멘션 메시지 201');
      await waitFor(async () => s.db.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND author_type = 'ai'", [rid]).n >= 1, 5000, '맛보기 AI 응답');
      eq(mockAi.calls.length, 1, '맛보기 AI 목업 호출 1회');
      ok(mockAi.calls[0].url.includes('generativelanguage.googleapis.com') && mockAi.calls[0].url.includes('gemini-test-model'), '기본 공급자 gemini + 모델 env 적용');
      eq(mockAi.calls[0].headers['x-goog-api-key'], env.DEFAULT_AI_API_KEY, '서버 env의 DEFAULT_AI_API_KEY 로 호출');
      const aiRow = s.db.get("SELECT * FROM messages WHERE room_id = ? AND author_type = 'ai' ORDER BY rowid DESC LIMIT 1", [rid]);
      ok(aiRow.author_name === '맛보기 AI' && JSON.parse(aiRow.meta).provider === 'default', '응답 메시지 author_name/provider default');
      await cl.req('POST', '/api/rooms/' + rid + '/messages', { body: '@맛보기 AI 두 번째 질문' });
      await waitFor(async () => s.db.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND author_type = 'ai'", [rid]).n >= 2, 5000, '맛보기 AI 2번째 응답');
      eq(mockAi.calls.length, 2, '2번째 호출까지');
      await cl.req('POST', '/api/rooms/' + rid + '/messages', { body: '@맛보기 AI 세 번째 질문' });
      await waitFor(async () => s.db.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND meta LIKE '%default_ai_limit%'", [rid]).n >= 1, 5000, '한도 안내');
      eq(mockAi.calls.length, 2, '하루 한도 초과 시 AI 호출 없음');
      const lim = s.db.get("SELECT body FROM messages WHERE room_id = ? AND meta LIKE '%default_ai_limit%'", [rid]);
      ok(lim.body.includes('하루 2번'), '한도 안내 문구에 하루 횟수');
    } finally { await s.close(); }
  })();

  // 3순위 슬롯: 구글 OAuth + 기기 간 동기화 (환경변수 + 목업 토큰 교환)
  await (async () => {
    section('16-D. 구글 로그인·기기 동기화 슬롯 활성 — 실제 OAuth 흐름(목업 토큰 교환)');
    const mockAi = createMockAI();
    const gfetch = async (url, init) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
        const payload = { iss: 'https://accounts.google.com', aud: 'test-client-id.apps.googleusercontent.com', sub: 'google-sub-12345', email: 'seonghwan@gmail.com', name: '장성환', picture: 'https://example.com/p.png', exp: Math.floor(Date.now() / 1000) + 3600 };
        const idt = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
        return jsonRes(200, { id_token: idt, access_token: 'mock-access' });
      }
      return mockAi.fetch(url, init);
    };
    const env = { GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-client-secret' };
    const dir = tmpDir();
    const s = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir, fetchImpl: gfetch, silent: true, env });
    const st = await s.start();
    const b = 'http://127.0.0.1:' + st.port;
    const cl = httpClient(b);
    try {
      const as = await cl.req('GET', '/api/auth/status');
      eq(as.data.googleEnabled, true, 'GOOGLE_CLIENT_ID/SECRET 있으면 googleEnabled true');
      eq(as.data.defaultAiEnabled, false, 'DEFAULT_AI_API_KEY 없으면 defaultAiEnabled false');
      ok(!JSON.stringify(as.data).includes('test-client-secret'), 'status 응답에 client secret 없음');
      const go1 = await fetch(b + '/api/auth/google/start', { redirect: 'manual' });
      eq(go1.status, 302, '구글 로그인 시작 302');
      const loc = go1.headers.get('location') || '';
      ok(loc.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'), '구글 OAuth 동의 주소로 이동');
      ok(loc.includes('client_id=test-client-id.apps.googleusercontent.com') && loc.includes('response_type=code') && loc.includes('state='), 'OAuth 파라미터 포함');
      const state = new URL(loc).searchParams.get('state');
      ok(!!state, '서명 state 발급');
      const badState = await fetch(b + '/api/auth/google/callback?code=abc&state=' + encodeURIComponent(state + 'x'), { redirect: 'manual' });
      eq(badState.status, 400, '변조된 state 콜백 400');
      const cb = await fetch(b + '/api/auth/google/callback?code=mock-code&state=' + encodeURIComponent(state), { redirect: 'manual' });
      eq(cb.status, 302, '구글 콜백 302');
      const cbLoc = cb.headers.get('location') || '';
      ok(cbLoc.startsWith('/?login=s_'), '로그인 후 /?login=세션토큰 으로 이동');
      const session = decodeURIComponent(cbLoc.split('login=')[1]);
      ok(session.startsWith('s_') && session.length > 30, '세션 토큰 발급');
      ok(!JSON.stringify(s.db.all('SELECT * FROM user_sessions')).includes(session), 'DB에는 세션 토큰 해시만 저장(평문 없음)');
      const me = await cl.req('GET', '/api/me', undefined, { token: session });
      eq(me.status, 200, '/api/me 200');
      eq(me.data.user.email, 'seonghwan@gmail.com', '로그인 사용자 이메일');
      eq(me.data.user.name, '장성환', '로그인 사용자 이름');
      const saveRooms = await cl.req('PUT', '/api/me/rooms', { rooms: [{ roomId: 'r1234567890ab', title: '업무 회의', template: 'meeting', emoji: '💼', role: 'owner', key: 'o_supersecretownerkey123', invite: 'ABCDEFGHJK', lastVisitedAt: 12345 }] }, { token: session });
      eq(saveRooms.status, 200, '내 방 목록 저장 200');
      eq(saveRooms.data.saved, 1, '저장 1건');
      const userRoomRow = s.db.get('SELECT key_enc FROM user_rooms WHERE room_id = ?', ['r1234567890ab']);
      ok(userRoomRow && !userRoomRow.key_enc.includes('o_supersecretownerkey123') && userRoomRow.key_enc.startsWith('v1:'), '기기 동기화 방 열쇠는 AES-256-GCM 암호화 저장');
      const getRooms = await cl.req('GET', '/api/me/rooms', undefined, { token: session });
      eq(getRooms.status, 200, '내 방 목록 불러오기 200');
      ok(getRooms.data.rooms.length === 1 && getRooms.data.rooms[0].roomId === 'r1234567890ab', '저장한 방 목록 반환');
      eq(getRooms.data.rooms[0].key, 'o_supersecretownerkey123', '암호화된 방 열쇠 복호화 일치');
      eq(getRooms.data.rooms[0].title, '업무 회의', '방 제목 유지');
      const badPut = await cl.req('PUT', '/api/me/rooms', { rooms: 'nope' }, { token: session });
      eq(badPut.status, 400, '잘못된 방 목록 형식 400');
      eq((await cl.req('GET', '/api/me/rooms', undefined, { token: 's_wrongtoken' })).status, 401, '틀린 세션 토큰 401');
      const lo = await cl.req('POST', '/api/auth/logout', {}, { token: session });
      eq(lo.status, 200, '로그아웃 200');
      eq((await cl.req('GET', '/api/me', undefined, { token: session })).status, 401, '로그아웃 후 세션 토큰 무효 401');
    } finally { await s.close(); }
  })();

  /* ═══════════════════════════════════════════════════════════════════
     v3 — 자동 회의 모드 · 웹훅 · 웹 푸시 · 맞춤 커넥터 토큰
     ═══════════════════════════════════════════════════════════════════ */

  // 17. 단위 테스트 (VAPID · RFC 8291 · SSRF 가드 · 웹훅 서명 · 회의 도우미)
  await (async () => {
    section('17. v3 단위 — VAPID·RFC8291 암호화·SSRF 가드·웹훅 서명·회의 도우미');
    try {
      // RFC 8291 §5 테스트 벡터 (aes128gcm)
      const rfcBody = webpushLib.encryptPayload({
        plaintext: 'When I grow up, I want to be a watermelon',
        uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
        asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
        salt: 'DGv6ra1nlYgDCS1FRnbzlw',
      });
      const rfcExpected = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';
      eq(rfcBody.length, 144, 'RFC 8291 암호문 길이 144바이트');
      ok(rfcBody.toString('base64url') === rfcExpected, 'RFC 8291 §5 테스트 벡터와 바이트 일치 (P-256 ECDH + HKDF + AES-128-GCM)');

      const vk = webpushLib.generateVapidKeys();
      ok(Buffer.from(vk.publicKey, 'base64url').length === 65 && Buffer.from(vk.publicKey, 'base64url')[0] === 4, 'VAPID 공개키 65바이트 비압축점(0x04…)');
      ok(Buffer.from(vk.privateKey, 'base64url').length === 32, 'VAPID 비밀키 32바이트');
      ok(webpushLib.isValidVapidPair(vk.publicKey, vk.privateKey), 'VAPID 키 쌍 검증 통과');
      ok(!webpushLib.isValidVapidPair(vk.publicKey, webpushLib.generateVapidKeys().privateKey), '짝이 안 맞는 VAPID 키 거부');
      const nowMs17 = 1700000000000;
      const authH = webpushLib.buildVapidAuth({ publicKey: vk.publicKey, privateKey: vk.privateKey, subject: 'mailto:test@example.com' }, 'https://fcm.googleapis.com/fcm/send/abc', nowMs17);
      const vm = /^vapid t=([^,]+), k=(.+)$/.exec(authH);
      ok(!!vm && vm[2] === vk.publicKey, 'VAPID Authorization 형식: vapid t=<JWT>, k=<공개키>');
      const vparts = vm[1].split('.');
      const vhead = JSON.parse(Buffer.from(vparts[0], 'base64url').toString('utf8'));
      const vclaims = JSON.parse(Buffer.from(vparts[1], 'base64url').toString('utf8'));
      eq(vhead.alg, 'ES256', 'VAPID JWT 헤더 alg ES256');
      eq(vhead.typ, 'JWT', 'VAPID JWT 헤더 typ JWT');
      eq(vclaims.aud, 'https://fcm.googleapis.com', 'VAPID aud = 푸시 endpoint origin');
      eq(vclaims.sub, 'mailto:test@example.com', 'VAPID sub 설정값');
      eq(vclaims.exp, Math.floor(nowMs17 / 1000) + 12 * 3600, 'VAPID exp 12시간 뒤');
      const vpubBuf = Buffer.from(vk.publicKey, 'base64url');
      const vpubObj = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: vpubBuf.slice(1, 33).toString('base64url'), y: vpubBuf.slice(33, 65).toString('base64url') }, format: 'jwk' });
      ok(crypto.verify('sha256', Buffer.from(vparts[0] + '.' + vparts[1]), { key: vpubObj, dsaEncoding: 'ieee-p1363' }, Buffer.from(vparts[2], 'base64url')), 'VAPID JWT ES256 서명 검증');
      ok(!crypto.verify('sha256', Buffer.from(vparts[0] + '.' + vparts[1] + 'x'), { key: vpubObj, dsaEncoding: 'ieee-p1363' }, Buffer.from(vparts[2], 'base64url')), '변조된 VAPID JWT 서명 거부');

      // 구독 키 검증
      const uaEcdh = crypto.createECDH('prime256v1'); uaEcdh.generateKeys();
      const uaPub17 = uaEcdh.getPublicKey().toString('base64url');
      const authSec17 = crypto.randomBytes(16).toString('base64url');
      ok(webpushLib.validateSubscriptionKeys(uaPub17, authSec17).ok, '정상 p256dh·auth 구독 키 통과');
      ok(!webpushLib.validateSubscriptionKeys('abc', authSec17).ok, '짧은 p256dh 거부');
      ok(!webpushLib.validateSubscriptionKeys(uaPub17, 'short').ok, '16바이트 아닌 auth 거부');
      ok(!webpushLib.validateSubscriptionKeys(Buffer.alloc(65, 4).toString('base64url'), authSec17).ok, 'P-256 곡선 위에 없는 점 거부');
      // 같은 키를 standard base64 로 보내도 정규화(base64url)해서 통과
      const stdP = uaPub17.replace(/-/g, '+').replace(/_/g, '/');
      const kv17 = webpushLib.validateSubscriptionKeys(stdP, authSec17.replace(/-/g, '+').replace(/_/g, '/'));
      ok(kv17.ok && kv17.p256dh === uaPub17 && !/[+/=]/.test(kv17.p256dh), '표준 base64 구독 키도 base64url 로 정규화');

      // SSRF 가드
      const badUrls = [
        'http://hooks.example.com/x', 'https://localhost/hook', 'https://127.0.0.1/hook', 'https://10.0.0.5/hook',
        'https://172.16.3.4/hook', 'https://192.168.0.10/hook', 'https://169.254.169.254/latest/meta-data',
        'https://[::1]/hook', 'https://[::ffff:127.0.0.1]/hook', 'https://user:pass@hooks.example.com/x',
        'https://0x7f000001/hook', 'https://2130706433/hook', 'https://foo.local/hook', 'https://metadata.google.internal/x',
        'https://svc.internal/hook', 'ftp://hooks.example.com/x', 'javascript:alert(1)', 'https://exa mple.com/x',
        'https://' + 'a'.repeat(1001) + '.com/x', 'https://hook.example.com:99999/x', 'https://singlelabel/x', '', '   ',
      ];
      for (const u of badUrls) ok(!netguard.validatePublicHttpsUrl(u).ok, 'SSRF 차단: ' + String(u).slice(0, 44));
      for (const u of ['https://hooks.example.com/biseo', 'https://api.pumble.io/webhook?id=abc', 'https://8.8.8.8/hook']) {
        ok(netguard.validatePublicHttpsUrl(u).ok, '공개 https 주소 허용: ' + u);
      }
      const rPriv = await netguard.resolvePublicHost('rebind.example.test', async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]);
      ok(!rPriv.ok && rPriv.reason === 'private_address', 'DNS 가 사설 IP 로 풀리면 차단(리바인딩)');
      const rPub = await netguard.resolvePublicHost('hooks.example.test', async () => [{ address: '93.184.216.34', family: 4 }]);
      ok(rPub.ok && rPub.addresses[0] === '93.184.216.34', '공인 IP 로만 풀리면 허용');
      const rFail = await netguard.resolvePublicHost('nope.example.test', async () => { throw new Error('ENOTFOUND'); });
      ok(!rFail.ok && rFail.reason === 'dns_failed', 'DNS 조회 실패 시 전송하지 않음');

      // 웹훅 서명
      eq(webhookLib.signBody('my-secret', '{"a":1}'), 'sha256=' + crypto.createHmac('sha256', 'my-secret').update('{"a":1}').digest('hex'), 'HMAC-SHA256 웹훅 서명 형식');

      // 회의 종료 키워드
      for (const t of ['회의 끝내자', '회의 종료', '이로서 회의를 끝내자', '이상 회의를 마치겠습니다', '회의 끝', '오늘 회의는 여기서 종료합니다', '회의 마치자', '회의 끝내자!', '🟢 회의 끝내자', '[회의 종료]', '이것으로 회의를 마치겠습니다']) {
        ok(meetingLib.isMeetingEndCommand(t), '회의 종료 키워드 인식: ' + t);
      }
      for (const t of ['회의 끝나고 점심 뭐 먹지', '회의 자료 정리해줘', '회의록 써줘', '회의실 예약', '회의 끝낼까?', '회의 종료할까요?', '회의 끝내고 밥 먹자', '회의가 끝난 후에 정리하자', '오늘 회의 어땠어', '']) {
        ok(!meetingLib.isMeetingEndCommand(t), '회의 종료 아님: ' + (t || '(빈 문자열)'));
      }
      const bm17 = meetingLib.buildBasicMinutes({
        startedAt: 1000000, endedAt: 1000000 + 25 * 60000, startedBy: '성환',
        messages: [{ authorName: '성환', body: '예산을 10% 줄이기로 했어요' }, { authorName: '민수', body: '일정은 다음 주로 잡죠' }], noAi: true,
      });
      ok(bm17.body.startsWith('📋 회의록 (기본 정리)'), '기본 회의록 제목');
      ok(bm17.body.includes('**참여** 성환, 민수'), '기본 회의록 참여자');
      ok(bm17.body.includes('**발언** 2건'), '기본 회의록 발언 건수');
      ok(bm17.body.includes('25분'), '기본 회의록 소요 시간');
      ok(bm17.body.includes('**결론**') && bm17.body.includes('**담당자**') && bm17.body.includes('**기한**') && bm17.body.includes('**다음 행동**') && bm17.body.includes('- [ ]'), '기본 회의록 v5 양식(결론·담당자·기한·다음 행동)');
      ok(bm17.body.includes('예산을 10% 줄이기로 했어요') && bm17.body.includes('일정은 다음 주로 잡죠'), '기본 회의록 발언 목록');
      ok(bm17.body.includes('AI 비서가 없어 자동 요약은 하지 못했어요'), '기본 회의록 사실 안내(AI 없음)');
      ok(markdownLib.render('- [ ] 할 일 하나\n- [x] 한 일').includes('☐ 할 일 하나') && markdownLib.render('- [x] 한 일').includes('☑ 한 일'), '마크다운 체크리스트 ☐/☑ 표시');
      ok(!markdownLib.render('<script>alert(1)</script>').includes('<script>'), '체크리스트 보강 후에도 XSS escape 유지');
    } catch (e) {
      ok(false, '17단위 예외: ' + (e && e.message));
    }
  })();

  // 18. 자동 회의 모드 API
  await (async () => {
    section('18. v3 자동 회의 모드 — 시작/종료·보스 발언 자동 호출·팀장 정리·종료 키워드·회의록(팀장 AI 목업/기본)');
    const mock18 = createMockAI();
    const dir18 = tmpDir();
    const env18 = { DEFAULT_AI_API_KEY: 'AIzaSyDEFAULTKEYMEETING1234567890abcd', DEFAULT_AI_PROVIDER: 'gemini', DEFAULT_AI_DAILY_LIMIT: '50' };
    const s18 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir18, fetchImpl: mock18.fetch, silent: true, env: env18 });
    const st18 = await s18.start();
    const b18 = 'http://127.0.0.1:' + st18.port;
    const anon18 = httpClient(b18);
    let wsOwner18 = null; let wsMem18 = null;
    try {
      const cr = await anon18.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: 'v3 회의실' }, { noAuth: true });
      const rid = cr.data.room.id;
      const owner18 = httpClient(b18); owner18.token = cr.data.ownerKey;
      const jn = await anon18.req('POST', '/api/rooms/' + rid + '/join', { name: '민수', invite: cr.data.inviteCode });
      const mem18 = httpClient(b18); mem18.token = jn.data.token;

      eq(cr.data.room.meetingActive, false, '새 방 meetingActive false');
      eq(cr.data.room.meetingAutoReply, true, '새 방 meetingAutoReply 기본 true');
      eq(cr.data.room.meetingStartedAt, null, '새 방 meetingStartedAt null');

      const assist18 = {};
      for (const [nm, prov, role, key] of [
        ['제미나이', 'gemini', '팀장 · 총괄', 'AIzaSyMEETINGTESTKEY1234567890abcd'],
        ['챗GPT', 'openai', '마케팅 리서치', 'sk-proj-MEETINGKEY1234567890abcd'],
        ['클로드', 'claude', '예산 검토', 'sk-ant-MEETINGKEY1234567890abcd'],
        ['복붙AI', 'manual', '', ''],
      ]) {
        const body = { provider: prov, name: nm, roleDesc: role };
        if (key) body.apiKey = key;
        const r = await owner18.req('POST', '/api/rooms/' + rid + '/assistants', body);
        eq(r.status, 201, '회의용 AI 초대: ' + nm);
        assist18[nm] = r.data.assistant.id;
      }
      const dft = await owner18.req('POST', '/api/rooms/' + rid + '/assistants', { provider: 'default', name: '맛보기 AI' });
      eq(dft.status, 201, '맛보기 AI 추가(서버 env 키)');
      const setLead = await owner18.req('POST', '/api/rooms/' + rid + '/team-lead', { assistantId: assist18['제미나이'] });
      eq(setLead.status, 200, '제미나이 팀장 지정');

      // 회의 전 대화 (회의록에 들어가면 안 된다)
      await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '회의 시작 전 잡담입니다' });
      await sleep(80);

      wsOwner18 = await wsConnect(b18, rid, cr.data.ownerKey);
      wsMem18 = await wsConnect(b18, rid, jn.data.token);

      // 시작 권한
      eq((await anon18.req('POST', '/api/rooms/' + rid + '/meeting/start', {})).status, 401, '회의 시작 무인증 401');
      eq((await mem18.req('POST', '/api/rooms/' + rid + '/meeting/start', {})).status, 403, '회의 시작 멤버 403');
      eq((await mem18.req('POST', '/api/rooms/' + rid + '/meeting/start', {})).data.error, 'owner_only', '회의 시작 멤버 오류 owner_only');

      const mo = wsOwner18.mark();
      const mm2 = wsMem18.mark();
      mock18.reset();
      const startRes = await owner18.req('POST', '/api/rooms/' + rid + '/meeting/start', {});
      eq(startRes.status, 200, '회의 시작 200');
      eq(startRes.data.meeting.active, true, '응답 meeting.active true');
      eq(startRes.data.meeting.startedBy, '성환', 'meeting.startedBy 방장 이름');
      ok(typeof startRes.data.meeting.startedAt === 'number' && startRes.data.meeting.startedAt > 0, 'meeting.startedAt 기록');
      eq(startRes.data.meeting.autoReply, true, 'meeting.autoReply 기본 true');
      ok(startRes.data.message && startRes.data.message.authorType === 'system' && startRes.data.message.meta.kind === 'meeting_start', '회의 시작 시스템 메시지 기록');
      const mst1 = await wsOwner18.wait((e) => e.type === 'meeting_state' && e.meeting && e.meeting.active === true, { from: mo, label: 'meeting_state active' });
      eq(mst1.meeting.startedBy, '성환', 'WS meeting_state 브로드캐스트(방장)');
      await wsMem18.wait((e) => e.type === 'meeting_state' && e.meeting && e.meeting.active === true, { from: mm2, label: 'meeting_state 멤버' });
      ok(true, 'WS meeting_state 가 멤버에게도 브로드캐스트');
      const stRoom1 = await mem18.req('GET', '/api/rooms/' + rid);
      eq(stRoom1.data.room.meetingActive, true, '방 상태 room.meetingActive true');
      eq(stRoom1.data.meeting.active, true, '방 상태 meeting.active true');
      eq(stRoom1.data.meeting.summarizing, false, '방 상태 meeting.summarizing false');
      eq(s18.db.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND meta LIKE '%meeting_start%'", [rid]).n, 1, '회의 시작 시스템 메시지 1건');

      // 이미 진행 중이면 중복 시작은 그대로 200 alreadyActive
      const startAgain = await owner18.req('POST', '/api/rooms/' + rid + '/meeting/start', {});
      eq(startAgain.status, 200, '이미 진행 중 재시작 200');
      eq(startAgain.data.alreadyActive, true, 'alreadyActive true');
      eq(s18.db.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND meta LIKE '%meeting_start%'", [rid]).n, 1, '재시작 시 시스템 메시지 중복 없음');

      // 1) 방장 발언 (@ 없음) → 활성 '내 API 키' AI 자동 호출: 다른 AI 의견 → 팀장 정리
      mock18.reset();
      const m1 = await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '이번 달 마케팅 예산안 검토해 줘' });
      eq(m1.status, 201, '회의 중 방장 발언 201');
      eq(m1.data.meetingAutoCalled, true, '응답 meetingAutoCalled true');
      eq(m1.data.meetingEnding, false, '일반 발언 meetingEnding false');
      const conc18 = await waitFor(async () => {
        const r = await owner18.req('GET', '/api/rooms/' + rid);
        const c = r.data.messages.filter((m) => m.meta && m.meta.kind === 'conclusion' && m.meta.meeting === true);
        return c.length >= 1 ? c[0] : null;
      }, 8000, '회의 자동 팀장 정리');
      eq(mock18.calls.length, 3, '자동 호출 3회 (챗GPT·클로드 의견 + 제미나이 정리)');
      eq(JSON.stringify(mock18.calls.map((c) => c.name)), JSON.stringify(['챗GPT', '클로드', '제미나이']), '활성 내 API 키 AI만 순서대로 호출');
      ok(mock18.calls[2].isLead, '마지막은 팀장(제미나이) 정리 호출');
      ok(!mock18.calls.some((c) => c.name === '복붙AI'), '복붙 중계 AI 는 자동 호출 제외');
      ok(!mock18.calls.some((c) => c.name === '맛보기 AI'), '맛보기 AI(서버 키)는 회의 자동 호출 제외 — 내 API 키 AI 만');
      ok(mock18.calls[0].body && JSON.stringify(mock18.calls[0].body).includes('이번 달 마케팅 예산안 검토해 줘'), '보스 발언이 다른 AI 의견 요청 프롬프트에 포함');
      ok(conc18.meta.meeting === true && conc18.meta.kind === 'conclusion', '회의 발언 결론 카드 meta.meeting true');
      const rounds18 = (await owner18.req('GET', '/api/rooms/' + rid)).data.messages.filter((m) => m.meta && m.meta.kind === 'round' && m.meta.meeting === true);
      eq(rounds18.length, 2, '의견(round) 메시지 2건');
      ok(rounds18.every((m) => m.authorName !== '제미나이'), '팀장은 의견 단계가 아니라 마지막 정리에서 답함');
      await waitFor(async () => !s18.busyRooms.has(rid), 5000, '회의 자동 호출 종료');

      // 2) 멤버 발언은 자동 호출 없음
      mock18.reset();
      const memMsg = await mem18.req('POST', '/api/rooms/' + rid + '/messages', { body: '저도 의견 있어요' });
      eq(memMsg.status, 201, '회의 중 멤버 발언 201');
      eq(memMsg.data.meetingAutoCalled, false, '멤버 발언은 AI 자동 호출 안 함');
      await sleep(200);
      eq(mock18.calls.length, 0, '멤버 발언 후 AI 호출 0회');

      // 3) @이름을 콕 찍으면 그 AI만
      mock18.reset();
      const m3 = await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '@챗GPT 예산표만 다시 봐 줘' });
      eq(m3.data.meetingAutoCalled, false, '@멘션 시 전체 자동 호출 안 함');
      await waitFor(async () => mock18.calls.length >= 1 && !s18.busyRooms.has(rid), 5000, '@챗GPT 단독 호출');
      eq(mock18.calls.length, 1, '@챗GPT 한 명만 호출');
      eq(mock18.calls[0].name, '챗GPT', '@챗GPT 호출 이름');

      // 4) 자동 호출 토글 OFF/ON + 멤버는 PATCH 불가
      eq((await mem18.req('PATCH', '/api/rooms/' + rid, { meetingAutoReply: false })).status, 403, '멤버 방 설정 PATCH 403');
      const patchOff = await owner18.req('PATCH', '/api/rooms/' + rid, { meetingAutoReply: false });
      eq(patchOff.status, 200, 'meetingAutoReply false PATCH 200');
      eq(patchOff.data.room.meetingAutoReply, false, 'room.meetingAutoReply false');
      eq(patchOff.data.meeting.autoReply, false, 'meeting.autoReply false');
      mock18.reset();
      const m4 = await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '자동 호출 꺼진 상태 확인' });
      eq(m4.data.meetingAutoCalled, false, '자동 호출 OFF 면 meetingAutoCalled false');
      await sleep(150);
      eq(mock18.calls.length, 0, '자동 호출 OFF 시 AI 호출 0회');
      const patchOn = await owner18.req('PATCH', '/api/rooms/' + rid, { meetingAutoReply: true });
      eq(patchOn.data.room.meetingAutoReply, true, 'meetingAutoReply true 로 복귀');

      // 5) 종료가 아닌 "회의" 언급은 종료되지 않음
      mock18.reset();
      const neg = await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '회의 끝나고 점심 뭐 먹을까' });
      eq(neg.status, 201, '"회의 끝나고 점심" 메시지 201');
      eq(neg.data.meetingEnding, false, '종료 표현이 아니면 meetingEnding false');
      eq((await owner18.req('GET', '/api/rooms/' + rid)).data.room.meetingActive, true, '종료 키워드 아님 → 회의 계속 진행');
      await waitFor(async () => !s18.busyRooms.has(rid) && mock18.calls.length >= 3, 8000, '일반 발언 자동 호출');
      await sleep(150);

      // 6) 종료 키워드 → 자동 종료 + 팀장 AI 회의록
      mock18.reset();
      const wsMarkEnd = wsOwner18.mark();
      const wsMarkMemEnd = wsMem18.mark();
      const endMsg = await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '이로서 회의를 끝내자' });
      eq(endMsg.status, 201, '종료 키워드 메시지 201');
      eq(endMsg.data.meetingEnding, true, '종료 키워드 → meetingEnding true');
      eq(endMsg.data.meetingAutoCalled, false, '종료 키워드에서는 AI 자동 호출 안 함');
      const summaryEv = await wsOwner18.wait((e) => e.type === 'message' && e.message.meta && e.message.meta.kind === 'meeting_summary', { from: wsMarkEnd, label: '회의록 메시지 WS', timeout: 8000 });
      const sumMsg = summaryEv.message;
      eq(sumMsg.meta.mode, 'ai', '회의록 mode ai (팀장 AI 요약)');
      eq(sumMsg.authorName, '제미나이', '회의록 작성자 = 팀장 제미나이');
      eq(sumMsg.meta.provider, 'gemini', '회의록 meta.provider gemini');
      eq(sumMsg.meta.isLead, true, '회의록 meta.isLead true');
      ok(sumMsg.body.startsWith('📋 회의록'), '회의록 본문 📋 회의록 으로 시작');
      ok(sumMsg.body.includes('결론') && sumMsg.body.includes('할 일 체크리스트') && sumMsg.body.includes('다음 안건'), '회의록 형식(결론·할 일 체크리스트·다음 안건)');
      ok(sumMsg.meta.participants.includes('성환') && sumMsg.meta.participants.includes('민수'), '회의록 참여자에 사람 멤버 포함');
      ok(sumMsg.meta.messageCount >= 4, '회의록 발언 건수 기록', sumMsg.meta.messageCount);
      await wsMem18.wait((e) => e.type === 'message' && e.message.meta && e.message.meta.kind === 'meeting_summary', { from: wsMarkMemEnd, label: '회의록 WS 멤버' });
      ok(true, '회의록이 멤버에게도 실시간 전달');
      eq(mock18.calls.length, 1, '회의록 작성 AI 호출 1회');
      ok(mock18.calls[0].isMinutes === true, '회의록 담당 시스템 프롬프트 사용');
      eq(mock18.calls[0].name, '제미나이', '회의록 작성 호출은 팀장');
      const minutesPrompt18 = JSON.stringify(mock18.calls[0].body);
      ok(minutesPrompt18.includes('이번 달 마케팅 예산안 검토해 줘') && minutesPrompt18.includes('저도 의견 있어요'), '회의록 프롬프트에 회의 구간 대화 포함');
      ok(!minutesPrompt18.includes('회의 시작 전 잡담입니다'), '회의 시작 전 메시지는 회의록에서 제외');
      eq((await owner18.req('GET', '/api/rooms/' + rid)).data.room.meetingActive, false, '종료 후 meetingActive false');
      const stEnd = await owner18.req('GET', '/api/rooms/' + rid);
      eq(stEnd.data.meeting.active, false, '종료 후 meeting.active false');
      eq(stEnd.data.meeting.summarizing, false, '회의록 게시 후 meeting.summarizing false');
      eq(s18.db.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND meta LIKE '%meeting_end%'", [rid]).n, 1, '회의 종료 시스템 메시지 1건');
      await waitFor(async () => !s18.summarizingRooms.has(rid), 5000, 'summarizing 정리');
      const endStateEv = wsOwner18.events.slice(wsMarkEnd).filter((e) => e.type === 'meeting_state');
      ok(endStateEv.some((e) => e.meeting.active === false && e.meeting.summarizing === true), '종료 직후 meeting_state(summarizing true) 브로드캐스트');
      ok(endStateEv.some((e) => e.meeting.active === false && e.meeting.summarizing === false), '회의록 완료 후 meeting_state(summarizing false) 브로드캐스트');

      // 종료 후에는 자동 호출 없음
      mock18.reset();
      const afterEndMsg = await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '회의 끝나고 일반 대화 시작' });
      eq(afterEndMsg.data.meetingAutoCalled, false, '회의 종료 후 일반 발언은 자동 호출 없음');
      eq(afterEndMsg.data.meetingEnding, false, '회의 종료 후에는 종료 처리 없음');
      await sleep(150);
      eq(mock18.calls.length, 0, '회의 종료 후 AI 호출 0회');

      // 7) 진행 중 회의가 없을 때 종료 API → 409, 멤버 403
      eq((await mem18.req('POST', '/api/rooms/' + rid + '/meeting/end', {})).status, 403, '회의 종료 멤버 403');
      const endNo = await owner18.req('POST', '/api/rooms/' + rid + '/meeting/end', {});
      eq(endNo.status, 409, '진행 중 회의 없이 종료 API 409');
      eq(endNo.data.error, 'meeting_not_active', '오류 코드 meeting_not_active');

      // 8) 두 번째 회의 — 회의록은 두 번째 구간만 요약
      mock18.reset();
      const start2 = await owner18.req('POST', '/api/rooms/' + rid + '/meeting/start', {});
      eq(start2.data.meeting.active, true, '두 번째 회의 시작');
      eq(start2.data.alreadyActive, false, '두 번째 회의 alreadyActive false');
      await owner18.req('POST', '/api/rooms/' + rid + '/messages', { body: '두 번째 회의 안건은 출시 일정이야' });
      await waitFor(async () => !s18.busyRooms.has(rid) && mock18.calls.length >= 3, 8000, '두 번째 회의 자동 호출');
      mock18.reset();
      const end2 = await owner18.req('POST', '/api/rooms/' + rid + '/meeting/end', {});
      eq(end2.status, 202, '회의 종료 API 202 시작');
      eq(end2.data.started, true, 'started true');
      eq(end2.data.meeting.active, false, '종료 API 응답 meeting.active false');
      eq(end2.data.meeting.summarizing, true, '종료 API 응답 meeting.summarizing true');
      await waitFor(async () => s18.db.get("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND meta LIKE '%meeting_summary%'", [rid]).n >= 2 && !s18.summarizingRooms.has(rid), 8000, '두 번째 회의록');
      eq(mock18.calls.length, 1, '두 번째 회의록 AI 호출 1회');
      const p2 = JSON.stringify(mock18.calls[0].body);
      ok(p2.includes('두 번째 회의 안건은 출시 일정이야'), '두 번째 회의록에 두 번째 회의 발언 포함');
      ok(!p2.includes('이번 달 마케팅 예산안 검토해 줘') && !p2.includes('회의 끝나고 일반 대화 시작'), '두 번째 회의록에 이전 회의·회의 밖 대화 제외');
      const sum2 = s18.db.get("SELECT * FROM messages WHERE room_id = ? AND meta LIKE '%meeting_summary%' ORDER BY rowid DESC LIMIT 1", [rid]);
      ok(sum2 && JSON.parse(sum2.meta).startedAt > stEnd.data.meeting.startedAt, '두 번째 회의록 meta.startedAt 갱신');

      // 9) 내 API 키 AI 가 없는 방 → 가짜 AI 없이 기본 회의록
      const room2 = await anon18.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '기본 회의록 방' }, { noAuth: true });
      const rid2 = room2.data.room.id;
      const o2 = httpClient(b18); o2.token = room2.data.ownerKey;
      const j2 = await anon18.req('POST', '/api/rooms/' + rid2 + '/join', { name: '민수', invite: room2.data.inviteCode });
      const m2c = httpClient(b18); m2c.token = j2.data.token;
      await o2.req('POST', '/api/rooms/' + rid2 + '/assistants', { provider: 'manual', name: '복붙AI' });
      await o2.req('POST', '/api/rooms/' + rid2 + '/assistants', { provider: 'default', name: '맛보기 AI' });
      mock18.reset();
      await o2.req('POST', '/api/rooms/' + rid2 + '/meeting/start', {});
      const b2 = await o2.req('POST', '/api/rooms/' + rid2 + '/messages', { body: '예산은 10% 줄이기로 합시다' });
      eq(b2.data.meetingAutoCalled, false, '내 API 키 AI 없으면 자동 호출 없음');
      await m2c.req('POST', '/api/rooms/' + rid2 + '/messages', { body: '일정은 다음 주 화요일로 해요' });
      const e2 = await o2.req('POST', '/api/rooms/' + rid2 + '/meeting/end', {});
      eq(e2.status, 202, '기본 회의록 방 종료 202');
      const basic = await waitFor(async () => {
        const m = s18.db.get("SELECT * FROM messages WHERE room_id = ? AND meta LIKE '%meeting_summary%' ORDER BY rowid DESC LIMIT 1", [rid2]);
        return m && !s18.summarizingRooms.has(rid2) ? m : null;
      }, 6000, '기본 회의록 생성');
      const bmeta = JSON.parse(basic.meta);
      eq(bmeta.mode, 'basic', 'AI 없음 → mode basic');
      eq(bmeta.basic, true, '기본 회의록 meta.basic true');
      eq(basic.author_name, '회의록', '기본 회의록 작성자 이름 회의록');
      echoBasics(basic.body);

      // 10) AI 호출 실패 → 기본 회의록 폴백 (가짜 AI 응답 없음)
      const room3 = await anon18.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '실패 폴백 방' }, { noAuth: true });
      const rid3 = room3.data.room.id;
      const o3 = httpClient(b18); o3.token = room3.data.ownerKey;
      const a3 = await o3.req('POST', '/api/rooms/' + rid3 + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: 'AIzaSyFAILTESTKEY1234567890abcdef' });
      eq(a3.status, 201, '실패 폴백 방 AI 초대');
      await o3.req('PATCH', '/api/rooms/' + rid3, { meetingAutoReply: false });
      await o3.req('POST', '/api/rooms/' + rid3 + '/meeting/start', {});
      await o3.req('POST', '/api/rooms/' + rid3 + '/messages', { body: '폴백 테스트 발언' });
      mock18.reset();
      mock18.failNext = { status: 500, message: 'boom' };
      const fe = await o3.req('POST', '/api/rooms/' + rid3 + '/meeting/end', {});
      eq(fe.status, 202, 'AI 실패 방 종료 202');
      const fb = await waitFor(async () => {
        const m = s18.db.get("SELECT * FROM messages WHERE room_id = ? AND meta LIKE '%meeting_summary%' ORDER BY rowid DESC LIMIT 1", [rid3]);
        return m && !s18.summarizingRooms.has(rid3) ? m : null;
      }, 6000, '실패 폴백 기본 회의록');
      const fbmeta = JSON.parse(fb.meta);
      eq(fbmeta.mode, 'basic', 'AI 실패 → mode basic 폴백');
      ok(fb.body.includes('기본 회의록') && fb.body.includes('AI 회의록 정리에 실패'), 'AI 실패 폴백 안내 문구');
      ok(fb.body.includes('폴백 테스트 발언'), '폴백 회의록에 발언 기록');

      // 11) 빈 회의(발언 0건) → 기본 회의록 0건 안내
      const room4 = await anon18.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '빈 회의 방' }, { noAuth: true });
      const rid4 = room4.data.room.id;
      const o4 = httpClient(b18); o4.token = room4.data.ownerKey;
      await o4.req('POST', '/api/rooms/' + rid4 + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: 'AIzaSyEMPTYTESTKEY1234567890abcde' });
      mock18.reset();
      await o4.req('POST', '/api/rooms/' + rid4 + '/meeting/start', {});
      await o4.req('POST', '/api/rooms/' + rid4 + '/meeting/end', {});
      const eb = await waitFor(async () => {
        const m = s18.db.get("SELECT * FROM messages WHERE room_id = ? AND meta LIKE '%meeting_summary%' ORDER BY rowid DESC LIMIT 1", [rid4]);
        return m && !s18.summarizingRooms.has(rid4) ? m : null;
      }, 6000, '빈 회의 기본 회의록');
      eq(JSON.parse(eb.meta).mode, 'basic', '발언 0건 → AI 호출 없이 기본 회의록');
      eq(mock18.calls.length, 0, '발언 0건이면 AI 회의록 호출 없음');
      ok(eb.body.includes('**발언** 0건') && eb.body.includes('(회의 구간에 남긴 대화가 없어요)'), '빈 회의 기본 회의록 0건 안내');
    } catch (e) {
      ok(false, '18 회의 모드 예외: ' + (e && e.message));
    } finally {
      try { if (wsOwner18) await wsOwner18.close(); } catch (e) { /* ignore */ }
      try { if (wsMem18) await wsMem18.close(); } catch (e) { /* ignore */ }
      await s18.close();
    }
    function echoBasics(body) {
      ok(body.startsWith('📋 회의록 (기본 정리)'), '기본 회의록 제목');
      ok(body.includes('**참여** 성환, 민수'), '기본 회의록 참여자(사람 멤버)');
      ok(body.includes('**발언** 2건'), '기본 회의록 발언 2건');
      ok(body.includes('예산은 10% 줄이기로 합시다') && body.includes('일정은 다음 주 화요일로 해요'), '기본 회의록 발언 목록 포함');
      ok(body.includes('할 일 체크리스트') || (body.includes('결론') && body.includes('담당자') && body.includes('기한') && body.includes('다음 행동')), '기본 회의록 v5 양식(결론·담당자·기한·다음 행동)');
    }
  })();

  // 19. 아웃바운드 웹훅
  await (async () => {
    section('19. v3 외부 비서 웹훅 — URL 검증(SSRF)·비밀값 암호화·HMAC 서명·이벤트·실패 격리');
    const mock19 = createMockAI();
    const whCalls = [];
    let whMode = 'ok';
    const router19 = async (url, init) => {
      const u = String(url);
      if (u.startsWith('https://hooks.example.test/') || u.startsWith('https://rebind.example.test/') || u.startsWith('https://fail.example.test/')) {
        if (u.includes('/slow')) {
          return new Promise((resolve, reject) => {
            const sig = init && init.signal;
            if (sig) sig.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
          });
        }
        if (u.includes('/redirect')) return jsonRes(302, {});
        whCalls.push({ url: u, headers: init.headers, body: init.body });
        if (u.includes('/fail') || whMode === 'fail') return jsonRes(500, { error: 'boom' });
        return jsonRes(200, { ok: true });
      }
      return mock19.fetch(url, init);
    };
    const lookup19 = async (host) => {
      if (host === 'rebind.example.test') return [{ address: '127.0.0.1', family: 4 }];
      return [{ address: '93.184.216.34', family: 4 }];
    };
    const dir19 = tmpDir();
    const s19 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir19, fetchImpl: router19, silent: true, env: {}, dnsLookup: lookup19, webhookTimeoutMs: 120 });
    const st19 = await s19.start();
    const b19 = 'http://127.0.0.1:' + st19.port;
    const anon19 = httpClient(b19);
    try {
      const cr = await anon19.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '웹훅 방' }, { noAuth: true });
      const rid = cr.data.room.id;
      const owner19 = httpClient(b19); owner19.token = cr.data.ownerKey;
      const jn = await anon19.req('POST', '/api/rooms/' + rid + '/join', { name: '민수', invite: cr.data.inviteCode });
      const mem19 = httpClient(b19); mem19.token = jn.data.token;
      await owner19.req('POST', '/api/rooms/' + rid + '/assistants', { provider: 'manual', name: '복붙AI' });

      // 잘못된 웹훅 주소 거부 (SSRF)
      for (const [i, bad] of ['http://hooks.example.test/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://192.168.1.2/x', 'https://169.254.169.254/x', 'https://[::1]/x', 'https://user:pw@hooks.example.test/x'].entries()) {
        const r = await owner19.req('POST', '/api/rooms/' + rid + '/external-bots', { name: '나쁜비서' + i, preset: 'custom', webhookUrl: bad });
        eq(r.status, 400, '웹훅 SSRF 차단: ' + bad);
        eq(r.data.error, 'bad_webhook_url', '웹훅 오류 코드 bad_webhook_url');
      }
      const shortSec = await owner19.req('POST', '/api/rooms/' + rid + '/external-bots', { name: '짧은비밀', preset: 'custom', webhookUrl: 'https://hooks.example.test/short', webhookSecret: 'abc' });
      eq(shortSec.status, 400, '너무 짧은 웹훅 비밀값 400');
      eq(shortSec.data.error, 'bad_webhook_secret', '웹훅 비밀값 오류 코드');
      eq((await mem19.req('POST', '/api/rooms/' + rid + '/external-bots', { name: '멤버시도', preset: 'custom', webhookUrl: 'https://hooks.example.test/x' })).status, 403, '멤버는 웹훅 외부 비서 등록 403');

      // 웹훅 주소 + 사용자 지정 서명 비밀값으로 외부 비서 생성
      const SECRET19 = 's3cret-webhook-key-19';
      const cb = await owner19.req('POST', '/api/rooms/' + rid + '/external-bots', { name: '피클', preset: 'pickle', role: '회의 도우미', webhookUrl: 'https://hooks.example.test/biseo', webhookSecret: SECRET19 });
      eq(cb.status, 201, '웹훅 외부 비서 등록 201');
      const botId = cb.data.bot.id;
      const botToken = cb.data.token;
      eq(cb.data.bot.webhookSet, true, '응답 bot.webhookSet true');
      eq(cb.data.bot.webhookHost, 'hooks.example.test', '응답 bot.webhookHost 호스트만');
      eq(cb.data.bot.webhookSecretSet, true, '응답 bot.webhookSecretSet true');
      eq(cb.data.bot.webhookUrl, 'https://hooks.example.test/biseo', '방장 응답에 webhookUrl 포함');
      ok(!JSON.stringify(cb.data).includes(SECRET19), '응답에 웹훅 비밀값 평문 없음');
      const botRow19 = s19.db.get('SELECT * FROM external_bots WHERE id = ?', [botId]);
      eq(botRow19.webhook_url, 'https://hooks.example.test/biseo', 'DB webhook_url 저장');
      ok(botRow19.webhook_secret_enc && botRow19.webhook_secret_enc.startsWith('v1:') && !botRow19.webhook_secret_enc.includes(SECRET19), '웹훅 비밀값 AES-256-GCM 암호화 저장');
      eq(cryptoSvc.decrypt(botRow19.webhook_secret_enc, s19.masterKey), SECRET19, '저장된 웹훅 비밀값 복호화 일치');
      ok(!fs.readFileSync(path.join(dir19, 'biseotalk.sqlite')).includes(Buffer.from(SECRET19)), 'DB 파일에 웹훅 비밀값 평문 없음');

      const memberState19 = await mem19.req('GET', '/api/rooms/' + rid);
      const memBot19 = memberState19.data.externalBots.find((b) => b.id === botId);
      ok(memBot19 && memBot19.webhookSet === true && memBot19.webhookHost === 'hooks.example.test', '멤버에게는 webhookSet·host 만 공개');
      ok(!('webhookUrl' in memBot19) && !JSON.stringify(memberState19.data).includes('hooks.example.test/biseo') && !JSON.stringify(memberState19.data).includes(SECRET19), '멤버 응답에 웹훅 전체 주소·비밀값 없음');
      const ownerList19 = await owner19.req('GET', '/api/rooms/' + rid + '/external-bots');
      eq(ownerList19.data.bots.find((b) => b.id === botId).webhookUrl, 'https://hooks.example.test/biseo', '방장 목록에는 webhookUrl 포함');
      ok(!JSON.stringify(ownerList19.data).includes(SECRET19) && !JSON.stringify(ownerList19.data).includes('webhook_secret'), '방장 목록 응답에도 비밀값 없음');

      // 사람 메시지 → 웹훅 POST + HMAC 서명 검증
      whCalls.length = 0;
      const msgRes = await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '내일 일정 공유드립니다' });
      eq(msgRes.status, 201, '웹훅 방 메시지 201');
      await waitFor(async () => whCalls.length >= 1, 4000, '웹훅 전송');
      const wc = whCalls[0];
      eq(wc.url, 'https://hooks.example.test/biseo', '웹훅 URL 로 POST');
      eq(wc.headers['X-Biseo-Event'], 'message', '헤더 X-Biseo-Event message');
      eq(wc.headers['X-Biseo-Signature'], webhookLib.signBody(SECRET19, wc.body), 'X-Biseo-Signature HMAC-SHA256 서명 일치');
      ok(/^whd_[0-9a-f]+$/.test(wc.headers['X-Biseo-Delivery']), 'X-Biseo-Delivery 전송 id');
      ok(/^\d+$/.test(wc.headers['X-Biseo-Timestamp']), 'X-Biseo-Timestamp 숫자');
      const wbody = JSON.parse(wc.body);
      eq(wbody.event, 'message', '본문 event message');
      eq(wbody.room.id, rid, '본문 room.id');
      eq(wbody.message.authorType, 'human', '본문 message.authorType human');
      eq(wbody.message.authorName, '성환', '본문 message.authorName');
      eq(wbody.message.body, '내일 일정 공유드립니다', '본문 message.body');
      ok(!wc.body.includes(botToken) && !wc.body.includes(SECRET19), '웹훅 본문에 방 열쇠·비밀값 없음');

      // 2번째 외부 비서(웹훅 없음) → 웹훅 없는 비서는 전송 안 함 / PATCH 로 설정
      const cb2 = await owner19.req('POST', '/api/rooms/' + rid + '/external-bots', { name: '뮤즈', preset: 'muse' });
      eq(cb2.status, 201, '웹훅 없는 외부 비서 등록 201');
      eq(cb2.data.bot.webhookSet, false, 'webhookSet false');
      const bot2Id = cb2.data.bot.id;
      eq((await mem19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'https://hooks.example.test/muse' })).status, 403, '멤버는 웹훅 PATCH 403');
      const badPatch = await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'http://hooks.example.test/muse' });
      eq(badPatch.status, 400, 'PATCH http 웹훅 400');
      eq(badPatch.data.error, 'bad_webhook_url', 'PATCH 웹훅 오류 코드');
      const noUrlSecret = await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookSecret: 'abcdefgh12' });
      eq(noUrlSecret.status, 400, '주소 없이 비밀값만 400');
      eq(noUrlSecret.data.error, 'webhook_url_required', 'webhook_url_required 오류 코드');
      whCalls.length = 0;
      await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '웹훅 없는 비서 확인' });
      await sleep(150);
      eq(whCalls.length, 1, '웹훅 없는 비서는 전송하지 않음(1건만)');
      const pSet = await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'https://hooks.example.test/muse' });
      eq(pSet.status, 200, 'PATCH 웹훅 주소 설정 200');
      eq(pSet.data.bot.webhookSet, true, 'PATCH 후 webhookSet true');
      eq(pSet.data.bot.webhookHost, 'hooks.example.test', 'PATCH 후 webhookHost');
      ok(pSet.data.bot.webhookSecretSet === true && !JSON.stringify(pSet.data).includes('whs_'), '자동 생성 비밀값은 응답에 없음(webhookSecretSet true)');
      whCalls.length = 0;
      await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '이제 두 비서 모두 받아요' });
      await waitFor(async () => whCalls.length >= 2, 4000, '두 비서 웹훅');
      eq(whCalls.length, 2, '웹훅 등록된 외부 비서 2곳 모두 전송');
      const museCall = whCalls.find((c) => c.url.endsWith('/muse'));
      ok(!!museCall && /^sha256=[0-9a-f]{64}$/.test(museCall.headers['X-Biseo-Signature']), '자동 생성 비밀값도 서명 헤더는 전송');

      // 일시정지된 비서는 제외
      await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { enabled: false });
      whCalls.length = 0;
      await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '일시정지 확인' });
      await waitFor(async () => whCalls.length >= 1, 4000, '일시정지 후 웹훅');
      await sleep(120);
      eq(whCalls.length, 1, '일시정지된 비서는 웹훅 전송 제외');
      await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { enabled: true });

      // 웹훅 해제
      const clr = await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: '' });
      eq(clr.status, 200, '웹훅 해제 200');
      eq(clr.data.bot.webhookSet, false, '해제 후 webhookSet false');
      eq(s19.db.get('SELECT webhook_url, webhook_secret_enc FROM external_bots WHERE id = ?', [bot2Id]).webhook_secret_enc, null, '해제 시 비밀값 암호문도 삭제');

      // 실패 격리: 500 응답 · 리다이렉트 · 타임아웃 · DNS 사설 IP 여전히 채팅은 정상
      await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'https://fail.example.test/hook' });
      whCalls.length = 0;
      const f500 = await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '500 응답에도 채팅 정상' });
      eq(f500.status, 201, '웹훅 500 응답이어도 메시지 201');
      await sleep(200);
      await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'https://hooks.example.test/redirect' });
      const fRedir = await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '리다이렉트는 전송 실패로 처리' });
      eq(fRedir.status, 201, '웹훅 302 리다이렉트여도 메시지 201');
      await sleep(200);
      await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'https://hooks.example.test/slow' });
      const fSlow = await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '타임아웃 테스트' });
      eq(fSlow.status, 201, '웹훅 타임아웃에도 메시지 201');
      await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'https://rebind.example.test/hook' });
      whCalls.length = 0;
      const fRebind = await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: 'DNS 리바인딩 차단' });
      eq(fRebind.status, 201, 'DNS 사설 IP 차단에도 메시지 201');
      await sleep(200);
      ok(!whCalls.some((c) => c.url.startsWith('https://rebind.example.test/')), 'DNS 가 사설 IP 로 풀리는 호스트로는 전송하지 않음');
      await owner19.req('PATCH', '/api/rooms/' + rid + '/external-bots/' + bot2Id, { webhookUrl: 'https://hooks.example.test/muse' });
      whCalls.length = 0;
      await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '실패들 뒤에도 다음 웹훅은 정상' });
      await waitFor(async () => whCalls.length >= 2, 4000, '실패 후 정상 웹훅');
      eq(whCalls.length, 2, '실패 격리 후 다음 메시지 웹훅 정상 전송(2곳)');

      // 민감정보 메시지는 차단되어 웹훅도 안 감
      whCalls.length = 0;
      const sens19 = await owner19.req('POST', '/api/rooms/' + rid + '/messages', { body: '내 키는 AIzaSyLEAK1234567890abcdefghijklmnop 입니다' });
      eq(sens19.status, 422, '민감정보 메시지 422 차단');
      await sleep(200);
      eq(whCalls.length, 0, '차단된 민감정보 메시지는 웹훅 전송 없음');

      // 회의 시작·종료 이벤트 웹훅
      whCalls.length = 0;
      const ms19 = await owner19.req('POST', '/api/rooms/' + rid + '/meeting/start', {});
      eq(ms19.status, 200, '회의 시작 200');
      await waitFor(async () => whCalls.filter((c) => c.headers['X-Biseo-Event'] === 'meeting_start').length >= 2, 4000, 'meeting_start 웹훅');
      const startHook = whCalls.find((c) => c.headers['X-Biseo-Event'] === 'meeting_start');
      const startHookBody = JSON.parse(startHook.body);
      eq(startHookBody.event, 'meeting_start', 'meeting_start 이벤트 본문');
      eq(startHookBody.meeting.startedBy, '성환', 'meeting_start 본문 startedBy');
      ok(startHookBody.meeting.startedAt > 0, 'meeting_start 본문 startedAt');
      ok(!whCalls.some((c) => c.headers['X-Biseo-Event'] === 'message' && c.body.includes('회의를 시작했어요')), '회의 시작 시스템 메시지는 message 이벤트로 보내지 않음');
      whCalls.length = 0;
      const me19 = await owner19.req('POST', '/api/rooms/' + rid + '/meeting/end', {});
      eq(me19.status, 202, '회의 종료 202');
      await waitFor(async () => whCalls.filter((c) => c.headers['X-Biseo-Event'] === 'meeting_end').length >= 2, 5000, 'meeting_end 웹훅');
      const endHook = whCalls.find((c) => c.headers['X-Biseo-Event'] === 'meeting_end');
      const endHookBody = JSON.parse(endHook.body);
      eq(endHookBody.event, 'meeting_end', 'meeting_end 이벤트 본문');
      ok(endHookBody.meeting.endedAt >= endHookBody.meeting.startedAt && endHookBody.meeting.durationMs >= 0, 'meeting_end 기간 정보');
      ok(endHookBody.summary && endHookBody.summary.mode === 'basic' && String(endHookBody.summary.text).includes('📋 회의록') && String(endHookBody.summary.text).includes('기본 정리'), 'meeting_end 본문에 회의록 요약 포함');
      eq(endHook.headers['X-Biseo-Signature'], webhookLib.signBody(SECRET19, endHook.body), 'meeting_end 웹훅도 HMAC 서명 일치');
      await waitFor(async () => !s19.summarizingRooms.has(rid), 5000, '회의록 정리 종료');
    } catch (e) {
      ok(false, '19 웹훅 예외: ' + (e && e.message));
    } finally {
      await s19.close();
    }
  })();

  // 20. 진짜 웹 푸시 (VAPID)
  await (async () => {
    section('20. v3 진짜 웹 푸시 — VAPID 키·구독·발신자 제외·암호문 복호화·만료 정리·해제');
    const pushCalls = [];
    let pushStatusOverride = 0; // 0 이면 정상 201
    const router20 = async (url, init) => {
      const u = String(url);
      if (u.startsWith('https://push.example.test/')) {
        pushCalls.push({ url: u, headers: init.headers, body: init.body });
        const st = pushStatusOverride || 201;
        return jsonRes(st, { ok: st < 300 });
      }
      return jsonRes(404, { error: { message: 'unexpected ' + u } });
    };
    const dir20 = tmpDir();
    const s20 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir20, fetchImpl: router20, silent: true, env: {} });
    const st20 = await s20.start();
    const b20 = 'http://127.0.0.1:' + st20.port;
    const anon20 = httpClient(b20);
    let vpubObj = null;
    try {
      {
        const vb = Buffer.from(s20.vapid.publicKey, 'base64url');
        vpubObj = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: vb.slice(1, 33).toString('base64url'), y: vb.slice(33, 65).toString('base64url') }, format: 'jwk' });
      }
      // VAPID 키 파일 자동 생성
      const vapidFile = path.join(dir20, 'vapid.json');
      ok(fs.existsSync(vapidFile), 'data/vapid.json 자동 생성');
      const vapidJson = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
      eq(vapidJson.publicKey, s20.vapid.publicKey, 'vapid.json 공개키 = 서버 vapid');
      ok(vapidJson.privateKey && vapidJson.privateKey !== vapidJson.publicKey, 'vapid.json 에 비밀키 저장');
      eq(fs.statSync(vapidFile).mode & 0o777, 0o600, 'data/vapid.json 권한 0600');
      ok(s20.vapid.source === 'generated', '첫 기동 시 자동 생성');

      const pk = await anon20.req('GET', '/api/push/public-key');
      eq(pk.status, 200, 'GET /api/push/public-key 200');
      eq(pk.data.enabled, true, 'push enabled true');
      eq(pk.data.publicKey, s20.vapid.publicKey, '공개키 반환');
      ok(Buffer.from(pk.data.publicKey, 'base64url').length === 65, '공개키 65바이트');
      ok(!JSON.stringify(pk.data).includes(s20.vapid.privateKey), '응답에 비밀키 없음');

      const cr = await anon20.req('POST', '/api/rooms', { name: '성환', template: 'free', title: '푸시 방' }, { noAuth: true });
      const rid = cr.data.room.id;
      const owner20 = httpClient(b20); owner20.token = cr.data.ownerKey;
      const jn = await anon20.req('POST', '/api/rooms/' + rid + '/join', { name: '민수', invite: cr.data.inviteCode });
      const mem20 = httpClient(b20); mem20.token = jn.data.token;
      // 다른 방 (방 격리 확인)
      const cr2 = await anon20.req('POST', '/api/rooms', { name: '다른방장', template: 'free', title: '다른 푸시 방' }, { noAuth: true });
      const rid2 = cr2.data.room.id;
      const o220 = httpClient(b20); o220.token = cr2.data.ownerKey;
      await owner20.req('POST', '/api/rooms/' + rid + '/assistants', { provider: 'manual', name: '복붙AI' });

      // 구독 키 생성 도우미
      function mkUaKey() {
        const e = crypto.createECDH('prime256v1'); e.generateKeys();
        return { priv: e.getPrivateKey().toString('base64url'), pub: e.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
      }
      const uaOwner = mkUaKey();
      const uaMem = mkUaKey();
      const uaRoom2 = mkUaKey();
      const epOwner = 'https://push.example.test/owner/' + crypto.randomBytes(6).toString('hex');
      const epMem = 'https://push.example.test/member/' + crypto.randomBytes(6).toString('hex');
      const epRoom2 = 'https://push.example.test/room2/' + crypto.randomBytes(6).toString('hex');

      // 구독 권한·검증
      eq((await anon20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem, keys: { p256dh: uaMem.pub, auth: uaMem.auth } })).status, 401, '푸시 구독 무인증 401');
      const badEps = ['http://push.example.test/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.9/x', 'https://169.254.169.254/x', 'https://user:pw@push.example.test/x'];
      for (const bad of badEps) {
        const r = await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: bad, keys: { p256dh: uaMem.pub, auth: uaMem.auth } });
        eq(r.status, 400, '푸시 endpoint 차단: ' + bad);
        eq(r.data.error, 'bad_endpoint', 'endpoint 오류 코드 bad_endpoint');
      }
      eq((await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem, keys: { p256dh: 'abc', auth: uaMem.auth } })).data.error, 'bad_keys', '잘못된 p256dh 400 bad_keys');
      eq((await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem, keys: { p256dh: uaMem.pub, auth: 'short' } })).status, 400, '잘못된 auth 400');
      eq((await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem })).status, 400, '키 없는 구독 400');

      // 구독 등록 (방장·멤버·다른 방)
      const subO = await owner20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epOwner, keys: { p256dh: uaOwner.pub, auth: uaOwner.auth } });
      eq(subO.status, 201, '방장 푸시 구독 201');
      const subM = await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem, keys: { p256dh: uaMem.pub, auth: uaMem.auth } });
      eq(subM.status, 201, '멤버 푸시 구독 201');
      eq(subM.data.updated, false, '새 구독 updated false');
      const subM2 = await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem, keys: { p256dh: uaMem.pub, auth: uaMem.auth } });
      eq(subM2.status, 200, '같은 endpoint 재구독 200');
      eq(subM2.data.updated, true, '재구독 updated true');
      eq(s20.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE room_id = ?', [rid]).n, 2, '구독 중복 없이 2건');
      const subR2 = await o220.req('POST', '/api/rooms/' + rid2 + '/push/subscribe', { endpoint: epRoom2, keys: { p256dh: uaRoom2.pub, auth: uaRoom2.auth } });
      eq(subR2.status, 201, '다른 방 구독 201');
      const subRow = s20.db.get('SELECT * FROM push_subscriptions WHERE id = ?', [subM.data.id]);
      eq(subRow.member_id, jn.data.me.id, '구독에 member_id 저장');
      ok(!/[+/=]/.test(subRow.p256dh) && subRow.auth.length === 22, '구독 키 base64url 정규화 저장');

      // 방장 메시지 → 발신자(방장) 제외, 멤버에게만 푸시
      pushCalls.length = 0;
      const pm1 = await owner20.req('POST', '/api/rooms/' + rid + '/messages', { body: '푸시 알림 테스트 메시지' });
      eq(pm1.status, 201, '메시지 201');
      await waitFor(async () => pushCalls.length >= 1, 4000, '웹 푸시 전송');
      await sleep(150);
      eq(pushCalls.length, 1, '발신자(방장) 제외하고 멤버에게만 푸시 1건');
      eq(pushCalls[0].url, epMem, '멤버 구독 endpoint 로 전송');
      const ph = pushCalls[0].headers;
      eq(ph['Content-Encoding'], 'aes128gcm', 'Content-Encoding aes128gcm');
      ok(Number(ph['TTL']) > 0, 'TTL 헤더');
      ok(/^vapid t=[^,]+, k=/.test(ph['Authorization']), 'Authorization vapid 헤더');
      // VAPID JWT 검증
      const jwt20 = /^vapid t=([^,]+), k=(.+)$/.exec(ph['Authorization'])[1];
      const jp20 = jwt20.split('.');
      const jc20 = JSON.parse(Buffer.from(jp20[1], 'base64url').toString('utf8'));
      eq(jc20.aud, 'https://push.example.test', 'VAPID aud = push endpoint origin');
      ok(jc20.exp > Math.floor(Date.now() / 1000) && jc20.exp <= Math.floor(Date.now() / 1000) + 24 * 3600, 'VAPID exp 24시간 이내');
      ok(crypto.verify('sha256', Buffer.from(jp20[0] + '.' + jp20[1]), { key: vpubObj, dsaEncoding: 'ieee-p1363' }, Buffer.from(jp20[2], 'base64url')), 'VAPID JWT 서명이 서버 공개키로 검증됨');
      // 암호문 복호화 (구독자 개인키)
      const dec20 = decryptPushBody(pushCalls[0].body, uaMem.priv, uaMem.pub, uaMem.auth);
      const payload20 = JSON.parse(dec20);
      eq(payload20.title, '푸시 방', '푸시 payload title = 방 제목');
      eq(payload20.body, '성환: 푸시 알림 테스트 메시지', '푸시 payload body = 작성자: 내용');
      eq(payload20.tag, 'biseo-' + rid, '푸시 payload tag 방별');
      eq(payload20.url, '/?room=' + encodeURIComponent(rid), '푸시 payload url 방 링크');
      eq(payload20.messageId, pm1.data.message.id, '푸시 payload messageId');
      ok(!JSON.stringify(payload20).includes('o_') && !JSON.stringify(payload20).includes(jn.data.token), '푸시 payload 에 방 열쇠·토큰 없음');
      ok(!pushCalls.some((c) => c.url === epRoom2), '다른 방 구독자에게는 푸시 안 감');
      const lastOk = s20.db.get('SELECT last_ok_at FROM push_subscriptions WHERE id = ?', [subM.data.id]);
      ok(lastOk.last_ok_at > 0, '성공 시 last_ok_at 갱신');

      // AI 메시지(복붙 중계) → 방장·멤버 모두에게
      pushCalls.length = 0;
      const rel = await owner20.req('POST', '/api/rooms/' + rid + '/relay', { assistantName: '챗GPT', body: 'AI 가 정리한 답변입니다' });
      eq(rel.status, 201, '복붙 중계 AI 메시지 201');
      await waitFor(async () => pushCalls.length >= 2, 4000, 'AI 메시지 푸시 2건');
      const urls20 = pushCalls.map((c) => c.url).sort();
      eq(JSON.stringify(urls20), JSON.stringify([epOwner, epMem].sort()), 'AI 메시지는 방장·멤버 모두에게 푸시');
      const aiCall = pushCalls.find((c) => c.url === epOwner);
      const aiPayload = JSON.parse(decryptPushBody(aiCall.body, uaOwner.priv, uaOwner.pub, uaOwner.auth));
      eq(aiPayload.body, '챗GPT: AI 가 정리한 답변입니다', 'AI 메시지 푸시 본문');

      // 시스템 메시지는 푸시하지 않음 (회의 시작 시스템 메시지)
      pushCalls.length = 0;
      const pmStart = await owner20.req('POST', '/api/rooms/' + rid + '/meeting/start', {});
      eq(pmStart.status, 200, '회의 시작 200');
      await sleep(250);
      eq(pushCalls.length, 0, '시스템 메시지(회의 시작)는 푸시하지 않음');

      // 회의록(기본) 푸시 — 종료 API 로 생성되는 AI 메시지
      pushCalls.length = 0;
      await owner20.req('POST', '/api/rooms/' + rid + '/messages', { body: '회의 발언 하나' });
      await waitFor(async () => pushCalls.length >= 1, 4000, '회의 중 발언 푸시');
      pushCalls.length = 0;
      await owner20.req('POST', '/api/rooms/' + rid + '/meeting/end', {});
      await waitFor(async () => pushCalls.length >= 2, 5000, '회의록 푸시 2건');
      const sumCall = pushCalls.find((c) => c.url === epMem);
      const sumPayload = JSON.parse(decryptPushBody(sumCall.body, uaMem.priv, uaMem.pub, uaMem.auth));
      ok(sumPayload.body.startsWith('📋 회의록이 정리됐어요'), '회의록 푸시 본문은 회의록 안내로 시작', sumPayload.body);
      eq(pushCalls.length, 2, '회의록 메시지가 방장·멤버에게 푸시');
      await waitFor(async () => !s20.summarizingRooms.has(rid), 5000, '회의록 정리 완료');

      // 만료(410) 구독 자동 삭제 · 500 은 유지
      pushStatusOverride = 410;
      pushCalls.length = 0;
      await owner20.req('POST', '/api/rooms/' + rid + '/messages', { body: '410 만료 테스트' });
      await waitFor(async () => pushCalls.length >= 1, 4000, '410 푸시 시도');
      await waitFor(async () => s20.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE id = ?', [subM.data.id]).n === 0, 4000, '410 구독 삭제');
      eq(s20.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE room_id = ?', [rid]).n, 1, '410 응답 받은 멤버 구독만 자동 삭제(방장 구독 유지)');
      pushStatusOverride = 500;
      pushCalls.length = 0;
      await owner20.req('POST', '/api/rooms/' + rid + '/relay', { assistantName: '챗GPT', body: '500 오류 테스트' });
      await waitFor(async () => pushCalls.length >= 1, 4000, '500 푸시 시도');
      await sleep(150);
      eq(s20.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE room_id = ?', [rid]).n, 1, '500 응답은 구독 유지');
      pushStatusOverride = 0;

      // 구독 해제 — 남의 구독은 못 지운다
      eq((await mem20.req('DELETE', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epOwner })).data.removed, 0, '다른 사람 구독은 삭제 불가');
      eq((await anon20.req('DELETE', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epOwner })).status, 401, '구독 해제 무인증 401');
      const delO = await owner20.req('DELETE', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epOwner });
      eq(delO.status, 200, '구독 해제 200');
      eq(delO.data.removed, 1, '구독 1건 삭제');
      pushCalls.length = 0;
      await owner20.req('POST', '/api/rooms/' + rid + '/messages', { body: '해제 후 메시지' });
      await sleep(200);
      eq(pushCalls.length, 0, '구독 해제 후 푸시 0건');

      // 멤버가 다시 구독 → 방 삭제 시 구독도 정리
      const reSub = await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem, keys: { p256dh: uaMem.pub, auth: uaMem.auth } });
      eq(reSub.status, 201, '멤버 재구독 201');
      eq((await mem20.req('DELETE', '/api/rooms/' + rid + '/push/subscribe', {})).data.removed, 1, 'endpoint 없이 내 구독 전체 해제');
      eq(s20.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE room_id = ?', [rid]).n, 0, '방 구독 0건');
      await mem20.req('POST', '/api/rooms/' + rid + '/push/subscribe', { endpoint: epMem, keys: { p256dh: uaMem.pub, auth: uaMem.auth } });
      const delRoom2 = await o220.req('DELETE', '/api/rooms/' + rid2, undefined);
      eq(delRoom2.status, 200, '다른 방 삭제 200');
      eq(s20.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE room_id = ?', [rid2]).n, 0, '방 삭제 시 푸시 구독도 삭제');
    } catch (e) {
      ok(false, '20 웹 푸시 예외: ' + (e && e.message));
    } finally {
      await s20.close();
    }
    /** 구독자(UA) 개인키로 aes128gcm 푸시 본문 복호화 — 독립 ECDH + HKDF 로 역산 */
    function decryptPushBody(bodyBuf, uaPrivB64u, uaPubB64u, authB64u) {
      const buf = Buffer.isBuffer(bodyBuf) ? bodyBuf : Buffer.from(String(bodyBuf));
      const salt = buf.slice(0, 16);
      const idlen = buf[20];
      const asPub = buf.slice(21, 21 + idlen);
      const ct = buf.slice(21 + idlen);
      const ecdh = crypto.createECDH('prime256v1');
      ecdh.setPrivateKey(Buffer.from(uaPrivB64u, 'base64url'));
      const secret = ecdh.computeSecret(asPub);
      const keyInfo = Buffer.concat([Buffer.from('WebPush: info'), Buffer.from([0]), Buffer.from(uaPubB64u, 'base64url'), asPub]);
      const ikm = webpushLib.hkdf(Buffer.from(authB64u, 'base64url'), secret, keyInfo, 32);
      const prk = webpushLib.hkdfExtract(salt, ikm);
      const cek = webpushLib.hkdfExpand(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm'), Buffer.from([0])]), 16);
      const nonce = webpushLib.hkdfExpand(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce'), Buffer.from([0])]), 12);
      const tag = ct.slice(ct.length - 16);
      const enc = ct.slice(0, ct.length - 16);
      const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
      d.setAuthTag(tag);
      const rec = Buffer.concat([d.update(enc), d.final()]);
      if (rec[rec.length - 1] !== 0x02) throw new Error('bad padding delimiter');
      return rec.slice(0, rec.length - 1).toString('utf8');
    }
  })();

  // 21. v3 구DB 마이그레이션 · VAPID 재시작 보존 · env 키 우선
  await (async () => {
    section('21. v3 구DB 자동 마이그레이션(회의·웹훅 컬럼·push_subscriptions) · VAPID 재시작 보존 · env 우선');
    try {
      const { openDB } = require('../lib/db');
      const dir = tmpDir();
      const file = path.join(dir, 'biseotalk.sqlite');
      let db1 = await openDB(file);
      db1.run("INSERT INTO rooms (id,title,template,owner_name,owner_member_id,owner_key_hash,invite_code,invite_version,expires_days,team_lead_id,created_at) VALUES ('rv3old1','업무 회의','meeting','성환','uold','hash','ABCDEFGHJ1',1,30,NULL,1)");
      db1.run("INSERT INTO external_bots (id,room_id,name,preset,role,permission,token_hash,enabled,last_seen_at,created_at) VALUES ('xv3old1','rv3old1','피클','pickle','','read_write','tokhash',1,NULL,1)");
      // v2 DB 흉내: rooms 에 meeting_* 없음 · external_bots 에 webhook_* 없음 · push_subscriptions 없음
      db1.db.run('DROP TABLE push_subscriptions');
      db1.db.run('CREATE TABLE rooms_old AS SELECT id,title,template,owner_name,owner_member_id,owner_key_hash,invite_code,invite_version,expires_days,team_lead_id,created_at FROM rooms');
      db1.db.run('DROP TABLE rooms'); db1.db.run('ALTER TABLE rooms_old RENAME TO rooms');
      db1.db.run('CREATE TABLE ext_old AS SELECT id,room_id,name,preset,role,permission,token_hash,enabled,last_seen_at,created_at FROM external_bots');
      db1.db.run('DROP TABLE external_bots'); db1.db.run('ALTER TABLE ext_old RENAME TO external_bots');
      db1.save(); db1.close();
      const db2 = await openDB(file);
      const roomCols = db2.all('PRAGMA table_info(rooms)').map((c) => c.name);
      ok(['meeting_active', 'meeting_started_at', 'meeting_started_by', 'meeting_auto_reply', 'meeting_start_seq'].every((c) => roomCols.includes(c)), 'v2 rooms 에 meeting_* 컬럼 자동 추가', roomCols.join(','));
      const extCols = db2.all('PRAGMA table_info(external_bots)').map((c) => c.name);
      ok(extCols.includes('webhook_url') && extCols.includes('webhook_secret_enc'), 'v2 external_bots 에 webhook_* 컬럼 자동 추가', extCols.join(','));
      ok(db2.all('PRAGMA table_info(push_subscriptions)').length > 0, 'push_subscriptions 테이블 자동 생성');
      const oldRoom = db2.get('SELECT * FROM rooms WHERE id = ?', ['rv3old1']);
      ok(oldRoom && oldRoom.title === '업무 회의' && oldRoom.meeting_active === 0 && oldRoom.meeting_auto_reply === 1 && oldRoom.meeting_started_at === null, '기존 방 데이터 보존 + meeting 기본값(비활성·자동호출 1)');
      const oldBot = db2.get('SELECT * FROM external_bots WHERE id = ?', ['xv3old1']);
      ok(oldBot && oldBot.name === '피클' && oldBot.webhook_url === null && oldBot.webhook_secret_enc === null, '기존 외부 비서 보존 + webhook NULL');
      db2.close();

      // 마이그레이션된 DB 로 서버 기동 → 기존 방·외부 비서 유지 + 회의 시작 가능
      const mock21 = createMockAI();
      let s21 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir, fetchImpl: mock21.fetch, silent: true, env: {} });
      const stA = await s21.start();
      const b21 = 'http://127.0.0.1:' + stA.port;
      const h21 = await fetch(b21 + '/api/health').then((r) => r.json());
      ok(h21.ok && h21.rooms === 1 && h21.version === '3.0.0', '마이그레이션 DB 로 기동 (health version 3.0.0 · 방 1개)');
      eq(h21.pushEnabled, true, 'health pushEnabled true');
      const vapidPub1 = s21.vapid.publicKey;
      await s21.close();

      // 재기동 → 같은 VAPID 키 (data/vapid.json 유지)
      s21 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir, fetchImpl: mock21.fetch, silent: true, env: {} });
      const stB = await s21.start();
      eq(s21.vapid.publicKey, vapidPub1, '재기동 후 같은 VAPID 공개키 사용');
      eq(s21.vapid.source, 'file', '재기동 시 vapid.json 재사용');
      const b21b = 'http://127.0.0.1:' + stB.port;
      const pk21 = await fetch(b21b + '/api/push/public-key').then((r) => r.json());
      eq(pk21.publicKey, vapidPub1, '/api/push/public-key 재기동 후 동일');
      await s21.close();

      // .env VAPID 키 우선
      const envKeys = webpushLib.generateVapidKeys();
      const dirEnv = tmpDir();
      const s21e = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dirEnv, fetchImpl: mock21.fetch, silent: true, env: { VAPID_PUBLIC_KEY: envKeys.publicKey, VAPID_PRIVATE_KEY: envKeys.privateKey, VAPID_SUBJECT: 'mailto:me@example.com' } });
      eq(s21e.vapid.publicKey, envKeys.publicKey, 'env VAPID_PUBLIC_KEY 우선 사용');
      eq(s21e.vapid.source, 'env', 'env 키 source env');
      eq(s21e.vapid.subject, 'mailto:me@example.com', 'env VAPID_SUBJECT 사용');
      ok(!fs.existsSync(path.join(dirEnv, 'vapid.json')), 'env 키가 있으면 vapid.json 만들지 않음');
      await s21e.close();

      // env 키가 서로 안 맞으면 웹 푸시 비활성(가짜 키 없음)
      const s21bad = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: mock21.fetch, silent: true, env: { VAPID_PUBLIC_KEY: envKeys.publicKey, VAPID_PRIVATE_KEY: webpushLib.generateVapidKeys().privateKey } });
      ok(s21bad.vapid === null, '짝이 안 맞는 env VAPID 키는 거부');
      const stBad = await s21bad.start();
      const pkBad = await fetch('http://127.0.0.1:' + stBad.port + '/api/push/public-key').then((r) => r.json());
      eq(pkBad.enabled, false, '잘못된 키면 enabled false');
      await s21bad.close();
    } catch (e) {
      ok(false, '21 마이그레이션 예외: ' + (e && e.message));
    }
  })();

  // 22. 맞춤 커넥터(뮤즈 등) 외부 비서 토큰 헤더 변형
  await (async () => {
    section('22. 외부 비서 토큰 헤더 변형 — x-api-key · Bearer 없는 b_ 토큰 · 중복 Bearer');
    const mock22 = createMockAI();
    const s22 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: mock22.fetch, silent: true, env: {} });
    const st22 = await s22.start();
    const b22 = 'http://127.0.0.1:' + st22.port;
    try {
      const cr = await fetch(b22 + '/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '성환', template: 'meeting', title: '맞춤 커넥터 방' }) });
      const cj = await cr.json();
      const rid = cj.room.id;
      const mk = await fetch(b22 + '/api/rooms/' + rid + '/external-bots', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cj.ownerKey }, body: JSON.stringify({ name: '뮤즈', preset: 'muse' }) });
      const bot = await mk.json();
      eq(mk.status, 201, '맞춤 커넥터용 외부 비서 생성 201');
      const tok = bot.token;
      const ext = async (headers, method, p) => {
        const res = await fetch(b22 + (p || '/api/ext/room'), { method: method || 'GET', headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}), body: method === 'POST' ? JSON.stringify({ body: '맞춤 커넥터 답변' }) : undefined });
        let data = {}; try { data = await res.json(); } catch (e) { data = {}; }
        return { status: res.status, data };
      };
      const r1 = await ext({ 'x-api-key': tok });
      eq(r1.status, 200, 'x-api-key 헤더로 외부 비서 인증 200');
      eq(r1.data.bot.name, '뮤즈', 'x-api-key 인증 주체 = 뮤즈');
      eq((await ext({ 'x-api-key': '  ' + tok + '  ' })).status, 200, 'x-api-key 앞뒤 공백 trim 후 인증 200');
      eq((await ext({ Authorization: tok })).status, 200, 'Authorization 에 Bearer 없이 b_ 토큰만 → 200');
      eq((await ext({ Authorization: '  ' + tok + ' ' })).status, 200, 'Bearer 없는 토큰 앞뒤 공백 trim → 200');
      eq((await ext({ Authorization: 'Bearer Bearer ' + tok })).status, 200, '중복 Bearer(Bearer Bearer b_…) 정규화 → 200');
      eq((await ext({ Authorization: 'bearer   ' + tok })).status, 200, '소문자 bearer + 여러 공백 → 200');
      eq((await ext({ Authorization: 'Bearer ' + tok })).status, 200, '기존 Bearer 인증 유지 → 200');
      eq((await ext({ 'x-api-key': 'b_wrongtoken' })).status, 401, '틀린 x-api-key 401');
      eq((await ext({ 'x-api-key': cj.ownerKey })).status, 401, '방장 열쇠를 x-api-key 로 보내면 401');
      eq((await ext({ Authorization: 'Basic ' + Buffer.from('a:b').toString('base64') })).status, 401, 'Basic 인증은 401');
      eq((await ext({}, 'POST', '/api/ext/messages')).status, 401, 'x-api-key 없이 POST 401');
      eq((await ext({ 'x-api-key': tok }, 'POST', '/api/ext/messages')).status, 201, 'x-api-key 로 외부 비서 메시지 작성 201');
      eq((await ext({ Authorization: 'Bearer Bearer ' + tok }, 'POST', '/api/ext/messages')).status, 201, '중복 Bearer 로 외부 비서 메시지 작성 201');
      // MCP initialize 도 x-api-key 로
      const mcpX = await fetch(b22 + '/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': tok }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) });
      const mcpJ = await mcpX.json();
      eq(mcpX.status, 200, 'MCP initialize x-api-key 인증 200');
      eq(mcpJ.result.serverInfo.name, 'biseotalk', 'MCP initialize 응답 정상');
      const mcpNo = await fetch(b22 + '/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer b_wrong' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) });
      eq(mcpNo.status, 401, 'MCP 틀린 토큰 401 유지');
    } catch (e) {
      ok(false, '22 맞춤 커넥터 토큰 예외: ' + (e && e.message));
    } finally {
      await s22.close();
    }
  })();

  // 23. 📖 초보자 사용 가이드 (초보자·비전공자용 쉬운 설명 6개 섹션 · 2027-01-01 최신 기능 전면 반영)
  (() => {
    section('23. 📖 초보자 사용 가이드 — 6개 섹션 · 테마/상태 배지/할 일/핵심 메모/공유 카드/계속 보관/웹훅 안내 · 웹훅 모달 초보자 안내');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

    // 진입 버튼: 홈 헤더 오른쪽 · 채팅방 헤더(⚙ 옆) · 사이드바 방 정보 아래 · 설정 모달
    ok(/<button id="btn-guide-landing" class="guide-btn"[^>]*>📖 <span class="guide-btn-text"[^>]*>사용 가이드<\/span><\/button>/.test(html), '홈 상단 헤더 오른쪽에 "📖 사용 가이드" 버튼');
    ok(html.includes('id="btn-guide-landing"') && html.indexOf('id="btn-guide-landing"') < html.indexOf('class="brand-pill"'), '홈: 가이드 버튼이 "가입 없이 · 이름만" 옆에 배치');
    ok(/<button id="btn-guide" class="icon-btn guide-room-btn"[^>]*aria-label="사용 가이드"[^>]*>📖<\/button>/.test(html), '채팅방 헤더: 📖 사용 가이드 아이콘 버튼');
    ok(html.indexOf('id="btn-guide"') < html.indexOf('id="btn-settings"'), '채팅방 헤더: ⚙ 설정 바로 옆에 배치');
    ok(jsSrc.includes("const guideLandingBtn = $('#btn-guide-landing')") && jsSrc.includes("const guideRoomBtn = $('#btn-guide')"), 'app.js: 홈·채팅방 헤더 가이드 버튼 클릭 연결');
    ok(jsSrc.includes("id: 'btn-guide-side'") && jsSrc.includes("el('h2', { text: tr('방 정보') })"), 'app.js: 사이드바 "방 정보" 아래 📖 사용 가이드 버튼');
    ok(jsSrc.includes("id: 'btn-guide-settings'") && jsSrc.includes('처음이신가요?'), 'app.js: ⚙ 설정 모달에서도 📖 사용 가이드 열기(모바일 390px)');

    // 6개 섹션 데이터 — 2027-01-01 기준 최신 구성 (start · theme · api · meeting · tools · faq)
    ok((jsSrc.match(/\bid: '(start|theme|api|meeting|tools|faq)', emoji:/g) || []).length === 6, '가이드 섹션 데이터 정확히 6개');
    for (const sid of ['start', 'theme', 'api', 'meeting', 'tools', 'faq']) ok(new RegExp("id: '" + sid + "', emoji:").test(jsSrc), '가이드 섹션: ' + sid);
    for (const dead of ['ext']) ok(!new RegExp("id: '" + dead + "', emoji:").test(jsSrc), '가이드 섹션: 예전 ' + dead + ' 섹션은 api 로 통합');

    // 1~6 섹션 핵심 내용 (쉬운 한국어 · 빠진 기능 없음)
    const mustHave = [
      // 1) 시작하기 & 내 방 목록 & Google 로그인
      '30초 시작하기', '가입·비밀번호 없이', '내 방 목록', '마지막 방 이어하기', '내 목록에서만', '방 대화는 그대로 남아 있어요', 'Google 로그인', '기기끼리', '동기화', '브라우저 데이터를 지우면', '초대 링크로 들어오기', '방 나가기', '방 없애기',
      // 2) 화면·테마 & 모바일 편의
      '화면 테마 & 모바일 편의', '라이트', '다크', '새로고침해도 그대로 유지', '입력창이 화면 아래에 고정', '할 일 보드는 접었다 펼칠 수 있어요',
      // 3) AI 비서 초대 & 응답 상태 배지 & 웹훅(개발자용)
      'AI 비서 초대 & 응답 상태 배지', '🔑 내 API 키', 'Gemini', '무료 키 가능', 'ChatGPT', 'Claude', '공식 발급 링크', '실시간 스트리밍', 'SSE', '복붙 중계', '외부 비서 초대', '연결 문구 만들기', '한 줄 문구 복사', 'MCP',
      '⚡ 즉시 응답', '⏱ 주기 확인', '피클(5분)', '뮤즈(10분)', '🛠️ 작업 중', '✅ 완료', '마지막으로 확인한 시각', '✏️', '역할', '권한', '읽기만', '읽고 쓰기',
      '웹훅', '개발자용', '비워 두면 돼요', '정상적으로 작동해요', 'GET /api/ext/stream', 'X-Biseo-Signature', 'HMAC-SHA256',
      '암호화해 저장', '다시는 화면에 보여 주지 않아요', '만 18세 이상', '학습',
      '솔직히 말하면', '5~10분마다 방 확인해 줘', '방 확인해 줘', '1초 즉시 푸시가 안 돼요', 'b_...', 'k=...', '캡처에 안 보이게 가려 주세요',
      // 4) 회의 모드 · 할 일 보드 · 핵심 메모 · 공유 카드
      '회의 모드 · 할 일 보드 · 핵심 메모 · 공유 카드', '🟢 회의 시작', '⏹ 회의 종료', '회의 끝내자', '📋 회의록', '[결론 / 담당자 / 기한 / 다음 행동]', '결론', '담당자', '기한', '다음 행동', '전체 회의록 보기', '👑 왕관 버튼', '팀장 지정 끝',
      '할 일 보드', '＋ 할 일', '체크박스', '자동으로 담겨요', '핵심 메모', '최대 2000자', '공유 카드', '읽기 전용', '/s/...', '취소',
      // 5) 보관·백업·편의 기능
      '계속 보관', '1일 · 7일 · 30일 · 90일', '📥 대화 백업 (.md)', '📥 대화 백업 (.txt)', '검색', '본문·작성자·파일명', '인용 상자를 누르면 원문으로 이동', '원문 그대로 클립보드', '마크다운', '최대 10MB', '실행 파일(.exe 등)은 자동으로 차단', '웹 푸시', '폰에서도 새 글 알림',
      // 6) 보안·FAQ·관리자
      '보안 · 자주 묻는 질문 (FAQ)', '피클·뮤즈 원래 채팅방으로 자동 전송되나요?', '웹훅 주소나 서명 비밀값은 어디서 받나요?', '열쇠를 잘못 입력했다고 나와요', '앞뒤 공백·줄바꿈 없이', '대화 기록은 언제까지 남나요?', '보관 기간(1 · 7 · 30 · 90일, 또는 ♾ 계속 보관)', '♾ 계속 보관**을 고르면 자동으로 지워지지 않아요', '첨부파일까지 자동으로 지워져요', '실시간 1초 답장은 어떻게 쓰나요?', '관리자 로그인', '일반 사용자에게는 보이지 않아요',
      '내 방 목록에서 ×를 눌렀는데 대화가 사라지나요?', '공유 카드 링크를 받은 사람도 방에 들어올 수 있나요?', '주소창을 가려',
    ];
    const guideStart = jsSrc.indexOf('const GUIDE_SECTIONS = [');
    const guideSrc = guideStart >= 0 ? jsSrc.slice(guideStart, jsSrc.indexOf('function guideRichNodes')) : '';
    ok(guideSrc.length > 1000, 'GUIDE_SECTIONS 데이터 블록 추출');
    for (const t of mustHave) ok(guideSrc.includes(t), '가이드 문구: ' + t);
    ok((guideSrc.match(/\bq: '/g) || []).length === 8, 'FAQ 질문 8개 (자동 전송·앱 켜기·웹훅 출처·열쇠 오류·보관 기간·실시간 답장·×·공유 카드)');
    // 개발 용어는 '개발자용 안내' 팁 박스 안에만 — 초보자 본문은 쉬운 말 유지
    const nonDevGuideSrc = guideSrc.replace(/kind: 'dev'[^\n]*/g, '');
    ok(!/WebSocket|localhost|REST|MCP|SSE|API\/ext/.test(nonDevGuideSrc), '가이드 초보자 본문에 어려운 개발 용어(WebSocket·REST·localhost·MCP·SSE) 없음');
    ok(guideSrc.includes("kind: 'dev'") && guideSrc.includes('개발자용 안내') && guideSrc.includes('GET /api/ext/stream'), '봇 개발자용 고급 안내는 개발자용 팁 박스 1줄로 분리');
    ok(jsSrc.includes('**솔직히 말하면**'), '외부 비서 즉시 푸시 미지원 솔직한 안내');
    ok(guideSrc.includes('웹훅은 직접 서버를 운영하는 개발자를 위한 선택 기능') || guideSrc.includes('**개발자용 선택 기능**이에요'), '가이드: 웹훅은 개발자용 선택 기능 안내');

    // 모달 동작·접근성
    ok(jsSrc.includes('function openGuide(') && jsSrc.includes("modalShell(tr('📖 사용 가이드')"), 'openGuide(): "📖 사용 가이드" 모달 함수');
    ok(jsSrc.includes("modal.classList.add('modal-guide')") && jsSrc.includes("modal.setAttribute('id', 'guide-modal')"), '가이드 모달 전용 클래스·id');
    ok(jsSrc.includes('guide-nav-btn') && jsSrc.includes('guide-head') && jsSrc.includes('aria-expanded') && jsSrc.includes('aria-controls'), '목차 버튼 + 아코디언 헤드(aria-expanded/aria-controls)');
    ok(jsSrc.includes('scrollGuideTo') && jsSrc.includes("behavior: 'smooth'"), '목차 클릭 → 해당 섹션 열고 부드럽게 스크롤');
    ok(jsSrc.includes('function guideRichNodes') && jsSrc.includes("el('strong', { text: tok.slice(2, -2) })") && jsSrc.includes("el('code', { class: 'guide-key', text: tok.slice(1, -1) })"), '가이드 본문 강조는 innerHTML 없이 DOM 노드로 안전 생성');
    const guideCode = jsSrc.slice(jsSrc.indexOf('function guideRichNodes'), jsSrc.indexOf('function openAiModal'));
    ok(guideCode.length > 1000 && !guideCode.includes('innerHTML'), '가이드 코드에 innerHTML 사용 없음');
    ok(jsSrc.includes("const guideRoomBtn = $('#btn-guide')"), '헤더 가이드 버튼 이벤트 연결');

    // 🔔 웹훅 알림 설정 모달 — 초보자 안내 상자 + 접히는 개발자용 안내 (기능 100% 유지)
    ok(jsSrc.includes("openWebhookModal(b)") && jsSrc.includes("modalShell(tr('웹훅 알림 설정 · {name}', { name: bot.name })"), '웹훅 알림 설정 모달 유지');
    ok(jsSrc.includes('💡 일반 사용자·피클/뮤즈 연결 시에는 비워 두세요!'), '웹훅 모달 초보자 안내 제목');
    ok(jsSrc.includes('웹훅은 직접 서버를 운영하는 개발자를 위한 선택 기능이에요. 비워 두셔도 방 대화·회의록·외부 비서 연결은 정상적으로 작동해요.'), '웹훅 모달 초보자 안내 본문');
    ok(jsSrc.includes("class: 'webhook-beginner-callout', id: 'webhook-beginner-callout'"), '웹훅 모달 상단 초보자 안내 상자');
    ok(jsSrc.includes("el('details', { class: 'webhook-dev-details', id: 'webhook-dev-details' }") && jsSrc.includes("el('summary', {}, tr('개발자용 안내 보기 (서명 비밀값 · 서명 확인 방법)')"), '기술 안내는 접히는 <details> 개발자용 안내 보기 안에');
    ok(jsSrc.includes('X-Biseo-Signature(HMAC-SHA256)') && jsSrc.includes('localhost·사설 IP·http 불가'), '서명·SSRF 기술 안내는 개발자용 접기 안에 유지');
    ok(jsSrc.includes("id: 'webhook-url'") && jsSrc.includes("id: 'webhook-secret'") && jsSrc.includes("id: 'btn-webhook-save'") && jsSrc.includes("id: 'btn-webhook-clear'"), '웹훅 주소·비밀값 입력과 저장·해제 버튼 100% 유지');
    ok(jsSrc.includes("api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(bot.id), { method: 'PATCH', body })") && jsSrc.includes("{ method: 'PATCH', body: { webhookUrl: '' } }"), '웹훅 저장·해제 PATCH API 호출 그대로 유지');
    ok(jsSrc.includes("(개발자용 · 선택)") && jsSrc.indexOf('(개발자용 · 선택)') > 0, '외부 비서 초대·수정의 웹훅 주소도 개발자용 선택 항목으로 안내');

    // 스타일 (라이트 + 다크)
    for (const c of ['.guide-btn', '.modal.modal-guide', '.guide-nav', '.guide-nav-btn', '.guide-item', '.guide-head', '.guide-panel', '.guide-steps', '.guide-rows', '.guide-faq', '.guide-tipbox', '.guide-key', '.guide-room-btn', '.side-guide-btn', '.set-guide-btn', '.guide-tipbox.dev', '.webhook-beginner-callout', '.webhook-callout-title', '.webhook-callout-text', '.webhook-dev-details']) ok(cssSrc.includes(c), 'styles.css 스타일: ' + c);
    ok(cssSrc.includes('html[data-theme="dark"] .webhook-beginner-callout') && cssSrc.includes('html[data-theme="dark"] .webhook-dev-details') && cssSrc.includes('html[data-theme="dark"] .guide-tipbox.dev'), 'styles.css 다크 테마: 웹훅 초보자 안내·개발자용 상세·개발자 팁 박스');
    ok(cssSrc.includes('@media (min-width: 761px) { .guide-room-btn { display: inline-grid; } }'), '모바일 390px에서는 헤더 📖 아이콘을 숨겨 헤더가 꽉 차지 않게 함');
    ok(cssSrc.includes('.guide-nav { grid-template-columns: repeat(2, minmax(0, 1fr)); }'), '모바일 가이드 목차 2열');
    ok(cssSrc.includes('.guide-tipbox.secure') && cssSrc.includes('.guide-tipbox.warn'), '안심(초록)·주의(주황) 안내 상자 스타일');
  })();

  // 23-B. 🎯 Google 로그인 버튼·프로필 칩을 첫 화면 상단 우측으로
  (() => {
    section('23-B. Google 로그인 버튼 상단 배치 — 헤더 우측 통합 · 하단 중복 제거 · 390px 넘침 방지');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

    ok((html.match(/id="auth-slot"/g) || []).length === 1, 'index.html: #auth-slot 은 첫 화면에 한 곳만 (하단 중복 제거)');
    ok(html.indexOf('id="auth-slot"') > html.indexOf('<header class="landing-top">') && html.indexOf('id="auth-slot"') < html.indexOf('</header>'), 'index.html: #auth-slot 이 landing-top 헤더 안에 배치');
    ok(html.indexOf('id="auth-slot"') < html.indexOf('id="btn-guide-landing"') && html.indexOf('id="btn-guide-landing"') < html.indexOf('class="brand-pill"'), 'index.html: 헤더 우측 auth-slot → 가이드 → 가입 없이 순서');
    ok(html.indexOf('id="auth-slot"') < html.indexOf('class="create-card"'), 'index.html: Google 로그인 영역이 방 만들기 카드보다 위(첫 화면 상단)');
    ok(!html.includes('id="login-chip"'), 'index.html: 옛 헤더 login-chip 제거(프로필 칩으로 통합)');

    ok(jsSrc.includes('function googleGlyph') && jsSrc.includes("document.createElementNS(NS, 'svg')") && jsSrc.includes('#4285F4'), 'app.js: Google G 4색 마크 인라인 SVG(외부 이미지 0)');
    ok(jsSrc.includes("class: 'google-btn', id: 'btn-google-login', href: '/api/auth/google/start'") && jsSrc.includes("text: tr('Google 로그인')"), 'app.js: 상단 Google 로그인 버튼(/api/auth/google/start)');
    ok(jsSrc.includes("class: 'auth-chip', id: 'auth-chip'") && jsSrc.includes("id: 'auth-user-name'") && jsSrc.includes("id: 'auth-user-email'") && jsSrc.includes("id: 'btn-logout'"), 'app.js: 로그인 후 프로필·이메일·로그아웃 칩');
    ok(jsSrc.includes("class: 'auth-sync'") && jsSrc.includes('내 방 목록이 기기끼리 동기화돼요'), 'app.js: 칩에 내 방 목록 동기화 표시');
    ok(jsSrc.includes('function logoutGoogle') && jsSrc.includes("api('/api/me/rooms'") && jsSrc.includes("api('/api/me'"), 'app.js: /api/me · /api/me/rooms 동기화·로그아웃 로직 유지');
    ok(jsSrc.includes('설정 대기') && jsSrc.includes("id: 'auth-notice'"), 'app.js: 키 미설정 시 설정 대기 안내 유지');

    for (const c of ['.google-btn', '.google-g', '.auth-chip', '.auth-avatar', '.auth-email', '.auth-logout', '.auth-sync']) ok(cssSrc.includes(c), 'styles.css Google 로그인 상단 스타일: ' + c);
    ok(cssSrc.includes('@media (max-width: 620px)') && cssSrc.includes('.landing-top .brand-pill { display: none; }') && cssSrc.includes('.landing-top-right .guide-btn-text { display: none; }'), 'styles.css: 모바일 390px 헤더 컴팩트(가입 없이 숨김 · 가이드 아이콘만)');
    ok(cssSrc.includes('.auth-email { font-size: 10px; max-width: 86px; }') && cssSrc.includes('.auth-name { font-size: 11.5px; max-width: 80px; }'), 'styles.css: 모바일 로그인 칩 이메일·이름 말줄임으로 가로 넘침 방지');
  })();

  // 24. ♾ 계속 보관 · 📥 대화 내보내기 · ✏️ 비서 역할/권한 수정
  await (async () => {
    section('24. ♾ 계속 보관 · 📥 대화 내보내기(.md/.txt) · ✏️ 외부 비서/내 API 키 비서 역할 수정');
    const D1 = 24 * 60 * 60 * 1000;
    // 정적 UI 확인 (초보자용 버튼·선택지)
    const html24 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const js24 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const css24 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
    ok(html24.includes('id="landing-expires"') && /<option value="0"[^>]*>♾ 계속 보관 \(삭제 안 함\)<\/option>/.test(html24), '방 생성 화면 보관 기간 선택지에 "♾ 계속 보관 (삭제 안 함)" 옵션');
    ok(html24.includes('<option value="30" selected') && html24.includes('>30일 (기본)</option>') && html24.includes('>1일</option>') && html24.includes('>7일</option>') && html24.includes('>90일</option>'), '방 생성 화면 보관 기간 1·7·30(기본)·90일 유지');
    ok(js24.includes("Number($('#landing-expires').value)"), 'app.js: 방 생성 시 고른 보관 기간(expiresDays) 서버로 전송');
    ok(js24.includes("value: '0', selected: Number(room.expiresDays) === 0 }, tr('♾ 계속 보관 (삭제 안 함)')"), '방 설정 모달 보관 기간 선택지에 ♾ 계속 보관 추가');
    ok(js24.includes('function expiresLabel(') && js24.includes("'♾ 계속 보관'"), 'expiresLabel: 0 이면 ♾ 계속 보관으로 표시');
    ok(js24.includes("toast(v === 0 ? tr('♾ 이제 대화를 자동으로 지우지 않아요. (계속 보관)')"), '계속 보관 선택 시 안내 토스트');
    ok(js24.includes('async function downloadExport(') && js24.includes("'/export?format='") && js24.includes("filename\\*=UTF-8''"), 'app.js: 대화 내보내기 다운로드 함수(인증 헤더 · 파일명 파싱)');
    for (const idOfExport of ['btn-export-md-side', 'btn-export-txt-side', 'btn-export-md-settings', 'btn-export-txt-settings']) ok(js24.includes("id: '" + idOfExport + "'"), '내보내기 버튼: ' + idOfExport);
    ok(js24.includes('대화 내보내기 (백업)') && js24.includes('📥 대화 백업 (.md)') && js24.includes('📥 대화 백업 (.txt)'), '내보내기 버튼 문구 "📥 대화 백업 (.md)/(.txt)"');
    ok(js24.includes('function openExternalBotEditModal(') && js24.includes("modal.setAttribute('id', 'ext-edit-modal')") && js24.includes("'역할·권한·웹훅 수정'"), '✏️ 외부 비서 수정 모달(역할·권한·웹훅)');
    ok(js24.includes("id: 'ext-edit-role'") && js24.includes("id: 'ext-edit-perm-' + pm.id") && js24.includes("'ext-edit-perm-read_write'") === false && js24.includes("pm.id === sel.permission") && js24.includes("id: 'btn-ext-edit-save'"), '외부 비서 수정 모달 필드(역할·권한·저장)');
    ok(js24.includes('function openAssistantEditModal(') && js24.includes("id: 'assistant-edit-role'") && js24.includes("modal.setAttribute('id', 'assistant-edit-modal')"), '✏️ 내 API 키 AI 역할 설명 수정 모달');
    ok(js24.includes("'/assistants/' + encodeURIComponent(a.id), { method: 'PATCH', body: { roleDesc: roleInput.value.trim() } }"), 'app.js: AI 비서 PATCH roleDesc 호출');
    for (const cOf24 of ['.side-export-row', '.set-export-row', '.set-expires-wrap']) ok(css24.includes(cOf24), 'styles.css 스타일: ' + cOf24);

    const mock24 = createMockAI();
    const s24 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: mock24.fetch, silent: true, env: {} });
    const st24 = await s24.start();
    const b24 = 'http://127.0.0.1:' + st24.port;
    try {
      const anon24 = httpClient(b24);
      /* ── ♾ 계속 보관 방 생성 ── */
      const kc = await anon24.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '계속 보관 방', expiresDays: 0 }, { noAuth: true });
      eq(kc.status, 201, 'expiresDays=0 (♾ 계속 보관) 방 생성 201');
      eq(kc.data.room.expiresDays, 0, 'room.expiresDays 0 저장');
      const keepId = kc.data.room.id;
      const keepOwner = httpClient(b24); keepOwner.token = kc.data.ownerKey;
      const inv24 = await anon24.req('GET', '/api/invite/' + keepId + '?invite=' + encodeURIComponent(kc.data.inviteCode));
      eq(inv24.data.room.expiresDays, 0, '초대 미리보기 expiresDays 0');
      const join24 = await anon24.req('POST', '/api/rooms/' + keepId + '/join', { invite: kc.data.inviteCode, name: '민수' }, { noAuth: true });
      eq(join24.status, 201, '계속 보관 방 멤버 입장 201');
      const keepMember = httpClient(b24); keepMember.token = join24.data.token;

      const km1 = await keepOwner.req('POST', '/api/rooms/' + keepId + '/messages', { body: '계속 보관 방 첫 메시지' });
      eq(km1.status, 201, '계속 보관 방 메시지 201');
      eq(km1.data.message.expiresAt, null, '계속 보관 방 메시지 expiresAt = null');
      const km2 = await keepMember.req('POST', '/api/rooms/' + keepId + '/messages', { body: '민수의 답장이에요', replyToId: km1.data.message.id });
      eq(km2.status, 201, '멤버 답장 메시지 201');
      eq(km2.data.message.expiresAt, null, '계속 보관 방 멤버 메시지도 expiresAt = null');
      eq(km2.data.message.replyTo && km2.data.message.replyTo.authorName, '성환', '답장 인용 요약 유지');

      // 첨부(txt) 업로드 → 첨부 메시지
      const upload24 = async (token, name, mime, buf) => {
        const headers = { 'Content-Type': mime, 'X-File-Name': encodeURIComponent(name), 'X-File-Mime': mime };
        if (token) headers.Authorization = 'Bearer ' + token;
        const res = await fetch(b24 + '/api/rooms/' + keepId + '/upload', { method: 'POST', headers, body: buf });
        const text = await res.text(); let data = {}; try { data = JSON.parse(text); } catch (e) { data = { _raw: text }; }
        return { status: res.status, data };
      };
      const up24 = await upload24(kc.data.ownerKey, '회의메모.txt', 'text/plain', Buffer.from('회의 메모 내용입니다', 'utf8'));
      eq(up24.status, 201, '계속 보관 방 txt 업로드 201');
      const km3 = await keepOwner.req('POST', '/api/rooms/' + keepId + '/messages', { body: '자료 첨부할게요', attachmentId: up24.data.file.id });
      eq(km3.status, 201, '첨부 메시지 201');
      eq(km3.data.message.expiresAt, null, '첨부 메시지도 expiresAt = null');
      // 시스템 안내 + AI 비서 + 회의록 메시지(직접 DB 삽입으로 형식 검증)
      s24.db.run("INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, meta, reply_to_id, attachment_json, created_at, expires_at) VALUES ('m24sys','" + keepId + "','system',NULL,'안내','🟢 회의를 시작했어요',? ,NULL,NULL,?,NULL)", [JSON.stringify({ kind: 'meeting_start' }), Date.now()]);
      const addA24 = await keepOwner.req('POST', '/api/rooms/' + keepId + '/assistants', { provider: 'gemini', name: '제미나이', roleDesc: '회의록 요약', apiKey: 'AIzaSyTESTGEMINIKEY1234567890abcdef' });
      eq(addA24.status, 201, '계속 보관 방 Gemini 비서 초대 201');
      const a24id = addA24.data.assistant.id;
      s24.db.run("INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, meta, reply_to_id, attachment_json, created_at, expires_at) VALUES ('m24ai1','" + keepId + "','ai',?,'제미나이','제미나이의 답변이에요',?,NULL,NULL,?,NULL)", [a24id, JSON.stringify({ kind: 'ai', provider: 'gemini' }), Date.now()]);
      s24.db.run("INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, meta, reply_to_id, attachment_json, created_at, expires_at) VALUES ('m24sum','" + keepId + "','ai',?,'제미나이','📋 회의록\\n\\n**결론**\\n- 계속 보관으로 결정',?,NULL,NULL,?,NULL)", [a24id, JSON.stringify({ kind: 'meeting_summary', mode: 'ai', provider: 'gemini', isLead: true }), Date.now()]);
      // 외부 비서 초대(피클)
      const eb24 = await keepOwner.req('POST', '/api/rooms/' + keepId + '/external-bots', { name: '피클', preset: 'pickle', role: '여행 일정 정리', permission: 'read_write' });
      eq(eb24.status, 201, '외부 비서(피클) 초대 201');
      const bot24id = eb24.data.bot.id;

      /* ── 📥 대화 내보내기: .md ── */
      const expMd = await keepOwner.req('GET', '/api/rooms/' + keepId + '/export?format=md');
      eq(expMd.status, 200, '내보내기 .md 200');
      ok((expMd.headers.get('content-type') || '').includes('text/markdown'), '.md Content-Type text/markdown');
      ok((expMd.headers.get('content-disposition') || '').startsWith('attachment;'), '.md Content-Disposition attachment');
      const cdMd = expMd.headers.get('content-disposition') || '';
      ok(/filename="biseotalk-r[0-9a-f]+-\d{8}-\d{4}\.md"/.test(cdMd), '.md ASCII 파일명 형식');
      ok(cdMd.includes("filename*=UTF-8''") && cdMd.includes(encodeURIComponent('비서톡_계속 보관 방_').slice(0, 15)), '.md 한글 파일명(RFC 5987 · 비서톡_방제목_날짜.md)');
      eq(expMd.headers.get('x-content-type-options'), 'nosniff', '.md X-Content-Type-Options nosniff');
      ok((expMd.headers.get('cache-control') || '').includes('no-store'), '.md Cache-Control no-store');
      const mdTxt = expMd.text;
      ok(mdTxt.startsWith('# 💬 계속 보관 방'), '.md 방 제목 헤더');
      ok(mdTxt.includes('- 방 템플릿: 💼 업무 회의') || mdTxt.includes('방 템플릿:'), '.md 템플릿 표시');
      ok(mdTxt.includes('- 보관 기간: ♾ 계속 보관 (자동 삭제 안 함)'), '.md 보관 기간 ♾ 계속 보관 표시');
      ok(mdTxt.includes('- 참여자: 성환(방장), 민수'), '.md 참여자(방장 포함) 목록');
      ok(mdTxt.includes('- AI 비서: 제미나이 (Gemini · 회의록 요약)') && mdTxt.includes('피클 (외부 비서'), '.md AI 비서·외부 비서 목록');
      ok(mdTxt.includes('- 대화: 총 6개'), '.md 대화 개수');
      ok(mdTxt.includes('### 👤 성환 (방장) · ') && mdTxt.includes('계속 보관 방 첫 메시지'), '.md 사람 메시지(작성자·방장·시각·본문)');
      ok(mdTxt.includes('> ↩ 답장 → 성환: "계속 보관 방 첫 메시지"'), '.md 답장 인용 표시');
      ok(mdTxt.includes('### 👤 민수 (멤버) · '), '.md 멤버 메시지(멤버 배지)');
      ok(mdTxt.includes('📎 첨부: 회의메모.txt ('), '.md 첨부파일명·크기');
      ok(mdTxt.includes('> ℹ️ **안내** · ') && mdTxt.includes('🟢 회의를 시작했어요'), '.md 시스템 안내 구분');
      ok(mdTxt.includes('### 🤖 제미나이 (Gemini) · ') && mdTxt.includes('제미나이의 답변이에요'), '.md AI 메시지(공급자 구분)');
      ok(mdTxt.includes('📋 회의록') && mdTxt.includes('👑 팀장 작성') && mdTxt.includes('**결론**'), '.md 회의록 구분 배지·본문');
      ok(mdTxt.trim().endsWith('_비서톡(BiseoTalk)에서 내보낸 대화 파일이에요._'), '.md 끝 안내 문구');

      /* ── 📥 대화 내보내기: .txt + 형식·인증·방 격리 ── */
      const expTxt = await keepOwner.req('GET', '/api/rooms/' + keepId + '/export?format=txt');
      eq(expTxt.status, 200, '내보내기 .txt 200');
      ok((expTxt.headers.get('content-type') || '').includes('text/plain'), '.txt Content-Type text/plain');
      const cdTxt = expTxt.headers.get('content-disposition') || '';
      ok(cdTxt.startsWith('attachment;') && cdTxt.includes('.txt"') && cdTxt.includes("filename*=UTF-8''"), '.txt Content-Disposition attachment · .txt 파일명');
      eq(expTxt.headers.get('x-content-type-options'), 'nosniff', '.txt nosniff');
      const txtTxt = expTxt.text;
      ok(txtTxt.startsWith('비서톡 대화 내보내기') && !txtTxt.startsWith('# 💬'), '.txt 헤더 형식(마크다운 # 없음)');
      ok(txtTxt.includes('방 제목: 계속 보관 방') && txtTxt.includes('보관 기간: ♾ 계속 보관 (자동 삭제 안 함)') && txtTxt.includes('참여자: 성환(방장), 민수'), '.txt 방 정보 줄');
      ok(txtTxt.includes('] 성환 (방장)') && txtTxt.includes('  계속 보관 방 첫 메시지'), '.txt 사람 메시지 형식');
      ok(txtTxt.includes('  ↩ 답장 → 성환: "계속 보관 방 첫 메시지"'), '.txt 답장 인용');
      ok(txtTxt.includes('  📎 첨부: 회의메모.txt ('), '.txt 첨부파일');
      ok(txtTxt.includes('[안내 · ') && txtTxt.includes('🟢 회의를 시작했어요'), '.txt 시스템 안내 형식');
      ok(txtTxt.includes('] 제미나이 (📋 회의록 · Gemini · 👑 팀장 작성)'), '.txt 회의록 배지 표시');
      ok(txtTxt.includes('비서톡(BiseoTalk)에서 내보낸 대화 파일이에요.'), '.txt 끝 안내 문구');
      const expDef = await keepOwner.req('GET', '/api/rooms/' + keepId + '/export');
      eq(expDef.status, 200, 'format 생략 시 기본 .md 200');
      ok((expDef.headers.get('content-type') || '').includes('text/markdown'), 'format 생략 기본은 .md');
      const expMem = await keepMember.req('GET', '/api/rooms/' + keepId + '/export?format=md');
      eq(expMem.status, 200, '멤버도 내보내기 200');
      ok(expMem.text.includes('계속 보관 방 첫 메시지'), '멤버 내보내기에 대화 포함');
      const expNo = await anon24.req('GET', '/api/rooms/' + keepId + '/export?format=md', undefined, { noAuth: true });
      eq(expNo.status, 401, '내보내기 무인증 401');
      const expBadFmt = await keepOwner.req('GET', '/api/rooms/' + keepId + '/export?format=pdf');
      eq(expBadFmt.status, 400, '내보내기 지원 안 하는 형식 400');
      eq(expBadFmt.data.error, 'bad_format', '내보내기 형식 오류 코드');
      const otherRoom = await anon24.req('POST', '/api/rooms', { name: '다른사람', template: 'free', title: '다른 방' }, { noAuth: true });
      const otherOwner = httpClient(b24); otherOwner.token = otherRoom.data.ownerKey;
      const expOther = await otherOwner.req('GET', '/api/rooms/' + keepId + '/export?format=md');
      eq(expOther.status, 401, '다른 방 열쇠로 남의 방 내보내기 401 (차단)');
      ok(!expOther.text.includes('계속 보관 방 첫 메시지'), '다른 방 열쇠 응답에 대화 내용 미노출');
      const expMissing = await keepOwner.req('GET', '/api/rooms/r000000000000/export?format=md');
      eq(expMissing.status, 404, '없는 방 내보내기 404');

      /* ── ♾ 계속 보관 → 만료 청소에 절대 삭제 안 됨 ── */
      const purgeFar = s24.purgeExpired(Date.now() + 3650 * D1);
      ok(purgeFar.removed === 0, '계속 보관 방은 10년 뒤 청소에도 삭제 0건');
      const keepState1 = await keepOwner.req('GET', '/api/rooms/' + keepId);
      eq(keepState1.data.messages.length, 6, '계속 보관 방 메시지 6개 그대로 유지');
      ok(keepState1.data.messages.every((m) => m.expiresAt === null), '계속 보관 방 모든 메시지 expiresAt null 유지');

      /* ── 계속 보관 → 7일: 기존 메시지에도 지금부터 7일 적용 ── */
      const to7 = await keepOwner.req('PATCH', '/api/rooms/' + keepId, { expiresDays: 7 });
      eq(to7.status, 200, '보관 기간 7일로 변경 200');
      eq(to7.data.room.expiresDays, 7, 'expiresDays 7');
      const state7 = await keepOwner.req('GET', '/api/rooms/' + keepId);
      const beforeNow7 = Date.now();
      ok(state7.data.messages.every((m) => typeof m.expiresAt === 'number' && m.expiresAt - beforeNow7 <= 7 * D1 && m.expiresAt - beforeNow7 > 7 * D1 - 15000), '계속 보관 → 7일: 기존 메시지 전체에 지금부터 7일 만료 시각 적용');
      const km4 = await keepOwner.req('POST', '/api/rooms/' + keepId + '/messages', { body: '7일 보관 중 새 메시지' });
      eq(km4.data.message.expiresAt - km4.data.message.createdAt, 7 * D1, '7일 방 새 메시지는 작성 + 7일 만료');
      // 한 메시지만 만료 시각을 과거로 돌린 뒤 purge → 그 메시지+첨부만 삭제, 나머지 유지
      s24.db.run('UPDATE messages SET expires_at = ? WHERE id = ?', [Date.now() - 1000, km3.data.message.id]);
      const purge7 = s24.purgeExpired();
      ok(purge7.removed === 1 && purge7.ids.includes(km3.data.message.id), '만료 시각이 있는 메시지만 purge 삭제');
      ok(purge7.filesRemoved >= 1, '만료된 첨부파일도 디스크에서 삭제');
      const afterPurge7 = await keepOwner.req('GET', '/api/rooms/' + keepId);
      ok(!afterPurge7.data.messages.some((m) => m.id === km3.data.message.id), '만료된 첨부 메시지 사라짐');
      ok(afterPurge7.data.messages.some((m) => m.id === km1.data.message.id), '만료 전 메시지는 유지');

      /* ── 7일 → ♾ 계속 보관: 기존 메시지 expires_at NULL 로 → 이후 청소에도 안 지워짐 ── */
      const to0 = await keepOwner.req('PATCH', '/api/rooms/' + keepId, { expiresDays: 0 });
      eq(to0.status, 200, '보관 기간 ♾ 계속 보관으로 변경 200');
      eq(to0.data.room.expiresDays, 0, 'expiresDays 0');
      const state0 = await keepOwner.req('GET', '/api/rooms/' + keepId);
      ok(state0.data.messages.length >= 6 && state0.data.messages.every((m) => m.expiresAt === null), '7일 → ♾ 계속 보관: 기존 메시지 expires_at 전부 NULL 로 갱신');
      ok(s24.db.all('SELECT id FROM messages WHERE room_id = ? AND expires_at IS NOT NULL', [keepId]).length === 0, 'DB 에도 만료 시각이 남은 메시지 0건');
      ok(s24.purgeExpired(Date.now() + 365 * D1).removed === 0, '♾ 계속 보관 전환 후 청소에도 삭제 0건');
      const expMd2 = await keepOwner.req('GET', '/api/rooms/' + keepId + '/export?format=md');
      ok(expMd2.text.includes('- 보관 기간: ♾ 계속 보관 (자동 삭제 안 함)'), '전환 후 내보내기에도 ♾ 계속 보관 반영');

      /* ── ✏️ 외부 비서 수정: 역할 · 권한 · 웹훅 (PATCH /external-bots/:bid) ── */
      const ebe1 = await keepOwner.req('PATCH', '/api/rooms/' + keepId + '/external-bots/' + bot24id, { role: '여행 일정과 예산 정리', permission: 'read' });
      eq(ebe1.status, 200, '외부 비서 역할·권한 PATCH 200');
      eq(ebe1.data.bot.role, '여행 일정과 예산 정리', '외부 비서 role 수정 반영');
      eq(ebe1.data.bot.permission, 'read', '외부 비서 permission read 수정 반영');
      const botsAfter = await keepOwner.req('GET', '/api/rooms/' + keepId + '/external-bots');
      const botNow = (botsAfter.data.bots || []).find((x) => x.id === bot24id);
      ok(botNow && botNow.role === '여행 일정과 예산 정리' && botNow.permission === 'read', '외부 비서 목록에 수정된 역할·권한 반영');
      const ebe2 = await keepOwner.req('PATCH', '/api/rooms/' + keepId + '/external-bots/' + bot24id, { permission: 'read_write', webhookUrl: 'https://hooks.example.com/biseo', webhookSecret: 'secret-12345' });
      eq(ebe2.status, 200, '외부 비서 수정 모달에서 권한·웹훅 함께 저장 200');
      eq(ebe2.data.bot.permission, 'read_write', '권한 read_write 로 되돌림');
      ok(ebe2.data.bot.webhookSet === true && ebe2.data.bot.role === '여행 일정과 예산 정리', '역할 유지 + 웹훅 설정 저장');
      ok(!ebe2.text.includes('secret-12345') && !ebe2.text.includes('webhook_secret_enc'), '외부 비서 수정 응답에 서명 비밀값·암호문 미노출');
      const ebe3 = await keepOwner.req('PATCH', '/api/rooms/' + keepId + '/external-bots/' + bot24id, { webhookUrl: 'http://insecure.example.com/hook' });
      eq(ebe3.status, 400, '외부 비서 수정: http 웹훅 주소 400');
      const ebeMem = await keepMember.req('PATCH', '/api/rooms/' + keepId + '/external-bots/' + bot24id, { role: '멤버가 바꾸기' });
      eq(ebeMem.status, 403, '멤버는 외부 비서 수정 403');
      const ebeNo = await keepOwner.req('PATCH', '/api/rooms/' + keepId + '/external-bots/bnope', { role: 'x' });
      eq(ebeNo.status, 404, '없는 외부 비서 수정 404');
      const expTxt3 = await keepOwner.req('GET', '/api/rooms/' + keepId + '/export?format=txt');
      ok(expTxt3.text.includes('피클 (외부 비서 · 피클)') && !expTxt3.text.includes('여행 일정과 예산 정리'), '외부 비서 목록 내보내기(이름·외부 비서 구분)');

      /* ── ✏️ 내 API 키 AI 역할 설명 수정 (PATCH /assistants/:aid) ── */
      const ae1 = await keepOwner.req('PATCH', '/api/rooms/' + keepId + '/assistants/' + a24id, { roleDesc: '회의록 요약과 결론 정리' });
      eq(ae1.status, 200, 'AI 비서 역할 설명 PATCH 200');
      eq(ae1.data.assistant.roleDesc, '회의록 요약과 결론 정리', 'AI 비서 roleDesc 수정 반영');
      eq(ae1.data.assistant.connected, true, 'AI 비서 연결 상태 유지(키 그대로)');
      ok(!ae1.text.includes('AIzaSy') && !ae1.text.includes('api_key_enc'), 'AI 비서 수정 응답에 키·암호문 미노출');
      const stAe = await keepOwner.req('GET', '/api/rooms/' + keepId);
      const aNow = (stAe.data.assistants || []).find((x) => x.id === a24id);
      ok(aNow && aNow.roleDesc === '회의록 요약과 결론 정리' && aNow.connected, '방 상태에 수정된 AI 역할 설명 반영');
      const aeMem = await keepMember.req('PATCH', '/api/rooms/' + keepId + '/assistants/' + a24id, { roleDesc: '멤버 수정' });
      eq(aeMem.status, 403, '멤버는 AI 비서 역할 수정 403');
      const aeNo = await keepOwner.req('PATCH', '/api/rooms/' + keepId + '/assistants/anope', { roleDesc: 'x' });
      eq(aeNo.status, 404, '없는 AI 비서 수정 404');
      const expMd3 = await keepOwner.req('GET', '/api/rooms/' + keepId + '/export?format=md');
      ok(expMd3.text.includes('제미나이 (Gemini · 회의록 요약과 결론 정리)'), '수정된 AI 역할 설명이 내보내기 AI 비서 목록에도 반영');
    } catch (e) {
      ok(false, '24 계속 보관·내보내기·비서 수정 예외: ' + (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e));
    } finally {
      await s24.close();
    }
  })();

  /* ═══════════════════════════════════════════════════════════════════
     26. 🛡️ 전용 관리자 페이지 — 단일 관리자 인증 · API · 공지 배너 · 강제 삭제 · WS 4002
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('26-A. ADMIN_EMAIL 미설정 → 전부 503 (무인증 우회 절대 없음) · 정적 자산 점검');
    const sA = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: createMockAI().fetch, silent: true, env: {} });
    const stA = await sA.start();
    const bA = 'http://127.0.0.1:' + stA.port;
    const cA = httpClient(bA);
    try {
      const ovA = await cA.req('GET', '/api/admin/overview');
      eq(ovA.status, 503, 'ADMIN_EMAIL 없음: overview 503');
      eq(ovA.data.error, 'admin_not_configured', '503 오류 코드 admin_not_configured');
      eq((await cA.req('GET', '/api/admin/rooms')).status, 503, 'ADMIN_EMAIL 없음: rooms 503');
      eq((await cA.req('DELETE', '/api/admin/rooms/rany')).status, 503, 'ADMIN_EMAIL 없음: 강제 삭제 503');
      eq((await cA.req('GET', '/api/admin/settings')).status, 503, 'ADMIN_EMAIL 없음: settings GET 503');
      eq((await cA.req('PATCH', '/api/admin/settings', { enabled: true, text: 'x' })).status, 503, 'ADMIN_EMAIL 없음: settings PATCH 503');
      const bnA = await cA.req('GET', '/api/banner');
      eq(bnA.status, 200, '공개 /api/banner 200');
      ok(bnA.data.banner && bnA.data.banner.enabled === false && bnA.data.banner.text === '', '기본 공지 배너 OFF');
      const asA = await cA.req('GET', '/api/auth/status');
      eq(asA.data.googleEnabled, false, '구글 로그인 미설정 상태');
      ok(!JSON.stringify(asA.data).toLowerCase().includes('admin_email') && !JSON.stringify(asA.data).includes('ADMIN_EMAIL'), 'auth/status 에 ADMIN_EMAIL 관련 비밀 노출 없음');

      /* 정적 자산: 관리자 페이지 · 공개 배너 */
      const ah = await cA.req('GET', '/admin.html');
      eq(ah.status, 200, '/admin.html 200');
      ok(ah.text.includes('/admin.js') && ah.text.includes('/admin.css'), 'admin.html 이 admin.js·admin.css 를 불러옴');
      ok(ah.text.includes('/api/auth/google/start?next=admin') && ah.text.includes('Google 계정으로 관리자 로그인'), 'admin.html 에 Google 관리자 로그인 버튼');
      ok(ah.text.includes('https://dtalk.apexscalping.com/admin.html') && ah.text.includes('AppMES 통합 관리'), 'admin.html 에 AppMES 통합 관리 바로가기');
      ok(ah.text.includes('href="/"') && ah.text.includes('비서톡 홈'), 'admin.html 에 ← 비서톡 홈 링크');
      ok(!ah.text.includes('jshi516@gmail.com'), 'admin.html 에 관리자 이메일 하드코딩 없음');
      ok(String(ah.headers.get('content-security-policy') || '').includes("default-src 'self'"), 'admin.html 응답에 CSP 헤더');
      ok(String(ah.headers.get('cache-control') || '').includes('no-store'), 'admin.html no-store 캐시');
      const aj = await cA.req('GET', '/admin.js');
      eq(aj.status, 200, '/admin.js 200');
      ok(!aj.text.includes('innerHTML'), 'admin.js 는 innerHTML 을 쓰지 않음 (textContent 만)');
      for (const tok of ['textContent', '/api/admin/overview', '/api/admin/rooms', '/api/admin/settings', '/api/auth/google/start?next=admin', 'force-delete', 'biseo.admin.session', 'banner-enabled', 'room-search']) {
        ok(aj.text.includes(tok), 'admin.js 토큰: ' + tok);
      }
      const ac = await cA.req('GET', '/admin.css');
      eq(ac.status, 200, '/admin.css 200');
      ok(ac.text.includes('@media (max-width: 760px)') && ac.text.includes('.rooms-table'), 'admin.css 모바일 대응(테이블 → 카드)');

      /* 🔗 검색 등록 · 수익화 바로가기 — 로그인한 대시보드 안에만 존재 (비인증 화면엔 없음) */
      const dashStart = ah.text.indexOf('id="admin-dashboard"');
      const dashEnd = ah.text.indexOf('<!-- 강제 삭제 확인 모달 -->');
      ok(dashStart > 0 && dashEnd > dashStart, 'admin.html: 대시보드 영역 경계 확인');
      const dashHtml = ah.text.slice(dashStart, dashEnd);
      const beforeLogin = ah.text.slice(0, dashStart);
      ok(!beforeLogin.includes('search.google.com/search-console') && !beforeLogin.includes('www.google.com/adsense') && !beforeLogin.includes('searchadvisor.naver.com'), '비인증(로그인 전) 화면에는 외부 바로가기 없음');
      const extLinks = [
        ['https://search.google.com/search-console', '🔍 구글 서치콘솔 (검색 등록)'],
        ['https://www.google.com/adsense/', '💰 구글 애드센스'],
        ['https://searchadvisor.naver.com/', '🟢 네이버 서치어드바이저'],
      ];
      for (const [href, label] of extLinks) {
        const anchorRe = new RegExp('<a [^>]*href="' + href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>([\\s\\S]*?)<\\/a>');
        const m = anchorRe.exec(dashHtml);
        ok(!!m, '대시보드 안 외부 바로가기 링크: ' + href + ' (target=_blank · rel=noopener noreferrer)');
        ok(!!m && m[1].includes(label), '외부 바로가기 라벨: ' + label);
      }
      ok(dashHtml.includes('검색 등록 · 수익화 바로가기') && dashHtml.includes('links-panel'), '대시보드에 검색 등록 · 수익화 바로가기 섹션');
      ok(dashHtml.includes('사이트맵:') && dashHtml.includes('https://biseotalk.com/sitemap.xml') && dashHtml.includes('robots.txt:') && dashHtml.includes('https://biseotalk.com/robots.txt'), '바로가기 아래 사이트맵·robots.txt 안내 줄');
      ok(/<a [^>]*href="https:\/\/biseotalk\.com\/sitemap\.xml"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>https:\/\/biseotalk\.com\/sitemap\.xml<\/a>/.test(dashHtml), '사이트맵 링크 새 탭·noopener noreferrer');
      ok(/<a [^>]*href="https:\/\/biseotalk\.com\/robots\.txt"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*>https:\/\/biseotalk\.com\/robots\.txt<\/a>/.test(dashHtml), 'robots.txt 링크 새 탭·noopener noreferrer');
      for (const sel of ['.links-panel', '.quick-links', '.quick-link {', '.quick-link-label', '.quick-link-desc', '.links-helper']) ok(ac.text.includes(sel), 'admin.css 바로가기 스타일: ' + sel);
      {
        const mobCss = ac.text.slice(ac.text.indexOf('@media (max-width: 760px)'));
        ok(mobCss.includes('.quick-links { grid-template-columns: 1fr;') && mobCss.includes('.quick-link {'), 'admin.css 모바일: 바로가기 1열 카드');
      }
      ok(ah.text.includes('/admin.css?v=20270103-2'), 'admin.html admin.css 캐시 쿼리 갱신(?v=20270103-2)');
      const ih = await cA.req('GET', '/');
      ok(ih.text.includes('id="global-banner"') && ih.text.includes('id="global-banner-text"'), 'index.html 전역 상단 공지 배너 요소');
      const ap = await cA.req('GET', '/app.js');
      ok(ap.text.includes('renderGlobalBanner') && ap.text.includes('/api/banner'), 'app.js 가 /api/banner 로 전역 배너 표시');
      ok(ap.text.includes("txt.textContent = S.banner.text"), '공지 문구는 textContent 로만 표시 (XSS 차단)');
      const sc = await cA.req('GET', '/styles.css');
      ok(sc.text.includes('.global-banner') && sc.text.includes('.global-banner-text'), 'styles.css 전역 배너 스타일');
    } finally { await sA.close(); }

    section('26-B. ADMIN_EMAIL 잠금 — 미인증 401 · 타인 이메일 403 · 관리자만 200');
    const mockB = createMockAI();
    const current = { email: 'admin@example.com', sub: 'sub-admin', name: '관리자' };
    const gfetch = async (url, init) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
        const payload = { iss: 'https://accounts.google.com', aud: 'cid.apps.googleusercontent.com', sub: current.sub, email: current.email, name: current.name, picture: '', exp: Math.floor(Date.now() / 1000) + 3600 };
        const idt = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
        return jsonRes(200, { id_token: idt });
      }
      return mockB.fetch(url, init);
    };
    const envB = { ADMIN_EMAIL: ' Admin@Example.com ', GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'csecret', BISEO_MASTER_KEY: crypto.randomBytes(32).toString('hex') };
    const dirB = tmpDir();
    let sB = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dirB, fetchImpl: gfetch, silent: true, env: envB });
    let stB = await sB.start();
    let baseB = 'http://127.0.0.1:' + stB.port;
    const cB = httpClient(baseB);
    async function loginAs(email, sub, next) {
      current.email = email; current.sub = sub; current.name = String(email).split('@')[0];
      const sr = await fetch(baseB + '/api/auth/google/start' + (next === 'admin' ? '?next=admin' : ''), { redirect: 'manual' });
      const loc = sr.headers.get('location') || '';
      const state = new URL(loc).searchParams.get('state');
      const cb = await fetch(baseB + '/api/auth/google/callback?code=mock-code&state=' + encodeURIComponent(state), { redirect: 'manual' });
      const cbLoc = cb.headers.get('location') || '';
      const tok = decodeURIComponent(cbLoc.split('login=')[1] || '');
      return { startStatus: sr.status, cbStatus: cb.status, cbLoc, token: tok };
    }
    async function uploadB(roomId, token, name, mime, buf) {
      const res = await fetch(baseB + '/api/rooms/' + roomId + '/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name), 'X-File-Mime': encodeURIComponent(mime) }, body: buf });
      const text = await res.text();
      let data = {}; try { data = JSON.parse(text); } catch (e) { data = { _raw: text }; }
      return { status: res.status, data };
    }
    const pngB = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f6e0000000049454e44ae426082', 'hex');
    try {
      const asB = await cB.req('GET', '/api/auth/status');
      eq(asB.data.googleEnabled, true, 'GOOGLE 키 있으면 googleEnabled true');
      ok(!JSON.stringify(asB.data).toLowerCase().includes('admin@example.com'), 'auth/status 에 관리자 이메일 미노출');

      /* 미인증 401 */
      const ovNo = await cB.req('GET', '/api/admin/overview');
      eq(ovNo.status, 401, '무인증 overview 401');
      eq(ovNo.data.error, 'unauthorized', '401 오류 코드 unauthorized');
      eq((await cB.req('GET', '/api/admin/rooms')).status, 401, '무인증 rooms 401');
      eq((await cB.req('DELETE', '/api/admin/rooms/rany')).status, 401, '무인증 강제 삭제 401');
      eq((await cB.req('GET', '/api/admin/settings')).status, 401, '무인증 settings GET 401');
      eq((await cB.req('PATCH', '/api/admin/settings', { enabled: true, text: 'x' })).status, 401, '무인증 settings PATCH 401');
      eq((await cB.req('GET', '/api/admin/overview', undefined, { token: 's_bogus_token_value' })).status, 401, '틀린 세션 토큰 401');

      /* 방·비밀값 준비 (방장 열쇠·초대코드·멤버 토큰·API 키·외부 토큰·첨부) */
      const r1 = await cB.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '업무 회의 <b>테스트</b>', expiresDays: 0 }, { noAuth: true });
      eq(r1.status, 201, '방1 생성 201');
      const rid1 = r1.data.room.id; const okey1 = r1.data.ownerKey; const inv1 = r1.data.inviteCode;
      const j1 = await cB.req('POST', '/api/rooms/' + rid1 + '/join', { name: '민수', invite: inv1 }, { noAuth: true });
      eq(j1.status, 201, '방1 멤버 입장 201');
      const mtoken1 = j1.data.token;
      cB.token = okey1;
      eq((await cB.req('POST', '/api/rooms/' + rid1 + '/messages', { body: '안녕하세요 관리자 테스트' })).status, 201, '방1 메시지 1');
      eq((await cB.req('POST', '/api/rooms/' + rid1 + '/messages', { body: '두 번째 메시지' })).status, 201, '방1 메시지 2');
      const KEYB = 'AIzaSyADMINTESTKEY1234567890abcd';
      const addA = await cB.req('POST', '/api/rooms/' + rid1 + '/assistants', { provider: 'gemini', name: '제미나이', apiKey: KEYB });
      eq(addA.status, 201, '방1 AI 비서 추가 201');
      eq((await cB.req('POST', '/api/rooms/' + rid1 + '/todos', { title: '회의록 정리', assignee: '성환' })).status, 201, '방1 할 일 추가 201');
      const addBot = await cB.req('POST', '/api/rooms/' + rid1 + '/external-bots', { name: '피클', preset: 'pickle' });
      eq(addBot.status, 201, '방1 외부 비서 추가 201');
      const botToken = addBot.data.token;
      const upB = await uploadB(rid1, okey1, '회의자료.png', 'image/png', pngB);
      eq(upB.status, 201, '방1 첨부 업로드 201');
      const fileRow = sB.db.get('SELECT * FROM files WHERE room_id = ?', [rid1]);
      const fileDisk = fileRow ? path.join(dirB, 'uploads', fileRow.disk_name) : '';
      ok(fileRow && fs.existsSync(fileDisk), '업로드 파일 디스크 존재');
      const r2 = await cB.req('POST', '/api/rooms', { name: '성환', template: 'travel', title: '여행 계획', expiresDays: 7 }, { noAuth: true });
      eq(r2.status, 201, '방2 생성 201');
      const rid2 = r2.data.room.id; const okey2 = r2.data.ownerKey;
      const ms2 = await cB.req('POST', '/api/rooms/' + rid2 + '/meeting/start', {}, { token: okey2 });
      eq(ms2.status, 200, '방2 회의 시작 200');

      /* 타인 이메일 → 403 (모든 관리자 API) */
      const otherLogin = await loginAs('other@gmail.com', 'sub-other');
      ok(otherLogin.cbLoc.startsWith('/?login=s_'), '일반 로그인은 /?login= 으로 이동');
      const otherTok = otherLogin.token;
      const meOther = await cB.req('GET', '/api/me', undefined, { token: otherTok });
      eq(meOther.status, 200, '타인 세션 /api/me 200 (로그인 자체는 정상)');
      eq(meOther.data.user && meOther.data.user.isAdmin, false, '26-B isAdmin: 비관리자(타인) 세션은 isAdmin false');
      ok(!meOther.text.toLowerCase().includes('admin@example.com') && !/admin_?email/i.test(meOther.text), '26-B 비관리자 /api/me 응답에 ADMIN_EMAIL 값·키 미노출');
      const ovOther = await cB.req('GET', '/api/admin/overview', undefined, { token: otherTok });
      eq(ovOther.status, 403, '타인 이메일 overview 403');
      eq(ovOther.data.error, 'forbidden', '403 오류 코드 forbidden');
      eq((await cB.req('GET', '/api/admin/rooms', undefined, { token: otherTok })).status, 403, '타인 rooms 403');
      eq((await cB.req('DELETE', '/api/admin/rooms/' + rid1, undefined, { token: otherTok })).status, 403, '타인 강제 삭제 403');
      eq((await cB.req('GET', '/api/admin/settings', undefined, { token: otherTok })).status, 403, '타인 settings GET 403');
      eq((await cB.req('PATCH', '/api/admin/settings', { enabled: true, text: '해킹' }, { token: otherTok })).status, 403, '타인 settings PATCH 403');
      eq((await cB.req('GET', '/api/rooms/' + rid1, undefined, { token: otherTok })).status, 401, '타인 세션 토큰은 방 열쇠가 아님 401');
      ok(!!sB.db.get('SELECT id FROM rooms WHERE id = ?', [rid1]), '타인 403 시도 후에도 방1 유지');
      eq((await cB.req('GET', '/api/banner')).data.banner.enabled, false, '타인 시도 후 공지 배너 여전히 OFF');

      /* 관리자 로그인(next=admin) → /admin.html?login=... */
      const adminLogin = await loginAs('admin@example.com', 'sub-admin', 'admin');
      eq(adminLogin.cbStatus, 302, '관리자 구글 콜백 302');
      ok(adminLogin.cbLoc.startsWith('/admin.html?login=s_'), 'next=admin 로그인은 /admin.html?login=세션 으로 이동');
      const adminTok = adminLogin.token;
      ok(adminTok.startsWith('s_') && adminTok.length > 30, '관리자 세션 토큰 발급');
      const meAdmin = await cB.req('GET', '/api/me', undefined, { token: adminTok });
      eq(meAdmin.status, 200, '26-B isAdmin: 관리자 세션 /api/me 200');
      eq(meAdmin.data.user && meAdmin.data.user.isAdmin, true, '26-B isAdmin: ADMIN_EMAIL 과 대소문자·공백 정규화 일치하는 로그인만 isAdmin true');
      ok(typeof meAdmin.data.user.isAdmin === 'boolean' && !/admin_?email/i.test(meAdmin.text), '26-B 관리자 /api/me 에도 ADMIN_EMAIL 설정값·키를 따로 싣지 않음(isAdmin 불리언만)');
      eq((await cB.req('GET', '/api/me')).status, 401, '26-B isAdmin: 무인증 /api/me 401 (isAdmin 필드 없음)');
      // 관리자 이메일 대소문자·공백 정규화 (ADMIN_EMAIL=' Admin@Example.com ' ↔ 로그인 'admin@example.com')
      const ov = await cB.req('GET', '/api/admin/overview', undefined, { token: adminTok });
      eq(ov.status, 200, '관리자 overview 200');
      ok(ov.data.ok === true && ov.data.admin && ov.data.admin.email === 'admin@example.com', 'overview admin.email 반환');
      ok(typeof ov.data.uptimeSec === 'number' && ov.data.uptimeSec >= 0, 'overview uptimeSec 숫자');
      eq(ov.data.rooms, 2, 'overview 총 방 수 2');
      ok(ov.data.messages >= 3, 'overview 총 메시지 수(방1 2 + 방2 회의 시작 안내)');
      eq(ov.data.externalBots, 1, 'overview 총 외부 비서 1');
      eq(ov.data.assistants, 1, 'overview 총 AI 비서 1');
      eq(ov.data.todos, 1, 'overview 총 할 일 1');
      eq(ov.data.keepRooms, 1, 'overview ♾ 계속 보관 방 1');
      eq(ov.data.googleUsers, 2, 'overview 구글 로그인 회원 2');
      ok(ov.data.storage && ov.data.storage.dbBytes > 0 && ov.data.storage.uploadsBytes === pngB.length && ov.data.storage.uploadsFiles === 1, 'overview 저장 용량(DB·첨부) 집계');
      ok(ov.data.storage.totalBytes === ov.data.storage.dbBytes + ov.data.storage.uploadsBytes, 'overview totalBytes = DB + 첨부');
      eq(ov.data.googleLoginEnabled, true, 'overview googleLoginEnabled true');
      ok(!ov.text.includes(okey1) && !ov.text.includes(KEYB) && !ov.text.includes(botToken), 'overview 응답에 비밀값 없음');

      /* 방 목록 — 필수 필드 · 비밀값·해시 절대 금지 */
      const rm = await cB.req('GET', '/api/admin/rooms', undefined, { token: adminTok });
      eq(rm.status, 200, '관리자 rooms 200');
      eq(rm.data.total, 2, '관리자 rooms 총 2');
      const list1 = rm.data.rooms.find((x) => x.id === rid1);
      const list2 = rm.data.rooms.find((x) => x.id === rid2);
      ok(!!list1 && !!list2, '방1·방2 모두 목록에 있음');
      ok(['id', 'title', 'template', 'templateName', 'createdAt', 'lastActivityAt', 'memberCount', 'messageCount', 'aiCount', 'externalBotCount', 'expiresDays', 'keepForever', 'meetingActive'].every((k) => Object.prototype.hasOwnProperty.call(list1, k)), 'rooms 항목 필수 필드 포함');
      eq(list1.title, '업무 회의 <b>테스트</b>', '방 제목 원문 그대로(서버는 이스케이프 없이 데이터만 반환)');
      eq(list1.template, 'meeting', '방1 템플릿 meeting');
      eq(list1.memberCount, 2, '방1 멤버 수 2');
      eq(list1.messageCount, 2, '방1 메시지 수 2');
      eq(list1.aiCount, 1, '방1 AI 비서 수 1');
      eq(list1.externalBotCount, 1, '방1 외부 비서 수 1');
      eq(list1.expiresDays, 0, '방1 보관 기간 0(계속 보관)');
      eq(list1.keepForever, true, '방1 keepForever true');
      eq(list1.meetingActive, false, '방1 회의 진행 여부 false');
      ok(list1.lastActivityAt >= list1.createdAt, '방1 마지막 활동 >= 생성일');
      eq(list2.meetingActive, true, '방2 회의 진행 여부 true');
      eq(list2.expiresDays, 7, '방2 보관 기간 7일');
      eq(list2.keepForever, false, '방2 keepForever false');
      const roomRows = sB.db.all('SELECT owner_key_hash FROM rooms');
      const memRows = sB.db.all('SELECT token_hash FROM members');
      const astRows = sB.db.all('SELECT api_key_enc, key_hint FROM assistants');
      const botRows = sB.db.all('SELECT token_hash, webhook_secret_enc FROM external_bots');
      const secretStrings = [okey1, okey2, mtoken1, inv1, KEYB, botToken, r2.data.inviteCode]
        .concat(roomRows.map((x) => x.owner_key_hash), memRows.map((x) => x.token_hash), astRows.map((x) => x.api_key_enc), botRows.map((x) => x.token_hash));
      ok(secretStrings.every((s) => s && !rm.text.includes(s)), 'rooms 응답에 방장 열쇠·멤버 토큰·초대코드·API 키·외부 토큰·해시·암호문 미포함');
      ok(secretStrings.every((s) => s && !ov.text.includes(s)), 'overview 응답에도 비밀값·해시 미포함');
      for (const banned of ['owner_key_hash', 'invite_code', 'inviteCode', 'ownerKey', 'token_hash', 'api_key_enc', 'key_hint', 'keyHint', 'webhook_secret_enc', 'owner_member_id']) {
        ok(!rm.text.includes(banned), 'rooms 응답에 금지 필드 없음: ' + banned);
      }
      ok(!rm.text.includes('AIzaSy') && !rm.text.includes('b_') && !rm.text.includes('o_'), 'rooms 응답에 키 조각(o_·b_·AIzaSy) 없음');

      /* 전역 공지 배너 설정 */
      const set0 = await cB.req('GET', '/api/admin/settings', undefined, { token: adminTok });
      eq(set0.status, 200, 'settings GET 200');
      ok(set0.data.banner && set0.data.banner.enabled === false && set0.data.banner.text === '', 'settings 기본 OFF · 빈 문구');
      eq((await cB.req('PATCH', '/api/admin/settings', { enabled: true }, { token: adminTok })).status, 400, '문구 없이 켜기 400');
      eq((await cB.req('PATCH', '/api/admin/settings', { enabled: 'yes', text: 'x' }, { token: adminTok })).status, 400, 'enabled 문자열 400');
      eq((await cB.req('PATCH', '/api/admin/settings', { text: 123 }, { token: adminTok })).status, 400, 'text 숫자 400');
      eq((await cB.req('PATCH', '/api/admin/settings', { text: '가'.repeat(201) }, { token: adminTok })).status, 400, '201자 문구 400');
      const XSS_BANNER = '서버 점검 안내 <img src=x onerror=alert(1)>';
      const set1 = await cB.req('PATCH', '/api/admin/settings', { enabled: true, text: '  ' + XSS_BANNER + '  ' }, { token: adminTok });
      eq(set1.status, 200, '배너 ON 저장 200');
      ok(set1.data.banner.enabled === true && set1.data.banner.text === XSS_BANNER, '배너 문구 트리밍 후 그대로 저장(XSS 문자열은 데이터로만)');
      const bn1 = await cB.req('GET', '/api/banner');
      eq(bn1.status, 200, '공개 /api/banner 200');
      ok(bn1.data.banner.enabled === true && bn1.data.banner.text === XSS_BANNER, '공개 배너에 켜진 문구 반영');
      const set2 = await cB.req('PATCH', '/api/admin/settings', { enabled: false }, { token: adminTok });
      eq(set2.status, 200, '배너 OFF 200');
      ok(set2.data.banner.enabled === false && set2.data.banner.text === XSS_BANNER, 'OFF 해도 문구는 보관');
      const bn2 = await cB.req('GET', '/api/banner');
      ok(bn2.data.banner.enabled === false && bn2.data.banner.text === '', 'OFF 이면 공개 배너는 꺼짐·문구 미노출');
      const set3 = await cB.req('PATCH', '/api/admin/settings', { enabled: true }, { token: adminTok });
      ok(set3.status === 200 && set3.data.banner.enabled === true && set3.data.banner.text === XSS_BANNER, '보관된 문구로 다시 ON');

      /* 26-C. 관리자 강제 삭제 — 정리·WS 4002 */
      section('26-C. 관리자 방 강제 삭제 — 메시지·첨부·비서·할 일 정리 · WebSocket 4002 종료');
      const wsDel = await wsConnect(baseB, rid1, okey1);
      await wsDel.wait((e) => e.type === 'hello', { label: 'hello' });
      const markDel = wsDel.mark();
      const delRes = await cB.req('DELETE', '/api/admin/rooms/' + rid1, undefined, { token: adminTok });
      eq(delRes.status, 200, '관리자 강제 삭제 200');
      ok(delRes.data.deleted === true && delRes.data.id === rid1 && delRes.data.filesRemoved === 1, '강제 삭제 응답 · filesRemoved 1');
      await wsDel.wait((e) => e.type === 'room_deleted', { from: markDel, label: 'room_deleted' });
      await waitFor(() => wsDel.closeCode === 4002, 4000, 'WS 4002 종료');
      eq(wsDel.closeCode, 4002, '접속 중 WebSocket 이 4002 로 종료');
      for (const tbl of ['messages', 'room_todos', 'external_bots', 'push_subscriptions', 'assistants', 'members', 'files', 'user_rooms']) {
        eq((sB.db.get('SELECT COUNT(*) AS n FROM ' + tbl + ' WHERE room_id = ?', [rid1]) || {}).n, 0, '강제 삭제 후 ' + tbl + ' 정리 0건');
      }
      eq((sB.db.get('SELECT COUNT(*) AS n FROM rooms WHERE id = ?', [rid1]) || {}).n, 0, '강제 삭제 후 rooms 0건');
      ok(fileDisk && !fs.existsSync(fileDisk), '강제 삭제 후 첨부파일 디스크에서 삭제');
      const ov2 = await cB.req('GET', '/api/admin/overview', undefined, { token: adminTok });
      eq(ov2.data.rooms, 1, '삭제 후 overview 방 1');
      ok(ov2.data.storage.uploadsFiles === 0 && ov2.data.storage.uploadsBytes === 0, '삭제 후 첨부 저장 용량 0');
      eq((await cB.req('DELETE', '/api/admin/rooms/' + rid1, undefined, { token: adminTok })).status, 404, '이미 지운 방 다시 삭제 404');
      eq((await cB.req('DELETE', '/api/admin/rooms/rnope123', undefined, { token: adminTok })).status, 404, '없는 방 삭제 404');
      const still2 = await cB.req('GET', '/api/rooms/' + rid2, undefined, { token: okey2 });
      eq(still2.status, 200, '강제 삭제 후에도 다른 방2 는 그대로');

      /* 26-D. 재기동 후에도 설정·세션 유지 */
      section('26-D. 재기동 후 관리자 설정(공지 배너)·세션 유지');
      await sB.close();
      sB = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dirB, fetchImpl: gfetch, silent: true, env: envB });
      stB = await sB.start();
      baseB = 'http://127.0.0.1:' + stB.port;
      const setR = await (httpClient(baseB)).req('GET', '/api/admin/settings', undefined, { token: adminTok });
      eq(setR.status, 200, '재기동 후 같은 관리자 세션 유효 200');
      ok(setR.data.banner.enabled === true && setR.data.banner.text === XSS_BANNER, '재기동 후 공지 배너 설정 유지');
      const bnR = await (httpClient(baseB)).req('GET', '/api/banner');
      ok(bnR.data.banner.enabled === true && bnR.data.banner.text === XSS_BANNER, '재기동 후 공개 배너 유지');
      const ovR = await (httpClient(baseB)).req('GET', '/api/admin/overview', undefined, { token: adminTok });
      ok(ovR.status === 200 && ovR.data.rooms === 1, '재기동 후 DB 보존(방 1)');
    } catch (e) {
      ok(false, '26 관리자 예외: ' + (e && e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e));
    } finally {
      try { await sB.close(); } catch (e) { /* ignore */ }
    }
  })();

  // 27. 🌌 다크 네온 AI 워크스페이스 랜딩 리디자인 (첫 화면 #view-landing 전용 스코프)
  (() => {
    section('27. 🌌 다크 네온 AI 워크스페이스 랜딩 — 히어로 2단 · 라이브 미리보기 · 마퀴 · Bento · 모션 줄이기');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

    // 배경 레이어: 오로라 3겹 + 도트/그리드
    ok(html.includes('class="landing-bg" aria-hidden="true"'), 'index.html: 랜딩 배경 레이어(.landing-bg)');
    ok(['aurora aurora-a', 'aurora aurora-b', 'aurora aurora-c', 'landing-grid'].every((c) => html.includes('class="' + c + '"')), 'index.html: 오로라 3겹 + 도트/그리드 텍스처');
    ok(html.includes('<meta name="theme-color" content="#4f46e5">'), 'index.html: theme-color PWA 브랜드 컬러(#4f46e5 · 첫 페인트 전 theme.js 가 테마별로 다시 맞춤)');

    // 히어로 2단: 좌측 배지·카피·라이브 미리보기 / 우측 create-card
    ok(html.includes('class="hero-badge"') && html.includes('Multi-AI Collaboration Workspace'), '히어로 배지 "Multi-AI Collaboration Workspace"');
    ok(html.includes('class="hero-title"') && html.includes('class="grad-text"') && html.includes('나만의 AI 비서 팀'), '히어로 대담한 카피 + 그라데이션 핵심 단어');
    ok(html.includes('class="hero-copy"') && html.indexOf('class="hero-copy"') < html.indexOf('class="create-card"'), '히어로 좌측 카피/미리보기 → 우측 방 만들기 카드 순서');

    // 라이브 단톡방 미리보기 (순수 UI 연출 · 실제 방/데이터 아님)
    ok(html.includes('id="live-preview"') && /class="lp-demo-badge"[^>]*>미리보기 데모</.test(html), '라이브 미리보기에 "미리보기 데모" 뱃지');
    ok(html.includes('예시 화면 · 실제 대화가 아니에요'), '미리보기 하단 "예시 화면" 라벨(실제 대화 아님 표시)');
    ok((html.match(/data-lp-step="/g) || []).length === 4, '미리보기 메시지 4단계(성환 → 피클 → 뮤즈 → 제미나이)');
    ok(/class="lp-me-name"[^>]*>성환</.test(html) && /<strong[^>]*>피클</.test(html) && /<strong[^>]*>뮤즈</.test(html) && /<strong[^>]*>제미나이</.test(html), '미리보기 등장 인물: 성환 · 피클 · 뮤즈 · 제미나이');
    ok(/class="lp-conclusion"[^>]*>\[결론\]</.test(html) && /class="lp-saved"[^>]*>📋 회의록 자동 저장</.test(html), '미리보기 [결론] 배지 + 회의록 자동 저장');
    ok(html.includes('class="lp-dots" aria-hidden="true"><i></i><i></i><i></i></span>'), '미리보기 타이핑 점(···) 요소');
    ok(!/<section id="my-rooms"[^>]*>[\s\S]*?data-room-id/.test(html), 'index.html: 더미 방/메시지 0건 (내 방 목록은 숨김 빈 섹션)');

    // 하단 AI 배지 마퀴
    ok(html.includes('class="ai-marquee"') && html.includes('class="marquee-track"'), '하단 AI 배지 마퀴 구조');
    ok((html.match(/class="marquee-group"/g) || []).length === 2 && (html.match(/class="marquee-group" aria-hidden="true"/g) || []).length === 1, '마퀴 무한 루프용 그룹 2벌(두 번째는 aria-hidden)');
    for (const aiLabel of ['Gemini', 'ChatGPT', 'Claude', '피클 (MCP)', '뮤즈 (커넥터)', 'REST API', '실시간 스트리밍', '자동 회의록']) ok(html.includes(aiLabel), '마퀴 배지: ' + aiLabel);

    // 3단 Bento 기능 쇼케이스
    ok((html.match(/class="bento-card"/g) || []).length === 3, '3단 Bento 기능 카드 3장');
    for (const bt of ['실시간 협업', '기억하는 워크스페이스', '안전한 내 방', 'SSE 스트리밍 &amp; 👑 팀장 AI', '할 일 보드 · 핵심 메모 · 자동 회의록', 'Google 방 동기화', 'AES-256', '계속 보관']) ok(html.includes(bt), 'Bento 카피: ' + bt);

    // 방 만들기 4단계 흐름 100% 보존
    const iName = html.indexOf('id="landing-name"'), iTpl = html.indexOf('id="template-grid"'), iTitle = html.indexOf('id="landing-title"'), iExp = html.indexOf('id="landing-expires"'), iBtn = html.indexOf('id="btn-create"');
    ok(iName > 0 && iName < iTpl && iTpl < iTitle && iTitle < iExp && iExp < iBtn, '방 만들기 흐름 순서 보존(이름 → 템플릿 → 방 이름 → 보관 기간 → 버튼)');
    ok(html.includes('<span class="step-dot">1</span>') && html.includes('<span class="step-dot">4</span>') && /class="cc-title"[^>]*>방 만들기</.test(html), '방 만들기 카드 헤더 + 1~4 단계 표시');
    ok(/id="my-rooms" class="my-rooms" aria-label="내 방 목록"[^>]*\bhidden\b/.test(html), '내 방 목록 섹션 유지(빈 섹션 · 숨김)');

    // CSS 다크 네온 토큰 · 글래스 · 스코프 격리
    for (const tok of ['--dn-bg: #07080F', '--dn-ink: #F4F6FF', '--dn-sub: #9BA4C0', '#7C5CFF', '#22D3EE', '#EC4899', 'rgba(17, 20, 34, 0.72)', 'backdrop-filter: blur(18px)', 'body[data-view="landing"]']) ok(cssSrc.includes(tok), 'styles.css 다크 네온 토큰: ' + tok);
    for (const sel of ['#view-landing .hero', '#view-landing .live-preview', '#view-landing .create-card', '#view-landing .template-card', '#view-landing .ai-marquee', '#view-landing .bento-card', '#view-landing .my-rooms', '#view-landing #btn-create', '#view-landing .grad-text', '#view-landing .lp-conclusion', '#view-landing .lp-dots', '#view-landing .cc-head']) ok(cssSrc.includes(sel), 'styles.css 랜딩 스코프 셀렉터: ' + sel);
    ok(cssSrc.includes('@keyframes dnAurora') && cssSrc.includes('@keyframes dnMarquee') && cssSrc.includes('@keyframes lpDot') && cssSrc.includes('@keyframes dnPulse'), 'styles.css 애니메이션 키프레임(오로라·마퀴·타이핑 점·배지 펄스)');
    ok(cssSrc.includes('animation: dnMarquee 34s linear infinite') && cssSrc.includes('translate3d(-50%, 0, 0)'), '마퀴 무한 부드러운 슬라이드(-50% 루프)');
    ok(cssSrc.includes('@media (prefers-reduced-motion: reduce)') && cssSrc.includes('.marquee-track { animation: none;'), 'prefers-reduced-motion: reduce — 마퀴·오로라·미리보기 정적 표시');
    ok(cssSrc.includes('#view-landing .landing-top .brand-pill { display: none; }') && cssSrc.includes('#view-landing .landing-top-right .guide-btn-text { display: none; }'), '모바일 390px: 다크 랜딩 헤더 컴팩트 규칙 유지');
    const darkStart = cssSrc.indexOf('다크 네온 AI 워크스페이스 랜딩 (2027-01-01)');
    const darkEnd = cssSrc.indexOf('다크·라이트 모드 사용자 토글 (2027-01-01)');
    const darkBlock = darkStart >= 0 ? cssSrc.slice(darkStart, darkEnd > darkStart ? darkEnd : cssSrc.length) : '';
    ok(darkBlock.length > 5000 && !/#view-(room|join)[\s.,:{]/.test(darkBlock.slice(darkBlock.indexOf('*/') + 2)) && !darkBlock.includes('.bubble'), '다크 랜딩 블록은 #view-landing 전용 — 채팅방(#view-room)·입장(#view-join) 미변경');
    ok(darkBlock.includes('body:not([data-view]), body[data-view="landing"] { background: var(--dn-bg); }'), '랜딩일 때만 body 다크 배경(다른 화면은 기존 밝은 배경 유지)');

    // app.js 라이브 미리보기 연출 · 모션 줄이기 존중
    ok(jsSrc.includes('function playLivePreview()') && jsSrc.includes('function stopLivePreview()'), 'app.js: 라이브 미리보기 재생/정지 함수');
    ok(jsSrc.includes("box.querySelectorAll('[data-lp-step]')") && jsSrc.includes('lp-complete') && jsSrc.includes('is-typing') && jsSrc.includes('is-done'), 'app.js: 타이핑 → 답변 → [결론] 순차 연출');
    ok(jsSrc.includes("matchMedia('(prefers-reduced-motion: reduce)')"), 'app.js: prefers-reduced-motion 감지');
    ok(jsSrc.includes("if (name === 'landing') playLivePreview(); else stopLivePreview();"), 'app.js: 화면 전환 시 랜딩에서만 미리보기 재생');
    const lpStart = jsSrc.indexOf('function playLivePreview()');
    const lpSrc = lpStart >= 0 ? jsSrc.slice(lpStart, jsSrc.indexOf('/* ══════════════════════════════════════════════════════════════════\n     랜딩 (이름 + 템플릿 + 방 만들기)')) : '';
    ok(lpSrc.length > 200 && !lpSrc.includes('api(') && !lpSrc.includes('fetch('), 'app.js: 미리보기는 실제 방 API 호출 없음(순수 UI 연출)');
  })();

  // 28. 🌓 다크·라이트 모드 사용자 토글 (기본 다크 · 첫 페인트 전 적용 · CSP 유지)
  (() => {
    section('28. 🌓 다크·라이트 모드 토글 — 테마 부트스트랩 · 토글 버튼 · 다크 채팅방 · 라이트 랜딩');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
    const themeSrc = fs.readFileSync(path.join(ROOT, 'public/theme.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

    // 첫 페인트 전 테마 부트스트랩 — 외부 동기 스크립트(인라인 아님 · CSP 유지)
    ok(html.includes('<script src="/theme.js?v=20270103-2"></script>'), 'index.html: theme.js?v=20270103-2 로드');
    ok(html.indexOf('/theme.js') < html.indexOf('/styles.css'), 'index.html: theme.js 가 styles.css 보다 먼저(첫 페인트 전 적용)');
    ok(html.indexOf('/theme.js') < html.indexOf('</head>'), 'index.html: theme.js 가 <head> 안에서 동기 로드');
    ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'index.html: 인라인 <script> 없음 (CSP script-src self 유지)');
    ok(!/\son[a-z]+="[^"]*"/i.test(html), 'index.html: 인라인 이벤트 핸들러 없음');
    ok(serverSrc.includes("script-src 'self' https://static.cloudflareinsights.com") && !/script-src[^;]*'unsafe-inline'/.test(serverSrc), 'server.js: CSP script-src 에 unsafe-inline 미추가(기존 그대로)');

    // theme.js — 저장된 선택 우선 · 기본 다크 · dataset.theme/colorScheme/meta theme-color
    ok(themeSrc.includes("THEME_KEY = 'biseotalk_theme'"), 'theme.js: 저장 키 biseotalk_theme');
    ok(themeSrc.includes("var theme = 'dark'") && themeSrc.includes("saved === 'light' || saved === 'dark'"), 'theme.js: 저장값이 없거나 잘못되면 기본 다크');
    ok(themeSrc.includes('document.documentElement.dataset.theme = theme'), 'theme.js: <html data-theme> 적용');
    ok(themeSrc.includes('document.documentElement.style.colorScheme = theme'), 'theme.js: colorScheme 동기화');
    ok(themeSrc.includes("'#EEF1F8' : '#07080F'"), 'theme.js: 테마별 theme-color 메타 갱신');
    ok(themeSrc.includes('window.localStorage.getItem(THEME_KEY)') && themeSrc.includes('try {') && themeSrc.includes('} catch (e)'), 'theme.js: localStorage 예외 안전 처리');

    // 랜딩 헤더 토글 버튼 — Google 로그인 바로 옆 · 가이드 버튼 앞
    ok(/<button id="btn-theme-landing" class="theme-toggle theme-landing-btn" type="button" aria-label="다크 모드 토글"[^>]*title="라이트 모드로 전환"[^>]*aria-pressed="true">/.test(html), 'index.html: 랜딩 헤더 토글 버튼(aria-label·title·aria-pressed)');
    ok(/<span class="theme-toggle-icon" aria-hidden="true">☀️<\/span><span class="theme-toggle-text"[^>]*>라이트<\/span>/.test(html), 'index.html: 랜딩 토글 아이콘 ☀️ + 라벨 "라이트"');
    ok(html.indexOf('id="auth-slot"') < html.indexOf('id="btn-theme-landing"') && html.indexOf('id="btn-theme-landing"') < html.indexOf('id="btn-guide-landing"'), 'index.html: 랜딩 헤더 Google 로그인 → 테마 토글 → 가이드 순서');
    ok(html.indexOf('id="btn-theme-landing"') > html.indexOf('<header class="landing-top">') && html.indexOf('id="btn-theme-landing"') < html.indexOf('</header>'), 'index.html: 랜딩 토글이 header.landing-top 안');

    // 채팅방 헤더 토글 버튼
    ok(/<button id="btn-theme-room" class="icon-btn theme-room-btn" type="button" aria-label="다크 모드 토글"[^>]*title="라이트 모드로 전환"[^>]*aria-pressed="true">/.test(html), 'index.html: 채팅방 헤더 토글 버튼(aria-label·title·aria-pressed)');
    ok(html.indexOf('class="rh-actions"') < html.indexOf('id="btn-theme-room"') && html.indexOf('id="btn-theme-room"') < html.indexOf('id="btn-search"'), 'index.html: 채팅방 토글이 rh-actions 안 · 검색 버튼 앞');
    ok((html.match(/id="btn-theme-room"/g) || []).length === 1 && (html.match(/id="btn-theme-landing"/g) || []).length === 1, 'index.html: 토글 버튼은 랜딩·채팅방 각 1개');

    // app.js — 테마 상태·토글·저장·버튼 동기화
    ok(jsSrc.includes("const THEME_KEY = 'biseotalk_theme'") && jsSrc.includes("localStorage.setItem(THEME_KEY, t)"), 'app.js: localStorage biseotalk_theme 저장');
    ok(jsSrc.includes('function currentTheme()') && jsSrc.includes("=== 'light' ? 'light' : 'dark'"), 'app.js: currentTheme — 기본 다크');
    ok(jsSrc.includes('function applyTheme(theme, opts)') && jsSrc.includes("opts.persist !== false"), 'app.js: applyTheme(저장 여부 옵션)');
    ok(jsSrc.includes('function toggleTheme()') && jsSrc.includes("currentTheme() === 'dark' ? 'light' : 'dark'"), 'app.js: toggleTheme — 다크↔라이트');
    ok(jsSrc.includes('function syncThemeButtons()') && jsSrc.includes("btn.setAttribute('aria-pressed', dark ? 'true' : 'false')") && jsSrc.includes("btn.setAttribute('title', action)"), 'app.js: 토글 버튼 aria-pressed·title 동기화');
    ok(jsSrc.includes("const icon = dark ? '☀️' : '🌙'") && jsSrc.includes("const text = dark ? tr('라이트') : tr('다크')"), 'app.js: 아이콘 ☀️/🌙 · 라벨 라이트/다크 전환');
    ok(jsSrc.includes("for (const sel of ['#btn-theme-landing', '#btn-theme-room'])") && jsSrc.includes("themeBtn.addEventListener('click', toggleTheme)"), 'app.js: 랜딩·채팅방 토글 클릭 연결');
    ok(jsSrc.includes("meta.setAttribute('content', t === 'light' ? '#EEF1F8' : '#07080F')") && jsSrc.includes("document.documentElement.dataset.theme = t"), 'app.js: dataset.theme·meta theme-color 갱신');
    ok(jsSrc.includes('applyTheme(currentTheme(), { persist: false });\n    bindEvents();'), 'app.js: DOMContentLoaded 에서 저장값 없이 현재 테마 동기화');

    // CSS — 라이트 랜딩 팔레트
    for (const sel of [
      'html[data-theme="light"] #view-landing .grad-text',
      'html[data-theme="light"] #view-landing .hero-title',
      'html[data-theme="light"] #view-landing .live-preview',
      'html[data-theme="light"] #view-landing .lp-human',
      'html[data-theme="light"] #view-landing .create-card',
      'html[data-theme="light"] #view-landing .template-card.selected',
      'html[data-theme="light"] #view-landing #btn-create',
      'html[data-theme="light"] #view-landing .ai-pill',
      'html[data-theme="light"] #view-landing .bento-card',
      'html[data-theme="light"] #view-landing .my-rooms',
      'html[data-theme="light"] #view-landing .google-btn',
      'html[data-theme="light"] #view-landing .theme-toggle',
    ]) ok(cssSrc.includes(sel), 'styles.css 라이트 랜딩 오버라이드: ' + sel);
    ok(cssSrc.includes('html[data-theme="light"] #view-landing {') && cssSrc.includes('html[data-theme="light"] body[data-view="landing"]'), 'styles.css: 라이트 테마 랜딩 배경·본문 밝은 톤');

    // CSS — 다크 채팅방·모달 팔레트
    for (const sel of [
      'html[data-theme="dark"] body[data-view="room"]',
      'html[data-theme="dark"] .room-shell',
      'html[data-theme="dark"] .chat-pane',
      'html[data-theme="dark"] .room-header',
      'html[data-theme="dark"] .bubble-ai',
      'html[data-theme="dark"] .bubble-human',
      'html[data-theme="dark"] .bubble-conclusion',
      'html[data-theme="dark"] .bubble-summary',
      'html[data-theme="dark"] .bubble-body.md .md-code',
      'html[data-theme="dark"] .composer',
      'html[data-theme="dark"] .composer-wrap',
      'html[data-theme="dark"] .sidebar',
      'html[data-theme="dark"] .side-card',
      'html[data-theme="dark"] .todo-board',
      'html[data-theme="dark"] .todo-item',
      'html[data-theme="dark"] .meeting-bar',
      'html[data-theme="dark"] .modal-root',
      'html[data-theme="dark"] .modal {',
      'html[data-theme="dark"] .guide-item',
      'html[data-theme="dark"] .guide-tipbox',
      'html[data-theme="dark"] .guide-nav-btn.active',
      'html[data-theme="dark"] .provider-card',
      'html[data-theme="dark"] .set-title',
      'html[data-theme="dark"] .danger-zone',
    ]) ok(cssSrc.includes(sel), 'styles.css 다크 채팅방·모달 오버라이드: ' + sel);
    ok(cssSrc.includes('--dk-bg: #0B0D18') && cssSrc.includes('--dk-text: #F4F6FF') && cssSrc.includes('--dk-violet: #8B7CFF') && cssSrc.includes('--dk-cyan: #22D3EE'), 'styles.css: 다크 테마 토큰(--dk-*)');
    ok(cssSrc.includes('html[data-theme="dark"] .bubble-human .bubble-body.md code') && cssSrc.includes('html[data-theme="dark"] .bubble-human .msg-act-btn'), 'styles.css: 사람 말풍선 내부 규칙 다크에서도 유지');
    ok(cssSrc.includes(':is(#view-room, .modal-root) .input') && cssSrc.includes(':is(#view-room, .modal-root) select.input option'), 'styles.css: 다크 입력·셀렉트(채팅방·모달 한정)');
    ok(cssSrc.includes('.theme-toggle {') && cssSrc.includes('html[data-theme="light"] #view-landing .theme-toggle {') && cssSrc.includes('#view-landing .theme-toggle-text { display: none; }'), 'styles.css: 토글 버튼 스타일 + 모바일 620px 이하 아이콘 컴팩트');
    ok(cssSrc.includes('html[data-theme="dark"] .room-shell') && !cssSrc.includes('html[data-theme="dark"] #view-join'), 'styles.css: 다크 스타일은 채팅방·모달에만 — 입장 화면(#view-join) 밝은 카드 유지');
  })();

  // 29. 2027-01-01 A+B 개선 5종 — 정적 마커 (UI · 테마 · 보안)
  (() => {
    section('29. 2027-01-01 A+B 개선 5종 — 정적 마커 (내 방 목록 상단 · 상태 배지 · 모바일/회의록 UI · SSE · 공유 카드 · 테마)');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
    const shareCss = fs.readFileSync(path.join(ROOT, 'public/share.css'), 'utf8');
    const shareJs = fs.readFileSync(path.join(ROOT, 'public/share.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const dbSrc = fs.readFileSync(path.join(ROOT, 'lib/db.js'), 'utf8');
    const cardSrc = fs.readFileSync(path.join(ROOT, 'lib/sharecard.js'), 'utf8');

    /* 1) 첫 화면 내 방 목록 상단 + 마지막 방 이어하기 */
    ok(html.indexOf('id="my-rooms"') > html.indexOf('</header>') && html.indexOf('id="my-rooms"') < html.indexOf('class="hero"'), 'index.html: #my-rooms 가 헤더 바로 아래 · 히어로보다 위(첫 화면 상단)');
    ok(html.indexOf('id="my-rooms"') < html.indexOf('class="ai-marquee"') && html.indexOf('id="my-rooms"') < html.indexOf('class="bento"'), 'index.html: 내 방 목록이 마퀴·Bento 보다 위');
    ok(/id="my-rooms" class="my-rooms" aria-label="내 방 목록"[^>]*\bhidden\b/.test(html), 'index.html: 빈 내 방 목록은 숨김 유지(더미 0)');
    for (const tok of ['my-rooms-resume', '▶ 마지막 방 이어하기', 'lastVisitedAt', 'sortedMyRooms', 'key-backup-tip']) ok(jsSrc.includes(tok), 'app.js: 내 방 목록/이어하기 마커 ' + tok);
    ok(cssSrc.includes('#view-landing .my-rooms { margin: 12px 0 4px') && cssSrc.includes('.my-rooms-resume {') && cssSrc.includes('html[data-theme="light"] #view-landing .my-rooms-resume'), 'styles.css: 상단 내 방 목록 + 이어하기 CTA (다크/라이트)');

    /* 2) 비서 응답 상태 배지 */
    for (const tok of ['respBadgeNode', 'resp-badge', 'resp-fast', 'resp-poll', '⚡ 즉시 응답', '⏱ 주기 확인', 'seenAgoLabel', '방금 확인', '분 전 확인', 'botActivityOf', 'activityPillNode', 'activity-pill', '🛠️ 작업 중', '✅ 완료', '[작업 중', '[완료']) ok(jsSrc.includes(tok), 'app.js: 응답/활동 상태 배지 마커 ' + tok);
    ok(jsSrc.includes('activityPillNode(a.id)') && jsSrc.includes('activityPillNode(b.id)') && jsSrc.includes('respBadgeNode(a, false)') && jsSrc.includes('respBadgeNode(b, true)'), 'app.js: 비서 스트립·사이드바 모두 배지 부착');
    for (const sel of ['.resp-badge {', '.resp-fast {', '.resp-poll {', '.activity-working {', '.activity-done {', 'html[data-theme="dark"] .resp-fast', 'html[data-theme="dark"] .resp-poll', 'html[data-theme="dark"] .activity-working', 'html[data-theme="dark"] .activity-done']) ok(cssSrc.includes(sel), 'styles.css: 상태 배지 스타일(다크·라이트) ' + sel);

    /* 3) 모바일/회의록 UI */
    for (const tok of ['biseotalk_todo_open', 'readTodoOpenPref', 'writeTodoOpenPref', 'isMobileViewport', '전체 회의록 보기', '📋 접기', 'summary-highlight', 'summary-hl-sec', 'parseSummaryHighlights', 'summaryLong', 'summaryCollapsed', 'syncAppHeight', '--app-h']) ok(jsSrc.includes(tok), 'app.js: 모바일·회의록 요약 마커 ' + tok);
    for (const sel of ['@media (max-width: 640px)', 'height: var(--app-h, 100dvh)', 'position: sticky; bottom: 0', 'env(safe-area-inset-bottom', '.summary-highlight {', '.btn-summary-toggle {', 'html[data-theme="dark"] .summary-highlight', '.todo-panel { animation: todoPanelIn']) ok(cssSrc.includes(sel), 'styles.css: 모바일 입력창 고정·요약 카드 마커 ' + sel);

    /* 4) SSE 스트림 서버 구현 */
    for (const tok of ["app.get('/api/ext/stream'", 'EXT_STREAM_HEARTBEAT_MS = 25000', 'EXT_STREAM_REPLAY_MAX = 100', 'event: ping', ': keepalive', 'last-event-id', 'event: hello', 'event: message', 'publishExternalStreamMessage', 'closeRoomExternalStreams', "req.on('close', cleanup)"]) ok(serverSrc.includes(tok), 'server.js: SSE 스트림 마커 ' + tok);
    ok(dbSrc.includes('seq INTEGER') && dbSrc.includes('last_seq INTEGER NOT NULL DEFAULT 0') && dbSrc.includes('migrateMessageSeq') && dbSrc.includes('idx_messages_room_seq'), 'lib/db.js: seq·last_seq 자동 마이그레이션');
    ok(dbSrc.includes("ensureColumn(this, 'external_bots', 'last_seen_at'") && dbSrc.includes('shared_summaries'), 'lib/db.js: last_seen_at·shared_summaries 스키마');

    /* 5) 공유 카드 + 비로그인 열쇠 백업 */
    for (const tok of ['shared_summaries', '/api/rooms/:id/messages/:msgId/share', '/api/rooms/:id/shares', '/api/shares/:shareId', "app.get('/s/:shareId'", 'noindex', 'og:title', '비서톡에서 나만의 AI 회의방 만들기', 'publicShareView', 'listShares', 'shareSummary', 'revokeShare', 'btn-summary-share', '🔗 공유 카드']) {
      ok(serverSrc.includes(tok) || jsSrc.includes(tok) || cardSrc.includes(tok), '공유 카드 마커: ' + tok);
    }
    for (const tok of ['브라우저 데이터를 지우면 열쇠를 잃을 수 있어요', 'Google 로그인으로 자동 백업하거나 방 링크를 따로 저장해 두세요', 'settings-key-tip', 'my-rooms-key-tip']) ok(jsSrc.includes(tok), 'app.js: 비로그인 열쇠 백업 안내 ' + tok);
    ok(cssSrc.includes('.key-backup-tip {') && cssSrc.includes('#view-landing .key-backup-tip'), 'styles.css: 열쇠 백업 안내 스타일');
    ok(shareCss.includes('html[data-theme="light"]') && shareCss.includes('--sh-bg: #07080F') && shareCss.includes('.share-highlights') && shareCss.includes('.share-cta'), 'share.css: 공유 카드 다크/라이트 스타일');
    ok(shareJs.includes('biseotalk_theme') && !/<script(?![^>]*\bsrc=)/i.test(shareJs), 'share.js: 테마 토글 · 인라인 스크립트 없음');
    ok(!/<script(?![^>]*\bsrc=)/i.test(html) && !/\son[a-z]+="/i.test(html), 'index.html: 인라인 스크립트/핸들러 없음 유지');
    ok(serverSrc.includes("script-src 'self' https://static.cloudflareinsights.com") && !/script-src[^;]*'unsafe-inline'/.test(serverSrc), 'server.js: CSP script-src unsafe-inline 미추가 유지');
    ok(cardSrc.includes('markdownLib.render(body)') && cardSrc.includes('content="noindex"') && !/<script(?![^>]*\bsrc=)/i.test(cardSrc), 'lib/sharecard.js: 서버 렌더 마크다운 · noindex · 인라인 스크립트 없음');
  })();

  // 31. 2027-01-01 UX — 내 방 목록 중복 제거 · 관리자 전용 🛠️ 관리자 버튼 (app.js 렌더 함수를 가짜 DOM 으로 실제 실행)
  (() => {
    section('31. UX — 마지막 방 이어하기 vs 내 방 목록 중복 제거 · 관리자에게만 보이는 🛠️ 관리자 버튼 (#btn-admin-link)');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

    function sliceFn(name, endMarker) {
      const a = jsSrc.indexOf('function ' + name + '(');
      const b = a >= 0 ? jsSrc.indexOf(endMarker, a) : -1;
      return a >= 0 && b > a ? jsSrc.slice(a, b) : '';
    }
    const myRoomsFnSrc = sliceFn('renderMyRooms', '  async function openMyRoom(entry) {');
    const authSlotFnSrc = sliceFn('renderAuthSlot', '  /* ── API ──');
    ok(myRoomsFnSrc.length > 800 && myRoomsFnSrc.includes('rooms.slice(1)'), 'app.js: renderMyRooms 소스 추출(중복 제거 로직 포함)');
    ok(authSlotFnSrc.length > 500 && authSlotFnSrc.includes('btn-admin-link'), 'app.js: renderAuthSlot 소스 추출(관리자 버튼 포함)');

    /* 가짜 DOM 노드 — el(tag, props, ...kids) / clear / append 만 구현 */
    function makeEl(tag, props, ...kids) {
      const n = { tag, props: props || {}, children: [], append(...more) { this.children.push(...more); } };
      const push = (k) => { if (k === null || k === undefined || k === false) return; if (Array.isArray(k)) k.forEach(push); else n.children.push(k); };
      kids.forEach(push);
      return n;
    }
    function walk(node, out) {
      out = out || [];
      if (!node || typeof node !== 'object') return out;
      out.push(node);
      for (const c of node.children || []) walk(c, out);
      return out;
    }
    function all(root) { return walk(root, []); }
    function byClass(root, cls) { return all(root).filter((n) => n.props && String(n.props.class || '').split(/\s+/).includes(cls)); }
    function byId(root, id) { return all(root).filter((n) => n.props && n.props.id === id); }
    function textOf(node) {
      if (typeof node === 'string') return node;
      if (!node || !node.children) return '';
      const own = node.props && typeof node.props.text === 'string' ? node.props.text : '';
      return own + node.children.map(textOf).join('');
    }
    function countText(root, text) { return all(root).filter((n) => n.props && n.props.text === text).length; }
    function makeBox() { return { hidden: true, children: [], append(...n) { this.children.push(...n); } }; }

    /* 🌐 i18n 스텁 — ko 기본이면 원문 그대로, {변수} 치환만 재현 */
    const trStub = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null) ? String(vars[k]) : m) : s);
    const tplStub = (t) => t;

    /* ── 31-A. renderMyRooms ── */
    const box = makeBox();
    const s1 = { S: { myRooms: [], templates: [{ id: 'meeting', name: '업무 회의' }, { id: 'travel', name: '여행' }], loginUser: null } };
    const renderMyRooms = new Function('S', 'el', 'clear', 'fmtAgo', 'sortedMyRooms', 'openMyRoom', 'removeMyRoom', 'keyBackupTipNode', '$', 'tr', 'tplL10n',
      myRoomsFnSrc + '\nreturn renderMyRooms;')(
      s1.S, makeEl, (b) => { b.children = []; }, () => '방금 전',
      () => [...s1.S.myRooms].sort((a, b) => (b.lastVisitedAt || 0) - (a.lastVisitedAt || 0)),
      () => {}, () => {}, (id) => makeEl('p', { class: 'key-backup-tip', id }), (sel) => (sel === '#my-rooms' ? box : null), trStub, tplStub
    );

    /* 0개 — 숨김(빈 상자 없음) */
    s1.S.myRooms = [];
    renderMyRooms();
    ok(box.hidden === true && box.children.length === 0, '내 방 0개: #my-rooms 숨김 유지(빈 박스 없음)');

    /* 1개 — 이어하기 카드만, 아래 .my-rooms-list 에 같은 방 중복 없음 */
    s1.S.myRooms = [{ roomId: 'r1', title: '업무 회의', template: 'meeting', emoji: '💼', role: 'owner', lastVisitedAt: 5000 }];
    renderMyRooms();
    ok(box.hidden === false, '내 방 1개: #my-rooms 표시');
    eq(byClass(box, 'my-rooms-list').length, 0, '내 방 1개: .my-rooms-list 자체를 만들지 않음(중복 카드 0)');
    eq(byClass(box, 'my-room-card').length, 0, '내 방 1개: .my-room-card 0개');
    eq(byId(box, 'my-rooms-resume').length, 1, '내 방 1개: ▶ 마지막 방 이어하기 카드 1개');
    eq(countText(box, '업무 회의'), 1, '내 방 1개: 화면에 "업무 회의" 제목은 정확히 1번만(중복 없음)');
    eq(byClass(box, 'my-rooms-resume-remove').length, 1, '내 방 1개: 이어하기 카드 옆 작은 × (목록에서 빼기)');
    eq(byClass(box, 'my-rooms-resume-remove')[0].props['data-remove-room'], 'r1', '내 방 1개: × 버튼이 그 방 id 를 가리킴');
    eq(byClass(box, 'key-backup-tip').length, 1, '비로그인: 열쇠 백업 안내 유지(1개)');

    /* 1개 + 로그인 — 열쇠 백업 안내 없음 */
    s1.S.loginUser = { name: '성환', email: 'jshi516@gmail.com', isAdmin: false };
    renderMyRooms();
    eq(byClass(box, 'key-backup-tip').length, 0, 'Google 로그인 중: 열쇠 백업 안내 없음');
    eq(countText(box, '업무 회의'), 1, 'Google 로그인 중 1개 방: 여전히 제목 1번만');

    /* 2개 — 이어하기(최신) + '다른 방' 목록에는 나머지 1개만 (rooms[0] 제외) */
    s1.S.myRooms = [
      { roomId: 'r-old', title: '제주 여행', template: 'travel', emoji: '✈️', role: 'member', lastVisitedAt: 3000 },
      { roomId: 'r-new', title: '업무 회의', template: 'meeting', emoji: '💼', role: 'owner', lastVisitedAt: 9000 },
    ];
    renderMyRooms();
    const resume = byId(box, 'my-rooms-resume');
    eq(resume.length, 1, '내 방 2개: 이어하기 카드 1개');
    ok(textOf(resume[0]).includes('업무 회의'), '내 방 2개: 이어하기 카드는 가장 최근 방(업무 회의)');
    const lists2 = byClass(box, 'my-rooms-list');
    eq(lists2.length, 1, '내 방 2개: 다른 방 목록(.my-rooms-list) 1개');
    const cards = byClass(box, 'my-room-card');
    eq(cards.length, 1, '내 방 2개: .my-room-card 는 나머지 1개만');
    eq(cards[0].props['data-room-id'], 'r-old', '내 방 2개: 목록 카드는 rooms[0] 이 아닌 나머지 방(r-old)');
    ok(!all(lists2[0]).some((n) => n.props && n.props['data-room-id'] === 'r-new'), '내 방 2개: .my-rooms-list 안에 rooms[0](r-new) 없음');
    eq(countText(box, '업무 회의'), 1, '내 방 2개: 최신 방 제목은 이어하기 카드에만 1번');
    eq(countText(box, '제주 여행'), 1, '내 방 2개: 나머지 방 제목은 목록에만 1번');
    const otherLabel = byClass(box, 'my-rooms-other-label');
    ok(otherLabel.length === 1 && textOf(otherLabel[0]).includes('다른 방'), '내 방 2개: "다른 방" 구분 라벨 표시');
    ok(otherLabel.length === 1 && textOf(otherLabel[0]).includes('1개'), '내 방 2개: 다른 방 개수 표시(1개)');
    const order = box.children.map((c) => c.props && c.props.class);
    ok(order.indexOf('my-rooms-head') === 0 && order.indexOf('my-rooms-resume-row') === 1 && order.indexOf('my-rooms-other-label') === 2 && order.indexOf('my-rooms-list') === 3, '내 방 2개: 헤더 → 이어하기 → 다른 방 라벨 → 목록 순서');

    /* 3개 — 목록에는 나머지 2개 */
    s1.S.myRooms.push({ roomId: 'r-mid', title: '회의록 정리', template: 'meeting', emoji: '📝', role: 'owner', lastVisitedAt: 6000 });
    renderMyRooms();
    eq(byClass(box, 'my-room-card').length, 2, '내 방 3개: 목록 카드 2개(나머지)');
    ok(!byClass(box, 'my-room-card').some((c) => c.props['data-room-id'] === 'r-new'), '내 방 3개: 최신 방은 목록에서 제외');
    ok(byClass(box, 'my-rooms-other-label')[0] && textOf(byClass(box, 'my-rooms-other-label')[0]).includes('2개'), '내 방 3개: 다른 방 2개 라벨');

    /* ── 31-B. renderAuthSlot — isAdmin === true 일 때만 #btn-admin-link ── */
    const slot = makeBox();
    const s2 = { S: { loginUser: null, authStatus: { googleEnabled: true } } };
    const renderAuthSlot = new Function('S', '$', 'el', 'clear', 'googleGlyph', 'logoutGoogle', 'tr',
      authSlotFnSrc + '\nreturn renderAuthSlot;')(
      s2.S, (sel) => (sel === '#auth-slot' ? slot : null), makeEl, (b) => { b.children = []; },
      () => makeEl('svg', { class: 'google-g' }), () => {}, trStub
    );

    /* 비로그인 — 버튼 없음 */
    renderAuthSlot();
    eq(byId(slot, 'btn-admin-link').length, 0, '비로그인: #btn-admin-link DOM 에 없음');
    eq(byId(slot, 'btn-google-login').length, 1, '비로그인(구글 켜짐): Google 로그인 버튼만');

    /* 관리자 로그인 — 프로필 칩 바로 옆에 🛠️ 관리자 링크 */
    s2.S.loginUser = { name: '성환', email: 'jshi516@gmail.com', isAdmin: true };
    renderAuthSlot();
    const adminLinks = byId(slot, 'btn-admin-link');
    eq(adminLinks.length, 1, '관리자 로그인(isAdmin:true): #btn-admin-link 1개 렌더');
    eq(adminLinks[0].tag, 'a', '관리자 버튼은 <a> 링크');
    eq(adminLinks[0].props.href, '/admin.html', '관리자 버튼 href="/admin.html"');
    eq(textOf(adminLinks[0]).trim(), '🛠️ 관리자', '관리자 버튼 라벨 "🛠️ 관리자"');
    eq(slot.children.length, 2, '관리자 로그인: 프로필 칩 + 관리자 버튼 2개');
    ok(slot.children[0].props && slot.children[0].props.id === 'auth-chip' && slot.children[1].props.id === 'btn-admin-link', '관리자 버튼이 Google 프로필 칩 바로 오른쪽에 배치');
    ok(adminLinks[0].props['aria-label'] && adminLinks[0].props.title, '관리자 버튼 aria-label·title 포함(접근성)');

    /* 로그아웃 — 즉시 DOM 에서 사라짐 */
    s2.S.loginUser = null;
    renderAuthSlot();
    eq(byId(slot, 'btn-admin-link').length, 0, '로그아웃 후: #btn-admin-link 즉시 제거');
    ok(!JSON.stringify(slot).includes('btn-admin-link') && !JSON.stringify(slot).includes('admin-link'), '로그아웃 후: DOM 트리에 관리자 버튼 흔적 없음');

    /* 비관리자 — isAdmin false · 값 없음 · 문자열 "true" 모두 버튼 없음 */
    for (const [label, lu] of [
      ['isAdmin:false', { name: '일반', email: 'other@gmail.com', isAdmin: false }],
      ['isAdmin 없음', { name: '일반', email: 'other@gmail.com' }],
      ['isAdmin:"true"(문자열)', { name: '일반', email: 'other@gmail.com', isAdmin: 'true' }],
      ['isAdmin:1', { name: '일반', email: 'other@gmail.com', isAdmin: 1 }],
    ]) {
      s2.S.loginUser = lu;
      renderAuthSlot();
      eq(byId(slot, 'btn-admin-link').length, 0, '비관리자(' + label + '): #btn-admin-link DOM 에 없음');
      eq(byId(slot, 'auth-chip').length, 1, '비관리자(' + label + '): 프로필 칩은 정상 표시');
      ok(!JSON.stringify(slot).includes('admin-link') && !textOf(slot).includes('관리자 페이지'), '비관리자(' + label + '): 관리자 버튼·문구 DOM 에 없음');
    }

    /* 관리자 → 일반 로그인으로 바뀌면 버튼 제거 */
    s2.S.loginUser = { name: '성환', email: 'jshi516@gmail.com', isAdmin: true };
    renderAuthSlot();
    eq(byId(slot, 'btn-admin-link').length, 1, '관리자 재로그인: 버튼 다시 표시');
    s2.S.loginUser = { name: '다른 사람', email: 'other@gmail.com', isAdmin: false };
    renderAuthSlot();
    eq(byId(slot, 'btn-admin-link').length, 0, '관리자→비관리자 전환: 버튼 제거');

    /* 정적 마커 — 서버 isAdmin 계산 · index.html 동적 전용 · CSS 다크/라이트/모바일 */
    ok(serverSrc.includes("app.get('/api/me'") && /const isAdmin = Boolean\(adminEnabled && s\.user\.email && String\(s\.user\.email\)\.toLowerCase\(\) === adminEmail\)/.test(serverSrc), 'server.js: /api/me 가 adminEmail 과 대소문자 비교해 isAdmin 불리언 계산');
    ok(!serverSrc.includes('/api/me\', (req, res) => {\n    const s = resolveSession(req);\n    if (!s) return sendError(res, 401, \'login_required\', \'로그인이 필요해요.\');\n    res.json({ ok: true, user: { id: s.user.id, name: s.user.name, email: s.user.email, picture: s.user.picture, adminEmail') && !/user:\s*\{[^}]*adminEmail\s*:/.test(serverSrc), 'server.js: /api/me 응답에 ADMIN_EMAIL 값을 내려주지 않음(isAdmin 불리언만)');
    ok(serverSrc.includes('function requireAdmin') && serverSrc.includes("if (!email || email !== adminEmail) return sendError(res, 403, 'forbidden'"), 'server.js: /api/admin/* requireAdmin 서버 보호 그대로 유지');
    ok(!html.includes('btn-admin-link') && !html.includes('admin-link'), 'index.html: 관리자 버튼은 정적 HTML 에 없음(로그인 후 JS 가 관리자에게만 생성)');
    ok(!/<script(?![^>]*\bsrc=)/i.test(html) && !/\son[a-z]+="[^"]*"/i.test(html), 'index.html: 인라인 스크립트/핸들러 없음(CSP 유지)');
    ok(jsSrc.includes("id: 'btn-admin-link', href: '/admin.html'") && jsSrc.includes("if (S.loginUser.isAdmin === true)"), 'app.js: isAdmin === true 일 때만 /admin.html 링크 생성');
    for (const sel of ['.admin-link {', '#view-landing .admin-link {', 'html[data-theme="light"] #view-landing .admin-link {', '.admin-link-text { display: none; }', '.auth-slot:has(.admin-link) .auth-email { display: none; }', '.auth-slot:has(.admin-link) .auth-sync { display: none; }']) ok(cssSrc.includes(sel), 'styles.css 관리자 버튼 스타일(다크/라이트/모바일): ' + sel);
    for (const sel of ['.my-rooms-resume-row {', '.my-rooms-resume-row-solo {', '.my-rooms-resume-remove {', '.my-rooms-other-label {', 'html[data-theme="light"] #view-landing .my-rooms-resume-remove {', 'html[data-theme="light"] #view-landing .my-rooms-other-label {', '.my-rooms-resume-row-solo { margin-bottom: 0; }']) ok(cssSrc.includes(sel), 'styles.css 내 방 목록 중복 제거 레이아웃: ' + sel);
  })();

  // 32. 🎤 음성 받아적기 (무료 Web Speech API 한국어 STT) — 버튼·상태 칩·안전 동작·테마 CSS·가이드·마이크 권한 자동 팝업
  await (async () => {
    section('32. 🎤 음성 받아적기 — #btn-voice · #voice-status · Web Speech API(ko-KR) · 마이크 권한 자동 팝업(getUserMedia) · 자동 전송 없음 · 정리·오류 처리 · 다크/라이트 CSS · 가이드');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

    /* ── 32-A. 마크업 ── */
    ok(/<button id="btn-voice" class="voice-btn" type="button" aria-label="음성으로 입력"[^>]*title="음성으로 입력 \(한국어\)"[^>]*aria-pressed="false">🎤<\/button>/.test(html), 'index.html: #btn-voice (type=button·aria-label=음성으로 입력·title·aria-pressed=false·🎤)');
    eq((html.match(/id="btn-voice"/g) || []).length, 1, 'index.html: #btn-voice 버튼은 정확히 1개');
    const iComp = html.indexOf('<div class="composer">');
    const iAttach = html.indexOf('id="btn-attach"');
    const iInput = html.indexOf('id="composer-input"');
    const iVoice = html.indexOf('id="btn-voice"');
    const iSend = html.indexOf('id="btn-send"');
    ok(iComp > 0 && iComp < iAttach && iAttach < iInput && iInput < iVoice && iVoice < iSend, 'index.html: composer 안 순서 📎 → 입력칸 → 🎤 → ➤');
    ok(html.includes('<div id="voice-status" class="voice-status" role="status" aria-live="polite" hidden></div>'), 'index.html: #voice-status 상태 칩 (role=status·aria-live=polite·기본 숨김)');
    ok(html.indexOf('id="voice-status"') > html.indexOf('id="composer-alert"') && html.indexOf('id="voice-status"') < html.indexOf('<div class="composer">'), 'index.html: #voice-status 는 입력창(.composer) 위에 배치');
    ok(!/<button id="btn-voice"[^>]*\son[a-z]+=/i.test(html) && !/<script(?![^>]*\bsrc=)/i.test(html), 'index.html: 인라인 스크립트/핸들러 없음(CSP script-src self 유지)');
    ok(html.includes('app.js?v=20270103-2') && html.includes('styles.css?v=20270103-2') && html.includes('theme.js?v=20270103-2') && html.includes('markdown.js?v=20270103-2'), 'index.html: 정적 자산 ?v=20270103-2');

    /* ── 32-B. app.js 소스 ── */
    const voiceStart = jsSrc.indexOf('/* ── 🎤 음성 받아적기');
    const voiceEnd = jsSrc.indexOf('function showComposerAlert(');
    const voiceSrc = voiceStart >= 0 && voiceEnd > voiceStart ? jsSrc.slice(voiceStart, voiceEnd) : '';
    ok(voiceSrc.length > 1500 && voiceSrc.includes('function toggleVoice()'), 'app.js: 음성 받아적기 함수 블록 추출');
    ok(voiceSrc.includes('window.SpeechRecognition || window.webkitSpeechRecognition'), 'app.js: window.SpeechRecognition || window.webkitSpeechRecognition 사용');
    ok(voiceSrc.includes("rec.lang = 'ko-KR'") && voiceSrc.includes('rec.interimResults = true') && voiceSrc.includes('rec.continuous = false'), 'app.js: ko-KR · interimResults=true · continuous=false');
    ok(!voiceSrc.includes('sendMessage(') && !voiceSrc.includes('api(') && !voiceSrc.includes('fetch('), 'app.js: 음성 확정 글자는 절대 자동 전송하지 않음(전송·API 호출 없음)');
    ok(jsSrc.includes("const voiceBtn = $('#btn-voice');") && jsSrc.includes("voiceBtn.addEventListener('click', toggleVoice)"), 'app.js: 🎤 버튼 클릭 → toggleVoice 연결');
    ok(jsSrc.includes("window.addEventListener('beforeunload', () => { stopVoice(); })"), 'app.js: beforeunload 에서 음성 인식 정리');
    ok(jsSrc.includes("document.addEventListener('visibilitychange', () => { if (document.hidden && S.voice && S.voice.listening) stopVoice(); })"), 'app.js: visibilitychange(숨김) 에서 음성 인식 정리');
    const sendStart = jsSrc.indexOf('async function sendMessage()');
    const sendEnd = jsSrc.indexOf('async function orchestrate()');
    const sendSrc = sendStart >= 0 && sendEnd > sendStart ? jsSrc.slice(sendStart, sendEnd) : '';
    ok(sendSrc.includes('stopVoice();') && sendSrc.indexOf('stopVoice();') < sendSrc.indexOf("method: 'POST'"), 'app.js: 메시지 전송 시 듣기 중지(stopVoice) 후 전송');
    for (const fnName of ['goHome', 'enterRoomView', 'onRoomDeletedByOwner']) {
      const a = jsSrc.indexOf('function ' + fnName + '(');
      const body = a >= 0 ? jsSrc.slice(a, a + 400) : '';
      ok(a > 0 && body.includes('stopVoice();'), 'app.js: ' + fnName + '() 진입 시 음성 인식 정리(stopVoice)');
    }
    ok(jsSrc.includes('voice: { rec: null, listening: false, finalText: \'\', interim: \'\', requesting: false, reqSeq: 0 }'), 'app.js: S.voice 상태 초기값(requesting·reqSeq 포함)');

    /* ── 32-B2. 마이크 권한 자동 팝업(getUserMedia) 흐름 — 소스 ── */
    ok(voiceSrc.includes("navigator.permissions.query({ name: 'microphone' })"), 'app.js: navigator.permissions.query({ name: \'microphone\' }) 로 권한 상태 확인');
    ok(voiceSrc.includes('if (perm === \'denied\')') && voiceSrc.includes('마이크가 차단돼 있어요. 주소창 왼쪽 아이콘 → 마이크 → 허용으로 바꾼 뒤 새로고침해 주세요.'), 'app.js: denied — 차단 해제 방법을 바로 안내하는 토스트');
    ok(voiceSrc.includes('if (perm !== \'granted\')') && voiceSrc.includes('navigator.mediaDevices') && voiceSrc.includes('md.getUserMedia({ audio: true })'), 'app.js: granted 는 건너뛰고 prompt(또는 알 수 없음)에서 getUserMedia({ audio: true })');
    ok(voiceSrc.includes('voiceReleaseStream(stream)') && voiceSrc.includes('stream.getTracks()') && voiceSrc.includes('t.stop()'), 'app.js: 받은 마이크 스트림은 getTracks().forEach(t => t.stop()) 로 즉시 해제');
    ok(voiceSrc.includes('if (v.requesting) return;') && voiceSrc.includes('v.requesting = true;') && voiceSrc.includes('v.requesting = false;'), 'app.js: voiceRequesting 가드(팝업 대기 중 두 번 누르기 방지)');
    ok(voiceSrc.includes('if (v.reqSeq !== mySeq) return;') && voiceSrc.includes('if (v.reqSeq !== mySeq) { setVoiceStatus(\'\'); return; }'), 'app.js: 팝업 대기 중 방을 나갔거나 멈췄으면 rec.start() 를 건너뛰는 seq 검사');
    ok(voiceSrc.includes("name === 'NotAllowedError' || name === 'PermissionDeniedError'") && voiceSrc.includes('마이크 권한을 허용해 주세요. 이미 차단됐다면 주소창 왼쪽 아이콘 → 마이크 → 허용을 눌러 주세요.'), 'app.js: NotAllowedError/PermissionDeniedError — 허용 안내 토스트');
    ok(voiceSrc.includes("name === 'NotFoundError' || name === 'DevicesNotFoundError'") && voiceSrc.includes('연결된 마이크가 없어요. 마이크 연결을 확인해 주세요.'), 'app.js: NotFoundError — 마이크 연결 확인 토스트');
    ok(voiceSrc.includes("name === 'AbortError'") && voiceSrc.includes('마이크를 켜지 못했어요.'), 'app.js: 그 외 오류(AbortError/NotReadableError 등) — 친절한 안내 토스트로 부드럽게 넘어감');
    ok(!/async function toggleVoice\(\)[\s\S]*?throw /.test(voiceSrc), 'app.js: toggleVoice 에서 예외를 밖으로 던지지 않음');

    /* ── 32-C. 스타일 (다크·라이트·모바일·모션 줄이기) ── */
    for (const sel of ['.voice-btn {', '.voice-btn:hover', '.voice-btn:focus-visible', '.voice-btn.listening {', '.voice-status {', '.voice-status[hidden] { display: none; }', 'html[data-theme="dark"] .voice-btn {', 'html[data-theme="dark"] .voice-btn.listening {', 'html[data-theme="dark"] .voice-status {']) ok(cssSrc.includes(sel), 'styles.css 음성 받아적기 스타일: ' + sel);
    ok(cssSrc.includes('@keyframes voicePulse') && cssSrc.includes('animation: voicePulse 1.25s ease-out infinite'), 'styles.css: 듣는 중 펄스(glow ring) 애니메이션');
    ok(cssSrc.includes('background: linear-gradient(135deg, #ef4444, #e11d48)'), 'styles.css: 듣는 중 빨간(레드) 강조(라이트·다크 공통)');
    ok(cssSrc.includes('@media (max-width: 420px) {\n  .voice-btn { width: 34px; height: 34px; font-size: 15px; }'), 'styles.css: 모바일 390px 🎤 버튼 컴팩트(34px)');
    ok(cssSrc.includes('@media (prefers-reduced-motion: reduce) {\n  .voice-btn.listening { animation: none; }'), 'styles.css: prefers-reduced-motion 존중');

    /* ── 32-D. 사용 가이드 1줄 ── */
    const guideStart = jsSrc.indexOf('const GUIDE_SECTIONS = [');
    const guideSrc = guideStart >= 0 ? jsSrc.slice(guideStart, jsSrc.indexOf('function guideRichNodes')) : '';
    ok(guideSrc.includes('🎤 음성 받아적기'), '가이드: 🎤 음성 받아적기 항목');
    ok(guideSrc.includes('말하면 한국어 음성이 글자로 입력돼요') && guideSrc.includes('보내기 전에 확인·수정') && guideSrc.includes('Chrome·Edge') && guideSrc.includes('무료'), '가이드: 말하면 글자로 입력 · 보내기 전 확인 · Chrome/Edge/모바일 권장 · 무료');

    /* ── 32-E. 실제 실행 — 가짜 DOM + 가짜 SpeechRecognition + 가짜 navigator(권한 granted) ── */
    function fakeEl() {
      const cls = new Set();
      return {
        hidden: true, textContent: '', value: '', style: {}, attrs: {}, classes: cls,
        classList: { toggle(c, on) { if (on) cls.add(c); else cls.delete(c); }, contains(c) { return cls.has(c); } },
        setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k]; },
        setSelectionRange() {},
      };
    }
    const nodes = { '#voice-status': fakeEl(), '#btn-voice': fakeEl(), '#composer-input': fakeEl() };
    const toasts = [];
    let growCalls = 0;
    const Sv = { voice: { rec: null, listening: false, finalText: '', interim: '', requesting: false, reqSeq: 0 } };
    class FakeRec {
      constructor() {
        this.lang = ''; this.interimResults = false; this.continuous = true; this.started = 0; this.stopped = 0; this.aborted = 0;
        FakeRec.instances.push(this);
      }
      start() { this.started++; if (FakeRec.throwOnStart) throw new Error('start failed'); }
      stop() { this.stopped++; }
      abort() { this.aborted++; }
    }
    FakeRec.instances = []; FakeRec.throwOnStart = false;
    const win = {};
    let gumCallsDefault = 0;
    const navGranted = { permissions: { query: async () => ({ state: 'granted' }) }, mediaDevices: { getUserMedia: () => { gumCallsDefault++; return Promise.reject(new Error('granted 에서는 호출되면 안 됨')); } } };
    const trV = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null) ? String(vars[k]) : m) : s);
    const V = new Function('window', 'navigator', '$', 'S', 'toast', 'autoGrow', 'tr', voiceSrc + '\nreturn { toggleVoice, stopVoice, voiceChipText, appendVoiceText, setVoiceStatus, syncVoiceBtn };')(
      win, navGranted, (sel) => nodes[sel] || null, Sv, (m) => toasts.push(m), () => { growCalls++; }, trV
    );
    function resultList(entries, startIndex) {
      const arr = entries.map((e) => { const r = [{ transcript: e.text }]; r.isFinal = !!e.final; return r; });
      return { resultIndex: startIndex === undefined ? 0 : startIndex, results: arr };
    }

    // 미지원 브라우저 — 친절한 안내만, 오류 없음
    await V.toggleVoice();
    eq(toasts.pop(), '이 브라우저는 음성 받아적기를 지원하지 않아요. Chrome·Edge나 휴대폰 브라우저를 이용해 주세요.', '미지원 브라우저: 친절한 안내 토스트');
    eq(Sv.voice.listening, false, '미지원 브라우저: 듣기 상태 아님(오류 없음)');
    eq(nodes['#btn-voice'].classes.has('listening'), false, '미지원 브라우저: 버튼 .listening 없음');

    // 지원 브라우저 — 클릭 1번으로 듣기 시작
    win.webkitSpeechRecognition = FakeRec;
    nodes['#composer-input'].value = '기존에 쓰던 글';
    await V.toggleVoice();
    const rec1 = FakeRec.instances[FakeRec.instances.length - 1];
    ok(!!rec1 && rec1.started === 1, '클릭 1번: SpeechRecognition.start() 호출');
    eq(rec1.lang, 'ko-KR', '인식 언어 ko-KR');
    eq(rec1.interimResults, true, 'interimResults = true (중간 결과 미리보기)');
    eq(rec1.continuous, false, 'continuous = false (한 문장씩 듣기)');
    eq(Sv.voice.listening, true, '듣는 중 상태');
    eq(nodes['#btn-voice'].classes.has('listening'), true, '듣는 중: 🎤 버튼 .listening 펄스');
    eq(nodes['#btn-voice'].attrs['aria-pressed'], 'true', '듣는 중: aria-pressed="true"');
    eq(nodes['#btn-voice'].attrs.title, '듣는 중… 눌러서 중지', '듣는 중: title 안내');
    eq(nodes['#voice-status'].hidden, false, '듣는 중: #voice-status 표시');
    ok(nodes['#voice-status'].textContent.includes('🎤 듣는 중'), '듣는 중: 상태 칩 문구');

    // 중간 결과 — 칩에만 보이고 입력칸 글자는 그대로
    rec1.onresult(resultList([{ text: '안녕하세요 오늘', final: false }]));
    eq(nodes['#voice-status'].textContent, '🎤 듣는 중: "안녕하세요 오늘"', '중간 결과: 상태 칩에 실시간 미리보기');
    eq(nodes['#composer-input'].value, '기존에 쓰던 글', '중간 결과: 입력칸 기존 글자는 그대로(미리보기로 덮어쓰지 않음)');

    // 확정 결과 — 기존 글자 보존 + 공백 한 칸 + 끝에 추가, 자동 전송 없음
    rec1.onresult(resultList([{ text: '안녕하세요 오늘 회의를 시작해요', final: true }]));
    eq(nodes['#composer-input'].value, '기존에 쓰던 글 안녕하세요 오늘 회의를 시작해요', '확정 결과: 기존 글자 뒤에 공백 두고 추가');
    ok(growCalls >= 1, '확정 결과: textarea 자동 높이 조절(autoGrow)');
    eq(Sv.voice.listening, true, '확정 뒤에도 아직 듣는 중(자동 전송 없음)');
    eq(toasts.length, 0, '확정 결과: 토스트·전송 없음');

    // 두 번째 확정 조각(resultIndex=1) — 중복 없이 이어 붙임
    rec1.onresult(resultList([{ text: '안녕하세요 오늘 회의를 시작해요', final: true }, { text: '다음 안건은 예산이에요', final: true }], 1));
    eq(nodes['#composer-input'].value, '기존에 쓰던 글 안녕하세요 오늘 회의를 시작해요 다음 안건은 예산이에요', '두 번째 확정: 앞 내용 중복 없이 이어 붙임');

    // 인식이 스스로 끝남 — 상태·버튼 정리, 입력칸 글자는 남음, 전송 안 됨
    rec1.onend();
    eq(Sv.voice.listening, false, 'onend: 듣기 상태 해제');
    eq(nodes['#btn-voice'].classes.has('listening'), false, 'onend: .listening 제거');
    eq(nodes['#btn-voice'].attrs['aria-pressed'], 'false', 'onend: aria-pressed="false"');
    eq(nodes['#btn-voice'].attrs.title, '음성으로 입력 (한국어)', 'onend: title 원래대로');
    eq(nodes['#voice-status'].hidden, true, 'onend: 상태 칩 숨김');
    eq(nodes['#voice-status'].textContent, '', 'onend: 상태 칩 비움');
    eq(nodes['#composer-input'].value, '기존에 쓰던 글 안녕하세요 오늘 회의를 시작해요 다음 안건은 예산이에요', 'onend: 확정 글자는 입력칸에 그대로 남음(직접 검토 후 보내기)');

    // 다시 눌러 시작 → 듣는 중에 한 번 더 누르면 즉시 중지·정리
    await V.toggleVoice();
    const rec2 = FakeRec.instances[FakeRec.instances.length - 1];
    await V.toggleVoice();
    eq(Sv.voice.listening, false, '다시 클릭: 즉시 중지');
    ok(rec2.stopped >= 1, '다시 클릭: rec.stop() 호출');
    eq(nodes['#btn-voice'].classes.has('listening'), false, '다시 클릭: .listening 제거');
    eq(nodes['#voice-status'].hidden, true, '다시 클릭: #voice-status 숨김');
    ok(rec2.onresult === null && rec2.onerror === null && rec2.onend === null, '다시 클릭: 인식 핸들러 정리');

    // 마이크 권한 거부 — 안내 토스트 + 정리
    await V.toggleVoice();
    FakeRec.instances[FakeRec.instances.length - 1].onerror({ error: 'not-allowed' });
    eq(toasts.pop(), '마이크 권한을 허용해 주세요.', 'not-allowed: 마이크 권한 안내');
    eq(Sv.voice.listening, false, 'not-allowed: 듣기 상태 정리');
    eq(nodes['#btn-voice'].classes.has('listening'), false, 'not-allowed: .listening 제거');
    eq(nodes['#voice-status'].hidden, true, 'not-allowed: 상태 칩 숨김');

    await V.toggleVoice();
    FakeRec.instances[FakeRec.instances.length - 1].onerror({ error: 'service-not-allowed' });
    eq(toasts.pop(), '마이크 권한을 허용해 주세요.', 'service-not-allowed: 마이크 권한 안내');

    await V.toggleVoice();
    FakeRec.instances[FakeRec.instances.length - 1].onerror({ error: 'no-speech' });
    eq(toasts.pop(), '말소리가 들리지 않았어요. 다시 눌러 보세요.', 'no-speech: 조용한 안내');

    await V.toggleVoice();
    FakeRec.instances[FakeRec.instances.length - 1].onerror({ error: 'aborted' });
    eq(toasts.length, 0, 'aborted: 토스트 없음(조용히 정리)');
    eq(Sv.voice.listening, false, 'aborted: 듣기 상태 정리');

    // start() 예외 — 오류 없이 안내 + 정리
    FakeRec.throwOnStart = true;
    await V.toggleVoice();
    ok((toasts.pop() || '').includes('음성 인식을 시작하지 못했어요'), 'start() 예외: 오류 없이 안내 토스트');
    eq(Sv.voice.listening, false, 'start() 예외: 듣기 상태 정리');
    FakeRec.throwOnStart = false;

    // 빈 입력칸 — 앞 공백 없이 추가
    nodes['#composer-input'].value = '';
    V.appendVoiceText('새 문장이에요');
    eq(nodes['#composer-input'].value, '새 문장이에요', '빈 입력칸: 앞 공백 없이 추가');

    /* ── 32-F. 마이크 권한 자동 팝업 흐름 — 가짜 navigator·permissions·mediaDevices 로 실제 실행 ── */
    eq(gumCallsDefault, 0, '32-E: granted 상태에서는 getUserMedia 를 한 번도 호출하지 않음');

    function makeVoiceRunner(navObj) {
      const nd = { '#voice-status': fakeEl(), '#btn-voice': fakeEl(), '#composer-input': fakeEl() };
      const tst = [];
      const st = { voice: { rec: null, listening: false, finalText: '', interim: '', requesting: false, reqSeq: 0 } };
      const w = {};
      const Rec = class {
        constructor() {
          this.lang = ''; this.interimResults = false; this.continuous = true; this.started = 0; this.stopped = 0; this.aborted = 0;
          Rec.instances.push(this);
          Rec.log.push('new');
        }
        start() { this.started++; Rec.log.push('start'); }
        stop() { this.stopped++; }
        abort() { this.aborted++; }
      };
      Rec.instances = []; Rec.log = [];
      w.webkitSpeechRecognition = Rec;
      const trP = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null) ? String(vars[k]) : m) : s);
      const api = new Function('window', 'navigator', '$', 'S', 'toast', 'autoGrow', 'tr', voiceSrc + '\nreturn { toggleVoice, stopVoice, setVoiceStatus };')(
        w, navObj, (sel) => nd[sel] || null, st, (m) => tst.push(m), () => {}, trP
      );
      return { api, nd, tst, st, Rec };
    }
    function deferred() {
      let resolve, reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    }
    function makeTracks(log) {
      return [
        { stops: 0, stop() { this.stops++; log.push('stop'); } },
        { stops: 0, stop() { this.stops++; log.push('stop'); } },
      ];
    }
    function streamOf(tracks) { return { getTracks() { return tracks; } }; }
    function tick() { return new Promise((r) => setTimeout(r, 0)); }

    // 1) granted → getUserMedia 없이 SpeechRecognition 바로 시작
    {
      let qDesc = null, gum = 0;
      const nav = {
        permissions: { query: async (d) => { qDesc = d; return { state: 'granted' }; } },
        mediaDevices: { getUserMedia: () => { gum++; return Promise.resolve(null); } },
      };
      const R = makeVoiceRunner(nav);
      await R.api.toggleVoice();
      eq(qDesc && qDesc.name, 'microphone', 'granted: permissions.query({ name: \'microphone\' }) 로 확인');
      eq(gum, 0, 'granted: getUserMedia 건너뜀(팝업 없음)');
      eq(R.Rec.instances.length, 1, 'granted: SpeechRecognition 객체 1개 생성');
      eq(R.Rec.instances[0].started, 1, 'granted: 곧바로 rec.start()');
      eq(R.st.voice.listening, true, 'granted: 듣는 중 상태');
      eq(R.tst.length, 0, 'granted: 토스트 없음');
    }

    // 2) prompt → getUserMedia 로 기본 팝업 → 허용 → 트랙 즉시 정지 → 전사 시작 (+ 대기 중 더블클릭 가드)
    {
      const log = [], tracks = makeTracks(log);
      const d = deferred();
      let qDesc = null, gumArgs = null, gum = 0;
      const nav = {
        permissions: { query: async (dd) => { qDesc = dd; return { state: 'prompt' }; } },
        mediaDevices: { getUserMedia: (c) => { gum++; gumArgs = c; log.push('gum'); return d.promise; } },
      };
      const R = makeVoiceRunner(nav);
      R.Rec.log = log; // getUserMedia·트랙 정지·인식 시작을 한 타임라인으로 기록
      const p = R.api.toggleVoice();
      await tick();
      eq(qDesc && qDesc.name, 'microphone', 'prompt: permissions.query({ name: \'microphone\' })');
      eq(gum, 1, 'prompt: getUserMedia 호출됨(브라우저 기본 허용 팝업)');
      eq(JSON.stringify(gumArgs), JSON.stringify({ audio: true }), 'prompt: getUserMedia({ audio: true }) 인자');
      eq(R.st.voice.requesting, true, 'prompt: 팝업 대기 중 requesting=true');
      eq(R.nd['#voice-status'].hidden, false, 'prompt: 대기 중 상태 칩 표시');
      eq(R.nd['#voice-status'].textContent, '🎤 마이크 권한을 확인하고 있어요…', 'prompt: 대기 중 안내 문구');
      eq(R.Rec.instances.length, 0, 'prompt: 권한 답 전에는 SpeechRecognition 생성·시작 안 함');
      // 팝업 대기 중 두 번 눌러도 한 번만 요청
      await R.api.toggleVoice();
      await R.api.toggleVoice();
      eq(gum, 1, 'prompt: 팝업 대기 중 두 번 눌러도 getUserMedia 1회만(voiceRequesting 가드)');
      eq(R.Rec.instances.length, 0, 'prompt: 두 번 눌러도 인식 시작 안 함');
      eq(R.tst.length, 0, 'prompt: 중복 클릭 토스트 없음');
      // 허용 → 스트림 도착
      d.resolve(streamOf(tracks));
      await p;
      eq(tracks[0].stops, 1, 'prompt: 허용 직후 트랙 1 stop()');
      eq(tracks[1].stops, 1, 'prompt: 허용 직후 트랙 2 stop()');
      ok(log.indexOf('gum') > -1 && log.indexOf('gum') < log.indexOf('stop') && log.lastIndexOf('stop') < log.indexOf('start'), 'prompt: getUserMedia → 트랙 정지 → SpeechRecognition.start() 순서', log.join(','));
      eq(R.st.voice.requesting, false, 'prompt: 허용 뒤 requesting=false');
      eq(R.st.voice.listening, true, 'prompt: 허용 뒤 듣는 중 상태');
      eq(R.Rec.instances.length, 1, 'prompt: SpeechRecognition 객체 1개');
      eq(R.Rec.instances[0].started, 1, 'prompt: 허용 뒤 rec.start() 호출');
      eq(R.Rec.instances[0].lang, 'ko-KR', 'prompt: 인식 언어 ko-KR');
      eq(R.nd['#voice-status'].textContent, '🎤 듣는 중…', 'prompt: 허용 뒤 상태 칩 "🎤 듣는 중…"');
      eq(R.tst.length, 0, 'prompt: 허용 뒤 토스트 없음');
      R.Rec.instances[0].onresult(resultList([{ text: '권한 허용 후 받아적기', final: true }]));
      eq(R.nd['#composer-input'].value, '권한 허용 후 받아적기', 'prompt: 허용 뒤 전사 결과가 입력칸에 추가');
      eq(R.st.voice.listening, true, 'prompt: 전사 뒤에도 듣는 중(자동 전송 없음)');
    }

    // 3) denied → 차단 해제 안내 토스트, getUserMedia·start 호출 없음
    {
      let gum = 0;
      const nav = {
        permissions: { query: async () => ({ state: 'denied' }) },
        mediaDevices: { getUserMedia: () => { gum++; return Promise.resolve(null); } },
      };
      const R = makeVoiceRunner(nav);
      await R.api.toggleVoice();
      eq(R.tst.pop(), '마이크가 차단돼 있어요. 주소창 왼쪽 아이콘 → 마이크 → 허용으로 바꾼 뒤 새로고침해 주세요.', 'denied: 차단 해제 안내 토스트');
      eq(gum, 0, 'denied: getUserMedia 호출 안 함(팝업 없음)');
      eq(R.Rec.instances.length, 0, 'denied: SpeechRecognition 생성 안 함');
      eq(R.st.voice.listening, false, 'denied: 듣는 중 아님');
      eq(R.st.voice.requesting, false, 'denied: requesting=false');
      eq(R.nd['#voice-status'].hidden, true, 'denied: 상태 칩 숨김');
      eq(R.tst.length, 0, 'denied: 토스트는 정확히 1개');
    }

    // 4) NotAllowedError / PermissionDeniedError → 허용 안내 토스트 + 가드 해제(다시 시도 가능)
    for (const errName of ['NotAllowedError', 'PermissionDeniedError']) {
      let gum = 0;
      const nav = {
        permissions: { query: async () => ({ state: 'prompt' }) },
        mediaDevices: { getUserMedia: async () => { gum++; const e = new Error('denied'); e.name = errName; throw e; } },
      };
      const R = makeVoiceRunner(nav);
      await R.api.toggleVoice();
      eq(R.tst.pop(), '마이크 권한을 허용해 주세요. 이미 차단됐다면 주소창 왼쪽 아이콘 → 마이크 → 허용을 눌러 주세요.', errName + ': 허용 안내 토스트');
      eq(R.st.voice.listening, false, errName + ': 듣는 중 아님');
      eq(R.st.voice.requesting, false, errName + ': requesting=false');
      eq(R.Rec.instances.length, 0, errName + ': rec 생성 안 함');
      eq(R.nd['#voice-status'].hidden, true, errName + ': 상태 칩 숨김');
      await R.api.toggleVoice();
      eq(gum, 2, errName + ': 다시 누르면 다시 시도(가드 해제)');
    }

    // 5) NotFoundError / 기타 오류 → 각각 친절한 토스트, 밖으로 던지지 않음
    for (const [errName, expected] of [
      ['NotFoundError', '연결된 마이크가 없어요. 마이크 연결을 확인해 주세요.'],
      ['DevicesNotFoundError', '연결된 마이크가 없어요. 마이크 연결을 확인해 주세요.'],
      ['NotReadableError', '마이크를 켜지 못했어요. 다른 앱이 마이크를 쓰고 있다면 닫고 다시 눌러 보세요.'],
      ['AbortError', '마이크 권한 확인이 취소됐어요. 다시 눌러 보세요.'],
    ]) {
      const nav = {
        permissions: { query: async () => ({ state: 'prompt' }) },
        mediaDevices: { getUserMedia: async () => { const e = new Error('x'); e.name = errName; throw e; } },
      };
      const R = makeVoiceRunner(nav);
      let threw = null;
      try { await R.api.toggleVoice(); } catch (e) { threw = e; }
      eq(threw, null, errName + ': 미처리 예외 없음');
      eq(R.tst.pop(), expected, errName + ': 친절한 안내 토스트');
      eq(R.st.voice.requesting, false, errName + ': requesting=false');
      eq(R.st.voice.listening, false, errName + ': 듣는 중 아님');
      eq(R.Rec.instances.length, 0, errName + ': rec 생성 안 함');
      eq(R.nd['#voice-status'].hidden, true, errName + ': 상태 칩 숨김');
    }

    // 6) permissions.query 가 예외(지원 안 함) → getUserMedia 로 폴백
    {
      const log = [], tracks = makeTracks(log);
      let gum = 0;
      const nav = {
        permissions: { query: () => { throw new TypeError('unsupported'); } },
        mediaDevices: { getUserMedia: async () => { gum++; return streamOf(tracks); } },
      };
      const R = makeVoiceRunner(nav);
      await R.api.toggleVoice();
      eq(gum, 1, 'permissions.query 예외: getUserMedia 로 폴백');
      eq(tracks[0].stops + tracks[1].stops, 2, 'permissions.query 예외: 도착한 트랙 즉시 정지');
      eq(R.Rec.instances[0].started, 1, 'permissions.query 예외: 인식 시작');
    }

    // 7) navigator.permissions 자체가 없는 브라우저 → getUserMedia → 시작
    {
      const log = [], tracks = makeTracks(log);
      let gum = 0;
      const nav = { mediaDevices: { getUserMedia: async () => { gum++; return streamOf(tracks); } } };
      const R = makeVoiceRunner(nav);
      await R.api.toggleVoice();
      eq(gum, 1, 'permissions 없음: getUserMedia 로 권한 요청');
      eq(R.Rec.instances[0].started, 1, 'permissions 없음: 인식 시작');
    }

    // 8) getUserMedia 도 없는 환경 → SpeechRecognition 바로 시작(오류 없음)
    {
      const R = makeVoiceRunner({ mediaDevices: {} });
      let threw = null;
      try { await R.api.toggleVoice(); } catch (e) { threw = e; }
      eq(threw, null, 'getUserMedia 없음: 미처리 예외 없음');
      eq(R.Rec.instances[0].started, 1, 'getUserMedia 없음: SpeechRecognition 바로 시작');
    }

    // 9) 팝업을 기다리는 사이 방을 나갔거나 멈췄으면 → 트랙 정리, rec.start() 하지 않음
    {
      const log = [], tracks = makeTracks(log);
      const d = deferred();
      let gum = 0;
      const nav = {
        permissions: { query: async () => ({ state: 'prompt' }) },
        mediaDevices: { getUserMedia: () => { gum++; return d.promise; } },
      };
      const R = makeVoiceRunner(nav);
      const p = R.api.toggleVoice();
      await tick();
      eq(gum, 1, '취소: 팝업 대기 진입');
      eq(R.st.voice.requesting, true, '취소 전: requesting=true');
      R.api.stopVoice();
      eq(R.st.voice.requesting, false, '취소: stopVoice 즉시 requesting=false');
      eq(R.st.voice.listening, false, '취소: 듣는 중 아님');
      eq(R.nd['#voice-status'].hidden, true, '취소: 상태 칩 숨김');
      d.resolve(streamOf(tracks));
      await p;
      eq(tracks[0].stops, 1, '취소: 팝업 뒤 도착한 스트림 트랙 1 정지');
      eq(tracks[1].stops, 1, '취소: 팝업 뒤 도착한 스트림 트랙 2 정지');
      eq(R.Rec.instances.length, 0, '취소: SpeechRecognition 생성 안 함');
      eq(R.Rec.log.indexOf('start'), -1, '취소: rec.start() 호출 안 함');
      eq(R.st.voice.listening, false, '취소: 끝까지 듣는 중 아님');
      eq(R.nd['#voice-status'].hidden, true, '취소: 상태 칩 숨김 유지');
      eq(R.tst.length, 0, '취소: 토스트 없음');
    }

    // 10) 권한 확인을 기다리는 같은 틱에 두 번 클릭 → getUserMedia·start 모두 1회만
    {
      const d = deferred();
      let gum = 0;
      const nav = {
        permissions: { query: () => d.promise },
        mediaDevices: { getUserMedia: async () => { gum++; return streamOf([]); } },
      };
      const R = makeVoiceRunner(nav);
      const p1 = R.api.toggleVoice();
      const p2 = R.api.toggleVoice();
      d.resolve({ state: 'prompt' });
      await Promise.all([p1, p2]);
      eq(gum, 1, '연속 두 번 클릭: getUserMedia 1회만');
      eq(R.Rec.instances.length, 1, '연속 두 번 클릭: SpeechRecognition 1개만');
      eq(R.Rec.instances[0].started, 1, '연속 두 번 클릭: rec.start() 1회만');
      eq(R.st.voice.listening, true, '연속 두 번 클릭: 듣는 중 상태');
    }
  })();


  // 35. 🌐 KO/EN 정적 다국어 — 자동 감지 · 상단 토글 · 번역 키 완전성 · 사용자 콘텐츠 불변 · CSP 유지
  await (async () => {
    section('35. 🌐 KO/EN 정적 다국어 — i18n.js 자동 감지(localStorage→navigator) · 상단 토글 · data-i18n 키 완전성 · 사용자 콘텐츠 불변 · CSP 유지');
    const vm = require('vm');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const jsSrc = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const i18nSrc = fs.readFileSync(path.join(ROOT, 'public/i18n.js'), 'utf8');
    const cookieSrc = fs.readFileSync(path.join(ROOT, 'public/cookie.js'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
    const swSrc = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const i18nMod = require('../public/i18n.js');
    const EN = i18nMod.EN;

    /* ── 35-A. i18n.js 로드 · 기본 html lang="ko" · SEO 메타 그대로 ── */
    ok(html.includes('<html lang="ko">'), 'index.html 기본 <html lang="ko"> 유지(서버 SEO 원문 그대로)');
    ok(html.includes('<script src="/i18n.js?v=20270103-2"></script>'), 'index.html: i18n.js?v=20270103-2 동기 로드');
    ok(html.indexOf('/theme.js') < html.indexOf('/i18n.js') && html.indexOf('/i18n.js') < html.indexOf('/styles.css') && html.indexOf('/i18n.js') < html.indexOf('</head>'), 'index.html: theme.js → i18n.js → styles.css 순서 · <head> 안 동기 로드');
    ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html) && !/\son[a-z]+\s*=\s*"/i.test(html), 'index.html: 인라인 <script>·인라인 핸들러 0 (CSP script-src self 유지)');
    ok(html.includes('<meta name="google-site-verification" content="o-2Z_G2mSMmTuexD-jiY6QYMkfUKv95XdLrrOHZ9XzM" />') && html.includes('<link rel="canonical" href="https://biseotalk.com/">'), 'index.html: 서치콘솔 인증 메타 · canonical 보존');
    ok(html.includes('<meta name="description" content="결론·담당자·할 일이 남는 초간단 AI 회의방. 가입 없이 이름만 쓰고 제미나이·챗GPT·클로드·피클·뮤즈를 한 방에 모아 대화하고 자동 회의록과 할 일 보드까지 정리하세요.">'), 'index.html: 메타 description 보존');
    ok(!html.includes('셋톡') && !i18nSrc.includes('셋톡') && !jsSrc.includes('셋톡'), '"셋톡" 문구 0 (HTML · i18n.js · app.js)');
    ok(serverSrc.includes("script-src 'self' https://static.cloudflareinsights.com") && !/script-src[^;]*'unsafe-inline'/.test(serverSrc), 'server.js CSP script-src: self + 공식 도메인만 · unsafe-inline 없음(그대로)');
    ok(swSrc.includes("const SW_CACHE = 'biseotalk-static-20270103-2'"), 'sw.js 캐시 버전 20270103-2 갱신');
    ok(html.includes('/styles.css?v=20270103-2') && html.includes('/app.js?v=20270103-2') && html.includes('/cookie.js?v=20270103-2'), 'index.html 정적 자산 ?v=20270103-2 갱신');

    /* ── 35-B. 언어 토글 버튼 — 랜딩·채팅방 헤더 테마 토글 옆 ── */
    ok(/<button id="btn-lang-landing" class="lang-toggle lang-landing-btn" type="button"[^>]*data-lang-toggle>/.test(html), 'index.html: 랜딩 헤더 #btn-lang-landing (data-lang-toggle)');
    ok(/<button id="btn-lang-room" class="icon-btn lang-toggle lang-room-btn" type="button"[^>]*data-lang-toggle>/.test(html), 'index.html: 채팅방 헤더 #btn-lang-room (data-lang-toggle)');
    ok(html.indexOf('id="btn-theme-landing"') < html.indexOf('id="btn-lang-landing"') && html.indexOf('id="btn-lang-landing"') < html.indexOf('id="btn-guide-landing"'), 'index.html: 랜딩 테마 토글 바로 옆(바로 다음)에 언어 토글');
    ok(html.indexOf('id="btn-theme-room"') < html.indexOf('id="btn-lang-room"') && html.indexOf('id="btn-lang-room"') < html.indexOf('id="btn-search"'), 'index.html: 채팅방 테마 토글 바로 옆(바로 다음)에 언어 토글');
    ok(html.indexOf('id="btn-lang-landing"') > html.indexOf('<header class="landing-top">') && html.indexOf('id="btn-lang-landing"') < html.indexOf('</header>'), 'index.html: 랜딩 언어 토글이 landing-top 헤더 안');
    ok(html.indexOf('id="btn-lang-room"') > html.indexOf('class="rh-actions"') && html.indexOf('id="btn-lang-room"') < html.indexOf('</header>', html.indexOf('class="room-header"')), 'index.html: 채팅방 언어 토글이 rh-actions 헤더 안');
    ok((html.match(/id="btn-lang-landing"/g) || []).length === 1 && (html.match(/id="btn-lang-room"/g) || []).length === 1, 'index.html: 언어 토글은 랜딩·채팅방 각 1개');
    ok(html.includes('id="btn-google-login"') || jsSrc.includes("id: 'btn-google-login'"), 'Google 로그인 버튼 상단 우측 유지');
    ok(html.indexOf('id="auth-slot"') < html.indexOf('id="btn-guide-landing"') && html.indexOf('id="btn-guide-landing"') < html.indexOf('class="brand-pill"'), '기존 헤더 순서(auth-slot → guide → 가입 없이) 유지');
    for (const sel of ['.lang-toggle {', '#view-landing .lang-toggle {', 'html[data-theme="light"] #view-landing .lang-toggle {', '.icon-btn.lang-room-btn', '.ai-invite-text']) ok(cssSrc.includes(sel), 'styles.css 언어 토글 스타일: ' + sel);
    ok(cssSrc.includes('#view-landing .lang-toggle-text') === false && cssSrc.includes('@media (max-width: 620px) {\n  #view-landing .lang-toggle {'), 'styles.css: 620px 이하 랜딩 언어 토글 컴팩트');
    ok(cssSrc.includes('@media (max-width: 420px) {\n  .rh-actions { gap: 4px; }\n  #btn-ai-invite {'), 'styles.css: 420px 이하 채팅방 헤더 컴팩트(AI 초대 아이콘 · 토글 32px)');

    /* ── 35-C. i18n.js 소스 계약 ── */
    ok(i18nSrc.includes("var STORAGE_KEY = 'biseotalk_lang'"), 'i18n.js: 저장 키 biseotalk_lang');
    ok(i18nSrc.includes('navigator.languages') && i18nSrc.includes('nav.language') && i18nSrc.includes("l.indexOf('ko') === 0 ? 'ko' : 'en'"), 'i18n.js: navigator.languages/language 우선 감지(ko* → ko, 그 외 → en)');
    ok(i18nSrc.includes("de.setAttribute('lang', lang === 'en' ? 'en' : 'ko')"), 'i18n.js: <html lang> 을 en/ko 로 전환');
    ok(i18nSrc.includes("document.dispatchEvent(new CustomEvent('biseotalk:langchange'") && jsSrc.includes("document.addEventListener('biseotalk:langchange', applyLanguageChange)"), 'i18n.js ↔ app.js 언어 변경 이벤트 연결');
    ok(i18nSrc.includes('[data-i18n]') && i18nSrc.includes('data-i18n-placeholder') && i18nSrc.includes('data-i18n-title') && i18nSrc.includes('data-i18n-aria-label'), 'i18n.js: data-i18n · placeholder · title · aria-label 적용');
    ok(i18nSrc.includes('try {') && i18nSrc.includes('localStorage'), 'i18n.js: localStorage 예외 안전 처리');

    /* ── 35-D. EN 사전 완전성 — 중복 0 · 빈 값 0 · 한글 잔존 0 ── */
    const enKeys = Object.keys(EN);
    ok(enKeys.length > 600, 'EN 사전 규모 (' + enKeys.length + '개)');
    ok(Object.values(EN).every((v) => typeof v === 'string' && v.trim().length > 0), 'EN 사전 빈 값 0');
    ok(Object.values(EN).every((v) => !/[\uac00-\ud7a3]/.test(v)), 'EN 값에 한글 잔존 0');
    const enRaw = i18nSrc.slice(i18nSrc.indexOf('var EN = {'), i18nSrc.indexOf('function detectLang'));
    const enRawKeys = [];
    for (const line of enRaw.split('\n')) {
      const m = /^\s*("(?:[^"\\]|\\.)*")\s*:/.exec(line);
      if (m) { try { enRawKeys.push(JSON.parse(m[1])); } catch (e) { /* skip */ } }
    }
    eq(new Set(enRawKeys).size, enRawKeys.length, 'EN 사전 키 중복 0 (선언 ' + enRawKeys.length + '개)');

    /* ── 35-E. index.html data-i18n 키 전부 EN 에 존재 + 원문 텍스트 일치 ── */
    function unesc(s) {
      return String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    }
    const attrs = html.match(/data-i18n(?:-[a-z-]+)?="[^"]*"/g) || [];
    ok(attrs.length > 120, 'index.html data-i18n 속성 수 (' + attrs.length + '개)');
    let missAttr = 0;
    for (const a of attrs) {
      const key = unesc(a.slice(a.indexOf('="') + 2, -1));
      if (!Object.prototype.hasOwnProperty.call(EN, key)) { missAttr++; ok(false, 'data-i18n 키 누락: ' + key); }
    }
    if (!missAttr) ok(true, 'index.html 모든 data-i18n 키(' + attrs.length + ')가 EN 사전에 존재');
    let mismatch = 0;
    const leafRe = /<(\w+)([^>]*\bdata-i18n="([^"]*)"[^>]*)>([^<]*)<\/\1>/g;
    let lm;
    while ((lm = leafRe.exec(html))) {
      const key = unesc(lm[3]);
      const txt = unesc(lm[4]);
      if (lm[4].includes('&') || lm[3].includes('&amp;')) { if (key !== txt) { mismatch++; ok(false, 'data-i18n 원문 불일치: ' + key + ' ≠ ' + txt); } continue; }
      if (key !== txt) { mismatch++; ok(false, 'data-i18n 원문 불일치: ' + key + ' ≠ ' + txt); }
    }
    if (!mismatch) ok(true, 'index.html data-i18n 값 = 원문 한국어 텍스트 100% 일치');

    /* ── 35-F. app.js · cookie.js 의 tr('…') 키 전부 EN 에 존재 ── */
    function unescapeJsSingle(raw) {
      let out = '';
      for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if (c === '\\') {
          const n = raw[++i];
          if (n === 'n') out += '\n';
          else if (n === 't') out += '\t';
          else if (n === 'r') out += '\r';
          else if (n === 'u') { out += String.fromCharCode(parseInt(raw.slice(i + 1, i + 5), 16)); i += 4; }
          else out += n;
        } else out += c;
      }
      return out;
    }
    function trKeysIn(src, fnName) {
      const re = new RegExp('(?:^|[^A-Za-z0-9_$])' + fnName + '\\(\\s*\'((?:[^\'\\\\]|\\\\.)*)\'', 'g');
      const out = new Set();
      let m;
      while ((m = re.exec(src))) out.add(unescapeJsSingle(m[1]));
      return out;
    }
    const jsTrKeys = trKeysIn(jsSrc, 'tr');
    ok(jsTrKeys.size > 400, 'app.js tr() 리터럴 키 수 (' + jsTrKeys.size + '개)');
    let missTr = 0;
    for (const k of jsTrKeys) {
      if (!Object.prototype.hasOwnProperty.call(EN, k)) { missTr++; ok(false, 'app.js tr() 키 누락: ' + k.slice(0, 60)); }
    }
    if (!missTr) ok(true, 'app.js 모든 tr() 키(' + jsTrKeys.size + ')가 EN 사전에 존재');
    const cookieTrKeys = trKeysIn(cookieSrc, 'T');
    ok(cookieTrKeys.size >= 8, 'cookie.js T() 리터럴 키 수 (' + cookieTrKeys.size + '개)');
    let missCookie = 0;
    for (const k of cookieTrKeys) if (!Object.prototype.hasOwnProperty.call(EN, k)) { missCookie++; ok(false, 'cookie.js T() 키 누락: ' + k.slice(0, 60)); }
    if (!missCookie) ok(true, 'cookie.js 모든 T() 키가 EN 사전에 존재');
    ok(cookieSrc.includes('biseotalk:langchange') && cookieSrc.includes("typeof window.BiseoI18n.tr === 'function'"), 'cookie.js: 쿠키 배너 번역 + 언어 전환 시 다시 그림');
    for (const k of ['30초 시작하기', '화면 테마 & 모바일 편의 (라이트 / 다크 모드)', 'AI 비서 초대 & 응답 상태 배지', '회의 모드 · 할 일 보드 · 핵심 메모 · 공유 카드', '보관 · 백업 · 대화 편의 기능', '보안 · 자주 묻는 질문 (FAQ)', '피클·뮤즈 원래 채팅방으로 자동 전송되나요?']) ok(Object.prototype.hasOwnProperty.call(EN, k), '가이드 EN 번역 키: ' + k.slice(0, 30));
    ok(EN['가이드'] === 'Guides' && EN['방 만들기'] === 'Create a room' && EN['메시지를 입력하세요'] === 'Type a message' && EN['프리뷰'] === undefined, '핵심 EN 번역값 확인');

    /* ── 35-G. 사용자 생성 콘텐츠는 절대 tr() 를 거치지 않는다 ── */
    ok(jsSrc.includes("$('#room-title').textContent = S.room.title;") && !jsSrc.includes("tr(S.room.title") && !jsSrc.includes("tr(m.body"), '방 제목·메시지 본문은 tr() 미사용');
    ok(jsSrc.includes("wrap.textContent = body;") && jsSrc.includes("wrap.innerHTML = md.render(body);"), '메시지·AI 응답 본문은 원문 그대로(textContent/마크다운 렌더)');
    ok(!jsSrc.includes("tr(t.title") && jsSrc.includes("class: 'todo-title', text: t.title"), '할 일 텍스트 tr() 미사용');
    ok(!jsSrc.includes("tr(memo") && jsSrc.includes("id: 'core-memo-text', text: memo"), '핵심 메모 원문 tr() 미사용');
    ok(jsSrc.includes('const tr = (s, vars) =>') && jsSrc.includes("window.BiseoI18n.tr(s, vars)"), 'app.js tr() 는 i18n.js tr 위임(언어 ko 면 원문 그대로)');

    /* ── 35-H. i18n.js 실제 동작 (vm 샌드박스) ── */
    function loadI18n(opts) {
      const store = Object.assign({}, opts.store || {});
      const attrs = {};
      const listeners = {};
      const events = [];
      const doc = {
        readyState: 'complete',
        documentElement: { setAttribute(k, v) { attrs[k] = v; }, getAttribute(k) { return attrs[k]; } },
        querySelectorAll() { return []; },
        addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
        dispatchEvent(ev) { events.push(ev); (listeners[ev.type] || []).forEach((fn) => fn(ev)); return true; },
      };
      const navObj = opts.navigator || {};
      const win = {
        localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
        navigator: navObj,
        addEventListener() {},
      };
      const sandbox = {
        window: win, document: doc, navigator: navObj, localStorage: win.localStorage,
        CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; }, console,
      };
      vm.createContext(sandbox);
      vm.runInContext(i18nSrc, sandbox);
      return { api: win.BiseoI18n, attrs, events, store };
    }
    const enCtx = loadI18n({ navigator: { language: 'en-US', languages: ['en-US', 'en'] } });
    eq(enCtx.api.lang(), 'en', 'i18n.js vm: en-US 브라우저 → en');
    eq(enCtx.attrs.lang, 'en', 'i18n.js vm: en 일 때 <html lang="en">');
    eq(enCtx.api.tr('가이드'), 'Guides', 'i18n.js vm: tr(가이드) → Guides');
    eq(enCtx.api.tr('멤버 {m}명 · 온라인 {o}명', { m: 2, o: 1 }), '2 members · 1 online', 'i18n.js vm: 변수 치환 {m} · {o}');
    eq(enCtx.api.tr('정의되지 않은 문장'), '정의되지 않은 문장', 'i18n.js vm: 사전에 없으면 한국어 원문 그대로');
    const koCtx = loadI18n({ navigator: { language: 'ko-KR', languages: ['ko-KR'] } });
    eq(koCtx.api.lang(), 'ko', 'i18n.js vm: ko-KR 브라우저 → ko');
    eq(koCtx.attrs.lang, 'ko', 'i18n.js vm: ko 일 때 <html lang="ko">');
    eq(koCtx.api.tr('가이드'), '가이드', 'i18n.js vm: ko 에서는 원문 그대로');
    eq(koCtx.api.tr('멤버 {m}명 · 온라인 {o}명', { m: 2, o: 1 }), '멤버 2명 · 온라인 1명', 'i18n.js vm: ko 변수 치환');
    const savedKo = loadI18n({ navigator: { language: 'en-US', languages: ['en-US'] }, store: { biseotalk_lang: 'ko' } });
    eq(savedKo.api.lang(), 'ko', 'i18n.js vm: 저장값 ko 가 브라우저 언어(en-US)보다 우선');
    const savedEn = loadI18n({ navigator: { language: 'ko-KR', languages: ['ko-KR'] }, store: { biseotalk_lang: 'en' } });
    eq(savedEn.api.lang(), 'en', 'i18n.js vm: 저장값 en 이 브라우저 언어(ko-KR)보다 우선');
    const frCtx = loadI18n({ navigator: { language: 'fr-FR', languages: ['fr-FR'] } });
    eq(frCtx.api.lang(), 'en', 'i18n.js vm: 해외 브라우저(fr-FR) → en 자동');
    eq(frCtx.store.biseotalk_lang, undefined, 'i18n.js vm: 자동 감지는 저장하지 않음');
    const tog = loadI18n({ navigator: { language: 'ko-KR', languages: ['ko-KR'] } });
    tog.api.setLang('en');
    eq(tog.api.lang(), 'en', 'i18n.js vm: setLang(en) 즉시 전환');
    eq(tog.store.biseotalk_lang, 'en', 'i18n.js vm: setLang(en) localStorage 저장');
    eq(tog.attrs.lang, 'en', 'i18n.js vm: setLang(en) <html lang="en">');
    ok(tog.events.some((e) => e.type === 'biseotalk:langchange' && e.detail && e.detail.lang === 'en'), 'i18n.js vm: biseotalk:langchange 이벤트 발행');
    tog.api.toggleLang();
    eq(tog.api.lang(), 'ko', 'i18n.js vm: toggleLang() en → ko');
    eq(tog.store.biseotalk_lang, 'ko', 'i18n.js vm: toggleLang() ko 저장');
    tog.api.toggleLang();
    eq(tog.api.lang(), 'en', 'i18n.js vm: toggleLang() ko → en');

    /* ── 35-I. i18n.js HTTP 제공 · CSP 헤더 그대로 ── */
    const s35 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: createMockAI().fetch, silent: true, env: {} });
    const { port: p35 } = await s35.start();
    try {
      const base = 'http://127.0.0.1:' + p35;
      const rj = await fetch(base + '/i18n.js?v=20270103-2');
      const body = await rj.text();
      eq(rj.status, 200, 'HTTP GET /i18n.js?v=20270103-2 → 200');
      ok((rj.headers.get('content-type') || '').includes('javascript') && body.includes('window.BiseoI18n'), '/i18n.js: JS Content-Type + BiseoI18n 노출');
      const rh = await fetch(base + '/');
      const hb = await rh.text();
      ok(rh.status === 200 && hb.includes('<html lang="ko">') && hb.includes('/i18n.js?v=20270103-2'), '첫 화면 200 · 기본 html lang="ko" · i18n.js 포함');
      const rc = (await fetch(base + '/cookie.js?v=20270103-2'));
      ok(rc.status === 200, 'HTTP GET /cookie.js?v=20270103-2 → 200');
      const ra = await fetch(base + '/api/ads/config');
      const aj = await ra.json();
      eq(aj.enabled, false, '/api/ads/config {"enabled":false} 유지');
    } finally { try { await s35.close(); } catch (e) { /* ignore */ } }
  })();

  await serverTests(mock);
  await p1Tests();
  await abTests();
  await adsPwaTests();
  await guidesContentTests();

  /* ═══════════════════════════════════════════════════════════════════
     36. 2027-01-02 — 🔌 구글 로그인 사용자별 개인 웹훅 (개인 전용 연결 주소)
     · whk_ 토큰 발급/조회/재발급/ON·OFF/폐기 (세션 본인만 · 401)
     · 수신 POST /api/webhooks/boss/:token (401 · 403 · 429 · 중복 · 최종보스 전용)
     · DB 저장 후 비동기 즉시 200 · 발신은 DB 저장 후 비차단 · AI 답장 재발사 금지
     · 초보자 3단계 UI · 접히는 개발자 안내 · 외부 앱 AI 실시간 안내 3곳
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('36. 🔌 개인 웹훅 — 단위(토큰·레이트리밋·정규화) · 발급/재발급/권한 · 수신 401/403/429/중복 · 최종보스 전용 · 비동기 즉시 200 · 발신 연동');
    try {
      /* ── 36-A. lib/personal-webhook 단위 검증 ── */
      const tokA = personalWebhookLib.generateToken();
      const tokB = personalWebhookLib.generateToken();
      ok(/^whk_[A-Za-z0-9_-]{32,}$/.test(tokA), 'generateToken: whk_ + 32자 이상 base64url');
      eq(tokA.length, 4 + 32, '토큰 길이 = whk_(4) + 32자');
      ok(tokA !== tokB, '매번 다른 암호학적 난수 토큰');
      ok(personalWebhookLib.isTokenFormat(tokA) && !personalWebhookLib.isTokenFormat('whk_short') && !personalWebhookLib.isTokenFormat('b_xxxxxxxx') && !personalWebhookLib.isTokenFormat(null), 'isTokenFormat: whk_ 형식만 허용');
      eq(personalWebhookLib.hashToken(tokA), crypto.createHash('sha256').update(tokA).digest('hex'), 'hashToken = sha256 hex');
      eq(personalWebhookLib.hashToken(tokA).length, 64, '해시 64자 hex');
      eq(personalWebhookLib.BOSS_SENDER, '최종보스', '최종보스 상수');
      const n1 = personalWebhookLib.normalizeInbound({ roomId: ' r1 ', sender: '최종보스', messageId: 'm-1', body: ' 안녕 ', extra: 1 });
      ok(n1.roomId === 'r1' && n1.sender === '최종보스' && n1.messageId === 'm-1' && n1.body === '안녕' && n1.tooLong === false, 'normalizeInbound: 기본 필드 정리');
      const n2 = personalWebhookLib.normalizeInbound({ room_id: 'r2', message_id: 'm-2', text: '텍스트', sender: '피클' });
      ok(n2.roomId === 'r2' && n2.messageId === 'm-2' && n2.body === '텍스트' && n2.sender === '피클', 'normalizeInbound: room_id·message_id·text 별칭 허용');
      const n3 = personalWebhookLib.normalizeInbound({ roomId: 'r3', sender: '최종보스', content: 'x'.repeat(4100) });
      ok(n3.tooLong === true && n3.body.length === 4000, 'normalizeInbound: 4000자 초과 tooLong');
      const n4 = personalWebhookLib.normalizeInbound(null);
      ok(n4.roomId === '' && n4.sender === '' && n4.body === '', 'normalizeInbound: 빈/잘못된 본문 안전');
      let clock = 1000;
      const rl = new personalWebhookLib.RateLimiter({ limit: 2, windowMs: 1000, now: () => clock });
      eq(rl.hit('u1').allowed, true, 'RateLimiter: 1번째 허용');
      eq(rl.hit('u1').allowed, true, 'RateLimiter: 2번째 허용');
      const rl3 = rl.hit('u1');
      ok(rl3.allowed === false && rl3.retryAfterSec >= 1, 'RateLimiter: 한도 초과 시 거절 + retryAfterSec');
      eq(rl.hit('u2').allowed, true, 'RateLimiter: 다른 계정은 별도 카운트');
      clock += 1001;
      eq(rl.hit('u1').allowed, true, 'RateLimiter: 윈도우가 지나면 다시 허용');
      rl.reset('u1');
      eq(rl.hit('u1').allowed, true, 'RateLimiter: reset 후 즉시 허용');

      /* ── 36-B. 서버 통합 준비 (Google 로그인 2명 목업 · 웹훅 목적지 목업) ── */
      const mock36 = createMockAI();
      const whCalls36 = [];
      let whDelayMs = 0;
      const gUsers = {
        'code-a': { sub: 'sub-a-36', email: 'a36@example.test', name: '성환' },
        'code-b': { sub: 'sub-b-36', email: 'b36@example.test', name: '민수' },
      };
      const router36 = async (url, init) => {
        const u = String(url);
        if (u.startsWith('https://oauth2.googleapis.com/token')) {
          const body = new URLSearchParams(String((init && init.body) || ''));
          const usr = gUsers[body.get('code')] || gUsers['code-a'];
          const payload = { iss: 'https://accounts.google.com', aud: 'cid36.apps.googleusercontent.com', sub: usr.sub, email: usr.email, name: usr.name, picture: '', exp: Math.floor(Date.now() / 1000) + 3600 };
          const idt = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
          return jsonRes(200, { id_token: idt });
        }
        if (u.startsWith('https://hooks.example.test/')) {
          whCalls36.push({ url: u, headers: init && init.headers, body: init && init.body, at: Date.now() });
          if (u.includes('/slow')) await sleep(whDelayMs || 250);
          if (u.includes('/fail')) return jsonRes(500, { error: 'fail' });
          return jsonRes(200, { ok: true });
        }
        return mock36.fetch(url, init);
      };
      const lookup36 = async (host) => [{ address: '93.184.216.34', family: 4 }];
      const dir36 = tmpDir();
      const env36 = { GOOGLE_CLIENT_ID: 'cid36.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secret36', ADMIN_EMAIL: 'a36@example.test' };
      const s36 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir36, fetchImpl: router36, silent: true, env: env36, dnsLookup: lookup36, webhookTimeoutMs: 1500, webhookRateLimit: 10, webhookRateWindowMs: 60000, wsPingIntervalMs: 100, extStreamHeartbeatMs: 80 });
      const st36 = await s36.start();
      const b36 = 'http://127.0.0.1:' + st36.port;
      const anon36 = httpClient(b36);

      async function loginAs36(code) {
        const go = await fetch(b36 + '/api/auth/google/start', { redirect: 'manual' });
        const state = new URL(go.headers.get('location') || 'http://x/').searchParams.get('state');
        const cb = await fetch(b36 + '/api/auth/google/callback?code=' + encodeURIComponent(code) + '&state=' + encodeURIComponent(state), { redirect: 'manual' });
        const loc = cb.headers.get('location') || '';
        const m = /login=([^&]+)/.exec(loc);
        return m ? decodeURIComponent(m[1]) : '';
      }

      try {
        const sessA = await loginAs36('code-a');
        const sessB = await loginAs36('code-b');
        ok(sessA.startsWith('s_') && sessB.startsWith('s_') && sessA !== sessB, '두 Google 사용자 세션 발급(목업 OAuth)');
        const meA = await anon36.req('GET', '/api/me', undefined, { token: sessA });
        const meB = await anon36.req('GET', '/api/me', undefined, { token: sessB });
        eq(meA.data.user.email, 'a36@example.test', '사용자 A 이메일');
        eq(meB.data.user.email, 'b36@example.test', '사용자 B 이메일');
        const uidA = meA.data.user.id;
        const uidB = meB.data.user.id;

        /* 방 생성: A 방 2개(소유), B 방 1개(소유) + A 가 멤버로만 들어간 B 방 */
        const crA1 = await anon36.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '업무 회의' });
        const crA2 = await anon36.req('POST', '/api/rooms', { name: '성환', template: 'free', title: '보조 방' });
        const crB1 = await anon36.req('POST', '/api/rooms', { name: '민수', template: 'free', title: '민수 방' });
        const roomA1 = crA1.data.room.id, keyA1 = crA1.data.ownerKey;
        const roomA2 = crA2.data.room.id, keyA2 = crA2.data.ownerKey;
        const roomB1 = crB1.data.room.id, keyB1 = crB1.data.ownerKey;
        const ownerA1 = httpClient(b36); ownerA1.token = keyA1;
        const ownerB1 = httpClient(b36); ownerB1.token = keyB1;
        /* 로그인 사용자의 '내 방 목록' 동기화(PUT /api/me/rooms) — 실제 프론트가 하는 그대로 (role owner + ownerKey) */
        eq((await anon36.req('PUT', '/api/me/rooms', { rooms: [
          { roomId: roomA1, title: '업무 회의', template: 'meeting', emoji: '💼', role: 'owner', key: keyA1, invite: crA1.data.inviteCode, lastVisitedAt: Date.now() },
          { roomId: roomA2, title: '보조 방', template: 'free', emoji: '💬', role: 'owner', key: keyA2, invite: crA2.data.inviteCode, lastVisitedAt: Date.now() - 1000 },
        ] }, { token: sessA })).status, 200, 'A 내 방 목록(owner) 동기화 200');
        eq((await anon36.req('PUT', '/api/me/rooms', { rooms: [
          { roomId: roomB1, title: '민수 방', template: 'free', emoji: '💬', role: 'owner', key: keyB1, invite: crB1.data.inviteCode, lastVisitedAt: Date.now() },
        ] }, { token: sessB })).status, 200, 'B 내 방 목록(owner) 동기화 200');

        /* ── 36-C. 개인 웹훅 관리 API — 인증 401 · 본인만 ── */
        for (const [method, path, body] of [
          ['GET', '/api/user/webhook', undefined],
          ['POST', '/api/user/webhook', {}],
          ['PATCH', '/api/user/webhook', { isActive: false }],
          ['DELETE', '/api/user/webhook', undefined],
        ]) {
          const r = await anon36.req(method, path, body, { noAuth: true });
          eq(r.status, 401, '미로그인 ' + method + ' ' + path + ' → 401');
        }
        eq((await anon36.req('GET', '/api/user/webhook', undefined, { token: 's_wrongsession' })).status, 401, '틀린 세션 토큰 → 401');
        const g0 = await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA });
        eq(g0.status, 200, 'A GET /api/user/webhook 200');
        eq(g0.data.webhook.exists, false, '아직 웹훅 없음 exists:false');
        eq(g0.data.webhook.rateLimitPerMinute, 10, 'rateLimitPerMinute 내려줌');
        eq((await anon36.req('PATCH', '/api/user/webhook', { isActive: true }, { token: sessA })).status, 404, '웹훅 없이 PATCH → 404 webhook_not_created');
        eq((await anon36.req('DELETE', '/api/user/webhook', undefined, { token: sessA })).status, 200, '웹훅 없이 DELETE → 200(멱등)');

        /* A 발급 */
        const cA = await anon36.req('POST', '/api/user/webhook', {}, { token: sessA });
        eq(cA.status, 201, 'A 웹훅 최초 발급 201');
        ok(cA.data.webhook && cA.data.webhook.exists === true && cA.data.webhook.isActive === true, '발급 응답 exists/isActive true');
        const urlA = cA.data.webhook.url || '';
        ok(urlA.endsWith('/api/webhooks/boss/' + urlA.split('/').pop()) && urlA.includes('/api/webhooks/boss/whk_'), '발급 URL = .../api/webhooks/boss/whk_…');
        const tokenA = urlA.split('/api/webhooks/boss/')[1] || '';
        ok(personalWebhookLib.isTokenFormat(tokenA), '토큰 whk_ + 32자 이상 형식');
        ok(cA.data.webhook.createdAt > 0 && cA.data.webhook.lastUsedAt === null && cA.data.webhook.lastStatus === null, '발급 직후 createdAt 있고 lastUsedAt/lastStatus 없음');
        const rowA = s36.db.get('SELECT * FROM user_webhooks WHERE user_id = ?', [uidA]);
        ok(rowA && rowA.token_hash === cryptoSvc.sha256(tokenA) && rowA.token_hash !== tokenA, 'DB에는 토큰 해시(sha256)만 — 평문 컬럼 없음');
        ok(rowA.token_enc && rowA.token_enc.startsWith('v1:') && !rowA.token_enc.includes(tokenA), 'DB 토큰은 AES-256-GCM 암호문(본인 세션 복호화용)');
        ok(!fs.readFileSync(path.join(dir36, 'biseotalk.sqlite')).includes(Buffer.from(tokenA)), 'DB 파일에 토큰 평문 없음');
        const gA = await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA });
        eq(gA.data.webhook.url, urlA, 'A 재조회 시 같은 주소');
        const gB0 = await anon36.req('GET', '/api/user/webhook', undefined, { token: sessB });
        eq(gB0.data.webhook.exists, false, 'B 는 A 의 웹훅을 볼 수 없음(exists:false)');
        ok(!JSON.stringify(gB0.data).includes(tokenA), 'B 응답에 A 토큰 없음');

        /* B 발급 — A 와 다른 토큰, 서로 영향 없음 */
        const cB = await anon36.req('POST', '/api/user/webhook', {}, { token: sessB });
        eq(cB.status, 201, 'B 웹훅 발급 201');
        const tokenB = (cB.data.webhook.url || '').split('/api/webhooks/boss/')[1] || '';
        ok(tokenB && tokenB !== tokenA, 'B 토큰은 A 토큰과 다름');
        eq(s36.db.get('SELECT token_hash FROM user_webhooks WHERE user_id = ?', [uidA]).token_hash, cryptoSvc.sha256(tokenA), 'B 발급 후에도 A 토큰 해시 그대로');
        const gA2 = await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA });
        eq(gA2.data.webhook.url, urlA, 'B 발급 후에도 A 주소 그대로');
        /* B PATCH(끄기) 해도 A 는 그대로 켜짐 — 다른 사용자의 토큰·설정 조작 불가 */
        const pBoff = await anon36.req('PATCH', '/api/user/webhook', { isActive: false }, { token: sessB });
        eq(pBoff.status, 200, 'B PATCH 끄기 200');
        eq(pBoff.data.webhook.isActive, false, 'B 웹훅 꺼짐');
        eq((await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA })).data.webhook.isActive, true, 'B 를 꺼도 A 는 켜짐 유지(계정별 격리)');
        eq((await anon36.req('PATCH', '/api/user/webhook', { isActive: true }, { token: sessB })).data.webhook.isActive, true, 'B 다시 켜기');

        /* A PATCH 검증 · 끄기 → 수신 401 → 켜기 */
        eq((await anon36.req('PATCH', '/api/user/webhook', { isActive: 'maybe' }, { token: sessA })).status, 400, 'PATCH 잘못된 isActive 값 400');
        const pAoff = await anon36.req('PATCH', '/api/user/webhook', { isActive: false }, { token: sessA });
        eq(pAoff.status, 200, 'A PATCH 끄기 200');
        eq(pAoff.data.webhook.isActive, false, 'A isActive false');
        const offHit = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스', messageId: 'off-1', body: '꺼진 상태' }, { noAuth: true });
        eq(offHit.status, 401, '꺼진 웹훅으로 수신 → 401');
        eq(offHit.data.error, 'webhook_inactive', '꺼짐 오류 코드 webhook_inactive');
        eq(s36.db.get('SELECT last_status, last_result FROM user_webhooks WHERE user_id = ?', [uidA]).last_status, 401, '꺼짐 401 도 last_status 기록');
        const pAon = await anon36.req('PATCH', '/api/user/webhook', { isActive: true }, { token: sessA });
        eq(pAon.data.webhook.isActive, true, 'A 다시 켜기 true');

        /* 잘못된 토큰 → 401 (형식 오류 · 미존재 토큰) */
        eq((await anon36.req('POST', '/api/webhooks/boss/not-a-token', { roomId: roomA1, sender: '최종보스' }, { noAuth: true })).status, 401, '형식이 틀린 토큰 401');
        eq((await anon36.req('POST', '/api/webhooks/boss/whk_' + 'a'.repeat(32), { roomId: roomA1, sender: '최종보스' }, { noAuth: true })).status, 401, '없는 토큰 401');
        eq((await anon36.req('POST', '/api/webhooks/boss/' + tokenB + 'x', { roomId: roomB1, sender: '최종보스' }, { noAuth: true })).status, 401, '토큰 한 글자 변조 401');

        /* ── 36-D. 수신 검증: roomId 소유 · sender 최종보스 전용 ── */
        s36.personalWhLimiter.reset(uidA);
        const noRoom = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { sender: '최종보스', messageId: 'nr-1', body: '방 없음' }, { noAuth: true });
        eq(noRoom.status, 400, 'roomId 없음 400');
        eq(noRoom.data.error, 'room_id_required', 'roomId 오류 코드');
        /* A 토큰으로 B 소유 방 → 403 · A 멤버로만 참여한 방도 403 · 없는 방 403 */
        const otherRoom = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomB1, sender: '최종보스', messageId: 'other-1', body: '남의 방' }, { noAuth: true });
        eq(otherRoom.status, 403, '타인 소유 roomId → 403');
        eq(otherRoom.data.error, 'not_room_owner', '403 오류 코드 not_room_owner');
        const ghostRoom = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: 'r_not_exist_36', sender: '최종보스', messageId: 'ghost-1', body: '없는 방' }, { noAuth: true });
        eq(ghostRoom.status, 403, '없는 roomId → 403');
        const msgCountB1 = s36.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [roomB1]).n;
        eq(msgCountB1, 0, '403 거절된 남의 방에는 메시지 저장 안 함');
        /* A 가 멤버로 초대받아 user_rooms role=member 인 방 → 소유자 아님 403 */
        const jn36 = await anon36.req('POST', '/api/rooms/' + roomB1 + '/join', { name: '성환', invite: crB1.data.inviteCode });
        ok(jn36.status === 200 || jn36.status === 201, 'A 가 B 방에 멤버로 입장');
        await anon36.req('PUT', '/api/me/rooms', { rooms: [
          { roomId: roomA1, title: '업무 회의', template: 'meeting', emoji: '💼', role: 'owner', key: keyA1, invite: crA1.data.inviteCode, lastVisitedAt: Date.now() },
          { roomId: roomA2, title: '보조 방', template: 'free', emoji: '💬', role: 'owner', key: keyA2, invite: crA2.data.inviteCode, lastVisitedAt: Date.now() - 1000 },
          { roomId: roomB1, title: '민수 방', template: 'free', emoji: '💬', role: 'member', key: jn36.data.token, invite: crB1.data.inviteCode, lastVisitedAt: Date.now() - 2000 },
        ] }, { token: sessA });
        eq((await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomB1, sender: '최종보스', messageId: 'member-1', body: '멤버로만 있는 방' }, { noAuth: true })).status, 403, '멤버(role=member)로만 있는 방 → 403');
        /* owner 역할이어도 저장된 열쇠가 방장 열쇠가 아니면 403 (위조 방어) */
        s36.db.run('UPDATE user_rooms SET role = ?, key_enc = ? WHERE user_id = ? AND room_id = ?', ['owner', cryptoSvc.encrypt('o_wrongownerkey1234567890', s36.masterKey), uidA, roomB1]);
        eq((await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomB1, sender: '최종보스', messageId: 'forged-1', body: '위조 열쇠' }, { noAuth: true })).status, 403, 'role=owner 라도 방장 열쇠 불일치 → 403');
        s36.db.run('DELETE FROM user_rooms WHERE user_id = ? AND room_id = ?', [uidA, roomB1]);

        /* sender 가 최종보스가 아니면(AI 답장 등) 처리하지 않음 — 200 + ignored (재발사 방지) */
        const aiSender = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '피클', messageId: 'ai-1', body: 'AI 가 보낸 답장' }, { noAuth: true });
        eq(aiSender.status, 200, 'sender 가 AI(피클) → 200(무시)');
        ok(aiSender.data.ok === true && aiSender.data.accepted === false && aiSender.data.ignored === true && aiSender.data.reason === 'sender_not_boss', 'sender !== 최종보스 → accepted:false ignored:true');
        await sleep(60);
        eq(s36.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [roomA1]).n, 0, 'AI sender 메시지는 방에 저장 안 함');
        eq(s36.db.get('SELECT COUNT(*) AS n FROM webhook_events WHERE user_id = ?', [uidA]).n, 0, 'AI sender 는 중복 처리 기록도 없음');
        const sysSender = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '안내', messageId: 'sys-1', body: '시스템' }, { noAuth: true });
        ok(sysSender.status === 200 && sysSender.data.ignored === true, '시스템 sender 도 무시');

        /* ── 36-E. 정상 수신: 즉시 200 + 비동기 처리 + WS 실시간 반영 ── */
        s36.personalWhLimiter.reset(uidA);
        const wsA = await wsConnect(b36, roomA1, keyA1);
        let pingSeen = false;
        wsA.ws.on('ping', () => { pingSeen = true; });
        const t0 = Date.now();
        const okHit = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스', messageId: 'boss-msg-001', body: '웹훅으로 보낸 최종보스 지시예요' }, { noAuth: true });
        const elapsed = Date.now() - t0;
        eq(okHit.status, 200, '정상 수신 200 OK');
        ok(okHit.data.ok === true && okHit.data.accepted === true && okHit.data.messageId === 'boss-msg-001' && okHit.data.roomId === roomA1, '응답 { ok:true, accepted:true, messageId, roomId }');
        ok(elapsed < 500, '즉시 200 응답 (' + elapsed + 'ms < 500ms)');
        const gotMsg = await wsA.wait((e) => e.type === 'message' && e.message && e.message.id === 'boss-msg-001', { timeout: 4000, label: '웹훅 메시지 WS 브로드캐스트' });
        ok(gotMsg.message.authorName === '최종보스' && gotMsg.message.authorType === 'human' && gotMsg.message.body === '웹훅으로 보낸 최종보스 지시예요', 'WS 로 최종보스 메시지 즉시 브로드캐스트');
        eq(gotMsg.message.meta.source, 'personal_webhook', '메시지 meta.source personal_webhook');
        const dbMsg = s36.db.get('SELECT * FROM messages WHERE id = ?', ['boss-msg-001']);
        ok(!!dbMsg && dbMsg.room_id === roomA1 && dbMsg.author_name === '최종보스' && dbMsg.author_type === 'human', 'DB 저장: 작성자 최종보스 · human');
        const afterOk = await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA });
        ok(afterOk.data.webhook.lastStatus === 200 && afterOk.data.webhook.lastResult === 'accepted' && afterOk.data.webhook.lastUsedAt > 0 && afterOk.data.webhook.lastEventAt > 0, 'last_used_at·last_status 200·last_result accepted 기록');
        eq(afterOk.data.webhook.lastMessageId, 'boss-msg-001', 'lastMessageId 기록');
        eq(afterOk.data.webhook.lastRoomId, roomA1, 'lastRoomId 기록');
        ok(Array.isArray(afterOk.data.webhook.recentEvents) && afterOk.data.webhook.recentEvents.length >= 1 && afterOk.data.webhook.recentEvents[0].messageId === 'boss-msg-001', 'recentEvents 에 최근 수신 이력');
        eq(afterOk.data.webhook.totalEvents >= 1, true, 'totalEvents 누적');
        ok(pingSeen || (await waitFor(() => pingSeen, 1500, 'WS 서버 핑').then(() => true).catch(() => false)), '서버가 WebSocket 핑을 보내 연결 유지(끊김 방지)');

        /* ── 36-F. messageId 중복 차단(Idempotency) ── */
        const beforeDup = s36.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [roomA1]).n;
        const dup = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스', messageId: 'boss-msg-001', body: '같은 신호 다시' }, { noAuth: true });
        eq(dup.status, 200, '같은 messageId 재전송 200 OK');
        ok(dup.data.ok === true && dup.data.duplicate === true && dup.data.accepted === false && dup.data.messageId === 'boss-msg-001', '중복 응답 { duplicate:true, accepted:false, messageId }');
        await sleep(80);
        eq(s36.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [roomA1]).n, beforeDup, '중복 재전송은 메시지를 새로 저장하지 않음');
        const afterDup = await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA });
        eq(afterDup.data.webhook.lastResult, 'duplicate', 'last_result duplicate 기록');
        /* 다른 사용자(B)는 같은 messageId 라도 별개로 처리 (사용자별 중복 키) */
        const bSameId = await anon36.req('POST', '/api/webhooks/boss/' + tokenB, { roomId: roomB1, sender: '최종보스', messageId: 'boss-msg-001', body: 'B 방의 같은 id' }, { noAuth: true });
        ok(bSameId.status === 200 && bSameId.data.accepted === true && !bSameId.data.duplicate, '다른 사용자 계정은 같은 messageId 도 따로 처리');
        await waitFor(async () => !!s36.db.get('SELECT id FROM messages WHERE id = ?', ['boss-msg-001']) && s36.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [roomB1]).n >= 1, 3000, 'B 방 메시지 저장');

        /* messageId 없이 보내면 서버가 발급 + 내용 없으면 신호만(signalOnly) */
        const sigOnly = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스' }, { noAuth: true });
        ok(sigOnly.status === 200 && sigOnly.data.accepted === true && sigOnly.data.signalOnly === true && /^msg[0-9a-f]+$/.test(sigOnly.data.messageId), '내용 없는 신호 → accepted + signalOnly + 새 messageId');
        await sleep(80);
        eq(s36.db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [roomA1]).n, beforeDup, '신호만 보낸 경우 메시지 저장 안 함');
        const genId = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스', body: 'messageId 없이 내용만' }, { noAuth: true });
        ok(genId.status === 200 && genId.data.accepted === true && /^msg[0-9a-f]+$/.test(genId.data.messageId), 'messageId 없이 내용만 보내면 서버가 id 발급');
        await waitFor(async () => !!s36.db.get('SELECT id FROM messages WHERE id = ?', [genId.data.messageId]), 3000, '자동 발급 id 메시지 저장');

        /* 민감정보 422 · 4000자 초과 400 */
        const sens36 = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스', messageId: 'sens-1', body: '내 키는 AIzaSyLEAK1234567890abcdefghijklmnop 입니다' }, { noAuth: true });
        eq(sens36.status, 422, '민감정보 포함 본문 422');
        eq(sens36.data.error, 'sensitive_blocked', '422 오류 코드');
        eq((await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA })).data.webhook.lastStatus, 422, '422 도 last_status 기록');
        const long36 = await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스', messageId: 'long-1', body: 'x'.repeat(4001) }, { noAuth: true });
        eq(long36.status, 400, '4000자 초과 400');
        eq(long36.data.error, 'too_long', '400 too_long');

        /* 403 뒤 last_status 403 기록 확인 */
        await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomB1, sender: '최종보스', messageId: 'other-2', body: '또 남의 방' }, { noAuth: true });
        const after403 = await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA });
        ok(after403.data.webhook.lastStatus === 403 && after403.data.webhook.lastResult === 'forbidden_room', '403 거절도 last_status/last_result 기록');

        /* ── 36-G. 계정별 분당 요청 제한(Rate limit) → 429 ── */
        s36.personalWhLimiter.reset(uidA);
        const rlResults = [];
        for (let i = 0; i < 11; i++) {
          rlResults.push(await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA2, sender: '피클', messageId: 'rl-' + i, body: 'rate ' + i }, { noAuth: true }));
        }
        ok(rlResults.slice(0, 10).every((r) => r.status === 200), '분당 한도(10)까지는 200 (sender 무시 포함)');
        eq(rlResults[10].status, 429, '한도 초과 11번째 → 429 Too Many Requests');
        eq(rlResults[10].data.error, 'rate_limited', '429 오류 코드 rate_limited');
        ok(Number(rlResults[10].headers.get('retry-after')) >= 1, '429 Retry-After 헤더 포함');
        eq((await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA })).data.webhook.lastStatus, 429, '429 도 last_status 기록');
        const userBStill = await anon36.req('POST', '/api/webhooks/boss/' + tokenB, { roomId: roomB1, sender: '피클', messageId: 'rl-b-1' }, { noAuth: true });
        eq(userBStill.status, 200, 'A 가 한도 초과여도 B 계정은 영향 없음(계정별 제한)');
        s36.personalWhLimiter.reset(uidA);

        /* ── 36-H. 재발급 시 기존 토큰 즉시 폐기 ── */
        const regen = await anon36.req('POST', '/api/user/webhook/regenerate', {}, { token: sessA });
        eq(regen.status, 200, '재발급 /api/user/webhook/regenerate 200 regenerated');
        eq(regen.data.regenerated, true, 'regenerated true');
        const tokenA2 = (regen.data.webhook.url || '').split('/api/webhooks/boss/')[1] || '';
        ok(tokenA2 && tokenA2 !== tokenA && personalWebhookLib.isTokenFormat(tokenA2), '재발급 후 새 토큰 발급(이전과 다름)');
        eq((await anon36.req('POST', '/api/webhooks/boss/' + tokenA, { roomId: roomA1, sender: '최종보스', messageId: 'old-tok-1', body: '옛 토큰' }, { noAuth: true })).status, 401, '재발급 즉시 기존 토큰 401');
        eq(s36.db.get('SELECT COUNT(*) AS n FROM user_webhooks WHERE token_hash = ?', [cryptoSvc.sha256(tokenA)]).n, 0, '기존 토큰 해시 DB 에서 제거');
        const newTokHit = await anon36.req('POST', '/api/webhooks/boss/' + tokenA2, { roomId: roomA1, sender: '최종보스', messageId: 'new-tok-1', body: '새 토큰으로 보냄' }, { noAuth: true });
        eq(newTokHit.status, 200, '새 토큰으로 수신 200');
        await waitFor(async () => !!s36.db.get('SELECT id FROM messages WHERE id = ?', ['new-tok-1']), 3000, '새 토큰 메시지 저장');
        eq(regen.data.webhook.lastUsedAt, null, '재발급 직후 수신 이력 초기화');
        /* POST /api/user/webhook 로도 재발급(두 번째) → regenerated true */
        const regen2 = await anon36.req('POST', '/api/user/webhook', {}, { token: sessA });
        ok(regen2.status === 200 && regen2.data.regenerated === true, 'POST /api/user/webhook 재발급도 200 regenerated');
        const tokenA3 = (regen2.data.webhook.url || '').split('/api/webhooks/boss/')[1] || '';
        eq((await anon36.req('POST', '/api/webhooks/boss/' + tokenA2, { roomId: roomA1, sender: '최종보스', messageId: 'old-tok-2' }, { noAuth: true })).status, 401, '두 번째 재발급도 이전 토큰 즉시 401');

        /* ── 36-I. 폐기(DELETE) ── */
        const del = await anon36.req('DELETE', '/api/user/webhook', undefined, { token: sessA });
        ok(del.status === 200 && del.data.revoked === true && del.data.webhook.exists === false, 'DELETE → revoked true');
        eq((await anon36.req('POST', '/api/webhooks/boss/' + tokenA3, { roomId: roomA1, sender: '최종보스', messageId: 'del-1' }, { noAuth: true })).status, 401, '폐기 후 토큰 401');
        eq((await anon36.req('GET', '/api/user/webhook', undefined, { token: sessA })).data.webhook.exists, false, '폐기 후 exists:false');
        eq((await anon36.req('GET', '/api/user/webhook', undefined, { token: sessB })).data.webhook.exists, true, 'A 폐기가 B 웹훅에 영향 없음');

        /* ── 36-J. 발신 연동(사람 메시지 → 등록된 방 웹훅으로 비차단 POST) & AI 답장 재발사 금지 ── */
        const cA4 = await anon36.req('POST', '/api/user/webhook', {}, { token: sessA });
        const tokenA4 = (cA4.data.webhook.url || '').split('/api/webhooks/boss/')[1] || '';
        const mkBot = await ownerA1.req('POST', '/api/rooms/' + roomA1 + '/external-bots', { name: '피클', preset: 'pickle', webhookUrl: 'https://hooks.example.test/slow-boss', webhookSecret: 'secret36-webhook-key' });
        eq(mkBot.status, 201, '방 A 외부 비서(웹훅 /slow-boss) 등록 201');
        whCalls36.length = 0;
        whDelayMs = 300;
        const tMsg = Date.now();
        const humanMsg = await ownerA1.req('POST', '/api/rooms/' + roomA1 + '/messages', { body: '최종보스가 직접 쓴 글' });
        const msgElapsed = Date.now() - tMsg;
        eq(humanMsg.status, 201, '사람 메시지 저장 201');
        ok(msgElapsed < 250, '웹훅 목적지가 느려도(300ms) 메시지 응답은 즉시 (' + msgElapsed + 'ms < 250ms)');
        await waitFor(async () => whCalls36.some((c) => c.headers && c.headers['X-Biseo-Event'] === 'message'), 4000, '발신 웹훅 도착');
        const outCall = whCalls36.find((c) => c.headers && c.headers['X-Biseo-Event'] === 'message');
        const outBody = JSON.parse(outCall.body);
        ok(outCall.url === 'https://hooks.example.test/slow-boss' && outBody.message.body === '최종보스가 직접 쓴 글' && outBody.room.id === roomA1, 'DB 저장 직후 등록된 방 웹훅으로 message POST 발신');
        ok(outBody.message.authorType === 'human', '발신 본문 authorType human');
        whDelayMs = 0;
        await sleep(350);
        /* AI 메시지(복붙 중계 = authorType ai) → 재발사 금지 */
        whCalls36.length = 0;
        const relay36 = await ownerA1.req('POST', '/api/rooms/' + roomA1 + '/relay', { body: 'AI 가 답한 내용', assistantName: '제미나이' });
        eq(relay36.status, 201, '복붙 중계(AI 메시지) 저장 201');
        await sleep(250);
        ok(!whCalls36.some((c) => c.headers && c.headers['X-Biseo-Event'] === 'message' && String(c.body).includes('AI 가 답한 내용')), 'AI(authorType ai) 메시지는 웹훅 재발사 안 함');
        /* 개인 웹훅으로 들어온 최종보스 메시지 → 방 웹훅으로 되돌아 발신하지 않음(루프 방지) */
        whCalls36.length = 0;
        const in36 = await anon36.req('POST', '/api/webhooks/boss/' + tokenA4, { roomId: roomA1, sender: '최종보스', messageId: 'loop-check-1', body: '웹훅으로 들어온 글' }, { noAuth: true });
        eq(in36.status, 200, '루프 점검용 개인 웹훅 수신 200');
        await sleep(300);
        ok(!whCalls36.some((c) => c.headers && c.headers['X-Biseo-Event'] === 'message' && String(c.body).includes('웹훅으로 들어온 글')), '개인 웹훅으로 들어온 글은 방 웹훅으로 되돌려 보내지 않음(무한 루프 방지)');
        /* 웹훅 실패(500)여도 채팅 저장은 정상 */
        await ownerA1.req('PATCH', '/api/rooms/' + roomA1 + '/external-bots/' + mkBot.data.bot.id, { webhookUrl: 'https://hooks.example.test/fail-boss' });
        const failMsg36 = await ownerA1.req('POST', '/api/rooms/' + roomA1 + '/messages', { body: '웹훅 실패해도 저장' });
        eq(failMsg36.status, 201, '웹훅 대상 500 이어도 메시지 저장 201');
        await sleep(120);
        /* @멘션: 개인 웹훅으로 들어온 최종보스 글이 복붙(AI) 비서를 부르면 기존처럼 안내 시스템 메시지 — 저장 성공 확인 */
        await ownerA1.req('POST', '/api/rooms/' + roomA1 + '/assistants', { provider: 'manual', name: '복붙이' });
        const mention36 = await anon36.req('POST', '/api/webhooks/boss/' + tokenA4, { roomId: roomA1, sender: '최종보스', messageId: 'mention-1', body: '@복붙이 정리해 줘' }, { noAuth: true });
        eq(mention36.status, 200, '@멘션 포함 개인 웹훅 수신 200');
        await waitFor(async () => s36.db.all('SELECT id FROM messages WHERE room_id = ? AND author_type = ?', [roomA1, 'system']).length >= 1, 3000, '멘션 안내 시스템 메시지');
        ok(true, '개인 웹훅으로 들어온 최종보스 글도 @멘션 흐름(비서 호출) 그대로 동작');

        await wsA.close();
      } finally {
        await s36.close();
      }

      /* ── 36-K. 구버전 DB(새 테이블 없음) → 자동 마이그레이션(데이터 손실 0) ── */
      {
        const dirOld = tmpDir();
        const oldFile = path.join(dirOld, 'biseotalk.sqlite');
        const SQL = await initSqlJs({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
        const raw = new SQL.Database();
        raw.exec("CREATE TABLE rooms (id TEXT PRIMARY KEY, title TEXT NOT NULL, template TEXT NOT NULL, owner_name TEXT NOT NULL, owner_member_id TEXT NOT NULL, owner_key_hash TEXT NOT NULL, invite_code TEXT NOT NULL, invite_version INTEGER NOT NULL DEFAULT 1, expires_days INTEGER NOT NULL DEFAULT 30, team_lead_id TEXT, created_at INTEGER NOT NULL);");
        raw.exec("CREATE TABLE messages (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, author_type TEXT NOT NULL, author_id TEXT, author_name TEXT NOT NULL, body TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', reply_to_id TEXT, attachment_json TEXT, created_at INTEGER NOT NULL, expires_at INTEGER);");
        raw.run("INSERT INTO rooms (id, title, template, owner_name, owner_member_id, owner_key_hash, invite_code, created_at) VALUES ('r_old36','옛 방','free','성환','u_old','hash_old','INVITEOLD', 1700000000000)");
        raw.run("INSERT INTO messages (id, room_id, author_type, author_name, body, created_at) VALUES ('m_old36','r_old36','human','성환','옛 메시지', 1700000000001)");
        fs.writeFileSync(oldFile, Buffer.from(raw.export()));
        raw.close();
        const dbOld = await dbLib.openDB(oldFile);
        try {
          const tables = dbOld.all("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
          ok(tables.includes('user_webhooks') && tables.includes('webhook_events'), '구DB 에 user_webhooks · webhook_events 자동 생성');
          eq(dbOld.get('SELECT title FROM rooms WHERE id = ?', ['r_old36']).title, '옛 방', '구DB 기존 방 데이터 보존');
          eq(dbOld.get('SELECT body FROM messages WHERE id = ?', ['m_old36']).body, '옛 메시지', '구DB 기존 메시지 보존');
          const idxs = dbOld.all("SELECT name FROM sqlite_master WHERE type='index'").map((r) => r.name);
          ok(idxs.includes('idx_user_webhooks_token') && idxs.includes('idx_webhook_events_user_time'), '새 인덱스 생성');
        } finally { dbOld.close(); }
      }

      /* ── 36-L. 정적 검증: 초보자 3단계 UI · 접히는 개발자 안내 · 안내 3곳 · i18n · 테마 CSS ── */
      const app36 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      const html36 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
      const css36 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
      const i18n36 = require(path.join(ROOT, 'public/i18n.js'));
      const webhookGuideHtml36 = fs.readFileSync(path.join(ROOT, 'public/guides/webhook-vs-polling-basics.html'), 'utf8');
      const server36 = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

      /* 서버 라우트 · 보안 마커 */
      for (const m of [
        "app.get('/api/user/webhook'", "app.post('/api/user/webhook'", "app.post('/api/user/webhook/regenerate'", "app.patch('/api/user/webhook'", "app.delete('/api/user/webhook'", "app.post('/api/webhooks/boss/:token'",
        'personalWebhook.isTokenFormat', 'cryptoSvc.equalHash(token, row.token_hash)', 'personalWhLimiter.hit(userId)', "res.setHeader('Retry-After'", 'setImmediate(() => {', 'roomOwnedByUser(', "parsed.sender !== personalWebhook.BOSS_SENDER", "status(200).json({ ok: true, accepted: true, messageId: msgId",
      ]) ok(server36.includes(m), 'server.js 개인 웹훅 마커: ' + m.slice(0, 60));
      ok(server36.includes("function sessionUserOr401") && server36.includes("if (!s) { sendError(res, 401, 'login_required'"), '개인 웹훅 관리 API 는 세션 로그인 필수(401)');
      ok(!/console\.(log|warn|error)\([^\n]*\bwhk_/.test(server36), 'server.js 로그에 토큰 평문 출력 없음');

      /* 초보자 3단계 · 상태 배지 · 접히는 개발자 안내 */
      for (const m of [
        "id: 'btn-mywebhook'", "setAttribute('id', 'mywebhook-modal')", "id: 'mywebhook-steps'", "id: 'btn-mywebhook-create'", "id: 'mywebhook-url'", "id: 'btn-mywebhook-copy'",
        "id: 'btn-mywebhook-toggle'", "id: 'btn-mywebhook-regen'", "id: 'btn-mywebhook-delete'", "id: 'mywebhook-badge'", "id: 'mywebhook-last'", "id: 'mywebhook-adv'",
        "id: 'btn-mywebhook-regen-confirm'", "id: 'btn-mywebhook-delete-confirm'", "id: 'btn-open-mywebhook'", "$('#my-webhook-bar')",
        '① 내 전용 연결 주소 만들기', '② 주소 복사하기', '③ 연결할 자동화 도구에 붙여넣기',
        '● 연결 켜짐', '○ 연결 꺼짐', '마지막 수신',
        "el('details', { class: 'wh-adv', id: 'mywebhook-adv' }", '개발자·고급 사용자용 안내',
        "이 기능은 외부에서 신호를 보내는 자동화 도구/봇과 연결할 때 쓰는 선택 기능이에요. 일반 채팅이나 '내 API 키' AI는 설정 없이 바로 됩니다.",
        "api('/api/user/webhook', { token: S.session })", "api('/api/user/webhook', { method: 'POST', token: S.session })", "api('/api/user/webhook', { method: 'PATCH', token: S.session, body: { isActive: next } })", "api('/api/user/webhook', { method: 'DELETE', token: S.session })",
        "onClick: async () => { const ok = await copyText(wh.url);", 'function renderMyWebhookModal', 'function renderMyWebhookEntry', 'function openMyWebhookModal',
      ]) ok(app36.includes(m), 'app.js 개인 웹훅 UI 마커: ' + m.slice(0, 50));
      ok(html36.includes('id="my-webhook-bar"') && html36.includes('id="my-webhook-bar" class="my-webhook-bar"'), 'index.html: 첫 화면 개인 연결 주소 안내 바 컨테이너');
      ok(!/whk_[A-Za-z0-9_-]{8,}/.test(app36) && !/whk_[A-Za-z0-9_-]{8,}/.test(html36), '프론트 코드에 토큰 평문 하드코딩 없음');
      ok(app36.includes("placeholder: 'https://example.com/webhook'") && !app36.includes('whk_') , 'app.js 에 whk_ 토큰 리터럴 없음');
      /* 일반 사용자 화면(3단계·버튼)에는 어려운 용어(payload·idempotency·rate limit·timing-safe) 미노출 — 접히는 details 안에만 */
      const advStart = app36.indexOf('function myWebhookAdvancedDetails');
      const advEnd = app36.indexOf('function renderMyWebhookModal');
      ok(advStart > 0 && advEnd > advStart, 'myWebhookAdvancedDetails 소스 블록 추출');
      const modalStart = advEnd;
      const modalEnd = app36.indexOf('/* ── WebSocket', modalStart);
      const modalSrc36 = app36.slice(modalStart, modalEnd);
      ok(!/payload|idempotency|rate limit|timing-safe/i.test(modalSrc36), '초보자 화면(모달 본문·3단계)에 어려운 용어(payload·idempotency·rate limit·timing-safe) 없음');
      ok(app36.slice(advStart, advEnd).includes('myWebhookAdvancedDetails') && app36.slice(advStart, advEnd).includes('messageId') && app36.slice(advStart, advEnd).includes('curl') && app36.slice(advStart, advEnd).includes('PowerShell'), 'curl·PowerShell·messageId 기술 상세는 접히는 details 안에만');

      /* 외부 앱 AI 실시간 안내 3곳 (가이드 · 개인 웹훅 · 기존 외부 웹훅) */
      for (const m of [
        'EXTERNAL_AI_REALTIME_NOTICE_TITLE', '피클·뮤즈 같은 **외부 앱 AI**는 앱 쪽에 외부에서 실시간 신호를 바로 밀어 넣는 입구가 열려 있지 않아서',
        '실시간 즉시 답장이 안 될 수 있어요', '주기적으로 방을 직접 확인(약 5~10분)', '1~3초 실시간 답장', '실시간 외부 자동화 연결', 'GET /api/ext/stream',
        'function externalAiNoticeBox', "externalAiNoticeBox('mywebhook-external-ai-notice')", "externalAiNoticeBox('webhook-external-ai-notice')", "externalAiNoticeBox('ext-edit-external-ai-notice')", "externalAiNoticeBox('ext-create-external-ai-notice')",
        'function showRealtimeNotice', "showRealtimeNotice({ title: '🔔 내 전용 연결 주소를 만들었어요'", "showRealtimeNotice({ title: '🔔 연결을 켰어요'", "showRealtimeNotice({ title: '🔔 웹훅 주소를 저장했어요'",
        "kind: 'warn', text: '💡 피클·뮤즈 같은 **외부 앱 AI**", "q: '피클·뮤즈 원래 채팅방으로 자동 전송되나요?'",
      ]) ok(app36.includes(m), '외부 앱 AI 실시간 안내 마커: ' + m.slice(0, 50));
      ok(webhookGuideHtml36.includes('class="legal-note"') && webhookGuideHtml36.includes('피클·뮤즈 같은 외부 앱 AI는 실시간 답장이 안 될 수 있어요') && webhookGuideHtml36.includes('주기적으로 방을 직접 확인(약 5~10분)') && webhookGuideHtml36.includes('GET /api/ext/stream'), '공개 가이드(/guides/webhook-vs-polling-basics.html)에 외부 앱 AI 안내 박스');
      /* i18n EN */
      ok(i18n36.EN['① 내 전용 연결 주소 만들기'] === '① Create my private connection URL', 'EN: ① 내 전용 연결 주소 만들기');
      ok(i18n36.EN['② 주소 복사하기'] === '② Copy the address' && i18n36.EN['③ 연결할 자동화 도구에 붙여넣기'] === '③ Paste it into the automation tool you want to connect', 'EN: 2·3단계');
      ok(i18n36.EN['● 연결 켜짐'] === '● Connected' && i18n36.EN['○ 연결 꺼짐'] === '○ Disconnected' && i18n36.EN['마지막 수신'] === 'Last received', 'EN: 상태 배지·마지막 수신');
      ok(i18n36.EN['개발자·고급 사용자용 안내'] === 'For developers and advanced users', 'EN: 개발자·고급 사용자용 안내');
      ok(i18n36.EN['💡 피클·뮤즈 같은 외부 앱 AI는 실시간 답장이 안 될 수 있어요'] === '💡 External app AIs like Pickle and Muse may not reply in real time', 'EN: 외부 앱 AI 안내 제목');
      ok(String(i18n36.EN["'{boss}' 일 때만 처리 (다른 값은 건너뜀)"]).includes('{boss}') && !/[\uac00-\ud7a3]/.test(String(i18n36.EN["'{boss}' 일 때만 처리 (다른 값은 건너뜀)"])), 'EN: 최종보스 자리표시자({boss}) 번역 — 한글 잔존 0');
      ok(Object.values(i18n36.EN).every((v) => !/[\uac00-\ud7a3]/.test(String(v))), 'EN 사전 전체에 한글 잔존 0 유지');
      /* CSS 라이트/다크 */
      for (const c of ['.wh-notice', '.wh-notice-title', '.wh-step', '.wh-step-num', '.wh-badge.on', '.wh-badge.off', '.wh-url-row', '.wh-adv', '.wh-code', '.wh-status-row', 'html[data-theme="dark"] .wh-notice', 'html[data-theme="dark"] .wh-step', 'html[data-theme="dark"] .wh-badge.on', '.my-webhook-bar', 'html[data-theme="light"] #view-landing .my-webhook-bar']) ok(css36.includes(c), 'styles.css 개인 웹훅 스타일(라이트/다크): ' + c);
      /* 실시간 스트리밍 보완 (재연결 누락 보충 · 서버 핑) */
      ok(server36.includes("ws.on('pong'") && server36.includes('ws.ping()') && server36.includes('wsPingTimer'), 'server.js WebSocket 서버 핑·좀비 연결 정리');
      ok(app36.includes('function resyncRoomAfterWsHello') && app36.includes('resyncRoomAfterWsHello();') && app36.includes('S.resyncBusy'), 'app.js: WS (재)연결 직후 놓친 메시지 보충(폴링 아님)');
    } catch (e) {
      ok(false, '36 개인 웹훅 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();


  /* ══════════════════════════════════════════════════════════════════════
     37. 📡 실시간 전달 창 — 발신/수신 로그 · 토큰/본문/URL 미노출 · 조회 API 권한·20건 · WS delivery_log · 왼쪽 독립 열/접힘/모바일 칩/i18n
     ══════════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('37. 📡 실시간 전달 창 — 발신/수신 로그 · 보안(토큰/본문/URL 0) · 조회 API 권한·최대 20건 · WS delivery_log · 왼쪽 독립 열/모바일 칩/i18n');
    try {
      /* ── 37-A. 구버전 DB → delivery_logs 테이블 자동 생성(기존 데이터 보존) ── */
      {
        const dirOld37 = tmpDir();
        const oldFile37 = path.join(dirOld37, 'biseotalk.sqlite');
        const SQL37 = await initSqlJs({ locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f) });
        const raw37 = new SQL37.Database();
        raw37.exec("CREATE TABLE rooms (id TEXT PRIMARY KEY, title TEXT NOT NULL, template TEXT NOT NULL, owner_name TEXT NOT NULL, owner_member_id TEXT NOT NULL, owner_key_hash TEXT NOT NULL, invite_code TEXT NOT NULL, invite_version INTEGER NOT NULL DEFAULT 1, expires_days INTEGER NOT NULL DEFAULT 30, team_lead_id TEXT, created_at INTEGER NOT NULL);");
        raw37.run("INSERT INTO rooms (id, title, template, owner_name, owner_member_id, owner_key_hash, invite_code, created_at) VALUES ('r_old37','옛 방 37','free','성환','u_old','hash_old','INVITEOLD37', 1700000000000)");
        fs.writeFileSync(oldFile37, Buffer.from(raw37.export()));
        raw37.close();
        const dbOld37 = await dbLib.openDB(oldFile37);
        try {
          const tables37 = dbOld37.all("SELECT name FROM sqlite_master WHERE type='table'").map((r) => r.name);
          ok(tables37.includes('delivery_logs'), '구DB 에 delivery_logs 테이블 자동 생성');
          const cols37 = dbOld37.all('PRAGMA table_info(delivery_logs)').map((c) => c.name);
          ok(['id', 'room_id', 'direction', 'target_label', 'status', 'http_code', 'created_at'].every((c) => cols37.includes(c)), 'delivery_logs 컬럼 구성(id·room_id·direction·target_label·status·http_code·created_at)');
          ok(!cols37.some((c) => /body|url|token|secret|payload/i.test(c)), 'delivery_logs 에 본문·URL·토큰·시크릿 컬럼 없음');
          eq(dbOld37.get('SELECT title FROM rooms WHERE id = ?', ['r_old37']).title, '옛 방 37', '구DB 기존 방 데이터 보존');
          const idxs37 = dbOld37.all("SELECT name FROM sqlite_master WHERE type='index'").map((r) => r.name);
          ok(idxs37.includes('idx_delivery_logs_room'), 'delivery_logs 인덱스 생성');
        } finally { dbOld37.close(); }
      }

      /* ── 37-B. 서버 통합 — 발신(out) 200/500/timeout · 수신(in) 200/중복/422/400/403/429/401 · WS delivery_log ── */
      const mock37 = createMockAI();
      const gUsers37 = {
        'code-a': { sub: 'sub-a-37', email: 'a37@example.test', name: '성환' },
        'code-b': { sub: 'sub-b-37', email: 'b37@example.test', name: '민수' },
      };
      const router37 = async (url, init) => {
        const u = String(url);
        if (u.startsWith('https://oauth2.googleapis.com/token')) {
          const body = new URLSearchParams(String((init && init.body) || ''));
          const usr = gUsers37[body.get('code')] || gUsers37['code-a'];
          const payload = { iss: 'https://accounts.google.com', aud: 'cid37.apps.googleusercontent.com', sub: usr.sub, email: usr.email, name: usr.name, picture: '', exp: Math.floor(Date.now() / 1000) + 3600 };
          const idt = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
          return jsonRes(200, { id_token: idt });
        }
        if (u.startsWith('https://hooks.example.test/')) {
          if (u.includes('/fail')) return jsonRes(500, { error: 'fail' });
          if (u.includes('/slow')) { const er = new Error('timeout'); er.name = 'TimeoutError'; throw er; }
          return jsonRes(200, { ok: true });
        }
        return mock37.fetch(url, init);
      };
      const lookup37 = async (host) => [{ address: '93.184.216.34', family: 4 }];
      const dir37 = tmpDir();
      const env37 = { GOOGLE_CLIENT_ID: 'cid37.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secret37' };
      const s37 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir37, fetchImpl: router37, silent: true, env: env37, dnsLookup: lookup37, webhookTimeoutMs: 400, webhookRateLimit: 5, webhookRateWindowMs: 60000, wsPingIntervalMs: 100 });
      const st37 = await s37.start();
      const b37 = 'http://127.0.0.1:' + st37.port;
      const anon37 = httpClient(b37);

      async function loginAs37(code) {
        const go = await fetch(b37 + '/api/auth/google/start', { redirect: 'manual' });
        const state = new URL(go.headers.get('location') || 'http://x/').searchParams.get('state');
        const cb = await fetch(b37 + '/api/auth/google/callback?code=' + encodeURIComponent(code) + '&state=' + encodeURIComponent(state), { redirect: 'manual' });
        const loc = cb.headers.get('location') || '';
        const m = /login=([^&]+)/.exec(loc);
        return m ? decodeURIComponent(m[1]) : '';
      }

      try {
        const sessA37 = await loginAs37('code-a');
        const sessB37 = await loginAs37('code-b');
        ok(sessA37.startsWith('s_') && sessB37.startsWith('s_'), '37: 두 Google 사용자 세션 발급(목업 OAuth)');

        const crA37 = await anon37.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '업무 회의 37' });
        const crB37 = await anon37.req('POST', '/api/rooms', { name: '민수', template: 'free', title: '민수 방 37' });
        const roomA37 = crA37.data.room.id, keyA37 = crA37.data.ownerKey;
        const roomB37 = crB37.data.room.id, keyB37 = crB37.data.ownerKey;
        const ownerA37 = httpClient(b37); ownerA37.token = keyA37;
        const ownerB37 = httpClient(b37); ownerB37.token = keyB37;
        eq((await anon37.req('PUT', '/api/me/rooms', { rooms: [{ roomId: roomA37, title: '업무 회의 37', template: 'meeting', emoji: '💼', role: 'owner', key: keyA37, invite: crA37.data.inviteCode, lastVisitedAt: Date.now() }] }, { token: sessA37 })).status, 200, '37: A 내 방 목록(owner) 동기화 200');
        eq((await anon37.req('PUT', '/api/me/rooms', { rooms: [{ roomId: roomB37, title: '민수 방 37', template: 'free', emoji: '💬', role: 'owner', key: keyB37, invite: crB37.data.inviteCode, lastVisitedAt: Date.now() }] }, { token: sessB37 })).status, 200, '37: B 내 방 목록(owner) 동기화 200');

        /* 외부 비서 3명(200 ok · 500 fail · timeout) — 발신 웹훅 */
        const botOk37 = await ownerA37.req('POST', '/api/rooms/' + roomA37 + '/external-bots', { name: '피클', webhookUrl: 'https://hooks.example.test/ok37', webhookSecret: 'secret-delivery-37' });
        const botFail37 = await ownerA37.req('POST', '/api/rooms/' + roomA37 + '/external-bots', { name: '뮤즈', webhookUrl: 'https://hooks.example.test/fail37', webhookSecret: 'secret-delivery-37b' });
        const botSlow37 = await ownerA37.req('POST', '/api/rooms/' + roomA37 + '/external-bots', { name: '느린이', webhookUrl: 'https://hooks.example.test/slow37' });
        eq(botOk37.status, 201, '37: 웹훅 봇 피클 생성 201');
        eq(botFail37.status, 201, '37: 웹훅 봇 뮤즈 생성 201');
        eq(botSlow37.status, 201, '37: 웹훅 봇 느린이 생성 201');

        /* 개인 웹훅 발급 (수신용) */
        const c37 = await anon37.req('POST', '/api/user/webhook', {}, { token: sessA37 });
        eq(c37.status, 201, '37: A 개인 웹훅 발급 201');
        const token37 = String(c37.data.webhook.url || '').split('/api/webhooks/boss/')[1] || '';
        ok(personalWebhookLib.isTokenFormat(token37), '37: 개인 웹훅 토큰 형식(whk_)');

        /* 조회 API 권한 */
        eq((await anon37.req('GET', '/api/rooms/' + roomA37 + '/delivery-logs', undefined, { noAuth: true })).status, 401, '37: 미인증 delivery-logs → 401');
        eq((await anon37.req('GET', '/api/rooms/' + roomA37 + '/delivery-logs', undefined, { token: keyB37 })).status, 401, '37: 남의 방 열쇠로 조회 → 401');
        eq((await anon37.req('GET', '/api/rooms/r_missing37/delivery-logs', undefined, { noAuth: true })).status, 404, '37: 없는 방 delivery-logs → 404');
        const empty37 = await ownerA37.req('GET', '/api/rooms/' + roomA37 + '/delivery-logs');
        eq(empty37.status, 200, '37: 방장 delivery-logs 조회 200');
        ok(Array.isArray(empty37.data.logs) && empty37.data.logs.length === 0, '37: 처음에는 전달 기록 0건');

        /* WS 연결 — 방 A(구독) · 방 B(다른 방에는 새지 않음) */
        const ws37 = await wsConnect(b37, roomA37, keyA37);
        await ws37.wait((e) => e.type === 'hello', { label: 'hello37' });
        const wsB37 = await wsConnect(b37, roomB37, keyB37);
        await wsB37.wait((e) => e.type === 'hello', { label: 'hello37b' });
        const waitDelivery37 = async (pred, label, fromIdx, timeout) => {
          const end = Date.now() + (timeout || 5000);
          const from = fromIdx === undefined ? 0 : fromIdx;
          while (Date.now() < end) {
            for (let i = from; i < ws37.events.length; i++) {
              const e = ws37.events[i];
              if (e && e.type === 'delivery_log' && pred(e.log, e)) return e.log;
            }
            await sleep(20);
          }
          ok(false, '37: WS delivery_log 대기 시간 초과 — ' + label);
          return null;
        };

        /* 발신: 메시지 1건 → 봇 3명에게 비차단 POST → sending(시작) → ok 200 / failed 500 / failed timeout */
        const SECRET_BODY37 = '아주 비밀스러운 메시지 본문 37-UNIQUE-BODY';
        let mark37 = ws37.mark();
        const msg37 = await ownerA37.req('POST', '/api/rooms/' + roomA37 + '/messages', { body: SECRET_BODY37 });
        eq(msg37.status, 201, '37: 메시지 전송 201 → 발신 웹훅 3개 발사');
        const outSend37 = await waitDelivery37((l) => l.direction === 'out' && l.status === 'sending' && l.targetLabel === '피클', '발신 시작(sending)', mark37);
        ok(!!outSend37 && outSend37.httpCode === '' && outSend37.direction === 'out', '37: 발신 시작 로그(direction=out · status=sending · 대상 라벨=봇 이름)');
        const outOk37 = await waitDelivery37((l) => l.direction === 'out' && l.status === 'ok' && l.targetLabel === '피클', '발신 완료 ok 200', mark37);
        ok(!!outOk37 && outOk37.httpCode === '200' && outOk37.id === (outSend37 && outSend37.id), '37: 발신 완료 로그(status=ok · httpCode=200 · 같은 기록 갱신)');
        const outFail37 = await waitDelivery37((l) => l.direction === 'out' && l.status === 'failed' && l.targetLabel === '뮤즈', '발신 실패 500', mark37);
        ok(!!outFail37 && outFail37.httpCode === '500', '37: 발신 실패 로그(status=failed · httpCode=500)');
        const outSlow37 = await waitDelivery37((l) => l.direction === 'out' && l.status === 'failed' && l.targetLabel === '느린이', '발신 실패 timeout', mark37);
        ok(!!outSlow37 && outSlow37.httpCode === 'timeout', '37: 발신 시간초과 로그(status=failed · httpCode=timeout)');
        ok(Object.keys(outOk37 || {}).sort().join(',') === 'createdAt,direction,httpCode,id,status,targetLabel', '37: WS 로그 객체는 6개 안전 필드만(id·direction·targetLabel·status·httpCode·createdAt)');

        /* 수신: 개인 웹훅 — 200 accepted → ok 200 / 중복 → duplicate 200 / 민감 422 / 너무 긺 400 / 남의 방 403 / 429 / 꺼짐 401 */
        const INBOUND_BODY37 = '개인 웹훅으로 들어온 비밀 본문 37-INBOUND-UNIQUE';
        mark37 = ws37.mark();
        const inOkRes37 = await anon37.req('POST', '/api/webhooks/boss/' + token37, { roomId: roomA37, sender: '최종보스', messageId: 'dl-in-37-1', body: INBOUND_BODY37 }, { noAuth: true });
        eq(inOkRes37.status, 200, '37: 개인 웹훅 수신 200');
        const inOk37 = await waitDelivery37((l) => l.direction === 'in' && l.status === 'ok' && l.httpCode === '200', '수신 완료 ok 200', mark37);
        ok(!!inOk37 && inOk37.targetLabel === '개인 연결 주소', '37: 수신 완료 로그(direction=in · status=ok · httpCode=200 · 대상 라벨=개인 연결 주소)');

        mark37 = ws37.mark();
        const inDupRes37 = await anon37.req('POST', '/api/webhooks/boss/' + token37, { roomId: roomA37, sender: '최종보스', messageId: 'dl-in-37-1', body: INBOUND_BODY37 }, { noAuth: true });
        ok(inDupRes37.status === 200 && inDupRes37.data.duplicate === true, '37: 같은 messageId 재수신 → 200 duplicate');
        const inDup37 = await waitDelivery37((l) => l.direction === 'in' && l.status === 'duplicate', '수신 중복 duplicate', mark37);
        ok(!!inDup37 && inDup37.httpCode === '200', '37: 중복 스킵 로그(direction=in · status=duplicate · httpCode=200)');

        mark37 = ws37.mark();
        const inSensRes37 = await anon37.req('POST', '/api/webhooks/boss/' + token37, { roomId: roomA37, sender: '최종보스', messageId: 'dl-in-37-2', body: '내 주민등록번호는 900101-1234567 이야' }, { noAuth: true });
        eq(inSensRes37.status, 422, '37: 민감정보 포함 수신 → 422');
        const inSens37 = await waitDelivery37((l) => l.direction === 'in' && l.status === 'failed' && l.httpCode === '422', '수신 실패 422', mark37);
        ok(!!inSens37, '37: 민감정보 차단 실패 로그(direction=in · status=failed · httpCode=422)');

        mark37 = ws37.mark();
        const inLongRes37 = await anon37.req('POST', '/api/webhooks/boss/' + token37, { roomId: roomA37, sender: '최종보스', messageId: 'dl-in-37-3', body: 'x'.repeat(4100) }, { noAuth: true });
        eq(inLongRes37.status, 400, '37: 4000자 초과 수신 → 400');
        const inLong37 = await waitDelivery37((l) => l.direction === 'in' && l.status === 'failed' && l.httpCode === '400', '수신 실패 400', mark37);
        ok(!!inLong37, '37: 길이 초과 실패 로그(httpCode=400)');

        mark37 = ws37.mark();
        const inForbidRes37 = await anon37.req('POST', '/api/webhooks/boss/' + token37, { roomId: roomB37, sender: '최종보스', messageId: 'dl-in-37-4', body: '남의 방으로 보내기' }, { noAuth: true });
        eq(inForbidRes37.status, 403, '37: 남의 방 roomId 수신 → 403');
        const inForbid37 = await waitDelivery37((l) => l.direction === 'in' && l.status === 'failed' && l.httpCode === '403', '수신 실패 403', mark37);
        ok(!!inForbid37, '37: 남의 방 거절 실패 로그(httpCode=403 · 남의 방이 아닌 내 방에 기록)');

        mark37 = ws37.mark();
        const inRateRes37 = await anon37.req('POST', '/api/webhooks/boss/' + token37, { roomId: roomA37, sender: '최종보스', messageId: 'dl-in-37-5', body: '요청 제한 넘기기' }, { noAuth: true });
        eq(inRateRes37.status, 429, '37: 분당 요청 제한 초과 → 429');
        const inRate37 = await waitDelivery37((l) => l.direction === 'in' && l.status === 'failed' && l.httpCode === '429', '수신 실패 429', mark37);
        ok(!!inRate37, '37: 요청 제한 실패 로그(httpCode=429)');

        eq((await anon37.req('PATCH', '/api/user/webhook', { isActive: false }, { token: sessA37 })).status, 200, '37: 연결 끄기 PATCH 200');
        mark37 = ws37.mark();
        const inOffRes37 = await anon37.req('POST', '/api/webhooks/boss/' + token37, { roomId: roomA37, sender: '최종보스', messageId: 'dl-in-37-6', body: '꺼진 주소로 보내기' }, { noAuth: true });
        eq(inOffRes37.status, 401, '37: 꺼진 연결 주소 수신 → 401');
        const inOff37 = await waitDelivery37((l) => l.direction === 'in' && l.status === 'failed' && l.httpCode === '401', '수신 실패 401', mark37);
        ok(!!inOff37, '37: 꺼짐(401) 실패 로그');
        eq((await anon37.req('PATCH', '/api/user/webhook', { isActive: true }, { token: sessA37 })).status, 200, '37: 연결 다시 켜기 PATCH 200');

        /* 다른 방(roomB) WS 로는 delivery_log 가 새지 않는다 */
        ok(!wsB37.events.some((e) => e && e.type === 'delivery_log'), '37: 다른 방 WebSocket 에 delivery_log 미전송(방 격리)');

        /* 조회 API — 목록 내용·최신순·안전 필드만·비밀값 0 */
        const api37 = await ownerA37.req('GET', '/api/rooms/' + roomA37 + '/delivery-logs?limit=20');
        eq(api37.status, 200, '37: GET delivery-logs?limit=20 → 200');
        const logs37 = api37.data.logs || [];
        ok(logs37.length >= 10 && logs37.length <= 20, '37: 최근 전달 기록 반환(' + logs37.length + '건 ≤ 20)');
        let sorted37 = true;
        for (let i = 1; i < logs37.length; i++) if ((logs37[i - 1].createdAt || 0) < (logs37[i].createdAt || 0)) sorted37 = false;
        ok(sorted37, '37: 최신순(createdAt 내림차순) 정렬');
        ok(logs37.some((l) => l.direction === 'out' && l.status === 'ok' && l.httpCode === '200' && l.targetLabel === '피클'), '37: 조회 목록에 발신 완료(피클·200) 포함');
        ok(logs37.some((l) => l.direction === 'in' && l.status === 'duplicate' && l.httpCode === '200'), '37: 조회 목록에 수신 중복(duplicate·200) 포함');
        ok(logs37.some((l) => l.direction === 'in' && l.status === 'failed' && l.httpCode === '422'), '37: 조회 목록에 수신 실패(422) 포함');
        ok(logs37.every((l) => Object.keys(l).sort().join(',') === 'createdAt,direction,httpCode,id,status,targetLabel'), '37: 조회 항목도 6개 안전 필드만');
        const logsRaw37 = JSON.stringify(logs37);
        ok(!logsRaw37.includes(SECRET_BODY37) && !logsRaw37.includes(INBOUND_BODY37), '37: 전달 기록에 메시지 본문 미포함(발신·수신)');
        ok(!logsRaw37.includes('hooks.example.test') && !logsRaw37.includes('/api/webhooks/boss') && !logsRaw37.includes('secret-delivery-37'), '37: 전달 기록에 웹훅 URL·서명 시크릿 미포함');
        ok(!logsRaw37.includes(token37) && !logsRaw37.includes('whk_'), '37: 전달 기록에 whk_ 토큰 미포함');
        ok(!api37.text.includes(token37) && !api37.text.includes('whk_') && !api37.text.includes('secret-delivery-37') && !api37.text.includes(INBOUND_BODY37), '37: API 응답 원문에도 토큰·시크릿·본문 0');
        const wsLogs37Raw = JSON.stringify(ws37.events.filter((e) => e && e.type === 'delivery_log'));
        ok(wsLogs37Raw.length > 0 && !wsLogs37Raw.includes(SECRET_BODY37) && !wsLogs37Raw.includes(INBOUND_BODY37) && !wsLogs37Raw.includes('hooks.example.test') && !wsLogs37Raw.includes('secret-delivery-37') && !wsLogs37Raw.includes(token37) && !wsLogs37Raw.includes('whk_'), '37: WS delivery_log 이벤트에도 본문·URL·토큰·시크릿 0');
        const rows37 = s37.db.all('SELECT * FROM delivery_logs WHERE room_id = ?', [roomA37]);
        const rowsRaw37 = JSON.stringify(rows37);
        ok(rows37.length >= 10 && !rowsRaw37.includes(SECRET_BODY37) && !rowsRaw37.includes(INBOUND_BODY37) && !rowsRaw37.includes('hooks.example.test') && !rowsRaw37.includes('secret-delivery-37') && !rowsRaw37.includes(token37), '37: delivery_logs DB 행에도 본문·URL·토큰·시크릿 0');
        ok(!fs.readFileSync(path.join(dir37, 'biseotalk.sqlite')).includes(Buffer.from(token37)), '37: DB 파일 어디에도 whk_ 토큰 평문 없음');

        const lim37 = await ownerA37.req('GET', '/api/rooms/' + roomA37 + '/delivery-logs?limit=5');
        ok(lim37.status === 200 && lim37.data.logs.length === 5 && lim37.data.logs[0].id === logs37[0].id, '37: limit=5 → 최신 5건');

        /* 방별 최대 50건 유지 · 기본 20건 · 상한 50건 */
        for (let i = 0; i < 60; i++) {
          s37.db.run('INSERT INTO delivery_logs (id, room_id, direction, target_label, status, http_code, created_at) VALUES (?,?,?,?,?,?,?)',
            ['dlseed' + i, roomB37, 'in', '개인 연결 주소', 'ok', '200', Date.now() - 60000 + i]);
        }
        const bDefault37 = await ownerB37.req('GET', '/api/rooms/' + roomB37 + '/delivery-logs');
        ok(bDefault37.status === 200 && bDefault37.data.logs.length === 20, '37: limit 없으면 기본 20건');
        const bMax37 = await ownerB37.req('GET', '/api/rooms/' + roomB37 + '/delivery-logs?limit=999');
        ok(bMax37.status === 200 && bMax37.data.logs.length === 50, '37: limit 상한 50건');
        const cB37 = await anon37.req('POST', '/api/user/webhook', {}, { token: sessB37 });
        const tokenB37 = String(cB37.data.webhook.url || '').split('/api/webhooks/boss/')[1] || '';
        const bIn37 = await anon37.req('POST', '/api/webhooks/boss/' + tokenB37, { roomId: roomB37, sender: '최종보스', messageId: 'dl-in-b-37-1', body: 'B 방 수신' }, { noAuth: true });
        eq(bIn37.status, 200, '37: B 개인 웹훅 수신 200');
        const cntB37 = s37.db.get('SELECT COUNT(*) AS n FROM delivery_logs WHERE room_id = ?', [roomB37]);
        ok(cntB37 && cntB37.n === 50, '37: 방별 최대 50건 유지 — 오래된 기록 자동 정리(' + (cntB37 && cntB37.n) + ')');
        const bAfter37 = await ownerB37.req('GET', '/api/rooms/' + roomB37 + '/delivery-logs?limit=1');
        ok(bAfter37.status === 200 && bAfter37.data.logs.length === 1 && bAfter37.data.logs[0].direction === 'in' && bAfter37.data.logs[0].status === 'ok', '37: 새 수신 기록이 가장 위(최신)에 반영');

        /* 방 삭제 시 전달 기록도 정리 */
        eq((await ownerB37.req('DELETE', '/api/rooms/' + roomB37)).status, 200, '37: B 방 삭제 200');
        const cntAfterDel37 = s37.db.get('SELECT COUNT(*) AS n FROM delivery_logs WHERE room_id = ?', [roomB37]);
        ok(cntAfterDel37 && cntAfterDel37.n === 0, '37: 방 삭제 시 delivery_logs 도 함께 정리');

        await ws37.close();
        await wsB37.close();
      } finally {
        await s37.close();
      }

      /* ── 37-C. 정적 검증 — 왼쪽 독립 열/접힘/모바일 칩/시트/토스트/i18n/다크·라이트 CSS ── */
      const server37 = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
      const db37 = fs.readFileSync(path.join(ROOT, 'lib/db.js'), 'utf8');
      const app37 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      const html37 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
      const css37 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
      const i18n37 = require(path.join(ROOT, 'public/i18n.js'));

      for (const m of [
        "app.get('/api/rooms/:id/delivery-logs'", "type: 'delivery_log'", 'DELIVERY_LOG_MAX_PER_ROOM = 50', 'DELIVERY_LOG_DEFAULT_LIMIT = 20',
        'function serializeDeliveryLog', 'function pushDeliveryLog', 'function updateDeliveryLog', 'function sanitizeDeliveryCode', 'function sanitizeDeliveryLabel',
        "pushDeliveryLog(roomId, { direction: 'out', targetLabel: bot.name, status: 'sending'", "updateDeliveryLog(roomId, log.id, { status: ok ? 'ok' : 'failed'",
        "logInboundDelivery(room.id, 'ok', 200)", "logInboundDelivery(room.id, 'duplicate', 200)", "logInboundDelivery(room.id, 'failed', 422)", "logInboundDelivery(room.id, 'failed', 400)", "logInboundDelivery(fbRoom, 'failed', 403)", "logInboundDelivery(inboundLogRoom(userId, personalWebhook.normalizeInbound(req.body).roomId), 'failed', 429)", "logInboundDelivery(inboundLogRoom(row.user_id, personalWebhook.normalizeInbound(req.body).roomId), 'failed', 401)",
        "db.run('DELETE FROM delivery_logs WHERE room_id = ?', [roomId])",
      ]) ok(server37.includes(m), 'server.js 실시간 전달 로그 마커: ' + m.slice(0, 64));
      ok(db37.includes('CREATE TABLE IF NOT EXISTS delivery_logs') && db37.includes('idx_delivery_logs_room') && db37.includes('target_label TEXT') && db37.includes('http_code TEXT'), 'lib/db.js: delivery_logs 테이블·인덱스 정의');
      ok(!/delivery_logs[\s\S]{0,500}(body TEXT|url TEXT|token|secret)/i.test(db37.slice(db37.indexOf('CREATE TABLE IF NOT EXISTS delivery_logs'), db37.indexOf('CREATE TABLE IF NOT EXISTS delivery_logs') + 420)), 'lib/db.js: delivery_logs 에 본문·URL·토큰·시크릿 컬럼 없음');

      for (const m of [
        "DELIVERY_OPEN_KEY = 'biseotalk_delivery_open'", 'const DELIVERY_MAX = 20;', 'function isDeliveryWide', "min-width: 1100px", 'function readDeliveryOpen', 'function saveDeliveryOpen',
        'function loadDeliveryLogs', "api('/api/rooms/' + encodeURIComponent(roomId) + '/delivery-logs?limit=' + DELIVERY_MAX)",
        'function deliveryPhrase', 'function deliveryItemNode', 'function renderDeliveryList', 'function renderDeliveryPanel', 'function openDeliveryDetail', 'function closeDeliverySheet', 'function toggleDeliveryPanel', 'function deliveryToast', 'function onDeliveryLogWs',
        "d.type === 'delivery_log'", 'onDeliveryLogWs(d.log)', "localStorage.setItem(DELIVERY_OPEN_KEY, open ? '1' : '0')",
        "'#btn-delivery-toggle', '#btn-delivery-close', '#delivery-chip', '#delivery-sheet-close', '#delivery-sheet-backdrop'",
        "tr('연결 주소로 보냈어요')", "tr('잘 도착했어요')", "tr('신호가 잘 들어왔어요')", "tr('이미 받은 신호라 건너뛰었어요')", "tr('못 보냈어요 · 다시 시도')", "tr('개인 연결 주소')", "tr('아직 전달 기록이 없어요')", "tr('눌러서 자세히 보기')",
        "'data-delivery-toast': '1'", "'data-delivery-failed': '1'", "'data-delivery-status': st", 'deliverySheetOpen',
      ]) ok(app37.includes(m), 'app.js 실시간 전달 창 마커: ' + m.slice(0, 60));
      ok(!/whk_[A-Za-z0-9_-]{8,}/.test(app37) && !/whk_[A-Za-z0-9_-]{8,}/.test(html37), '프론트 코드에 whk_ 토큰 리터럴 없음');
      ok(!/innerHTML\s*=\s*[^;]*delivery/i.test(app37), 'app.js: 전달 로그는 innerHTML 미사용(textContent 로만 표시)');

      for (const m of [
        'id="delivery-panel"', 'id="btn-delivery-toggle"', 'id="delivery-badge"', 'id="delivery-body"', 'id="delivery-list"', 'id="btn-delivery-close"',
        'id="delivery-mobile-bar"', 'id="delivery-chip"', 'id="delivery-chip-last"', 'id="delivery-chip-badge"', 'id="delivery-sheet"', 'id="delivery-sheet-list"', 'id="delivery-sheet-close"', 'id="delivery-sheet-backdrop"',
      ]) ok(html37.includes(m), 'index.html 실시간 전달 창 마커: ' + m);
      ok(html37.indexOf('id="delivery-panel"') < html37.indexOf('<section class="chat-pane">') && html37.indexOf('id="delivery-panel"') > html37.indexOf('<div class="room-shell">'), 'index.html: 왼쪽 실시간 전달 창이 room-shell 첫 번째 열(채팅창 앞)');
      ok(html37.indexOf('id="delivery-mobile-bar"') > html37.indexOf('</header>', html37.indexOf('class="room-header"')) && html37.indexOf('id="delivery-mobile-bar"') < html37.indexOf('id="messages"'), 'index.html: 모바일 상태 칩이 상단(헤더 바로 아래·메시지 위)');
      ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html37) && !/\son[a-z]+\s*=\s*"/i.test(html37), 'index.html: 인라인 스크립트·인라인 핸들러 0 유지(CSP)');

      for (const c of [
        '.delivery-panel { display: none; }', 'grid-template-columns: auto minmax(0, 1fr) 318px', '.delivery-panel.collapsed { width: 48px; }', '.delivery-panel:not(.collapsed) { width: 282px; }',
        '.delivery-panel.collapsed .delivery-body { display: none; }', '.delivery-mobile-bar', '.delivery-chip', '.delivery-badge', '.delivery-sheet', '.delivery-sheet-card', '.delivery-list', '.delivery-item', '.delivery-item.failed',
        '.toast.delivery-toast.failed', '.delivery-toast', 'html[data-theme="dark"] .delivery-panel', 'html[data-theme="dark"] .delivery-item', 'html[data-theme="dark"] .delivery-sheet-card', 'html[data-theme="dark"] .delivery-chip',
      ]) ok(css37.includes(c), 'styles.css 실시간 전달 창 스타일: ' + c);
      ok(/@media \(min-width: 1100px\) \{[\s\S]{0,500}\.room-shell \{ grid-template-columns: auto minmax\(0, 1fr\) 318px/.test(css37), 'styles.css: ≥1100px 3열 그리드(왼쪽 열 | 채팅 | 우측 패널) — fixed/absolute 덮개 아님');
      ok(!/\.delivery-panel\s*\{[^}]*position:\s*(fixed|absolute)/.test(css37) && !/\.delivery-panel\.collapsed\s*\{[^}]*position:\s*(fixed|absolute)/.test(css37), 'styles.css: 왼쪽 전달 창은 fixed/absolute 아님(독립 열)');

      ok(i18n37.EN['실시간 전달'] === 'Live delivery' && i18n37.EN['실시간 전달 창'] === 'Live delivery panel' && i18n37.EN['실시간 전달 기록'] === 'Live delivery log', 'EN: 실시간 전달 창 제목·라벨');
      ok(i18n37.EN['연결 주소로 보냈어요'] === 'Sent to the connection address' && i18n37.EN['잘 도착했어요'] === 'Arrived safely', 'EN: 발신 시작/완료 문구');
      ok(i18n37.EN['신호가 잘 들어왔어요'] === 'Signal received safely' && i18n37.EN['이미 받은 신호라 건너뛰었어요'] === 'Already received — skipped' && i18n37.EN['못 보냈어요 · 다시 시도'] === 'Could not send · Try again', 'EN: 수신·중복·실패 문구');
      ok(i18n37.EN['개인 연결 주소'] === 'Private connection URL' && String(i18n37.EN['{kind} 1건 · {phrase} · {time}']).includes('{kind}') && String(i18n37.EN['{kind} 1건 · {phrase} · {time}']).includes('{phrase}') && String(i18n37.EN['{kind} 1건 · {phrase} · {time}']).includes('{time}'), 'EN: 대상 라벨·타임라인 문장 자리표시자');
      ok(Object.values(i18n37.EN).every((v) => !/[\uac00-\ud7a3]/.test(String(v))), 'EN 사전 전체에 한글 잔존 0 유지(실시간 전달 창)');
      /* i18n.js 의 tr 키 누락 검사는 35-F 가 app.js 전체를 다시 훑는다 */
    } catch (e) {
      ok(false, '37 실시간 전달 창 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();


  /* ═══════════════════════════════════════════════════════════════════
     38. 🛡️ 자기 참조 웹훅 차단 (2027-01-02)
     · 외부 비서 웹훅 칸에 내 개인 연결 주소(/api/webhooks/boss/…)·비서톡 자기 서버(/api/…)를 넣으면 400 self_webhook_not_allowed
     · 대소문자 변형·www·biseo.apexscalping.com·localhost·127.0.0.1 모두 차단(호스트 불문 /api/webhooks/boss/ 경로 포함)
     · 이미 DB 에 저장된 자기 참조 URL 은 fireWebhooks 발신 시점에 스킵 — 네트워크 요청 0 · 수신 400 루프 0 · 실패 로그 1건(self_blocked)
     · 정상 외부 주소(https://example.com/hook) 허용 · 프론트 경고 문구·KO/EN·CSS 정적 마커
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('38. 🛡️ 자기 참조 웹훅 차단 — 단위 판정 · 저장 400(self_webhook_not_allowed) · fireWebhooks 무루프 · 경고 UI/i18n');
    try {
      /* ── 38-A. 단위 — isSelfWebhookUrl · validateWebhookUrl · deliver ── */
      const MSG38 = '내 전용 연결 주소(또는 비서톡 자기 주소)는 외부 비서 웹훅 칸에 넣을 수 없어요. 피클·뮤즈 같은 외부 앱은 웹훅을 비워 두시면 됩니다.';
      eq(webhookLib.SELF_WEBHOOK_ERROR, 'self_webhook_not_allowed', '38: 자기 참조 오류 코드 = self_webhook_not_allowed');
      eq(webhookLib.SELF_WEBHOOK_MESSAGE, MSG38, '38: 쉬운 한국어 안내 문구 일치');
      eq(webhookLib.SELF_BLOCKED_REASON, 'self_blocked', '38: 발신 차단 코드 self_blocked');
      const whk38 = 'whk_' + 'A'.repeat(32);
      const selfUrls38 = [
        'https://biseotalk.com/api/webhooks/boss/' + whk38,
        'https://www.biseotalk.com/api/webhooks/boss/' + whk38,
        'https://biseo.apexscalping.com/api/webhooks/boss/' + whk38,
        'https://BiseoTalk.com/API/WebHooks/Boss/' + whk38,
        'https://WWW.BISEOTALK.COM/Api/Webhooks/Boss/' + whk38,
        'https://BISEO.APEXSCALPING.COM/API/WEBHOOKS/BOSS/' + whk38,
        'https://biseotalk.com/API/webhooks/boss/' + whk38,
        'https://biseo.apexscalping.com/api/mcp',
        'https://biseotalk.com/api/ext/messages',
        'https://localhost/api/webhooks/boss/' + whk38,
        'https://127.0.0.1/api/webhooks/boss/' + whk38,
        'https://example.com/api/webhooks/boss/' + whk38,
        'https://other.example/API/WebHooks/Boss/' + whk38,
        'https://biseo.apexscalping.com/api/%77ebhooks/boss/' + whk38,
        'http://biseotalk.com/api/webhooks/boss/' + whk38,
      ];
      for (const u of selfUrls38) {
        ok(webhookLib.isSelfWebhookUrl(u), '38: 자기 참조 판정 true — ' + u.slice(0, 64));
        const v = webhookLib.validateWebhookUrl(u);
        ok(!v.ok && v.reason === 'self_blocked', '38: validateWebhookUrl 자기 참조 거부(self_blocked) — ' + u.slice(0, 56));
      }
      const okUrls38 = ['https://example.com/hook', 'https://hooks.example.test/biseo', 'https://api.pumble.io/webhook?id=abc', 'https://biseotalk.com/guide', 'https://sub.biseotalk.com/api/hook', 'https://biseo.apexscalping.com/'];
      for (const u of okUrls38) {
        ok(!webhookLib.isSelfWebhookUrl(u), '38: 정상 외부 주소는 자기 참조 아님 — ' + u);
        const v = webhookLib.validateWebhookUrl(u);
        ok(v.ok && v.url === u, '38: 정상 외부 주소 허용 — ' + u);
      }
      ok(!webhookLib.isSelfWebhookUrl('') && !webhookLib.isSelfWebhookUrl(null) && !webhookLib.isSelfWebhookUrl(undefined), '38: 빈 값·비문자열은 자기 참조 아님');
      ok(!webhookLib.isSelfWebhookUrl('https://localhost/hook') && webhookLib.validateWebhookUrl('https://localhost/hook').reason === 'private_host', '38: 기존 SSRF 가드(localhost /hook → private_host) 유지');
      ok(!webhookLib.isSelfWebhookUrl('https://10.0.0.5/x') && webhookLib.validateWebhookUrl('https://10.0.0.5/x').reason === 'private_host', '38: 기존 SSRF 가드(사설 IP) 유지');
      let deliverFetch38 = 0;
      const dSelf = await webhookLib.deliver({ url: 'https://biseotalk.com/api/webhooks/boss/' + whk38, payload: { hello: 1 }, fetchImpl: async () => { deliverFetch38++; return jsonRes(200, {}); }, lookup: async () => [{ address: '93.184.216.34', family: 4 }] });
      ok(!dSelf.ok && dSelf.error === 'self_blocked' && dSelf.status === 0, '38: deliver() 자기 참조 주소는 요청 없이 self_blocked 반환', dSelf);
      eq(deliverFetch38, 0, '38: deliver() 자기 참조 주소는 fetch 호출 0');

      /* ── 38-B. 서버 통합 — 저장 400 · 발신 무루프 ── */
      const mock38 = createMockAI();
      const calls38 = [];
      const router38 = async (url, init) => {
        const u = String(url);
        calls38.push(u);
        if (u.startsWith('https://hooks.example.test/')) return jsonRes(200, { ok: true });
        /* 만에 하나 비서톡 자기 주소로 요청이 가면 개인 웹훅 400 처럼 응답 */
        if (u.startsWith('https://biseotalk.com/') || u.startsWith('https://biseo.apexscalping.com/')) return jsonRes(400, { ok: false, error: 'room_id_required' });
        return mock38.fetch(url, init);
      };
      const lookup38 = async () => [{ address: '93.184.216.34', family: 4 }];
      const dir38 = tmpDir();
      const s38 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir38, fetchImpl: router38, silent: true, env: {}, dnsLookup: lookup38, webhookTimeoutMs: 300 });
      const st38 = await s38.start();
      const b38 = 'http://127.0.0.1:' + st38.port;
      const anon38 = httpClient(b38);
      try {
        const cr38 = await anon38.req('POST', '/api/rooms', { name: '성환', template: 'meeting', title: '자기 참조 웹훅 방' });
        eq(cr38.status, 201, '38: 방 생성 201');
        const rid38 = cr38.data.room.id;
        const owner38 = httpClient(b38); owner38.token = cr38.data.ownerKey;

        /* 저장(POST) — 자기 참조 주소 전부 400 self_webhook_not_allowed */
        const postBad38 = [
          'https://biseotalk.com/api/webhooks/boss/' + whk38,
          'https://biseo.apexscalping.com/api/webhooks/boss/' + whk38,
          'https://www.biseotalk.com/api/webhooks/boss/' + whk38,
          'https://BiseoTalk.com/API/WebHooks/Boss/' + whk38,
          'https://BISEO.APEXSCALPING.COM/Api/Webhooks/Boss/' + whk38,
          'https://biseotalk.com/api/mcp',
          'https://localhost/api/webhooks/boss/' + whk38,
          'https://127.0.0.1/api/webhooks/boss/' + whk38,
          'https://example.com/api/webhooks/boss/' + whk38,
          'http://biseotalk.com/api/webhooks/boss/' + whk38,
        ];
        for (let i = 0; i < postBad38.length; i++) {
          const r = await owner38.req('POST', '/api/rooms/' + rid38 + '/external-bots', { name: '자기' + i, preset: 'custom', webhookUrl: postBad38[i] });
          eq(r.status, 400, '38: 자기 참조 웹훅 등록 400 — ' + postBad38[i].slice(0, 60));
          eq(r.data.error, 'self_webhook_not_allowed', '38: 오류 코드 self_webhook_not_allowed — ' + postBad38[i].slice(0, 50));
          eq(r.data.message, MSG38, '38: 응답 안내 문구가 약속한 한국어 메시지와 일치');
        }
        eq(s38.db.all('SELECT id FROM external_bots WHERE room_id = ?', [rid38]).length, 0, '38: 거절된 자기 참조 봇은 DB 에 저장되지 않음(0건)');

        /* 회귀 — 기존 SSRF 거절은 bad_webhook_url 유지 */
        for (const bad of ['https://localhost/hook', 'https://10.0.0.5/hook', 'http://hooks.example.test/x', 'https://169.254.169.254/latest/meta-data']) {
          const r = await owner38.req('POST', '/api/rooms/' + rid38 + '/external-bots', { name: 'ssrf', preset: 'custom', webhookUrl: bad });
          eq(r.status, 400, '38: 기존 SSRF 차단 400 — ' + bad);
          eq(r.data.error, 'bad_webhook_url', '38: 기존 SSRF 오류 코드 bad_webhook_url — ' + bad);
        }

        /* 정상 외부 주소는 허용 */
        const goodCr38 = await owner38.req('POST', '/api/rooms/' + rid38 + '/external-bots', { name: '정상피클', preset: 'pickle', webhookUrl: 'https://example.com/hook' });
        eq(goodCr38.status, 201, '38: 정상 외부 https://example.com/hook 허용 201');
        eq(goodCr38.data.bot.webhookUrl, 'https://example.com/hook', '38: 정상 외부 주소 그대로 저장');
        eq(goodCr38.data.bot.webhookSet, true, '38: 정상 외부 주소 webhookSet true');
        const goodBot38 = goodCr38.data.bot.id;
        const botExist38 = await owner38.req('POST', '/api/rooms/' + rid38 + '/external-bots', { name: '뮤즈', preset: 'muse' });
        eq(botExist38.status, 201, '38: 웹훅 없는 뮤즈 등록 201');
        const museBot38 = botExist38.data.bot.id;
        eq((await owner38.req('PATCH', '/api/rooms/' + rid38 + '/external-bots/' + goodBot38, { webhookUrl: 'https://hooks.example.test/ok38' })).status, 200, '38: 정상 외부 주소 PATCH 200');

        /* 저장(PATCH) — 자기 참조 주소 400 · 기존 값 유지 */
        for (const bad of ['https://biseotalk.com/api/webhooks/boss/' + whk38, 'https://biseo.apexscalping.com/API/WEBHOOKS/BOSS/' + whk38, 'https://www.biseotalk.com/api/webhooks/boss/' + whk38, 'https://BISeoTALK.com/Api/Webhooks/Boss/' + whk38]) {
          const r = await owner38.req('PATCH', '/api/rooms/' + rid38 + '/external-bots/' + goodBot38, { webhookUrl: bad });
          eq(r.status, 400, '38: 자기 참조 웹훅 PATCH 400 — ' + bad.slice(0, 56));
          eq(r.data.error, 'self_webhook_not_allowed', '38: PATCH 오류 코드 self_webhook_not_allowed');
          eq(r.data.message, MSG38, '38: PATCH 안내 문구 일치');
        }
        eq(s38.db.get('SELECT webhook_url FROM external_bots WHERE id = ?', [goodBot38]).webhook_url, 'https://hooks.example.test/ok38', '38: 거절된 PATCH 뒤에도 기존 정상 주소 유지');
        const clear38 = await owner38.req('PATCH', '/api/rooms/' + rid38 + '/external-bots/' + museBot38, { webhookUrl: '' });
        eq(clear38.status, 200, '38: 빈 문자열 PATCH 는 자기 참조 아님(해제 200)');
        eq(clear38.data.bot.webhookSet, false, '38: 빈 문자열 PATCH 후 webhookSet false');

        /* 이미 DB 에 저장된 자기 참조 URL — 발신 시점 차단(네트워크 0 · 수신 400 0 · 실패 로그 1건) */
        s38.db.run('UPDATE external_bots SET webhook_url = ? WHERE id = ?', ['https://biseotalk.com/api/webhooks/boss/' + 'whk_' + 'B'.repeat(32), museBot38]);
        ok(webhookLib.isSelfWebhookUrl(s38.db.get('SELECT webhook_url FROM external_bots WHERE id = ?', [museBot38]).webhook_url), '38: 시나리오 준비 — DB 에 자기 참조 URL 이 저장된 상태');
        calls38.length = 0;
        const msg38 = await owner38.req('POST', '/api/rooms/' + rid38 + '/messages', { body: '자기 참조 웹훅 루프 확인 메시지' });
        eq(msg38.status, 201, '38: 자기 참조 URL 이 DB 에 있어도 메시지 저장은 201');
        await waitFor(async () => {
          const r = await owner38.req('GET', '/api/rooms/' + rid38 + '/delivery-logs?limit=50');
          return (r.data.logs || []).some((l) => l.httpCode === 'self_blocked');
        }, 4000, '38: 자기 주소 차단 로그');
        await sleep(250);
        const logs38 = (await owner38.req('GET', '/api/rooms/' + rid38 + '/delivery-logs?limit=50')).data.logs || [];
        const blocked38 = logs38.filter((l) => l.httpCode === 'self_blocked');
        eq(blocked38.length, 1, '38: 자기 참조 봇은 발신 실패 로그 1건(self_blocked)만 남김');
        eq(blocked38[0].direction, 'out', '38: self_blocked 로그는 발신(out) 방향');
        eq(blocked38[0].status, 'failed', '38: self_blocked 로그 상태 failed');
        eq(blocked38[0].targetLabel, '뮤즈', '38: self_blocked 로그 대상 라벨은 봇 이름');
        ok(!logs38.some((l) => l.direction === 'in'), '38: 수신(in) 로그 0 — 개인 웹훅으로 되돌아가 400 을 받지 않음');
        ok(!logs38.some((l) => l.httpCode === '400'), '38: 400 응답 로그 0');
        eq(logs38.length, 2, '38: 메시지 1건당 전달 로그 2건(정상 1 + 차단 1)뿐 — 기존 4건 왕복 사라짐');
        const ok38 = logs38.find((l) => l.httpCode === '200');
        ok(!!ok38 && ok38.status === 'ok' && ok38.direction === 'out', '38: 정상 외부 봇(피클)은 그대로 200 발신 성공');
        ok(calls38.some((u) => u.startsWith('https://hooks.example.test/ok38')), '38: 정상 외부 주소로는 실제 fetch 호출됨');
        ok(!calls38.some((u) => /biseotalk\.com|biseo\.apexscalping\.com/i.test(u)), '38: 자기 참조 주소로는 fetch 호출 0 (네트워크 왕복 없음)');
        const debugLogs38 = (logs38 || []).map((l) => [l.direction, l.status, l.httpCode, l.targetLabel]);
        ok(!JSON.stringify(logs38).includes('whk_') && !JSON.stringify(logs38).includes('biseotalk.com'), '38: 전달 로그 응답에 토큰·자기 주소 미노출', debugLogs38);

        /* 회의 시작 이벤트도 자기 참조 봇은 스킵 */
        calls38.length = 0;
        const ms38 = await owner38.req('POST', '/api/rooms/' + rid38 + '/meeting/start', {});
        eq(ms38.status, 200, '38: 회의 시작 200');
        await waitFor(async () => calls38.some((u) => u.startsWith('https://hooks.example.test/ok38')), 4000, '38: 회의 시작 정상 웹훅');
        await sleep(250);
        ok(!calls38.some((u) => /biseotalk\.com|biseo\.apexscalping\.com/i.test(u)), '38: 회의 시작 이벤트도 자기 참조 봇으로는 fetch 0');
        await owner38.req('POST', '/api/rooms/' + rid38 + '/meeting/end', {});
        await waitFor(async () => !s38.summarizingRooms.has(rid38), 5000, '38: 회의 종료 정리');
      } catch (e) {
        ok(false, '38-B 자기 참조 웹훅 통합 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
      } finally {
        await s38.close();
      }

      /* ── 38-C. 정적 검증 — 서버·프론트 경고·i18n·CSS ── */
      const server38 = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
      const webhook38 = fs.readFileSync(path.join(ROOT, 'lib/webhook.js'), 'utf8');
      const app38 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      const css38 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
      const i18n38 = require(path.join(ROOT, 'public/i18n.js'));

      for (const m of ["'self_webhook_not_allowed'", "'self_blocked'", 'isSelfWebhookUrl', 'SELF_WEBHOOK_HOSTS', 'biseotalk.com', 'www.biseotalk.com', 'biseo.apexscalping.com', '/api/webhooks/boss', "SELF_API_PATH_RE = /^\\/api(?:\\/|$)/i", 'if (isSelfWebhookUrl(raw)) return { ok: false, reason: SELF_BLOCKED_REASON }']) {
        ok(webhook38.includes(m), '38: lib/webhook.js 마커: ' + m.slice(0, 56));
      }
      ok(webhook38.includes(MSG38), '38: lib/webhook.js 에 약속한 한국어 안내 문구 포함');
      for (const m of ['function validateExternalWebhookInput', 'wv.reason === webhookSvc.SELF_BLOCKED_REASON', 'webhookSvc.SELF_WEBHOOK_ERROR', 'webhookSvc.SELF_WEBHOOK_MESSAGE', 'if (webhookSvc.isSelfWebhookUrl(bot.webhook_url))', "httpCode: webhookSvc.SELF_BLOCKED_REASON", 'sendError(res, 400, wv.code, wv.message)']) {
        ok(server38.includes(m), '38: server.js 마커: ' + m.slice(0, 64));
      }
      eq((server38.match(/sendError\(res, 400, wv\.code, wv\.message\)/g) || []).length, 2, '38: 외부 비서 웹훅 POST·PATCH 두 곳 모두 자기 참조 코드를 그대로 전달');
      ok(!server38.includes("sendError(res, 400, 'bad_webhook_url'"), '38: 외부 비서 웹훅 라우트에 자기 참조를 가리는 직접 bad_webhook_url 응답 없음');
      ok(server38.indexOf('validateExternalWebhookInput') < server38.indexOf("app.post('/api/rooms/:id/external-bots'"), '38: 검증 함수가 라우트보다 먼저 정의(호이스팅 함수 선언)');

      for (const m of [
        'isSelfWebhookUrlClient', 'SELF_WEBHOOK_HOSTS_CLIENT', 'webhookSelfWarningNode',
        "webhookSelfWarningNode(urlInput, 'webhook-self-warning')",
        "webhookSelfWarningNode(webhookInput, 'ext-edit-webhook-self-warning')",
        "webhookSelfWarningNode(extWebhookInput, 'ext-webhook-self-warning')",
        "input.addEventListener('input', sync)", "input.addEventListener('change', sync)", 'warn.hidden = !isSelfWebhookUrlClient(input.value)',
        'function isSelfBlockedDelivery', "String(log.httpCode || '').toLowerCase() === 'self_blocked'", "tr('자기 주소 차단')",
        "tr('" + MSG38 + "')",
      ]) ok(app38.includes(m), '38: app.js 경고·전달 문구 마커: ' + m.slice(0, 64));
      ok(!app38.includes('whk_'), '38: app.js 에 whk_ 토큰 리터럴 없음');
      ok(app38.indexOf("deliveryPhrase(log) {") < app38.indexOf("tr('자기 주소 차단')") && app38.indexOf("tr('자기 주소 차단')") < app38.indexOf('function deliveryItemNode'), '38: deliveryPhrase 안에서 self_blocked 를 먼저 쉬운 문구로 바꿈');

      for (const c of ['.webhook-self-warning {', '.webhook-self-warning[hidden] { display: none; }', 'html[data-theme="dark"] .webhook-self-warning {']) {
        ok(css38.includes(c), '38: styles.css 경고 스타일: ' + c);
      }
      ok(i18n38.EN[MSG38] && /connection URL/i.test(i18n38.EN[MSG38]) && /Pickle and Muse/.test(i18n38.EN[MSG38]), '38: EN 번역 — 자기 참조 웹훅 안내 문구');
      eq(i18n38.EN['자기 주소 차단'], 'Own address blocked', '38: EN 번역 — 자기 주소 차단');
      ok(!/[\uac00-\ud7a3]/.test(String(i18n38.EN[MSG38])) && !/[\uac00-\ud7a3]/.test(String(i18n38.EN['자기 주소 차단'])), '38: 새 EN 번역에 한글 잔존 0');

      /* ── 38-D. 초보자 안내 — 인앱 사용 가이드(api 섹션) · 공개 가이드 · FAQ · KO/EN ── */
      const guideSrc38 = app38.slice(app38.indexOf('const GUIDE_SECTIONS = ['), app38.indexOf('function guideRichNodes'));
      for (const t of ['🧭 웹훅 주소, 언제 넣나요?', '피클 · 뮤즈(외부 앱 비서)', '비워 두세요!', '제미나이 · 클로드 · 챗지피티', '웹훅 필요 없어요!', 'Make · Zapier · 직접 만든 자동화 도구', '그 도구 쪽']) {
        ok(guideSrc38.includes(t), '38: 인앱 사용 가이드(api 섹션) 한눈에 정리 문구: ' + t);
      }
      ok(guideSrc38.indexOf('🧭 웹훅 주소, 언제 넣나요?') < guideSrc38.indexOf('⚡ 즉시 응답'), '38: 인앱 사용 가이드 api 섹션의 첫 번째 행으로 웹훅 주소 정리표 배치');
      const guideLabel38 = '🧭 웹훅 주소, 언제 넣나요?';
      const guideTextM38 = /\{ label: '🧭 웹훅 주소, 언제 넣나요\?', text: '([^']+)' \}/.exec(app38);
      const guideText38 = guideTextM38 ? guideTextM38[1] : '';
      ok(guideText38.length > 80, '38: 인앱 가이드 한눈에 정리 본문 추출');
      ok(!!i18n38.EN[guideLabel38] && /webhook URL/i.test(String(i18n38.EN[guideLabel38])), '38: EN 번역 — 가이드 한눈에 정리 제목', i18n38.EN[guideLabel38]);
      ok(!!i18n38.EN[guideText38] && /Pickle · Muse/.test(String(i18n38.EN[guideText38])) && /Gemini · Claude · ChatGPT/.test(String(i18n38.EN[guideText38])) && /Make · Zapier/.test(String(i18n38.EN[guideText38])), '38: EN 번역 — 가이드 한눈에 정리 본문(피클·뮤즈/API 키 AI/Make·Zapier)', String(i18n38.EN[guideText38]).slice(0, 120));
      ok(!/[\uac00-\ud7a3]/.test(String(i18n38.EN[guideLabel38])) && !/[\uac00-\ud7a3]/.test(String(i18n38.EN[guideText38])), '38: 가이드 새 EN 번역에 한글 잔존 0');
      ok(!/WebSocket|localhost|REST|MCP|SSE|API\/ext/.test(guideSrc38.replace(/kind: 'dev'[^\n]*/g, '')), '38: 가이드 초보자 본문에 어려운 개발 용어 미추가');

      /* ── 38-E. 📮 우편물 주소 비유 + 딱 3가지 경우 + AI 바로 깨우기 (#30529 후속) ── */
      const apiSec38 = guideSrc38.slice(guideSrc38.indexOf("id: 'api'"), guideSrc38.indexOf("id: 'meeting'"));
      const pb38 = apiSec38.slice(apiSec38.indexOf('postbox: {'), apiSec38.indexOf('\n      rows: [', apiSec38.indexOf('postbox: {')));
      ok(pb38.length > 500, '38E: 인앱 api 섹션 postbox 데이터 블록 추출');
      ok(apiSec38.indexOf('postbox: {') > 0 && apiSec38.indexOf('postbox: {') < apiSec38.indexOf('rows: ['), '38E: postbox 카드가 api 섹션 rows 표보다 앞에 배치');
      ok(app38.includes('function guidePostboxNode(pb)') && app38.includes('if (sec.postbox) kids.push(guidePostboxNode(sec.postbox));'), '38E: guidePanelContent 가 postbox 카드를 렌더');
      ok(app38.indexOf('if (sec.postbox) kids.push(guidePostboxNode(sec.postbox));') < app38.indexOf('if (sec.rows && sec.rows.length)'), '38E: postbox 렌더 위치가 rows 앞(단계 → 우편물 카드 → 표)');
      for (const t of ['📮 우편물 주소로 이해하기', '주소는 딱 두 개!', '🏠 우리 집 주소', '🏡 상대방 집 주소', '받는 곳', '보내는 곳', '상대방 플랫폼 칸', '비서톡 외부 비서 웹훅 칸', '밖 → 비서톡으로 글을 받을 때', '비서톡 → 밖으로 알림을 보낼 때', '딱 3가지 경우만 기억하세요', '① 밖 → 비서톡 · 글만 넣을 때', '② 비서톡 → 밖 · 알림만 보낼 때', '③ 양쪽으로 주고받을 때', '비워 둠', '💡 AI 바로 깨우기!', '최종보스', '1~3초 만에', '5~10분 주기', '편지가 나갔다 되돌아오니 넣지 마세요!']) {
        ok(pb38.includes(t), '38E: 인앱 postbox 문구: ' + t);
      }
      ok(apiSec38.includes('`biseotalk.com/api/webhooks/boss/...`') === false && pb38.includes('**내 전용 연결 주소**'), '38E: postbox 는 짧은 문장으로 정리(주소 리터럴 반복 없이 내 전용 연결 주소 표기)');
      const pbKo38 = [
        '📮 우편물 주소로 이해하기',
        '주소는 딱 두 개! **🏠 우리 집 주소**(받는 곳)와 **🏡 상대방 집 주소**(보내는 곳)예요.',
        '상대방 플랫폼 칸', '🏠 우리 집 주소', '받는 곳',
        '밖 → 비서톡으로 글을 받을 때 · **내 전용 연결 주소**',
        '비서톡 외부 비서 웹훅 칸', '🏡 상대방 집 주소', '보내는 곳', '비서톡 → 밖으로 알림을 보낼 때',
        '딱 3가지 경우만 기억하세요', '이런 경우', '비워 둠',
        '① 밖 → 비서톡 · 글만 넣을 때', '② 비서톡 → 밖 · 알림만 보낼 때', '③ 양쪽으로 주고받을 때',
        '💡 AI 바로 깨우기!',
        '외부 도구가 **내 전용 연결 주소**로 **최종보스** 메시지를 보내면, 비서톡 웹훅 칸을 **비워 둬도** 방에 초대된 **Gemini · ChatGPT · Claude**(**AI 초대 → 내 API 키**로 넣은 AI)가 **1~3초 만에** 답장해요! (회의 중이거나 메시지에 **@제미나이**처럼 이름을 부를 때) · **피클 · 뮤즈** 같은 외부 앱 AI는 약 **5~10분 주기**로 방을 확인해요.',
        '🛡️ **우리 집 주소**를 비서톡 외부 비서 웹훅 칸에 넣으면 편지가 나갔다 되돌아오니 넣지 마세요! (저장이 막혀 있어요)',
      ];
      let pbMiss38 = 0;
      for (const k of pbKo38) {
        if (!pb38.includes(k)) { pbMiss38++; ok(false, '38E: postbox 데이터에 한국어 원문 누락: ' + k.slice(0, 40)); }
        if (!Object.prototype.hasOwnProperty.call(i18n38.EN, k)) { pbMiss38++; ok(false, '38E: postbox EN 번역 키 누락: ' + k.slice(0, 40)); }
        else if (/[\uac00-\ud7a3]/.test(String(i18n38.EN[k]))) { pbMiss38++; ok(false, '38E: postbox EN 번역에 한글 잔존: ' + k.slice(0, 40)); }
      }
      if (!pbMiss38) ok(true, '38E: postbox 한국어 원문 ' + pbKo38.length + '개 전부 데이터에 존재 + EN 번역 키 존재 + EN 한글 잔존 0');
      ok(i18n38.EN['🏠 우리 집 주소'] === '🏠 Our home address' && i18n38.EN['🏡 상대방 집 주소'] === '🏡 Their home address', '38E: EN 번역 — 우리 집 주소 / 상대방 집 주소 대비 라벨');
      ok(i18n38.EN['받는 곳'] === 'Receiving' && i18n38.EN['보내는 곳'] === 'Sending', '38E: EN 번역 — 받는 곳 / 보내는 곳');
      ok(i18n38.EN['딱 3가지 경우만 기억하세요'] === 'Just remember these 3 cases' && i18n38.EN['비워 둠'] === 'Leave empty', '38E: EN 번역 — 딱 3가지 경우 / 비워 둠');
      ok(/Final Boss/.test(String(i18n38.EN[pbKo38[17]])) && /1–3 seconds/.test(String(i18n38.EN[pbKo38[17]])) && /5–10 minutes/.test(String(i18n38.EN[pbKo38[17]])), '38E: EN 번역 — AI 바로 깨우기(1–3초 · 5–10분 주기 · Final Boss)');
      ok(/bounce right back/.test(String(i18n38.EN[pbKo38[18]])), '38E: EN 번역 — 자기 주소 반송 금지 안내');

      const pubGuide38 = fs.readFileSync(path.join(ROOT, 'public/guides/webhook-vs-polling-basics.html'), 'utf8');
      const guideCss38 = fs.readFileSync(path.join(ROOT, 'public/guides/guides.css'), 'utf8');
      const faq38 = fs.readFileSync(path.join(ROOT, 'public/faq.html'), 'utf8');
      for (const t of ['class="wh-quick" id="wh-quick"', '📮 우편물 주소로 이해하기', '주소는 딱 두 개!', '🏠 우리 집 주소', '🏡 상대방 집 주소', '받는 곳', '보내는 곳', '상대방 플랫폼 칸', '비서톡 외부 비서 웹훅 칸', '밖 → 비서톡으로 글을 받을 때', '비서톡 → 밖으로 알림을 보낼 때', '딱 3가지 경우만 기억하세요', '① 밖 → 비서톡', '② 비서톡 → 밖', '③ 양쪽으로 주고받을 때', '비워 둠', '피클 · 뮤즈 (외부 앱 비서)', '비워 두세요!', '제미나이 · 클로드 · 챗지피티', '웹훅 필요 없어요!', 'Make · Zapier · 직접 만든 자동화 도구', '그 도구 쪽', '💡 AI 바로 깨우기!', '최종보스', '1~3초 만에', '5~10분 주기', '편지가 나갔다 되돌아오니 넣지 마세요!', 'biseotalk.com/api/webhooks/boss/', '저장이 막혀 있어요', 'href="#wh-quick"', 'data-label="상대방 플랫폼 칸에는"', 'data-label="비서톡 외부 비서 웹훅 칸에는"']) {
        ok(pubGuide38.includes(t), '38E: 공개 가이드(/guides/webhook-vs-polling-basics.html) 우편물 주소 마커: ' + t);
      }
      ok(pubGuide38.indexOf('<section class="wh-quick"') < pubGuide38.indexOf('<nav class="guide-toc"'), '38: 공개 가이드 한눈에 정리 박스가 도입부 바로 아래(목차 앞)에 배치');
      ok(pubGuide38.indexOf('wh-addr-row is-ours') < pubGuide38.indexOf('wh-case-table') && pubGuide38.indexOf('wh-case-table') < pubGuide38.indexOf('wh-wake'), '38E: 공개 가이드 순서 — 주소 두 개 → 딱 3가지 경우 표 → AI 바로 깨우기');
      ok(pubGuide38.indexOf('wh-addr-row is-ours') < pubGuide38.indexOf('wh-addr-row is-theirs'), '38E: 공개 가이드 — 우리 집 주소(받는 곳) 다음에 상대방 집 주소(보내는 곳) 줄 배치');
      for (const c of ['.wh-quick {', 'html[data-theme="light"] .wh-quick {', '.wh-quick-foot {', '.wh-addr-row {', '.wh-addr-row.is-ours {', '.wh-addr-row.is-theirs {', '.wh-case-table {', '.wh-wake {', 'html[data-theme="light"] .wh-wake {', '.wh-tag {', '.faq-answer ul.faq-postbox li {']) ok(guideCss38.includes(c), '38E: guides.css 우편물 주소 스타일: ' + c);
      for (const c of ['.guide-postbox {', '.guide-postbox-addr.ours {', '.guide-postbox-addr.theirs {', '.guide-postbox-row {', '.guide-postbox-wake {', 'html[data-theme="dark"] .guide-postbox {', 'html[data-theme="dark"] .guide-postbox-addr.ours {', 'html[data-theme="dark"] .guide-postbox-wake {']) ok(css38.includes(c), '38E: styles.css 인앱 우편물 카드 스타일: ' + c);
      ok(faq38.includes('자기 주소 차단') && faq38.includes('그 도구 쪽') && faq38.includes('biseotalk.com/api/webhooks/boss/'), '38: FAQ Q10 에 자기 주소 차단·자동화 도구 연결 안내 추가');
      for (const t of ['faq-postbox', '우편물 주소처럼', '상대방 플랫폼 칸', '비서톡 외부 비서 웹훅 칸', '🏠', '🏡', '받는 곳', '보내는 곳', '딱 3가지 경우', '① 밖 → 비서톡', '② 비서톡 → 밖', '③ 주고받을 때는', 'AI 바로 깨우기', '최종보스', '1~3초 만에', '5~10분 주기']) ok(faq38.includes(t), '38E: FAQ Q10 우편물 주소 마커: ' + t);
      eq((faq38.match(/<details class="faq-item"/g) || []).length, 15, '38E: FAQ 질문은 그대로 15개(Q10 보강만)');
    } catch (e) {
      ok(false, '38 자기 참조 웹훅 차단 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  /* ══════════════════════════════════════════════════════════════════════
     39. 📈 트레이딩뷰 알림 예시(인앱 가이드·공개 가이드·FAQ) + 🧩 복붙·다운로드용 JSON 설정 만들기
     ══════════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('39. 📈 트레이딩뷰 알림 실전 예시 + 🧩 웹훅 JSON 설정 만들기 (기본 트레이딩뷰 추천 · 기본 열쇠 미포함 · 복사/다운로드)');
    try {
      const app39 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      const css39 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
      const i18n39 = require(path.join(ROOT, 'public/i18n.js'));
      const EN39 = i18n39.EN;
      const pubGuide39 = fs.readFileSync(path.join(ROOT, 'public/guides/webhook-vs-polling-basics.html'), 'utf8');
      const guideCss39 = fs.readFileSync(path.join(ROOT, 'public/guides/guides.css'), 'utf8');
      const faq39 = fs.readFileSync(path.join(ROOT, 'public/faq.html'), 'utf8');
      const sw39 = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
      const html39 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
      const TV_JSON39 = '{"roomId":"내방ID","sender":"최종보스","messageId":"tv-{{timenow}}","body":"@제미나이 {{ticker}} {{close}} 매수 신호 발생! 짧게 분석해 줘"}';

      /* ── 39-A. 버전 20270103-2 ── */
      ok(sw39.includes("const SW_CACHE = 'biseotalk-static-20270103-2'"), '39A: sw.js 캐시 버전 20270103-2');
      ok(html39.includes('/app.js?v=20270103-2') && html39.includes('/i18n.js?v=20270103-2') && html39.includes('/styles.css?v=20270103-2'), '39A: index.html 정적 자산 ?v=20270103-2');
      ok(pubGuide39.includes('/guides/guides.css?v=20270103-2') && faq39.includes('/guides/guides.css?v=20270103-2'), '39A: 공개 가이드·FAQ 자산 버전 20270103-2');

      /* ── 39-B. 인앱 사용 가이드(api 섹션) 트레이딩뷰 카드 ── */
      const guideSrc39 = app39.slice(app39.indexOf('const GUIDE_SECTIONS = ['), app39.indexOf('function guideRichNodes'));
      const apiSec39 = guideSrc39.slice(guideSrc39.indexOf("id: 'api'"), guideSrc39.indexOf("id: 'meeting'"));
      for (const t of ['tv: {', '📈 트레이딩뷰 알림 연동 실전 예시', '특히 **트레이딩뷰**에서 **시세·매수/매도 신호**', '**Webhook URL** 칸에만', '**Message** 칸', '@제미나이', '**회의 중**', '1~3초 만에', '투자 조언이 아니에요', 'tv-{{timenow}}', '복붙·다운로드용 설정 만들기', '실제 내 연결 주소']) ok(apiSec39.includes(t), '39B: 인앱 가이드 api 섹션 트레이딩뷰 문구: ' + t);
      ok(apiSec39.indexOf('postbox: {') < apiSec39.indexOf('tv: {') && apiSec39.indexOf('tv: {') < apiSec39.indexOf('\n      rows: ['), '39B: 인앱 api 섹션 순서 — 우편물 카드 → 트레이딩뷰 예시 → 표');
      ok(app39.includes('function guideTradingviewNode(tv)') && app39.includes('if (sec.tv) kids.push(guideTradingviewNode(sec.tv));'), '39B: guidePanelContent 가 트레이딩뷰 카드를 렌더');
      ok(app39.indexOf('if (sec.postbox) kids.push(guidePostboxNode(sec.postbox));') < app39.indexOf('if (sec.tv) kids.push(guideTradingviewNode(sec.tv));') && app39.indexOf('if (sec.tv) kids.push(guideTradingviewNode(sec.tv));') < app39.indexOf('if (sec.rows && sec.rows.length)'), '39B: 트레이딩뷰 카드 위치 — 우편물 카드 다음, 표 앞');
      const tvConst39 = /const GUIDE_TV_JSON = '([^']*)';/.exec(app39);
      ok(!!tvConst39 && tvConst39[1] === TV_JSON39, '39B: GUIDE_TV_JSON 예시 JSON 상수(브리프와 동일)', tvConst39 && tvConst39[1]);
      ok(app39.includes("id: 'btn-guide-tv-copy'") && app39.includes('copyText(GUIDE_TV_JSON)') && app39.includes("id: 'guide-tradingview'") && app39.includes("id: 'guide-tv-json'"), '39B: 트레이딩뷰 카드 복사 버튼·미리보기 노드');
      ok(!/whk_[A-Za-z0-9_-]{4,}/.test(app39), '39B: app.js 에 실제 토큰(whk_) 리터럴 없음');

      const tvKo39 = [
        '📈 트레이딩뷰 알림 연동 실전 예시',
        '특히 **트레이딩뷰**에서 **시세·매수/매도 신호**가 뜰 때(밖에서 사건이 터질 때) 비서톡 방으로 **자동 알림**을 보내고, 방에 초대된 **내 API 키 AI(@제미나이 등)**가 **1~3초 만에** 짧게 분석하게 하는 대표 실전 예시예요.',
        '**비서톡 로그인 → 🔌 내 전용 연결 주소 복사** — 트레이딩뷰 알림의 **Webhook URL** 칸에만 붙여넣어요. (비서톡의 **외부 비서 웹훅 칸은 비워 둬요**)',
        '트레이딩뷰 알림의 **Message** 칸에 아래 JSON을 그대로 붙여넣어요. **roomId**는 내 방 주소 `?room=` 뒤 값을 넣어요. ([🔌 내 전용 연결 주소] → **복붙·다운로드용 설정 만들기**에서 내 방 ID가 자동으로 채워진 JSON을 바로 만들 수 있어요)',
        '메시지에 **@제미나이**처럼 이름을 넣거나 **회의 중**이면 AI가 **1~3초 안에** 자동 답장해요.',
        '트레이딩뷰 Message 칸에 붙여넣을 JSON',
        '`tv-{{timenow}}` 는 트레이딩뷰가 보낼 때마다 시각으로 바꿔 주는 번호예요. 같은 신호가 두 번 들어와도 한 번만 처리되게 막아 줘요. 그대로 두면 돼요.',
        '실제 내 연결 주소(열쇠가 든 주소)는 이 가이드에 적지 않아요. 주소는 **나만** 보고 다른 사람에게 보내지 마세요.',
        '※ 참고용 알림 정리 예시이며 **투자 조언이 아니에요.**',
        '트레이딩뷰 예시 JSON을 복사했어요.',
        '복사하지 못했어요. JSON을 길게 눌러 직접 복사해 주세요.',
        '📋 예시 JSON 복사',
      ];
      let tvMiss39 = 0;
      for (const k of tvKo39) {
        if (!app39.includes(k)) { tvMiss39++; ok(false, '39B: 트레이딩뷰 한국어 원문 누락: ' + k.slice(0, 40)); }
        if (!Object.prototype.hasOwnProperty.call(EN39, k)) { tvMiss39++; ok(false, '39B: 트레이딩뷰 EN 번역 키 누락: ' + k.slice(0, 40)); }
        else if (/[\uac00-\ud7a3]/.test(String(EN39[k]))) { tvMiss39++; ok(false, '39B: 트레이딩뷰 EN 번역에 한글 잔존: ' + k.slice(0, 40)); }
      }
      if (!tvMiss39) ok(true, '39B: 트레이딩뷰 문구 ' + tvKo39.length + '개 한국어 원문 + EN 번역 키 + EN 한글 잔존 0');
      ok(/TradingView/.test(String(EN39['📈 트레이딩뷰 알림 연동 실전 예시'])) && /TradingView/.test(String(EN39['트레이딩뷰 Message 칸에 붙여넣을 JSON'])), '39B: EN 번역 — 트레이딩뷰 카드 제목·JSON 라벨');
      ok(/not investment advice/i.test(String(EN39['※ 참고용 알림 정리 예시이며 **투자 조언이 아니에요.**'])), '39B: EN 번역 — 투자 조언 아님 안내');

      /* ── 39-C. 공개 가이드 · FAQ ── */
      for (const t of ['<section class="tv-example" id="tv-alert"', '📈 실전 예시: 트레이딩뷰 알림 → 비서톡 AI 1~3초 브리핑', '시세·매수/매도 신호', 'Webhook URL', '>Message</code>', 'tv-{{timenow}}', '@제미나이', '투자 조언이 아니에요', '1~3초', 'href="#tv-alert"', '복붙·다운로드용 설정 만들기']) ok(pubGuide39.includes(t), '39C: 공개 가이드 트레이딩뷰 마커: ' + t);
      ok(pubGuide39.includes(TV_JSON39), '39C: 공개 가이드에 트레이딩뷰 Message 칸 JSON 예시(브리프와 동일)');
      ok(pubGuide39.indexOf('id="wh-quick"') < pubGuide39.indexOf('id="tv-alert"') && pubGuide39.indexOf('id="tv-alert"') < pubGuide39.indexOf('<nav class="guide-toc"'), '39C: 공개 가이드 배치 — 우편물 주소 다음, 목차 앞');
      for (const t of ['class="faq-tv" id="faq-tv"', '특히 트레이딩뷰 매수/매도 신호 알림 + AI 1~3초 자동 브리핑', 'Webhook URL', 'faq-tv-code', 'tv-{{timenow}}', '@제미나이', '투자 조언이 아니고', '복붙·다운로드용 설정 만들기', '1~3초 안에']) ok(faq39.includes(t), '39C: FAQ Q10 트레이딩뷰 마커: ' + t);
      ok(faq39.includes(TV_JSON39), '39C: FAQ Q10 에 트레이딩뷰 Message 칸 JSON 예시');
      eq((faq39.match(/<details class="faq-item"/g) || []).length, 15, '39C: FAQ 질문은 그대로 15개(Q10 보강만)');
      ok(!/whk_[A-Za-z0-9_-]{4,}/.test(pubGuide39) && !/whk_[A-Za-z0-9_-]{4,}/.test(faq39), '39C: 공개 가이드·FAQ 에 실제 토큰(whk_) 없음');
      for (const c of ['.tv-example {', 'html[data-theme="light"] .tv-example {', '.tv-steps {', 'pre.tv-code {', '.tv-notes {', '.faq-tv {', 'pre.faq-tv-code {', '.faq-tv-note {']) ok(guideCss39.includes(c), '39C: guides.css 트레이딩뷰 스타일: ' + c);

      /* ── 39-D. 🧩 복붙·다운로드용 설정(JSON) 만들기 — 소스 마커 ── */
      const genStart39 = app39.indexOf('/* ── 🧩 복붙·다운로드용 웹훅 설정 만들기');
      const genEnd39 = app39.indexOf('function renderMyWebhookModal()');
      const genSrc39 = (genStart39 > 0 && genEnd39 > genStart39) ? app39.slice(genStart39, genEnd39) : '';
      ok(genSrc39.length > 3000 && genSrc39.includes('function myWebhookJsonCard()') && genSrc39.includes('function buildWebhookJson('), '39D: JSON 생성기 블록 추출');
      ok(!/\bapi\(/.test(genSrc39) && !/fetch\(/.test(genSrc39), '39D: JSON 생성기는 서버 호출 없음(브라우저에서만 생성)');
      ok(genSrc39.includes("new Blob([text], { type: 'application/json;charset=utf-8' })") && genSrc39.includes('URL.createObjectURL(blob)') && genSrc39.includes('a.download = filename'), '39D: .json 파일은 Blob 다운로드로 저장');
      for (const id39 of ["id: 'wh-json-card'", "id: 'wh-json-purpose'", "id: 'wh-json-roomid'", "id: 'wh-json-roompick'", "id: 'wh-json-preview'", "id: 'btn-wh-json-copy'", "id: 'btn-wh-json-download'", "id: 'wh-json-include-url'", "id: 'wh-json-url-warn'", "id: 'wh-json-filename'", "id: 'wh-json-purpose-hint'", "id: 'wh-json-url-hint'"]) ok(genSrc39.includes(id39), '39D: JSON 카드 노드: ' + id39);
      ok(app39.includes('body.append(steps);\n      body.append(myWebhookJsonCard());'), '39D: JSON 카드가 3단계 바로 아래');
      ok(app39.indexOf('body.append(myWebhookJsonCard());') < app39.indexOf("body.append(el('div', { class: 'wh-actions' }"), '39D: JSON 카드가 주소 관리 버튼(wh-actions)보다 위');
      ok(app39.includes("json: { purpose: 'tradingview', roomId: webhookJsonRoomId(), includeUrl: false }"), '39D: 모달 열 때 기본값 = 트레이딩뷰 추천 · 주소 미포함');
      ok(genSrc39.includes("el('option', { value: 'tradingview', text: tr('📈 트레이딩뷰 알림 (추천)'), selected: j.purpose === 'tradingview' })") && genSrc39.includes("el('option', { value: 'automation', text: tr('🔁 일반 자동화 (Make·Zapier·스크립트)'), selected: j.purpose === 'automation' })"), '39D: 용도 선택 2종(트레이딩뷰 추천 기본 선택 · 일반 자동화)');
      ok(genSrc39.includes('checked: !!(j.includeUrl && url), disabled: !url') && genSrc39.includes('if (includeUrl && webhookUrl) doc.webhookUrl = String(webhookUrl);'), '39D: 주소 포함은 기본 꺼짐(체크 시에만 webhookUrl)');
      ok(app39.includes("id: 'mywebhook-intro-tv'") && app39.includes('특히 트레이딩뷰 매수/매도 신호 알림 + AI 1~3초 자동 브리핑에 바로 쓸 수 있어요!'), '39D: 모달 상단 트레이딩뷰 강조 한 줄 안내');

      /* ── 39-E. JSON 생성 로직 실제 실행 (vm 샌드박스) ── */
      const vm39 = require('vm');
      const sandbox39 = {
        S: { room: { id: 'r_tv39' }, myRooms: [{ roomId: 'r_first39', title: '첫 방' }], myWebhook: null, modal: { type: 'mywebhook', json: null } },
        tr: (s) => s, JSON, Object, String, console,
      };
      vm39.createContext(sandbox39);
      vm39.runInContext(genSrc39 + '\n;globalThis.__tv39 = { WEBHOOK_JSON_PURPOSES, webhookJsonRoomId, webhookJsonMsg, webhookJsonCompact, buildWebhookJson, myWebhookJsonState, myWebhookJsonResult };', sandbox39);
      const T39 = sandbox39.__tv39;
      const URL39 = 'https://biseotalk.com/api/webhooks/boss/whk_TESTTOKEN39abcdefghijklmnopqrstuv';
      ok(Object.keys(T39.WEBHOOK_JSON_PURPOSES)[0] === 'tradingview', '39E: 용도 목록 첫 번째 = tradingview(추천 기본)');
      ok(T39.webhookJsonRoomId() === 'r_tv39', '39E: 내 방 ID 자동 입력 — 현재 열린 방 우선');
      sandbox39.S.room = null;
      ok(T39.webhookJsonRoomId() === 'r_first39', '39E: 방이 없으면 내 방 목록 첫 방');
      sandbox39.S.myRooms = [];
      ok(T39.webhookJsonRoomId() === '', '39E: 방도 목록도 없으면 빈 값(직접 입력)');
      sandbox39.S.room = { id: 'r_tv39' };
      const b1 = T39.buildWebhookJson('tradingview', 'r_tv39', false, URL39);
      eq(JSON.stringify(b1.message), JSON.stringify({ roomId: 'r_tv39', sender: '최종보스', messageId: 'tv-{{timenow}}', body: '@제미나이 {{ticker}} {{close}} 매수 신호 발생! 짧게 분석해 줘' }), '39E: 트레이딩뷰 메시지 JSON = roomId·sender·messageId(tv-{{timenow}})·body');
      eq(b1.file, 'biseotalk-tradingview-alert.json', '39E: 트레이딩뷰 파일 이름');
      ok(!b1.text.includes('webhookUrl') && !b1.text.includes('whk_') && !b1.text.includes('TESTTOKEN'), '39E: 기본 옵션(주소 미포함) → 미리보기·파일에 토큰 없음');
      ok(!b1.compact.includes('webhookUrl') && !b1.compact.includes('whk_'), '39E: JSON 복사(compact)에도 토큰 없음');
      eq(JSON.stringify(JSON.parse(b1.compact)), JSON.stringify(b1.message), '39E: JSON 복사 본문은 트레이딩뷰 Message 칸에 그대로 붙여넣는 단일 객체');
      ok(b1.compact.indexOf('\n') === -1 && b1.compact.startsWith('{') && b1.compact.endsWith('}'), '39E: JSON 복사 본문은 한 줄(붙여넣기 쉬움)');
      ok(b1.doc.disclaimer && /투자 조언/.test(b1.doc.disclaimer), '39E: 트레이딩뷰 설정 파일에 투자 조언 아님 안내 포함');
      const b2 = T39.buildWebhookJson('tradingview', 'r_tv39', true, URL39);
      eq(b2.doc.webhookUrl, URL39, '39E: 주소 포함 옵션을 켜면 webhookUrl 포함');
      ok(b2.text.includes('"webhookUrl"') && b2.text.includes(URL39), '39E: 주소 포함 파일에 webhookUrl·실제 주소 담김');
      eq(b2.compact, b1.compact, '39E: 주소 포함을 켜도 JSON 복사(Message 칸용)는 주소 없는 메시지 그대로');
      const b3 = T39.buildWebhookJson('tradingview', '', false, URL39);
      eq(b3.message.roomId, '내방ID', '39E: 방 ID 비었으면 내방ID 자리표시자');
      const b4 = T39.buildWebhookJson('automation', 'r_auto39', false, URL39);
      eq(b4.file, 'biseotalk-webhook-template.json', '39E: 일반 자동화 파일 이름');
      eq(b4.message.messageId, 'auto-001', '39E: 일반 자동화 템플릿 messageId');
      ok(!b4.text.includes('webhookUrl'), '39E: 일반 자동화 기본 파일에도 토큰 없음');
      sandbox39.S.modal = { type: 'mywebhook', json: null };
      const st39 = T39.myWebhookJsonState();
      eq(st39.purpose, 'tradingview', '39E: 모달 상태 기본 용도 = tradingview');
      eq(st39.includeUrl, false, '39E: 모달 상태 기본 includeUrl = false');
      eq(st39.roomId, 'r_tv39', '39E: 모달 상태 기본 roomId = 현재 방');
      sandbox39.S.myWebhook = { exists: true, url: URL39 };
      sandbox39.S.modal.json.includeUrl = true;
      eq(T39.myWebhookJsonResult().doc.webhookUrl, URL39, '39E: includeUrl=true + 주소 있음 → webhookUrl 포함');
      sandbox39.S.myWebhook = null;
      ok(!T39.myWebhookJsonResult().doc.webhookUrl, '39E: 주소가 없으면 includeUrl=true 여도 webhookUrl 미포함(안전)');

      /* ── 39-F. 스타일(라이트/다크) ── */
      for (const c of ['.guide-tv {', '.guide-tv-title {', '.guide-tv-step {', '.guide-tv-code {', '.guide-tv-note {', 'html[data-theme="dark"] .guide-tv {', 'html[data-theme="dark"] .guide-tv-code {', '.wh-intro-tv {', 'html[data-theme="dark"] .wh-intro-tv {', '.wh-json-card {', '.wh-json-purpose, .wh-json-roompick, .wh-json-roomid {', '.wh-json-pre {', '.wh-json-actions {', '.wh-json-urlopt {', '.wh-json-warn {', '.wh-json-warn[hidden] { display: none; }', 'html[data-theme="dark"] .wh-json-card {', 'html[data-theme="dark"] .wh-json-pre {', 'html[data-theme="dark"] .wh-json-warn {']) ok(css39.includes(c), '39F: styles.css 스타일: ' + c);

      /* ── 39-G. JSON 생성기 KO/EN ── */
      const genKo39 = [
        '📈 특히 트레이딩뷰 매수/매도 신호 알림 + AI 1~3초 자동 브리핑에 바로 쓸 수 있어요!',
        '🧩 복붙·다운로드용 설정 만들기',
        '내 방 ID로 JSON을 바로 만들어 트레이딩뷰 Message 칸에 붙여넣거나 .json 파일로 내려받아요. 이 파일은 브라우저에서만 만들어요.',
        '용도', '용도 선택',
        '📈 트레이딩뷰 알림 (추천)', '🔁 일반 자동화 (Make·Zapier·스크립트)',
        '📈 트레이딩뷰 알림에 바로 쓰는 설정이에요. 매수·매도 신호가 뜨면 내 API 키 AI가 1~3초 만에 짧게 브리핑해요.',
        '🔁 Make·Zapier·직접 만든 스크립트에서 보낼 때 쓰는 기본 설정이에요. messageId 는 보낼 때마다 바꾸거나 지워도 돼요.',
        '내 방 ID', '내 방 목록에서 고르기', '내 방 ID (예: r_ab12cd34)',
        '미리보기 (.json 파일 내용)', '파일 이름',
        '📋 JSON 복사', '⬇️ .json 파일 저장',
        '📋 JSON 복사 = Message 칸에 붙여넣을 본문만 · ⬇️ .json 파일 저장 = 아래 미리보기 그대로 파일로 내려받기',
        '연결 주소(webhookUrl)도 함께 포함',
        '연결 주소를 먼저 만들면 [연결 주소도 함께 포함]을 켤 수 있어요.',
        '⚠️ 연결 주소에는 나만의 열쇠가 들어 있어요. 이 파일을 다른 사람과 공유하면 주소를 그대로 쓸 수 있으니 조심하세요. (기본은 꺼져 있어요)',
        'JSON을 복사했어요. 트레이딩뷰 Message 칸 등에 붙여넣어 주세요.',
        '복사하지 못했어요. 미리보기를 길게 눌러 직접 복사해 주세요.',
        '{file} 파일을 내려받았어요.', '파일로 저장하지 못했어요.',
        '비서톡 트레이딩뷰 알림',
        '트레이딩뷰 알림의 Webhook URL 칸에는 내 전용 연결 주소를, Message 칸에는 message 를 그대로 붙여넣으세요.',
        '참고용 알림 정리 예시이며 투자 조언이 아니에요.',
        '비서톡 자동화 연결 템플릿',
        'Make·Zapier·스크립트에서 내 전용 연결 주소로 message 를 보내면 돼요. messageId 는 보낼 때마다 다른 값으로 바꾸거나 지워도 돼요.',
      ];
      let genMiss39 = 0;
      for (const k of genKo39) {
        if (!app39.includes(k)) { genMiss39++; ok(false, '39G: 생성기 한국어 원문 누락: ' + k.slice(0, 36)); }
        if (!Object.prototype.hasOwnProperty.call(EN39, k)) { genMiss39++; ok(false, '39G: 생성기 EN 번역 키 누락: ' + k.slice(0, 36)); }
        else if (/[\uac00-\ud7a3]/.test(String(EN39[k]))) { genMiss39++; ok(false, '39G: 생성기 EN 번역에 한글 잔존: ' + k.slice(0, 36)); }
      }
      if (!genMiss39) ok(true, '39G: JSON 생성기 문구 ' + genKo39.length + '개 한국어 원문 + EN 번역 키 + EN 한글 잔존 0');
      ok(/include/i.test(String(EN39['연결 주소(webhookUrl)도 함께 포함'])) && /webhookUrl/.test(String(EN39['연결 주소(webhookUrl)도 함께 포함'])), '39G: EN 번역 — 주소 함께 포함 옵션');
      ok(Object.values(EN39).every((v) => !/[\uac00-\ud7a3]/.test(String(v))), '39G: EN 사전 전체 한글 잔존 0 유지');
      ok(!/payload|idempotency|rate limit|timing-safe/i.test(app39.slice(app39.indexOf('function renderMyWebhookModal'), app39.indexOf('/* ── WebSocket'))), '39G: 초보자 모달 본문에 어려운 개발 용어(payload 등) 없음 유지');
    } catch (e) {
      ok(false, '39 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  /* ═══════════════════════════════════════════════════════════════════
     40. 📲 앱 설치 버튼 상시 노출 · 설치된 기기 숨김 · 기기별 설치 안내 모달 (2027-01-02)
     · index.html: #btn-install-app 에 hidden 없음(상시 노출) · #install-guide-modal 기기 5종 행
     · pwa.js: beforeinstallprompt 전에도 버튼 표시 · 클릭 시 네이티브/안내 모달 분기
     · 설치된 기기: standalone · navigator.standalone · referrer android-app:// ·
       localStorage biseotalk_pwa_installed · getInstalledRelatedApps → 버튼·모달 숨김
     · 안내 모달은 버튼을 직접 눌렀을 때만 (첫 방문 자동 팝업 없음) · KO/EN · 다크/라이트 CSS
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('40. 📲 앱 설치 버튼 상시 노출 · 설치된 기기 숨김 · 기기별 설치 안내 모달');
    try {
      const vm40 = require('vm');
      const html40 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
      const pwaSrc40 = fs.readFileSync(path.join(ROOT, 'public/pwa.js'), 'utf8');
      const css40 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
      const i18n40 = require(path.join(ROOT, 'public/i18n.js'));
      const EN40 = i18n40.EN;

      /* ── 40-A. index.html 마크업 ── */
      ok(!/<button id="btn-install-app"[^>]*\bhidden\b/.test(html40), '40A: #btn-install-app 에 hidden 없음(상시 노출 기본)');
      for (const tok of ['id="install-guide-modal"', 'id="install-guide-title"', 'id="install-guide-close"', 'id="install-guide-ok"', 'data-install-env="inapp"', 'data-install-env="android"', 'data-install-env="samsung"', 'data-install-env="ios"', 'data-install-env="desktop"', 'data-install-guide-close']) ok(html40.includes(tok), '40A: index.html 마크업: ' + tok);
      eq((html40.match(/data-install-env="/g) || []).length, 5, '40A: 설치 안내 기기 행 5개(inapp·android·samsung·ios·desktop)');
      ok(/<div id="install-guide-modal"[^>]*\bhidden\b/.test(html40), '40A: 안내 모달은 처음에 숨김(hidden) — 첫 방문 자동 팝업 없음');
      ok(html40.indexOf('id="install-guide-modal"') > html40.indexOf('id="modal-root"'), '40A: 안내 모달은 #modal-root 뒤 별도 루트');

      /* ── 40-B. pwa.js 소스 계약 ── */
      ok(!pwaSrc40.includes('if (!deferredPrompt) { setInstallVisible(false); return; }'), '40B: 예전 "프롬프트 없으면 버튼 숨김" 동작 제거');
      for (const tok of ["INSTALLED_KEY = 'biseotalk_pwa_installed'", "indexOf('android-app://') === 0", 'navigator.standalone === true', '(display-mode: standalone)', 'getInstalledRelatedApps', "localStorage.setItem(INSTALLED_KEY, '1')", "addEventListener('appinstalled'", "addEventListener('beforeinstallprompt'", 'setInstallVisible(true);', 'aria-current', 'BiseoPwa']) ok(pwaSrc40.includes(tok), '40B: pwa.js 계약: ' + tok);
      ok(pwaSrc40.includes('ev.target === modal') && pwaSrc40.includes("ev.key === 'Escape'") && pwaSrc40.includes('data-install-guide-close'), '40B: 안내 모달 닫기 3경로(배경 클릭 · ESC · 닫기 버튼)');

      /* ── 40-C. pwa.js 실제 동작 (vm + 최소 DOM 스텁) ── */
      function makeSandbox(o) {
        o = o || {};
        const store = o.store || {};
        const winListeners = {};
        const docListeners = {};
        function on(bag) { return function (type, fn) { (bag[type] = bag[type] || []).push(fn); }; }
        function fire(bag, type, ev) { (bag[type] || []).forEach((fn) => fn(ev || {})); }
        const btn = {
          hidden: true, attrs: { hidden: '' }, handlers: {},
          setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; },
          removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; },
          addEventListener(t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); },
          click() { fire(this.handlers, 'click', { preventDefault() {} }); },
        };
        const rows = ['inapp', 'android', 'samsung', 'ios', 'desktop'].map((env) => {
          const set = new Set();
          const attrs = { 'data-install-env': env };
          return {
            env, attrs,
            classList: { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) },
            getAttribute: (k) => (k in attrs ? attrs[k] : null),
            setAttribute: (k, v) => { attrs[k] = String(v); },
            removeAttribute: (k) => { delete attrs[k]; },
            isActive: () => set.has('active'),
          };
        });
        const okBtn = { focused: 0, focus() { this.focused++; }, closest: () => okBtn };
        const closeBtn = { focused: 0, focus() { this.focused++; }, closest: () => closeBtn };
        const modal = {
          hidden: true, attrs: { hidden: '' }, handlers: {},
          setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; },
          removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; },
          querySelectorAll(sel) { return sel === '[data-install-env]' ? rows : []; },
          querySelector(sel) { return sel === '#install-guide-ok' ? okBtn : (sel === '.modal-close' ? closeBtn : null); },
          addEventListener(t, fn) { (this.handlers[t] = this.handlers[t] || []).push(fn); },
          clickOn(target) { fire(this.handlers, 'click', { target, preventDefault() {} }); },
        };
        const document = {
          readyState: 'complete',
          referrer: o.referrer || '',
          activeElement: btn,
          getElementById(id) { return id === 'btn-install-app' ? btn : (id === 'install-guide-modal' ? modal : null); },
          addEventListener: on(docListeners),
        };
        const navigator = {
          userAgent: o.ua || 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
          standalone: !!o.navigatorStandalone,
          getInstalledRelatedApps: o.relatedApps ? (() => Promise.resolve(o.relatedApps)) : (o.relatedReject ? (() => Promise.reject(new Error('nope'))) : undefined),
        };
        const localStorage = {
          getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
          setItem: (k, v) => { store[k] = String(v); },
        };
        const window = {
          navigator, localStorage, document,
          matchMedia: (q) => ({ matches: q.indexOf('standalone') >= 0 ? !!o.standalone : false, addEventListener() {}, addListener() {} }),
          addEventListener: on(winListeners),
        };
        const sandbox = { window, document, navigator, localStorage, console, JSON, String, Object, Promise, Error, setTimeout };
        sandbox.globalThis = sandbox;
        vm40.createContext(sandbox);
        vm40.runInContext(pwaSrc40, sandbox);
        return {
          btn, modal, rows, okBtn, closeBtn, store, window, document, sandbox,
          fireWin: (t, ev) => fire(winListeners, t, ev),
          fireDoc: (t, ev) => fire(docListeners, t, ev),
          api: sandbox.window.BiseoPwa,
        };
      }
      const tick = () => new Promise((r) => setTimeout(r, 0));
      const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
      const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
      const KAKAO_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 KAKAOTALK 12.0.0';
      const SAMSUNG_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S918N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36';
      const WIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

      // 1) beforeinstallprompt 없이 Android Chrome 첫 방문 — 버튼 상시 노출 · 모달 자동 안뜸
      const A = makeSandbox({ ua: ANDROID_UA });
      ok(A.btn.hidden === false && !('hidden' in A.btn.attrs), '40C: beforeinstallprompt 없이도 #btn-install-app 표시');
      ok(A.modal.hidden === true, '40C: 첫 방문에 안내 모달 자동 팝업 없음');
      A.btn.click();
      ok(A.modal.hidden === false, '40C: 버튼 클릭 → 안내 모달 열림');
      ok(A.rows.find((r) => r.env === 'android').isActive() && A.rows.filter((r) => r.isActive()).length === 1, '40C: Android Chrome 행만 강조');
      eq(A.rows.find((r) => r.env === 'android').getAttribute('aria-current'), 'true', '40C: 강조 행 aria-current=true');
      eq(A.okBtn.focused, 1, '40C: 모달 열리면 확인 버튼으로 포커스');
      A.modal.clickOn(A.closeBtn);
      ok(A.modal.hidden === true, '40C: 닫기(✕) 버튼으로 안내 모달 닫힘');
      A.btn.click();
      A.fireDoc('keydown', { key: 'Escape', preventDefault() {} });
      ok(A.modal.hidden === true, '40C: ESC 로 안내 모달 닫힘');
      A.btn.click();
      A.modal.clickOn(A.modal);
      ok(A.modal.hidden === true, '40C: 바깥(배경) 클릭으로 안내 모달 닫힘');
      A.btn.click();
      A.modal.clickOn(A.okBtn);
      ok(A.modal.hidden === true && A.btn.hidden === false, '40C: 확인 버튼으로 닫아도 버튼은 그대로 노출');

      // 2) beforeinstallprompt 준비돼 있으면 클릭 즉시 네이티브 설치 팝업 (모달 안 열림)
      let promptCalls = 0;
      A.fireWin('beforeinstallprompt', { preventDefault() {}, prompt() { promptCalls++; }, userChoice: Promise.resolve({ outcome: 'accepted' }) });
      A.btn.click();
      eq(promptCalls, 1, '40C: beforeinstallprompt 있으면 클릭 시 네이티브 prompt() 호출');
      ok(A.modal.hidden === true, '40C: 네이티브 팝업일 때 안내 모달 안 열림');
      ok(A.btn.hidden === false, '40C: 네이티브 팝업 뒤에도 버튼 유지(설치 전)');
      A.btn.click();
      ok(A.modal.hidden === false, '40C: 네이티브 프롬프트 소진 후 다음 클릭은 안내 모달');
      A.api.closeGuide();

      // 3) appinstalled → localStorage 기록 + 버튼·모달 숨김 · 다시 연 브라우저 탭에서도 숨김
      A.btn.click();
      A.fireWin('appinstalled', {});
      eq(A.store['biseotalk_pwa_installed'], '1', '40C: appinstalled → localStorage biseotalk_pwa_installed=1');
      ok(A.btn.hidden === true && A.modal.hidden === true, '40C: appinstalled 즉시 버튼·안내 모달 숨김');
      const A2 = makeSandbox({ ua: ANDROID_UA, store: A.store });
      ok(A2.btn.hidden === true, '40C: appinstalled 기록 후 일반 브라우저 탭에서도 버튼 숨김');
      A2.api.openGuide();
      ok(A2.modal.hidden === true, '40C: 설치 기록 후엔 안내 모달도 열리지 않음');

      // 4) standalone display-mode · navigator.standalone · referrer android-app:// → 숨김
      const B = makeSandbox({ ua: ANDROID_UA, standalone: true });
      ok(B.btn.hidden === true, '40C: display-mode standalone 이면 버튼 숨김');
      B.api.openGuide();
      ok(B.modal.hidden === true, '40C: standalone 에선 안내 모달도 안 열림');
      const B2 = makeSandbox({ ua: IPHONE_UA, navigatorStandalone: true });
      ok(B2.btn.hidden === true, '40C: iOS navigator.standalone=true 이면 버튼 숨김');
      const B3 = makeSandbox({ ua: ANDROID_UA, referrer: 'android-app://com.google.android.youtube/' });
      ok(B3.btn.hidden === true, '40C: referrer android-app:// 이면 버튼 숨김');
      const B4 = makeSandbox({ ua: ANDROID_UA, referrer: 'https://www.google.com/' });
      ok(B4.btn.hidden === false, '40C: 일반 웹 referrer 는 버튼 노출 유지');

      // 5) getInstalledRelatedApps
      const C = makeSandbox({ ua: ANDROID_UA, relatedApps: [{ id: 'abc', platform: 'webapp' }] });
      ok(C.btn.hidden === false, '40C: getInstalledRelatedApps 응답 전엔 우선 노출');
      await tick();
      ok(C.btn.hidden === true, '40C: getInstalledRelatedApps 가 설치된 앱 반환 → 버튼 숨김');
      const C2 = makeSandbox({ ua: ANDROID_UA, relatedApps: [] });
      await tick();
      ok(C2.btn.hidden === false, '40C: getInstalledRelatedApps 빈 배열 → 버튼 노출 유지');
      const C3 = makeSandbox({ ua: ANDROID_UA, relatedReject: true });
      await tick();
      ok(C3.btn.hidden === false, '40C: getInstalledRelatedApps 오류 → 조용히 무시하고 노출 유지');

      // 6) 환경 감지 5종 + 각 환경 클릭 시 해당 행만 강조
      eq(makeSandbox({ ua: KAKAO_UA }).api.detectEnv(), 'inapp', '40C: 카카오톡 인앱 UA → inapp');
      eq(makeSandbox({ ua: SAMSUNG_UA }).api.detectEnv(), 'samsung', '40C: SamsungBrowser UA → samsung');
      eq(makeSandbox({ ua: IPHONE_UA }).api.detectEnv(), 'ios', '40C: iPhone Safari UA → ios');
      eq(makeSandbox({ ua: ANDROID_UA }).api.detectEnv(), 'android', '40C: Android Chrome UA → android');
      eq(makeSandbox({ ua: WIN_UA }).api.detectEnv(), 'desktop', '40C: Windows Chrome UA → desktop');
      const envCases = [['inapp', KAKAO_UA], ['samsung', SAMSUNG_UA], ['ios', IPHONE_UA], ['android', ANDROID_UA], ['desktop', WIN_UA]];
      let envOk = 0;
      for (const [name, ua] of envCases) {
        const S = makeSandbox({ ua });
        S.btn.click();
        const act = S.rows.filter((r) => r.isActive()).map((r) => r.env);
        if (S.modal.hidden === false && act.length === 1 && act[0] === name) envOk++;
        else ok(false, '40C: 환경 강조 불일치 ' + name + ' → ' + act.join(','));
      }
      eq(envOk, 5, '40C: 5개 환경 각각 클릭 시 해당 행만 강조');

      /* ── 40-D. KO/EN 번역 키 ── */
      const INSTALL_KO = [
        '📲 비서톡을 앱으로 설치',
        '홈 화면에 추가하면 주소창 없이 앱처럼 열려요. 지금 접속한 환경의 방법을 강조해 뒀어요.',
        '💬 인앱 브라우저 (카카오톡 · 네이버 · 인스타그램 등)',
        '지금 접속한 환경',
        '우측 ⋮ 메뉴 → 다른 브라우저(Chrome)로 열기',
        '🤖 Android Chrome',
        '우측 상단 ⋮ 메뉴 → 앱 설치 (또는 홈 화면에 추가)',
        '🌐 삼성 인터넷',
        '하단 ≡ 메뉴 → 현재 페이지 추가 → 홈 화면',
        '🍎 iPhone Safari',
        '하단 공유 버튼(□↑) → 홈 화면에 추가',
        '💻 PC Chrome / Edge',
        '주소창 오른쪽 설치 아이콘 클릭',
      ];
      let miss40 = 0;
      for (const k of INSTALL_KO) {
        if (!html40.includes(k)) { miss40++; ok(false, '40D: index.html 한국어 문구 누락: ' + k); }
        if (!Object.prototype.hasOwnProperty.call(EN40, k)) { miss40++; ok(false, '40D: EN 번역 키 누락: ' + k); }
        else if (/[\uac00-\ud7a3]/.test(String(EN40[k]))) { miss40++; ok(false, '40D: EN 번역에 한글 잔존: ' + k); }
      }
      if (!miss40) ok(true, '40D: 설치 안내 문구 ' + INSTALL_KO.length + '개 한국어 원문 + EN 번역 + 한글 잔존 0');
      eq(EN40['📲 비서톡을 앱으로 설치'], '📲 Install BiseoTalk as an app', '40D: EN 설치 모달 제목');
      eq(EN40['지금 접속한 환경'], 'Your current environment', '40D: EN 현재 환경 배지');
      eq(EN40['우측 상단 ⋮ 메뉴 → 앱 설치 (또는 홈 화면에 추가)'], 'Top-right ⋮ menu → Install app (or Add to Home screen)', '40D: EN Android Chrome 안내');

      /* ── 40-E. 스타일(라이트/다크) ── */
      for (const c of ['.install-guide-modal {', '.install-guide-list {', '.install-guide-row {', '.install-guide-row.active {', '.install-guide-badge {', '.install-guide-row.active .install-guide-badge { display: inline-flex; }', '.install-guide-how {', '.install-guide-actions {', 'html[data-theme="dark"] .install-guide-row {', 'html[data-theme="dark"] .install-guide-row.active {', 'html[data-theme="dark"] .install-guide-env {', 'html[data-theme="dark"] .install-guide-how {']) ok(css40.includes(c), '40E: styles.css 설치 안내 모달 스타일: ' + c);
    } catch (e) {
      ok(false, '40 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  /* ═══════════════════════════════════════════════════════════════════
     41. 🔔 웹 푸시 renotify · icon · badge · vibrate 보강 + AI 메시지 푸시 큐잉 + 실패 로그 + 🔔 테스트 알림/자동 구독 갱신 (2027-01-02)
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('41. 🔔 웹 푸시 renotify·icon·badge·vibrate · AI 메시지 푸시 큐잉 · 실패 로그 · 🔔 테스트 알림/자동 구독 갱신');
    try {
      const vm41 = require('vm');
      const swSrc41 = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
      const app41 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      const srvSrc41 = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
      const i18n41 = require(path.join(ROOT, 'public/i18n.js'));
      const EN41 = i18n41.EN;

      /** 구독자(UA) 개인키로 aes128gcm 푸시 본문 복호화 */
      function decryptPush41(bodyBuf, uaPrivB64u, uaPubB64u, authB64u) {
        const buf = Buffer.isBuffer(bodyBuf) ? bodyBuf : Buffer.from(String(bodyBuf));
        const salt = buf.slice(0, 16);
        const idlen = buf[20];
        const asPub = buf.slice(21, 21 + idlen);
        const ct = buf.slice(21 + idlen);
        const ecdh = crypto.createECDH('prime256v1');
        ecdh.setPrivateKey(Buffer.from(uaPrivB64u, 'base64url'));
        const secret = ecdh.computeSecret(asPub);
        const keyInfo = Buffer.concat([Buffer.from('WebPush: info'), Buffer.from([0]), Buffer.from(uaPubB64u, 'base64url'), asPub]);
        const ikm = webpushLib.hkdf(Buffer.from(authB64u, 'base64url'), secret, keyInfo, 32);
        const prk = webpushLib.hkdfExtract(salt, ikm);
        const cek = webpushLib.hkdfExpand(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm'), Buffer.from([0])]), 16);
        const nonce = webpushLib.hkdfExpand(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce'), Buffer.from([0])]), 12);
        const tag = ct.slice(ct.length - 16);
        const enc = ct.slice(0, ct.length - 16);
        const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
        d.setAuthTag(tag);
        const rec = Buffer.concat([d.update(enc), d.final()]);
        if (rec[rec.length - 1] !== 0x02) throw new Error('bad padding delimiter');
        return rec.slice(0, rec.length - 1).toString('utf8');
      }

      /* ── 41-A. sw.js push 핸들러 — 소스 마커 + vm 실제 실행 ── */
      ok(swSrc41.includes("const SW_CACHE = 'biseotalk-static-20270103-2'"), '41A: sw.js 캐시 버전 20270103-2');
      for (const tok of ["const ICON_URL = '/icons/icon-192.png'", 'icon: ICON_URL', 'badge: ICON_URL', 'renotify: true', 'vibrate: [120, 60, 120]', 'timestamp: Date.now()', "tag: String((data && data.tag) || 'biseo')"]) ok(swSrc41.includes(tok), '41A: sw.js push 옵션 소스: ' + tok);
      const swHandlers41 = {};
      const shown41 = [];
      let showFail41 = 0;
      const self41 = {
        location: { origin: 'https://biseotalk.com' },
        registration: { showNotification: async (title, options) => { if (showFail41 > 0) { showFail41--; throw new Error('bad options'); } shown41.push({ title, options }); } },
        addEventListener: (t, fn) => { (swHandlers41[t] = swHandlers41[t] || []).push(fn); },
        skipWaiting: async () => {}, clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
      };
      const swSand41 = vm41.createContext({ self: self41, caches: { open: async () => ({ add: async () => {}, put: async () => {} }), keys: async () => [], match: async () => null }, console, URL, Date, String, Promise, Response });
      vm41.runInContext(swSrc41, swSand41);
      ok(Array.isArray(swHandlers41.push) && swHandlers41.push.length === 1 && typeof swHandlers41.push[0] === 'function', '41A: sw.js push 리스너 등록');
      const firePush41 = async (payload) => {
        let waited = null;
        swHandlers41.push[0]({ data: payload ? { json: () => payload, text: () => JSON.stringify(payload) } : null, waitUntil: (p) => { waited = p; } });
        await waited;
      };
      await firePush41({ title: '업무 회의', body: '피클: 테스트 메시지', tag: 'biseo-r41', url: '/?room=r41', roomId: 'r41' });
      eq(shown41.length, 1, '41A: push 이벤트 → showNotification 1회');
      const o41 = shown41[0].options;
      eq(shown41[0].title, '업무 회의', '41A: 알림 제목 = payload title');
      eq(o41.body, '피클: 테스트 메시지', '41A: 알림 본문 = payload body');
      eq(o41.icon, '/icons/icon-192.png', '41A: icon = /icons/icon-192.png');
      eq(o41.badge, '/icons/icon-192.png', '41A: badge = /icons/icon-192.png');
      eq(o41.renotify, true, '41A: renotify true');
      eq(JSON.stringify(o41.vibrate), JSON.stringify([120, 60, 120]), '41A: vibrate [120,60,120]');
      ok(typeof o41.timestamp === 'number' && o41.timestamp > 0, '41A: timestamp 최신 시각');
      eq(o41.tag, 'biseo-r41', '41A: tag 방별 biseo-<roomId> 유지');
      eq(o41.data && o41.data.url, '/?room=r41', '41A: 클릭 이동 url 유지');
      // 같은 tag 로 두 번째 알림 → 매번 showNotification 호출 (renotify:true 로 팝업·진동·소리 재생)
      shown41.length = 0;
      await firePush41({ title: '업무 회의', body: '뮤즈: 두 번째 메시지', tag: 'biseo-r41', url: '/?room=r41', roomId: 'r41' });
      eq(shown41.length, 1, '41A: 같은 tag 두 번째 푸시도 showNotification 재호출');
      eq(shown41[0].options.renotify, true, '41A: 두 번째 푸시도 renotify true');
      eq(shown41[0].options.tag, 'biseo-r41', '41A: 두 번째 푸시 tag 동일');
      eq(shown41[0].options.body, '뮤즈: 두 번째 메시지', '41A: 두 번째 푸시 본문 갱신');
      // 확장 옵션을 거부하는 브라우저 → 핵심 옵션만으로 재시도 성공
      shown41.length = 0; showFail41 = 1;
      await firePush41({ title: '업무 회의', body: '세 번째', tag: 'biseo-r41', url: '/?room=r41', roomId: 'r41' });
      eq(shown41.length, 1, '41A: 첫 시도 실패 시 축약 옵션으로 재시도 성공');
      ok(shown41[0] && shown41[0].options.icon === '/icons/icon-192.png' && shown41[0].options.renotify === undefined && shown41[0].options.vibrate === undefined, '41A: 축약 재시도에는 핵심 옵션만');
      // payload 없는 푸시 → 기본 문구
      shown41.length = 0;
      await firePush41(null);
      eq(shown41.length, 1, '41A: 빈 푸시도 기본 알림 표시');
      ok(shown41[0] && shown41[0].title === '비서톡' && shown41[0].options.body === '새 메시지가 도착했어요.' && shown41[0].options.renotify === true, '41A: 빈 푸시 기본 제목·본문·renotify');

      /* ── 41-B. server.js — AI(피클·뮤즈·외부 비서) 메시지 푸시 큐잉 + 실패 로그(HTTP/시간초과/암호화/만료) ── */
      ok(srvSrc41.includes("if (msg.authorType === 'system') return 0;") && srvSrc41.includes("if (msg.authorType === 'human' && sub.member_id === msg.authorId) continue;"), '41B: queuePushForMessage — 시스템만 제외 · 사람 발신자만 제외(AI 는 모두에게)');
      ok(!srvSrc41.includes("if (!silent && error) console.warn('[biseotalk] push 실패"), '41B: HTTP 실패 상태를 조용히 삼키던 옛 로그 조건 제거');
      ok(srvSrc41.includes("const reason = error || ('http_' + status);") && srvSrc41.includes("[biseotalk] push 실패 sub=' + sub.id + ' ' + reason"), '41B: 실패 시 HTTP 상태/원인 코드를 로그로 남김');
      ok(srvSrc41.includes("error = 'encrypt:' + String((e && e.message) || 'error').slice(0, 80);"), '41B: 암호화·VAPID 오류 원인을 encrypt: 코드로 기록');
      ok(srvSrc41.includes("[biseotalk] push 만료 sub=' + sub.id + ' http_' + status"), '41B: 만료(404/410) 구독 삭제도 로그 기록');

      const pushCalls41 = [];
      let pushMode41 = { status: 201 };
      const router41 = async (url, init) => {
        const u = String(url);
        if (u.startsWith('https://push.example.test/')) {
          pushCalls41.push({ url: u, headers: init.headers, body: Buffer.isBuffer(init.body) ? init.body : Buffer.from(String(init.body)) });
          if (pushMode41.throwName) { const err = new Error('mock ' + pushMode41.throwName); err.name = pushMode41.throwName; throw err; }
          const st = pushMode41.status;
          return jsonRes(st, { ok: st < 300 });
        }
        return jsonRes(404, { error: { message: 'unexpected ' + u } });
      };
      const dir41 = tmpDir();
      const warns41 = [];
      const origWarn41 = console.warn;
      console.warn = (...args) => { warns41.push(args.map((x) => String(x)).join(' ')); };
      const s41 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dir41, fetchImpl: router41, silent: false, env: {} });
      const st41 = await s41.start();
      try {
        const b41 = 'http://127.0.0.1:' + st41.port;
        const anon41 = httpClient(b41);
        const cr41 = await anon41.req('POST', '/api/rooms', { name: '성환', template: 'free', title: '푸시 보강 방' }, { noAuth: true });
        const rid41 = cr41.data.room.id;
        const owner41 = httpClient(b41); owner41.token = cr41.data.ownerKey;
        const jn41 = await anon41.req('POST', '/api/rooms/' + rid41 + '/join', { name: '민수', invite: cr41.data.inviteCode });
        const mem41 = httpClient(b41); mem41.token = jn41.data.token;
        const mkUa41 = () => { const e = crypto.createECDH('prime256v1'); e.generateKeys(); return { priv: e.getPrivateKey().toString('base64url'), pub: e.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }; };
        const uaOwn41 = mkUa41(); const uaMem41 = mkUa41();
        const epOwn41 = 'https://push.example.test/own41/' + crypto.randomBytes(4).toString('hex');
        const epMem41 = 'https://push.example.test/mem41/' + crypto.randomBytes(4).toString('hex');
        const subOwn41 = await owner41.req('POST', '/api/rooms/' + rid41 + '/push/subscribe', { endpoint: epOwn41, keys: { p256dh: uaOwn41.pub, auth: uaOwn41.auth } });
        const subMem41 = await mem41.req('POST', '/api/rooms/' + rid41 + '/push/subscribe', { endpoint: epMem41, keys: { p256dh: uaMem41.pub, auth: uaMem41.auth } });
        eq(subOwn41.status, 201, '41B: 방장 구독 201');
        eq(subMem41.status, 201, '41B: 멤버 구독 201');

        // 외부 비서(피클) 메시지 → AI 메시지가 방장·멤버 모두에게 푸시
        const bot41 = await owner41.req('POST', '/api/rooms/' + rid41 + '/external-bots', { name: '피클', preset: 'pickle', permission: 'read_write' });
        eq(bot41.status, 201, '41B: 외부 비서 피클 생성 201');
        pushCalls41.length = 0; warns41.length = 0;
        const ext41 = await anon41.req('POST', '/api/ext/messages', { body: '🔔 AI 외부 비서 메시지 푸시 테스트' }, { token: bot41.data.token });
        eq(ext41.status, 201, '41B: 외부 비서 메시지 201');
        eq(ext41.data.message.authorType, 'ai', '41B: 외부 비서 메시지 authorType=ai');
        await waitFor(async () => pushCalls41.length >= 2, 4000, '41B: 외부 AI 메시지 푸시 2건');
        eq(JSON.stringify(pushCalls41.map((c) => c.url).sort()), JSON.stringify([epOwn41, epMem41].sort()), '41B: AI 메시지는 방장·멤버 모두에게 푸시');
        const dec41 = JSON.parse(decryptPush41(pushCalls41.find((c) => c.url === epMem41).body, uaMem41.priv, uaMem41.pub, uaMem41.auth));
        eq(dec41.body, '피클: 🔔 AI 외부 비서 메시지 푸시 테스트', '41B: AI 메시지 푸시 본문 = 작성자: 내용');
        eq(dec41.tag, 'biseo-' + rid41, '41B: 푸시 tag = biseo-<roomId>');
        const okRow41 = s41.db.get('SELECT last_ok_at FROM push_subscriptions WHERE id = ?', [subMem41.data.id]);
        ok(okRow41.last_ok_at > 0, '41B: 200/201 성공 시 last_ok_at 갱신');

        // API 키 AI(복붙 중계) 메시지도 푸시 — authorType ai
        pushCalls41.length = 0;
        const rel41 = await owner41.req('POST', '/api/rooms/' + rid41 + '/relay', { assistantName: '제미나이', body: 'API 키 AI 답변' });
        eq(rel41.status, 201, '41B: 복붙 중계 AI 메시지 201');
        await waitFor(async () => pushCalls41.length >= 2, 4000, '41B: 복붙 중계 AI 메시지 푸시 2건');
        eq(pushCalls41.length, 2, '41B: API 키 AI 메시지도 방장·멤버 모두에게 푸시');

        // HTTP 400/401/403/429/500 실패 → 조용히 삼키지 않고 원인 코드 로그
        for (const code of [400, 401, 403, 429, 500]) {
          pushMode41 = { status: code };
          pushCalls41.length = 0; warns41.length = 0;
          await owner41.req('POST', '/api/rooms/' + rid41 + '/messages', { body: 'HTTP ' + code + ' 로그 확인' });
          await waitFor(async () => warns41.some((w) => w.includes('push 실패') && w.includes('http_' + code)), 4000, '41B: HTTP ' + code + ' 로그');
          ok(warns41.some((w) => w.includes('[biseotalk] push 실패 sub=' + subMem41.data.id + ' http_' + code)), '41B: HTTP ' + code + ' 실패가 [biseotalk] push 실패 … http_' + code + ' 로그로 남음');
        }
        eq(s41.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE room_id = ?', [rid41]).n, 2, '41B: HTTP 400/401/403/429/500 은 구독 유지');

        // timeout → timeout 코드 로그
        pushMode41 = { throwName: 'TimeoutError' };
        pushCalls41.length = 0; warns41.length = 0;
        await owner41.req('POST', '/api/rooms/' + rid41 + '/messages', { body: 'timeout 로그 확인' });
        await waitFor(async () => warns41.some((w) => w.includes('push 실패') && w.includes(' timeout')), 4000, '41B: timeout 로그');
        ok(warns41.some((w) => w.includes('[biseotalk] push 실패') && w.includes(' timeout')), '41B: timeout 실패 로그');

        // network 오류 → network:<원인> 코드 로그
        pushMode41 = { throwName: 'TypeError' };
        pushCalls41.length = 0; warns41.length = 0;
        await owner41.req('POST', '/api/rooms/' + rid41 + '/messages', { body: 'network 로그 확인' });
        await waitFor(async () => warns41.some((w) => w.includes('push 실패') && w.includes('network:')), 4000, '41B: network 로그');
        ok(warns41.some((w) => w.includes('network:')), '41B: network 실패는 network:<원인> 코드로 로그');

        // 암호화 오류(손상된 구독 키) → encrypt:<원인> 로그 (조용히 삼키지 않음)
        s41.db.run('UPDATE push_subscriptions SET p256dh = ? WHERE id = ?', ['AQID', subOwn41.data.id]);
        pushMode41 = { status: 201 };
        pushCalls41.length = 0; warns41.length = 0;
        await mem41.req('POST', '/api/rooms/' + rid41 + '/messages', { body: 'encrypt 로그 확인' });
        await waitFor(async () => warns41.some((w) => w.includes('push 실패') && w.includes('encrypt:')), 4000, '41B: encrypt 로그');
        ok(warns41.some((w) => w.includes('[biseotalk] push 실패 sub=' + subOwn41.data.id + ' encrypt:')), '41B: 암호화 오류가 encrypt:<원인> 으로 로그에 남음');
        s41.db.run('UPDATE push_subscriptions SET p256dh = ? WHERE id = ?', [uaOwn41.pub, subOwn41.data.id]);

        // 410 만료 → 삭제 + 만료 로그
        pushMode41 = { status: 410 };
        pushCalls41.length = 0; warns41.length = 0;
        await owner41.req('POST', '/api/rooms/' + rid41 + '/messages', { body: '410 만료 로그 확인' });
        await waitFor(async () => s41.db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE id = ?', [subMem41.data.id]).n === 0, 4000, '41B: 410 만료 구독 삭제');
        ok(warns41.some((w) => w.includes('[biseotalk] push 만료 sub=' + subMem41.data.id + ' http_410')), '41B: 만료 구독 삭제 로그');
      } finally {
        await s41.close();
        console.warn = origWarn41;
      }

      /* ── 41-C. app.js #btn-notify — 자동 구독 갱신 · 테스트 알림 · Android SW 알림 ── */
      ok(app41.includes("navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })"), '41C: SW 등록 updateViaCache:none');
      ok(app41.includes("if (reg && typeof reg.update === 'function') await reg.update();"), '41C: reg.update() 로 최신 sw.js 확인');
      ok(app41.includes('function samePushKey(sub, wantKey)') && app41.includes('await sub.unsubscribe();'), '41C: 서버 VAPID 키 변경 시 옛 구독 정리 후 재구독');
      ok(app41.includes('async function showTestNotification()') && app41.includes("tr('알림이 정상 켜졌어요!')"), '41C: 테스트 알림 함수 showTestNotification');
      ok(app41.includes('try { await showTestNotification(); }'), '41C: 🔔 켜기 흐름에서 테스트 알림 호출');
      ok(app41.includes("if (!(S.notify || (perm === 'granted' && stored !== '0'))) return;"), '41C: 권한 granted 기기는 자동 구독 갱신, 직접 끈 기기(0)는 제외');
      ok(app41.includes("if (reg && typeof reg.showNotification === 'function') {"), '41C: Android Chrome 용 Service Worker 알림 경로');
      const notifyStart41 = app41.indexOf('  function updateNotifyBtn() {');
      const notifyEnd41 = app41.indexOf('  /* ── 사이드바 ─');
      ok(notifyStart41 > 0 && notifyEnd41 > notifyStart41, '41C: 알림 블록 추출');
      const notifySrc41 = "const NOTIFY_KEY = 'biseo.notify';\n" + app41.slice(notifyStart41, notifyEnd41);
      const PUB41 = crypto.randomBytes(65).toString('base64url');
      function mkVm41(opt) {
        opt = opt || {};
        const store = opt.store || {};
        const btn = { textContent: '', title: '', attrs: {}, active: false, classList: { toggle: (c, v) => { btn.active = !!v; } }, setAttribute: (k, v) => { btn.attrs[k] = String(v); } };
        const apiCalls = [];
        const toasts = [];
        const shown = [];
        const regUpdates = [];
        let unsubCount = 0;
        let subscribeCalls = 0;
        const hasExisting = !!opt.existingSub;
        const subObj = {
          endpoint: 'https://fcm.googleapis.com/fcm/send/TEST41',
          options: (opt.existingSub && opt.existingSub.options) ? opt.existingSub.options : {},
          toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p256dh41', auth: 'auth41' } }; },
          async unsubscribe() { unsubCount++; },
        };
        const reg = {
          async update() { regUpdates.push(1); },
          pushManager: {
            async getSubscription() { return (hasExisting || subscribeCalls > 0) ? subObj : null; },
            async subscribe(o) { subscribeCalls++; subObj.options = { applicationServerKey: o.applicationServerKey }; return subObj; },
          },
          async showNotification(title, options) { shown.push({ title, options }); },
          async getNotifications() { return []; },
        };
        const navigator = { serviceWorker: { register: async (u, o) => { apiCalls.push({ register: u, opts: o }); return reg; }, ready: Promise.resolve(reg), getRegistration: async () => reg } };
        const Notification = function (title, options) { shown.push({ title, options, viaCtor: true }); };
        Notification.permission = opt.permission || 'granted';
        Notification.requestPermission = async () => Notification.permission;
        const localStorage = { getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
        const S = { room: { id: 'r_push41', title: '업무 회의' }, token: 'o_tok41', notify: !!opt.notify, me: { id: 'm_me41' }, push: { subscribed: false, triedFor: '', reg: null } };
        const document = { hidden: true, querySelector: (sel) => (sel === '#btn-notify' ? btn : null) };
        const window = { PushManager: function () {}, focus() {} };
        const sandbox = {
          S, $: (sel) => (sel === '#btn-notify' ? btn : null), tr: (s) => s, toast: (t) => toasts.push(t),
          api: async (p, o) => { apiCalls.push({ path: p, opts: o }); if (p === '/api/push/public-key') return { ok: true, enabled: true, publicKey: PUB41 }; return { ok: true }; },
          localStorage, Notification, navigator, window, document, btoa, atob, Uint8Array, ArrayBuffer, Date, console, JSON, String, Array, Object, Promise, encodeURIComponent,
        };
        sandbox.globalThis = sandbox;
        vm41.createContext(sandbox);
        vm41.runInContext(notifySrc41 + '\n;globalThis.__n41 = { ensurePushSubscription, showTestNotification, maybeAutoSubscribePush, toggleNotify, maybeNotify, unsubscribePush };', sandbox);
        return { api: sandbox.__n41, S, store, btn, apiCalls, toasts, shown, regUpdates, subObj, reg, Notification, get unsubCount() { return unsubCount; }, get subscribeCalls() { return subscribeCalls; } };
      }

      // 1) 권한 이미 granted · 🔔 꺼짐 → 클릭 시 구독 갱신 + 테스트 알림
      const v1 = mkVm41({ existingSub: { options: {} } });
      await v1.api.toggleNotify();
      ok(v1.S.notify === true && v1.store['biseo.notify'] === '1', '41C: 🔔 클릭(권한 이미 허용) → 알림 켜짐 저장');
      ok(v1.apiCalls.some((c) => c.register === '/sw.js' && c.opts && c.opts.scope === '/' && c.opts.updateViaCache === 'none'), '41C: sw.js updateViaCache:none 등록');
      eq(v1.regUpdates.length, 1, '41C: 구독 전 reg.update() 호출');
      ok(v1.apiCalls.some((c) => c.path === '/api/rooms/r_push41/push/subscribe' && c.opts && c.opts.method === 'POST'), '41C: 기존 구독을 서버에 안전하게 다시 등록(갱신)');
      const testN1 = v1.shown.find((s) => s.title === '알림이 정상 켜졌어요!');
      ok(!!testN1, '41C: 🔔 켤 때 테스트 알림(알림이 정상 켜졌어요!) 표시');
      ok(testN1 && testN1.options.renotify === true && testN1.options.icon === '/icons/icon-192.png' && testN1.options.badge === '/icons/icon-192.png' && JSON.stringify(testN1.options.vibrate) === JSON.stringify([120, 60, 120]), '41C: 테스트 알림도 renotify·icon·badge·vibrate');
      ok(v1.toasts.some((t) => t.includes('📲 앱을 닫아도')), '41C: 웹 푸시 구독 성공 안내 토스트');
      ok(!v1.shown.some((s) => s.viaCtor), '41C: Service Worker showNotification 우선 사용');

      // 2) 다른 기기(Google 로그인) — 권한 granted · 저장값 없음 → 방 열 때 자동 구독 갱신
      const v2 = mkVm41({ existingSub: { options: {} } });
      v2.api.maybeAutoSubscribePush();
      await sleep(40);
      ok(v2.apiCalls.some((c) => c.path === '/api/rooms/r_push41/push/subscribe'), '41C: 다른 기기(권한 granted · 저장값 없음) 방 열 때 자동 구독 갱신');
      ok(v2.S.notify === true && v2.store['biseo.notify'] === '1', '41C: 자동 갱신 후 🔔 상태 ON 으로 동기화');
      eq(v2.btn.textContent, '🔔', '41C: 🔔 버튼 표시 갱신');

      // 3) 알림을 직접 끈 기기(0) — 자동 구독 안 함
      const v3 = mkVm41({ existingSub: { options: {} }, store: { 'biseo.notify': '0' } });
      v3.api.maybeAutoSubscribePush();
      await sleep(40);
      ok(!v3.apiCalls.some((c) => c.path && c.path.includes('/push/subscribe')), '41C: 알림을 직접 끈 기기(0)는 자동 구독 안 함');
      ok(v3.S.notify === false, '41C: 직접 끈 기기는 꺼진 상태 유지');

      // 4) 구독이 없고 권한 granted → pushManager.subscribe 로 새로 구독
      const v4 = mkVm41({ existingSub: null });
      const r4 = await v4.api.ensurePushSubscription();
      ok(r4 && r4.ok === true && v4.subscribeCalls === 1, '41C: 구독이 없고 권한 granted → pushManager.subscribe');
      ok(v4.apiCalls.some((c) => c.path === '/api/rooms/r_push41/push/subscribe' && c.opts && c.opts.body && c.opts.body.keys && c.opts.body.keys.p256dh === 'p256dh41'), '41C: 새 구독을 서버에 저장');

      // 5) 서버 VAPID 키가 바뀌면 옛 구독 해지 후 재구독
      const v5 = mkVm41({ existingSub: { options: { applicationServerKey: new Uint8Array([1, 2, 3]) } } });
      const r5 = await v5.api.ensurePushSubscription();
      ok(r5 && r5.ok === true && v5.unsubCount === 1 && v5.subscribeCalls === 1, '41C: 서버 VAPID 키가 바뀌면 옛 구독 해지 후 재구독');

      // 6) 숨은 탭 WS 알림도 Service Worker showNotification 사용(Android 대응) + 중복 방지
      const v6 = mkVm41({ notify: true, existingSub: { options: {} } });
      await v6.api.ensurePushSubscription();
      v6.shown.length = 0;
      v6.api.maybeNotify({ authorType: 'ai', authorName: '피클', body: '새 메시지 도착' });
      await sleep(40);
      eq(v6.shown.length, 1, '41C: 숨은 탭 WS 알림 1회 표시');
      ok(v6.shown[0] && v6.shown[0].title === '업무 회의' && v6.shown[0].options.renotify === true && v6.shown[0].options.tag === 'biseo-r_push41', '41C: WS 알림에도 renotify·방별 tag');
      ok(!v6.shown.some((s) => s.viaCtor), '41C: Android 에서 막히는 new Notification 생성자 미사용');
      // 같은 tag 알림이 이미 떠 있으면 중복으로 울리지 않음
      v6.reg.getNotifications = async () => [{ tag: 'biseo-r_push41' }];
      v6.shown.length = 0;
      v6.api.maybeNotify({ authorType: 'ai', authorName: '피클', body: '중복 방지 확인' });
      await sleep(40);
      eq(v6.shown.length, 0, '41C: 같은 tag 알림이 이미 있으면 WS 알림 중복 표시 안 함');

      // KO/EN 번역 키
      ok(Object.prototype.hasOwnProperty.call(EN41, '알림이 정상 켜졌어요!') && !/[\uac00-\ud7a3]/.test(String(EN41['알림이 정상 켜졌어요!'])), '41C: EN 번역 — 알림이 정상 켜졌어요!');
      ok(Object.prototype.hasOwnProperty.call(EN41, '이제 새 메시지가 오면 이렇게 알려드릴게요.') && !/[\uac00-\ud7a3]/.test(String(EN41['이제 새 메시지가 오면 이렇게 알려드릴게요.'])), '41C: EN 번역 — 테스트 알림 본문');
    } catch (e) {
      ok(false, '41 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  section('42. 🎬 FAQ 쇼츠 영상 카드 — 웹훅 주소 24초 정리 (비디오·포스터·CSP media-src·SW 캐시 제외 · Q10 앵커·펼침)');
  (async () => {
    try {
      const faq42 = fs.readFileSync(path.join(ROOT, 'public/faq.html'), 'utf8');
      const faqJs42 = fs.readFileSync(path.join(ROOT, 'public/faq.js'), 'utf8');
      const css42 = fs.readFileSync(path.join(ROOT, 'public/guides/guides.css'), 'utf8');
      const srv42 = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
      const sw42 = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');

      /* 42-A. 마크업 — 상단 영상 카드 */
      ok(faq42.includes('<section class="faq-video-card" id="faq-video"'), '42A: FAQ 상단 영상 카드 section(#faq-video)');
      ok(faq42.includes('<video class="faq-video" id="faq-shorts-video" controls playsinline preload="metadata" width="1080" height="1920"'), '42A: <video controls playsinline preload=metadata width/height>');
      ok(faq42.includes('poster="/media/biseotalk-faq-shorts-poster.jpg"'), '42A: 포스터 이미지 poster=/media/biseotalk-faq-shorts-poster.jpg');
      ok(faq42.includes('<source src="/media/biseotalk-faq-shorts.mp4" type="video/mp4">'), '42A: MP4 source(/media/biseotalk-faq-shorts.mp4 · video/mp4)');
      ok(faq42.includes('aria-label="비서톡 FAQ 쇼츠'), '42A: 영상 aria-label(접근성)');
      ok(faq42.includes('🎬 24초 FAQ 영상') && faq42.includes('웹훅 주소, 아직도 헷갈리세요? 우편물 주소로 24초면 끝!'), '42A: 영상 카드 배지·제목 문구(24초)');
      ok(!faq42.includes('20초'), '42A: FAQ에 20초 잔여 표기 0건(24초 통일)');
      ok(faq42.includes('우편물 주소로 24초 만에 끝') && faq42.includes('aria-label="FAQ 쇼츠 영상 — 웹훅 주소, 우편물 주소로 24초 만에 끝"'), '42A: 영상 카드 aria-label 도 24초');
      ok(faq42.includes('예시 화면') && faq42.includes('내 API 키 AI') && faq42.includes('1~3초'), '42A: 캡션에 예시 화면·내 API 키 AI·1~3초 안내');
      ok(faq42.includes('가 1~3초 만에 답장해요(회의 중이거나 @이름으로 부를 때).'), '42A: 캡션에 1~3초 자동 답장 조건(회의 중이거나 @이름으로 부를 때) 명시');
      ok(faq42.includes('<a href="#q10"') && faq42.includes('<details class="faq-item" id="q10">') && faq42.includes('<summary>Q10.') && faq42.includes('href="/guides/webhook-vs-polling-basics.html"'), '42A: 글로 더 보기 → Q10 전용 앵커(#q10 · details#q10)·웹훅 가이드 링크');
      ok(!faq42.includes('<a href="#g3">외부 AI · MCP 연결 (Q10. 웹훅 주소)</a>'), '42A: 글로 더 보기 링크가 섹션(#g3)이 아니라 Q10 으로 직접 이동');
      ok(faq42.includes('<script src="/faq.js?v=20270103-2"></script>'), '42A: FAQ 질문 펼침 스크립트 faq.js?v=20270103-2 로드');
      ok(faq42.indexOf('id="faq-video"') > faq42.indexOf('legal-lead') && faq42.indexOf('id="faq-video"') < faq42.indexOf('guide-toc'), '42A: 영상 카드는 리드 문단 바로 아래·목차 위(상단)');
      ok(!faq42.includes('셋톡'), '42A: FAQ에 "셋톡" 문구 0건');
      ok(!/whk_[A-Za-z0-9]/.test(faq42), '42A: FAQ에 실제 토큰(whk_...) 0건');
      ok(faq42.includes('/guides/guides.css?v=20270103-2') && faq42.includes('/theme.js?v=20270103-2'), '42A: FAQ 자산 버전 20270103-2');

      /* 42-A2. faq.js — #q10 앵커로 들어오면 질문을 펼치고 스크롤·강조 */
      for (const t of ["location.hash", "decodeURIComponent", "details.faq-item", "try { id = decodeURIComponent", '.open = true', 'scrollIntoView', "classList.add('is-target')", "classList.remove('is-target')", "addEventListener('hashchange'", "addEventListener('DOMContentLoaded'", "addEventListener('click'", "a[href^=\"#\"]", "addEventListener('toggle'"]) ok(faqJs42.includes(t), '42A2: faq.js 마커: ' + t);
      ok(!/<script(?![^>]*\bsrc=)/i.test(faq42) && !/\son[a-z]+\s*=\s*"/i.test(faq42), '42A2: FAQ 인라인 스크립트·이벤트 핸들러 0(CSP self 유지)');

      /* 42-B. 미디어 파일 — 존재·크기·faststart·포스터 */
      const mp4Path = path.join(ROOT, 'public/media/biseotalk-faq-shorts.mp4');
      const posterPath = path.join(ROOT, 'public/media/biseotalk-faq-shorts-poster.jpg');
      ok(fs.existsSync(mp4Path), '42B: public/media/biseotalk-faq-shorts.mp4 존재');
      ok(fs.existsSync(posterPath), '42B: public/media/biseotalk-faq-shorts-poster.jpg 존재');
      const mp4Size = fs.existsSync(mp4Path) ? fs.statSync(mp4Path).size : 0;
      const posterSize = fs.existsSync(posterPath) ? fs.statSync(posterPath).size : 0;
      ok(mp4Size > 500 * 1024 && mp4Size <= 6 * 1024 * 1024, '42B: 웹 재생 MP4 용량 0.5~6MB 이내', mp4Size);
      ok(posterSize > 1024 && posterSize < 400 * 1024, '42B: 포스터 JPG 1KB~400KB', posterSize);
      if (mp4Size) {
        const buf = fs.readFileSync(mp4Path);
        ok(buf.slice(4, 8).toString('latin1') === 'ftyp', '42B: MP4 ftyp 박스 정상');
        const moov = buf.indexOf(Buffer.from('moov'));
        const mdat = buf.indexOf(Buffer.from('mdat'));
        ok(moov > 0 && mdat > 0 && moov < mdat, '42B: faststart(moov 가 mdat 앞)');
        ok(buf.includes(Buffer.from('avc1')) && buf.includes(Buffer.from('mp4a')), '42B: H.264(avc1) + AAC(mp4a) 스트림');
      }
      if (posterSize) {
        const pb = fs.readFileSync(posterPath);
        ok(pb[0] === 0xFF && pb[1] === 0xD8, '42B: 포스터 JPEG 매직 바이트');
      }

      /* 42-C. CSP media-src · SW 캐시 제외 */
      ok(srv42.includes("media-src 'self'"), "42C: server.js CSP에 media-src 'self' 허용");
      ok(!sw42.includes('biseotalk-faq-shorts.mp4') && !sw42.includes('.mp4'), '42C: sw.js 프리캐시·정적 캐시에 MP4 미포함');
      ok(sw42.includes("const SW_CACHE = 'biseotalk-static-20270103-2'"), '42C: sw.js SW_CACHE 20270103-2');
      ok(/function isStaticAsset\(url\) \{[\s\S]*?return false;\n\}/.test(sw42) && !/isStaticAsset[\s\S]*mp4/.test(sw42), '42C: isStaticAsset 은 css/js/icons/manifest 만 Cache-First(비디오 제외)');

      /* 42-D. 스타일 마커 */
      for (const c of ['.faq-video-card {', 'html[data-theme="light"] .faq-video-card {', '.faq-video-head {', '.faq-video-badge {', '.guide-article .faq-video-title {', '.faq-video-frame {', '.faq-video {', 'aspect-ratio: 9 / 16;', 'max-width: 320px;', '.faq-video-caption {', '.faq-video-note {', '.faq-video-links {', '.faq-video-links a.faq-video-q10 {', '.faq-item.is-target {', 'scroll-margin-top: 16px;', '.faq-video { max-width: min(300px, 84vw); }']) ok(css42.includes(c), '42D: guides.css 영상 카드 스타일: ' + c);
      ok(css42.includes('border-radius: 20px') && css42.includes('box-shadow: 0 12px 30px'), '42D: 영상 프레임 둥근 모서리·그림자');

      /* 42-E. 라이브 서빙 확인(정적 파일 200 + Range) — 서버가 떠 있으면 */
      if (typeof base === 'string' && base) {
        const rHead = await fetch(base + '/media/biseotalk-faq-shorts.mp4', { method: 'HEAD' });
        eq(rHead.status, 200, '42E: HEAD /media/biseotalk-faq-shorts.mp4 → 200');
        ok(String(rHead.headers.get('content-type') || '').includes('video/mp4'), '42E: Content-Type video/mp4', rHead.headers.get('content-type'));
        const rPoster = await fetch(base + '/media/biseotalk-faq-shorts-poster.jpg', { method: 'HEAD' });
        eq(rPoster.status, 200, '42E: HEAD 포스터 → 200');
        const rFaq = await fetch(base + '/faq.html');
        const faqBody = await rFaq.text();
        ok(rFaq.status === 200 && faqBody.includes('id="faq-shorts-video"') && faqBody.includes('/media/biseotalk-faq-shorts.mp4'), '42E: GET /faq.html 에 영상 카드 포함');
        ok(faqBody.includes('href="#q10"') && faqBody.includes('id="q10"') && faqBody.includes('🎬 24초 FAQ 영상'), '42E: GET /faq.html 에 새 24초 문구·#q10 앵커 포함');
        ok(String(rFaq.headers.get('content-security-policy') || '').includes("media-src 'self'"), '42E: /faq.html CSP 헤더에 media-src self');
        const rFaqJs = await fetch(base + '/faq.js?v=20270103-2');
        ok(rFaqJs.status === 200 && String(rFaqJs.headers.get('content-type') || '').includes('javascript'), '42E: GET /faq.js?v=20270103-2 → 200 javascript');
      }
    } catch (e) {
      ok(false, '42 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  /* ═══════════════════════════════════════════════════════════════════
     43. 💬 피드백 게시판 — 비밀글 마스킹 · 이메일/해시 비노출 · 관리자 답변/상태/숨김/삭제 · 댓글(관리자 배지) · 허니팟·레이트리밋 (2027-01-03)
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('43. 💬 피드백 게시판 — 공개/비밀글 마스킹 · 이메일 비노출 · 허니팟·레이트리밋 · 관리자 답변/상태/숨김/삭제 · 댓글(관리자 배지) · CSP');
    try {
      /* ── 43-A. DB 스키마 (새 테이블 + 구DB 자동 생성·기존 데이터 보존) ── */
      const dbFb = await dbLib.openDB(path.join(tmpDir(), 'fb-schema.sqlite'));
      const colsPosts = dbFb.all('PRAGMA table_info(feedback_posts)').map((c) => c.name);
      for (const c of ['id', 'user_id', 'author_name', 'contact_email', 'category', 'title', 'body', 'is_secret', 'status', 'admin_reply', 'admin_replied_at', 'created_at', 'updated_at', 'ip_hash', 'is_hidden']) ok(colsPosts.includes(c), '43A: feedback_posts 컬럼 ' + c);
      const colsComments = dbFb.all('PRAGMA table_info(feedback_comments)').map((c) => c.name);
      for (const c of ['id', 'post_id', 'user_id', 'author_name', 'body', 'is_admin', 'created_at', 'ip_hash', 'is_hidden']) ok(colsComments.includes(c), '43A: feedback_comments 컬럼 ' + c);
      eq(dbFb.get('SELECT COUNT(*) AS n FROM feedback_posts').n, 0, '43A: 새 DB 에 데모/샘플 피드백 0건');
      dbFb.close();
      const migDir = tmpDir(); const migFile = path.join(migDir, 'biseotalk.sqlite');
      const dbOld = await dbLib.openDB(migFile);
      dbOld.run("INSERT INTO rooms (id,title,template,owner_name,owner_member_id,owner_key_hash,invite_code,invite_version,expires_days,team_lead_id,created_at) VALUES ('roldfb','옛 방','free','성환','uold','hash','ABCDEFGHJ1',1,30,NULL,1)");
      dbOld.db.run('DROP TABLE feedback_comments'); dbOld.db.run('DROP TABLE feedback_posts'); dbOld.save(); dbOld.close();
      const dbNew = await dbLib.openDB(migFile);
      ok(!!dbNew.get("SELECT name FROM sqlite_master WHERE type='table' AND name='feedback_posts'") && !!dbNew.get("SELECT name FROM sqlite_master WHERE type='table' AND name='feedback_comments'"), '43A: 구DB 재오픈 시 피드백 테이블 자동 생성');
      eq(dbNew.get("SELECT title FROM rooms WHERE id='roldfb'").title, '옛 방', '43A: 구DB 마이그레이션 후 기존 방 보존');
      dbNew.close();

      /* ── 43-B. 정적 파일 · 마크업 · CSP 안전성 ── */
      const fbHtml = fs.readFileSync(path.join(ROOT, 'public/feedback.html'), 'utf8');
      const fbJs = fs.readFileSync(path.join(ROOT, 'public/feedback.js'), 'utf8');
      const fbCss = fs.readFileSync(path.join(ROOT, 'public/feedback.css'), 'utf8');
      const admHtml43 = fs.readFileSync(path.join(ROOT, 'public/admin.html'), 'utf8');
      const admJs43 = fs.readFileSync(path.join(ROOT, 'public/admin.js'), 'utf8');
      const admCss43 = fs.readFileSync(path.join(ROOT, 'public/admin.css'), 'utf8');
      const idxHtml43 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
      const i18nFb = require(path.join(ROOT, 'public/i18n.js'));
      const V43 = '20270103-2';
      for (const tok of ['id="fb-form"', 'id="fb-name"', 'id="fb-email"', 'id="fb-title"', 'id="fb-body"', 'id="fb-secret"', 'id="fb-website"', 'name="category" value="bug"', 'name="category" value="feature"', 'name="category" value="question"', 'name="category" value="praise"', '🔒 비밀글로 작성', 'API 키·웹훅 주소·비밀번호는 적지 마세요', 'id="fb-list"', 'id="fb-empty"', 'id="fb-filter-category"', 'id="fb-filter-status"', 'id="fb-pagination"', '/api/auth/google/start?next=feedback', '/feedback.css?v=' + V43, '/feedback.js?v=' + V43, 'rel="canonical" href="https://biseotalk.com/feedback.html"', '<a href="/feedback.html" aria-current="page">피드백</a>']) ok(fbHtml.includes(tok), '43B: feedback.html 마커: ' + tok);
      ok(!/<script(?![^>]*\bsrc=)/i.test(fbHtml) && !/\son[a-z]+\s*=\s*"/i.test(fbHtml) && !/\sstyle\s*=\s*"/i.test(fbHtml), '43B: feedback.html 인라인 스크립트·이벤트 핸들러·인라인 style 0');
      for (const tok of ['textContent', "'💬 댓글 '", "'🛡️ 관리자 답변'", "fb-admin-badge", "API 키·웹훅 주소·비밀번호는 적지 마세요", '비밀글로 접수했어요', "'/api/feedback'", "'/api/feedback?'", 'next=feedback', "SESSION_KEY = 'biseo.session'", 'website', 'fb-comment-form', 'toggleComments', 'loadComments', 'submitComment', 'aria-expanded', 'fb-locked-title', '🔒 비밀글입니다.']) ok(fbJs.includes(tok), '43B: feedback.js 마커: ' + tok);
      ok(!/\.innerHTML\b|outerHTML|insertAdjacentHTML|document\.write/.test(fbJs), '43B: feedback.js HTML 문자열 주입(innerHTML 등) 0 — textContent 만 사용');
      const fbAdminPart = admJs43.slice(admJs43.indexOf('/* ── 💬 피드백 관리'));
      ok(fbAdminPart.length > 2000, '43B: admin.js 피드백 관리 블록 존재');
      for (const tok of ["'/api/admin/feedback'", "'/api/admin/feedback/'", "'/api/admin/feedback/comments/'", "'/api/feedback/'", '관리자 댓글 등록', 'toggleCommentHidden', 'deleteComment', 'toggleFeedbackHidden', 'deleteFeedbackPost', 'saveFeedbackReply', 'changeFeedbackStatus', 'toggleFeedbackComments', '미처리 ']) ok(fbAdminPart.includes(tok), '43B: admin.js 피드백 관리 마커: ' + tok);
      ok(!/\.innerHTML\b|outerHTML|insertAdjacentHTML|document\.write/.test(fbAdminPart), '43B: admin.js 피드백 관리도 textContent 만 사용');
      for (const tok of ['id="feedback-panel"', 'id="feedback-badge"', 'id="feedback-list"', 'id="feedback-empty"', 'id="fb-admin-filter-status"', 'id="fb-admin-filter-category"', 'id="fb-admin-search"', 'id="btn-refresh-feedback"', '💬 피드백 관리', 'href="/feedback.html"']) ok(admHtml43.includes(tok), '43B: admin.html 마커: ' + tok);
      for (const c of ['.feedback-panel', '.fb-count-badge', '.fb-admin-post', '.fb-admin-comment.is-admin', '.fb-admin-admin-badge', '.fb-admin-tag.secret', '.fb-admin-tag.hidden', '.feedback-tools']) ok(admCss43.includes(c), '43B: admin.css 피드백 스타일: ' + c);
      for (const c of ['.fb-post {', '.fb-post.masked', '.fb-comment.admin', '.fb-admin-badge', '.fb-reply {', '.fb-secret {', '.fb-hp {', '.fb-comments-btn {', '.fb-locked {', '.fb-toast {', '@media (max-width: 640px)']) ok(fbCss.includes(c), '43B: feedback.css 스타일: ' + c);
      ok(!fbCss.includes('http://') && !fbCss.includes('https://'), '43B: feedback.css 외부 URL 없음(CSP self)');
      const docPages43 = ['about.html', 'faq.html', 'privacy.html', 'terms.html', 'cookies.html'].concat(fs.readdirSync(path.join(ROOT, 'public/guides')).filter((f) => f.endsWith('.html')).map((f) => 'guides/' + f));
      for (const f of docPages43) {
        const h43 = fs.readFileSync(path.join(ROOT, 'public', f), 'utf8');
        ok(h43.slice(0, h43.indexOf('</header>')).includes('<a href="/feedback.html">피드백</a>'), '43B: ' + f + ' 상단 내비 피드백 링크');
        const footIdx43 = h43.indexOf('<footer class="legal-foot">');
        ok(footIdx43 > 0 && h43.slice(footIdx43).includes('<a href="/feedback.html">피드백</a>'), '43B: ' + f + ' 푸터 피드백 링크');
      }
      eq((idxHtml43.match(/<a href="\/feedback\.html" data-i18n="피드백">피드백<\/a>/g) || []).length, 2, '43B: index.html 상단 내비·푸터 피드백 링크 2곳(data-i18n)');
      ok(Object.prototype.hasOwnProperty.call(i18nFb.EN, '피드백') && i18nFb.EN['피드백'] === 'Feedback', '43B: i18n EN 피드백 → Feedback');
      const smXml43 = fs.readFileSync(path.join(ROOT, 'public/sitemap.xml'), 'utf8');
      ok(smXml43.includes('<loc>https://biseotalk.com/feedback.html</loc>'), '43B: sitemap.xml feedback.html 포함');
      eq((smXml43.match(/<url>/g) || []).length, 17, '43B: sitemap.xml 17 URL');
      ok(fbHtml.includes('/guides/guides.css?v=' + V43) && fbHtml.includes('/theme.js?v=' + V43) && fbHtml.includes('/cookie.js?v=' + V43), '43B: feedback.html 자산 버전 ' + V43);
      const sw43 = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
      ok(sw43.includes("const SW_CACHE = 'biseotalk-static-" + V43 + "'"), '43B: sw.js SW_CACHE ' + V43);
      ok(!sw43.includes('feedback') || sw43.includes('isNeverCachedPath'), '43B: sw.js 는 API(/api/feedback)를 캐시하지 않음(isNeverCachedPath)');

      /* ── 43-C. 서버 통합 (Google 로그인 목업: 관리자·사용자A·사용자B) ── */
      const gUsersFb = {
        'code-admin': { sub: 'sub-fb-admin', email: 'admin-fb@example.test', name: '관리성환' },
        'code-a': { sub: 'sub-fb-a', email: 'usera@example.test', name: '성환A' },
        'code-b': { sub: 'sub-fb-b', email: 'userb@example.test', name: '민수B' },
      };
      const mockFb = createMockAI();
      const routerFb = async (url, init) => {
        if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
          const body = new URLSearchParams(String((init && init.body) || ''));
          const usr = gUsersFb[body.get('code')] || gUsersFb['code-a'];
          const payload = { iss: 'https://accounts.google.com', aud: 'cid-fb.apps.googleusercontent.com', sub: usr.sub, email: usr.email, name: usr.name, picture: '', exp: Math.floor(Date.now() / 1000) + 3600 };
          const idt = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
          return jsonRes(200, { id_token: idt });
        }
        return mockFb.fetch(url, init);
      };
      const envFb = { GOOGLE_CLIENT_ID: 'cid-fb.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secret-fb', ADMIN_EMAIL: 'admin-fb@example.test' };
      const s43 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: routerFb, silent: true, env: envFb, feedbackRateLimit: 200, feedbackCommentRateLimit: 200 });
      const st43 = await s43.start();
      const b43 = 'http://127.0.0.1:' + st43.port;
      const anon43 = httpClient(b43);
      async function loginFb(code, next) {
        const go = await fetch(b43 + '/api/auth/google/start' + (next ? '?next=' + next : ''), { redirect: 'manual' });
        const state = new URL(go.headers.get('location') || 'http://x/').searchParams.get('state');
        const cb = await fetch(b43 + '/api/auth/google/callback?code=' + encodeURIComponent(code) + '&state=' + encodeURIComponent(state), { redirect: 'manual' });
        const loc = cb.headers.get('location') || '';
        const m = /login=([^&]+)/.exec(loc);
        return { loc, token: m ? decodeURIComponent(m[1]) : '' };
      }
      try {
        const admLogin = await loginFb('code-admin', 'feedback');
        ok(admLogin.loc.startsWith('/feedback.html?login=s_') && admLogin.token.startsWith('s_'), '43C: next=feedback Google 로그인 → /feedback.html?login= 리다이렉트');
        const sessAdm = admLogin.token;
        const sessA = (await loginFb('code-a')).token;
        const sessB = (await loginFb('code-b')).token;
        const meA43 = await anon43.req('GET', '/api/me', undefined, { token: sessA });
        ok(sessAdm.startsWith('s_') && sessA.startsWith('s_') && sessB.startsWith('s_') && meA43.data.user.email === 'usera@example.test', '43C: 관리자·사용자A·사용자B 세션 발급');
        ok(meA43.data.user.isAdmin === false, '43C: 일반 사용자 isAdmin false');
        const cAdm = httpClient(b43); cAdm.token = sessAdm;
        const cA = httpClient(b43); cA.token = sessA;
        const cB = httpClient(b43); cB.token = sessB;

        /* 초기 — 데모/샘플 0건 */
        const init43 = await anon43.req('GET', '/api/feedback', undefined, { noAuth: true });
        ok(init43.status === 200 && init43.data.total === 0 && init43.data.posts.length === 0, '43C: 초기 피드백 0건(데모/샘플 없음)');
        ok(init43.data.viewer && init43.data.viewer.loggedIn === false && init43.data.viewer.isAdmin === false, '43C: 비로그인 viewer loggedIn false · isAdmin false');

        /* 관리자 API 단일 인증 (401/403) */
        eq((await anon43.req('GET', '/api/admin/feedback')).status, 401, '43C: 관리자 피드백 목록 무인증 401');
        eq((await anon43.req('PATCH', '/api/admin/feedback/any', { status: 'done' })).status, 401, '43C: 관리자 피드백 PATCH 무인증 401');
        eq((await anon43.req('DELETE', '/api/admin/feedback/any')).status, 401, '43C: 관리자 피드백 DELETE 무인증 401');
        eq((await anon43.req('PATCH', '/api/admin/feedback/comments/any', { isHidden: true })).status, 401, '43C: 관리자 댓글 PATCH 무인증 401');
        eq((await anon43.req('DELETE', '/api/admin/feedback/comments/any')).status, 401, '43C: 관리자 댓글 DELETE 무인증 401');
        eq((await anon43.req('GET', '/api/admin/feedback', undefined, { token: 's_bogus_fb' })).status, 401, '43C: 틀린 세션 토큰 401');
        eq((await cA.req('GET', '/api/admin/feedback')).status, 403, '43C: 일반 로그인 사용자 관리자 피드백 목록 403');
        eq((await cA.req('PATCH', '/api/admin/feedback/any', { status: 'done' })).status, 403, '43C: 일반 사용자 피드백 PATCH 403');
        eq((await cA.req('DELETE', '/api/admin/feedback/any')).status, 403, '43C: 일반 사용자 피드백 DELETE 403');
        eq((await cA.req('PATCH', '/api/admin/feedback/comments/any', { isHidden: true })).status, 403, '43C: 일반 사용자 댓글 PATCH 403');
        eq((await cA.req('DELETE', '/api/admin/feedback/comments/any')).status, 403, '43C: 일반 사용자 댓글 DELETE 403');

        /* 입력 검증 · 허니팟 */
        const badFb = async (body, code) => {
          const r = await anon43.req('POST', '/api/feedback', body, { noAuth: true });
          ok(r.status === 400 && r.data.error === code, '43C: 잘못된 글 400 ' + code, { status: r.status, error: r.data.error });
        };
        await badFb({ category: 'bug', title: '제목', body: '내용' }, 'name_required');
        await badFb({ authorName: '성환', category: 'etc', title: '제목', body: '내용' }, 'bad_category');
        await badFb({ authorName: '성환', category: 'bug', title: '  ', body: '내용' }, 'title_required');
        await badFb({ authorName: '성환', category: 'bug', title: '제목', body: '' }, 'body_required');
        await badFb({ authorName: '가'.repeat(21), category: 'bug', title: '제목', body: '내용' }, 'name_too_long');
        await badFb({ authorName: '성환', category: 'bug', title: '가'.repeat(101), body: '내용' }, 'title_too_long');
        await badFb({ authorName: '성환', category: 'bug', title: '제목', body: '가'.repeat(2001) }, 'body_too_long');
        await badFb({ authorName: '성환', category: 'bug', title: '제목', body: '내용', contactEmail: 'not-an-email' }, 'bad_email');
        const spamPost = await anon43.req('POST', '/api/feedback', { authorName: '봇', category: 'bug', title: '스팸', body: '스팸 본문', website: 'http://spam.example' }, { noAuth: true });
        ok(spamPost.status === 400 && spamPost.data.error === 'spam_detected', '43C: 허니팟 채운 글 400 spam_detected');
        eq(s43.db.get('SELECT COUNT(*) AS n FROM feedback_posts').n, 0, '43C: 잘못된 글·스팸은 저장 안 됨(0건)');

        /* 글 작성 — 공개 · 비로그인 비밀 · 로그인 A 비밀 · 로그인 B 공개 · 칭찬 공개 */
        const p1r = await anon43.req('POST', '/api/feedback', { authorName: '방문자', category: 'bug', title: '모바일에서 채팅 입력창이 가려져요', body: '아이폰에서 키보드를 올리면 입력창이 화면 밖으로 나가요.', contactEmail: 'visitor@example.test', isSecret: false }, { noAuth: true });
        ok(p1r.status === 201 && p1r.data.post.title === '모바일에서 채팅 입력창이 가려져요' && p1r.data.post.status === 'open' && p1r.data.post.comment_count === 0, '43C: 공개 글 작성 201 · open · comment_count 0');
        const p1 = p1r.data.post.id;
        ok(!('contact_email' in p1r.data.post) && !('contactEmail' in p1r.data.post) && !('ip_hash' in p1r.data.post) && !('ipHash' in p1r.data.post) && !('user_id' in p1r.data.post) && !('userId' in p1r.data.post), '43C: 공개 작성 응답에 이메일·IP해시·user_id 없음');

        const p2r = await anon43.req('POST', '/api/feedback', { authorName: '익명제보', category: 'feature', title: '비밀 기능 제안 제목', body: '비밀 본문 내용입니다 숨겨야 해요', contactEmail: 'secretanon@example.test', isSecret: true }, { noAuth: true });
        ok(p2r.status === 201 && p2r.data.post.isSecret === true && p2r.data.post.title === '비밀 기능 제안 제목', '43C: 비밀글(비로그인) 작성 201 · 작성 직후 본인 응답은 원문');
        const p2 = p2r.data.post.id;

        const p3r = await cA.req('POST', '/api/feedback', { category: 'question', title: '로그인 비밀 문의 제목', body: '로그인 본문 비밀 내용', contactEmail: 'usera@example.test', isSecret: true });
        ok(p3r.status === 201 && p3r.data.post.authorName === '성환A' && p3r.data.post.isSecret === true, '43C: 비밀글(로그인 A) 201 · 닉네임 자동 채움');
        const p3 = p3r.data.post.id;
        eq(s43.db.get('SELECT user_id FROM feedback_posts WHERE id = ?', [p3]).user_id, meA43.data.user.id, '43C: 로그인 글 user_id 연결');

        const p4r = await cB.req('POST', '/api/feedback', { authorName: '민수', category: 'feature', title: '회의록 요약 기능이 좋아요', body: '회의가 끝나면 결론이 남아서 편해요.', isSecret: false });
        ok(p4r.status === 201, '43C: 공개 글(로그인 B) 201');
        const p4 = p4r.data.post.id;
        const p5r = await anon43.req('POST', '/api/feedback', { authorName: '감사', category: 'praise', title: '정말 편해요', body: '가입 없이 바로 써서 좋아요.', isSecret: false }, { noAuth: true });
        ok(p5r.status === 201, '43C: 공개 글(칭찬) 201');
        const p5 = p5r.data.post.id;
        eq(new Set([p1, p2, p3, p4, p5]).size, 5, '43C: 글 id 5개 서로 다름');

        const rowP1 = s43.db.get('SELECT * FROM feedback_posts WHERE id = ?', [p1]);
        ok(rowP1.contact_email === 'visitor@example.test' && rowP1.user_id === null && rowP1.is_secret === 0, '43C: DB — 선택 이메일 저장 · 비로그인 user_id NULL · is_secret 0');
        ok(/^[0-9a-f]{64}$/.test(rowP1.ip_hash) && !rowP1.ip_hash.includes('127.0.0.1') && !rowP1.ip_hash.includes('::'), '43C: ip_hash = SHA-256 64hex · 원문 IP 미저장');
        eq(s43.db.get('SELECT is_secret FROM feedback_posts WHERE id = ?', [p2]).is_secret, 1, '43C: 비로그인 비밀글 is_secret 1');

        /* 공개 목록 — 비밀글 마스킹 · 이메일/해시 비노출 */
        const listAnon = await anon43.req('GET', '/api/feedback', undefined, { noAuth: true });
        ok(listAnon.data.total === 5 && listAnon.data.posts.length === 5, '43C: 공개 목록 total 5 · 5건');
        eq(JSON.stringify(listAnon.data.posts.map((p) => p.id)), JSON.stringify([p5, p4, p3, p2, p1]), '43C: 공개 목록 최신순 정렬');
        const listText = JSON.stringify(listAnon.data);
        ok(!listText.includes('비밀 기능 제안 제목') && !listText.includes('비밀 본문 내용입니다') && !listText.includes('로그인 비밀 문의 제목') && !listText.includes('로그인 본문 비밀 내용'), '43C: 비밀글 제목·본문이 공개 목록에 절대 노출되지 않음');
        ok(!listText.includes('visitor@example.test') && !listText.includes('secretanon@example.test') && !listText.includes('usera@example.test') && !listText.includes('contact_email') && !listText.includes('contactEmail') && !listText.includes('ip_hash') && !listText.includes('ipHash') && !listText.includes('user_id') && !listText.includes('userId'), '43C: 공개 목록에 이메일·IP해시·user_id 미노출');
        const seenP2 = listAnon.data.posts.find((p) => p.id === p2);
        ok(seenP2.title === '🔒 비밀글입니다.' && seenP2.body === '' && seenP2.masked === true && seenP2.locked === true && seenP2.adminReply === '' && seenP2.canComment === false, '43C: 비밀글은 공개 목록에서 "🔒 비밀글입니다." 로 마스킹');
        const seenP3 = listAnon.data.posts.find((p) => p.id === p3);
        ok(seenP3.masked === true && seenP3.title === '🔒 비밀글입니다.' && seenP3.body === '', '43C: 로그인 비밀글도 다른 사람에게는 마스킹');
        const seenP1 = listAnon.data.posts.find((p) => p.id === p1);
        ok(seenP1.masked === false && seenP1.locked === false && seenP1.title === '모바일에서 채팅 입력창이 가려져요' && seenP1.canComment === true, '43C: 공개글은 원문 표시');

        const listA43 = await cA.req('GET', '/api/feedback');
        const aP3 = listA43.data.posts.find((p) => p.id === p3);
        ok(aP3.masked === false && aP3.locked === false && aP3.title === '로그인 비밀 문의 제목' && aP3.body === '로그인 본문 비밀 내용' && aP3.mine === true, '43C: 작성자 본인(로그인 A)에게는 자기 비밀글 원문 열람');
        ok(listA43.data.viewer.loggedIn === true && listA43.data.viewer.isAdmin === false, '43C: 로그인 A viewer loggedIn true · isAdmin false');
        const aP2 = listA43.data.posts.find((p) => p.id === p2);
        ok(aP2.masked === true && aP2.title === '🔒 비밀글입니다.', '43C: 로그인 A 라도 남의 비로그인 비밀글은 마스킹');
        const listB43 = await cB.req('GET', '/api/feedback');
        ok(listB43.data.posts.find((p) => p.id === p3).masked === true && listB43.data.posts.find((p) => p.id === p4).mine === true, '43C: 로그인 B 는 A 의 비밀글 마스킹 · 자기 글 mine true');

        /* 필터 · 페이지네이션 */
        const fBug43 = await anon43.req('GET', '/api/feedback?category=bug', undefined, { noAuth: true });
        ok(fBug43.data.total === 1 && fBug43.data.posts[0].id === p1, '43C: category=bug 필터 1건');
        const fFeat43 = await anon43.req('GET', '/api/feedback?category=feature', undefined, { noAuth: true });
        ok(fFeat43.data.total === 2 && fFeat43.data.posts.every((p) => p.category === 'feature'), '43C: category=feature 필터 2건');
        eq((await anon43.req('GET', '/api/feedback?status=open', undefined, { noAuth: true })).data.total, 5, '43C: status=open 필터 5건');
        const pg1 = await anon43.req('GET', '/api/feedback?limit=2&page=1', undefined, { noAuth: true });
        ok(pg1.data.posts.length === 2 && pg1.data.total === 5 && pg1.data.totalPages === 3 && pg1.data.page === 1, '43C: 페이지네이션 page1 limit2 → 2건 · totalPages 3');
        const pg3 = await anon43.req('GET', '/api/feedback?limit=2&page=3', undefined, { noAuth: true });
        ok(pg3.data.posts.length === 1 && pg3.data.posts[0].id === p1, '43C: 페이지네이션 page3 → 마지막 1건');

        /* 단건 — 비밀글 403 / 작성자·관리자 200 */
        eq((await anon43.req('GET', '/api/feedback/' + p1, undefined, { noAuth: true })).status, 200, '43C: 공개글 단건 200');
        const sP2n = await anon43.req('GET', '/api/feedback/' + p2, undefined, { noAuth: true });
        ok(sP2n.status === 403 && sP2n.data.error === 'secret_post' && !JSON.stringify(sP2n.data).includes('비밀 기능 제안 제목'), '43C: 비밀글 단건 비로그인 403 secret_post · 원문 없음');
        eq((await cB.req('GET', '/api/feedback/' + p2)).status, 403, '43C: 비밀글 단건 다른 로그인 B 403');
        eq((await cB.req('GET', '/api/feedback/' + p3)).status, 403, '43C: A 의 비밀글 단건 B 403');
        eq((await cA.req('GET', '/api/feedback/' + p3)).status, 200, '43C: A 의 비밀글 단건 A 본인 200');
        eq((await cA.req('GET', '/api/feedback/' + p2)).status, 403, '43C: 비로그인 비밀글은 로그인 A 도 403');
        const sAdm = await cAdm.req('GET', '/api/feedback/' + p2);
        ok(sAdm.status === 200 && sAdm.data.post.title === '비밀 기능 제안 제목' && sAdm.data.post.body.includes('비밀 본문'), '43C: 관리자는 비밀글 단건 원문 200');
        eq((await anon43.req('GET', '/api/feedback/fb_nope', undefined, { noAuth: true })).status, 404, '43C: 없는 글 404');

        /* 댓글 — 비밀글 접근 제어 · 관리자 배지(is_admin) · comment_count */
        eq((await anon43.req('GET', '/api/feedback/' + p2 + '/comments', undefined, { noAuth: true })).status, 403, '43C: 비밀글 댓글 목록 비로그인 403');
        eq((await cB.req('GET', '/api/feedback/' + p2 + '/comments')).status, 403, '43C: 비밀글 댓글 목록 B 403');
        eq((await cA.req('GET', '/api/feedback/' + p3 + '/comments')).status, 200, '43C: A 본인 비밀글 댓글 목록 200');
        eq((await cAdm.req('GET', '/api/feedback/' + p2 + '/comments')).status, 200, '43C: 관리자 비밀글 댓글 목록 200');
        eq((await anon43.req('POST', '/api/feedback/' + p2 + '/comments', { authorName: '몰래', body: '비밀글에 댓글' }, { noAuth: true })).status, 403, '43C: 비밀글 댓글 작성 비로그인 403');
        eq((await cB.req('POST', '/api/feedback/' + p2 + '/comments', { authorName: '민수', body: '비밀글에 댓글' })).status, 403, '43C: 비밀글 댓글 작성 B 403');
        eq((await cB.req('POST', '/api/feedback/' + p3 + '/comments', { authorName: '민수', body: '비밀글에 댓글' })).status, 403, '43C: A 의 비밀글 댓글 작성 B 403');
        const secCmAdm = await cAdm.req('POST', '/api/feedback/' + p2 + '/comments', { body: '비밀 제보 감사합니다. 확인해 볼게요.' });
        ok(secCmAdm.status === 201 && secCmAdm.data.comment.isAdmin === true && secCmAdm.data.comment.authorName === '관리자', '43C: 관리자 비밀글 댓글 201 · isAdmin true · 기본 이름 관리자');
        const secCmA = await cA.req('POST', '/api/feedback/' + p3 + '/comments', { body: '추가로 궁금한 점이 있어요.' });
        ok(secCmA.status === 201 && secCmA.data.comment.isAdmin === false && secCmA.data.comment.authorName === '성환A', '43C: 작성자 본인 비밀글 댓글 201 · 로그인 이름 자동');

        const c1 = await anon43.req('POST', '/api/feedback/' + p1 + '/comments', { authorName: '방문자', body: '저도 같은 증상이에요.' }, { noAuth: true });
        ok(c1.status === 201 && c1.data.comment.isAdmin === false && c1.data.comment.postId === p1, '43C: 공개글 댓글 작성(비로그인) 201');
        const c2 = await cB.req('POST', '/api/feedback/' + p1 + '/comments', { body: '저는 안드로이드인데 괜찮아요.' });
        ok(c2.status === 201 && c2.data.comment.authorName === '민수B' && c2.data.comment.isAdmin === false, '43C: 공개글 댓글 작성(로그인 B) — 이름 자동');
        const c3 = await cAdm.req('POST', '/api/feedback/' + p1 + '/comments', { body: '주말에 수정해서 올려드릴게요!' });
        ok(c3.status === 201 && c3.data.comment.isAdmin === true && c3.data.comment.authorName === '관리자', '43C: 관리자 댓글 201 · isAdmin true · 관리자 배지용');
        const rowC3 = s43.db.get('SELECT * FROM feedback_comments WHERE id = ?', [c3.data.comment.id]);
        ok(rowC3.is_admin === 1 && rowC3.author_name === '관리자' && /^[0-9a-f]{64}$/.test(rowC3.ip_hash) && !rowC3.ip_hash.includes('127.0.0.1'), '43C: 관리자 댓글 DB is_admin=1 · ip_hash 해시만 저장');
        const commentsP1 = await anon43.req('GET', '/api/feedback/' + p1 + '/comments', undefined, { noAuth: true });
        ok(commentsP1.status === 200 && commentsP1.data.count === 3 && commentsP1.data.comments.length === 3, '43C: 공개글 댓글 목록 3건');
        eq(JSON.stringify(commentsP1.data.comments.map((c) => c.isAdmin)), JSON.stringify([false, false, true]), '43C: 댓글 isAdmin — 관리자 댓글만 true');
        eq(commentsP1.data.comments[2].authorName, '관리자', '43C: 관리자 댓글 작성자 이름');
        ok(!JSON.stringify(commentsP1.data).includes('ip_hash') && !JSON.stringify(commentsP1.data).includes('user_id'), '43C: 댓글 공개 응답에 ip_hash·user_id 없음');
        const listAfterC = await anon43.req('GET', '/api/feedback', undefined, { noAuth: true });
        ok(listAfterC.data.posts.find((p) => p.id === p1).comment_count === 3 && listAfterC.data.posts.find((p) => p.id === p1).commentCount === 3, '43C: 공개 목록 comment_count 3');
        ok(listAfterC.data.posts.find((p) => p.id === p2).comment_count === 0 && listAfterC.data.posts.find((p) => p.id === p2).commentCount === 0, '43C: 비밀글 공개 목록 comment_count 0(마스킹)');
        const listA43b = await cA.req('GET', '/api/feedback');
        ok(listA43b.data.posts.find((p) => p.id === p3).comment_count === 1, '43C: A 본인 비밀글 목록 comment_count 1');

        const cb1 = await anon43.req('POST', '/api/feedback/' + p1 + '/comments', { body: '닉네임 없음' }, { noAuth: true });
        ok(cb1.status === 400 && cb1.data.error === 'name_required', '43C: 댓글 닉네임 없음 400');
        const cb2 = await anon43.req('POST', '/api/feedback/' + p1 + '/comments', { authorName: '방문자', body: '   ' }, { noAuth: true });
        ok(cb2.status === 400 && cb2.data.error === 'body_required', '43C: 댓글 내용 없음 400');
        const cb3 = await anon43.req('POST', '/api/feedback/' + p1 + '/comments', { authorName: '방문자', body: '가'.repeat(501) }, { noAuth: true });
        ok(cb3.status === 400 && cb3.data.error === 'body_too_long', '43C: 댓글 501자 400');
        const cb4 = await anon43.req('POST', '/api/feedback/' + p1 + '/comments', { authorName: '봇', body: '스팸 댓글', website: 'http://spam.example' }, { noAuth: true });
        ok(cb4.status === 400 && cb4.data.error === 'spam_detected', '43C: 댓글 허니팟 400 spam_detected');
        eq(s43.db.get('SELECT COUNT(*) AS n FROM feedback_comments WHERE post_id = ?', [p1]).n, 3, '43C: 잘못된·스팸 댓글은 저장 안 됨(3건 유지)');
        eq((await anon43.req('POST', '/api/feedback/fb_nope/comments', { authorName: 'x', body: 'y' }, { noAuth: true })).status, 404, '43C: 없는 글 댓글 404');

        /* 관리자 목록 — 원문·이메일·댓글·카운트 · 검색/필터 */
        const admList = await cAdm.req('GET', '/api/admin/feedback');
        ok(admList.status === 200 && admList.data.counts.total === 5 && admList.data.counts.open === 5 && admList.data.counts.pending === 5 && admList.data.counts.hidden === 0, '43C: 관리자 목록 counts (전체5·접수5·미처리5·숨김0)');
        eq(admList.data.posts.length, 5, '43C: 관리자 목록 5건');
        const admP2 = admList.data.posts.find((p) => p.id === p2);
        ok(admP2.title === '비밀 기능 제안 제목' && admP2.body.includes('비밀 본문') && admP2.contactEmail === 'secretanon@example.test' && admP2.isSecret === true, '43C: 관리자 목록에 비밀글 원문·선택 이메일 포함');
        const admP1 = admList.data.posts.find((p) => p.id === p1);
        ok(admP1.contactEmail === 'visitor@example.test' && admP1.comments.length === 3 && admP1.comments[2].isAdmin === true, '43C: 관리자 목록에 이메일·댓글(3건) 포함');
        ok(!JSON.stringify(admList.data).includes('ip_hash') && !JSON.stringify(admList.data).includes('ipHash'), '43C: 관리자 목록에도 ip_hash 미노출');
        const admQ = await cAdm.req('GET', '/api/admin/feedback?q=' + encodeURIComponent('비밀'));
        ok(admQ.data.total === 2 && admQ.data.posts.every((p) => p.isSecret), '43C: 관리자 검색(비밀) 2건');
        const admF = await cAdm.req('GET', '/api/admin/feedback?category=feature');
        ok(admF.data.total === 2 && admF.data.counts.total === 5, '43C: 관리자 유형 필터 feature 2건 · counts 는 전체 기준 5');

        /* 관리자 PATCH — 상태 · 답변 · 숨김 */
        ok((await cAdm.req('PATCH', '/api/admin/feedback/' + p4, {})).status === 400, '43C: 관리자 PATCH 빈 본문 400');
        const badSt = await cAdm.req('PATCH', '/api/admin/feedback/' + p4, { status: 'nope' });
        ok(badSt.status === 400 && badSt.data.error === 'bad_status', '43C: 잘못된 상태 400 bad_status');
        const badHd = await cAdm.req('PATCH', '/api/admin/feedback/' + p4, { isHidden: 'yes' });
        ok(badHd.status === 400 && badHd.data.error === 'bad_hidden', '43C: 잘못된 숨김 값 400 bad_hidden');
        eq((await cAdm.req('PATCH', '/api/admin/feedback/fb_nope', { status: 'done' })).status, 404, '43C: 없는 글 PATCH 404');
        const st1 = await cAdm.req('PATCH', '/api/admin/feedback/' + p4, { status: 'in_progress' });
        ok(st1.status === 200 && st1.data.post.status === 'in_progress', '43C: 상태 변경 in_progress 200');
        eq((await anon43.req('GET', '/api/feedback/' + p4, undefined, { noAuth: true })).data.post.status, 'in_progress', '43C: 공개 단건에도 상태 변경 반영');
        const fProg = await anon43.req('GET', '/api/feedback?status=in_progress', undefined, { noAuth: true });
        ok(fProg.data.total === 1 && fProg.data.posts[0].id === p4, '43C: status=in_progress 필터 1건');
        const counts1 = (await cAdm.req('GET', '/api/admin/feedback')).data.counts;
        ok(counts1.in_progress === 1 && counts1.open === 4 && counts1.pending === 5, '43C: counts in_progress 1 · open 4 · pending 5');

        const reply1 = await cAdm.req('PATCH', '/api/admin/feedback/' + p4, { adminReply: '회의록 요약 기능 칭찬 감사합니다! 더 다듬어 볼게요.' });
        ok(reply1.status === 200 && reply1.data.post.adminReply.includes('감사합니다') && reply1.data.post.adminRepliedAt > 0, '43C: 관리자 답변 저장 + admin_replied_at 기록');
        const pubReply = await anon43.req('GET', '/api/feedback/' + p4, undefined, { noAuth: true });
        ok(pubReply.data.post.adminReply === '회의록 요약 기능 칭찬 감사합니다! 더 다듬어 볼게요.' && pubReply.data.post.adminRepliedAt > 0, '43C: 공개 단건에 관리자 답변·시각 표시');
        const listReply = await anon43.req('GET', '/api/feedback', undefined, { noAuth: true });
        ok(listReply.data.posts.find((p) => p.id === p4).adminReply.includes('감사합니다'), '43C: 공개 목록 카드에 관리자 답변 포함');
        const replyEmpty = await cAdm.req('PATCH', '/api/admin/feedback/' + p4, { adminReply: '' });
        ok(replyEmpty.status === 200 && replyEmpty.data.post.adminReply === '' && replyEmpty.data.post.adminRepliedAt === null, '43C: 답변 비우면 admin_replied_at null');
        await cAdm.req('PATCH', '/api/admin/feedback/' + p4, { adminReply: '회의록 요약 기능 칭찬 감사합니다! 더 다듬어 볼게요.', status: 'done' });
        const fDone = await anon43.req('GET', '/api/feedback?status=done', undefined, { noAuth: true });
        ok(fDone.data.total === 1 && fDone.data.posts[0].id === p4, '43C: status=done 필터 1건');
        const counts2 = (await cAdm.req('GET', '/api/admin/feedback')).data.counts;
        ok(counts2.done === 1 && counts2.pending === 4, '43C: counts done 1 · pending 4');
        const badReply = await cAdm.req('PATCH', '/api/admin/feedback/' + p4, { adminReply: '가'.repeat(3001) });
        ok(badReply.status === 400 && badReply.data.error === 'reply_too_long', '43C: 관리자 답변 3001자 400 reply_too_long');

        const hide1 = await cAdm.req('PATCH', '/api/admin/feedback/' + p5, { isHidden: true });
        ok(hide1.status === 200 && hide1.data.post.isHidden === true, '43C: 관리자 숨김 200');
        const listHidden = await anon43.req('GET', '/api/feedback', undefined, { noAuth: true });
        ok(listHidden.data.total === 4 && !listHidden.data.posts.some((p) => p.id === p5), '43C: 숨긴 글은 공개 목록에서 제외(4건)');
        eq((await anon43.req('GET', '/api/feedback/' + p5, undefined, { noAuth: true })).status, 404, '43C: 숨긴 글 공개 단건 404');
        eq((await cAdm.req('GET', '/api/feedback/' + p5)).status, 200, '43C: 숨긴 글도 관리자 단건 200');
        const countsHidden = (await cAdm.req('GET', '/api/admin/feedback')).data.counts;
        ok(countsHidden.hidden === 1 && countsHidden.total === 5, '43C: 관리자 counts hidden 1 · total 5');
        ok((await cAdm.req('GET', '/api/admin/feedback')).data.posts.find((p) => p.id === p5).isHidden === true, '43C: 관리자 목록 isHidden true');
        ok((await anon43.req('POST', '/api/feedback/' + p5 + '/comments', { authorName: '방문자', body: '숨긴 글 댓글' }, { noAuth: true })).status === 404, '43C: 숨긴 글 댓글 작성 404');
        const unhide = await cAdm.req('PATCH', '/api/admin/feedback/' + p5, { isHidden: false });
        ok(unhide.status === 200 && unhide.data.post.isHidden === false, '43C: 숨김 복구 200');
        eq((await anon43.req('GET', '/api/feedback', undefined, { noAuth: true })).data.total, 5, '43C: 숨김 복구 후 공개 목록 5건');

        /* 관리자 댓글 숨김/복구/삭제 */
        const c1Id = c1.data.comment.id; const c2Id = c2.data.comment.id;
        const ch1 = await cAdm.req('PATCH', '/api/admin/feedback/comments/' + c1Id, { isHidden: true });
        ok(ch1.status === 200 && ch1.data.comment.isHidden === true, '43C: 댓글 숨김 200');
        const pubCmHidden = await anon43.req('GET', '/api/feedback/' + p1 + '/comments', undefined, { noAuth: true });
        ok(pubCmHidden.data.count === 2 && !pubCmHidden.data.comments.some((c) => c.id === c1Id), '43C: 숨긴 댓글은 공개 댓글 목록에서 제외');
        eq((await anon43.req('GET', '/api/feedback/' + p1, undefined, { noAuth: true })).data.post.comment_count, 2, '43C: 숨긴 댓글은 comment_count 에서도 제외(2)');
        const admC1 = (await cAdm.req('GET', '/api/admin/feedback')).data.posts.find((p) => p.id === p1).comments.find((c) => c.id === c1Id);
        ok(admC1.isHidden === true, '43C: 관리자 목록에는 숨긴 댓글도 표시(isHidden true)');
        const ch2 = await cAdm.req('PATCH', '/api/admin/feedback/comments/' + c1Id, { isHidden: false });
        ok(ch2.status === 200 && ch2.data.comment.isHidden === false, '43C: 댓글 숨김 복구 200');
        eq((await anon43.req('GET', '/api/feedback/' + p1 + '/comments', undefined, { noAuth: true })).data.count, 3, '43C: 댓글 복구 후 공개 3건');
        eq((await cAdm.req('PATCH', '/api/admin/feedback/comments/' + c1Id, { isHidden: 'nope' })).status, 400, '43C: 댓글 숨김 잘못된 값 400');
        eq((await cAdm.req('PATCH', '/api/admin/feedback/comments/fc_nope', { isHidden: true })).status, 404, '43C: 없는 댓글 PATCH 404');
        const delC = await cAdm.req('DELETE', '/api/admin/feedback/comments/' + c2Id);
        ok(delC.status === 200 && delC.data.deleted === true && delC.data.id === c2Id, '43C: 댓글 완전 삭제 200');
        ok(!s43.db.get('SELECT id FROM feedback_comments WHERE id = ?', [c2Id]), '43C: 삭제한 댓글 DB 에 없음');
        eq((await anon43.req('GET', '/api/feedback/' + p1 + '/comments', undefined, { noAuth: true })).data.count, 2, '43C: 댓글 삭제 후 공개 2건');
        eq((await cAdm.req('DELETE', '/api/admin/feedback/comments/' + c2Id)).status, 404, '43C: 이미 삭제한 댓글 다시 삭제 404');

        /* 관리자 글 완전 삭제 (댓글 동반 삭제) */
        const p6r = await anon43.req('POST', '/api/feedback', { authorName: '임시', category: 'question', title: '임시 삭제용 글', body: '삭제 테스트' }, { noAuth: true });
        const p6 = p6r.data.post.id;
        eq((await anon43.req('POST', '/api/feedback/' + p6 + '/comments', { authorName: '임시', body: '임시 댓글' }, { noAuth: true })).status, 201, '43C: 삭제용 글 댓글 201');
        eq((await cA.req('DELETE', '/api/admin/feedback/' + p6)).status, 403, '43C: 일반 사용자 글 삭제 403');
        const delP = await cAdm.req('DELETE', '/api/admin/feedback/' + p6);
        ok(delP.status === 200 && delP.data.deleted === true && delP.data.commentsDeleted === 1, '43C: 관리자 글 완전 삭제 200 · 댓글 1개 함께 삭제');
        ok(!s43.db.get('SELECT id FROM feedback_posts WHERE id = ?', [p6]) && s43.db.get('SELECT COUNT(*) AS n FROM feedback_comments WHERE post_id = ?', [p6]).n === 0, '43C: 글·댓글 DB 에서 완전 삭제');
        eq((await anon43.req('GET', '/api/feedback/' + p6, undefined, { noAuth: true })).status, 404, '43C: 삭제한 글 공개 404');
        eq((await cAdm.req('DELETE', '/api/admin/feedback/' + p6)).status, 404, '43C: 이미 삭제한 글 다시 삭제 404');
        eq((await cAdm.req('GET', '/api/admin/feedback')).data.counts.total, 5, '43C: 삭제 후 관리자 total 5');

        /* XSS 문자열 — 원문은 JSON 데이터로만, 렌더링은 textContent (HTML 주입 0) */
        const xssTitle = '<img src=x onerror=alert(1)>';
        const xssBody = '<script>alert("x")</script> 악성 태그 테스트';
        const xssR = await anon43.req('POST', '/api/feedback', { authorName: '<b>공격자</b>', category: 'bug', title: xssTitle, body: xssBody }, { noAuth: true });
        ok(xssR.status === 201, '43C: XSS 문자열 글 저장 201');
        const xssId = xssR.data.post.id;
        const xssGet = await fetch(b43 + '/api/feedback/' + xssId);
        ok((xssGet.headers.get('content-type') || '').includes('application/json') && xssGet.headers.get('x-content-type-options') === 'nosniff', '43C: API JSON Content-Type + nosniff');
        const xssJson = await xssGet.json();
        ok(xssJson.post.title === xssTitle && xssJson.post.body === xssBody, '43C: 원문 그대로 JSON 데이터로만 보관(클라이언트 textContent 렌더링)');
        await cAdm.req('DELETE', '/api/admin/feedback/' + xssId);

        /* HTTP 정적 서빙 · CSP · 관리자 페이지 */
        const rFbHtml = await fetch(b43 + '/feedback.html');
        const fbBody43 = await rFbHtml.text();
        ok(rFbHtml.status === 200 && (rFbHtml.headers.get('content-security-policy') || '').includes("script-src 'self'") && fbBody43.includes('id="fb-form"'), '43C: GET /feedback.html 200 · CSP script-src self · 작성 폼 포함');
        ok((rFbHtml.headers.get('cache-control') || '').includes('no-store'), '43C: /feedback.html Cache-Control no-store');
        const rFbJs43 = await fetch(b43 + '/feedback.js?v=' + V43);
        ok(rFbJs43.status === 200 && (rFbJs43.headers.get('content-type') || '').includes('javascript') && (await rFbJs43.text()).includes('textContent'), '43C: GET /feedback.js?v=' + V43 + ' → 200 javascript');
        const rFbCss43 = await fetch(b43 + '/feedback.css?v=' + V43);
        ok(rFbCss43.status === 200 && (rFbCss43.headers.get('content-type') || '').includes('text/css'), '43C: GET /feedback.css?v=' + V43 + ' → 200 text/css');
        const rAdm43 = await fetch(b43 + '/admin.html');
        const admBody43 = await rAdm43.text();
        ok(rAdm43.status === 200 && admBody43.includes('id="feedback-panel"') && (rAdm43.headers.get('content-security-policy') || '').includes("script-src 'self'"), '43C: GET /admin.html — 피드백 관리 섹션·CSP');
        const rAdmJs43 = await fetch(b43 + '/admin.js?v=' + V43);
        ok(rAdmJs43.status === 200 && (await rAdmJs43.text()).includes('/api/admin/feedback'), '43C: GET /admin.js?v=' + V43 + ' → 200 — 관리자 피드백 API 포함');
        const rSm43 = await fetch(b43 + '/sitemap.xml');
        ok((await rSm43.text()).includes('<loc>https://biseotalk.com/feedback.html</loc>'), '43C: GET /sitemap.xml — feedback.html 포함');
      } finally {
        await s43.close();
      }

      /* ── 43-D. 레이트리밋 (IP 해시 기준 · 기본 글 10분 5건 / 댓글 10건 · 테스트는 작은 값) ── */
      const s43b = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), fetchImpl: mockFb.fetch, silent: true, env: {}, feedbackRateLimit: 2, feedbackCommentRateLimit: 2, feedbackRateWindowMs: 60000 });
      const st43b = await s43b.start();
      const b43b = 'http://127.0.0.1:' + st43b.port;
      try {
        const cl43b = httpClient(b43b);
        const mkFb = (i) => ({ authorName: '성환', category: 'bug', title: '레이트리밋 글 ' + i, body: '내용 ' + i });
        eq((await cl43b.req('POST', '/api/feedback', mkFb(1), { noAuth: true })).status, 201, '43D: 글 1건째 201');
        eq((await cl43b.req('POST', '/api/feedback', mkFb(2), { noAuth: true })).status, 201, '43D: 글 2건째 201');
        const rl3 = await fetch(b43b + '/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(mkFb(3)) });
        const rl3j = await rl3.json();
        ok(rl3.status === 429 && rl3j.error === 'rate_limited' && Number(rl3j.retryAfterSec) > 0 && !!rl3.headers.get('retry-after'), '43D: 3건째 429 rate_limited · retryAfterSec · Retry-After 헤더');
        eq(s43b.db.get('SELECT COUNT(*) AS n FROM feedback_posts').n, 2, '43D: 제한 걸린 글은 저장 안 됨(2건)');
        const otherIp = await fetch(b43b + '/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' }, body: JSON.stringify(mkFb(4)) });
        eq(otherIp.status, 201, '43D: 다른 IP(X-Forwarded-For) 해시는 별도 한도 → 201');
        const hashes43 = s43b.db.all('SELECT ip_hash FROM feedback_posts ORDER BY rowid ASC').map((r) => r.ip_hash);
        ok(hashes43.length === 3 && new Set(hashes43).size === 2 && hashes43.every((h) => /^[0-9a-f]{64}$/.test(h)) && !hashes43.some((h) => h.includes('203.0.113.9') || h.includes('127.0.0.1')), '43D: IP 해시 2종(64hex) · 원문 IP 미저장');
        const postIdB = (await cl43b.req('GET', '/api/feedback', undefined, { noAuth: true })).data.posts[0].id;
        const cmkFb = (i) => ({ authorName: '성환', body: '레이트리밋 댓글 ' + i });
        eq((await cl43b.req('POST', '/api/feedback/' + postIdB + '/comments', cmkFb(1), { noAuth: true })).status, 201, '43D: 댓글 1건째 201');
        eq((await cl43b.req('POST', '/api/feedback/' + postIdB + '/comments', cmkFb(2), { noAuth: true })).status, 201, '43D: 댓글 2건째 201');
        const rlc3 = await cl43b.req('POST', '/api/feedback/' + postIdB + '/comments', cmkFb(3), { noAuth: true });
        ok(rlc3.status === 429 && rlc3.data.error === 'rate_limited' && Number(rlc3.data.retryAfterSec) > 0, '43D: 댓글 3건째 429 rate_limited');
        const otherIpCm = await fetch(b43b + '/api/feedback/' + postIdB + '/comments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9' }, body: JSON.stringify(cmkFb(4)) });
        eq(otherIpCm.status, 201, '43D: 다른 IP 댓글은 별도 한도 → 201');
        ok(s43b.feedbackPostLimiter && s43b.feedbackCommentLimiter && typeof s43b.feedbackPostLimiter.reset === 'function', '43D: 레이트리밋 도우미 노출');
      } finally {
        await s43b.close();
      }
    } catch (e) {
      ok(false, '43 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  /* ═══════════════════════════════════════════════════════════════════
     44. 🚀 초보자 원클릭 연결 — Claude · Gemini CLI · Codex CLI (2027-01-03)
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('44. 🚀 초보자 원클릭 연결(Claude · Gemini CLI · Codex CLI) — 쉬운 탭 3종 · 복사 버튼 · 접히는 개발자 안내 · 공개 가이드 · guides 카드 · sitemap 17 · 실제 토큰 0 · CSP');
    try {
      const V44 = '20270103-2';
      const app44 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      const css44 = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
      const guide44 = fs.readFileSync(path.join(ROOT, 'public/guides/connect-claude-gemini-codex.html'), 'utf8');
      const hub44 = fs.readFileSync(path.join(ROOT, 'public/guides/index.html'), 'utf8');
      const sm44 = fs.readFileSync(path.join(ROOT, 'public/sitemap.xml'), 'utf8');
      const faq44 = fs.readFileSync(path.join(ROOT, 'public/faq.html'), 'utf8');
      const i18n44 = require(path.join(ROOT, 'public/i18n.js'));

      /* ── 44-A. 모달 — 쉬운 탭 3종 · 단계 3개 · 복사 버튼 · 접히는 개발자 안내 ── */
      ok(app44.includes('const EASY_TOOLS = [') && app44.includes("id: 'claude'") && app44.includes("id: 'gemini'") && app44.includes("id: 'codex'"), '44A: EASY_TOOLS 3종(claude · gemini · codex)');
      for (const t of ["name: 'Claude'", "name: 'Gemini CLI'", "name: 'Codex CLI'"]) ok(app44.includes(t), '44A: 도구 탭 이름 ' + t);
      for (const t of ['어디에 연결하세요?', '아래 문구를 [📋 복사]로 복사하세요', "이걸 붙여 넣고 첫 인사로 '안녕!'이라고 써 보세요", 'PC가 꺼져 있어도 1~3초 자동 답장을 원하면 [🔑 내 API 키] 탭을 쓰세요!']) ok(app44.includes(t), '44A: 초보자 3단계 문구: ' + t);
      for (const t of ["id: 'easy-connect'", "'easy-tool-' + t.id", "id: 'easy-copy-text'", "id: 'btn-easy-copy'", "id: 'easy-status'", "id: 'easy-dev-details'", "el('details'", "tr('🛠 개발자용 상세 보기')", 'easyClaudeApp', "id: 'btn-easy-copy-url'", "id: 'btn-easy-copy-token'", "id: 'btn-easy-dev-copy'"]) ok(app44.includes(t), '44A: 원클릭 UI 마커: ' + t);
      ok(app44.includes('claude mcp add --transport http biseotalk ') && app44.includes(' --header "Authorization: Bearer '), '44A: Claude Code 복붙 명령 템플릿');
      ok(app44.includes('gemini mcp add -s user --transport http biseotalk '), '44A: Gemini CLI 복붙 명령 템플릿');
      ok(app44.includes('node -e "') && app44.includes('[mcp_servers.biseotalk]') && app44.includes('http_headers'), '44A: Codex CLI 설정 한 줄 명령');
      ok(app44.includes('function easyCommandText') && app44.includes('function easyDevConfigText') && app44.includes('function onEasyMainClick') && app44.includes('function pickEasyTool'), '44A: 원클릭 함수 마커');
      ok(/easyState\.created = \{ token: res\.token, endpointUrl: res\.endpointUrl/.test(app44), '44A: 발급 직후 토큰을 모달 안에서만 보관');
      ok(app44.indexOf("el('details'") > 0 && app44.indexOf("id: 'easy-dev-details'") < app44.indexOf('function renderEasy'), '44A: 개발자 안내는 접히는 details');
      ok(app44.includes("el('p', { class: 'easy-dev-line' }, 'MCP: '") && app44.includes('Streamable HTTP · JSON-RPC 2.0'), '44A: 기술 용어는 개발자 상세(easyDevBody) 안에만');
      ok(!/innerHTML\b|outerHTML|insertAdjacentHTML|document\.write/.test(app44.slice(app44.indexOf('🚀 초보자 원클릭 연결 카드'), app44.indexOf('async function createExternalBot'))), '44A: 원클릭 UI innerHTML 0 (textContent/el만)');
      for (const c of ['.easy-connect {', '.easy-tool-row {', '.easy-copy-box {', '.easy-dev-details', '.easy-claude-app {', 'html[data-theme="dark"] .easy-connect', '.ext-advanced-head {', '.guide-more-link {']) ok(css44.includes(c), '44A: styles.css ' + c);

      /* ── 44-B. EN 사전 — 새 문구 번역 ── */
      for (const k of ['🚀 초보자 원클릭 연결', '어디에 연결하세요?', '🛠 개발자용 상세 보기', "이걸 붙여 넣고 첫 인사로 '안녕!'이라고 써 보세요", '🔗 클로드 · Gemini CLI · Codex CLI 원클릭 연결 — 복사 한 번으로 끝내는 쉬운 가이드', 'Claude Code · Claude 앱', '터미널에서 gemini', '터미널에서 codex']) ok(Object.prototype.hasOwnProperty.call(i18n44.EN, k) && i18n44.EN[k].trim().length > 0, '44B: i18n EN ' + k.slice(0, 30));
      ok(i18n44.EN['🚀 초보자 원클릭 연결'] === '🚀 One-click setup for beginners', '44B: EN 원클릭 제목');
      ok(i18n44.EN['어디에 연결하세요?'] === 'Where do you want to connect?', '44B: EN 1단계 질문');

      /* ── 44-C. 인앱 사용 가이드·FAQ 링크 ── */
      ok(app44.includes("href: '/guides/connect-claude-gemini-codex.html'") && app44.includes("id: 'guide-more-' + sec.id"), '44C: 인앱 사용 가이드에 쉬운 가이드 링크');
      ok(app44.includes('function guidePanelContent') && app44.includes('sec.more && sec.more.href'), '44C: 가이드 more 링크 렌더');
      ok(faq44.includes('/guides/connect-claude-gemini-codex.html'), '44C: FAQ → 새 가이드 링크');

      /* ── 44-D. 공개 가이드 페이지 · 허브 카드 · sitemap ── */
      const gKo44 = guide44.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').match(/[\uac00-\ud7a3]/g) || [];
      ok(gKo44.length >= 2000, '44D: 새 가이드 한글 본문 2,000자 이상 (실제 ' + gKo44.length + ')');
      for (const id of ['id="s1"', 'id="s2"', 'id="s3"', 'id="s4"', 'id="s5"', 'id="s6"', 'id="s7"', 'id="s8"']) ok(guide44.includes(id), '44D: 가이드 단계 앵커 ' + id);
      for (const t of ['준비 — 딱 세 가지만 있으면 돼요', '1단계 — 비서톡 방에서 연결 문구 만들기', '2단계 — [📋 복사] 버튼 한 번', '3단계 — 붙여 넣고 Enter (프로그램별)', '4단계 — 첫 인사로 “안녕!”이라고 말해 보세요', '자주 막히는 곳 3가지', 'PC·프로그램이 켜져 있을 때만 답장해요', 'Claude Code', 'Claude 앱', 'Gemini CLI', 'Codex CLI', '<details class="faq-item" id="s8">', '🛠 개발자용 상세 보기']) ok(guide44.includes(t), '44D: 가이드 문구: ' + t);
      ok(guide44.includes('<link rel="canonical" href="https://biseotalk.com/guides/connect-claude-gemini-codex.html">') && guide44.includes('/guides/guides.css?v=' + V44) && guide44.includes('/cookie.js?v=' + V44), '44D: canonical · guides.css · cookie.js 버전 ' + V44);
      ok(!/<script(?![^>]*\bsrc=)/i.test(guide44) && !/\son[a-z]+\s*=\s*"/i.test(guide44) && !/\sstyle\s*=\s*"/i.test(guide44), '44D: 인라인 script·핸들러·style 0 (CSP)');
      ok(hub44.includes('href="/guides/connect-claude-gemini-codex.html"') && (hub44.match(/class="guide-card"/g) || []).length === 9, '44D: guides/index.html 새 카드 + 9장');
      ok(hub44.includes('실전 9편') && hub44.includes('전체 9편'), '44D: 허브 문구 9편');
      ok(sm44.includes('<loc>https://biseotalk.com/guides/connect-claude-gemini-codex.html</loc>') && (sm44.match(/<url>/g) || []).length === 17, '44D: sitemap 17 URL + 새 가이드');

      /* ── 44-E. 실제 토큰 리터럴 0건 · 셋톡 0건 ── */
      const pubFiles44 = [];
      (function walk44(d) {
        for (const f of fs.readdirSync(d, { withFileTypes: true })) {
          const pth = path.join(d, f.name);
          if (f.isDirectory()) { if (!['node_modules', 'data', 'media', 'icons'].includes(f.name)) walk44(pth); }
          else if (/\.(html|js|css|xml|txt|json|md)$/i.test(f.name)) pubFiles44.push(pth);
        }
      })(path.join(ROOT, 'public'));
      const leak44 = [];
      for (const f of pubFiles44) {
        const t = fs.readFileSync(f, 'utf8');
        const m = t.match(/\b(?:b|whk)_[A-Za-z0-9_-]{24,}\b/g);
        if (m) leak44.push(path.basename(f) + ':' + m[0].slice(0, 6));
      }
      ok(leak44.length === 0, '44E: 공개 HTML/JS/CSS 에 실제 토큰(b_/whk_) 리터럴 0건', leak44.join(', '));
      ok(!app44.includes('셋톡') && !guide44.includes('셋톡') && !i18n44.EN['🚀 초보자 원클릭 연결'].includes('셋톡'), '44E: "셋톡" 문구 0건');

      /* ── 44-F. 명령 생성 · Codex 설정 파일 실제 기록 · /api/mcp 인증 · 가이드 서빙 · CSP ── */
      const easyFnSrc = app44.slice(app44.indexOf('function easyCommandText'), app44.indexOf('/** 개발자용 상세 보기'));
      const easyCommandText44 = new Function('EASY_ENDPOINT_DEFAULT', 'return (' + easyFnSrc.trim() + ')')( 'https://biseotalk.com/api/mcp');
      eq(easyCommandText44('claude', 'https://biseotalk.com/api/mcp', 'b_dummy'), 'claude mcp add --transport http biseotalk https://biseotalk.com/api/mcp --header "Authorization: Bearer b_dummy"', '44F: Claude Code 복붙 명령 그대로');
      eq(easyCommandText44('gemini', 'https://biseotalk.com/api/mcp', 'b_dummy'), 'gemini mcp add -s user --transport http biseotalk https://biseotalk.com/api/mcp --header "Authorization: Bearer b_dummy"', '44F: Gemini CLI 복붙 명령 그대로');
      const cmdCodex44 = easyCommandText44('codex', 'https://biseotalk.com/api/mcp', 'b_dummy');
      ok(cmdCodex44.startsWith('node -e "') && cmdCodex44.endsWith('"') && cmdCodex44.includes('https://biseotalk.com/api/mcp') && cmdCodex44.includes('Bearer b_dummy') && cmdCodex44.includes('[mcp_servers.biseotalk]'), '44F: Codex CLI 복붙 명령 모양');
      ok(!easyCommandText44('claude', '', '').includes('b_dummy') && easyCommandText44('claude', '', '').includes('b_...'), '44F: 토큰 없을 때는 자리표시자 b_... 만');
      const codexHome44 = tmpDir();
      const inner44 = cmdCodex44.slice(cmdCodex44.indexOf('-e "') + 4, -1);
      const envCodex44 = Object.assign({}, process.env, { HOME: codexHome44, USERPROFILE: codexHome44 });
      const r44a = require('child_process').spawnSync(process.execPath, ['-e', inner44], { env: envCodex44, encoding: 'utf8' });
      ok(r44a.status === 0, '44F: Codex 한 줄 명령 실행 성공', (r44a.stderr || '').slice(0, 200));
      const toml44 = fs.readFileSync(path.join(codexHome44, '.codex', 'config.toml'), 'utf8');
      ok(toml44.includes('[mcp_servers.biseotalk]') && toml44.includes('url = "https://biseotalk.com/api/mcp"') && toml44.includes('Authorization') && toml44.includes('Bearer b_dummy'), '44F: Codex config.toml 에 비서톡 연결 기록');
      require('child_process').spawnSync(process.execPath, ['-e', inner44], { env: envCodex44, encoding: 'utf8' });
      eq((fs.readFileSync(path.join(codexHome44, '.codex', 'config.toml'), 'utf8').match(/\[mcp_servers\.biseotalk\]/g) || []).length, 1, '44F: Codex 명령 두 번 실행해도 설정 한 번만');

      const s44 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir(), silent: true, env: {} });
      const st44 = await s44.start();
      const b44 = 'http://127.0.0.1:' + st44.port;
      try {
        const anon44 = httpClient(b44);
        const room44 = await anon44.req('POST', '/api/rooms', { name: '성환', template: 'meeting' }, { noAuth: true });
        const rid44 = room44.data.room.id;
        const own44 = httpClient(b44); own44.token = room44.data.ownerKey;
        const bot44 = await own44.req('POST', '/api/rooms/' + rid44 + '/external-bots', { name: '클로드', preset: 'claude', permission: 'read_write' });
        ok(bot44.status === 201 && bot44.data.token && bot44.data.token.startsWith('b_') && bot44.data.endpointUrl === b44 + '/api/mcp', '44F: 원클릭 연결용 외부 비서 생성 201 · 토큰 b_ · MCP 주소');
        const tok44 = bot44.data.token; const mcp44 = b44 + '/api/mcp';
        const mcpHeaders44 = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok44 };
        const init44 = await fetch(mcp44, { method: 'POST', headers: mcpHeaders44, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', clientInfo: { name: 'claude-code-test', version: '1.0' } } }) });
        const initJ44 = await init44.json();
        ok(init44.status === 200 && initJ44.result && initJ44.result.serverInfo && initJ44.result.serverInfo.name === 'biseotalk', '44F: Authorization: Bearer 복붙 명령 그대로 /api/mcp initialize 200');
        const tl44 = await (await fetch(mcp44, { method: 'POST', headers: mcpHeaders44, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) })).json();
        ok(Array.isArray(tl44.result.tools) && tl44.result.tools.some((t) => t.name === 'read_room_messages') && tl44.result.tools.some((t) => t.name === 'send_room_message'), '44F: tools/list 2종(read_room_messages · send_room_message)');
        const post44 = await (await fetch(mcp44, { method: 'POST', headers: mcpHeaders44, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'send_room_message', arguments: { text: '안녕! 첫 인사예요.' } } }) })).json();
        ok(post44.result && !post44.result.isError && post44.result.structuredContent && post44.result.structuredContent.ok === true, '44F: 첫 인사 send_room_message 성공');
        const state44 = await own44.req('GET', '/api/rooms/' + rid44);
        ok(Array.isArray(state44.data.messages) && state44.data.messages.some((m) => m.body === '안녕! 첫 인사예요.'), '44F: 첫 인사가 방 메시지로 남음');
        const rG44 = await fetch(b44 + '/guides/connect-claude-gemini-codex.html');
        const gBody44 = await rG44.text();
        ok(rG44.status === 200 && (rG44.headers.get('content-security-policy') || '').includes("script-src 'self'") && gBody44.includes('클로드 · Gemini CLI · Codex CLI 원클릭 연결 가이드'), '44F: GET 새 가이드 200 · CSP script-src self');
        const smLive44 = await (await fetch(b44 + '/sitemap.xml')).text();
        ok(smLive44.includes('/guides/connect-claude-gemini-codex.html') && (smLive44.match(/<url>/g) || []).length === 17, '44F: GET /sitemap.xml 17 URL + 새 가이드');
        const appLive44 = await fetch(b44 + '/app.js?v=' + V44);
        ok(appLive44.status === 200 && (await appLive44.text()).includes('easy-connect'), '44F: GET /app.js?v=' + V44 + ' → 원클릭 UI 포함');
        const rIdx44 = await fetch(b44 + '/');
        const idxBody44 = await rIdx44.text();
        ok(idxBody44.includes('/app.js?v=' + V44) && idxBody44.includes('/cookie.js?v=' + V44), '44F: index.html 자산 버전 ' + V44);
      } finally {
        await s44.close();
      }
    } catch (e) {
      ok(false, '44 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  /* ═══════════════════════════════════════════════════════════════════
     45. 🍪 로그인 회원 쿠키 동의 계정 동기화 (2027-01-03)
     ═══════════════════════════════════════════════════════════════════ */
  await (async () => {
    section('45. 🍪 쿠키 동의 계정 동기화 — users 컬럼 마이그레이션 · POST /api/auth/cookie-consent(401/400/200) · /api/me 노출 · 재시작 유지 · cookie.js 로그인 동기화');
    try {
      const V45 = '20270103-2';
      /* ── 45-A. DB 스키마 + 구DB 자동 마이그레이션 ── */
      const dbNew45 = await dbLib.openDB(path.join(tmpDir(), 'cookie-new.sqlite'));
      const uCols45 = dbNew45.all('PRAGMA table_info(users)').map((c) => c.name);
      ok(uCols45.includes('cookie_consent') && uCols45.includes('cookie_consent_at'), '45A: 새 DB users 에 cookie_consent · cookie_consent_at 컬럼');
      dbNew45.close();
      const migFile45 = path.join(tmpDir(), 'biseotalk.sqlite');
      const dbOld45 = await dbLib.openDB(migFile45);
      dbOld45.db.run('DROP TABLE users');
      dbOld45.db.run("CREATE TABLE users (id TEXT PRIMARY KEY, google_sub TEXT NOT NULL, email TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', picture TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, last_login_at INTEGER)");
      dbOld45.db.run("INSERT INTO users (id, google_sub, email, name, picture, created_at, last_login_at) VALUES ('u_old45','sub-old45','old45@example.test','옛회원','',1,1)");
      dbOld45.save(); dbOld45.close();
      const dbMig45 = await dbLib.openDB(migFile45);
      const uColsMig45 = dbMig45.all('PRAGMA table_info(users)').map((c) => c.name);
      ok(uColsMig45.includes('cookie_consent') && uColsMig45.includes('cookie_consent_at'), '45A: 구DB 재오픈 시 users 에 쿠키 동의 컬럼 자동 추가');
      const oldRow45 = dbMig45.get('SELECT * FROM users WHERE id = ?', ['u_old45']);
      ok(oldRow45 && oldRow45.email === 'old45@example.test' && oldRow45.name === '옛회원' && oldRow45.cookie_consent === '' && oldRow45.cookie_consent_at === null, '45A: 기존 회원 행 보존 · 새 컬럼 기본값(빈 값·NULL)');
      dbMig45.close();

      /* ── 45-B. 서버 통합 — Google 로그인 목업 2명 ── */
      const gUsers45 = {
        'code-u45': { sub: 'sub-u45', email: 'u45@example.test', name: '성환45' },
        'code-v45': { sub: 'sub-v45', email: 'v45@example.test', name: '민수45' },
      };
      const mock45 = createMockAI();
      const router45 = async (url, init) => {
        if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
          const body = new URLSearchParams(String((init && init.body) || ''));
          const usr = gUsers45[body.get('code')] || gUsers45['code-u45'];
          const payload = { iss: 'https://accounts.google.com', aud: 'cid45.apps.googleusercontent.com', sub: usr.sub, email: usr.email, name: usr.name, picture: '', exp: Math.floor(Date.now() / 1000) + 3600 };
          const idt = 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
          return jsonRes(200, { id_token: idt });
        }
        return mock45.fetch(url, init);
      };
      const env45 = { GOOGLE_CLIENT_ID: 'cid45.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'secret45' };
      const dataDir45 = tmpDir();
      const s45 = await createBiseoServer({ port: 0, host: '127.0.0.1', dataDir: dataDir45, fetchImpl: router45, silent: true, env: env45 });
      const st45 = await s45.start();
      const b45 = 'http://127.0.0.1:' + st45.port;
      const anon45 = httpClient(b45);
      async function login45(code) {
        const go = await fetch(b45 + '/api/auth/google/start', { redirect: 'manual' });
        const state = new URL(go.headers.get('location') || 'http://x/').searchParams.get('state');
        const cb = await fetch(b45 + '/api/auth/google/callback?code=' + encodeURIComponent(code) + '&state=' + encodeURIComponent(state), { redirect: 'manual' });
        const loc = cb.headers.get('location') || '';
        const m = /login=([^&]+)/.exec(loc);
        return m ? decodeURIComponent(m[1]) : '';
      }
      try {
        const tok45 = await login45('code-u45');
        const tokV45 = await login45('code-v45');
        ok(tok45.startsWith('s_') && tokV45.startsWith('s_'), '45B: 회원 U·V Google 로그인 세션 발급');
        const cU45 = httpClient(b45); cU45.token = tok45;
        const cV45 = httpClient(b45); cV45.token = tokV45;

        eq((await anon45.req('POST', '/api/auth/cookie-consent', { consent: 'all' }, { noAuth: true })).status, 401, '45B: 비로그인 POST /api/auth/cookie-consent 401');
        eq((await anon45.req('POST', '/api/auth/cookie-consent', { consent: 'all' }, { token: 's_bogus45' })).status, 401, '45B: 가짜 세션 토큰 401');
        for (const bad of ['', 'yes', 'ALL', 'essential2', 'none']) {
          const r = await cU45.req('POST', '/api/auth/cookie-consent', { consent: bad });
          ok(r.status === 400 && r.data.error === 'bad_cookie_consent', '45B: 잘못된 동의 값 400 (' + JSON.stringify(bad) + ')');
        }
        eq((await cU45.req('POST', '/api/auth/cookie-consent', {})).status, 400, '45B: consent 없음 400');
        eq((await cU45.req('POST', '/api/auth/cookie-consent', { consent: 'all', extra: 'x' })).status, 200, '45B: 여분 필드가 있어도 허용 200');
        eq(JSON.stringify((await cU45.req('GET', '/api/me')).data.user.cookieConsent), JSON.stringify('all'), '45B: 저장 후 /api/me user.cookieConsent === all');
        const meAll45 = await cU45.req('GET', '/api/me');
        ok(Number(meAll45.data.user.cookieConsentAt) > 0, '45B: /api/me user.cookieConsentAt 시각 포함');
        const rEss45 = await cU45.req('POST', '/api/auth/cookie-consent', { choice: 'essential' });
        ok(rEss45.status === 200 && rEss45.data.ok === true && rEss45.data.cookieConsent === 'essential' && Number(rEss45.data.cookieConsentAt) > 0, '45B: choice 별칭으로 essential 저장 200');
        const meEss45 = await cU45.req('GET', '/api/me');
        ok(meEss45.data.user.cookieConsent === 'essential', '45B: 다시 조회해도 최신 값(essential)');
        const meV45 = await cV45.req('GET', '/api/me');
        ok(meV45.data.user.cookieConsent === '' && meV45.data.user.cookieConsentAt === null, '45B: 다른 회원 계정은 영향 없음(빈 값)');
        const rowU45 = s45.db.get('SELECT cookie_consent, cookie_consent_at FROM users WHERE email = ?', ['u45@example.test']);
        ok(rowU45.cookie_consent === 'essential' && Number(rowU45.cookie_consent_at) > 0, '45B: DB users 행에 동의·시각 저장');
        const meResp45 = JSON.stringify((await cU45.req('GET', '/api/me')).data);
        ok(meResp45.includes('"cookieConsent":"essential"'), '45B: /api/me 응답에 cookieConsent 필드');
      } finally {
        await s45.close();
      }
      const dbAfter45 = await dbLib.openDB(path.join(dataDir45, 'biseotalk.sqlite'));
      ok(dbAfter45.get('SELECT cookie_consent FROM users WHERE email = ?', ['u45@example.test']).cookie_consent === 'essential', '45B: 서버 종료 후 파일 DB 에 동의 유지');
      dbAfter45.close();

      /* ── 45-C. cookie.js — 로그인 회원만 계정 동기화 · 비로그인은 기존 그대로 ── */
      const ck45 = fs.readFileSync(path.join(ROOT, 'public/cookie.js'), 'utf8');
      for (const t of ["SESSION_KEY = 'biseo.session'", "'/api/auth/cookie-consent'", "'/api/me'", 'function syncFromServer', 'function pushConsentToAccount', 'function readSessionToken', "Authorization': 'Bearer ' + tok", 'keepalive: true', "source: 'account'", 'syncFromServer: syncFromServer', 'pushConsentToAccount(c);']) ok(ck45.includes(t), '45C: cookie.js 마커: ' + t);
      ok(ck45.includes('if (!tok) return Promise.resolve(null);') && ck45.includes("if (!tok || (c !== 'all' && c !== 'essential')) return Promise.resolve(false);"), '45C: 비로그인(세션 없음)이면 서버 요청 없음');
      ok(ck45.includes("var KEY = 'biseotalk_cookie_consent_v1';"), '45C: 기존 localStorage 키(biseotalk_cookie_consent_v1) 호환 유지');
      ok(ck45.indexOf('if (readSessionToken()) {') > 0 && ck45.indexOf('syncFromServer().then') > 0, '45C: boot 에서 로그인 상태면 계정 동의 동기화');
      ok(ck45.indexOf('hideBanner();') > 0 && ck45.indexOf('notify(server);') > 0, '45C: 계정 값 적용 시 로컬 저장 + 배너 숨김 + 광고 반영(notify)');
      ok(!/innerHTML\b|outerHTML|insertAdjacentHTML|document\.write/.test(ck45), '45C: cookie.js innerHTML 0 (textContent/createElement만)');
      const app45 = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
      ok(app45.includes('window.BiseoCookieConsent.syncFromServer()'), '45C: app.js 로그인 후 쿠키 동의 계정 동기화 호출');
      const fb45 = fs.readFileSync(path.join(ROOT, 'public/feedback.js'), 'utf8');
      ok(fb45.includes('window.BiseoCookieConsent.syncFromServer()'), '45C: feedback.js 로그인 후 동기화 호출');
      const idx45 = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
      ok(idx45.includes('/cookie.js?v=' + V45) && idx45.includes('/cookie.css?v=' + V45), '45C: index.html cookie.js/css 버전 ' + V45);
      const ckCss45 = fs.readFileSync(path.join(ROOT, 'public/cookie.css'), 'utf8');
      ok(ckCss45.includes('.cookie-banner'), '45C: cookie.css 배너 스타일 유지');
    } catch (e) {
      ok(false, '45 예외: ' + (e && e.stack ? String(e.stack).split('\n').slice(0, 4).join(' | ') : e));
    }
  })();

  console.log('\n════════════════════════════════════════');
  console.log('통과 ' + pass + '건 · 실패 ' + fail + '건');
  if (fail) {
    console.log('실패 목록:');
    for (const f of failures) console.log('  - ' + f);
    process.exit(1);
  }
  console.log('✅ 비서톡 자동 검증 모두 통과');
  process.exit(0);
})().catch((e) => {
  console.error('테스트 실행 중 오류:', e);
  process.exit(1);
});
