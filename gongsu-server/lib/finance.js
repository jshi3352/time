'use strict';

const db = require('./db');
const { ApiError, nid, now, readJson, validDate, toNonNegInt, str } = require('./util');
const teams = require('./teams');

function getProject(teamId, pid) {
  return db.q1('SELECT * FROM projects WHERE id = ? AND team_id = ?', [pid, teamId]) || null;
}

function projectFinance(p) {
  const payments = db.q(
    'SELECT id, amount, paid_on, memo, created_at FROM project_payments WHERE project_id = ? ORDER BY paid_on ASC, created_at ASC', [p.id]
  ).map((r) => ({ id: r.id, amount: Number(r.amount), paidOn: r.paid_on, memo: r.memo || '', createdAt: r.created_at }));
  const expenses = db.q(
    'SELECT id, category, amount, spent_on, memo, created_at FROM project_expenses WHERE project_id = ? ORDER BY spent_on ASC, created_at ASC', [p.id]
  ).map((r) => ({ id: r.id, category: r.category, amount: Number(r.amount), spentOn: r.spent_on, memo: r.memo || '', createdAt: r.created_at }));
  const labor = db.q1(
    "SELECT COALESCE(SUM(gongsu * rate), 0) AS wage, COALESCE(SUM(expense), 0) AS exp, COALESCE(SUM(gongsu), 0) AS gongsu, COUNT(*) AS cnt " +
    "FROM attendance WHERE team_id = ? AND site_id = ? AND status = 'approved'", [p.team_id, p.id]);
  const contract = Number(p.contract_amount) || 0;
  const received = payments.reduce((a, x) => a + x.amount, 0);
  const laborCost = Math.round(Number(labor.wage) || 0);
  const attendanceExpense = Math.round(Number(labor.exp) || 0);
  const otherExpense = expenses.reduce((a, x) => a + x.amount, 0);
  const totalCost = laborCost + attendanceExpense + otherExpense;
  const receivable = contract - received;
  const profit = contract - totalCost;
  const marginPercent = contract > 0 ? Math.round((profit / contract) * 1000) / 10 : null;
  return {
    id: p.id,
    teamId: p.team_id,
    name: p.name,
    clientName: p.client_name || '',
    contractAmount: contract,
    startedOn: p.started_on || '',
    endedOn: p.ended_on || '',
    status: p.status,
    createdAt: p.created_at,
    received,
    receivable,
    overpaid: receivable < 0 ? -receivable : 0,
    receivedRate: contract > 0 ? Math.min(100, Math.round((received / contract) * 1000) / 10) : 0,
    laborCost,
    attendanceExpense,
    otherExpense,
    totalCost,
    profit,
    marginPercent,
    laborGongsu: Math.round((Number(labor.gongsu) || 0) * 10) / 10,
    laborCount: Number(labor.cnt) || 0,
    payments,
    expenses
  };
}

function teamFinance(teamId) {
  const projects = db.q("SELECT * FROM projects WHERE team_id = ? AND status = 'active' ORDER BY created_at ASC", [teamId]).map(projectFinance);
  const summary = projects.reduce((acc, p) => ({
    projectCount: acc.projectCount + 1,
    contractTotal: acc.contractTotal + p.contractAmount,
    receivedTotal: acc.receivedTotal + p.received,
    receivableTotal: acc.receivableTotal + p.receivable,
    laborCostTotal: acc.laborCostTotal + p.laborCost,
    attendanceExpenseTotal: acc.attendanceExpenseTotal + p.attendanceExpense,
    otherExpenseTotal: acc.otherExpenseTotal + p.otherExpense,
    totalCostTotal: acc.totalCostTotal + p.totalCost,
    profitTotal: acc.profitTotal + p.profit
  }), {
    projectCount: 0, contractTotal: 0, receivedTotal: 0, receivableTotal: 0, laborCostTotal: 0,
    attendanceExpenseTotal: 0, otherExpenseTotal: 0, totalCostTotal: 0, profitTotal: 0
  });
  summary.marginPercent = summary.contractTotal > 0
    ? Math.round((summary.profitTotal / summary.contractTotal) * 1000) / 10 : null;
  // 현장에 연결되지 않은 승인 출역(노무비)도 총계에 참고로 표시
  const unassigned = db.q1(
    "SELECT COALESCE(SUM(gongsu * rate), 0) AS wage, COALESCE(SUM(expense), 0) AS exp FROM attendance WHERE team_id = ? AND status = 'approved' AND (site_id IS NULL OR site_id = '')",
    [teamId]);
  summary.unassignedLaborCost = Math.round(Number(unassigned.wage) || 0);
  summary.unassignedAttendanceExpense = Math.round(Number(unassigned.exp) || 0);
  return { summary, projects };
}

