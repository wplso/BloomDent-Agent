/**
 * middleware/jwtAuth.js
 * ----------------------------------------------------------------------------
 * Authorization: Bearer <JWT> 를 검증해 req.authUser = { id } 를 세우는 공통
 * 미들웨어와 그 부품들.
 *
 * 원칙:
 *   - body / query / path / 커스텀 헤더의 user_id 는 어떤 경우에도 읽지 않는다.
 *   - 실패 응답에는 원문 Token, decoded payload, stack, Secret, 라이브러리 내부
 *     오류 메시지를 담지 않는다. error_code 와 한국어 안내 문구만 내보낸다.
 */

const { agentError } = require('../agent/shared/agentResponse');
const { AuthError, AUTH_ERROR_CODES, verifyAccessToken } = require('../auth/jwtService');

// base64url 3-세그먼트 = JWT 후보. 이 판별은 "JWT 경로"와 "demo-token 경로"를
// 배타적으로 가르는 유일한 규칙이다(agentAuth.js 가 동일 함수를 재사용한다).
// 한 문자열이 양쪽으로 애매하게 처리되는 일이 없도록 여기서만 정의한다.
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function looksLikeJwt(token) {
  return typeof token === 'string' && JWT_SHAPE.test(token);
}

/**
 * Authorization 헤더에서 Bearer 토큰만 추출한다.
 * scheme 이 없거나 Bearer 가 아니면 null.
 * @returns {string|null}
 */
function extractBearerToken(req) {
  const header = req && req.headers ? req.headers.authorization : undefined;
  if (typeof header !== 'string') return null;

  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  if (parts[0] !== 'Bearer') return null;
  if (!parts[1]) return null;

  return parts[1];
}

/** AuthError 를 표준 Agent 오류 응답으로 변환한다(값 비노출). */
function respondAuthError(res, error) {
  if (error instanceof AuthError) {
    return agentError(res, error.statusCode || 401, error.code, error.message);
  }
  // 예상 못 한 오류도 내부 정보를 흘리지 않는다.
  return agentError(res, 500, AUTH_ERROR_CODES.CONFIGURATION, '인증 처리 중 오류가 발생했습니다.');
}

/**
 * 순수 JWT 전용 미들웨어. demo-token fallback 이 전혀 없다.
 * 성공 시 req.authUser = { id } 를 세운다.
 */
function authenticateAccessToken(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return agentError(res, 401, AUTH_ERROR_CODES.MISSING, '인증 토큰이 필요합니다.');
  }

  let result;
  try {
    result = verifyAccessToken(token);
  } catch (error) {
    return respondAuthError(res, error);
  }

  req.authUser = { id: result.userId };
  return next();
}

module.exports = {
  JWT_SHAPE,
  looksLikeJwt,
  extractBearerToken,
  respondAuthError,
  authenticateAccessToken,
};
