'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startServer, api, devLogin, createTeam, joinTeam, PNG_1X1, makePdf } = require('./helpers');

let srv, boss, kim, lee, outsider, team, project;

function openWs(token, badToken) {
  return new Promise((resolve, reject) => {
    const url = srv.wsBase + '/ws?token=' + encodeURIComponent(badToken || token);
    const ws = new WebSocket(url);
    const msgs = [];
    const waiters = new Set();
    ws.on('message', (d) => {
      let o;
      try { o = JSON.parse(d.toString()); } catch (e) { return; }
      msgs.push(o);
      waiters.forEach((w) => { try { w(); } catch (e) {} });
    });
    const waitFor = (pred, timeout) => new Promise((res, rej) => {
      const check = () => {
        const found = msgs.find(pred);
        if (found) { cleanup(); res(found); return true; }
        return false;
      };
      const timer = setTimeout(() => { cleanup(); rej(new Error('ws wait timeout; got ' + JSON.stringify(msgs.slice(-5)))); }, timeout || 3000);
      const onMsg = () => { if (check()) return; };
      const cleanup = () => { clearTimeout(timer); waiters.delete(onMsg); };
      waiters.add(onMsg);
      check();
    });
    const send = (obj) => ws.send(JSON.stringify(obj));
    ws.on('open', () => resolve({ ws, msgs, waitFor, send, close: () => new Promise((r) => { ws.once('close', r); ws.close(); }) }));
    ws.on('error', reject);
  });
}

test.before(async () => {
  srv = await startServer();
  boss = await devLogin(srv.base, 'bboss', '공지반장');
  kim = await devLogin(srv.base, 'bkim', '김현장');
  lee = await devLogin(srv.base, 'blee', '이현장');
  outsider = await devLogin(srv.base, 'bout', '외부인');
  team = await createTeam(srv.base, boss.token, '공지팀');
  await joinTeam(srv.base, kim.token, team.inviteCode, '김현장');
  await joinTeam(srv.base, lee.token, team.inviteCode, '이현장');
  const p = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects', { token: boss.token, body: { name: '성정 현장', clientName: '대한건설', contractAmount: 5000000 } });
  project = p.data.project;
});
test.after(async () => { if (srv) await srv.stop(); });

let ann;

test('현장 공지: 관리자만 작성 · 출근지 주소/지도 링크/집합 시간/현장 연결', async () => {
  const memberPost = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements', { token: kim.token, body: { title: '팀원 공지 시도' } });
  assert.equal(memberPost.status, 403);
  assert.equal(memberPost.data.error, 'admin_only');

  const noTitle = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements', { token: boss.token, body: { body: '본문만' } });
  assert.equal(noTitle.status, 400);
  assert.equal(noTitle.data.error, 'title_required');

  const badMap = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements', { token: boss.token, body: { title: 'x', mapUrl: 'javascript:alert(1)' } });
  assert.equal(badMap.status, 400);
  assert.equal(badMap.data.error, 'invalid_map_url');

  const r = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements', {
    token: boss.token,
    body: {
      title: '내일 07:00 성정 현장 집합',
      body: '안전화·안전모 꼭 챙겨 주세요. 우천 시 30분 연기.',
      address: '충남 천안시 서북구 성정동 1402',
      mapUrl: 'https://map.naver.com/p/search/성정동%201402',
      meetAt: '2026-12-23 07:00',
      projectId: project.id
    }
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  ann = r.data.announcement;
  assert.equal(ann.title, '내일 07:00 성정 현장 집합');
  assert.equal(ann.address, '충남 천안시 서북구 성정동 1402');
  assert.equal(ann.meetAt, '2026-12-23 07:00');
  assert.equal(ann.projectName, '성정 현장');
  assert.equal(ann.authorName, '공지반장');

  const list = await api(srv.base, 'GET', '/api/teams/' + team.id + '/announcements', { token: kim.token });
  assert.equal(list.status, 200);
  assert.equal(list.data.announcements.length, 1);
  assert.equal(list.data.announcements[0].id, ann.id);

  const outList = await api(srv.base, 'GET', '/api/teams/' + team.id + '/announcements', { token: outsider.token });
  assert.equal(outList.status, 403);
});

let filePng, fileDxf, filePdf;

