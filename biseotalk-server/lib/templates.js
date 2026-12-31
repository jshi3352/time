'use strict';

/**
 * 비서톡 방 템플릿 4종 + 자유 방.
 * 템플릿은 "역할 안내 · 시스템 안내"만 준비한다. 가짜 AI 응답은 만들지 않는다.
 */
const TEMPLATES = [
  {
    id: 'travel',
    emoji: '✈️',
    name: '여행 계획',
    defaultTitle: '우리 여행 계획',
    tagline: '일정 · 예산 · 준비물을 함께 정리해요',
    roles: ['일정짜기', '예산/동선', '체크리스트'],
    guide: '가고 싶은 곳과 날짜를 말하면 역할을 나눠 AI 비서들과 여행 계획을 세워요.',
    systemHint: '이 방은 여행 계획을 세우는 방입니다. 일정·예산/동선·체크리스트 관점에서 도와주세요.',
  },
  {
    id: 'writing',
    emoji: '✍️',
    name: '글쓰기·기획',
    defaultTitle: '글쓰기·기획 방',
    tagline: '아이디어부터 초안, 퇴고까지',
    roles: ['아이디어', '초안 작성', '편집/정리'],
    guide: '쓰고 싶은 주제나 목적을 말하면 역할을 나눠 글을 완성해 가요.',
    systemHint: '이 방은 글쓰기·기획을 하는 방입니다. 아이디어·초안 작성·편집/정리 관점에서 도와주세요.',
  },
  {
    id: 'debate',
    emoji: '⚖️',
    name: '찬반 토론',
    defaultTitle: '찬반 토론 방',
    tagline: '양쪽 의견을 듣고 한 번에 정리',
    roles: ['찬성 의견', '반대 의견', '중립 정리'],
    guide: '찬성과 반대 입장을 각각 맡긴 뒤, 팀장 AI에게 중립적으로 정리하게 해 보세요.',
    systemHint: '이 방은 찬반 토론을 하는 방입니다. 찬성 의견·반대 의견·중립 정리 관점에서 도와주세요.',
  },
  {
    id: 'meeting',
    emoji: '💼',
    name: '업무 회의',
    defaultTitle: '업무 회의',
    tagline: '리서치 · 검토 · 회의록 요약',
    roles: ['리서치', '실무 검토', '회의록 요약'],
    guide: '안건을 말하면 리서치·실무 검토 의견을 모아 회의록으로 정리해요.',
    systemHint: '이 방은 업무 회의를 하는 방입니다. 리서치·실무 검토·회의록 요약 관점에서 도와주세요.',
  },
  {
    id: 'free',
    emoji: '💬',
    name: '자유 방',
    defaultTitle: '자유 방',
    tagline: '무엇이든 편하게 이야기해요',
    roles: ['자유롭게 도와주기'],
    guide: '주제에 상관없이 친구·AI 비서와 편하게 이야기하는 방이에요.',
    systemHint: '이 방은 자유롭게 이야기하는 방입니다.',
  },
];

const TEMPLATE_MAP = new Map(TEMPLATES.map((t) => [t.id, t]));

function getTemplate(id) {
  return TEMPLATE_MAP.get(id) || TEMPLATE_MAP.get('free');
}

/** 클라이언트에 내려줄 공개 정보 (시스템 프롬프트 제외) */
function publicTemplate(t) {
  return { id: t.id, emoji: t.emoji, name: t.name, defaultTitle: t.defaultTitle, tagline: t.tagline, roles: t.roles.slice(), guide: t.guide };
}

function publicTemplates() {
  return TEMPLATES.map(publicTemplate);
}

module.exports = { TEMPLATES, getTemplate, publicTemplate, publicTemplates };
