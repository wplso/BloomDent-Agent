/**
 * auth/refreshTokenService.js
 * ----------------------------------------------------------------------------
 * Refresh Token 발급 / 회전(rotation) / 재사용 감지 / 폐기.
 *
 * 설계:
 *   - Refresh Token 은 JWT 가 아니라 **opaque random token** 이다.
 *     서명 검증이 아니라 DB 조회로 검증하므로, 즉시 폐기(revoke)가 가능하다.
 *     JWT 로 만들면 만료 전 무효화를 위해 별도 블랙리스트가 또 필요해진다.
 *   - DB 에는 원문이 아니라 SHA-256 hex 만 저장한다. DB 유출 시에도 원문 복원 불가.
 *   - rotation: refresh 할 때마다 새 토큰을 발급하고 기존 토큰을 rotated 로 만든다.
 *   - 재사용 감지: 이미 rotated/revoked 된 토큰이 다시 들어오면 탈취로 간주하고
 *     **family 전체를 폐기**한다.
 *   - 원문 토큰은 반환값으로만 나가고 로그·오류 메시지에 담지 않는다.
 */

const crypto = require('crypto');
const { AuthError, AUTH_ERROR_CODES } = require('./jwtService');

// 32바이트(256비트) 랜덤 → base64url 43자. 추측 불가능.
const TOKEN_BYTES = 32;
const DEFAULT_TTL_DAYS = 30;
const MAX_DEVICE_LABEL_LENGTH = 40;

/** 암호학적으로 안전한 난수 토큰 원문을 만든다. */
function generateRefreshToken() {
  return crypto.randomBytes(TOKEN_BYTES).toString('base64url');
}

/** 저장·조회 모두 이 해시만 사용한다. */
function hashRefreshToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** REFRESH_TOKEN_TTL_DAYS 파싱. 비정상 값은 기본값. */
function resolveTtlDays(env = process.env) {
  const raw = env.REFRESH_TOKEN_TTL_DAYS;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_TTL_DAYS;
  if (!/^\d+$/.test(String(raw))) return DEFAULT_TTL_DAYS;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0 || n > 365) return DEFAULT_TTL_DAYS;
  return n;
}

function computeExpiresAt(now, ttlDays) {
  return new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
}

/** 기기 라벨 정규화. 원문 User-Agent 를 그대로 저장하지 않기 위해 짧게 자른다. */
function normalizeDeviceLabel(label) {
  if (typeof label !== 'string') return null;
  const trimmed = label.trim();
  if (trimmed === '') return null;
  // 제어문자 제거 후 길이 제한
  const safe = trimmed.replace(/[\u0000-\u001F\u007F]/g, '').slice(0, MAX_DEVICE_LABEL_LENGTH);
  return safe === '' ? null : safe;
}

function assertPositiveUserId(userId) {
  const n = Number(userId);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new AuthError(AUTH_ERROR_CODES.CONFIGURATION, '인증 설정이 올바르지 않습니다.', 500);
  }
  return n;
}

/**
 * 새 Refresh 세션을 만든다(로그인/회원가입 시).
 * 새 family 를 시작한다.
 *
 * @returns {{ token: string, sessionId: string, familyId: string, expiresAt: Date }}
 *          token 은 원문이며 이 반환값 외 어디에도 남지 않는다.
 */
async function issueRefreshSession({ userId, deviceLabel, repository, now = () => new Date(), env = process.env }) {
  const uid = assertPositiveUserId(userId);
  const token = generateRefreshToken();
  const sessionId = crypto.randomUUID();
  const nowDate = now();
  const expiresAt = computeExpiresAt(nowDate, resolveTtlDays(env));

  await repository.insertSession({
    id: sessionId,
    userId: uid,
    tokenHash: hashRefreshToken(token),
    // 최초 발급은 자기 자신이 family 의 시작점이다.
    familyId: sessionId,
    deviceLabel: normalizeDeviceLabel(deviceLabel),
    expiresAt,
    now: nowDate,
  });

  return { token, sessionId, familyId: sessionId, expiresAt };
}