test('도면·파일 첨부: 이미지/PDF/DXF(DWG 호환) 업로드, 팀원만 열람, 파일뷰 호환 표시', async () => {
  const memberUp = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements/' + ann.id + '/files?name=a.png', { token: kim.token, body: PNG_1X1 });
  assert.equal(memberUp.status, 403);

  const upPng = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements/' + ann.id + '/files?name=' + encodeURIComponent('현장 사진.png'), {
    token: boss.token, body: PNG_1X1, headers: { 'Content-Type': 'image/png' }
  });
  assert.equal(upPng.status, 200, JSON.stringify(upPng.data));
  filePng = upPng.data.file;
  assert.equal(filePng.kind, 'image');
  assert.equal(filePng.mime, 'image/png');
  assert.equal(filePng.fileviewCompatible, true);
  assert.equal(filePng.fileName, '현장 사진.png');

  const pdfBuf = makePdf('drawing-pdf');
  const upPdf = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements/' + ann.id + '/files?name=plan.pdf', {
    token: boss.token, body: pdfBuf, headers: { 'Content-Type': 'application/pdf' }
  });
  assert.equal(upPdf.status, 200);
  filePdf = upPdf.data.file;
  assert.equal(filePdf.kind, 'pdf');

  const dxfBuf = Buffer.from('0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n', 'utf8');
  const upDxf = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements/' + ann.id + '/files?name=' + encodeURIComponent('평면도.dxf'), {
    token: boss.token, body: dxfBuf
  });
  assert.equal(upDxf.status, 200, JSON.stringify(upDxf.data));
  fileDxf = upDxf.data.file;
  assert.equal(fileDxf.kind, 'drawing');
  assert.equal(fileDxf.fileviewCompatible, true);

  // 허용하지 않는 형식
  const bad = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements/' + ann.id + '/files?name=evil.exe', {
    token: boss.token, body: Buffer.from('MZ\x90\x00evil')
  });
  assert.equal(bad.status, 415);
  assert.equal(bad.data.error, 'unsupported_file_type');

  // 팀원 열람 성공(첨부 바이트 그대로)
  const v = await api(srv.base, 'GET', '/api/board/files/' + filePng.id, { token: kim.token });
  assert.equal(v.status, 200);
  assert.ok(v.buf.equals(PNG_1X1));
  assert.equal(v.headers.get('x-content-type-options'), 'nosniff');

  const vDxf = await api(srv.base, 'GET', '/api/board/files/' + fileDxf.id, { token: lee.token });
  assert.equal(vDxf.status, 200);
  assert.ok(vDxf.buf.equals(dxfBuf));

  // 외부인·비로그인 차단
  const out = await api(srv.base, 'GET', '/api/board/files/' + filePng.id, { token: outsider.token });
  assert.equal(out.status, 403);
  const anon = await api(srv.base, 'GET', '/api/board/files/' + filePng.id);
  assert.equal(anon.status, 401);

  // 공지 목록에 첨부 3개가 붙어 내려온다
  const list = await api(srv.base, 'GET', '/api/teams/' + team.id + '/announcements', { token: kim.token });
  const a = list.data.announcements[0];
  assert.equal(a.files.length, 3);
  assert.deepEqual(a.files.map((f) => f.kind).sort(), ['drawing', 'image', 'pdf']);

  const mine = await api(srv.base, 'GET', '/health');
  assert.ok(mine.data.counts.teams >= 1);
});

let roomKey;

