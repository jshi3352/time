'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, devLogin, createTeam, joinTeam } = require('./helpers');

let srv, boss, kim, team, project;

test.before(async () => {
  srv = await startServer();
  boss = await devLogin(srv.base, 'fboss', '정반장');
  kim = await devLogin(srv.base, 'fkim', '김공수');
  team = await createTeam(srv.base, boss.token, '손익팀');
  await joinTeam(srv.base, kim.token, team.inviteCode, '김공수');
});
test.after(async () => { if (srv) await srv.stop(); });

test('현장 등록·손익은 관리자 전용', async () => {
  const memberDenied = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects', { token: kim.token, body: { name: 'x', contractAmount: 1 } });
  assert.equal(memberDenied.status, 403);
  assert.equal(memberDenied.data.error, 'admin_only');

  const memberFin = await api(srv.base, 'GET', '/api/teams/' + team.id + '/finance', { token: kim.token });
  assert.equal(memberFin.status, 403);

  const noName = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects', { token: boss.token, body: { contractAmount: 100 } });
  assert.equal(noName.status, 400);
  assert.equal(noName.data.error, 'project_name_required');

  const r = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects', {
    token: boss.token, body: { name: '힐스테이트 성정', clientName: '대한건설', contractAmount: 10000000, startedOn: '2026-12-01', endedOn: '2026-12-31' }
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  project = r.data.project;
  assert.equal(project.clientName, '대한건설');
  assert.equal(project.contractAmount, 10000000);
  assert.equal(project.received, 0);
  assert.equal(project.receivable, 10000000);
  assert.equal(project.profit, 10000000);

  // 팀원에게는 출역 입력용 기본 목록만
  const basic = await api(srv.base, 'GET', '/api/teams/' + team.id + '/projects', { token: kim.token });
  assert.equal(basic.status, 200);
  assert.equal(basic.data.basic, true);
  assert.deepEqual(basic.data.projects, [{ id: project.id, name: '힐스테이트 성정' }]);
});

async function submitAndApprove(token, date, gongsu, rate, expense, siteId) {
  const s = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token, body: { date, gongsu, rate, expense, siteId: siteId || undefined }
  });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const a = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + s.data.attendance.id + '/approve', { token: boss.token });
  assert.equal(a.status, 200);
  return a.data.attendance;
}

test('노무비 자동 집계(승인된 공수만·해당 현장만) + 입금/경비로 미수금·손익 계산', async () => {
  await submitAndApprove(kim.token, '2026-12-01', 1, 200000, 10000, project.id);   // 200,000 + 경비 10,000
  await submitAndApprove(kim.token, '2026-12-02', 0.5, 200000, 10000, project.id); // 100,000 + 경비 10,000
  // 승인 전(pending) 기록은 집계되지 않는다
  await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', { token: kim.token, body: { date: '2026-12-03', gongsu: 1, rate: 200000, siteId: project.id } });
  // 현장 없는 승인 기록은 프로젝트 손익에 안 들어가고 unassigned 로 표시
  await submitAndApprove(kim.token, '2026-12-04', 1, 250000, 0, null);

  // 부분 입금 2건
  const p1 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects/' + project.id + '/payments', { token: boss.token, body: { amount: 3000000, paidOn: '2026-12-10', memo: '1차 기성' } });
  assert.equal(p1.status, 200);
  const p2 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects/' + project.id + '/payments', { token: boss.token, body: { amount: 1500000, paidOn: '2026-12-20', memo: '2차 기성' } });
  assert.equal(p2.status, 200);
  let proj = p2.data.project;
  assert.equal(proj.received, 4500000);
  assert.equal(proj.receivable, 5500000);
  assert.equal(proj.receivedRate, 45);
  assert.equal(proj.payments.length, 2);
  assert.equal(proj.laborCost, 300000);
  assert.equal(proj.attendanceExpense, 20000);
  assert.equal(proj.laborGongsu, 1.5);
  assert.equal(proj.laborCount, 2);

  // 기타 경비 2건
  const e1 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects/' + project.id + '/expenses', { token: boss.token, body: { category: '자재', amount: 500000, spentOn: '2026-12-05', memo: '배관 자재' } });
  assert.equal(e1.status, 200);
  const e2 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects/' + project.id + '/expenses', { token: boss.token, body: { category: '장비', amount: 200000, spentOn: '2026-12-06' } });
  assert.equal(e2.status, 200);
  proj = e2.data.project;
  assert.equal(proj.otherExpense, 700000);
  assert.equal(proj.totalCost, 300000 + 20000 + 700000);
  assert.equal(proj.profit, 10000000 - 1020000);
  assert.equal(proj.marginPercent, 89.8);

  const fin = await api(srv.base, 'GET', '/api/teams/' + team.id + '/finance', { token: boss.token });
  assert.equal(fin.status, 200);
  assert.equal(fin.data.summary.projectCount, 1);
  assert.equal(fin.data.summary.contractTotal, 10000000);
  assert.equal(fin.data.summary.receivedTotal, 4500000);
  assert.equal(fin.data.summary.receivableTotal, 5500000);
  assert.equal(fin.data.summary.laborCostTotal, 300000);
  assert.equal(fin.data.summary.otherExpenseTotal, 700000);
  assert.equal(fin.data.summary.profitTotal, 8980000);
  assert.equal(fin.data.summary.unassignedLaborCost, 250000);
  assert.equal(fin.data.projects.length, 1);
});

