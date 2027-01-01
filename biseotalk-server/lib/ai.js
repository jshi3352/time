'use strict';

/**
 * AI 공급자(Gemini · OpenAI · Claude) 공식 HTTPS API 호출.
 *  · 실제 키가 연결된 비서만 호출한다 (가짜 응답 없음).
 *  · fetchImpl 주입으로 테스트에서 목업 검증 가능.
 */
const { scrubSecret } = require('./crypto');

const PROVIDERS = {
  gemini: {
    id: 'gemini',
    label: 'Gemini (Google)',
    short: 'Gemini',
    defaultName: '제미나이',
    defaultModel: 'gemini-2.5-flash',
    envModel: 'BISEO_GEMINI_MODEL',
    keyPlaceholder: 'AIza…',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI (ChatGPT)',
    short: 'ChatGPT',
    defaultName: '챗GPT',
    defaultModel: 'gpt-4o-mini',
    envModel: 'BISEO_OPENAI_MODEL',
    keyPlaceholder: 'sk-…',
  },
  claude: {
    id: 'claude',
    label: 'Claude (Anthropic)',
    short: 'Claude',
    defaultName: '클로드',
    defaultModel: 'claude-3-5-haiku-latest',
    envModel: 'BISEO_CLAUDE_MODEL',
    keyPlaceholder: 'sk-ant-…',
  },
};

function providerLabel(provider) {
  if (provider === 'manual') return '복붙 중계';
  return (PROVIDERS[provider] && PROVIDERS[provider].short) || String(provider || 'AI');
}

function modelFor(provider, env) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error('지원하지 않는 AI 공급자예요: ' + provider);
  const e = env || process.env;
  return (e && e[p.envModel]) || p.defaultModel;
}

/** 연속된 같은 역할 메시지를 하나로 합침 (user/assistant 교대 보장) */
function normalizeTurns(messages) {
  const out = [];
  for (const m of messages || []) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const text = String(m.text || '').trim();
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.role === role) last.text += '\n\n' + text;
    else out.push({ role, text });
  }
  if (!out.length) out.push({ role: 'user', text: '(아직 대화가 없어요. 먼저 인사해 주세요.)' });
  if (out[0].role !== 'user') out.unshift({ role: 'user', text: '(새 대화를 시작합니다.)' });
  return out;
}

/** 채팅 기록(최근 maxMsgs 건)을 공급자 공통 메시지 배열로 변환 */
function buildContextMessages(messages, maxMsgs) {
  const limit = maxMsgs || 20;
  const list = (messages || []).filter((m) => m.authorType === 'human' || m.authorType === 'ai').slice(-limit);
  const turns = [];
  for (const m of list) {
    if (m.authorType === 'human') {
      turns.push({ role: 'user', text: '[' + m.authorName + '] ' + m.body });
    } else {
      turns.push({ role: 'assistant', text: m.body });
    }
  }
  return normalizeTurns(turns);
}

function buildRequest(opts) {
  const provider = opts.provider;
  const p = PROVIDERS[provider];
  if (!p) throw new Error('지원하지 않는 AI 공급자예요: ' + provider);
  const apiKey = String(opts.apiKey || '');
  const system = String(opts.system || '');
  const model = opts.model || modelFor(provider, opts.env);
  const turns = normalizeTurns(opts.messages);

  if (provider === 'gemini') {
    const base = (opts.env && opts.env.BISEO_GEMINI_BASE) || 'https://generativelanguage.googleapis.com';
    return {
      url: base + '/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: {
        system_instruction: system ? { parts: [{ text: system }] } : undefined,
        contents: turns.map((t) => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] })),
        generationConfig: { temperature: 0.7, maxOutputTokens: 1200 },
      },
    };
  }
  if (provider === 'openai') {
    const base = (opts.env && opts.env.BISEO_OPENAI_BASE) || 'https://api.openai.com';
    return {
      url: base + '/v1/chat/completions',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + apiKey },
      body: {
        model,
        messages: (system ? [{ role: 'system', content: system }] : []).concat(turns.map((t) => ({ role: t.role, content: t.text }))),
        temperature: 0.7,
      },
    };
  }
  // claude
  const base = (opts.env && opts.env.BISEO_CLAUDE_BASE) || 'https://api.anthropic.com';
  return {
    url: base + '/v1/messages',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: {
      model,
      max_tokens: 1200,
      system: system || undefined,
      messages: turns.map((t) => ({ role: t.role, content: t.text })),
    },
  };
}

