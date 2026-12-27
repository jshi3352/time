/* ═══════════════════════════════════════════════════════════════════════
   동네톡 관리자 회원 삭제 가드 — 순수 함수 (DB·HTTP 접근 없음)
   · 자기 자신은 삭제할 수 없다 (400 cannot_delete_self)
   · 관리자 계정(role='admin')은 "다른 관리자가 남아 있을 때만" 삭제할 수 있다
       - 남는 관리자(role='admin' 이면서 삭제 대상이 아닌 계정) >= 1 → 삭제 허용
         (예: 아무거나TV Google 관리자 + 운영자 부트스트랩 관리자 → 운영자 삭제 가능)
       - 남는 관리자 < 1 (마지막 관리자) → 400 cannot_delete_last_admin
         '최소 1명의 관리자 계정은 남아 있어야 해요'
   server.js DELETE /api/admin/users/:id 와 tests/admin-delete.test.js 가 함께 require 한다.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const MESSAGES = {
  cannot_delete_self: '현재 로그인한 관리자 계정은 삭제할 수 없어요',
  cannot_delete_last_admin: '최소 1명의 관리자 계정은 남아 있어야 해요'
};

/**
 * 회원 삭제 허용 여부 판정.
 * @param {object} p
 * @param {string} p.callerId        로그인한 관리자 id
 * @param {string} p.targetId        삭제 대상 id
 * @param {string} p.targetRole      삭제 대상 role ('admin' | 'user' …)
 * @param {number} p.remainingAdmins 삭제 대상을 뺀 남는 관리자 수 (role='admin' AND id != targetId)
 * @returns {null|{status:number,error:string,message:string}} null 이면 삭제 허용
 */
function adminDeleteGuard(p) {
  const o = p || {};
  if (o.callerId && o.targetId && String(o.callerId) === String(o.targetId)) {
    return { status: 400, error: 'cannot_delete_self', message: MESSAGES.cannot_delete_self };
  }
  if (o.targetRole === 'admin') {
    const remaining = Number(o.remainingAdmins);
    if (!(remaining >= 1)) {
      return { status: 400, error: 'cannot_delete_last_admin', message: MESSAGES.cannot_delete_last_admin };
    }
  }
  return null;
}

module.exports = { adminDeleteGuard, MESSAGES };
