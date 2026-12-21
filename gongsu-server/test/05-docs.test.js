'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startServer, api, devLogin, createTeam, joinTeam, PNG_1X1, makePdf } = require('./helpers');

let srv, bossA, bossB, kim, lee, teamA, teamB, docPng, docPdf;

async function upload(token, buf, query, extraHeaders) {
  return api(srv.base, 'POST', '/api/documents' + query, {
    token,
    body: buf,
    headers: { 'Content-Type': 'application/octet-stream', ...(extraHeaders || {}) }
  });
}

test.before(async () => {
  srv = await startServer({ env: { MAX_DOC_MB: '1' } });
  bossA = await devLogin(srv.base, 'bossA', 'A팀반장');
  bossB = await devLogin(srv.base, 'bossB', 'B팀반장');
  kim = await devLogin(srv.base, 'kim', '김팀원');
  lee = await devLogin(srv.base, 'lee', '이팀원');
  teamA = await createTeam(srv.base, bossA.token, 'A팀');
  await joinTeam(srv.base, kim.token, teamA.inviteCode, '김팀원');
  await joinTeam(srv.base, lee.token, teamA.inviteCode, '이팀원');
  teamB = await createTeam(srv.base, bossB.token, 'B팀');
});
test.after(async () => { if (srv) await srv.stop(); });

test('내 서류함 업로드: 이미지·PDF 만, 매직 바이트로 형식 판별, 용량 제한', async () => {
  const empty = await upload(kim.token, Buffer.alloc(0), '?type=id_card&title=빈파일&name=a.png');
  assert.equal(empty.status, 400);

  const badType = await upload(kim.token, PNG_1X1, '?type=weird&title=x');
  assert.equal(badType.status, 400);
  assert.equal(badType.data.error, 'invalid_doc_type');

  const notAllowed = await upload(kim.token, Buffer.from('MZ\x90\x00 this is an exe, not a document'), '?type=other&title=exe&name=evil.exe');
  assert.equal(notAllowed.status, 415);
  assert.equal(notAllowed.data.error, 'unsupported_file_type');

  // 클라이언트가 image/png 라고 속여도 실제 내용이 아니면 거절
  const spoof = await api(srv.base, 'POST', '/api/documents?type=id_card&name=fake.png', {
    token: kim.token, body: Buffer.from('<html>not an image</html>'), headers: { 'Content-Type': 'image/png' }
  });
  assert.equal(spoof.status, 415);

  // 용량 초과 (MAX_DOC_MB=1)
  const big = Buffer.concat([PNG_1X1, Buffer.alloc(1100 * 1024, 0)]);
  const tooBig = await upload(kim.token, big, '?type=other&title=big&name=big.png');
  assert.equal(tooBig.status, 413);

  // 정상 PNG
  const r1 = await upload(kim.token, PNG_1X1, '?type=id_card&title=' + encodeURIComponent('신분증 앞면') + '&name=' + encodeURIComponent('신분증.png'));
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  docPng = r1.data.document;
  assert.equal(docPng.docType, 'id_card');
  assert.equal(docPng.docTypeLabel, '신분증');
  assert.equal(docPng.title, '신분증 앞면');
  assert.equal(docPng.mime, 'image/png');
  assert.equal(docPng.fileName, '신분증.png');
  assert.equal(docPng.size, PNG_1X1.length);
  assert.deepEqual(docPng.shares, []);

  // 정상 PDF
  const pdf = makePdf('bank');
  const r2 = await upload(kim.token, pdf, '?type=bankbook&title=' + encodeURIComponent('통장사본') + '&name=bank.pdf');
  assert.equal(r2.status, 200);
  docPdf = r2.data.document;
  assert.equal(docPdf.mime, 'application/pdf');

  // JSON(base64) 업로드도 허용
  const r3 = await api(srv.base, 'POST', '/api/documents', {
    token: kim.token,
    body: { type: 'safety_training', title: '기초안전교육 이수증', fileName: 'edu.pdf', dataBase64: makePdf('edu').toString('base64') }
  });
  assert.equal(r3.status, 200);
  assert.equal(r3.data.document.docTypeLabel, '기초안전교육이수증');

  // 파일은 private_uploads(public 밖)에 저장된다
  const priv = path.join(srv.tmp, 'priv', 'docs', kim.user.id);
  assert.ok(fs.existsSync(priv));
  const files = fs.readdirSync(priv);
  assert.ok(files.some((f) => f.endsWith('.png')));
  // 정적 경로로는 접근 불가
  const direct = await fetch(srv.base + '/private_uploads/docs/' + kim.user.id + '/' + files[0]);
  assert.equal(direct.status, 404);

  const mine = await api(srv.base, 'GET', '/api/documents', { token: kim.token });
  assert.equal(mine.status, 200);
  assert.equal(mine.data.documents.length, 3);
  assert.equal(mine.data.teams.length, 1);
  assert.equal(mine.data.teams[0].teamId, teamA.id);
});

