'use strict';

const crypto = require('crypto');
const db = require('./db');
const { ApiError, nid, now, readJson, readBody, validDate, toNonNegInt, str } = require('./util');
const auth = require('./auth');

const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function newInviteCode() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const bytes = crypto.randomBytes(6);
    let code = '';
    for (let i = 0; i < 6; i++) code += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
    if (!db.q1('SELECT id FROM teams WHERE invite_code = ?', [code])) return code;
  }
  return 'T' + crypto.randomBytes(5).toString('hex').toUpperCase();
}

function getTeam(teamId) {
  return db.q1('SELECT * FROM teams WHERE id = ?', [teamId]) || null;
}

function getMembership(teamId, userId) {
  return db.q1("SELECT * FROM team_members WHERE team_id = ? AND user_id = ? AND status = 'active'", [teamId, userId]) || null;
}

function memberRow(teamId, userId) {
  return db.q1("SELECT * FROM team_members WHERE team_id = ? AND user_id = ? AND status = 'active'", [teamId, userId]);
}

function requireMember(ctx, teamId) {
  const user = auth.requireUser(ctx);
  const team = getTeam(teamId);
  if (!team) throw new ApiError(404, 'team_not_found', '팀을 찾을 수 없어요');
  const member = getMembership(teamId, user.id);
  if (!member) throw new ApiError(403, 'not_team_member', '이 팀의 팀원만 볼 수 있어요');
  return { user, team, member };
}

function requireAdmin(ctx, teamId) {
  const out = requireMember(ctx, teamId);
  if (out.member.role !== 'admin') throw new ApiError(403, 'admin_only', '팀 관리자(반장/팀장)만 할 수 있어요');
  return out;
}

function memberList(teamId) {
  const rows = db.q(
    "SELECT tm.user_id, tm.role, tm.display_name, tm.joined_at, u.name AS user_name, u.email " +
    "FROM team_members tm LEFT JOIN users u ON u.id = tm.user_id " +
    "WHERE tm.team_id = ? AND tm.status = 'active' ORDER BY CASE tm.role WHEN 'admin' THEN 0 ELSE 1 END, tm.joined_at ASC",
    [teamId]
  );
  return rows.map((r) => ({
    userId: r.user_id,
    name: r.user_name || r.display_name || '팀원',
    displayName: r.display_name || r.user_name || '팀원',
    role: r.role,
    joinedAt: r.joined_at
  }));
}

function serializeTeam(team, viewerMember) {
  const members = memberList(team.id);
  return {
    id: team.id,
    name: team.name,
    ownerId: team.owner_id,
    myRole: viewerMember ? viewerMember.role : null,
    isAdmin: Boolean(viewerMember && viewerMember.role === 'admin'),
    inviteCode: viewerMember && viewerMember.role === 'admin' ? team.invite_code : undefined,
    createdAt: team.created_at,
    memberCount: members.length,
    members
  };
}

function serializeAttendance(a, name) {
  return {
    id: a.id,
    teamId: a.team_id,
    userId: a.user_id,
    memberName: name || '',
    date: a.work_date,
    siteId: a.site_id || null,
    siteName: a.site_name || '',
    gongsu: Number(a.gongsu),
    rate: Number(a.rate),
    expense: Number(a.expense),
    wage: Math.round(Number(a.gongsu) * Number(a.rate)),
    memo: a.memo || '',
    status: a.status,
    rejectReason: a.reject_reason || '',
    reviewedBy: a.reviewed_by || null,
    reviewedAt: a.reviewed_at || null,
    createdAt: a.created_at,
    updatedAt: a.updated_at || a.created_at
  };
}

function userName(userId) {
  const u = db.q1('SELECT name, email FROM users WHERE id = ?', [userId]);
  return u ? (u.name || (u.email ? u.email.split('@')[0] : '팀원')) : '팀원';
}

function getAttendanceRow(teamId, attId) {
  return db.q1('SELECT * FROM attendance WHERE id = ? AND team_id = ?', [attId, teamId]);
}

function parseGongsu(v) {
  const g = Number(v);
  if (!Number.isFinite(g) || g < 0 || g > 10) return null;
  const doubled = g * 2;
  if (Math.abs(doubled - Math.round(doubled)) > 1e-9) return null;
  return Math.round(g * 10) / 10;
}