/**
 * Refresh Token 을 회전한다.
 *
 * 처리 순서:
 *   1. 해시로 세션 조회. 없으면 INVALID.
 *   2. status 가 active 가 아니면 **재사용 감지** → family 전체 폐기 후 INVALID.
 *   3. 만료됐으면 EXPIRED.
 *   4. 새 토큰 발급 + 기존 세션을 rotated 로 표시(원자적).
 *
 * repository.rotateSession 은 트랜잭션 안에서 조건부 UPDATE 를 수행해,
 * 동시 refresh 경합에서 한쪽만 성공하도록 보장한다.
 *
 * @returns {{ token, sessionId, familyId, expiresAt, userId }}
 */
async function rotateRefreshSession({ token, repository, now = () => new Date(), env = process.env }) {
  if (typeof token !== 'string' || token.trim() === '') {
    throw new AuthError(AUTH_ERROR_CODES.MISSING, '인증 토큰이 필요합니다.', 401);
  }

  const tokenHash = hashRefreshToken(token);
  const session = await repository.findByTokenHash(tokenHash);

  if (!session) {
    throw new AuthError(AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.', 401);
  }

  // --- 재사용 감지 ---
  // 이미 회전됐거나 폐기된 토큰이 다시 들어왔다 = 누군가 옛 토큰을 갖고 있다.
  // 어느 쪽이 공격자인지 알 수 없으므로 family 전체를 끊는다.
  if (session.status !== 'active') {
    await repository.revokeFamily(session.family_id, now());
    throw new AuthError(AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.', 401);
  }

  const nowDate = now();
  if (new Date(session.expires_at).getTime() <= nowDate.getTime()) {
    // 만료는 탈취 신호가 아니므로 family 를 끊지 않고 해당 세션만 정리한다.
    await repository.revokeSession(session.id, nowDate);
    throw new AuthError(AUTH_ERROR_CODES.EXPIRED, '인증 토큰이 만료되었습니다.', 401);
  }

  const newToken = generateRefreshToken();
  const newSessionId = crypto.randomUUID();
  const expiresAt = computeExpiresAt(nowDate, resolveTtlDays(env));

  const rotated = await repository.rotateSession({
    currentSessionId: session.id,
    newSession: {
      id: newSessionId,
      userId: session.user_id,
      tokenHash: hashRefreshToken(newToken),
      familyId: session.family_id,
      deviceLabel: session.device_label || null,
      expiresAt,
    },
    now: nowDate,
  });

  // 동시 refresh 경합에서 진 쪽. 이미 다른 요청이 회전시켰다.
  if (!rotated) {
    throw new AuthError(AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.', 401);
  }

  return {
    token: newToken,
    sessionId: newSessionId,
    familyId: session.family_id,
    expiresAt,
    userId: session.user_id,
  };
}

/**
 * 로그아웃. 해당 refresh 세션만 폐기한다.
 * 존재하지 않는 토큰이어도 성공으로 처리한다(존재 여부를 알려주지 않기 위함).
 *
 * @returns {{ revoked: boolean }}
 */
async function revokeRefreshSession({ token, repository, now = () => new Date() }) {
  if (typeof token !== 'string' || token.trim() === '') {
    return { revoked: false };
  }
  const session = await repository.findByTokenHash(hashRefreshToken(token));
  if (!session) {
    return { revoked: false };
  }
  await repository.revokeSession(session.id, now());
  return { revoked: true };
}

/** 사용자의 모든 활성 세션을 폐기한다(logout-all). */
async function revokeAllUserSessions({ userId, repository, now = () => new Date() }) {
  const uid = assertPositiveUserId(userId);
  const count = await repository.revokeAllForUser(uid, now());
  return { revoked_count: count };
}

module.exports = {
  TOKEN_BYTES,
  DEFAULT_TTL_DAYS,
  MAX_DEVICE_LABEL_LENGTH,
  generateRefreshToken,
  hashRefreshToken,
  resolveTtlDays,
  computeExpiresAt,
  normalizeDeviceLabel,
  issueRefreshSession,
  rotateRefreshSession,
  revokeRefreshSession,
  revokeAllUserSessions,
};
