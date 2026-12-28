/* ═══════════════════════════════════════════════════════════════════════
   동네톡 프로필 확장(나이·성별·한 줄 소개) · 성별 필터 · 아바타 초기화/복원 · 로그인 전용 방 만들기
   자동 검증 — 외부 의존성 없음
   실행: node tests/profile-fields.test.js   (dtalk-server 폴더에서 또는 어디서든)
   · 임시 DATA_DIR + 임시 PORT 로 실제 server.js 를 띄워 HTTP 로 검증한다
   · 비로그인 POST /api/rooms · POST /api/talks/:id/room → 401 login_required
   · PUT /api/profile: age(14~99 정수)·gender(M/F)·bio(80자·금칙어/사기 검사), 빈 값으로 초기화
   · host / 메시지 / 토크 / 댓글에 age·gender·bio 만 노출 (email·google_sub·toss_anon_key 비노출)
   · GET /api/rooms · /api/bootstrap · /api/areas/:key/rooms 의 ?gender=M|F 필터
   · clearPhoto / photo:null → avatar_url NULL + 내 방 host_photo 전파, restoreGooglePhoto → google_avatar_url 복원
   · 관리자 state(회원·방 카드) age/gender/bio 표시용 필드
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const initSqlJs = require('sql.js');

const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(label + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''));
  console.log('  ✗ ' + label + (extra !== undefined ? '  ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''));
  return false;
}
function eq(actual, expected, label) {
  return ok(actual === expected, label, 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}
function section(t) { console.log('\n■ ' + t); }
async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

async function startServer(env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT, env: Object.assign({}, process.env, env), stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c.toString(); });
  child.stderr.on('data', (c) => { out += c.toString(); });
  const base = 'http://127.0.0.1:' + env.PORT;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error('server exited early code=' + child.exitCode + ': ' + out);
    try {
      const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1500) });
      if (r.ok) return { child, base, log: () => out };
    } catch (e) {}
    await sleep(100);
  }
  try { child.kill(); } catch (e) {}
  throw new Error('server did not start: ' + out);
}
function stopServer(srv) {
  return new Promise((resolve) => {
    if (!srv || !srv.child || srv.child.exitCode !== null) return resolve();
    srv.child.once('exit', () => resolve());
    try { srv.child.kill('SIGTERM'); } catch (e) { resolve(); }
    setTimeout(() => { try { srv.child.kill('SIGKILL'); } catch (e) {} resolve(); }, 3000);
  });
}

function client(base) {
  const c = { token: '', user: null };
  c.req = async function (method, url, body) {
    const headers = {};
    if (c.token) headers.Authorization = 'Bearer ' + c.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data = {}; try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { _raw: text }; }
    return { status: r.status, data };
  };
  return c;
}

async function openDb(file) {
  const SQL = await initSqlJs({ locateFile: (f) => path.join(ROOT, 'node_modules', 'sql.js', 'dist', f) });
  const db = new SQL.Database(new Uint8Array(fs.readFileSync(file)));
  const all = (sql, params) => {
    const st = db.prepare(sql);
    try { if (params) st.bind(params); const rows = []; while (st.step()) rows.push(st.getAsObject()); return rows; }
    finally { st.free(); }
  };
  const one = (sql, params) => all(sql, params)[0] || null;
  const run = (sql, params) => db.run(sql, params || []);
  const save = () => fs.writeFileSync(file, Buffer.from(db.export()));
  return { db, all, one, run, save };
}

function hasPrivateKeys(obj, label) {
  if (!obj || typeof obj !== 'object') return ok(false, label + ' 객체 있음', obj);
  const keys = Object.keys(obj);
  const bad = keys.filter((k) => /email|google_sub|toss_anon_key|session|password/i.test(k));
  return ok(bad.length === 0, label + ' 비공개 키 없음', bad);
}

const PHOTO_A = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AKwA/9k=';
const GOOGLE_PHOTO = 'https://lh3.googleusercontent.com/a/owner-google-photo=s96-c';

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-profile-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbFile = path.join(dataDir, 'dongnetalk.sqlite');
  const port = await freePort();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('\n테스트 서버: ' + base + ' · DATA_DIR=' + dataDir);

  try {
    const code = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();
    ok(code.length > 0, '임시 DATA_DIR 에 admin-code.txt 생성');

    /* ── 1. 비로그인(게스트) 방 만들기 차단 ───────────────────────── */
    section('1. 로그인한 회원만 방 만들기 (게스트 401)');
    const anon = client(base);
    let r = await anon.req('POST', '/api/rooms', { title: '게스트 방', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 401, '게스트 POST /api/rooms → 401');
    eq(r.data.error, 'login_required', '게스트 POST /api/rooms → login_required');

    /* ── 계정 준비 ─────────────────────────────────────────────── */
    section('계정 준비 (관리자 · 남성 방장 · 여성 방장 · 미설정 회원)');
    const admin = client(base);
    r = await admin.req('POST', '/api/auth/local', { nickname: '프로필관리자', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입 성공');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드로 관리자 권한 활성화');
    admin.user = r.data.user;

    const male = client(base);
    r = await male.req('POST', '/api/auth/local', {
      nickname: '남성방장', areaKey: 'cheonan-seobuk', age: 32, gender: 'M', bio: '주말에 산책해요', tags: ['산책']
    });
    eq(r.status, 200, '남성 회원 가입(나이·성별·소개 포함) 성공');
    eq(r.data.user.age, 32, '가입 응답 user.age === 32');
    eq(r.data.user.gender, 'M', '가입 응답 user.gender === M');
    eq(r.data.user.bio, '주말에 산책해요', '가입 응답 user.bio 저장');
    male.token = r.data.token; male.user = r.data.user;

    const female = client(base);
    r = await female.req('POST', '/api/auth/local', {
      nickname: '여성방장', areaKey: 'cheonan-seobuk', age: 29, gender: 'F', bio: '카페 좋아해요'
    });
    eq(r.status, 200, '여성 회원 가입 성공');
    eq(r.data.user.gender, 'F', '가입 응답 user.gender === F');
    female.token = r.data.token; female.user = r.data.user;

    const neutral = client(base);
    r = await neutral.req('POST', '/api/auth/local', { nickname: '미설정회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '미설정 회원 가입 성공');
    eq(r.data.user.age, null, '미설정 회원 age null');
    eq(r.data.user.gender, null, '미설정 회원 gender null');
    eq(r.data.user.bio, null, '미설정 회원 bio null');
    neutral.token = r.data.token; neutral.user = r.data.user;

    // 가입 시 잘못된 나이/성별도 거절
    r = await anon.req('POST', '/api/auth/local', { nickname: '나이오류', areaKey: 'cheonan-seobuk', age: 5 });
    eq(r.status, 400, '가입 age 5 → 400'); eq(r.data.error, 'invalid_age', '가입 age 5 → invalid_age');
    r = await anon.req('POST', '/api/auth/local', { nickname: '성별오류', areaKey: 'cheonan-seobuk', gender: 'X' });
    eq(r.status, 400, '가입 gender X → 400'); eq(r.data.error, 'invalid_gender', '가입 gender X → invalid_gender');

    /* ── 2. 프로필 입력 검증 ───────────────────────────────────── */
    section('2. PUT /api/profile — 나이 14~99 · 성별 M/F · 소개 80자·금칙어/사기 검사');
    for (const bad of [5, 150, 13, 100, 29.5, 'abc', true, { n: 30 }]) {
      r = await male.req('PUT', '/api/profile', { age: bad });
      eq(r.status, 400, '잘못된 나이 ' + JSON.stringify(bad) + ' → 400');
      eq(r.data.error, 'invalid_age', '잘못된 나이 ' + JSON.stringify(bad) + ' → invalid_age');
    }
    r = await male.req('PUT', '/api/profile', { age: 14 });
    eq(r.status, 200, '나이 하한 14 → 200'); eq(r.data.user.age, 14, '나이 14 저장');
    r = await male.req('PUT', '/api/profile', { age: 99 });
    eq(r.status, 200, '나이 상한 99 → 200'); eq(r.data.user.age, 99, '나이 99 저장');
    r = await male.req('PUT', '/api/profile', { age: '32' });
    eq(r.status, 200, '문자열 나이 "32" → 200'); eq(r.data.user.age, 32, '문자열 나이 32 정수 저장');

    for (const bad of ['X', 'male', 'female', 'm', 'f', 1, true]) {
      r = await male.req('PUT', '/api/profile', { gender: bad });
      eq(r.status, 400, '잘못된 성별 ' + JSON.stringify(bad) + ' → 400');
      eq(r.data.error, 'invalid_gender', '잘못된 성별 ' + JSON.stringify(bad) + ' → invalid_gender');
    }
    r = await male.req('PUT', '/api/profile', { gender: 'F' });
    eq(r.status, 200, '성별 F 저장'); eq(r.data.user.gender, 'F', '성별 F 반영');
    r = await male.req('PUT', '/api/profile', { gender: 'M' });
    eq(r.status, 200, '성별 M 복원'); eq(r.data.user.gender, 'M', '성별 M 반영');

    // 80자 초과는 80자로 잘라 저장
    const longBio = '가나다라마바사아자차'.repeat(12); // 120자
    r = await male.req('PUT', '/api/profile', { bio: longBio });
    eq(r.status, 200, '소개 120자 → 200');
    eq(String(r.data.user.bio).length, 80, '소개는 80자로 잘려 저장');
    eq(r.data.user.bio, longBio.slice(0, 80), '소개 앞 80자와 일치');
    r = await male.req('PUT', '/api/profile', { bio: '  산책   좋아해요 \n 커피도  ' });
    eq(r.status, 200, '소개 공백 정리 → 200');
    eq(r.data.user.bio, '산책 좋아해요 커피도', '줄바꿈·연속 공백이 한 칸으로 정리');

    // 금칙어 검사
    r = await admin.req('POST', '/api/admin/settings/banned-words', { words: ['금칙어테스트'] });
    eq(r.status, 200, '관리자 금칙어 추가');
    r = await male.req('PUT', '/api/profile', { bio: '여기에 금칙어테스트 들어감' });
    eq(r.status, 400, '금칙어 포함 소개 → 400');
    eq(r.data.error, 'banned_word', '금칙어 포함 소개 → banned_word');
    // 사기 패턴 검사 (텔레그램 유도)
    r = await male.req('PUT', '/api/profile', { bio: '텔레그램으로 연락 주세요' });
    eq(r.status, 400, '사기 패턴 포함 소개 → 400');
    eq(r.data.error, 'scam_suspected', '사기 패턴 포함 소개 → scam_suspected');
    // 거절된 요청은 기존 소개를 바꾸지 않는다
    r = await male.req('GET', '/api/auth/me');
    eq(r.data.user.bio, '산책 좋아해요 커피도', '거절된 소개는 기존 값을 유지');
    eq(r.data.user.age, 32, '거절된 요청 후 나이 유지');
    eq(r.data.user.gender, 'M', '거절된 요청 후 성별 유지');

    // 닉네임 1자 거절 / 정상 저장
    r = await male.req('PUT', '/api/profile', { nickname: '가' });
    eq(r.status, 400, '닉네임 1자 → 400'); eq(r.data.error, 'invalid_nickname', '닉네임 1자 → invalid_nickname');
    r = await male.req('PUT', '/api/profile', { bio: '주말에 산책해요' });
    eq(r.status, 200, '소개 정상 복원');

    // 초기화(지우기)
    r = await neutral.req('PUT', '/api/profile', { age: 40, gender: 'F', bio: '잠시 소개' });
    eq(r.status, 200, '미설정 회원에 값 저장');
    r = await neutral.req('PUT', '/api/profile', { age: null, gender: '', bio: '' });
    eq(r.status, 200, 'age null · gender 빈값 · bio 빈값 → 200');
    eq(r.data.user.age, null, 'age null 로 초기화');
    eq(r.data.user.gender, null, 'gender null 로 초기화');
    eq(r.data.user.bio, null, 'bio null 로 초기화');
    r = await neutral.req('PUT', '/api/profile', { age: 33, gender: 'M', bio: '다시 채움' });
    r = await neutral.req('PUT', '/api/profile', { age: '', gender: null, bio: null });
    eq(r.status, 200, 'age 빈문자열 · gender null · bio null → 200');
    eq(r.data.user.age, null, 'age 빈문자열도 null');
    eq(r.data.user.gender, null, 'gender null');
    eq(r.data.user.bio, null, 'bio null');

    await sleep(260);
    let od = await openDb(dbFile);
    let row = od.one('SELECT age, gender, bio FROM users WHERE id = ?', [neutral.user.id]);
    ok(row && row.age === null && row.gender === null && row.bio === null, 'DB users 행: age/gender/bio 모두 NULL', row);
    od.db.close();

    /* ── 3. 로그인 전용 talk → 방 만들기 ────────────────────────── */
    section('3. 토크에서 방 만들기 — 게스트 401, 회원 201');
    r = await male.req('POST', '/api/talks', { areaKey: 'cheonan-seobuk', title: '같이 산책', text: '저녁에 산책하실 분', tags: ['산책'] });
    eq(r.status, 201, '회원이 토크 작성');
    const talkId = r.data.talk.id;
    eq(r.data.talk.gender, 'M', '토크 작성자 gender 노출');
    eq(r.data.talk.age, 32, '토크 작성자 age 노출');
    eq(r.data.talk.bio, '주말에 산책해요', '토크 작성자 bio 노출');
    hasPrivateKeys(r.data.talk, '토크 뷰');
    r = await anon.req('POST', '/api/talks/' + talkId + '/room', {});
    eq(r.status, 401, '게스트 POST /api/talks/:id/room → 401');
    eq(r.data.error, 'login_required', '게스트 talk 방 만들기 → login_required');
    r = await female.req('POST', '/api/talks/' + talkId + '/room', {});
    eq(r.status, 201, '여성 회원이 토크로 방 만들기 → 201');
    const talkRoom = r.data.room;
    eq(talkRoom.host.gender, 'F', '토크로 만든 방 host.gender === F');
    eq(talkRoom.host.age, 29, '토크로 만든 방 host.age === 29');

    // 댓글 메타데이터
    r = await female.req('POST', '/api/talks/' + talkId + '/comments', { text: '저도 갈게요' });
    eq(r.status, 201, '토크 댓글 작성');
    eq(r.data.comment.gender, 'F', '댓글 작성자 gender 노출');
    hasPrivateKeys(r.data.comment, '토크 댓글 뷰');

    /* ── 4. 방 host 메타데이터 · 비공개 필드 비노출 ──────────────── */
    section('4. 방 host 메타데이터(age·gender·bio·tags) · email/google_sub 비노출');
    r = await male.req('POST', '/api/rooms', { title: '남자 산책방', intro: '같이 걸어요', cat: '운동/산책', areaKey: 'cheonan-seobuk', tags: ['산책'] });
    eq(r.status, 201, '남성 회원이 방 생성');
    const roomM = r.data.room;
    eq(roomM.host.uid, male.user.id, 'host.uid === 방장 id');
    eq(roomM.host.nick, '남성방장', 'host.nick 노출');
    eq(roomM.host.age, 32, 'host.age === 32');
    eq(roomM.host.gender, 'M', 'host.gender === M');
    eq(roomM.host.bio, '주말에 산책해요', 'host.bio 노출');
    ok(Array.isArray(roomM.host.tags) && roomM.host.tags.indexOf('산책') !== -1, 'host.tags 관심사 노출', roomM.host.tags);
    hasPrivateKeys(roomM.host, '방 생성 응답 host');
    ok(!('email' in roomM.host) && !('google_sub' in roomM.host) && !('toss_anon_key' in roomM.host), 'host 에 email·google_sub·toss_anon_key 키 없음');

    r = await female.req('POST', '/api/rooms', { title: '여자 카페방', intro: '수다 떨어요', cat: '맛집/카페', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '여성 회원이 방 생성');
    const roomF = r.data.room;
    eq(roomF.host.gender, 'F', '여성 방 host.gender === F');
    eq(roomF.host.age, 29, '여성 방 host.age === 29');

    r = await neutral.req('POST', '/api/rooms', { title: '성별 미설정 방', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '미설정 회원이 방 생성');
    const roomN = r.data.room;
    eq(roomN.host.gender, null, '미설정 방 host.gender === null');
    eq(roomN.host.age, null, '미설정 방 host.age === null');

    // 방 상세
    r = await anon.req('GET', '/api/rooms/' + roomM.id);
    eq(r.status, 200, '방 상세 200');
    eq(r.data.room.host.gender, 'M', '방 상세 host.gender === M');
    hasPrivateKeys(r.data.room.host, '방 상세 host');

    /* ── 5. 성별 필터 (?gender=M|F) — rooms · bootstrap · areas ──── */
    section('5. 방 성별 필터 ?gender=M|F (rooms · bootstrap · areas/rooms)');
    r = await anon.req('GET', '/api/rooms?area=cheonan-seobuk');
    eq(r.status, 200, 'GET /api/rooms 200');
    let ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomM.id) !== -1 && ids.indexOf(roomF.id) !== -1 && ids.indexOf(roomN.id) !== -1, '전체: 남·여·미설정 방 모두 포함', ids);
    r = await anon.req('GET', '/api/rooms?area=cheonan-seobuk&gender=M');
    ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomM.id) !== -1, '?gender=M → 남성 방 포함', ids);
    ok(ids.indexOf(roomF.id) === -1 && ids.indexOf(roomN.id) === -1, '?gender=M → 여성·미설정 방 제외', ids);
    ok(r.data.rooms.every((x) => x.host && x.host.gender === 'M'), '?gender=M 모든 방 host.gender === M');
    r = await anon.req('GET', '/api/rooms?area=cheonan-seobuk&gender=F');
    ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomF.id) !== -1, '?gender=F → 여성 방 포함', ids);
    ok(ids.indexOf(roomM.id) === -1 && ids.indexOf(roomN.id) === -1, '?gender=F → 남성·미설정 방 제외', ids);
    r = await anon.req('GET', '/api/rooms?area=cheonan-seobuk&gender=X');
    ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomM.id) !== -1 && ids.indexOf(roomF.id) !== -1 && ids.indexOf(roomN.id) !== -1, '?gender=X 잘못된 값은 전체로 처리', ids);

    r = await anon.req('GET', '/api/areas/cheonan-seobuk/rooms?gender=F');
    ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomF.id) !== -1 && ids.indexOf(roomM.id) === -1, '/api/areas/:key/rooms?gender=F 필터', ids);

    r = await anon.req('GET', '/api/bootstrap?area=cheonan-seobuk&gender=M');
    ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomM.id) !== -1 && ids.indexOf(roomF.id) === -1 && ids.indexOf(roomN.id) === -1, 'bootstrap?gender=M 필터', ids);
    r = await anon.req('GET', '/api/bootstrap?area=cheonan-seobuk&gender=F');
    ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomF.id) !== -1 && ids.indexOf(roomM.id) === -1 && ids.indexOf(roomN.id) === -1, 'bootstrap?gender=F 필터', ids);
    r = await anon.req('GET', '/api/bootstrap?area=cheonan-seobuk');
    ids = r.data.rooms.map((x) => x.id);
    ok(ids.indexOf(roomM.id) !== -1 && ids.indexOf(roomF.id) !== -1 && ids.indexOf(roomN.id) !== -1, 'bootstrap 전체 필터 없음', ids);

    /* ── 6. 메시지 뷰 메타데이터 ────────────────────────────────── */
    section('6. 메시지 뷰 age·gender·bio 노출 (email/google_sub 비노출)');
    r = await male.req('POST', '/api/rooms/' + roomM.id + '/messages', { text: '안녕하세요 산책방입니다' });
    eq(r.status, 201, '남성 방장이 메시지 전송');
    eq(r.data.message.gender, 'M', '전송 응답 메시지 gender === M');
    eq(r.data.message.age, 32, '전송 응답 메시지 age === 32');
    eq(r.data.message.bio, '주말에 산책해요', '전송 응답 메시지 bio');
    hasPrivateKeys(r.data.message, '메시지 뷰');

    r = await anon.req('GET', '/api/rooms/' + roomM.id + '/messages');
    eq(r.status, 200, '메시지 목록 조회 200');
    const msg = (r.data.messages || []).find((m) => m.text === '안녕하세요 산책방입니다');
    ok(!!msg, '메시지 존재');
    if (msg) {
      eq(msg.gender, 'M', '메시지 목록 gender === M');
      eq(msg.age, 32, '메시지 목록 age === 32');
      eq(msg.bio, '주말에 산책해요', '메시지 목록 bio');
      hasPrivateKeys(msg, '메시지 목록 항목');
    }
    eq(r.data.room.lastMessage && r.data.room.lastMessage.gender, 'M', '방 lastMessage gender === M');
    hasPrivateKeys(r.data.room.lastMessage, '방 lastMessage');

    // 프로필 수정(성별 변경)이 기존 방 host 응답에 즉시 반영되는지
    r = await neutral.req('PUT', '/api/profile', { age: 27, gender: 'F', bio: '성별 바꿈' });
    eq(r.status, 200, '미설정 회원 성별 F 로 변경');
    r = await anon.req('GET', '/api/rooms/' + roomN.id);
    eq(r.data.room.host.gender, 'F', '성별 변경 후 방 host.gender === F');
    eq(r.data.room.host.age, 27, '성별 변경 후 방 host.age === 27');
    // 되돌리기
    await neutral.req('PUT', '/api/profile', { age: null, gender: null, bio: null });

    /* ── 7. 아바타 사진 등록 · 초기화 · 구글 사진 복원 ────────────── */
    section('7. 아바타 clearPhoto · photo:null · restoreGooglePhoto');
    r = await male.req('PUT', '/api/profile', { photo: PHOTO_A });
    eq(r.status, 200, '프로필 사진 등록 200');
    eq(r.data.user.photo, PHOTO_A, 'user.photo 에 저장');
    r = await anon.req('GET', '/api/rooms/' + roomM.id);
    eq(r.data.room.host.photo, PHOTO_A, '내 방 host.photo 에 사진 반영');

    r = await male.req('PUT', '/api/profile', { clearPhoto: true });
    eq(r.status, 200, 'clearPhoto:true → 200');
    eq(r.data.user.photo, null, 'clearPhoto 후 user.photo null');
    eq(r.data.user.avatar_url, null, 'clearPhoto 후 avatar_url null');
    r = await anon.req('GET', '/api/rooms/' + roomM.id);
    eq(r.data.room.host.photo, null, 'clearPhoto 후 방 host.photo 도 null');

    r = await male.req('PUT', '/api/profile', { photo: PHOTO_A });
    eq(r.status, 200, '사진 다시 등록');
    r = await male.req('PUT', '/api/profile', { photo: null });
    eq(r.status, 200, 'photo:null → 200');
    eq(r.data.user.photo, null, 'photo:null 후 user.photo null');
    r = await anon.req('GET', '/api/rooms/' + roomM.id);
    eq(r.data.room.host.photo, null, 'photo:null 후 방 host.photo null');

    // 구글 사진이 없으면 복원 거절
    r = await male.req('PUT', '/api/profile', { restoreGooglePhoto: true });
    eq(r.status, 400, 'google_avatar_url 없을 때 restoreGooglePhoto → 400');
    eq(r.data.error, 'google_photo_unavailable', 'google_photo_unavailable 오류');

    // 서버 중지 → DB 에 google_avatar_url 기록 → 같은 DATA_DIR 로 재시작 (마이그레이션 멱등성 겸증)
    await sleep(260);
    await stopServer(srv);
    od = await openDb(dbFile);
    od.run('UPDATE users SET google_avatar_url = ? WHERE id = ?', [GOOGLE_PHOTO, male.user.id]);
    od.save();
    od.db.close();

    srv = await startServer(env);
    const base2 = srv.base;
    // 기존 세션 토큰 그대로 사용 가능해야 한다
    const male2 = client(base2); male2.token = male.token; male2.user = male.user;
    const anon2 = client(base2);

    r = await male2.req('GET', '/api/auth/me');
    eq(r.status, 200, '재시작 후 기존 세션 유지');
    eq(r.data.user.age, 32, '재시작 후 age 유지');
    eq(r.data.user.gender, 'M', '재시작 후 gender 유지');
    eq(r.data.user.bio, '주말에 산책해요', '재시작 후 bio 유지');
    eq(r.data.user.google_avatar_url, GOOGLE_PHOTO, '재시작 후 google_avatar_url 노출(본인)');

    r = await male2.req('PUT', '/api/profile', { restoreGooglePhoto: true });
    eq(r.status, 200, 'restoreGooglePhoto:true → 200');
    eq(r.data.user.photo, GOOGLE_PHOTO, 'user.photo 가 google_avatar_url 로 복원');
    eq(r.data.user.google_avatar_url, GOOGLE_PHOTO, 'google_avatar_url 유지');
    r = await anon2.req('GET', '/api/rooms/' + roomM.id);
    eq(r.data.room.host.photo, GOOGLE_PHOTO, '방 host.photo 도 구글 사진으로 복원');
    hasPrivateKeys(r.data.room.host, '복원 후 방 host');

    await sleep(260);
    od = await openDb(dbFile);
    row = od.one('SELECT avatar_url, google_avatar_url, age, gender, bio FROM users WHERE id = ?', [male.user.id]);
    eq(row && row.avatar_url, GOOGLE_PHOTO, 'DB avatar_url === google_avatar_url');
    eq(row && row.google_avatar_url, GOOGLE_PHOTO, 'DB google_avatar_url 보존');
    ok(row && row.age === 32 && row.gender === 'M' && row.bio === '주말에 산책해요', 'DB 프로필 필드 유지 (재시작 멱등)', row);
    od.db.close();

    r = await male2.req('PUT', '/api/profile', { clearPhoto: true });
    eq(r.status, 200, '복원 후 다시 clearPhoto → 200');
    eq(r.data.user.photo, null, '다시 기본 아바타로 초기화');

    // 다른 회원 뷰(host)에 email·google_avatar_url 등 비공개 필드가 없는지
    r = await anon2.req('GET', '/api/rooms?area=cheonan-seobuk');
    const hostM2 = (r.data.rooms.find((x) => x.id === roomM.id) || {}).host;
    ok(hostM2 && !('email' in hostM2) && !('google_sub' in hostM2) && !('google_avatar_url' in hostM2) && !('toss_anon_key' in hostM2), '방 목록 host 에 비공개 필드 없음', hostM2);

    /* ── 7-2. 시작 시 google_avatar_url 백필(컬럼 추가 전 구글 회원) ── */
    section('7-2. 시작 시 google_avatar_url 백필 · 커스텀 사진은 건드리지 않음');
    await sleep(260);
    await stopServer(srv);
    od = await openDb(dbFile);
    const tsFar = Date.now() + 7 * 24 * 3600 * 1000;
    const insUser = "INSERT INTO users(id, google_sub, email, nickname, avatar_url, google_avatar_url, interest_tags, area_key, onboarded_at, role, status, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)";
    od.run(insUser, ['ug_backfill1', 'gsub-backfill-1', 'backfill1@example.com', '백필회원', GOOGLE_PHOTO, null, '[]', 'cheonan-seobuk', tsFar, 'user', 'active', tsFar, tsFar]);
    od.run(insUser, ['ug_backfill2', 'gsub-backfill-2', 'backfill2@example.com', '커스텀회원', PHOTO_A, null, '[]', 'cheonan-seobuk', tsFar, 'user', 'active', tsFar, tsFar]);
    od.run(insUser, ['ul_backfill3', null, null, '로컬회원', GOOGLE_PHOTO, null, '[]', 'cheonan-seobuk', tsFar, 'user', 'active', tsFar, tsFar]);
    od.run('INSERT INTO sessions(id, user_id, created_at, expires_at) VALUES (?,?,?,?)', ['sid-backfill-1', 'ug_backfill1', tsFar, tsFar]);
    od.save();
    od.db.close();

    srv = await startServer(env);
    const backfillClient = client(base2); backfillClient.token = 'sid-backfill-1';
    r = await backfillClient.req('GET', '/api/auth/me');
    eq(r.status, 200, '백필 회원 세션으로 /api/auth/me 200');
    eq(r.data.user.google_avatar_url, GOOGLE_PHOTO, '재시작 백필: avatar_url(https) → google_avatar_url 채움');
    eq(r.data.user.photo, GOOGLE_PHOTO, '백필 후 photo 유지');

    await sleep(320);
    od = await openDb(dbFile);
    const bf1 = od.one('SELECT google_avatar_url FROM users WHERE id = ?', ['ug_backfill1']);
    const bf2 = od.one('SELECT google_avatar_url, avatar_url FROM users WHERE id = ?', ['ug_backfill2']);
    const bf3 = od.one('SELECT google_avatar_url FROM users WHERE id = ?', ['ul_backfill3']);
    eq(bf1 && bf1.google_avatar_url, GOOGLE_PHOTO, 'DB: 구글 회원 google_avatar_url 백필 완료');
    ok(bf2 && bf2.google_avatar_url === null && bf2.avatar_url === PHOTO_A, 'DB: 커스텀 사진(data:) 회원은 백필하지 않음', bf2);
    ok(bf3 && bf3.google_avatar_url === null, 'DB: 비구글 회원은 백필하지 않음', bf3);
    od.db.close();

    /* ── 8. 관리자 state — 회원·방 카드 age/gender/bio ───────────── */
    section('8. 관리자 state 회원·방 카드 age/gender/bio');
    const admin2 = client(base2); admin2.token = admin.token; admin2.user = admin.user;
    r = await admin2.req('GET', '/api/admin/state');
    eq(r.status, 200, '관리자 state 200');
    const mem = (r.data.state.serverMembers || []).find((x) => x.userId === male.user.id);
    ok(!!mem, '관리자 회원 목록에 남성 회원 있음');
    if (mem) {
      eq(mem.age, 32, '관리자 회원 age === 32');
      eq(mem.gender, 'M', '관리자 회원 gender === M');
      eq(mem.bio, '주말에 산책해요', '관리자 회원 bio');
    }
    const aroom = (r.data.state.rooms || []).find((x) => x.id === roomM.id);
    ok(!!aroom, '관리자 방 목록에 남성 방 있음');
    if (aroom) {
      eq(aroom.hostAge, 32, '관리자 방 hostAge === 32');
      eq(aroom.hostGender, 'M', '관리자 방 hostGender === M');
      eq(aroom.hostBio, '주말에 산책해요', '관리자 방 hostBio');
    }

    /* ── 9. 정적 파일 · 프론트 가드 ─────────────────────────────── */
    section('9. 정적 자산 버전 · 프론트 로그인 가드 문구');
    let html = '';
    { const rr = await fetch(base2 + '/'); html = await rr.text(); eq(rr.status, 200, 'GET / 200'); }
    ok(html.includes('app.js?v=20261228-6'), 'index → app.js?v=20261228-6');
    ok(html.includes('styles.css?v=20261228-6'), 'index → styles.css?v=20261228-6');
    ok(html.includes('id="gender-filter"'), 'index 에 성별 필터 칩 포함');
    ok(html.includes('data-gender="M"') && html.includes('data-gender="F"'), 'index 에 남자방/여자방 칩 포함');
    ok(html.includes('id="profile-age-input"') && html.includes('id="profile-bio-input"') && html.includes('id="profile-gender"'), 'index 에 내 정보 나이·성별·소개 입력 포함');
    ok(html.includes('id="welcome-age"') && html.includes('id="welcome-gender"') && html.includes('id="welcome-bio"'), 'index 에 시작하기 나이·성별·소개 입력 포함');
    ok(html.includes('id="btn-avatar-google"') && html.includes('id="welcome-photo-google"'), 'index 에 구글 사진 복원 버튼 포함');
    ok(html.includes('기본 아바타로 초기화'), 'index 에 기본 아바타로 초기화 버튼 포함');
    ok(html.includes('id="sheet-roominfo"'), 'index 에 방 정보 시트 포함');

    let ajs = '';
    { const rr = await fetch(base2 + '/app.js'); ajs = await rr.text(); eq(rr.status, 200, 'GET /app.js 200'); }
    ok(ajs.includes('방 만들기는 로그인한 회원만 이용할 수 있어요'), 'app.js 에 로그인 전용 방 만들기 안내 문구 포함');
    ok(ajs.includes('restoreGooglePhoto') && ajs.includes('clearPhoto'), 'app.js 에 아바타 초기화·구글 사진 복원 호출 포함');
    ok(ajs.includes('gender-filter') && ajs.includes('남자방'), 'app.js 에 성별 필터 처리 포함');
    ok(ajs.includes('inp.value = \'\''), 'app.js 아바타 선택 후 파일 입력값 초기화(재선택 가능)');
    ok(ajs.includes('pickFreshFile') && ajs.includes("document.createElement('input')"), 'app.js 파일 선택(아바타·첨부)을 누를 때마다 새 input 으로 연다');
    ok(/id="avatar-input"[^>]*class="file-pick-hidden"/.test(html) && !/id="avatar-input"[^>]*\shidden(\s|>)/.test(html), 'avatar-input 은 display:none(hidden) 대신 화면 밖 file-pick-hidden');
    ok(html.indexOf('id="avatar-input"') !== -1 && html.indexOf('id="file-input-image"') !== -1, '아바타·첨부 파일 input 유지');

    let sw = '';
    { const rr = await fetch(base2 + '/sw.js'); sw = await rr.text(); eq(rr.status, 200, 'GET /sw.js 200'); }
    ok(sw.includes("dongnetalk-v32"), 'sw.js 캐시 dongnetalk-v32');

    let ahtml = '';
    { const rr = await fetch(base2 + '/admin'); ahtml = await rr.text(); eq(rr.status, 200, 'GET /admin 200'); }
    ok(ahtml.includes('admin.js?v=20261228-6'), '/admin → admin.js?v=20261228-6');
    ok(ahtml.includes('admin.css?v=20261228-6'), '/admin → admin.css?v=20261228-6');
    let adminJs = '';
    { const rr = await fetch(base2 + '/admin.js'); adminJs = await rr.text(); }
    ok(adminJs.includes('gender-m') && adminJs.includes('gender-f'), 'admin.js 에 성별 배지 클래스 포함');

    await stopServer(srv);
    srv = null;
  } finally {
    if (srv) await stopServer(srv);
  }

  console.log('\n────────────────────────────────────────');
  console.log('통과 ' + pass + ' · 실패 ' + fail);
  if (fail) {
    console.log('실패 목록:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exitCode = 1;
  } else {
    console.log('모든 프로필·성별 필터·아바타 테스트 통과 ✅');
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
