/**
 * auth/jwtService.js
 * ----------------------------------------------------------------------------
 * MVP access token(JWT) 발급/검증 유틸리티.
 *
 * 설계 원칙:
 *   - 알고리즘은 HS256 고정. verify 시에도 algorithms 를 HS256 으로 못박아
 *     alg=none / RS256 혼동 공격을 차단한다.
 *   - payload 는 { sub, type:'access' } 만 담는다. 이메일/이름/전화/설문/의료정보/
 *     Shopify/Gemini 관련 값은 어떤 것도 넣지 않는다.
 *   - Secret 값과 라이브러리 내부 오류 원문은 절대 반환/로그하지 않는다.
 *     외부로 나가는 것은 아래 4개 error code 뿐이다.
 *       AUTH_TOKEN_MISSING / AUTH_TOKEN_INVALID / AUTH_TOKEN_EXPIRED /
 *       AUTH_CONFIGURATION_ERROR
 *   - Refresh Token / 블랙리스트 / 소셜 로그인은 이번 범위가 아니다
 *     (docs/AUTHENTICATION.md 참고).
 *
 * 환경 변수: JWT_SECRET(필수, 최소 32자), JWT_ACCESS_TOKEN_TTL(기본 1h),
 *            JWT_ISSUER(기본 bloomdent-agent), JWT_AUDIENCE(기본 bloomdent-app)
 */

const jwt = require('jsonwebtoken');

const ALGORITHM = 'HS256';
const TOKEN_TYPE = 'access';
const MIN_SECRET_LENGTH = 32;

const DEFAULT_TTL = '1h';
const DEFAULT_ISSUER = 'bloomdent-agent';
const DEFAULT_AUDIENCE = 'bloomdent-app';

const AUTH_ERROR_CODES = {
  MISSING: 'AUTH_TOKEN_MISSING',
  INVALID: 'AUTH_TOKEN_INVALID',
  EXPIRED: 'AUTH_TOKEN_EXPIRED',
  CONFIGURATION: 'AUTH_CONFIGURATION_ERROR',
};

/**
 * 외부로 노출해도 안전한 인증 오류. message 는 사용자에게 보여줄 한국어 문구이며
 * 원본 라이브러리 오류/stack/Secret 을 담지 않는다.
 */
class AuthError extends Error {
  constructor(code, message, statusCode) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/** "3600" / "60s" / "30m" / "1h" / "7d" 만 허용. 그 외에는 null. */
function parseTtlSeconds(ttl) {
  if (typeof ttl !== 'string') return null;
  const trimmed = ttl.trim();
  const match = trimmed.match(/^(\d+)\s*([smhd]?)$/i);
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isSafeInteger(amount) || amount <= 0) return null;

  const unit = (match[2] || 's').toLowerCase();
  const multiplier = { s: 1, m: 60, h: 3600, d: 86400 }[unit];
  return amount * multiplier;
}

/**
 * 환경 변수에서 JWT 설정을 읽는다. 호출 시점마다 읽으므로 테스트에서
 * process.env 주입이 가능하다(모듈 로드 시점에 캐시하지 않는다).
 * 설정이 잘못됐으면 AUTH_CONFIGURATION_ERROR 를 던진다.
 */
function loadJwtConfig(env = process.env) {
  const secret = env.JWT_SECRET;
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new AuthError(AUTH_ERROR_CODES.CONFIGURATION, '인증 설정이 올바르지 않습니다.', 500);
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    // 길이만 문제 삼고 값/일부/hash 는 어디에도 남기지 않는다.
    throw new AuthError(AUTH_ERROR_CODES.CONFIGURATION, '인증 설정이 올바르지 않습니다.', 500);
  }

  const ttl = env.JWT_ACCESS_TOKEN_TTL || DEFAULT_TTL;
  const ttlSeconds = parseTtlSeconds(ttl);
  if (ttlSeconds === null) {
    throw new AuthError(AUTH_ERROR_CODES.CONFIGURATION, '인증 설정이 올바르지 않습니다.', 500);
  }

  return {
    secret,
    ttlSeconds,
    issuer: env.JWT_ISSUER || DEFAULT_ISSUER,
    audience: env.JWT_AUDIENCE || DEFAULT_AUDIENCE,
  };
}

