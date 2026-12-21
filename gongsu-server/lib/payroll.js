'use strict';

const db = require('./db');
const { ApiError, now, readJson, validDate, validMonth, monthRange, str, oneOf } = require('./util');
const teams = require('./teams');

/* 공수달력 앱(v1.3.x)의 세율 기본값과 같은 값 — 앱의 '정산 및 세금' 설정과 연계 */
const SETTLE_TAX_DEFAULTS = {
  simpleRate: 0.033,   // 간이 사업소득 (소득세 3% + 지방소득세 0.3%)
  dailyFree: 150000,   // 일용직 비과세 일당
  dailyRate: 0.06,     // 일용직 소득세율
  dailyCredit: 0.55,   // 일용직 세액공제
  localRate: 0.10,     // 지방소득세 (소득세의 10%)
  pension: 0.0475,     // 국민연금 근로자 부담
  health: 0.03595,     // 건강보험 근로자 부담
  ltcRate: 0.1314,     // 장기요양 (건강보험료의 13.14%)
  employ: 0.009        // 고용보험 근로자 부담
};

const TAX_METHODS = {
  daily: '일용직 (원천징수)',
  simple: '간이 (사업 3.3%)',
  insurance: '4대보험 (근로자 부담)',
  none: '공제 없음'
};

function taxConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  Object.keys(SETTLE_TAX_DEFAULTS).forEach((k) => {
    const v = Number(src[k]);
    out[k] = Number.isFinite(v) && v >= 0 ? v : SETTLE_TAX_DEFAULTS[k];
  });
  return out;
}

function computeDeduction(method, entries, totalWage, config) {
  const c = taxConfig(config);
  const m = TAX_METHODS[method] ? method : 'daily';
  if (m === 'none') return 0;
  if (m === 'simple') return Math.round(totalWage * c.simpleRate);
  if (m === 'insurance') {
    const pension = Math.round(totalWage * c.pension);
    const health = Math.round(totalWage * c.health);
    const ltc = Math.round(health * c.ltcRate);
    const employ = Math.round(totalWage * c.employ);
    return pension + health + ltc + employ;
  }
  // daily: 하루(출역 1건) 노임 중 일용직 비과세 일당(기본 15만원) 초과분에만 과세
  let raw = 0;
  entries.forEach((e) => {
    const over = Math.max(0, e.wage - c.dailyFree);
    raw += over * c.dailyRate * (1 - c.dailyCredit) * (1 + c.localRate);
  });
  return Math.round(raw);
}

