'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, devLogin, createTeam, joinTeam } = require('./helpers');

let srv, boss, kim, lee, park, team, projectA;

async function attendance(token, date, gongsu, rate, expense, siteId) {
  const s = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', {
    token, body: { date, gongsu, rate, expense: expense || 0, siteId: siteId || undefined }
  });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const a = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance/' + s.data.attendance.id + '/approve', { token: boss.token });
  assert.equal(a.status, 200);
  return a.data.attendance;
}

test.before(async () => {
  srv = await startServer();
  boss = await devLogin(srv.base, 'pboss', '명세반장');
  kim = await devLogin(srv.base, 'pkim', '김팀원');
  lee = await devLogin(srv.base, 'plee', '이팀원');
  park = await devLogin(srv.base, 'ppark', '박대기');
  team = await createTeam(srv.base, boss.token, '명세팀');
  await joinTeam(srv.base, kim.token, team.inviteCode, '김팀원');
  await joinTeam(srv.base, lee.token, team.inviteCode, '이팀원');
  await joinTeam(srv.base, park.token, team.inviteCode, '박대기');
  const p = await api(srv.base, 'POST', '/api/teams/' + team.id + '/projects', { token: boss.token, body: { name: '성정 현장A', clientName: '원청', contractAmount: 5000000 } });
  projectA = p.data.project;

  await attendance(kim.token, '2026-12-01', 1, 200000, 10000, null);
  await attendance(kim.token, '2026-12-02', 1.5, 200000, 10000, null);
  await attendance(kim.token, '2026-12-05', 1, 200000, 5000, projectA.id);
  await attendance(kim.token, '2026-11-30', 1, 200000, 0, null); // 기간 밖
  await attendance(lee.token, '2026-12-01', 1, 150000, 0, null);
  // 승인 대기(박) → 명세서에 빠져야 한다
  const pending = await api(srv.base, 'POST', '/api/teams/' + team.id + '/attendance', { token: park.token, body: { date: '2026-12-01', gongsu: 1, rate: 300000 } });
  assert.equal(pending.status, 200);
});
test.after(async () => { if (srv) await srv.stop(); });

test('명세서는 관리자 전용', async () => {
  const r = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', { token: kim.token, body: { from: '2026-12-01', to: '2026-12-31' } });
  assert.equal(r.status, 403);
  assert.equal(r.data.error, 'admin_only');
  const c = await api(srv.base, 'GET', '/api/teams/' + team.id + '/payroll.csv?month=2026-12', { token: kim.token });
  assert.equal(c.status, 403);
});

test('승인된 공수만 집계 · 기간/현장 필터 · 공제 없음 계산', async () => {
  const r = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', {
    token: boss.token, body: { from: '2026-12-01', to: '2026-12-31', taxMethod: 'none' }
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const st = r.data.statement;
  assert.equal(st.team.name, '명세팀');
  assert.deepEqual(st.period, { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(st.site, null);
  assert.equal(st.taxMethod, 'none');
  assert.equal(st.rows.length, 2, '승인 대기(박)와 기간 밖(11-30)은 제외');
  assert.deepEqual(st.rows.map((x) => x.name), ['김팀원', '이팀원']);

  const k = st.rows[0];
  assert.equal(k.workDays, 3);
  assert.equal(k.totalGongsu, 3.5);
  assert.equal(k.unitRate, 200000);
  assert.equal(k.wage, 700000);
  assert.equal(k.expense, 25000);
  assert.equal(k.gross, 725000);
  assert.equal(k.deduction, 0);
  assert.equal(k.net, 725000);
  assert.equal(k.entries.length, 3);
  assert.equal(k.entries[0].date, '2026-12-01');

  const l = st.rows[1];
  assert.equal(l.workDays, 1);
  assert.equal(l.totalGongsu, 1);
  assert.equal(l.wage, 150000);
  assert.equal(l.expense, 0);
  assert.equal(l.gross, 150000);
  assert.equal(l.net, 150000);

  assert.deepEqual(st.totals, {
    members: 2, workDays: 4, totalGongsu: 4.5, wage: 850000, expense: 25000, gross: 875000, deduction: 0, net: 875000
  });

  // month 파라미터로도 같은 기간
  const m = await api(srv.base, 'GET', '/api/teams/' + team.id + '/payroll?month=2026-12&taxMethod=none', { token: boss.token });
  assert.equal(m.status, 200);
  assert.deepEqual(m.data.statement.totals, st.totals);

  // 현장 필터
  const site = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', {
    token: boss.token, body: { from: '2026-12-01', to: '2026-12-31', siteId: projectA.id, taxMethod: 'none' }
  });
  assert.equal(site.status, 200);
  assert.deepEqual(site.data.statement.site, { id: projectA.id, name: '성정 현장A' });
  assert.equal(site.data.statement.rows.length, 1);
  assert.equal(site.data.statement.rows[0].totalGongsu, 1);
  assert.equal(site.data.statement.rows[0].wage, 200000);
  assert.equal(site.data.statement.rows[0].expense, 5000);
  assert.equal(site.data.statement.totals.gross, 205000);
});

