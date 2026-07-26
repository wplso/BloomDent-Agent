/**
 * auth/refreshTokenRepository.js
 * ----------------------------------------------------------------------------
 * auth_refresh_sessions 테이블 접근 계층.
 *
 * rotation 은 트랜잭션 + 조건부 UPDATE 로 원자성을 보장한다.
 * 동시에 두 요청이 같은 토큰으로 refresh 하면 한쪽만 성공한다.
 *
 * 이 파일은 토큰 원문을 다루지 않는다. 항상 해시만 받는다.
 */

const { pool } = require('../config/database');

async function insertSession({ id, userId, tokenHash, familyId, deviceLabel, expiresAt, now }) {
  await pool.query(
    `INSERT INTO auth_refresh_sessions
       (id, user_id, token_hash, family_id, replaced_by_id, status, device_label,
        expires_at, last_used_at, revoked_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, 'active', ?, ?, NULL, NULL, ?, ?)`,
    [id, userId, tokenHash, familyId, deviceLabel, expiresAt, now, now]
  );
  return { id };
}

async function findByTokenHash(tokenHash) {
  const [rows] = await pool.query(
    `SELECT id, user_id, token_hash, family_id, replaced_by_id, status, device_label,
            expires_at, last_used_at, revoked_at, created_at, updated_at
       FROM auth_refresh_sessions
      WHERE token_hash = ?`,
    [tokenHash]
  );
  return rows[0] || null;
}

/**
 * 회전. 다음을 한 트랜잭션에서 수행한다.
 *   1) 현재 세션을 status='active' 조건으로 잠그고 rotated 로 UPDATE
 *      (affectedRows 가 0이면 이미 다른 요청이 회전시킨 것 → 실패 반환)
 *   2) 새 세션 INSERT
 *   3) 현재 세션의 replaced_by_id 를 새 세션으로 연결
 *
 * @returns {Promise<boolean>} 회전 성공 여부
 */
async function rotateSession({ currentSessionId, newSession, now }) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 조건부 UPDATE 가 곧 낙관적 잠금이다. active 인 동안 딱 한 번만 성공한다.
    const [result] = await connection.query(
      `UPDATE auth_refresh_sessions
          SET status = 'rotated', last_used_at = ?, updated_at = ?
        WHERE id = ? AND status = 'active'`,
      [now, now, currentSessionId]
    );

    if (result.affectedRows === 0) {
      await connection.rollback();
      return false;
    }

    await connection.query(
      `INSERT INTO auth_refresh_sessions
         (id, user_id, token_hash, family_id, replaced_by_id, status, device_label,
          expires_at, last_used_at, revoked_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, 'active', ?, ?, NULL, NULL, ?, ?)`,
      [
        newSession.id,
        newSession.userId,
        newSession.tokenHash,
        newSession.familyId,
        newSession.deviceLabel,
        newSession.expiresAt,
        now,
        now,
      ]
    );

    await connection.query(
      `UPDATE auth_refresh_sessions SET replaced_by_id = ?, updated_at = ? WHERE id = ?`,
      [newSession.id, now, currentSessionId]
    );

    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** 단일 세션 폐기(로그아웃). 이미 폐기된 세션은 그대로 둔다. */
async function revokeSession(sessionId, now) {
  const [result] = await pool.query(
    `UPDATE auth_refresh_sessions
        SET status = 'revoked', revoked_at = ?, updated_at = ?
      WHERE id = ? AND status <> 'revoked'`,
    [now, now, sessionId]
  );
  return result.affectedRows;
}

/**
 * family 전체 폐기(재사용 감지 대응).
 * 이미 rotated 인 것까지 revoked 로 바꿔, 체인 어디에도 살아 있는 토큰이 없게 한다.
 */
async function revokeFamily(familyId, now) {
  const [result] = await pool.query(
    `UPDATE auth_refresh_sessions
        SET status = 'revoked', revoked_at = ?, updated_at = ?
      WHERE family_id = ? AND status <> 'revoked'`,
    [now, now, familyId]
  );
  return result.affectedRows;
}

/** 사용자의 모든 세션 폐기(logout-all). */
async function revokeAllForUser(userId, now) {
  const [result] = await pool.query(
    `UPDATE auth_refresh_sessions
        SET status = 'revoked', revoked_at = ?, updated_at = ?
      WHERE user_id = ? AND status <> 'revoked'`,
    [now, now, userId]
  );
  return result.affectedRows;
}

module.exports = {
  insertSession,
  findByTokenHash,
  rotateSession,
  revokeSession,
  revokeFamily,
  revokeAllForUser,
};
