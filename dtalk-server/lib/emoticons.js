/* ═══════════════════════════════════════════════════════════════════════
   동네톡 이모티콘(스티커) 허용 목록 — 서버·프론트(public/app.js)가 같은 id 를 쓴다.
   · 메시지는 msg_type = 'emoticon', body = '😊 안녕하세요!' 형태로 저장한다.
   · 클라이언트가 임의의 HTML/스크립트를 넣지 못하도록 서버는 이 목록의 id 만
     신뢰하고, 직접 emoji·label 을 보낼 때는 server.js 의 parseEmoticonInput 이
     단일 이모지(≤16자)·짧은 문구(≤20자)인지 검증한다.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const CATEGORIES = [
  {
    key: '인사',
    items: [
      { id: 'hello', emoji: '😊', label: '안녕하세요!' },
      { id: 'hi', emoji: '👋', label: '반가워요!' },
      { id: 'morning', emoji: '🌅', label: '좋은 아침!' },
      { id: 'bye', emoji: '👋', label: '잘 가요!' },
      { id: 'welcome', emoji: '🙌', label: '어서 오세요!' },
      { id: 'night', emoji: '🌙', label: '좋은 밤 되세요' },
      { id: 'bow', emoji: '🙇', label: '감사합니다' },
      { id: 'hug', emoji: '🤗', label: '환영해요' }
    ]
  },
  {
    key: '웃음',
    items: [
      { id: 'lol', emoji: '😂', label: 'ㅋㅋㅋ' },
      { id: 'funny', emoji: '🤣', label: '배꼽 빠지겠어요' },
      { id: 'smile', emoji: '😄', label: '기분 좋아요' },
      { id: 'wink', emoji: '😉', label: '알겠죠?' },
      { id: 'smirk', emoji: '😏', label: '그쵸?' },
      { id: 'rofl', emoji: '🤪', label: 'ㅋㅋㅋㅋ' },
      { id: 'grin', emoji: '😁', label: '히히' },
      { id: 'sweat', emoji: '😅', label: '아하하' }
    ]
  },
  {
    key: '공감',
    items: [
      { id: 'thanks', emoji: '🙏', label: '고마워요!' },
      { id: 'love', emoji: '❤️', label: '최고예요!' },
      { id: 'clap', emoji: '👏', label: '짝짝짝' },
      { id: 'moved', emoji: '🥹', label: '감동이에요' },
      { id: 'sad', emoji: '😢', label: '힘내요' },
      { id: 'cheer', emoji: '💪', label: '화이팅!' },
      { id: 'fire', emoji: '🔥', label: '멋져요!' },
      { id: 'thumbs', emoji: '👍', label: '좋아요!' }
    ]
  },
  {
    key: '생활',
    items: [
      { id: 'coffee', emoji: '☕', label: '한잔해요' },
      { id: 'food', emoji: '🍜', label: '맛집 가요' },
      { id: 'walk', emoji: '🚶', label: '산책할까요?' },
      { id: 'rain', emoji: '☔', label: '비 오네요' },
      { id: 'sunny', emoji: '☀️', label: '날씨 좋아요' },
      { id: 'dog', emoji: '🐶', label: '강아지 귀여워' },
      { id: 'beer', emoji: '🍺', label: '한잔!' },
      { id: 'party', emoji: '🎉', label: '모여요!' }
    ]
  }
];

const ALL = [];
const BY_ID = {};
CATEGORIES.forEach((c) => c.items.forEach((it) => {
  if (BY_ID[it.id]) throw new Error('duplicate emoticon id: ' + it.id);
  BY_ID[it.id] = { id: it.id, cat: c.key, emoji: it.emoji, label: it.label };
  ALL.push(BY_ID[it.id]);
}));

module.exports = { CATEGORIES, ALL, BY_ID };