test('공제 방식: 간이 3.3% · 일용직 원천징수 · 4대보험 — 공수달력 앱 세율 기본값과 동일', async () => {
  // 간이 3.3%
  const simple = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', {
    token: boss.token, body: { month: '2026-12', taxMethod: 'simple' }
  });
  const ks = simple.data.statement.rows[0];
  const ls = simple.data.statement.rows[1];
  assert.equal(ks.deduction, Math.round(700000 * 0.033)); // 23100
  assert.equal(ks.net, 725000 - 23100);
  assert.equal(ls.deduction, Math.round(150000 * 0.033)); // 4950
  assert.equal(simple.data.statement.totals.deduction, 23100 + 4950);

  // 일용직: 하루 노임 15만원 초과분에만 6% × (1-55%) × (1+10%)
  const daily = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', {
    token: boss.token, body: { month: '2026-12', taxMethod: 'daily' }
  });
  // 김: 200000(초과 50000→1485) + 300000(초과 150000→4455) + 200000(1485) = 7425 ; 이: 150000 → 0
  assert.equal(daily.data.statement.rows[0].deduction, 7425);
  assert.equal(daily.data.statement.rows[0].net, 725000 - 7425);
  assert.equal(daily.data.statement.rows[1].deduction, 0);
  assert.equal(daily.data.statement.totals.deduction, 7425);

  // 4대보험(근로자 부담) — 노임 기준
  const ins = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', {
    token: boss.token, body: { month: '2026-12', taxMethod: 'insurance' }
  });
  const pension = Math.round(700000 * 0.0475);
  const health = Math.round(700000 * 0.03595);
  const ltc = Math.round(health * 0.1314);
  const employ = Math.round(700000 * 0.009);
  const kimIns = pension + health + ltc + employ;
  const lp = Math.round(150000 * 0.0475);
  const lh = Math.round(150000 * 0.03595);
  const ll = Math.round(lh * 0.1314);
  const le = Math.round(150000 * 0.009);
  assert.equal(ins.data.statement.rows[0].deduction, kimIns);
  assert.equal(ins.data.statement.rows[1].deduction, lp + lh + ll + le);
  assert.equal(ins.data.statement.totals.deduction, kimIns + lp + lh + ll + le);

  // 세율 직접 입력(taxConfig)
  const custom = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', {
    token: boss.token, body: { month: '2026-12', taxMethod: 'simple', taxConfig: { simpleRate: 0.05 } }
  });
  assert.equal(custom.data.statement.rows[0].deduction, 35000);
  assert.equal(custom.data.statement.rows[1].deduction, 7500);
  assert.equal(custom.data.statement.taxConfig.dailyFree, 150000, '지정하지 않은 값은 기본값 유지');
});

test('CSV: UTF-8 BOM · 엑셀 호환 · 한글 헤더/금액/합계 포함', async () => {
  const r = await api(srv.base, 'GET', '/api/teams/' + team.id + '/payroll.csv?month=2026-12&taxMethod=daily', { token: boss.token });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.match(r.headers.get('content-disposition'), /filename\*=UTF-8''/);
  assert.ok(r.buf, 'binary body');
  // UTF-8 BOM
  assert.deepEqual(Array.from(r.buf.slice(0, 3)), [0xEF, 0xBB, 0xBF]);
  const text = r.buf.toString('utf8');
  assert.ok(text.includes('\r\n'), 'CRLF 줄바꿈(엑셀 호환)');
  const lines = text.replace(/^\uFEFF/, '').split('\r\n');
  assert.equal(lines[0], '노무비 명세서');
  assert.ok(lines.some((l) => l.includes('팀명,명세팀')));
  assert.ok(lines.some((l) => l.includes('기간,2026-12-01 ~ 2026-12-31')));
  assert.ok(lines.some((l) => l.includes('공제방식,일용직 (원천징수)')));
  const headerIdx = lines.findIndex((l) => l === '성명,출역일수,총공수,단가,노임,식대·경비,세전합계,원천징수·공제,실수령액');
  assert.ok(headerIdx > 0, '헤더 줄 존재');
  const kimRow = lines[headerIdx + 1].split(',');
  assert.deepEqual(kimRow, ['김팀원', '3', '3.5', '200000', '700000', '25000', '725000', '7425', '717575']);
  const leeRow = lines[headerIdx + 2].split(',');
  assert.deepEqual(leeRow, ['이팀원', '1', '1', '150000', '150000', '0', '150000', '0', '150000']);
  const totalRow = lines[headerIdx + 3].split(',');
  assert.deepEqual(totalRow, ['합계', '4', '4.5', '', '850000', '25000', '875000', '7425', '867575']);
});

test('기간 검증 · 기록 없는 기간 · 잘못된 현장', async () => {
  const bad = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', { token: boss.token, body: { from: '2026-12-31', to: '2026-12-01' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'invalid_period');
  const badDate = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', { token: boss.token, body: { from: '2026-12-01', to: '2026-12-99' } });
  assert.equal(badDate.status, 400);
  const tooLong = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', { token: boss.token, body: { from: '2025-01-01', to: '2026-12-31' } });
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.data.error, 'period_too_long');
  const badSite = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', { token: boss.token, body: { month: '2026-12', siteId: 'p_wrong' } });
  assert.equal(badSite.status, 400);
  assert.equal(badSite.data.error, 'invalid_site');

  const empty = await api(srv.base, 'POST', '/api/teams/' + team.id + '/payroll', { token: boss.token, body: { month: '2025-01' } });
  assert.equal(empty.status, 200);
  assert.equal(empty.data.statement.rows.length, 0);
  assert.equal(empty.data.statement.totals.gross, 0);
});
