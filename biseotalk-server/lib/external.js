'use strict';

/**
 * 비서톡 2단계 — 외부 AI 비서(피클·뮤즈·클로드·기타) 연결 도우미.
 *  · 토큰은 서버에서만 만들고 해시(SHA-256)만 DB에 저장한다. 여기서는 공개 정보만 다룬다.
 *  · 초보자도 그대로 붙여 넣을 수 있는 한글 연결 문구와 MCP 도구 정의를 만든다.
 */

const PRESETS = {
  pickle: {
    id: 'pickle', emoji: '🥒', label: '피클', defaultName: '피클',
    appHint: '피클 앱 대화창에 붙여 넣어요',
  },
  muse: {
    id: 'muse', emoji: '✨', label: '뮤즈', defaultName: '뮤즈',
    appHint: '뮤즈와 2~3마디 나눈 뒤 붙여 넣어요',
  },
  claude: {
    id: 'claude', emoji: '🧠', label: '클로드', defaultName: '클로드',
    appHint: '클로드 MCP 설정에 연결 주소와 열쇠를 넣어요',
  },
  custom: {
    id: 'custom', emoji: '🤖', label: '기타 비서', defaultName: '외부 비서',
    appHint: '직접 만든 비서·스크립트도 연결할 수 있어요',
  },
};

const PERMISSIONS = ['read', 'read_write'];

function normalizePreset(p) {
  const s = String(p || '');
  return Object.prototype.hasOwnProperty.call(PRESETS, s) ? s : 'custom';
}

function normalizePermission(p) {
  const s = String(p || '');
  return PERMISSIONS.includes(s) ? s : 'read_write';
}

function presetMeta(p) {
  return PRESETS[p] || PRESETS.custom;
}

function defaultNameFor(p) {
  return presetMeta(p).defaultName;
}

/** 웹훅 주소에서 호스트만 (전체 주소·비밀값은 공개 목록에 노출하지 않는다) */
function webhookHostOf(url) {
  try { return new URL(String(url || '')).host; } catch (e) { return ''; }
}

/** DB 행 → 클라이언트에 보여 줄 공개 정보 (token_hash · webhook_secret 절대 미포함) */
function publicBot(row) {
  const meta = presetMeta(row.preset);
  return {
    id: row.id,
    name: row.name,
    preset: row.preset,
    presetLabel: meta.label,
    presetEmoji: meta.emoji,
    role: row.role || '',
    permission: row.permission,
    enabled: !!row.enabled,
    lastSeenAt: row.last_seen_at || null,
    createdAt: row.created_at,
    webhookSet: !!row.webhook_url,
    webhookHost: webhookHostOf(row.webhook_url),
    webhookSecretSet: !!row.webhook_secret_enc,
  };
}

/** 초보자용 한 줄 연결 문구 (방 열쇠 포함 — 만들 때 한 번만 보여 준다) */
function buildInviteText(opts) {
  const bot = opts.bot;
  const token = opts.token;
  const room = opts.room;
  const baseUrl = String(opts.baseUrl || '').replace(/\/+$/, '');
  const meta = presetMeta(bot.preset);
  const permText = bot.permission === 'read_write' ? '방 대화 읽고 답 쓰기' : '방 대화 읽기만';
  const lines = [];
  lines.push('[비서톡 외부 비서 연결]');
  lines.push("너는 '비서톡' 채팅방 \"" + room.title + "\"에 연결된 외부 비서 '" + bot.name + "'이야." + (bot.role ? ' 역할: ' + bot.role : ''));
  lines.push('· 연결 주소(MCP): ' + baseUrl + '/api/mcp');
  lines.push('· 방 열쇠(Bearer 토큰): ' + token);
  lines.push('· 할 수 있는 일: ' + permText);
  if (bot.preset === 'claude') {
    lines.push('클로드라면 MCP 설정에 위 연결 주소와 방 열쇠를 넣어 주면 돼. 도구는 read_room_messages, send_room_message 두 개야.');
  } else if (bot.preset === 'muse') {
    lines.push('뮤즈라면 먼저 2~3마디 대화를 나눈 뒤 이 문구를 붙여 넣어 줘. 도구는 read_room_messages, send_room_message 두 개야.');
  } else if (bot.preset === 'pickle') {
    lines.push('피클이라면 위 연결 주소와 방 열쇠로 이 방 대화를 확인하고(read_room_messages), 필요하면 답도 남겨 줘(send_room_message).');
  } else {
    lines.push('위 주소와 열쇠로 방 대화를 확인하고(read_room_messages), 필요하면 답을 남겨 줘(send_room_message). REST 로도 쓸 수 있어: GET ' + baseUrl + '/api/ext/room · POST ' + baseUrl + '/api/ext/messages');
  }
  lines.push('이 방 열쇠는 다른 사람에게 보여 주지 마.');
  return lines.join('\n');
}

/** MCP tools/list 에 내려줄 도구 정의 */
function mcpTools() {
  return [
    {
      name: 'read_room_messages',
      description: '비서톡 방 정보와 최근 대화를 최대 30건 읽어 옵니다. after 에 마지막으로 읽은 seq(숫자)나 메시지 id 를 주면 그 다음 대화만 가져옵니다.',
      inputSchema: {
        type: 'object',
        properties: {
          after: { type: 'string', description: '이 seq(또는 메시지 id) 다음부터 읽기 (비우면 최근 30건)' },
          limit: { type: 'integer', minimum: 1, maximum: 30, description: '최대 메시지 수 (기본 30)' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'send_room_message',
      description: '비서톡 방에 내 이름으로 메시지를 보냅니다. (읽고 쓰기 권한이 있는 외부 비서만)',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '방에 보낼 메시지 (4000자 이내)' },
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
  ];
}

module.exports = {
  PRESETS, PERMISSIONS, normalizePreset, normalizePermission, presetMeta, defaultNameFor,
  publicBot, webhookHostOf, buildInviteText, mcpTools,
};