function register(router) {
  /* ── 팀 ── */
  router.add('POST', '/api/teams', async (ctx) => {
    const user = auth.requireUser(ctx);
    const b = await readJson(ctx.req, 64 * 1024);
    const name = str(b.name, 60);
    if (!name) throw new ApiError(400, 'team_name_required', '팀 이름을 입력해 주세요');
    const t = now();
    const id = nid('t');
    const code = newInviteCode();
    db.tx(() => {
      db.run('INSERT INTO teams(id, name, owner_id, invite_code, created_at, updated_at) VALUES (?,?,?,?,?,?)', [id, name, user.id, code, t, t]);
      db.run("INSERT INTO team_members(team_id, user_id, role, display_name, joined_at, status) VALUES (?,?,?,?,?, 'active')", [id, user.id, 'admin', user.name || '', t]);
    });
    const team = getTeam(id);
    ctx.hub.broadcastAll((ws) => ws._user && ws._user.id === user.id, { type: 'team_update', teamId: id });
    return { ok: true, team: serializeTeam(team, getMembership(id, user.id)) };
  });

  router.add('GET', '/api/teams', async (ctx) => {
    const user = auth.requireUser(ctx);
    const rows = db.q(
      "SELECT t.*, tm.role AS my_role, tm.display_name, tm.joined_at FROM team_members tm JOIN teams t ON t.id = tm.team_id " +
      "WHERE tm.user_id = ? AND tm.status = 'active' ORDER BY tm.joined_at ASC", [user.id]);
    const teams = rows.map((r) => {
      const members = memberList(r.id);
      const adminCount = members.filter((m) => m.role === 'admin').length;
      const pending = db.q1("SELECT COUNT(*) AS c FROM attendance WHERE team_id = ? AND status = 'pending'", [r.id]);
      return {
        id: r.id,
        name: r.name,
        ownerId: r.owner_id,
        myRole: r.my_role,
        isAdmin: r.my_role === 'admin',
        inviteCode: r.my_role === 'admin' ? r.invite_code : undefined,
        memberCount: members.length,
        adminCount,
        pendingCount: r.my_role === 'admin' ? Number(pending ? pending.c : 0) : 0,
        createdAt: r.created_at,
        joinedAt: r.joined_at
      };
    });
    return { ok: true, teams };
  });

  router.add('POST', '/api/teams/join', async (ctx) => {
    const user = auth.requireUser(ctx);
    const b = await readJson(ctx.req, 64 * 1024);
    const code = str(b.inviteCode, 20).toUpperCase();
    if (!code) throw new ApiError(400, 'invite_code_required', '초대 코드를 입력해 주세요');
    const team = db.q1('SELECT * FROM teams WHERE invite_code = ?', [code]);
    if (!team) throw new ApiError(404, 'invalid_invite_code', '초대 코드가 맞지 않아요. 팀 관리자에게 다시 확인해 주세요.');
    const existing = db.q1('SELECT * FROM team_members WHERE team_id = ? AND user_id = ?', [team.id, user.id]);
    const t = now();
    const displayName = str(b.displayName, 40) || user.name || '';
    if (existing) {
      if (existing.status !== 'active') {
        db.run("UPDATE team_members SET status = 'active', display_name = ?, joined_at = ? WHERE team_id = ? AND user_id = ?", [displayName || existing.display_name, t, team.id, user.id]);
      }
    } else {
      db.run("INSERT INTO team_members(team_id, user_id, role, display_name, joined_at, status) VALUES (?,?,?,?,?, 'active')", [team.id, user.id, 'member', displayName, t]);
    }
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'team_update', teamId: team.id });
    return { ok: true, team: serializeTeam(team, getMembership(team.id, user.id)) };
  });

  router.add('GET', '/api/teams/:id', async (ctx) => {
    const { user, team, member } = requireMember(ctx, ctx.params.id);
    return { ok: true, team: serializeTeam(team, member), me: { userId: user.id, name: user.name } };
  });

  router.add('PATCH', '/api/teams/:id', async (ctx) => {
    const { user, team } = requireAdmin(ctx, ctx.params.id);
    const b = await readJson(ctx.req, 64 * 1024);
    const name = b.name !== undefined ? str(b.name, 60) : team.name;
    if (!name) throw new ApiError(400, 'team_name_required', '팀 이름을 입력해 주세요');
    db.run('UPDATE teams SET name = ?, updated_at = ? WHERE id = ?', [name, now(), team.id]);
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'team_update', teamId: team.id });
    return { ok: true, team: serializeTeam(getTeam(team.id), getMembership(team.id, user.id)) };
  });

  router.add('POST', '/api/teams/:id/invite/rotate', async (ctx) => {
    const { team } = requireAdmin(ctx, ctx.params.id);
    const code = newInviteCode();
    db.run('UPDATE teams SET invite_code = ?, updated_at = ? WHERE id = ?', [code, now(), team.id]);
    return { ok: true, inviteCode: code };
  });

  router.add('GET', '/api/teams/:id/members', async (ctx) => {
    const { team } = requireMember(ctx, ctx.params.id);
    return { ok: true, members: memberList(team.id) };
  });

  router.add('PATCH', '/api/teams/:id/members/:userId', async (ctx) => {
    const { team } = requireAdmin(ctx, ctx.params.id);
    const targetId = ctx.params.userId;
    const target = getMembership(team.id, targetId);
    if (!target) throw new ApiError(404, 'member_not_found', '팀원을 찾을 수 없어요');
    if (targetId === team.owner_id) throw new ApiError(400, 'owner_role_fixed', '팀을 만든 관리자는 역할을 바꿀 수 없어요');
    const b = await readJson(ctx.req, 32 * 1024);
    const role = b.role === 'admin' ? 'admin' : 'member';
    db.run('UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?', [role, team.id, targetId]);
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'team_update', teamId: team.id });
    return { ok: true, members: memberList(team.id) };
  });

  router.add('DELETE', '/api/teams/:id/members/:userId', async (ctx) => {
    const { team } = requireAdmin(ctx, ctx.params.id);
    const targetId = ctx.params.userId;
    if (targetId === team.owner_id) throw new ApiError(400, 'owner_cannot_remove', '팀을 만든 관리자는 내보낼 수 없어요');
    if (targetId === ctx.auth.user.id) throw new ApiError(400, 'cannot_remove_self', '본인은 내보낼 수 없어요');
    const target = getMembership(team.id, targetId);
    if (!target) throw new ApiError(404, 'member_not_found', '팀원을 찾을 수 없어요');
    db.run("UPDATE team_members SET status = 'removed' WHERE team_id = ? AND user_id = ?", [team.id, targetId]);
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'team_update', teamId: team.id });
    return { ok: true, members: memberList(team.id) };
  });

  router.add('POST', '/api/teams/:id/leave', async (ctx) => {
    const { user, team, member } = requireMember(ctx, ctx.params.id);
    if (team.owner_id === user.id) throw new ApiError(400, 'owner_cannot_leave', '팀을 만든 관리자는 팀을 나갈 수 없어요');
    db.run("UPDATE team_members SET status = 'left' WHERE team_id = ? AND user_id = ?", [team.id, user.id]);
    return { ok: true };
  });

  /* ── 출역(공수) 제출 · 승인 ── */
  router.add('POST', '/api/teams/:id/attendance', async (ctx) => {
    const { user, team, member } = requireMember(ctx, ctx.params.id);
    const b = await readJson(ctx.req, 64 * 1024);
    const date = str(b.date, 10);
    if (!validDate(date)) throw new ApiError(400, 'invalid_date', '날짜는 YYYY-MM-DD 형식으로 보내 주세요');
    const gongsu = parseGongsu(b.gongsu);
    if (gongsu === null) throw new ApiError(400, 'invalid_gongsu', '공수는 0.5 단위(0 ~ 10)로 입력해 주세요');
    const rate = toNonNegInt(b.rate, 0);
    const expense = toNonNegInt(b.expense, 0);
    let siteId = b.siteId ? str(b.siteId, 40) : null;
    let siteName = str(b.siteName, 60);
    if (siteId) {
      const p = db.q1("SELECT * FROM projects WHERE id = ? AND team_id = ? AND status = 'active'", [siteId, team.id]);
      if (!p) throw new ApiError(400, 'invalid_site', '이 팀의 현장이 아니에요');
      if (!siteName) siteName = p.name;
    }
    const memo = str(b.memo, 200);
    const existing = db.q1('SELECT * FROM attendance WHERE team_id = ? AND user_id = ? AND work_date = ?', [team.id, user.id, date]);
    const t = now();
    let id;
    if (existing) {
      if (existing.status === 'approved') {
        throw new ApiError(409, 'already_approved', '이미 승인된 출역이에요. 관리자가 반려해야 다시 제출할 수 있어요.');
      }
      id = existing.id;
      db.run(
        "UPDATE attendance SET site_id = ?, site_name = ?, gongsu = ?, rate = ?, expense = ?, memo = ?, status = 'pending', reject_reason = NULL, reviewed_by = NULL, reviewed_at = NULL, updated_at = ? WHERE id = ?",
        [siteId, siteName, gongsu, rate, expense, memo, t, id]
      );
    } else {
      id = nid('a');
      db.run(
        "INSERT INTO attendance(id, team_id, user_id, work_date, site_id, site_name, gongsu, rate, expense, memo, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?,?)",
        [id, team.id, user.id, date, siteId, siteName, gongsu, rate, expense, memo, t, t]
      );
    }
    const row = getAttendanceRow(team.id, id);
    const out = serializeAttendance(row, userName(row.user_id));
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'attendance_submitted', teamId: team.id, attendance: out });
    return { ok: true, attendance: out };
  });

  router.add('GET', '/api/teams/:id/attendance', async (ctx) => {
    const { user, team, member } = requireMember(ctx, ctx.params.id);
    const status = str(ctx.query.get('status') || 'all', 10);
    const from = ctx.query.get('from');
    const to = ctx.query.get('to');
    const userId = ctx.query.get('userId');
    let sql = 'SELECT * FROM attendance WHERE team_id = ?';
    const params = [team.id];
    if (status && status !== 'all') { sql += ' AND status = ?'; params.push(status); }
    if (from && validDate(from)) { sql += ' AND work_date >= ?'; params.push(from); }
    if (to && validDate(to)) { sql += ' AND work_date <= ?'; params.push(to); }
    if (member.role !== 'admin') { sql += ' AND user_id = ?'; params.push(user.id); }
    else if (userId) { sql += ' AND user_id = ?'; params.push(str(userId, 40)); }
    sql += ' ORDER BY work_date DESC, created_at DESC LIMIT 500';
    const rows = db.q(sql, params).map((r) => serializeAttendance(r, userName(r.user_id)));
    return { ok: true, attendance: rows, myRole: member.role };
  });

  router.add('POST', '/api/teams/:id/attendance/:attId/approve', async (ctx) => {
    const { user, team } = requireAdmin(ctx, ctx.params.id);
    const row = getAttendanceRow(team.id, ctx.params.attId);
    if (!row) throw new ApiError(404, 'attendance_not_found', '출역 기록을 찾을 수 없어요');
    if (row.status !== 'approved') {
      const t = now();
      db.run("UPDATE attendance SET status = 'approved', reject_reason = NULL, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?", [user.id, t, t, row.id]);
      ctx.hub.broadcastRoom('team:' + team.id, { type: 'attendance_update', teamId: team.id, attendance: serializeAttendance(getAttendanceRow(team.id, row.id), userName(row.user_id)) });
    }
    const fresh = getAttendanceRow(team.id, row.id);
    return { ok: true, attendance: serializeAttendance(fresh, userName(fresh.user_id)) };
  });

  router.add('POST', '/api/teams/:id/attendance/:attId/reject', async (ctx) => {
    const { user, team } = requireAdmin(ctx, ctx.params.id);
    const row = getAttendanceRow(team.id, ctx.params.attId);
    if (!row) throw new ApiError(404, 'attendance_not_found', '출역 기록을 찾을 수 없어요');
    const b = await readJson(ctx.req, 32 * 1024);
    const reason = str(b.reason, 200);
    if (!reason) throw new ApiError(400, 'reason_required', '반려 사유를 적어 주세요');
    const t = now();
    db.run("UPDATE attendance SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?", [reason, user.id, t, t, row.id]);
    const fresh = getAttendanceRow(team.id, row.id);
    const out = serializeAttendance(fresh, userName(fresh.user_id));
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'attendance_update', teamId: team.id, attendance: out });
    return { ok: true, attendance: out };
  });

  router.add('DELETE', '/api/teams/:id/attendance/:attId', async (ctx) => {
    const { user, team, member } = requireMember(ctx, ctx.params.id);
    const row = getAttendanceRow(team.id, ctx.params.attId);
    if (!row) throw new ApiError(404, 'attendance_not_found', '출역 기록을 찾을 수 없어요');
    if (member.role !== 'admin' && row.user_id !== user.id) throw new ApiError(403, 'forbidden', '본인 출역만 지울 수 있어요');
    if (member.role !== 'admin' && row.status === 'approved') throw new ApiError(409, 'already_approved', '승인된 출역은 관리자만 정리할 수 있어요');
    db.run('DELETE FROM attendance WHERE id = ?', [row.id]);
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'attendance_update', teamId: team.id, deletedId: row.id });
    return { ok: true };
  });

  // 승인된 출역 동기화(중복 저장 방지: id 기준 upsert 용)
  router.add('GET', '/api/teams/:id/sync', async (ctx) => {
    const { team } = requireMember(ctx, ctx.params.id);
    const since = Number(ctx.query.get('since')) || 0;
    const rows = db.q(
      "SELECT * FROM attendance WHERE team_id = ? AND status = 'approved' AND COALESCE(updated_at, created_at) > ? ORDER BY work_date ASC, updated_at ASC",
      [team.id, since]
    );
    const entries = rows.map((r) => {
      const a = serializeAttendance(r, userName(r.user_id));
      return {
        id: a.id, date: a.date, userId: a.userId, memberName: a.memberName,
        siteId: a.siteId, siteName: a.siteName, gongsu: a.gongsu, rate: a.rate,
        expense: a.expense, memo: a.memo, approvedAt: a.reviewedAt || a.updatedAt
      };
    });
    return { ok: true, serverTime: now(), count: entries.length, entries };
  });
}

module.exports = {
  register, getTeam, getMembership, requireMember, requireAdmin, memberList,
  serializeTeam, serializeAttendance, getAttendanceRow, userName, memberRow, newInviteCode
};
