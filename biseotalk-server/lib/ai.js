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
  if (!res.ok) {
    const detail = scrubSecret(errorDetail(provider, data) || '', apiKey).slice(0, 180);
    const friendly = res.status === 401 || res.status === 403
      ? 'API 키가 올바르지 않거나 권한이 없어요.'
      : res.status === 429
        ? 'AI 사용량 한도에 걸렸어요. 잠시 뒤 다시 시도해 주세요.'
        : 'AI가 오류를 돌려줬어요 (HTTP ' + res.status + ').';
    throw new AIError(friendly + (detail ? ' ' + detail : ''), 'http_' + res.status);
  }
  const text = extractText(provider, data);
  if (!text) throw new AIError('AI가 빈 답을 보냈어요. 잠시 뒤 다시 시도해 주세요.', 'empty');
  return text;
}

/** 비서별 시스템 프롬프트 */
function buildAssistantSystemPrompt({ assistant, room, template }) {
  const lines = [];
  lines.push("당신은 '비서톡' 채팅방의 AI 비서 '" + assistant.name + "'입니다.");
  if (assistant.roleDesc) lines.push('당신의 역할: ' + assistant.roleDesc);
  lines.push('방 제목: ' + room.title);
  if (template && template.systemHint) lines.push('방 안내: ' + template.systemHint);
  lines.push('한국어로 친절하고 간결하게 답하세요. 필요하면 마크다운(굵게 **, 목록, 제목, 표, 코드블록)을 써도 되고, 채팅에서 그대로 보기 좋게 렌더링됩니다.');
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
  extractText, callAI, AIError, buildAssistantSystemPrompt, buildTeamLeadSystemPrompt,
};