test('입금·경비 검증과 삭제, 계약금액 수정 반영', async () => {
  const zero = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects/' + project.id + '/payments', { token: boss.token, body: { amount: 0, paidOn: '2026-12-21' } });
  assert.equal(zero.status, 400);
  assert.equal(zero.data.error, 'amount_required');

  const badDate = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects/' + project.id + '/payments', { token: boss.token, body: { amount: 100, paidOn: '2026-13-40' } });
  assert.equal(badDate.status, 400);

  const memberPay = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects/' + project.id + '/payments', { token: kim.token, body: { amount: 100 } });
  assert.equal(memberPay.status, 403);

  const fin = await api(srv.base, 'GET', '/api/teams/' + team.id + '/finance', { token: boss.token });
  const firstPay = fin.data.projects[0].payments[0];
  const firstExp = fin.data.projects[0].expenses[0];
  const delPay = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/projects/' + project.id + '/payments/' + firstPay.id, { token: boss.token });
  assert.equal(delPay.status, 200);
  assert.equal(delPay.data.project.received, 1500000);
  assert.equal(delPay.data.project.receivable, 8500000);

  const delExp = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/projects/' + project.id + '/expenses/' + firstExp.id, { token: boss.token });
  assert.equal(delExp.status, 200);
  assert.equal(delExp.data.project.otherExpense, 200000);

  const patch = await api(srv.base, 'PATCH', '/api/teams/' + team.id + '/projects/' + project.id, { token: boss.token, body: { contractAmount: 12000000 } });
  assert.equal(patch.status, 200);
  assert.equal(patch.data.project.contractAmount, 12000000);
  assert.equal(patch.data.project.receivable, 10500000);
  assert.equal(patch.data.project.totalCost, 300000 + 20000 + 200000);
  assert.equal(patch.data.project.profit, 12000000 - 520000);

  const badPeriod = await api(srv.base, 'PATCH', '/api/teams/' + team.id + '/projects/' + project.id, { token: boss.token, body: { startedOn: '2026-12-31', endedOn: '2026-12-01' } });
  assert.equal(badPeriod.status, 400);
  assert.equal(badPeriod.data.error, 'invalid_period');

  const missing = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/projects/' + project.id + '/payments/pay_nope', { token: boss.token });
  assert.equal(missing.status, 404);
});

test('현장 보관(삭제) 시 손익 목록에서 빠진다', async () => {
  const p2 = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects', { token: boss.token, body: { name: '임시 현장', clientName: '원청', contractAmount: 1000000 } });
  assert.equal(p2.status, 200);
  const fin1 = await api(srv.base, 'GET', '/api/teams/' + team.id + '/finance', { token: boss.token });
  assert.equal(fin1.data.projects.length, 2);

  const arch = await api(srv.base, 'DELETE', '/api/teams/' + team.id + '/projects/' + p2.data.project.id, { token: boss.token });
  assert.equal(arch.status, 200);
  const fin2 = await api(srv.base, 'GET', '/api/teams/' + team.id + '/finance', { token: boss.token });
  assert.equal(fin2.data.projects.length, 1);
  assert.equal(fin2.data.summary.contractTotal, 12000000);
});