/**
 * v5 P1 — 스트리밍(SSE) 요청 형식.
 *  · Gemini : :streamGenerateContent?alt=sse
 *  · OpenAI : /v1/chat/completions + stream: true
 *  · Claude : /v1/messages + stream: true
 */
function buildStreamRequest(opts) {
  const provider = opts.provider;
  const p = PROVIDERS[provider];
  if (!p) throw new Error('지원하지 않는 AI 공급자예요: ' + provider);
  const apiKey = String(opts.apiKey || '');
  const system = String(opts.system || '');
  const model = opts.model || modelFor(provider, opts.env);
  const turns = normalizeTurns(opts.messages);
  if (provider === 'gemini') {
    const base = (opts.env && opts.env.BISEO_GEMINI_BASE) || 'https://generativelanguage.googleapis.com';
    return {
      url: base + '/v1beta/models/' + encodeURIComponent(model) + ':streamGenerateContent?alt=sse',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey, accept: 'text/event-stream' },
      body: {
        system_instruction: system ? { parts: [{ text: system }] } : undefined,
        contents: turns.map((t) => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] })),
        generationConfig: { temperature: 0.7, maxOutputTokens: 1200 },
      },
    };
  }
  if (provider === 'openai') {
    const req = buildRequest(opts);
    req.headers = Object.assign({ accept: 'text/event-stream' }, req.headers);
    req.body = Object.assign({}, req.body, { stream: true });
    return req;
  }
  const req = buildRequest(opts);
  req.headers = Object.assign({ accept: 'text/event-stream' }, req.headers);
  req.body = Object.assign({}, req.body, { stream: true });
  return req;
}

function extractText(provider, json) {
  if (!json || typeof json !== 'object') return '';
  if (provider === 'gemini') {
    const parts = json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
    if (Array.isArray(parts)) return parts.map((x) => x.text || '').join('').trim();
    return '';
  }
  if (provider === 'openai') {
    const c = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    if (typeof c === 'string') return c.trim();
    if (Array.isArray(c)) return c.map((x) => x.text || '').join('').trim();
    return '';
  }
  if (provider === 'claude') {
    if (Array.isArray(json.content)) return json.content.filter((x) => x.type === 'text').map((x) => x.text || '').join('\n').trim();
    return '';
  }
  return '';
}

/** SSE 이벤트 JSON 하나에서 공급자별 텍스트 조각(delta)만 추출 */
function extractStreamDelta(provider, json) {
  if (!json || typeof json !== 'object') return '';
  if (provider === 'gemini') {
    const cands = json.candidates;
    if (Array.isArray(cands) && cands[0]) {
      const parts = cands[0].content && cands[0].content.parts;
      if (Array.isArray(parts)) return parts.map((x) => (x && typeof x.text === 'string') ? x.text : '').join('');
    }
    return '';
  }
  if (provider === 'openai') {
    const ch = json.choices && json.choices[0];
    if (!ch) return '';
    if (ch.delta && typeof ch.delta.content === 'string') return ch.delta.content;
    if (ch.delta && Array.isArray(ch.delta.content)) return ch.delta.content.map((x) => (x && x.text) || '').join('');
    if (ch.message && typeof ch.message.content === 'string') return ch.message.content;
    return '';
  }
  if (provider === 'claude') {
    if (json.type === 'content_block_delta' && json.delta) {
      if (json.delta.type === 'text_delta' && typeof json.delta.text === 'string') return json.delta.text;
      if (typeof json.delta.text === 'string') return json.delta.text;
      return '';
    }
    if (json.type === 'content_block_start' && json.content_block && json.content_block.type === 'text') return String(json.content_block.text || '');
    if (Array.isArray(json.content)) return json.content.filter((x) => x && x.type === 'text').map((x) => x.text || '').join('');
    return '';
  }
  return '';
}

