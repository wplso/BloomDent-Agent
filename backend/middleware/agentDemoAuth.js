/**
 * middleware/agentDemoAuth.js
 * ----------------------------------------------------------------------------
 * 개발 전용 고정 demo-token 검증.
 *
 * 플랫폼 안정화 v1 이후 Agent API 의 기본 인증 경로는 JWT(middleware/agentAuth.js)이고,
 * 이 파일은 그 fallback 단계에서만 쓰인다. 미들웨어 자체의 동작은 기존과 동일하게
 * 유지하고(기존 회귀 테스트 보존), 재사용 가능한 순수 검증 함수 verifyDemoToken 을
 * 추가로 노출한다. Body/Query/Path 의 user_id 는 여전히 절대 읽지 않는다.
 */

const crypto = require('crypto');
const { agentError } = require('../agent/shared/agentResponse');

function safeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * demo-token 을 순수 함수로 검증한다(HTTP 를 모른다).
 * @returns {{ ok: true, userId: number } | { ok: false, code: string }}
 *   code: AGENT_AUTH_MISCONFIGURED | AGENT_AUTH_MISSING_TOKEN | AGENT_AUTH_INVALID_TOKEN
 */
function verifyDemoToken(token, env = process.env) {
  const authMode = env.AGENT_AUTH_MODE;
  const demoToken = env.AGENT_DEMO_TOKEN;
  const demoUserId = env.AGENT_DEMO_USER_ID;

  if (authMode !== 'demo-token' || !demoToken || !demoUserId) {
    return { ok: false, code: 'AGENT_AUTH_MISCONFIGURED' };
  }

  const numericUserId = Number(demoUserId);
  if (!Number.isSafeInteger(numericUserId) || numericUserId <= 0) {
    return { ok: false, code: 'AGENT_AUTH_MISCONFIGURED' };
  }

  if (typeof token !== 'string' || token === '') {
    return { ok: false, code: 'AGENT_AUTH_MISSING_TOKEN' };
  }

  if (!safeEqual(token, demoToken)) {
    return { ok: false, code: 'AGENT_AUTH_INVALID_TOKEN' };
  }

  return { ok: true, userId: numericUserId };
}

// 해커톤 전용 고정 데모 토큰 검증. Body/Query/Path의 user_id는 절대 읽지 않는다.
function agentDemoAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  const bearerToken = scheme === 'Bearer' && token ? token : null;

  // 설정 오류는 토큰 유무보다 먼저 판정한다(기존 fail-closed 동작 유지).
  const result = verifyDemoToken(bearerToken === null ? '' : bearerToken);

  if (result.ok) {
    req.agentUser = { id: result.userId };
    return next();
  }

  if (result.code === 'AGENT_AUTH_MISCONFIGURED') {
    return agentError(res, 500, 'AGENT_AUTH_MISCONFIGURED', 'Agent 인증 설정이 올바르지 않습니다.');
  }
  if (result.code === 'AGENT_AUTH_MISSING_TOKEN') {
    return agentError(res, 401, 'AGENT_AUTH_MISSING_TOKEN', '인증 토큰이 필요합니다.');
  }
  return agentError(res, 401, 'AGENT_AUTH_INVALID_TOKEN', '유효하지 않은 인증 토큰입니다.');
}

module.exports = agentDemoAuth;
module.exports.verifyDemoToken = verifyDemoToken;