function parseProjectInput(b, existing) {
  const name = b.name !== undefined ? str(b.name, 60) : (existing ? existing.name : '');
  if (!name) throw new ApiError(400, 'project_name_required', '현장 이름을 입력해 주세요');
  const clientName = b.clientName !== undefined ? str(b.clientName, 60) : (existing ? existing.client_name : '');
  const contractAmount = b.contractAmount !== undefined ? toNonNegInt(b.contractAmount, 0) : (existing ? Number(existing.contract_amount) : 0);
  let startedOn = b.startedOn !== undefined ? str(b.startedOn, 10) : (existing ? (existing.started_on || '') : '');
  let endedOn = b.endedOn !== undefined ? str(b.endedOn, 10) : (existing ? (existing.ended_on || '') : '');
  if (startedOn && !validDate(startedOn)) throw new ApiError(400, 'invalid_date', '시작일은 YYYY-MM-DD 형식이어야 해요');
  if (endedOn && !validDate(endedOn)) throw new ApiError(400, 'invalid_date', '종료일은 YYYY-MM-DD 형식이어야 해요');
  if (startedOn && endedOn && startedOn > endedOn) throw new ApiError(400, 'invalid_period', '종료일이 시작일보다 빠를 수 없어요');
  return { name, clientName, contractAmount, startedOn, endedOn };
}

