'use strict';

/**
 * 비서톡 v3 — 자동 회의 모드 도우미
 *  · 종료 키워드 판별 (방장이 "회의 끝내자"·"회의 종료"·"이로서 회의를 끝내자" 등 명확한 표현을 보내면 자동 종료)
 *  · 회의 상태 직렬화 · 회의 구간 대화록 · AI 없이 만드는 기본 회의록(구조화)
 */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

const END_VERB = '(?:끝내자|끝내요|끝냅시다|끝내자요|끝내겠습니다|끝내|종료하자|종료해요|종료합니다|종료할게|종료할게요|종료|마치자|마치겠습니다|마칩시다|마치겠어요|마쳐|마무리하자|마무리할게|마무리할게요|마무리해|마무리)';
const END_TAIL = '\\s*(?:하겠습니다|하겠어요|합니다|해요|하자|할게|할게요|요)?\\s*$';
const END_PREFIX = '(?:이것으로|이만|여기서|이상|이로서|오늘은|지금부터|이제|모두|다\\s*)?\\s*';

const RE_END_A = new RegExp('회의\\s*(?:를|는|은|도|가)?\\s*' + END_PREFIX + END_VERB + END_TAIL);
const RE_END_B = new RegExp('(?:이(?:로|상)?서|이만|여기서|오늘은)\\s*회의를?\\s*' + END_PREFIX + END_VERB + END_TAIL);
const RE_END_C = new RegExp('회의\\s*(?:를|는|은|도|가)?\\s*(?:끝|종료|마침|마무리)\\s*(?:하겠습니다|합니다|해요|하자|할게|요)?\\s*[.!~ㅋㅎ]*\\s*$');

/** 방장 발언이 "회의를 끝내자"는 명확한 종료 명령인지 */
function isMeetingEndCommand(text) {
  const raw = String(text === undefined || text === null ? '' : text);
  let t = raw.replace(/\s+/g, ' ').trim();
  t = t.replace(/^[\[(<{「『"'🟢⏹📋\s]+/, '').replace(/[\])>}」』"'🔥✅\s]+$/, '');
  t = t.replace(/[.!~ㅋㅎ]+$/g, '').trim();
  if (!t || t.length > 60) return false;
  if (!/회의/.test(t)) return false;
  // 질문("회의 끝낼까요?", "회의 종료할까?") 은 종료 명령이 아니다
  if (/(?:나요|까요|할까|될까|인가요|은가요)\s*[?]*$/.test(raw.trim())) return false;
  if (/[?？]\s*$/.test(raw.trim())) return false;
  // "회의 끝나고", "회의가 끝난 후" 같은 서술은 종료 명령이 아니다
  if (/회의\s*(?:가|는|은|도)?\s*(?:끝난|끝나|종료된|종료되|끝났|마무리된)/.test(t)) return false;
  // "회의 끝내고 밥 먹자" 처럼 뒤에 다른 말이 붙으면 종료 명령이 아니다
  return RE_END_A.test(t) || RE_END_B.test(t) || RE_END_C.test(t);
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** KST 'YYYY-MM-DD HH:mm' */
function fmtKst(ms) {
  if (typeof ms !== 'number' || !isFinite(ms)) return '';
  const d = new Date(ms + KST_OFFSET_MS);
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
}

/** '25분' · '1시간 5분' · '40초' */
function fmtDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (total < 60) return total + '초';
  const m = Math.floor(total / 60);
  if (m < 60) return m + '분';
  const h = Math.floor(m / 60);
  return h + '시간 ' + (m % 60) + '분';
}

/** rooms 행 → 클라이언트에 보여 줄 회의 상태 */
function meetingInfo(room, extra) {
  const r = room || {};
  const auto = r.meeting_auto_reply === undefined || r.meeting_auto_reply === null ? true : !!r.meeting_auto_reply;
  return {
    active: !!r.meeting_active,
    startedAt: r.meeting_started_at || null,
    startedBy: r.meeting_started_by || null,
    autoReply: auto,
    summarizing: !!(extra && extra.summarizing),
  };
}

/** 회의 구간 대화 → AI 프롬프트용 대화록 (발언자: 내용, 최대 길이 제한) */
function buildTranscript(messages, maxChars) {
  const cap = maxChars || 14000;
  const list = Array.isArray(messages) ? messages : [];
  const lines = [];
  let total = 0;
  for (const m of list) {
    const body = String((m && m.body) || '').replace(/\s+/g, ' ').trim();
    if (!body) continue;
    const clipped = body.length > 600 ? body.slice(0, 600) + '…' : body;
    const line = '- ' + String(m.authorName || '참여자') + ': ' + clipped;
    if (total + line.length > cap) { lines.push('- …(이하 대화 생략)'); break; }
    lines.push(line);
    total += line.length + 1;
  }
  if (!lines.length) return '(회의 구간에 남긴 대화가 없어요)';
  return lines.join('\n');
}

function uniqueNames(list) {
  const out = [];
  for (const n of list) {
    const s = String(n || '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * AI 없이(또는 AI 실패 시) 만드는 기본 회의록 — 가짜 AI 응답 없이 사실만 구조화
 *  · 건수 · 참여자 · 시간 · 발언 목록
 */
function buildBasicMinutes(opts) {
  const o = opts || {};
  const startedAt = typeof o.startedAt === 'number' ? o.startedAt : null;
  const endedAt = typeof o.endedAt === 'number' ? o.endedAt : null;
  const list = Array.isArray(o.messages) ? o.messages : [];
  const participants = uniqueNames([o.startedBy || o.ownerName || ''].concat(list.map((m) => m.authorName)));
  const duration = startedAt && endedAt ? fmtDuration(endedAt - startedAt) : '';
  const lines = [];
  lines.push('📋 회의록 (기본 정리)');
  lines.push('');
  lines.push('**일시** ' + (startedAt ? fmtKst(startedAt) : '-') + (endedAt ? ' ~ ' + fmtKst(endedAt) : '') + (duration ? ' (' + duration + ')' : '') + (o.startedBy ? ' · 진행 ' + o.startedBy : ''));
  lines.push('**참여** ' + (participants.length ? participants.join(', ') : '-'));
  lines.push('**발언** ' + list.length + '건');
  lines.push('');
  lines.push('**결론**');
  if (o.aiError) lines.push('- ⚠️ AI 회의록 정리에 실패해서 기본 회의록으로 정리했어요. (' + String(o.aiError).slice(0, 140) + ')');
  else if (o.noAi) lines.push('- 내 API 키로 연결된 AI 비서가 없어 자동 요약은 하지 못했어요. 아래 발언 목록으로 직접 정리해 주세요.');
  else lines.push('- 자동 요약을 만들지 못했어요. 아래 발언 목록을 참고해 주세요.');
  lines.push('');
  lines.push('**할 일 체크리스트**');
  lines.push('- [ ] 회의에서 정한 할 일을 여기에 적어 주세요');
  lines.push('');
  lines.push('**발언 목록**');
  if (!list.length) {
    lines.push('- (회의 구간에 남긴 대화가 없어요)');
  } else {
    for (const m of list.slice(-60)) {
      const body = String((m && m.body) || '').replace(/\s+/g, ' ').trim();
      if (!body) continue;
      const clipped = body.length > 220 ? body.slice(0, 220) + '…' : body;
      lines.push('- **' + String(m.authorName || '참여자') + '**: ' + clipped);
    }
  }
  return { body: lines.join('\n'), participants, messageCount: list.length, duration };
}

module.exports = { isMeetingEndCommand, fmtKst, fmtDuration, meetingInfo, buildTranscript, buildBasicMinutes };