function parseParams(get) {
  let from = str(get('from'), 10);
  let to = str(get('to'), 10);
  const month = str(get('month'), 7);
  if (validMonth(month) && !from && !to) {
    const r = monthRange(month);
    from = r.from;
    to = r.to;
  }
  if (!from || !to) {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const r = monthRange(`${y}-${m}`);
    from = from || r.from;
    to = to || r.to;
  }
  if (!validDate(from) || !validDate(to)) throw new ApiError(400, 'invalid_period', '기간은 YYYY-MM-DD 날짜로 보내 주세요');
  if (from > to) throw new ApiError(400, 'invalid_period', '종료일이 시작일보다 빠를 수 없어요');
  const days = Math.round((new Date(to + 'T00:00:00Z') - new Date(from + 'T00:00:00Z')) / 86400000) + 1;
  if (days > 366) throw new ApiError(400, 'period_too_long', '기간은 최대 1년까지 만들 수 있어요');
  const siteId = str(get('siteId'), 40);
  const taxMethod = oneOf(str(get('taxMethod'), 12) || 'daily', Object.keys(TAX_METHODS), 'daily');
  let config = null;
  const tcRaw = str(get('tc'), 4000);
  if (tcRaw) {
    try {
      const json = Buffer.from(tcRaw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      config = JSON.parse(json);
    } catch (e) {
      config = null;
    }
  }
  return { from, to, siteId, taxMethod, taxConfig: taxConfig(config) };
}

function computeStatement(team, params) {
  let site = null;
  if (params.siteId && params.siteId !== 'all') {
    site = db.q1('SELECT * FROM projects WHERE id = ? AND team_id = ?', [params.siteId, team.id]);
    if (!site) throw new ApiError(400, 'invalid_site', '이 팀의 현장이 아니에요');
  }
  let sql = "SELECT a.*, u.name AS user_name FROM attendance a LEFT JOIN users u ON u.id = a.user_id " +
    "WHERE a.team_id = ? AND a.status = 'approved' AND a.work_date >= ? AND a.work_date <= ?";
  const qp = [team.id, params.from, params.to];
  if (site) { sql += ' AND a.site_id = ?'; qp.push(site.id); }
  sql += ' ORDER BY a.user_id ASC, a.work_date ASC';
  const rows = db.q(sql, qp);

  const byUser = new Map();
  rows.forEach((a) => {
    if (!byUser.has(a.user_id)) byUser.set(a.user_id, { userId: a.user_id, name: a.user_name || '팀원', entries: [] });
    const g = Number(a.gongsu) || 0;
    const rate = Number(a.rate) || 0;
    byUser.get(a.user_id).entries.push({
      id: a.id,
      date: a.work_date,
      siteId: a.site_id || null,
      siteName: a.site_name || '',
      gongsu: g,
      rate,
      wage: Math.round(g * rate),
      expense: Number(a.expense) || 0,
      memo: a.memo || ''
    });
  });

  const outRows = [];
  byUser.forEach((u) => {
    const totalGongsu = Math.round(u.entries.reduce((s, e) => s + e.gongsu, 0) * 10) / 10;
    const wage = u.entries.reduce((s, e) => s + e.wage, 0);
    const expense = u.entries.reduce((s, e) => s + e.expense, 0);
    const gross = wage + expense;
    const workDays = u.entries.filter((e) => e.gongsu > 0).length;
    const deduction = computeDeduction(params.taxMethod, u.entries, wage, params.taxConfig);
    const rates = new Set(u.entries.map((e) => e.rate));
    const unitRate = rates.size === 1 ? u.entries[0].rate : (totalGongsu > 0 ? Math.round(wage / totalGongsu) : 0);
    outRows.push({
      userId: u.userId,
      name: u.name,
      workDays,
      totalGongsu,
      unitRate,
      wage,
      expense,
      gross,
      deduction,
      net: gross - deduction,
      entries: u.entries
    });
  });
  outRows.sort((a, b) => a.name.localeCompare(b.name, 'ko'));

  const totals = outRows.reduce((acc, r) => ({
    members: acc.members + 1,
    workDays: acc.workDays + r.workDays,
    totalGongsu: Math.round((acc.totalGongsu + r.totalGongsu) * 10) / 10,
    wage: acc.wage + r.wage,
    expense: acc.expense + r.expense,
    gross: acc.gross + r.gross,
    deduction: acc.deduction + r.deduction,
    net: acc.net + r.net
  }), { members: 0, workDays: 0, totalGongsu: 0, wage: 0, expense: 0, gross: 0, deduction: 0, net: 0 });

  return {
    team: { id: team.id, name: team.name, ownerName: (db.q1('SELECT name FROM users WHERE id = ?', [team.owner_id]) || {}).name || '' },
    period: { from: params.from, to: params.to },
    site: site ? { id: site.id, name: site.name } : null,
    taxMethod: params.taxMethod,
    taxMethodLabel: TAX_METHODS[params.taxMethod] || TAX_METHODS.daily,
    taxConfig: params.taxConfig,
    rows: outRows,
    totals,
    generatedAt: now(),
    notice: '실제 세금은 신고 방식과 소득에 따라 달라질 수 있어요. 참고용 예상 금액이에요.'
  };
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function statementToCsv(st) {
  const lines = [];
  const push = (arr) => lines.push(arr.map(csvCell).join(','));
  push(['노무비 명세서']);
  push(['팀명', st.team.name]);
  push(['기간', st.period.from + ' ~ ' + st.period.to]);
  push(['현장', st.site ? st.site.name : '전체']);
  push(['공제방식', st.taxMethodLabel]);
  push(['생성일', new Date(st.generatedAt).toISOString().slice(0, 10)]);
  push([]);
  push(['성명', '출역일수', '총공수', '단가', '노임', '식대·경비', '세전합계', '원천징수·공제', '실수령액']);
  st.rows.forEach((r) => {
    push([r.name, r.workDays, r.totalGongsu, r.unitRate, r.wage, r.expense, r.gross, r.deduction, r.net]);
  });
  const t = st.totals;
  push(['합계', t.workDays, t.totalGongsu, '', t.wage, t.expense, t.gross, t.deduction, t.net]);
  push([]);
  push([st.notice]);
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function register(router) {
  const build = (team, params) => ({ ok: true, statement: computeStatement(team, params) });

  router.add('POST', '/api/teams/:id/payroll', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const b = await readJson(ctx.req, 128 * 1024);
    const params = parseParams((k) => (b[k] !== undefined && b[k] !== null ? String(b[k]) : ''));
    if (b.taxConfig && typeof b.taxConfig === 'object') params.taxConfig = taxConfig(b.taxConfig);
    return build(team, params);
  });

  router.add('GET', '/api/teams/:id/payroll', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const params = parseParams((k) => ctx.query.get(k) || '');
    return build(team, params);
  });

  router.add('GET', '/api/teams/:id/payroll.csv', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const params = parseParams((k) => ctx.query.get(k) || '');
    const st = computeStatement(team, params);
    const csv = statementToCsv(st);
    const fileName = '노무비명세서_' + (team.name || '팀') + '_' + params.from.slice(0, 7) + '.csv';
    const buf = Buffer.from(csv, 'utf8');
    ctx.res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    ctx.res.setHeader('Content-Length', buf.length);
    ctx.res.setHeader('Content-Disposition', 'attachment; filename="payroll_' + params.from.slice(0, 7) + '.csv"; filename*=UTF-8\'\'' + encodeURIComponent(fileName));
    ctx.res.setHeader('Cache-Control', 'no-store');
    ctx.res.writeHead(200);
    ctx.res.end(buf);
  });
}

module.exports = { register, computeStatement, statementToCsv, computeDeduction, taxConfig, SETTLE_TAX_DEFAULTS, TAX_METHODS, parseParams };