test('본인은 자기 서류를 볼 수 있다 (공유 전)', async () => {
  const own = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: kim.token });
  assert.equal(own.status, 200);
  assert.ok(own.buf.equals(PNG_1X1));
  assert.equal(own.headers.get('content-type'), 'image/png');
  assert.equal(own.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(own.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');
});

test('공유 승인 전에는 같은 팀 관리자·팀원·다른 팀 관리자 모두 403', async () => {
  const beforeShareBoss = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: bossA.token });
  assert.equal(beforeShareBoss.status, 403);
  assert.equal(beforeShareBoss.data.error, 'not_shared_to_team');

  const member = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: lee.token });
  assert.equal(member.status, 403);

  const otherBoss = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: bossB.token });
  assert.equal(otherBoss.status, 403);

  const anon = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file');
  assert.equal(anon.status, 401);
});

test('공유 승인 후: 해당 팀 관리자만 열람, 같은 팀원·다른 팀 관리자는 403, 열람 로그 기록', async () => {
  const share = await api(srv.base, 'POST', '/api/documents/' + docPng.id + '/share', { token: kim.token, body: { teamId: teamA.id } });
  assert.equal(share.status, 200);
  assert.equal(share.data.shares.length, 1);
  assert.equal(share.data.shares[0].status, 'active');
  assert.equal(share.data.shares[0].teamName, 'A팀');

  // 팀 관리자(bossA) 열람 성공
  const view = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: bossA.token });
  assert.equal(view.status, 200);
  assert.ok(view.buf.equals(PNG_1X1));

  // 같은 팀 일반 팀원(lee) 403
  const sameTeamMember = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: lee.token });
  assert.equal(sameTeamMember.status, 403);
  assert.equal(sameTeamMember.data.error, 'team_member_cannot_view');
  assert.ok(sameTeamMember.data.message.includes('관리자'));

  // 다른 팀 관리자(bossB) 403
  const otherBoss = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: bossB.token });
  assert.equal(otherBoss.status, 403);

  // 제출자 본인(kim)은 언제나 가능
  const own = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: kim.token });
  assert.equal(own.status, 200);

  // 팀 관리자 목록에는 공유된 서류가 보인다
  const list = await api(srv.base, 'GET', '/api/teams/' + teamA.id + '/documents', { token: bossA.token });
  assert.equal(list.status, 200);
  assert.equal(list.data.documents.length, 1);
  assert.equal(list.data.documents[0].documentId, docPng.id);
  assert.equal(list.data.documents[0].ownerName, '김팀원');
  assert.equal(list.data.documents[0].docTypeLabel, '신분증');

  // 같은 팀 일반 팀원은 관리자 목록 API 403
  const memberList = await api(srv.base, 'GET', '/api/teams/' + teamA.id + '/documents', { token: lee.token });
  assert.equal(memberList.status, 403);

  // 열람 로그: 본인에게 누가·언제·어느 팀으로 열람했는지 보인다
  const logs = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/logs', { token: kim.token });
  assert.equal(logs.status, 200);
  assert.equal(logs.data.logs.length, 1);
  assert.equal(logs.data.logs[0].viewerId, bossA.user.id);
  assert.equal(logs.data.logs[0].viewerName, 'A팀반장');
  assert.equal(logs.data.logs[0].teamName, 'A팀');
  assert.ok(logs.data.logs[0].ts > 0);

  // 남의 열람 로그는 못 본다
  const otherLogs = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/logs', { token: bossA.token });
  assert.equal(otherLogs.status, 403);
  const leeLogs = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/logs', { token: lee.token });
  assert.equal(leeLogs.status, 403);

  // 본인 서류함 목록에 열람 횟수가 표시된다
  const mine = await api(srv.base, 'GET', '/api/documents', { token: kim.token });
  const d = mine.data.documents.find((x) => x.id === docPng.id);
  assert.equal(d.viewCount, 1);
  assert.ok(d.lastViewedAt > 0);

  // 팀원은 남의 서류를 공유 승인/해제할 수 없다
  const notOwnerShare = await api(srv.base, 'POST', '/api/documents/' + docPng.id + '/share', { token: lee.token, body: { teamId: teamA.id } });
  assert.equal(notOwnerShare.status, 403);
  const notOwnerUnshare = await api(srv.base, 'POST', '/api/documents/' + docPng.id + '/unshare', { token: lee.token, body: { teamId: teamA.id } });
  assert.equal(notOwnerUnshare.status, 403);

  // 가입하지 않은 팀으로 공유는 403
  const notMyTeam = await api(srv.base, 'POST', '/api/documents/' + docPng.id + '/share', { token: kim.token, body: { teamId: teamB.id } });
  assert.equal(notMyTeam.status, 403);
  assert.equal(notMyTeam.data.error, 'not_team_member');
});