/**
 * production 기동 시 호출한다. JWT 설정이 없으면 서버를 띄우지 않는다.
 * development/test 에서는 경고만 남기고(값은 출력하지 않음) 계속 진행한다.
 */
function assertJwtConfigured(env = process.env) {
  const isProduction = env.NODE_ENV === 'production';
  try {
    loadJwtConfig(env);
    return { ok: true };
  } catch (error) {
    if (isProduction) throw error;
    return { ok: false, code: AUTH_ERROR_CODES.CONFIGURATION };
  }
}

/** 양의 정수 사용자 ID 인지 검사한다(문자열 "12" 도 허용). */
function normalizeUserId(userId) {
  if (typeof userId === 'string' && !/^\d+$/.test(userId.trim())) return null;
  const numeric = Number(userId);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
  return numeric;
}

/**
 * access token 발급. 실패 시 AuthError 를 던지며 절대 "빈 토큰"을 반환하지 않는다.
 * @param {number|string} userId 양의 정수 사용자 ID
 * @returns {{ token: string, tokenType: 'Bearer', expiresIn: number }}
 */
function signAccessToken(userId, env = process.env) {
  const normalized = normalizeUserId(userId);
  if (normalized === null) {
    throw new AuthError(AUTH_ERROR_CODES.CONFIGURATION, '인증 설정이 올바르지 않습니다.', 500);
  }

  const config = loadJwtConfig(env);

  const token = jwt.sign(
    { type: TOKEN_TYPE },
    config.secret,
    {
      algorithm: ALGORITHM,
      subject: String(normalized),
      issuer: config.issuer,
      audience: config.audience,
      expiresIn: config.ttlSeconds,
    }
  );

  return { token, tokenType: 'Bearer', expiresIn: config.ttlSeconds };
}

/**
 * access token 검증. 성공하면 { userId } 만 반환한다(decoded payload 전체를
 * 밖으로 내보내지 않는다).
 * @returns {{ userId: number }}
 */
function verifyAccessToken(token, env = process.env) {
  if (typeof token !== 'string' || token.trim() === '') {
    throw new AuthError(AUTH_ERROR_CODES.MISSING, '인증 토큰이 필요합니다.', 401);
  }

  const config = loadJwtConfig(env);

  let payload;
  try {
    payload = jwt.verify(token, config.secret, {
      algorithms: [ALGORITHM],
      issuer: config.issuer,
      audience: config.audience,
    });
  } catch (error) {
    // 라이브러리 오류 원문/stack 은 밖으로 내보내지 않고 code 만 정규화한다.
    if (error && error.name === 'TokenExpiredError') {
      throw new AuthError(AUTH_ERROR_CODES.EXPIRED, '인증 토큰이 만료되었습니다.', 401);
    }
    throw new AuthError(AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.', 401);
  }

  if (!payload || typeof payload !== 'object' || payload.type !== TOKEN_TYPE) {
    throw new AuthError(AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.', 401);
  }

  const userId = normalizeUserId(payload.sub);
  if (userId === null) {
    throw new AuthError(AUTH_ERROR_CODES.INVALID, '유효하지 않은 인증 토큰입니다.', 401);
  }

  return { userId };
}

module.exports = {
  AuthError,
  AUTH_ERROR_CODES,
  ALGORITHM,
  TOKEN_TYPE,
  MIN_SECRET_LENGTH,
  DEFAULT_TTL,
  DEFAULT_ISSUER,
  DEFAULT_AUDIENCE,
  parseTtlSeconds,
  loadJwtConfig,
  assertJwtConfigured,
  normalizeUserId,
  signAccessToken,
  verifyAccessToken,
};