function errorDetail(provider, json) {
  if (!json || typeof json !== 'object') return '';
  if (provider === 'gemini') return (json.error && json.error.message) || '';
  if (provider === 'openai') return (json.error && json.error.message) || '';
  if (provider === 'claude') return (json.error && json.error.message) || '';
  return '';
}

class AIError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AIError';
    this.code = code || 'ai_error';
  }
}

function headerOf(res, name) {
  try {
    if (!res || !res.headers) return '';
    if (typeof res.headers.get === 'function') return String(res.headers.get(name) || '');
    return String(res.headers[name] || res.headers[String(name).toLowerCase()] || '');
  } catch (e) { return ''; }
}

function buildHttpError(provider, status, data, apiKey) {
  const detail = scrubSecret(errorDetail(provider, data) || '', apiKey).slice(0, 180);
  const friendly = status === 401 || status === 403
    ? 'API 키가 올바르지 않거나 권한이 없어요.'
    : status === 429
      ? 'AI 사용량 한도에 걸렸어요. 잠시 뒤 다시 시도해 주세요.'
      : 'AI가 오류를 돌려줬어요 (HTTP ' + status + ').';
  return new AIError(friendly + (detail ? ' ' + detail : ''), 'http_' + status);
}

/**
 * 실제 AI 호출
 * @returns {Promise<string>} 응답 텍스트
 */
async function callAI(opts) {
  const provider = opts.provider;
  const apiKey = String(opts.apiKey || '');
  if (!PROVIDERS[provider]) throw new AIError('지원하지 않는 AI 공급자예요.', 'bad_provider');
  if (!apiKey) throw new AIError('API 키가 연결되어 있지 않아요.', 'no_key');
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new AIError('서버에서 fetch 를 쓸 수 없어요.', 'no_fetch');
  const req = buildRequest(opts);
  const body = JSON.stringify(req.body);
  let res;
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(opts.timeoutMs || 30000) : undefined;
    res = await fetchImpl(req.url, { method: 'POST', headers: req.headers, body, signal });
  } catch (e) {
    const name = e && e.name === 'TimeoutError' ? 'timeout' : 'network';
    const msg = name === 'timeout' ? 'AI 응답이 너무 늦어요(시간 초과).' : 'AI 서버에 연결하지 못했어요.';
    throw new AIError(msg, name);
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (!res.ok) throw buildHttpError(provider, res.status, data, apiKey);
  const text = extractText(provider, data);
  if (!text) throw new AIError('AI가 빈 답을 보냈어요. 잠시 뒤 다시 시도해 주세요.', 'empty');
  return text;
}

/**
 * v5 P1 — 실제 AI 스트리밍(SSE) 호출.
 *  · 응답이 text/event-stream 이면 조각마다 opts.onDelta(delta) 를 부르고 전체 텍스트를 반환
 *  · 공급자가 스트림 대신 일반 JSON 으로 답하면(비스트리밍) 한 번에 전체 텍스트로 처리
 *  · HTTP 오류 · 스트림 내 오류 이벤트는 AIError 로 던진다(키는 scrubSecret 으로 가림)
 */
