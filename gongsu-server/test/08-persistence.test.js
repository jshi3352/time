'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, devLogin, createTeam, joinTeam, PNG_1X1 } = require('./helpers');

test('재시작(서버 껐다 켜기) 뒤에도 DB·세션·비공개 파일이 그대로 남는다', async () => {
  let srv = await startServer();
  const tmp = srv.tmp;
  let boss, kim, team, docId;
  try {
    boss = await devLogin(srv.base, 'r_boss', '재시작반장');
    kim = await devLogin(srv.base, 'r_kim', '재시작팀원');
    team = await createTeam(srv.base, boss.token, '재시작팀');
    await joinTeam(srv.base, kim.token, team.inviteCode, '재시작팀원');

    const s = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', { token: kim.token, body: { date: '2026-12-10', gongsu: 1, rate: 200000 } });
    await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + s.data.attendance.id + '/approve', { token: boss.token });
    const chat = await api(srv.base, 'POST', '/api/teams/' + team.id + '/chat', { token: kim.token, body: { body: '재시작 전 메시지' } });
    assert.equal(chat.status, 200);
    const dm = await api(srv.base, 'POST', '/api/dm', { token: boss.token, body: { recipientId: kim.user.id, body: '재시작 전 쪽지' } });
    assert.equal(dm.status, 200);
    const up = await api(srv.base, 'POST', '/api/documents?type=id_card&title=' + encodeURIComponent('신분증') + '&name=id.png&shareTeamId=' + team.id, {
      token: kim.token, body: PNG_1X1, headers: { 'Content-Type': 'image/png' }
    });
    assert.equal(up.status, 200);
    docId = up.data.document.id;
    // 종료 직전에 바로 쓰인 내용까지 파일에 남도록 잠시 기다린다
    await new Promise((r) => setTimeout(r, 250));
  } finally {
    await srv.stop(true); // tmp 폴더는 유지
  }

  // 같은 폴더로 다시 시작
  srv = await startServer({ tmp });
  try {
    const health = await api(srv.base, 'GET', '/health');
    assert.equal(health.data.counts.users, 2);
    assert.equal(health.data.counts.teams, 1);
    assert.equal(health.data.counts.attendance, 1);
    assert.equal(health.data.counts.documents, 1);
    assert.equal(health.data.counts.chatMessages, 1);
    assert.equal(health.data.counts.directMessages, 1);

    // 예전 세션 토큰이 그대로 유효
    const me = await api(srv.base, 'GET', '/api/auth/me', { token: kim.token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.name, '재시작팀원');
    assert.equal(me.data.memberships[0].teamId, team.id);

    const hist = await api(srv.base, 'GET', '/api/teams/' + team.id + '/chat', { token: boss.token });
    assert.equal(hist.data.messages[0].body, '재시작 전 메시지');
    const threads = await api(srv.base, 'GET', '/api/dm/threads', { token: kim.token });
    assert.equal(threads.data.threads[0].lastMessage.body, '재시작 전 쪽지');
    const sync = await api(srv.base, 'GET', '/api/teams/' + team.id + '/sync', { token: kim.token });
    assert.equal(sync.data.count, 1);

    // 비공개 파일도 그대로 (관리자 열람 가능)
    const file = await api(srv.base, 'GET', '/api/documents/' + docId + '/file', { token: boss.token });
    assert.equal(file.status, 200);
    assert.ok(file.buf.equals(PNG_1X1));
  } finally {
    await srv.stop();
  }
});