test('팀/현장 실시간 채팅: HTTP 기록·읽음, WebSocket 실시간 수신', async () => {
  roomKey = 'team:' + team.id;
  const outPost = await api(srv.base, 'POST', '/api/teams/' + team.id + '/chat', { token: outsider.token, body: { body: '안녕' } });
  assert.equal(outPost.status, 403);

  const empty = await api(srv.base, 'POST', '/api/teams/' + team.id + '/chat', { token: kim.token, body: { body: '   ' } });
  assert.equal(empty.status, 400);
  assert.equal(empty.data.error, 'message_required');

  // WebSocket 연결 + 인증
  const badWs = await new Promise((resolve) => {
    const w = new WebSocket(srv.wsBase + '/ws?token=not-a-token');
    w.on('error', () => resolve('rejected'));
    w.on('open', () => resolve('opened'));
  });
  assert.equal(badWs, 'rejected');

  const bossWs = await openWs(boss.token);
  const kimWs = await openWs(kim.token);
  const outWs = await openWs(outsider.token);

  const hello = await bossWs.waitFor((m) => m.type === 'hello');
  assert.equal(hello.user.id, boss.user.id);

  // 구독: 팀원은 team/site 방 가능, 외부인은 거부
  kimWs.send({ type: 'subscribe', rooms: [roomKey, 'site:' + project.id] });
  const sub = await kimWs.waitFor((m) => m.type === 'subscribed');
  assert.deepEqual(sub.rooms.sort(), ['site:' + project.id, roomKey].sort());
  assert.deepEqual(sub.rejected, []);

  outWs.send({ type: 'subscribe', rooms: [roomKey] });
  const outSub = await outWs.waitFor((m) => m.type === 'subscribed');
  assert.deepEqual(outSub.rooms, []);
  assert.deepEqual(outSub.rejected, [roomKey]);

  bossWs.send({ type: 'subscribe', rooms: [roomKey] });
  await bossWs.waitFor((m) => m.type === 'subscribed' && m.rooms.includes(roomKey));

  // 김 → 팀 전체방 메시지: 관리자에게 실시간 도착, 보낸 사람에게 ack
  kimWs.send({ type: 'chat_send', teamId: team.id, body: '내일 7시에 성정 현장 입구에서 만나요', clientId: 'c-1' });
  const ack = await kimWs.waitFor((m) => m.type === 'chat_ack' && m.clientId === 'c-1');
  assert.equal(ack.message.body, '내일 7시에 성정 현장 입구에서 만나요');
  assert.equal(ack.message.userName, '김현장');
  assert.equal(ack.roomKey, roomKey);
  const received = await bossWs.waitFor((m) => m.type === 'chat_message' && m.message.id === ack.message.id);
  assert.equal(received.message.userId, kim.user.id);
  // 외부인에게는 가지 않는다
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(outWs.msgs.some((m) => m.type === 'chat_message'), false);

  // 현장방은 따로 쌓인다
  const sitePost = await api(srv.base, 'POST', '/api/teams/' + team.id + '/chat', { token: lee.token, body: { projectId: project.id, body: '현장 자재 도착했어요' } });
  assert.equal(sitePost.status, 200);
  const siteRecv = await kimWs.waitFor((m) => m.type === 'chat_message' && m.roomKey === 'site:' + project.id);
  assert.equal(siteRecv.message.body, '현장 자재 도착했어요');

  // 방별 메시지 조회 (팀방/현장방 분리)
  const teamHist = await api(srv.base, 'GET', '/api/teams/' + team.id + '/chat', { token: lee.token });
  assert.equal(teamHist.status, 200);
  assert.equal(teamHist.data.messages.length, 1);
  assert.equal(teamHist.data.messages[0].body, '내일 7시에 성정 현장 입구에서 만나요');
  const siteHist = await api(srv.base, 'GET', '/api/teams/' + team.id + '/chat?projectId=' + project.id, { token: lee.token });
  assert.equal(siteHist.data.messages.length, 1);

  // 안 읽음: 아직 읽음 처리 안 한 boss 에게 팀방 unread 1
  const rooms = await api(srv.base, 'GET', '/api/teams/' + team.id + '/chat/rooms', { token: boss.token });
  assert.equal(rooms.status, 200);
  const teamRoom = rooms.data.rooms.find((r) => r.key === roomKey);
  assert.equal(teamRoom.unread, 1);
  assert.equal(teamRoom.lastMessage.body, '내일 7시에 성정 현장 입구에서 만나요');
  assert.equal(rooms.data.rooms.length, 2);

  // 읽음 처리 → unread 0, WS 로 읽음 알림
  const read = await api(srv.base, 'POST', '/api/teams/' + team.id + '/chat/read', { token: boss.token, body: {} });
  assert.equal(read.status, 200);
  const readEv = await kimWs.waitFor((m) => m.type === 'chat_read' && m.userId === boss.user.id);
  assert.ok(readEv.lastReadAt > 0);
  const rooms2 = await api(srv.base, 'GET', '/api/teams/' + team.id + '/chat/rooms', { token: boss.token });
  assert.equal(rooms2.data.rooms.find((r) => r.key === roomKey).unread, 0);

  kimWs.close(); bossWs.close(); outWs.close();
});

