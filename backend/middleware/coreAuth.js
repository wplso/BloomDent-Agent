/**
 * middleware/coreAuth.js
 * ----------------------------------------------------------------------------
 * Core API(/api/users, /api/survey, /api/scores, /api/images, /api/ai, ...)용
 * JWT 인증 미들웨어 모음. Agent API 는 middleware/agentAuth.js 를 쓴다.
 *
 * Core API 는 Agent API 와 응답 envelope 가 다르다.
 *   - Agent: { success:false, error_code, message }
 *   - Core : { success:false, message }  ← 기존 앱 호환을 위해 유지하고
 *            error_code 를 "추가"만 한다(기존 필드 삭제 없음).
 *
 * 원칙:
 *   - body / query / 커스텀 헤더의 user_id 는 어떤 경우에도 신뢰하지 않는다.
 *   - path 의 :userId 는 "요청 대상 표기"로만 받고, 인증 사용자와 다르면 거부한다.
 *   - 타인의 의료 데이터는 존재 여부 자체를 숨겨야 하므로 403 이 아니라 404 로 응답한다.
 *   - 공개 endpoint 에는 이 미들웨어를 붙이지 않는다.
 *   - 로그인/회원가입에는 절대 붙이지 않는다(토큰을 발급받는 경로이기 때문).
 */

const { AuthError, AUTH_ERROR_CODES, verifyAccessToken } = require('../auth/jwtService');
const { extractBearerToken } = require('./jwtAuth');

/** Core 형식의 안전한 오류 응답(값 비노출). */
function coreAuthError(res, statusCode, errorCode, message) {
  return res.status(statusCode).json({ success: false, error_code: errorCode, message });
}

function respondAuthError(res, error) {
  if (error instanceof AuthError) {
    return coreAuthError(res, error.statusCode || 401, error.code, error.message);
  }
  return coreAuthError(res, 500, AUTH_ERROR_CODES.CONFIGURATION, '인증 처리 중 오류가 발생했습니다.');
}

/**
 * JWT 를 필수로 요구한다. 성공 시 req.authUser = { id }.
 * 실패 시 401/500 으로 즉시 응답하고 다음 핸들러로 넘기지 않는다.
 */
function authenticateAccessToken(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return coreAuthError(res, 401, AUTH_ERROR_CODES.MISSING, '로그인이 필요합니다.');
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

/**
 * JWT 가 있으면 검증해서 req.authUser 를 세우고, 없으면 그냥 통과시킨다.
 * 단 "있는데 유효하지 않은" 토큰은 통과시키지 않는다 — 만료 토큰을 조용히
 * 익명 취급하면 사용자가 남의 데이터를 보는 것처럼 오해할 수 있기 때문이다.
 *
 * 공개 endpoint 를 점진적으로 전환할 때 쓴다.
 */
function optionalAccessToken(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return next();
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

/**
 * path 의 사용자 ID 가 인증 사용자와 같은지 확인한다.
 * authenticateAccessToken 다음에 써야 한다.
 *
 * 불일치·비정상 값이면 404 로 응답한다(403 이 아니다).
 * 403 은 "그 사용자는 존재하고 당신은 권한이 없다"를 알려주므로,
 * 의료 데이터 경로에서는 존재 여부를 숨기기 위해 404 를 쓴다.
 * (Agent API 의 HISTORY_NOT_FOUND 와 같은 원칙)
 *
 * @param {string} paramName path 파라미터 이름 (기본 'userId')
 */
function requireSelfUser(paramName = 'userId') {
  return function requireSelfUserMiddleware(req, res, next) {
    if (!req.authUser || !Number.isSafeInteger(req.authUser.id) || req.authUser.id <= 0) {
      return coreAuthError(res, 401, AUTH_ERROR_CODES.MISSING, '로그인이 필요합니다.');
    }

    const raw = req.params ? req.params[paramName] : undefined;

    // path 파라미터가 없으면 검사할 것이 없다(인증만 요구하는 경로).
    if (raw === undefined) {
      return next();
    }

    // 양의 정수 문자열이 아니면 그 자체로 존재하지 않는 자원이다.
    if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
      return res.status(404).json({
        success: false,
        error_code: 'RESOURCE_NOT_FOUND',
        message: '요청하신 정보를 찾을 수 없습니다.',
      });
    }

    if (Number(raw) !== req.authUser.id) {
      // 타인 자원. 존재 여부를 드러내지 않는다.
      return res.status(404).json({
        success: false,
        error_code: 'RESOURCE_NOT_FOUND',
        message: '요청하신 정보를 찾을 수 없습니다.',
      });
    }

    return next();
  };
}

/**
 * 인증 사용자 ID 를 반환한다. 라우트 핸들러가 req.params/req.body 대신
 * 반드시 이 함수를 거치도록 해서 "실수로 body 를 읽는" 경로를 없앤다.
 */
function resolveAuthenticatedUserId(req) {
  if (!req.authUser || !Number.isSafeInteger(req.authUser.id) || req.authUser.id <= 0) {
    throw new AuthError(AUTH_ERROR_CODES.MISSING, '로그인이 필요합니다.', 401);
  }
  return req.authUser.id;
}

module.exports = {
  coreAuthError,
  authenticateAccessToken,
  optionalAccessToken,
  requireSelfUser,
  resolveAuthenticatedUserId,
};
