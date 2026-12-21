'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, devLogin, createTeam, joinTeam } = require('./helpers');

let srv, boss, kim, lee, outsider, team;

test.before(async () => {
  srv = await startServer();
  boss = await devLogin(srv.base, 'boss', '박반장');
  kim = await devLogin(srv.base, 'kim', '김팀원');
  lee = await devLogin(srv.base, 'lee', '이팀원');
  outsider = await devLogin(srv.base, 'outsider', '외부인');
  team = await createTeam(srv.base, boss.token, '성정동 배관팀');
});
test.after(async () => { if (srv) await srv.stop(); });

test('팀 생성: 관리자(반장) · 6자리 초대 코드 발급', async () => {
  assert.equal(team.name, '성정동 배관팀');
  assert.equal(team.myRole, 'admin');
  assert.equal(team.isAdmin, true);
  assert.match(team.inviteCode, /^[A-Z2-9]{6}$/);
  assert.equal(team.memberCount, 1);
  assert.equal(team.members[0].userId, boss.user.id);
  assert.equal(team.members[0].role, 'admin');

  const list = await api(srv.base, 'GET', '/api/teams', { token: boss.token });
  assert.equal(list.data.teams.length, 1);
  assert.equal(list.data.teams[0].inviteCode, team.inviteCode);
  assert.equal(list.data.teams[0].pendingCount, 0);
});

test('팀 이름 없이 만들면 400', async () => {
  const r = await api(srv.base, 'POST', '/api/teams', { token: boss.token, body: { name: '  ' } });
  assert.equal(r.status, 400);
  assert.equal(r.data.error, 'team_name_required');
});

test('초대 코드로 참여 — 소문자도 허용, 중복 참여는 한 번만', async () => {
  const wrong = await api(srv.base, 'POST', '/api/teams/join', { token: kim.token, body: { inviteCode: 'ZZZZZZ' } });
  assert.equal(wrong.status, 404);
  assert.equal(wrong.data.error, 'invalid_invite_code');

  const j = await joinTeam(srv.base, kim.token, team.inviteCode.toLowerCase(), '김팀원');
  assert.equal(j.id, team.id);
  assert.equal(j.myRole, 'member');
  assert.equal(j.isAdmin, false);
  assert.equal(j.inviteCode, undefined, '팀원에게는 초대 코드를 노출하지 않는다');
  assert.equal(j.memberCount, 2);

  const j2 = await joinTeam(srv.base, kim.token, team.inviteCode, '김팀원');
  assert.equal(j2.memberCount, 2, '같은 사람이 두 번 참여해도 한 명');
  await joinTeam(srv.base, lee.token, team.inviteCode, '이팀원');

  const detail = await api(srv.base, 'GET', '/api/teams/' + team.id, { token: boss.token });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.team.memberCount, 3);
  const roles = detail.data.team.members.map((m) => m.role).sort();
  assert.deepEqual(roles, ['admin', 'member', 'member']);

  // 팀원도 상세는 볼 수 있지만 초대 코드는 없다
  const md = await api(srv.base, 'GET', '/api/teams/' + team.id, { token: kim.token });
  assert.equal(md.status, 200);
  assert.equal(md.data.team.inviteCode, undefined);
});

test('외부인은 팀 정보·멤버를 볼 수 없다', async () => {
  const r1 = await api(srv.base, 'GET', '/api/teams/' + team.id, { token: outsider.token });
  assert.equal(r1.status, 403);
  assert.equal(r1.data.error, 'not_team_member');
  const r2 = await api(srv.base, 'GET', '/api/teams/' + team.id + '/members', { token: outsider.token });
  assert.equal(r2.status, 403);
  const r3 = await api(srv.base, 'GET', '/api/teams/t_nope', { token: boss.token });
  assert.equal(r3.status, 404);
  assert.equal(r3.data.error, 'team_not_found');
});

test('출역 제출 검증: 날짜·공수(0.5 단위)·현장', async () => {
  const badGongsu = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-12-01', gongsu: 0.3, rate: 200000 }
  });
  assert.equal(badGongsu.status, 400);
  assert.equal(badGongsu.data.error, 'invalid_gongsu');

  const tooBig = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-12-01', gongsu: 12, rate: 200000 }
  });
  assert.equal(tooBig.status, 400);
  assert.equal(tooBig.data.error, 'invalid_gongsu');

  const badDate = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-02-30', gongsu: 1, rate: 200000 }
  });
  assert.equal(badDate.status, 400);
  assert.equal(badDate.data.error, 'invalid_date');

  const badSite = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-12-01', gongsu: 1, rate: 200000, siteId: 'p_not_mine' }
  });
  assert.equal(badSite.status, 400);
  assert.equal(badSite.data.error, 'invalid_site');

  const outsiderSubmit = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: outsider.token, body: { date: '2026-12-01', gongsu: 1, rate: 200000 }
  });
  assert.equal(outsiderSubmit.status, 403);
});

let att1, att2, att3;

