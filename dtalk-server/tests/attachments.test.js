/* ═══════════════════════════════════════════════════════════════════════
   동네톡 채팅방 사진·파일 첨부 + 이모티콘(스티커) 자동 검증 (외부 의존성 없음)
   실행: node tests/attachments.test.js
   · 임시 DATA_DIR + 임시 PORT 로 실제 server.js 를 띄워 HTTP·WebSocket 으로 검증
   · 업로드 권한(비로그인 401 · 비참여자 403), 사진 인라인 서빙(nosniff·캐시), 문서 attachment 헤더
   · 허용 확장자 거절(400), 용량 초과(413), 경로 탈출 차단(400/404), 방 삭제 시 data/uploads/<roomId>/ 정리
   · 이모티콘 msg_type='emoticon' 전송 · 허용 목록 검증 · 잘못된/비대 이모티콘 400 · WS 브로드캐스트 · 미리보기
   · 정적 자산 버전(app.js?v=20261228-3 · styles.css?v=20261228-3 · sw dongnetalk-v29)과 프론트 코드
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn } = require('child_process');
const initSqlJs = require('sql.js');
const WebSocket = require('ws');
const EMOTICONS = require('../lib/emoticons.js');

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
  /** 바이너리 응답(첨부 서빙) 확인용 */
  c.raw = async function (method, url, extraHeaders) {
    const headers = Object.assign({}, extraHeaders || {});
    if (c.token) headers.Authorization = 'Bearer ' + c.token;
    const r = await fetch(base + url, { method, headers });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, buf };
  };
  /** 업로드용 — JSON 문자열 본문을 그대로 보낸다 (큰 base64 포함) */
  c.upload = async function (roomId, payload) {
    const headers = { 'Content-Type': 'application/json' };
    if (c.token) headers.Authorization = 'Bearer ' + c.token;
    const r = await fetch(base + '/api/rooms/' + encodeURIComponent(roomId) + '/upload', {
      method: 'POST', headers, body: JSON.stringify(payload)
    });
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
  return { db, all, one };
}

function openWs(base, token) {
  return new Promise((resolve) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(token));
    const st = { hello: null, closed: null, events: [] };
    let done = false;
    const finish = () => { if (!done) { done = true; resolve({ ws, st }); } };
    ws.on('message', (buf) => {
      try {
        const m = JSON.parse(buf.toString('utf8'));
        st.events.push(m);
        if (m.type === 'hello' && !st.hello) { st.hello = m; finish(); }
      } catch (e) {}
    });
    ws.on('close', (code, reason) => { st.closed = { code, reason: String(reason || '') }; finish(); });
    ws.on('error', () => {});
    setTimeout(finish, 4000);
  });
}
async function waitEvent(st, pred, ms) {
  const until = Date.now() + (ms || 3000);
  while (Date.now() < until) { const hit = st.events.find(pred); if (hit) return hit; await sleep(40); }
  return null;
}