async function streamAI(opts) {
  const provider = opts.provider;
  const apiKey = String(opts.apiKey || '');
  if (!PROVIDERS[provider]) throw new AIError('지원하지 않는 AI 공급자예요.', 'bad_provider');
  if (!apiKey) throw new AIError('API 키가 연결되어 있지 않아요.', 'no_key');
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new AIError('서버에서 fetch 를 쓸 수 없어요.', 'no_fetch');
  const req = buildStreamRequest(opts);
  const body = JSON.stringify(req.body);
  let res;
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(opts.timeoutMs || 30000) : undefined;
    res = await fetchImpl(req.url, { method: 'POST', headers: req.headers, body, signal });
  } catch (e) {
    const name = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'network';
    const msg = name === 'timeout' ? 'AI 응답이 너무 늦어요(시간 초과).' : 'AI 서버에 연결하지 못했어요.';
    throw new AIError(msg, name);
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    throw buildHttpError(provider, res.status, data, apiKey);
  }
  const ct = headerOf(res, 'content-type').toLowerCase();
  const readable = !!(res.body && (typeof res.body.getReader === 'function' || typeof res.body[Symbol.asyncIterator] === 'function'));
  const isSSE = ct.includes('text/event-stream') && readable;
  if (!isSSE) {
    // 비스트리밍 응답(JSON) — 스트림을 지원하지 않는 공급자·프록시 응답도 깨지지 않게 그대로 처리
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    const text = extractText(provider, data);
    if (!text) throw new AIError('AI가 빈 답을 보냈어요. 잠시 뒤 다시 시도해 주세요.', 'empty');
    if (typeof opts.onDelta === 'function') { try { opts.onDelta(text); } catch (e) { /* onDelta 오류는 무시 */ } }
    return text;
  }
  let full = '';
  let buffer = '';
  let dataLines = [];
  const handlePayload = (payload) => {
    const raw = String(payload || '').trim();
    if (!raw || raw === '[DONE]') return;
    let json = null;
    try { json = JSON.parse(raw); } catch (e) { json = null; }
    if (!json || typeof json !== 'object') return;
    const errObj = json.type === 'error' ? (json.error || json) : ((json.error && !json.candidates && !json.choices) ? json.error : null);
    if (errObj) {
      const msg = scrubSecret(String(errObj.message || 'AI 스트림 오류'), apiKey).slice(0, 180);
      throw new AIError('AI가 오류를 돌려줬어요. ' + msg, 'stream_error');
    }
    const delta = extractStreamDelta(provider, json);
    if (!delta) return;
    full += delta;
    if (typeof opts.onDelta === 'function') { try { opts.onDelta(delta); } catch (e) { /* onDelta 오류는 무시 */ } }
  };
  const feedLine = (line) => {
    const ln = String(line || '').replace(/\r$/, '');
    if (ln === '') {
      if (dataLines.length) { const p = dataLines.join('\n'); dataLines = []; handlePayload(p); }
      return;
    }
    if (ln.startsWith(':')) return;
    if (ln.startsWith('data:')) { dataLines.push(ln.slice(5).replace(/^ /, '')); return; }
    if (ln.startsWith('event:') || ln.startsWith('id:') || ln.startsWith('retry:')) return;
    const t = ln.trim();
    if (t.startsWith('{')) {
      if (dataLines.length) { const p = dataLines.join('\n'); dataLines = []; handlePayload(p); }
      handlePayload(t);
    }
  };
  try {
    if (typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      for (;;) {
        const step = await reader.read();
        if (!step || step.done) break;
        const value = step.value;
        buffer += typeof value === 'string' ? value : Buffer.from(value).toString('utf8');
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1); feedLine(line); }
      }
    } else {
      for await (const chunk of res.body) {
        buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1); feedLine(line); }
      }
    }
    if (buffer.trim()) feedLine(buffer);
    if (dataLines.length) { const p = dataLines.join('\n'); dataLines = []; handlePayload(p); }
  } catch (e) {
    if (e instanceof AIError) throw e;
    const name = e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : 'stream_error';
    const msg = name === 'timeout' ? 'AI 응답이 너무 늦어요(시간 초과).' : 'AI 응답 스트림을 읽지 못했어요.';
    throw new AIError(msg, name);
  }
  if (!full.trim()) throw new AIError('AI가 빈 답을 보냈어요. 잠시 뒤 다시 시도해 주세요.', 'empty');
  return full;
}