function register(router) {
  // 현장 목록 — 관리자는 손익 포함, 팀원은 출역 입력용 이름만
  router.add('GET', '/api/teams/:id/projects', async (ctx) => {
    const { member } = teams.requireMember(ctx, ctx.params.id);
    if (member.role !== 'admin') {
      const list = db.q("SELECT id, name FROM projects WHERE team_id = ? AND status = 'active' ORDER BY created_at ASC", [ctx.params.id])
        .map((p) => ({ id: p.id, name: p.name }));
      return { ok: true, basic: true, projects: list };
    }
    const projects = db.q("SELECT * FROM projects WHERE team_id = ? AND status = 'active' ORDER BY created_at ASC", [ctx.params.id]).map(projectFinance);
    return { ok: true, basic: false, projects };
  });

  router.add('POST', '/api/teams/:id/projects', async (ctx) => {
    const { user, team } = teams.requireAdmin(ctx, ctx.params.id);
    const b = await readJson(ctx.req, 64 * 1024);
    const p = parseProjectInput(b, null);
    const id = nid('p');
    const t = now();
    db.run(
      "INSERT INTO projects(id, team_id, name, client_name, contract_amount, started_on, ended_on, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'active', ?,?,?)",
      [id, team.id, p.name, p.clientName, p.contractAmount, p.startedOn || null, p.endedOn || null, user.id, t, t]
    );
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'project_update', teamId: team.id, projectId: id });
    return { ok: true, project: projectFinance(getProject(team.id, id)), summary: teamFinance(team.id).summary };
  });

  router.add('PATCH', '/api/teams/:id/projects/:pid', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const existing = getProject(team.id, ctx.params.pid);
    if (!existing || existing.status !== 'active') throw new ApiError(404, 'project_not_found', '현장을 찾을 수 없어요');
    const b = await readJson(ctx.req, 64 * 1024);
    const p = parseProjectInput(b, existing);
    db.run('UPDATE projects SET name = ?, client_name = ?, contract_amount = ?, started_on = ?, ended_on = ?, updated_at = ? WHERE id = ?', [
      p.name, p.clientName, p.contractAmount, p.startedOn || null, p.endedOn || null, now(), existing.id
    ]);
    return { ok: true, project: projectFinance(getProject(team.id, existing.id)) };
  });

  router.add('DELETE', '/api/teams/:id/projects/:pid', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const existing = getProject(team.id, ctx.params.pid);
    if (!existing) throw new ApiError(404, 'project_not_found', '현장을 찾을 수 없어요');
    db.run("UPDATE projects SET status = 'archived', updated_at = ? WHERE id = ?", [now(), existing.id]);
    return { ok: true };
  });

  // 입금 내역(부분 입금)
  router.add('POST', '/api/teams/:id/projects/:pid/payments', async (ctx) => {
    const { user, team } = teams.requireAdmin(ctx, ctx.params.id);
    const project = getProject(team.id, ctx.params.pid);
    if (!project || project.status !== 'active') throw new ApiError(404, 'project_not_found', '현장을 찾을 수 없어요');
    const b = await readJson(ctx.req, 64 * 1024);
    const amount = toNonNegInt(b.amount, 0);
    if (amount <= 0) throw new ApiError(400, 'amount_required', '입금 금액을 입력해 주세요');
    const paidOn = b.paidOn ? str(b.paidOn, 10) : new Date().toISOString().slice(0, 10);
    if (!validDate(paidOn)) throw new ApiError(400, 'invalid_date', '입금일은 YYYY-MM-DD 형식이어야 해요');
    const id = nid('pay');
    db.run('INSERT INTO project_payments(id, project_id, team_id, amount, paid_on, memo, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)', [
      id, project.id, team.id, amount, paidOn, str(b.memo, 100), user.id, now()
    ]);
    return { ok: true, project: projectFinance(project), summary: teamFinance(team.id).summary };
  });

  router.add('DELETE', '/api/teams/:id/projects/:pid/payments/:payId', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const project = getProject(team.id, ctx.params.pid);
    if (!project) throw new ApiError(404, 'project_not_found', '현장을 찾을 수 없어요');
    const row = db.q1('SELECT * FROM project_payments WHERE id = ? AND project_id = ? AND team_id = ?', [ctx.params.payId, project.id, team.id]);
    if (!row) throw new ApiError(404, 'payment_not_found', '입금 내역을 찾을 수 없어요');
    db.run('DELETE FROM project_payments WHERE id = ?', [row.id]);
    return { ok: true, project: projectFinance(project), summary: teamFinance(team.id).summary };
  });

  // 기타 경비
  router.add('POST', '/api/teams/:id/projects/:pid/expenses', async (ctx) => {
    const { user, team } = teams.requireAdmin(ctx, ctx.params.id);
    const project = getProject(team.id, ctx.params.pid);
    if (!project || project.status !== 'active') throw new ApiError(404, 'project_not_found', '현장을 찾을 수 없어요');
    const b = await readJson(ctx.req, 64 * 1024);
    const amount = toNonNegInt(b.amount, 0);
    if (amount <= 0) throw new ApiError(400, 'amount_required', '지출 금액을 입력해 주세요');
    const spentOn = b.spentOn ? str(b.spentOn, 10) : new Date().toISOString().slice(0, 10);
    if (!validDate(spentOn)) throw new ApiError(400, 'invalid_date', '지출일은 YYYY-MM-DD 형식이어야 해요');
    const category = str(b.category, 20) || '기타';
    const id = nid('exp');
    db.run('INSERT INTO project_expenses(id, project_id, team_id, category, amount, spent_on, memo, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)', [
      id, project.id, team.id, category, amount, spentOn, str(b.memo, 100), user.id, now()
    ]);
    return { ok: true, project: projectFinance(project), summary: teamFinance(team.id).summary };
  });

  router.add('DELETE', '/api/teams/:id/projects/:pid/expenses/:expId', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const project = getProject(team.id, ctx.params.pid);
    if (!project) throw new ApiError(404, 'project_not_found', '현장을 찾을 수 없어요');
    const row = db.q1('SELECT * FROM project_expenses WHERE id = ? AND project_id = ? AND team_id = ?', [ctx.params.expId, project.id, team.id]);
    if (!row) throw new ApiError(404, 'expense_not_found', '지출 내역을 찾을 수 없어요');
    db.run('DELETE FROM project_expenses WHERE id = ?', [row.id]);
    return { ok: true, project: projectFinance(project), summary: teamFinance(team.id).summary };
  });

  // 팀 전체 손익 현황 (관리자 전용)
  router.add('GET', '/api/teams/:id/finance', async (ctx) => {
    teams.requireAdmin(ctx, ctx.params.id);
    const out = teamFinance(ctx.params.id);
    return { ok: true, summary: out.summary, projects: out.projects, generatedAt: now() };
  });
}

module.exports = { register, projectFinance, teamFinance };