test('출역 제출 → 같은 날짜 재제출은 중복 저장 없이 갱신', async () => {
  const r1 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-12-01', gongsu: 1, rate: 200000, expense: 5000, memo: '첫 제출' }
  });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  assert.equal(r1.data.attendance.status, 'pending');
  assert.equal(r1.data.attendance.gongsu, 1);
  assert.equal(r1.data.attendance.wage, 200000);
  att1 = r1.data.attendance;

  const r2 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-12-01', gongsu: 1.5, rate: 200000, expense: 10000, siteName: '성정동 현장', memo: '오후 연장' }
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.data.attendance.id, att1.id, '같은 사람·같은 날짜는 같은 기록(중복 저장 방지)');
  assert.equal(r2.data.attendance.gongsu, 1.5);
  assert.equal(r2.data.attendance.siteName, '성정동 현장');
  att1 = r2.data.attendance;

  const list = await api(srv.base, 'GET', '/api/teams/' + team.id + '/attendance', { token: kim.token });
  assert.equal(list.data.attendance.length, 1);
  assert.equal(list.data.myRole, 'member');

  // 다른 팀원 제출
  const r3 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: lee.token, body: { date: '2026-12-01', gongsu: 1, rate: 180000, expense: 0 }
  });
  att2 = r3.data.attendance;
  // 관리자도 본인 출역 제출 가능
  const r4 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: boss.token, body: { date: '2026-12-02', gongsu: 1, rate: 250000 }
  });
  att3 = r4.data.attendance;
});

test('권한: 팀원은 전체 출역·승인 불가, 관리자는 전체 조회', async () => {
  const mine = await api(srv.base, 'GET', '/api/teams/' + team.id + '/attendance', { token: lee.token });
  assert.equal(mine.data.attendance.length, 1);
  assert.equal(mine.data.attendance[0].userId, lee.user.id);

  const all = await api(srv.base, 'GET', '/api/teams/' + team.id + '/attendance', { token: boss.token });
  assert.equal(all.data.attendance.length, 3);

  const memberApprove = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + att1.id + '/approve', { token: kim.token });
  assert.equal(memberApprove.status, 403);
  assert.equal(memberApprove.data.error, 'admin_only');

  const memberReject = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + att1.id + '/reject', { token: kim.token, body: { reason: 'x' } });
  assert.equal(memberReject.status, 403);

  const outsiderView = await api(srv.base, 'GET', '/api/teams/' + team.id + '/attendance', { token: outsider.token });
  assert.equal(outsiderView.status, 403);
});

test('승인 → 상태·검토자 기록, 반복 승인은 멱등(중복 반영 없음), 승인 후 재제출 409', async () => {
  const ap = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + att1.id + '/approve', { token: boss.token });
  assert.equal(ap.status, 200);
  assert.equal(ap.data.attendance.status, 'approved');
  assert.equal(ap.data.attendance.reviewedBy, boss.user.id);
  assert.ok(ap.data.attendance.reviewedAt > 0);

  const again = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + att1.id + '/approve', { token: boss.token });
  assert.equal(again.status, 200);
  assert.equal(again.data.attendance.reviewedAt, ap.data.attendance.reviewedAt, '이미 승인된 건 다시 처리하지 않는다');

  const resub = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-12-01', gongsu: 1, rate: 200000 }
  });
  assert.equal(resub.status, 409);
  assert.equal(resub.data.error, 'already_approved');

  // 없는 기록 승인 → 404
  const nf = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/a_missing/approve', { token: boss.token });
  assert.equal(nf.status, 404);
});

test('반려: 사유 필수 → 팀원에게 사유 표시 → 재제출 시 다시 대기 상태', async () => {
  const noReason = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + att2.id + '/reject', { token: boss.token, body: { reason: ' ' } });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.data.error, 'reason_required');

  const rej = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + att2.id + '/reject', { token: boss.token, body: { reason: '단가가 지난번과 달라요' } });
  assert.equal(rej.status, 200);
  assert.equal(rej.data.attendance.status, 'rejected');
  assert.equal(rej.data.attendance.rejectReason, '단가가 지난번과 달라요');

  const mine = await api(srv.base, 'GET', '/api/teams/' + team.id + '/attendance?status=rejected', { token: lee.token });
  assert.equal(mine.data.attendance.length, 1);
  assert.equal(mine.data.attendance[0].rejectReason, '단가가 지난번과 달라요');

  const re = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: lee.token, body: { date: '2026-12-01', gongsu: 1, rate: 190000, expense: 0, memo: '단가 수정' }
  });
  assert.equal(re.status, 200);
  assert.equal(re.data.attendance.id, att2.id);
  assert.equal(re.data.attendance.status, 'pending');
  assert.equal(re.data.attendance.rejectReason, '');
  assert.equal(re.data.attendance.rate, 190000);
});