test('공유 해제 즉시 열람 차단 — 같은 관리자도 바로 403', async () => {
  const un = await api(srv.base, 'POST', '/api/documents/' + docPng.id + '/unshare', { token: kim.token, body: { teamId: teamA.id } });
  assert.equal(un.status, 200);
  assert.equal(un.data.shares[0].status, 'revoked');
  assert.ok(un.data.shares[0].revokedAt > 0);

  const blocked = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: bossA.token });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.error, 'share_revoked');

  const list = await api(srv.base, 'GET', '/api/teams/' + teamA.id + '/documents', { token: bossA.token });
  assert.equal(list.data.documents.length, 0);

  // 다시 공유 승인하면 다시 열람 가능(로그 2건)
  const again = await api(srv.base, 'POST', '/api/documents/' + docPng.id + '/share', { token: kim.token, body: { teamId: teamA.id } });
  assert.equal(again.status, 200);
  assert.equal(again.data.shares[0].status, 'active');
  const view2 = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: bossA.token });
  assert.equal(view2.status, 200);
  const logs = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/logs', { token: kim.token });
  assert.equal(logs.data.logs.length, 2);

  // DELETE /api/documents/:id/share/:teamId 방식도 동작
  const un2 = await api(srv.base, 'DELETE', '/api/documents/' + docPng.id + '/share/' + teamA.id, { token: kim.token });
  assert.equal(un2.status, 200);
  const blocked2 = await api(srv.base, 'GET', '/api/documents/' + docPng.id + '/file', { token: bossA.token });
  assert.equal(blocked2.status, 403);
});

test('업로드와 동시에 바로 공유 승인(현장 제출용) + 서류 교체', async () => {
  const r = await upload(kim.token, makePdf('instant'), '?type=bankbook&title=' + encodeURIComponent('즉시 제출') + '&name=bank2.pdf&shareTeamId=' + teamA.id);
  assert.equal(r.status, 200);
  const doc = r.data.document;
  assert.equal(doc.shares.length, 1);
  assert.equal(doc.shares[0].teamId, teamA.id);
  assert.equal(doc.shares[0].status, 'active');

  const view = await api(srv.base, 'GET', '/api/documents/' + doc.id + '/file', { token: bossA.token });
  assert.equal(view.status, 200);
  assert.equal(view.buf.slice(0, 5).toString(), '%PDF-');

  // 본인이 파일 교체 → 공유 상태 유지, 관리자는 새 파일을 받는다
  const newPdf = makePdf('replaced-version-2');
  const rep = await api(srv.base, 'PUT', '/api/documents/' + doc.id + '?name=new.pdf', { token: kim.token, body: newPdf, headers: { 'Content-Type': 'application/octet-stream' } });
  assert.equal(rep.status, 200);
  assert.equal(rep.data.document.fileName, 'new.pdf');
  assert.equal(rep.data.document.shares[0].status, 'active');
  const view2 = await api(srv.base, 'GET', '/api/documents/' + doc.id + '/file', { token: bossA.token });
  assert.equal(view2.status, 200);
  assert.ok(view2.buf.equals(newPdf));

  // 남이 교체 시도 403
  const otherRep = await api(srv.base, 'PUT', '/api/documents/' + doc.id + '?name=x.pdf', { token: lee.token, body: newPdf });
  assert.equal(otherRep.status, 403);

  // 잘못된 형식으로 교체 415
  const badRep = await api(srv.base, 'PUT', '/api/documents/' + doc.id + '?name=x.exe', { token: kim.token, body: Buffer.from('not a file') });
  assert.equal(badRep.status, 415);
});

test('서류 삭제: 즉시 공유 해제 + 파일 삭제, 관리자 열람 404', async () => {
  const del = await api(srv.base, 'DELETE', '/api/documents/' + docPdf.id, { token: lee.token });
  assert.equal(del.status, 403);
  const ok = await api(srv.base, 'DELETE', '/api/documents/' + docPdf.id, { token: kim.token });
  assert.equal(ok.status, 200);
  const gone = await api(srv.base, 'GET', '/api/documents/' + docPdf.id + '/file', { token: kim.token });
  assert.equal(gone.status, 404);
  const mine = await api(srv.base, 'GET', '/api/documents', { token: kim.token });
  assert.equal(mine.data.documents.some((d) => d.id === docPdf.id), false);
});