/* ── 실제 픽셀을 가진 작은 PNG 생성 (서버 매직바이트 검사 통과) ── */
function makePng(w, h, rgb) {
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < w; x++) {
      raw[y * stride + 1 + x * 3] = rgb[0];
      raw[y * stride + 2 + x * 3] = rgb[1];
      raw[y * stride + 3 + x * 3] = rgb[2];
    }
  }
  function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const body = Buffer.concat([t, data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE((zlib.crc32(body) >>> 0), 0);
    return Buffer.concat([len, body, crc]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}
function makeJpegStub(bytes) {
  const b = Buffer.alloc(bytes || 256, 0x11);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0;
  return b;
}
function makeGifStub() {
  const b = Buffer.alloc(64, 0x00);
  b.write('GIF89a', 0, 'ascii');
  return b;
}
function makeWebpStub() {
  const b = Buffer.alloc(64, 0x00);
  b.write('RIFF', 0, 'ascii'); b.write('WEBP', 8, 'ascii');
  return b;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-attach-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const uploadsDir = path.join(dataDir, 'uploads');
  const dbFile = path.join(dataDir, 'dongnetalk.sqlite');
  const port = await freePort();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('\n테스트 서버: ' + base + ' · DATA_DIR=' + dataDir);

  try {
    const code = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();
    ok(code.length > 0, '임시 DATA_DIR 에 admin-code.txt 생성');

    /* ── 계정·방 준비 ─────────────────────────────────────────── */
    section('계정·방 준비 (관리자 · 방장 · 참여자 · 비참여 회원 · 게스트)');
    const admin = client(base);
    let r = await admin.req('POST', '/api/auth/local', { nickname: '첨부관리자', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드 활성화');

    const owner = client(base);
    r = await owner.req('POST', '/api/auth/local', { nickname: '방장회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '방장 회원 가입');
    owner.token = r.data.token; owner.user = r.data.user;

    const member = client(base);
    r = await member.req('POST', '/api/auth/local', { nickname: '참여회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '참여 회원 가입');
    member.token = r.data.token; member.user = r.data.user;

    const outsider = client(base);
    r = await outsider.req('POST', '/api/auth/local', { nickname: '비참여자', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '비참여 회원 가입');
    outsider.token = r.data.token; outsider.user = r.data.user;

    const guest = client(base);

    r = await owner.req('POST', '/api/rooms', { title: '첨부 테스트방', intro: '사진·파일 공유', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '방장이 테스트 방 생성');
    const roomId = r.data.room.id;
    r = await member.req('POST', '/api/rooms/' + roomId + '/join', {});
    eq(r.status, 200, '참여 회원이 방 입장');

    const wsMember = await openWs(base, member.token);
    ok(!!wsMember.st.hello, '참여 회원 WebSocket 연결');
    wsMember.ws.send(JSON.stringify({ type: 'subscribe', roomId }));
    const subAck = await waitEvent(wsMember.st, (m) => m.type === 'subscribed' && m.roomId === roomId, 3000);
    ok(!!subAck, '참여 회원 WebSocket 방 구독');

    const pngBuf = makePng(48, 32, [60, 110, 240]);
    const pdfBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
    const zipBuf = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('fake-zip-content-0123456789')]);
    const b64 = (b) => b.toString('base64');

    /* ── 1. 업로드 권한 ───────────────────────────────────────── */
    section('1. 업로드 권한 — 게스트 401 · 비참여자 403 · 없는 방 404');
    r = await guest.upload(roomId, { fileName: 'photo.png', data: b64(pngBuf) });
    eq(r.status, 401, '게스트 업로드 → 401 login_required');
    eq(r.data.error, 'login_required', '게스트 업로드 error=login_required');
    r = await outsider.upload(roomId, { fileName: 'photo.png', data: b64(pngBuf) });
    eq(r.status, 403, '비참여 회원 업로드 → 403 not_joined');
    eq(r.data.error, 'not_joined', '비참여 회원 업로드 error=not_joined');
    r = await owner.upload('r없는방', { fileName: 'photo.png', data: b64(pngBuf) });
    eq(r.status, 404, '없는 방 업로드 → 404');

    /* ── 2. 사진 업로드 + 인라인 서빙 ─────────────────────────── */
    section('2. 사진(PNG) 업로드 · 인라인 서빙 · WS 브로드캐스트');
    wsMember.st.events.length = 0;
    r = await owner.upload(roomId, { fileName: '산책 사진.png', data: 'data:image/png;base64,' + b64(pngBuf), body: '오늘 산책 사진' });
    eq(r.status, 201, 'PNG 사진 업로드 → 201');
    eq(r.data.ok, true, '응답 ok:true');
    const imgMsg = r.data.message || {};
    eq(imgMsg.msgType, 'image', '메시지 msgType=image');
    ok(!!imgMsg.attachment, '메시지 attachment 존재');
    const imgAtt = imgMsg.attachment || {};
    ok(/^\/api\/uploads\/[^/]+\/[a-f0-9-]+\.png$/.test(imgAtt.url || ''), 'attachment.url 형식 /api/uploads/<roomId>/<uuid>.png', imgAtt.url);
    eq(imgAtt.name, '산책 사진.png', 'attachment.name 원본 표시 이름 유지');
    eq(imgAtt.size, pngBuf.length, 'attachment.size 실제 바이트 수');
    eq(imgAtt.mime, 'image/png', 'attachment.mime image/png');
    eq(imgMsg.text, '오늘 산책 사진', '캡션 text 저장');
    eq(imgAtt.url.indexOf('/api/uploads/' + roomId + '/'), 0, 'attachment.url 에 roomId 경로');

    const storedImg = path.join(uploadsDir, roomId, path.basename(imgAtt.url));
    ok(fs.existsSync(storedImg), 'data/uploads/<roomId>/<uuid>.png 파일 저장됨');
    ok(fs.existsSync(storedImg) && Buffer.compare(fs.readFileSync(storedImg), pngBuf) === 0, '저장된 파일 바이트가 원본과 일치');

    const wsImgEv = await waitEvent(wsMember.st, (m) => m.type === 'message' && m.roomId === roomId && m.message && m.message.id === imgMsg.id, 3000);
    ok(!!wsImgEv, '참여 회원 WebSocket 에 message(image) 수신');
    ok(wsImgEv && wsImgEv.message.msgType === 'image' && wsImgEv.message.attachment && wsImgEv.message.attachment.url === imgAtt.url, 'WS 메시지에 msgType=image · attachment 포함');
    ok(wsImgEv && wsImgEv.message.mine === false, 'WS 메시지 mine=false (받는 사람 기준)');

    let rr = await member.raw('GET', imgAtt.url);
    eq(rr.status, 200, '참여 회원 GET 사진 → 200');
    eq(rr.headers.get('content-type'), 'image/png', '사진 Content-Type image/png');
    eq(rr.headers.get('x-content-type-options'), 'nosniff', '사진 X-Content-Type-Options nosniff');
    eq(rr.headers.get('cache-control'), 'private, max-age=86400', '사진 Cache-Control private, max-age=86400');
    eq(rr.headers.get('content-disposition'), 'inline', '사진 Content-Disposition inline');
    ok(Buffer.compare(rr.buf, pngBuf) === 0, '서빙된 사진 바이트가 원본과 일치');
    rr = await member.raw('HEAD', imgAtt.url);
    eq(rr.status, 200, 'HEAD 사진 → 200');
    eq(rr.buf.length, 0, 'HEAD 사진 본문 비어 있음');
    rr = await guest.raw('GET', imgAtt.url);
    eq(rr.status, 401, '게스트 사진 GET → 401');
    rr = await outsider.raw('GET', imgAtt.url);
    eq(rr.status, 403, '비참여 회원 사진 GET → 403');
    rr = await owner.raw('GET', imgAtt.url);
    eq(rr.status, 200, '방장(업로더) 사진 GET → 200');

    // jpg · gif · webp 도 허용
    r = await owner.upload(roomId, { fileName: 'photo.jpg', data: b64(makeJpegStub()) });
    eq(r.status, 201, 'JPG 매직바이트 사진 업로드 → 201');
    eq(r.data.message.attachment.mime, 'image/jpeg', 'JPG mime image/jpeg');
    r = await owner.upload(roomId, { fileName: 'ani.gif', data: b64(makeGifStub()) });
    eq(r.status, 201, 'GIF 사진 업로드 → 201');
    eq(r.data.message.attachment.mime, 'image/gif', 'GIF mime image/gif');
    r = await owner.upload(roomId, { fileName: 'pic.webp', data: b64(makeWebpStub()) });
    eq(r.status, 201, 'WEBP 사진 업로드 → 201');
    eq(r.data.message.attachment.mime, 'image/webp', 'WEBP mime image/webp');
    r = await owner.upload(roomId, { fileName: 'photo.jpeg', data: b64(makeJpegStub()) });
    eq(r.status, 201, 'JPEG 확장자 업로드 → 201');

    /* ── 3. 문서 업로드 + attachment 헤더 ─────────────────────── */
    section('3. PDF · ZIP 문서 업로드 · attachment 다운로드 헤더');
    r = await owner.upload(roomId, { fileName: '회의록 2026.pdf', data: b64(pdfBuf) });
    eq(r.status, 201, 'PDF 업로드 → 201');
    const pdfMsg = r.data.message || {};
    eq(pdfMsg.msgType, 'file', 'PDF 메시지 msgType=file');
    eq((pdfMsg.attachment || {}).name, '회의록 2026.pdf', 'PDF attachment.name');
    eq((pdfMsg.attachment || {}).mime, 'application/pdf', 'PDF attachment.mime application/pdf');
    eq((pdfMsg.attachment || {}).size, pdfBuf.length, 'PDF attachment.size');
    eq(pdfMsg.text, '', '캡션 없는 파일 text 빈 문자열');

    rr = await member.raw('GET', pdfMsg.attachment.url);
    eq(rr.status, 200, '참여 회원 GET PDF → 200');
    eq(rr.headers.get('content-type'), 'application/pdf', 'PDF Content-Type application/pdf');
    eq(rr.headers.get('x-content-type-options'), 'nosniff', 'PDF nosniff');
    const cdPdf = rr.headers.get('content-disposition') || '';
    ok(cdPdf.indexOf('attachment;') === 0, 'PDF Content-Disposition attachment', cdPdf);
    ok(cdPdf.indexOf("filename*=UTF-8''" + encodeURIComponent('회의록 2026.pdf')) !== -1, 'PDF filename* UTF-8 한글 파일명', cdPdf);
    ok(Buffer.compare(rr.buf, pdfBuf) === 0, '서빙된 PDF 바이트가 원본과 일치');

    r = await owner.upload(roomId, { fileName: '자료모음.zip', data: b64(zipBuf), body: '압축 파일이에요' });
    eq(r.status, 201, 'ZIP 업로드 → 201');
    const zipMsg = r.data.message || {};
    eq(zipMsg.msgType, 'file', 'ZIP msgType=file');
    eq((zipMsg.attachment || {}).mime, 'application/zip', 'ZIP mime application/zip');
    eq(zipMsg.text, '압축 파일이에요', 'ZIP 캡션 저장');
    rr = await member.raw('GET', zipMsg.attachment.url);
    eq(rr.status, 200, 'ZIP GET → 200');
    ok((rr.headers.get('content-disposition') || '').indexOf('attachment;') === 0, 'ZIP Content-Disposition attachment');
    ok((rr.headers.get('content-disposition') || '').indexOf(encodeURIComponent('자료모음.zip')) !== -1, 'ZIP filename* 한글 이름');
    ok(Buffer.compare(rr.buf, zipBuf) === 0, '서빙된 ZIP 바이트 일치');

    // 나머지 허용 문서 확장자 (가벼운 내용으로 전부 201)
    const docExts = ['txt', 'csv', 'hwp', 'hwpx', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
    let docOk = 0;
    for (const ex of docExts) {
      r = await owner.upload(roomId, { fileName: 'sample.' + ex, data: b64(Buffer.from('sample-document-' + ex)) });
      if (r.status === 201 && r.data.message.msgType === 'file') docOk++;
    }
    eq(docOk, docExts.length, '허용 문서 확장자 ' + docExts.length + '종 모두 업로드 201 (txt·csv·hwp·hwpx·doc·docx·xls·xlsx·ppt·pptx)');

    /* ── 4. 거절: 확장자 · 내용 · 크기 · 빈 파일 ─────────────── */
    section('4. 거절 — 위험 확장자(400) · 가짜 이미지 · 빈 파일 · 잘못된 base64');
    const badNames = ['virus.exe', 'run.bat', 'shell.sh', 'app.js', 'page.html', 'xss.svg', 'app.apk', 'index.php'];
    for (const bn of badNames) {
      r = await owner.upload(roomId, { fileName: bn, data: b64(Buffer.from('MZ malicious')) });
      ok(r.status === 400 && r.data.error === 'unsupported_file_type', '위험 확장자 거절 400 unsupported_file_type: ' + bn, { status: r.status, error: r.data.error });
    }
    r = await owner.upload(roomId, { fileName: 'noext', data: b64(Buffer.from('data')) });
    ok(r.status === 400 && r.data.error === 'unsupported_file_type', '확장자 없는 파일 400');
    r = await owner.upload(roomId, { fileName: 'fake.png', data: b64(Buffer.from('this is not really a png image file')) });
    ok(r.status === 400 && r.data.error === 'unsupported_file_type', 'PNG 매직바이트 아닌 .png → 400');
    r = await owner.upload(roomId, { fileName: 'html-as.png', data: b64(Buffer.from('<html><script>alert(1)</script></html>')) });
    ok(r.status === 400, '.png 확장자에 HTML 내용 → 400');
    r = await owner.upload(roomId, { fileName: 'empty.png', data: '' });
    eq(r.status, 400, '빈 data → 400');
    eq(r.data.error, 'empty_file', '빈 data error=empty_file');
    r = await owner.upload(roomId, { fileName: 'bad.png', data: '!!!notbase64!!!' });
    eq(r.status, 400, '잘못된 base64 → 400');
    eq(r.data.error, 'invalid_file_data', '잘못된 base64 error=invalid_file_data');

    /* ── 5. 용량 초과 413 ─────────────────────────────────────── */
    section('5. 용량 초과 413 — 사진 10MB · 파일 15MB');
    const bigImg = Buffer.alloc(10 * 1024 * 1024 + 1, 0);
    bigImg[0] = 0x89; bigImg[1] = 0x50; bigImg[2] = 0x4e; bigImg[3] = 0x47;
    bigImg[4] = 0x0d; bigImg[5] = 0x0a; bigImg[6] = 0x1a; bigImg[7] = 0x0a;
    r = await owner.upload(roomId, { fileName: 'huge.png', data: b64(bigImg) });
    eq(r.status, 413, '10MB+1 사진 → 413');
    eq(r.data.error, 'file_too_large', '10MB+1 사진 error=file_too_large');

    const bigDoc = Buffer.alloc(15 * 1024 * 1024 + 1, 0x41);
    bigDoc[0] = 0x50; bigDoc[1] = 0x4b; bigDoc[2] = 0x03; bigDoc[3] = 0x04;
    r = await owner.upload(roomId, { fileName: 'huge.zip', data: b64(bigDoc) });
    eq(r.status, 413, '15MB+1 파일 → 413');
    eq(r.data.error, 'file_too_large', '15MB+1 파일 error=file_too_large');

    // 10MB 이하 사진(정확히 10MB)은 통과, 15MB 이하 문서(정확히 15MB)는 통과해야 한다
    const exactImg = Buffer.alloc(10 * 1024 * 1024, 0);
    pngBuf.copy(exactImg, 0);
    r = await owner.upload(roomId, { fileName: 'limit.png', data: b64(exactImg) });
    eq(r.status, 201, '정확히 10MB 사진은 허용(201)');
    const exactDoc = Buffer.alloc(15 * 1024 * 1024, 0x41);
    exactDoc[0] = 0x25; exactDoc[1] = 0x50; exactDoc[2] = 0x44; exactDoc[3] = 0x46; exactDoc[4] = 0x2d;
    r = await owner.upload(roomId, { fileName: 'limit.pdf', data: b64(exactDoc) });
    eq(r.status, 201, '정확히 15MB 파일은 허용(201)');

    /* ── 6. 파일명 정리 · 캡션 검사 ───────────────────────────── */
    section('6. 파일명 정리(경로·제어문자·HTML 문자) · 캡션 금칙어/사기 검사');
    r = await owner.upload(roomId, { fileName: '../../evil<>:"|?*\n new.png', data: b64(pngBuf) });
    eq(r.status, 201, '경로·위험문자가 섞인 파일명도 업로드 201');
    const sanName = (r.data.message.attachment || {}).name || '';
    ok(sanName.indexOf('/') === -1 && sanName.indexOf('\\') === -1 && sanName.indexOf('..') === -1, '파일명에서 경로(/, \\, ..) 제거', sanName);
    ok(sanName.indexOf('<') === -1 && sanName.indexOf('>') === -1 && sanName.indexOf('\n') === -1, '파일명에서 HTML 문자·줄바꿈 제거', sanName);
    ok(sanName.length > 0 && sanName.endsWith('.png'), '정리된 파일명이 .png 확장자 유지', sanName);
    ok(!fs.existsSync(path.join(dataDir, 'evil.png')) && !fs.existsSync(path.join(tmpDir, 'evil.png')), '방 폴더 밖으로는 어떤 파일도 저장되지 않음');

    r = await owner.upload(roomId, { fileName: 'a'.repeat(200) + '.png', data: b64(pngBuf) });
    eq(r.status, 201, '200자 파일명 업로드 201');
    ok((r.data.message.attachment || {}).name.length <= 120, '파일명 최대 120자로 절단', (r.data.message.attachment || {}).name.length);
    ok((r.data.message.attachment || {}).name.endsWith('.png'), '절단 후에도 .png 확장자 유지');

    r = await admin.req('POST', '/api/admin/settings/banned-words', { word: '금지어첨부' });
    eq(r.status, 200, '관리자가 금칙어 금지어첨부 추가');
    r = await owner.upload(roomId, { fileName: 'cap.png', data: b64(pngBuf), body: '금지어첨부 사진' });
    ok(r.status === 400 && r.data.error === 'banned_word', '캡션에 금칙어 → 400 banned_word', r.data);
    r = await owner.upload(roomId, { fileName: 'cap2.png', data: b64(pngBuf), body: '텔레그램으로 연락 주세요' });
    ok(r.status === 400 && r.data.error === 'scam_suspected', '캡션에 사기·외부 유도 → 400 scam_suspected', r.data);
    r = await admin.req('DELETE', '/api/admin/settings/banned-words/' + encodeURIComponent('금지어첨부'));
    eq(r.status, 200, '관리자가 테스트 금칙어 제거');

    /* ── 7. 경로 탈출 차단 ────────────────────────────────────── */
    section('7. 경로 탈출 · 잘못된 파일명 차단 (400/404)');
    const travUrls = [
      '/api/uploads/' + roomId + '/..%2F..%2Fdongnetalk.sqlite',
      '/api/uploads/' + roomId + '/....%2F..%2Fdata%2Fdongnetalk.sqlite',
      '/api/uploads/..%2F..%2F/abc.png',
      '/api/uploads/' + roomId + '/..%5C..%5Cdata%5Cdongnetalk.sqlite',
      '/api/uploads/' + roomId + '/notauuid.png',
      '/api/uploads/' + roomId + '/' + path.basename(imgAtt.url).replace('.png', '.sqlite'),
      '/api/uploads/' + roomId + '/..',
      '/api/uploads/onlyroom'
    ];
    let travOk = 0;
    for (const tu of travUrls) {
      rr = await member.raw('GET', tu);
      const isBlocked = (rr.status === 400 || rr.status === 404) && rr.buf.slice(0, 16).toString('latin1').indexOf('SQLite format') === -1;
      if (isBlocked) travOk++;
      else console.log('    경로 탈출 응답?', tu, rr.status, rr.buf.slice(0, 40).toString('utf8'));
    }
    eq(travOk, travUrls.length, '경로 탈출·잘못된 파일명 요청 ' + travUrls.length + '건 모두 400/404 로 차단');
    rr = await guest.raw('GET', '/api/uploads/' + roomId + '/..%2F..%2Fdongnetalk.sqlite');
    ok(rr.status === 400 || rr.status === 401 || rr.status === 404, '게스트 경로 탈출 요청도 차단', rr.status);
    r = await member.req('POST', '/api/uploads/' + roomId + '/' + path.basename(imgAtt.url), {});
    eq(r.status, 405, 'GET 전용 첨부 경로에 POST → 405');

    /* ── 8. 조회 API · 방 미리보기 ────────────────────────────── */
    section('8. 메시지 목록 · 방 마지막 메시지 미리보기(사진·파일)');
    r = await member.req('GET', '/api/rooms/' + roomId + '/messages');
    eq(r.status, 200, '방 메시지 목록 200');
    const listImg = (r.data.messages || []).find((x) => x.id === imgMsg.id);
    ok(!!listImg && listImg.msgType === 'image' && listImg.attachment && listImg.attachment.url === imgAtt.url, '메시지 목록에 image 첨부 메시지 포함');
    const listPdf = (r.data.messages || []).find((x) => x.id === pdfMsg.id);
    ok(!!listPdf && listPdf.msgType === 'file' && listPdf.attachment.name === '회의록 2026.pdf', '메시지 목록에 file 첨부 메시지 포함');
    r = await member.req('GET', '/api/rooms/' + roomId);
    ok(r.status === 200 && r.data.room.lastMessage && (r.data.room.lastMessage.msgType === 'image' || r.data.room.lastMessage.msgType === 'file') && r.data.room.lastMessage.attachment && r.data.room.lastMessage.attachment.url, '방 상세 lastMessage 에 첨부 메시지(msgType=image/file · attachment.url)');

    /* ── 9. 이모티콘(스티커) ──────────────────────────────────── */
    section('9. 이모티콘(스티커) — 허용 목록 · 직접 이모지 · 검증 · WS · 미리보기');
    ok(Array.isArray(EMOTICONS.CATEGORIES) && EMOTICONS.CATEGORIES.length === 4, 'lib/emoticons.js 분류 4개');
    eq(EMOTICONS.CATEGORIES.map((c) => c.key).join(','), '인사,웃음,공감,생활', '이모티콘 분류 = 인사·웃음·공감·생활');
    ok(EMOTICONS.CATEGORIES.every((c) => c.items.length >= 8 && c.items.length <= 12), '각 분류에 8~12개 이모티콘');
    const allIds = EMOTICONS.ALL.map((x) => x.id);
    ok(new Set(allIds).size === allIds.length, '이모티콘 id 중복 없음');

    wsMember.st.events.length = 0;
    r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { type: 'emoticon', emoticonId: 'hello' });
    eq(r.status, 201, '허용 id 이모티콘 전송 → 201');
    const emoMsg = r.data.message || {};
    eq(emoMsg.msgType, 'emoticon', '이모티콘 메시지 msgType=emoticon');
    ok(emoMsg.emoticon && emoMsg.emoticon.emoji === '😊' && emoMsg.emoticon.label === '안녕하세요!', 'emoticon {emoji:😊, label:안녕하세요!}', emoMsg.emoticon);
    eq(emoMsg.text, '😊 안녕하세요!', '이모티콘 body = "😊 안녕하세요!"');
    ok(!emoMsg.attachment, '이모티콘 메시지에는 attachment 없음');

    const wsEmoEv = await waitEvent(wsMember.st, (m) => m.type === 'message' && m.roomId === roomId && m.message && m.message.id === emoMsg.id, 3000);
    ok(!!wsEmoEv, '참여 회원 WebSocket 에 message(emoticon) 브로드캐스트 수신');
    ok(wsEmoEv && wsEmoEv.message.msgType === 'emoticon' && wsEmoEv.message.emoticon && wsEmoEv.message.emoticon.emoji === '😊', 'WS 이모티콘 메시지에 emoticon 포함');

    r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { msg_type: 'emoticon', emoji: '🎉', label: '축하해요' });
    eq(r.status, 201, '직접 이모지+짧은 문구 전송 → 201');
    ok(r.data.message.msgType === 'emoticon' && r.data.message.emoticon.emoji === '🎉' && r.data.message.emoticon.label === '축하해요', '직접 이모지·문구 저장', r.data.message.emoticon);
    eq(r.data.message.text, '🎉 축하해요', '직접 이모지 body = "🎉 축하해요"');
    r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { msg_type: 'emoticon', emoji: '👍' });
    eq(r.status, 201, '문구 없는 단일 이모지 전송 → 201');
    ok(r.data.message.emoticon && r.data.message.emoticon.emoji === '👍' && r.data.message.emoticon.label === '', 'label 빈 문자열 허용');
    r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { msg_type: 'emoticon', emoticonId: 'lol' });
    ok(r.status === 201 && r.data.message.emoticon.label === 'ㅋㅋㅋ', '허용 id lol → "ㅋㅋㅋ"');

    // 잘못된 이모티콘 → 400 invalid_emoticon
    const badEmo = [
      { type: 'emoticon', emoticonId: 'nope' },
      { type: 'emoticon', emoticonId: '<script>alert(1)</script>' },
      { msg_type: 'emoticon', emoji: 'hello' },
      { msg_type: 'emoticon', emoji: '😊'.repeat(9) },
      { msg_type: 'emoticon', emoji: '<img src=x onerror=alert(1)>' },
      { msg_type: 'emoticon', emoji: '😊', label: '가'.repeat(21) },
      { msg_type: 'emoticon', emoji: '😊', label: '<script>alert(1)</script>' },
      { msg_type: 'emoticon' }
    ];
    let badOk = 0;
    for (const be of badEmo) {
      r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', be);
      if (r.status === 400 && r.data.error === 'invalid_emoticon') badOk++;
      else console.log('    잘못된 이모티콘 응답?', JSON.stringify(be).slice(0, 60), r.status, r.data);
    }
    eq(badOk, badEmo.length, '잘못된·비대·HTML 이모티콘 페이로드 ' + badEmo.length + '건 모두 400 invalid_emoticon');

    r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { msg_type: 'emoticon', emoji: '😊', label: '텔레그램' });
    ok(r.status === 400 && r.data.error === 'scam_suspected', '이모티콘 문구에 사기 패턴 → 400 scam_suspected', r.data);
    r = await admin.req('POST', '/api/admin/settings/banned-words', { word: '금지어첨부' });
    eq(r.status, 200, '관리자가 금칙어 금지어첨부 다시 추가(이모티콘 문구 검사용)');
    r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { msg_type: 'emoticon', emoji: '😊', label: '금지어첨부' });
    ok(r.status === 400 && r.data.error === 'banned_word', '이모티콘 문구에 금칙어 → 400 banned_word', r.data);
    r = await admin.req('DELETE', '/api/admin/settings/banned-words/' + encodeURIComponent('금지어첨부'));
    eq(r.status, 200, '관리자가 테스트 금칙어 제거(2)');
    // 마지막 메시지를 이모티콘(😂 ㅋㅋㅋ)으로 만들어 방 미리보기를 검증한다
    r = await owner.req('POST', '/api/rooms/' + roomId + '/messages', { msg_type: 'emoticon', emoticonId: 'lol' });
    ok(r.status === 201 && r.data.message.emoticon && r.data.message.emoticon.emoji === '😂', '마지막 이모티콘 lol 전송 → 201');

    r = await guest.req('POST', '/api/rooms/' + roomId + '/messages', { type: 'emoticon', emoticonId: 'hello' });
    eq(r.status, 401, '게스트 이모티콘 전송 → 401');
    r = await outsider.req('POST', '/api/rooms/' + roomId + '/messages', { type: 'emoticon', emoticonId: 'hello' });
    eq(r.status, 403, '비참여 회원 이모티콘 전송 → 403');

    // 마지막 메시지(방 미리보기)도 이모티콘
    r = await member.req('GET', '/api/rooms/' + roomId);
    ok(r.data.room.lastMessage && r.data.room.lastMessage.msgType === 'emoticon' && r.data.room.lastMessage.emoticon.emoji === '😂', '방 lastMessage 미리보기용 이모티콘 메시지(msgType=emoticon · 😂 ㅋㅋㅋ)');
    r = await member.req('GET', '/api/rooms/' + roomId + '/messages');
    ok((r.data.messages || []).some((x) => x.msgType === 'emoticon' && x.emoticon && x.emoticon.label === '안녕하세요!'), '메시지 목록에 이모티콘 메시지 포함');

    /* ── 10. 방 삭제 시 업로드 폴더 정리 ─────────────────────── */
    section('10. 방 삭제 시 data/uploads/<roomId>/ 통째로 정리 (관리자 삭제 · 방장 삭제)');
    r = await owner.req('POST', '/api/rooms', { title: '삭제될 첨부방 A', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    const roomA = r.data.room.id;
    r = await owner.upload(roomA, { fileName: 'a.png', data: b64(pngBuf) });
    eq(r.status, 201, '방 A 에 사진 업로드');
    const aUrl = r.data.message.attachment.url;
    r = await owner.upload(roomA, { fileName: 'a.pdf', data: b64(pdfBuf) });
    eq(r.status, 201, '방 A 에 PDF 업로드');
    ok(fs.existsSync(path.join(uploadsDir, roomA)), '방 A 업로드 폴더 존재');
    eq(fs.readdirSync(path.join(uploadsDir, roomA)).length, 2, '방 A 업로드 폴더에 파일 2개');

    r = await admin.req('DELETE', '/api/admin/rooms/' + roomA);
    eq(r.status, 200, '관리자가 방 A 삭제 → 200');
    ok(!fs.existsSync(path.join(uploadsDir, roomA)), '관리자 삭제 후 data/uploads/<방A>/ 폴더 삭제됨');
    rr = await owner.raw('GET', aUrl);
    eq(rr.status, 404, '삭제된 방의 첨부 GET → 404');
    ok(fs.existsSync(path.join(uploadsDir, roomId)), '다른 방(테스트방) 업로드 폴더는 남아 있음');

    r = await owner.req('POST', '/api/rooms', { title: '직접 지울 방 B', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    const roomB = r.data.room.id;
    r = await owner.upload(roomB, { fileName: 'b.zip', data: b64(zipBuf) });
    eq(r.status, 201, '방 B 에 ZIP 업로드');
    ok(fs.existsSync(path.join(uploadsDir, roomB)), '방 B 업로드 폴더 존재');
    r = await member.req('DELETE', '/api/rooms/' + roomB);
    eq(r.status, 403, '비방장은 방 B 삭제 403');
    ok(fs.existsSync(path.join(uploadsDir, roomB)), '삭제 거절 시 업로드 폴더 유지');
    r = await owner.req('DELETE', '/api/rooms/' + roomB);
    eq(r.status, 200, '방장이 방 B 삭제 → 200');
    ok(!fs.existsSync(path.join(uploadsDir, roomB)), '방장 삭제 후 data/uploads/<방B>/ 폴더 삭제됨');

    /* ── 11. 방 종료 시 업로드 거절 ───────────────────────────── */
    section('11. 종료된 방 — 업로드 409 room_closed');
    r = await admin.req('POST', '/api/admin/rooms/' + roomId + '/close', {});
    eq(r.status, 200, '관리자가 테스트방 강제 종료');
    r = await owner.upload(roomId, { fileName: 'closed.png', data: b64(pngBuf) });
    eq(r.status, 409, '종료된 방 업로드 → 409');
    eq(r.data.error, 'room_closed', '종료된 방 업로드 error=room_closed');
    r = await admin.req('POST', '/api/admin/rooms/' + roomId + '/reopen', {});
    eq(r.status, 200, '테스트방 종료 해제');

    /* ── 12. DB 파일 검증 ─────────────────────────────────────── */
    section('12. DB 파일 — messages 새 컬럼·값 검증');
    await sleep(250);
    const store = await openDb(dbFile);
    const cols = store.all('PRAGMA table_info(messages)').map((c) => c.name);
    for (const cn of ['msg_type', 'attachment_url', 'attachment_name', 'attachment_size', 'attachment_mime']) {
      ok(cols.indexOf(cn) !== -1, 'messages.' + cn + ' 컬럼 마이그레이션 존재');
    }
    const dbImg = store.one('SELECT * FROM messages WHERE id = ?', [imgMsg.id]);
    ok(!!dbImg && dbImg.msg_type === 'image' && dbImg.attachment_name === '산책 사진.png' && Number(dbImg.attachment_size) === pngBuf.length, 'DB image 행: msg_type·attachment_name·size');
    ok(!!dbImg && dbImg.attachment_url === imgAtt.url && dbImg.attachment_mime === 'image/png', 'DB image 행: attachment_url·mime');
    const dbPdf = store.one('SELECT * FROM messages WHERE id = ?', [pdfMsg.id]);
    ok(!!dbPdf && dbPdf.msg_type === 'file' && dbPdf.attachment_mime === 'application/pdf', 'DB file 행: msg_type=file·mime');
    const dbEmo = store.one('SELECT * FROM messages WHERE id = ?', [emoMsg.id]);
    ok(!!dbEmo && dbEmo.msg_type === 'emoticon' && dbEmo.body === '😊 안녕하세요!', 'DB emoticon 행: msg_type=emoticon·body="😊 안녕하세요!"');
    const dbText = store.one("SELECT * FROM messages WHERE room_id = ? AND msg_type = 'text' LIMIT 1", [roomId]);
    ok(dbText === null, '일반 텍스트 메시지를 보내지 않았으므로 text 행 없음(기존 기본값 유지)');
    store.db.close();

    /* ── 13. 정적 자산 버전 · 프론트 코드 ─────────────────────── */
    section('13. 정적 자산 버전 · 프론트 코드(첨부·이모티콘 UI)');
    let html = '', appjs = '', css = '', sw = '';
    html = await (await fetch(base + '/')).text();
    appjs = await (await fetch(base + '/app.js')).text();
    css = await (await fetch(base + '/styles.css')).text();
    sw = await (await fetch(base + '/sw.js')).text();
    ok(html.includes('app.js?v=20261228-3'), 'index → app.js?v=20261228-3');
    ok(html.includes('styles.css?v=20261228-3'), 'index → styles.css?v=20261228-3');
    ok(sw.includes("dongnetalk-v29"), 'sw.js 캐시 dongnetalk-v29');
    ok(html.includes('id="btn-photo"'), 'index 에 첨부 버튼 #btn-photo');
    ok(html.includes('id="file-input-image"') && html.includes('accept="image/jpeg,image/png,image/webp,image/gif"'), '사진 선택 input accept = jpeg·png·webp·gif');
    ok(html.includes('id="file-input-file"') && html.includes('.pdf,.txt,.csv,.zip,.hwp,.hwpx,.doc,.docx,.xls,.xlsx,.ppt,.pptx'), '파일 선택 input accept = 허용 문서 목록');
    ok(html.includes('id="sheet-attach"') && html.includes('id="attach-opt-image"') && html.includes('id="attach-opt-file"'), '첨부 시트(사진 보내기 · 파일 보내기)');
    ok(html.includes('사진 보내기') && html.includes('파일 보내기'), '첨부 시트 문구 사진 보내기 · 파일 보내기');
    ok(html.includes('id="lightbox"') && html.includes('id="lightbox-save"') && html.includes('id="lightbox-close"'), '사진 라이트박스(저장 · 닫기)');
    ok(html.includes('id="emoticon-tray"') && html.includes('id="emoticon-tabs"') && html.includes('id="emoticon-grid"'), '이모티콘 트레이·탭·그리드');
    ok(html.includes('id="btn-emoji"') && !html.includes('id="emoji-row"'), '😊 버튼 유지 · 옛 emoji-row 제거');
    ok(appjs.includes('/upload') && appjs.includes('pendingAttachment'), 'app.js 업로드 경로 · pendingAttachment');
    ok(appjs.includes('사진을 보냈어요') && appjs.includes("'📎 '"), 'app.js 미리보기 사진을 보냈어요 · 📎 파일명');
    ok(appjs.includes('data-lightbox-url') && appjs.includes('openLightbox'), 'app.js 사진 탭 → 라이트박스');
    ok(appjs.includes('function messagePreview'), 'app.js messagePreview 도우미');
    for (const cat of ['인사', '웃음', '공감', '생활']) ok(appjs.includes("key: '" + cat + "'"), 'app.js 이모티콘 분류 ' + cat);
    ok(appjs.includes("emoticonId: id") && appjs.includes("type: 'emoticon'"), 'app.js 이모티콘 전송 payload');
    ok(appjs.includes('최근') && appjs.includes(EMOTICONS.CATEGORIES[0].items[0].id), 'app.js 최근 사용 + 허용 id');
    ok(css.includes('.emoticon-tray') && css.includes('.emoticon-emoji') && css.includes('.bubble-file') && css.includes('.lightbox'), 'styles.css 이모티콘·파일 카드·라이트박스 스타일');
    ok(!html.includes('emoji-row') && !appjs.includes('#emoji-row'), '옛 emoji-row 코드 제거');
    const htmlAdmin = await (await fetch(base + '/admin')).text();
    ok(htmlAdmin.includes('admin.js?v=20261228-1'), '/admin → admin.js?v=20261228-1 유지');

    /* ── 14. 재시작 후 마이그레이션 멱등성 · 데이터 유지 ──────── */
    section('14. 재시작 후 마이그레이션 멱등성 · 업로드·이모티콘 유지');
    await stopServer(srv);
    srv = await startServer(env);
    r = await member.req('GET', '/api/rooms/' + roomId + '/messages');
    eq(r.status, 200, '재시작 후 방 메시지 GET 200');
    ok((r.data.messages || []).some((x) => x.id === imgMsg.id && x.msgType === 'image'), '재시작 후 image 메시지 유지');
    ok((r.data.messages || []).some((x) => x.id === emoMsg.id && x.msgType === 'emoticon'), '재시작 후 emoticon 메시지 유지');
    rr = await member.raw('GET', imgAtt.url);
    eq(rr.status, 200, '재시작 후 사진 서빙 200');
    ok(Buffer.compare(rr.buf, pngBuf) === 0, '재시작 후 사진 바이트 일치');

  } catch (e) {
    fail++;
    failures.push('예외: ' + (e && e.stack || e));
    console.error('\n[테스트 예외]', e);
  } finally {
    try { await stopServer(srv); } catch (e) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\n══════════════════════════════════════════');
  console.log('통과 ' + pass + ' · 실패 ' + fail);
  if (fail) {
    console.log('\n실패 목록:');
    failures.forEach((f) => console.log(' - ' + f));
    process.exit(1);
  }
  console.log('모든 첨부·이모티콘 검증 통과 ✅');
}

main();
