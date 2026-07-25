/**
 * middleware/agentAuth.js
 * ----------------------------------------------------------------------------
 * Agent API(/api/agent/*) 전용 인증 미들웨어.
 *
 * 판별 규칙(이 순서가 전부이며, 한 문자열이 양쪽 경로로 애매하게 처리되지 않는다):
 *   1) Authorization: Bearer <token> 이 없으면 → 401 AUTH_TOKEN_MISSING
 *   2) token 이 JWT 형태(base64url 3-세그먼트)이면 → JWT 로만 검증한다.
 *      실패해도 demo-token 으로 재시도하지 않는다.
 *   3) token 이 JWT 형태가 아니면 → development(비 production) 이고
 *      AGENT_AUTH_MODE=demo-token 일 때만 demo-token 으로 검증한다.
 *   4) production 에서는 demo-token 경로 자체가 존재하지 않는다(항상 401).
 *      또한 production 기동 시 AGENT_AUTH_MODE=demo-token 이면 서버가 뜨지 않는다
 *      (assertAgentAuthConfigured).
 *
 * body / query / path / 커스텀 헤더의 user_id 는 어떤 경우에도 읽지 않는다.
 * 성공 시:
 *   req.authUser = { id }            ← 신규 공통 규약
 *   req.agentUser = req.authUser     ← 기존 Agent 컨트롤러 호환 alias
 */

const { agentError } = require('../agent/shared/agentResponse');
const { AUTH_ERROR_CODES, verifyAccessToken, AuthError } = require('../auth/jwtService');
const { looksLikeJwt, extractBearerToken, respondAuthError } = require('./jwtAuth');
const { verifyDemoToken } = require('./agentDemoAuth');

function isProduction(env = process.env) {
  return env.NODE_ENV === 'production';
}

/** demo-token fallback 이 허용되는 환경인지. production 에서는 언제나 false. */
function isDemoFallbackAllowed(env = process.env) {
  return !isProduction(env) && env.AGENT_AUTH_MODE === 'demo-token';
}

/**
 * 서버 기동 시 호출한다. production 에서 demo-token 모드가 켜져 있으면
 * 배포 사고이므로 기동 자체를 막는다.
 */
function assertAgentAuthConfigured(env = process.env) {
  if (isProduction(env) && env.AGENT_AUTH_MODE === 'demo-token') {
    throw new Error(
      'AGENT_AUTH_MODE=demo-token 은 production 에서 사용할 수 없습니다. AGENT_AUTH_MODE 를 jwt 로 설정하세요.'
    );
  }
  return { ok: true };
}

function attachUser(req, userId) {
  req.authUser = { id: userId };
  // 기존 Agent 컨트롤러(dentalPass/message/productRecommendation/shopifyCart)는
  // req.agentUser.id 를 읽는다. 같은 객체를 가리키게 해 두 경로가 갈라지지 않게 한다.
  req.agentUser = req.authUser;
}

function agentAuth(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return agentError(res, 401, AUTH_ERROR_CODES.MISSING, '인증 토큰이 필요합니다.');
  }

  // --- (2) JWT 경로: 여기 들어오면 demo-token 으로 절대 되돌아가지 않는다. ---
  if (looksLikeJwt(token)) {
    let result;
    try {
      result = verifyAccessToken(token);
    } catch (error) {
      return respondAuthError(res, error);
    }
    attachUser(req, result.userId);
    return next();
  }

  // --- (3)(4) demo-token 경로: development 전용 ---
  if (!isDemoFallbackAllowed()) {
    // production 이거나 demo-token 모드가 꺼져 있으면, "JWT 가 아닌 토큰"은
    // 그냥 유효하지 않은 토큰이다. demo-token 존재 여부를 드러내지 않는다.
    return agentError(res, 401, AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.');
  }

  const demoResult = verifyDemoToken(token);
  if (demoResult.ok) {
    attachUser(req, demoResult.userId);
    return next();
  }

  if (demoResult.code === 'AGENT_AUTH_MISCONFIGURED') {
    return agentError(res, 500, AUTH_ERROR_CODES.CONFIGURATION, '인증 설정이 올바르지 않습니다.');
  }
  return agentError(res, 401, AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.');
}

module.exports = agentAuth;
module.exports.agentAuth = agentAuth;
module.exports.assertAgentAuthConfigured = assertAgentAuthConfigured;
module.exports.isDemoFallbackAllowed = isDemoFallbackAllowed;
module.exports.AuthError = AuthError;