test('동기화(sync): 승인된 출역만, id 기준으로 반환', async () => {
  const s = await api(srv.base, 'GET', '/api/teams/' + team.id + '/sync', { token: kim.token });
  assert.equal(s.status, 200);
  assert.equal(s.data.count, 1);
  const e = s.data.entries[0];
  assert.equal(e.id, att1.id);
  assert.equal(e.date, '2026-12-01');
  assert.equal(e.userId, kim.user.id);
  assert.equal(e.memberName, '김팀원');
  assert.equal(e.gongsu, 1.5);
  assert.equal(e.rate, 200000);
  assert.equal(e.expense, 10000);
  assert.ok(e.approvedAt > 0);

  await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + att3.id + '/approve', { token: boss.token });
  const s2 = await api(srv.base, 'GET', '/api/teams/' + team.id + '/sync', { token: kim.token });
  assert.equal(s2.data.count, 2);
  assert.deepEqual(s2.data.entries.map((x) => x.id).sort(), [att1.id, att3.id].sort());

  const future = await api(srv.base, 'GET', '/api/teams/' + team.id + '/sync?since=' + (Date.now() + 60000), { token: kim.token });
  assert.equal(future.data.count, 0);

  // 외부인은 sync 불가
  const out = await api(srv.base, 'GET', '/api/teams/' + team.id + '/sync', { token: outsider.token });
  assert.equal(out.status, 403);
});

test('삭제: 팀원은 승인 기록 삭제 불가, 반려/대기 기록은 본인 삭제 가능, 관리자는 가능', async () => {
  // att2 는 pending(재제출 상태) — 본인이 삭제
  const delOwn = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/attendance/' + att2.id, { token: lee.token });
  assert.equal(delOwn.status, 200);
  const afterDel = await api(srv.base, 'GET', '/api/teams/' + team.id + '/attendance', { token: boss.token });
  assert.equal(afterDel.data.attendance.some((a) => a.id === att2.id), false);

  const delApproved = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/attendance/' + att1.id, { token: kim.token });
  assert.equal(delApproved.status, 409);
  assert.equal(delApproved.data.error, 'already_approved');

  const delByOther = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/attendance/' + att1.id, { token: lee.token });
  assert.equal(delByOther.status, 403);

  const delByAdmin = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/attendance/' + att1.id, { token: boss.token });
  assert.equal(delByAdmin.status, 200);
  const sync = await api(srv.base, 'GET', '/api/teams/' + team.id + '/sync', { token: boss.token });
  assert.equal(sync.data.count, 1);
});

test('역할 변경: 관리자가 팀원을 관리자로 승격 · 팀장 역할 고정 · 초대 코드 재발급', async () => {
  const promote = await api(srv.base, 'PATCH', '/api/teams/' + team.id + '/members/' + lee.user.id, { token: boss.token, body: { role: 'admin' } });
  assert.equal(promote.status, 200);
  const leeNowAdmin = await api(srv.base, 'GET', '/api/teams/' + team.id, { token: lee.token });
  assert.equal(leeNowAdmin.data.team.isAdmin, true);

  const ownerDemote = await api(srv.base, 'PATCH', '/api/teams/' + team.id + '/members/' + boss.user.id, { token: lee.token, body: { role: 'member' } });
  assert.equal(ownerDemote.status, 400);
  assert.equal(ownerDemote.data.error, 'owner_role_fixed');

  const memberPatch = await api(srv.base, 'PATCH', '/api/teams/' + team.id + '/members/' + kim.user.id, { token: kim.token, body: { role: 'admin' } });
  assert.equal(memberPatch.status, 403);

  // 초대 코드 재발급: 예전 코드 무효, 새 코드로 참여 가능
  const rot = await api(srv.base, 'POST', '/api/teams/' + team.id + '/invite/rotate', { token: boss.token });
  assert.equal(rot.status, 200);
  assert.match(rot.data.inviteCode, /^[A-Z2-9]{6}$/);
  assert.notEqual(rot.data.inviteCode, team.inviteCode);
  const oldCode = await api(srv.base, 'POST', '/api/teams/join', { token: outsider.token, body: { inviteCode: team.inviteCode } });
  assert.equal(oldCode.status, 404);
  const newCode = await api(srv.base, 'POST', '/api/teams/join', { token: outsider.token, body: { inviteCode: rot.data.inviteCode } });
  assert.equal(newCode.status, 200);
  assert.equal(newCode.data.team.memberCount, 4);

  // 내보내기 & 나가기
  const kick = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/members/' + outsider.user.id, { token: boss.token });
  assert.equal(kick.status, 200);
  const afterKick = await api(srv.base, 'GET', '/api/teams/' + team.id, { token: outsider.token });
  assert.equal(afterKick.status, 403);

  const ownerLeave = await api(srv.base, 'POST', '/api/teams/' + team.id + '/leave', { token: boss.token });
  assert.equal(ownerLeave.status, 400);
  const selfKick = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/members/' + boss.user.id, { token: lee.token });
  assert.equal(selfKick.status, 400);
});

test('승격된 관리자(lee)도 승인 처리 가능', async () => {
  const sub = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token: kim.token, body: { date: '2026-12-03', gongsu: 0.5, rate: 200000 }
  });
  assert.equal(sub.status, 200);
  const ap = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + sub.data.attendance.id + '/approve', { token: lee.token });
  assert.equal(ap.status, 200);
  assert.equal(ap.data.attendance.status, 'approved');
  assert.equal(ap.data.attendance.reviewedBy, lee.user.id);
});