/** 비서별 시스템 프롬프트 */
function coreMemoOf(room) {
  const memo = String((room && (room.core_memo || room.coreMemo)) || '').trim();
  return memo ? memo.slice(0, 2000) : '';
}

function buildAssistantSystemPrompt({ assistant, room, template }) {
  const lines = [];
  lines.push("당신은 '비서톡' 채팅방의 AI 비서 '" + assistant.name + "'입니다.");
  if (assistant.roleDesc) lines.push('당신의 역할: ' + assistant.roleDesc);
  lines.push('방 제목: ' + room.title);
  if (template && template.systemHint) lines.push('방 안내: ' + template.systemHint);
  const memo = coreMemoOf(room);
  if (memo) lines.push('방 핵심 메모(이 방에서 항상 기억할 핵심 맥락):\n' + memo);
  lines.push('한국어로 친절하고 간결하게 답하세요. 필요하면 마크다운(굵게 **, 목록, 제목, 표, 코드블록)을 써도 되고, 채팅에서 그대로 보기 좋게 렌더링됩니다.');
  return lines.join('\n');
}

/** 회의록 담당 AI 시스템 프롬프트 (v3 자동 회의 모드 — mock 판별용 '회의록 담당' 문구 유지) */
function buildMeetingMinutesSystemPrompt({ assistant, room, template, stats }) {
  const lines = [];
  lines.push("당신은 '비서톡' 채팅방의 회의록 담당 AI 비서 '" + assistant.name + "'입니다.");
  if (assistant.roleDesc) lines.push('당신의 역할: ' + assistant.roleDesc);
  lines.push('방 제목: ' + room.title);
  if (template && template.systemHint) lines.push('방 안내: ' + template.systemHint);
  const memo = coreMemoOf(room);
  if (memo) lines.push('방 핵심 메모(이 방에서 항상 기억할 핵심 맥락):\n' + memo);
  lines.push('지금 막 끝난 회의 구간의 대화만 근거로 회의록을 작성합니다. 회의 구간 밖의 이전 대화나 추측으로 내용을 지어내지 마세요.');
  lines.push('아래 형식 그대로, 한국어 마크다운으로 정리하세요.');
  lines.push('📋 회의록\n\n**결론**\n- (회의에서 정해진 결론 2~4줄)\n\n**담당자**\n- (일을 맡은 사람과 맡은 일 1~3줄 · 없으면 "정해지지 않음")\n\n**기한**\n- (일정·마감 1~3줄 · 없으면 "정해지지 않음")\n\n**다음 행동**\n- [ ] 담당자 · 할 일 (기한: YYYY-MM-DD)\n- [ ] 담당자 · 할 일 (기한 없음)');
  if (stats) {
    lines.push('참고: 참여자 ' + (stats.participants || []).join(', ') + ' · 발언 ' + (stats.messageCount || 0) + '건');
  }
  lines.push('대화에 없는 결정은 지어내지 말고 "결정되지 않음"이라고 적으세요.');
  return lines.join('\n');
}

/** 팀장 AI 시스템 프롬프트 */
function buildTeamLeadSystemPrompt({ assistant, room, template }) {
  const lines = [buildAssistantSystemPrompt({ assistant, room, template })];
  lines.push('당신은 이 방의 팀장 AI입니다. 다른 비서들의 의견과 대화를 종합해 최종 결론을 정리합니다.');
  lines.push('아래 형식으로 정리하세요.\n👑 핵심 결론\n• (핵심 2~3줄)\n✅ 다음 할 일\n1. (할 일 1~3개)');
  return lines.join('\n');
}

module.exports = {
  PROVIDERS, providerLabel, modelFor, normalizeTurns, buildContextMessages, buildRequest,
  extractText, callAI, AIError, buildAssistantSystemPrompt, buildTeamLeadSystemPrompt, buildMeetingMinutesSystemPrompt,
  buildStreamRequest, extractStreamDelta, streamAI, coreMemoOf,
};