test('1:1 쪽지함: 같은 팀끼리만, 미접속 DB 누적, WebSocket 실시간·읽음 표시', async () => {
  // 같은 팀이 아닌 외부인에게는 403
  const notSame = await api(srv.base, 'POST', '/api/dm', { token: boss.token, body: { recipientId: outsider.user.id, body: 'hi' } });
  assert.equal(notSame.status, 403);
  assert.equal(notSame.data.error, 'not_team_member');
  const self = await api(srv.base, 'POST', '/api/dm', { token: boss.token, body: { recipientId: boss.user.id, body: 'hi' } });
  assert.equal(self.status, 400);

  // 관리자 → 김현장 (오프라인 상태에서 보내도 DB 누적)
  const dm1 = await api(srv.base, 'POST', '/api/dm', { token: boss.token, body: { recipientId: kim.user.id, body: '내일 안전화 챙겨 주세요' } });
  assert.equal(dm1.status, 200);
  assert.equal(dm1.data.message.readAt, null);

  const unread = await api(srv.base, 'GET', '/api/dm/unread', { token: kim.token });
  assert.equal(unread.data.total, 1);
  assert.equal(unread.data.byUser[0].userId, boss.user.id);

  const threads = await api(srv.base, 'GET', '/api/dm/threads', { token: kim.token });
  assert.equal(threads.data.totalUnread, 1);
  assert.equal(threads.data.threads.length, 1);
  assert.equal(threads.data.threads[0].name, '공지반장');
  assert.equal(threads.data.threads[0].lastMessage.body, '내일 안전화 챙겨 주세요');

  // 김현장이 읽음 처리 → 보낸 사람(boss)에게 읽음 이벤트
  const bossWs = await openWs(boss.token);
  const kimWs = await openWs(kim.token);
  await bossWs.waitFor((m) => m.type === 'hello');
  await kimWs.waitFor((m) => m.type === 'hello');

  const read = await api(srv.base, 'POST', '/api/dm/read', { token: kim.token, body: { userId: boss.user.id } });
  assert.equal(read.status, 200);
  assert.equal(read.data.count, 1);
  const readEv = await bossWs.waitFor((m) => m.type === 'dm_read' && m.by === kim.user.id);
  assert.equal(readEv.count, 1);

  const hist = await api(srv.base, 'GET', '/api/dm/with/' + boss.user.id, { token: kim.token });
  assert.equal(hist.data.messages.length, 1);
  assert.ok(hist.data.messages[0].readAt > 0);

  const unread2 = await api(srv.base, 'GET', '/api/dm/unread', { token: kim.token });
  assert.equal(unread2.data.total, 0);

  // 김현장 → 반장님 답장 (WebSocket dm_send) → 반장님 실시간 수신
  kimWs.send({ type: 'dm_send', recipientId: boss.user.id, body: '네 챙겨 가겠습니다!', clientId: 'd-1' });
  const ack = await kimWs.waitFor((m) => m.type === 'dm_ack' && m.clientId === 'd-1');
  assert.equal(ack.message.body, '네 챙겨 가겠습니다!');
  const got = await bossWs.waitFor((m) => m.type === 'dm_message' && m.message.id === ack.message.id);
  assert.equal(got.message.fromId, kim.user.id);
  assert.equal(got.message.fromName, '김현장');

  // 반장님 안 읽음 1 → 반장님이 읽으면 김현장에게 dm_read 이벤트
  const unreadBoss = await api(srv.base, 'GET', '/api/dm/unread', { token: boss.token });
  assert.equal(unreadBoss.data.total, 1);
  bossWs.send({ type: 'dm_read', userId: kim.user.id });
  const ack2 = await bossWs.waitFor((m) => m.type === 'dm_read_ack' && m.userId === kim.user.id);
  assert.equal(ack2.count, 1);
  const readEv2 = await kimWs.waitFor((m) => m.type === 'dm_read' && m.by === boss.user.id);
  assert.ok(readEv2.at > 0);

  await bossWs.waitFor((m) => m.type === 'dm_message' && m.message.id === ack.message.id);

  // 같은 팀이지만 외부인은 김현장에게 쪽지 못 보냄
  const blocked = await api(srv.base, 'POST', '/api/dm', { token: outsider.token, body: { recipientId: kim.user.id, body: 'x' } });
  assert.equal(blocked.status, 403);

  await bossWs.close();
  await kimWs.close();
});

test('WebSocket 구독 중 새 공지가 실시간으로 내려온다 + 공지 삭제', async () => {
  const kimWs = await openWs(kim.token);
  await kimWs.waitFor((m) => m.type === 'hello');
  kimWs.send({ type: 'subscribe', rooms: [roomKey] });
  await kimWs.waitFor((m) => m.type === 'subscribed');

  const r = await api(srv.base, 'POST', '/api/teams/' + team.id + '/announcements', { token: boss.token, body: { title: '오후 3시 자재 반입', body: '지게차 들어옵니다' } });
  assert.equal(r.status, 200);
  const ev = await kimWs.waitFor((m) => m.type === 'announcement' && m.announcement.id === r.data.announcement.id);
  assert.equal(ev.announcement.title, '오후 3시 자재 반입');

  // 공지 삭제(관리자) → 목록에서 사라짐
  const del = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/announcements/' + r.data.announcement.id, { token: boss.token });
  assert.equal(del.status, 200);
  const list = await api(srv.base, 'GET', '/api/teams/' + team.id + '/announcements', { token: kim.token });
  assert.equal(list.data.announcements.some((a) => a.id === r.data.announcement.id), false);

  await kimWs.close();
});
