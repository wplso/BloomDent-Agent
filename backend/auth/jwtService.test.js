/**
 * auth/jwtService.test.js
 * ----------------------------------------------------------------------------
 * JWT access token 발급/검증 유틸리티의 오프라인 테스트.
 * 백엔드에 test runner(jest)가 없으므로 표준 node:assert 로 작성.
 *
 * 실행: node auth/jwtService.test.js  (npm run test:jwt-service)
 *
 * 외부 호출 0회: DB / Gemini / Shopify / Cloudinary 를 전혀 건드리지 않는다.
 * 테스트에 쓰는 Secret 은 이 파일 안에서만 쓰는 더미이며 실 환경 값이 아니다.
 */

const assert = require('node:assert');
const jwt = require('jsonwebtoken');

const {
  AuthError,
  AUTH_ERROR_CODES,
  MIN_SECRET_LENGTH,
  parseTtlSeconds,
  loadJwtConfig,
  assertJwtConfigured,
  normalizeUserId,
  signAccessToken,
  verifyAccessToken,
} = require('./jwtService');

// 32자 이상 더미 Secret (실 환경 값 아님)
const TEST_SECRET = 'test-only-jwt-secret-value-0123456789abcdef';
const OTHER_SECRET = 'another-test-only-secret-value-abcdef0123456789';

function env(overrides = {}) {
  return {
    JWT_SECRET: TEST_SECRET,
    JWT_ACCESS_TOKEN_TTL: '1h',
    JWT_ISSUER: 'bloomdent-agent',
    JWT_AUDIENCE: 'bloomdent-app',
    ...overrides,
  };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

function expectAuthError(fn, expectedCode) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof AuthError, `AuthError 가 아님: ${error && error.name}`);
    assert.strictEqual(error.code, expectedCode);
    return error;
  }
  throw new assert.AssertionError({ message: `예상한 ${expectedCode} 오류가 발생하지 않았습니다.` });
}

console.log('jwtService 테스트\n');

// --- TTL 파싱 --------------------------------------------------------------
test('parseTtlSeconds 는 3600 / 60s / 30m / 1h / 7d 를 초로 변환한다', () => {
  assert.strictEqual(parseTtlSeconds('3600'), 3600);
  assert.strictEqual(parseTtlSeconds('60s'), 60);
  assert.strictEqual(parseTtlSeconds('30m'), 1800);
  assert.strictEqual(parseTtlSeconds('1h'), 3600);
  assert.strictEqual(parseTtlSeconds('7d'), 604800);
});

test('parseTtlSeconds 는 인식 불가/0/음수 값에 null 을 반환한다(허위 숫자 금지)', () => {
  ['', '  ', 'forever', '1y', '0', '-1', '1.5h', null, undefined, 3600].forEach((v) => {
    assert.strictEqual(parseTtlSeconds(v), null, `기대 null: ${String(v)}`);
  });
});

// --- 설정 검증 -------------------------------------------------------------
test('JWT_SECRET 누락 시 AUTH_CONFIGURATION_ERROR', () => {
  expectAuthError(() => loadJwtConfig(env({ JWT_SECRET: undefined })), AUTH_ERROR_CODES.CONFIGURATION);
  expectAuthError(() => loadJwtConfig(env({ JWT_SECRET: '' })), AUTH_ERROR_CODES.CONFIGURATION);
});

test(`JWT_SECRET 이 최소 길이(${MIN_SECRET_LENGTH})보다 짧으면 AUTH_CONFIGURATION_ERROR`, () => {
  const short = 'x'.repeat(MIN_SECRET_LENGTH - 1);
  const error = expectAuthError(() => loadJwtConfig(env({ JWT_SECRET: short })), AUTH_ERROR_CODES.CONFIGURATION);
  // 오류 메시지에 Secret 값/길이/prefix 가 새지 않아야 한다.
  assert.ok(!error.message.includes(short));
  assert.ok(!/x{4,}/.test(error.message));
  assert.ok(!error.message.includes(String(MIN_SECRET_LENGTH)));
});

test('TTL 형식이 잘못되면 AUTH_CONFIGURATION_ERROR', () => {
  expectAuthError(() => loadJwtConfig(env({ JWT_ACCESS_TOKEN_TTL: '1y' })), AUTH_ERROR_CODES.CONFIGURATION);
});

test('issuer/audience 는 미설정 시 기본값을 쓴다', () => {
  const config = loadJwtConfig(env({ JWT_ISSUER: undefined, JWT_AUDIENCE: undefined }));
  assert.strictEqual(config.issuer, 'bloomdent-agent');
  assert.strictEqual(config.audience, 'bloomdent-app');
  assert.strictEqual(config.ttlSeconds, 3600);
});

test('assertJwtConfigured 는 production 에서 설정 누락 시 예외를 던진다(서버 기동 실패)', () => {
  expectAuthError(
    () => assertJwtConfigured({ NODE_ENV: 'production', JWT_SECRET: undefined }),
    AUTH_ERROR_CODES.CONFIGURATION
  );
  expectAuthError(
    () => assertJwtConfigured({ NODE_ENV: 'production', JWT_SECRET: 'too-short' }),
    AUTH_ERROR_CODES.CONFIGURATION
  );
});

test('assertJwtConfigured 는 development 에서는 던지지 않고 ok:false 만 알린다', () => {
  const result = assertJwtConfigured({ NODE_ENV: 'development', JWT_SECRET: undefined });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.code, AUTH_ERROR_CODES.CONFIGURATION);
  assert.strictEqual(assertJwtConfigured(env({ NODE_ENV: 'development' })).ok, true);
});

// --- 사용자 ID 정규화 ------------------------------------------------------
test('normalizeUserId 는 양의 정수만 통과시킨다', () => {
  assert.strictEqual(normalizeUserId(4), 4);
  assert.strictEqual(normalizeUserId('4'), 4);
  [0, -1, 1.5, '0', '-3', 'abc', '', '  ', null, undefined, {}, [], NaN, Infinity].forEach((v) => {
    assert.strictEqual(normalizeUserId(v), null, `기대 null: ${String(v)}`);
  });
});

// --- 발급 ------------------------------------------------------------------
test('signAccessToken 은 token/tokenType/expiresIn 을 반환한다', () => {
  const result = signAccessToken(4, env());
  assert.strictEqual(typeof result.token, 'string');
  assert.strictEqual(result.tokenType, 'Bearer');
  assert.strictEqual(result.expiresIn, 3600);
});

test('JWT payload 는 sub/type 과 표준 클레임만 담는다(개인정보/의료정보 금지)', () => {
  const { token } = signAccessToken(4, env());
  const payload = jwt.decode(token);

  assert.deepStrictEqual(
    Object.keys(payload).sort(),
    ['aud', 'exp', 'iat', 'iss', 'sub', 'type'].sort()
  );
  assert.strictEqual(payload.sub, '4');
  assert.strictEqual(payload.type, 'access');

  const serialized = JSON.stringify(payload);
  ['password', 'email', 'phone', 'name', 'survey', 'image', 'shopify', 'gemini', 'cart'].forEach((forbidden) => {
    assert.ok(!serialized.toLowerCase().includes(forbidden), `payload 에 ${forbidden} 관련 값이 있으면 안 됩니다.`);
  });
});

test('알고리즘은 HS256, issuer/audience 는 설계값과 일치한다', () => {
  const { token } = signAccessToken(4, env());
  const decoded = jwt.decode(token, { complete: true });
  assert.strictEqual(decoded.header.alg, 'HS256');
  assert.strictEqual(decoded.payload.iss, 'bloomdent-agent');
  assert.strictEqual(decoded.payload.aud, 'bloomdent-app');
});

test('사용자 ID 가 양의 정수가 아니면 발급하지 않는다', () => {
  [0, -1, 'abc', null, undefined, 1.5].forEach((bad) => {
    expectAuthError(() => signAccessToken(bad, env()), AUTH_ERROR_CODES.CONFIGURATION);
  });
});

test('JWT_SECRET 이 없으면 토큰을 발급하지 않는다(빈 토큰 반환 금지)', () => {
  expectAuthError(() => signAccessToken(4, env({ JWT_SECRET: undefined })), AUTH_ERROR_CODES.CONFIGURATION);
});

// --- 검증 ------------------------------------------------------------------
test('정상 토큰은 userId 만 반환한다(decoded payload 전체 비노출)', () => {
  const { token } = signAccessToken(7, env());
  const result = verifyAccessToken(token, env());
  assert.deepStrictEqual(result, { userId: 7 });
});

test('토큰 누락 시 AUTH_TOKEN_MISSING', () => {
  ['', '   ', null, undefined, 123].forEach((v) => {
    expectAuthError(() => verifyAccessToken(v, env()), AUTH_ERROR_CODES.MISSING);
  });
});

test('만료된 토큰은 AUTH_TOKEN_EXPIRED 로 거부한다', () => {
  const expired = jwt.sign({ type: 'access' }, TEST_SECRET, {
    algorithm: 'HS256',
    subject: '4',
    issuer: 'bloomdent-agent',
    audience: 'bloomdent-app',
    expiresIn: -10,
  });
  expectAuthError(() => verifyAccessToken(expired, env()), AUTH_ERROR_CODES.EXPIRED);
});

test('서명이 변조된 토큰은 AUTH_TOKEN_INVALID 로 거부한다', () => {
  const { token } = signAccessToken(4, env());
  const [header, payload, signature] = token.split('.');
  const flipped = signature.slice(0, -1) + (signature.endsWith('A') ? 'B' : 'A');
  expectAuthError(() => verifyAccessToken(`${header}.${payload}.${flipped}`, env()), AUTH_ERROR_CODES.INVALID);
});

test('다른 Secret 으로 서명된 토큰은 거부한다', () => {
  const foreign = jwt.sign({ type: 'access' }, OTHER_SECRET, {
    algorithm: 'HS256',
    subject: '4',
    issuer: 'bloomdent-agent',
    audience: 'bloomdent-app',
    expiresIn: 3600,
  });
  expectAuthError(() => verifyAccessToken(foreign, env()), AUTH_ERROR_CODES.INVALID);
});

test('alg=none 토큰은 거부한다', () => {
  const none = jwt.sign({ type: 'access', sub: '4', iss: 'bloomdent-agent', aud: 'bloomdent-app' }, '', {
    algorithm: 'none',
  });
  expectAuthError(() => verifyAccessToken(none, env()), AUTH_ERROR_CODES.INVALID);
});

test('issuer/audience 가 다르면 거부한다', () => {
  const wrongIssuer = jwt.sign({ type: 'access' }, TEST_SECRET, {
    algorithm: 'HS256', subject: '4', issuer: 'evil', audience: 'bloomdent-app', expiresIn: 3600,
  });
  const wrongAudience = jwt.sign({ type: 'access' }, TEST_SECRET, {
    algorithm: 'HS256', subject: '4', issuer: 'bloomdent-agent', audience: 'evil', expiresIn: 3600,
  });
  expectAuthError(() => verifyAccessToken(wrongIssuer, env()), AUTH_ERROR_CODES.INVALID);
  expectAuthError(() => verifyAccessToken(wrongAudience, env()), AUTH_ERROR_CODES.INVALID);
});

test('sub 가 양의 정수가 아니면 거부한다', () => {
  ['0', '-3', 'abc', '1.5', ''].forEach((badSub) => {
    const token = jwt.sign({ type: 'access' }, TEST_SECRET, {
      algorithm: 'HS256', subject: badSub, issuer: 'bloomdent-agent', audience: 'bloomdent-app', expiresIn: 3600,
    });
    expectAuthError(() => verifyAccessToken(token, env()), AUTH_ERROR_CODES.INVALID);
  });
});

test('type 이 access 가 아닌 토큰은 거부한다(향후 refresh 토큰 오용 방지)', () => {
  const refreshLike = jwt.sign({ type: 'refresh' }, TEST_SECRET, {
    algorithm: 'HS256', subject: '4', issuer: 'bloomdent-agent', audience: 'bloomdent-app', expiresIn: 3600,
  });
  expectAuthError(() => verifyAccessToken(refreshLike, env()), AUTH_ERROR_CODES.INVALID);
});

test('오류 객체에 원문 Token / Secret / stack 원문이 담기지 않는다', () => {
  const { token } = signAccessToken(4, env());
  const [h, p, s] = token.split('.');
  const tampered = `${h}.${p}.${s.slice(0, -1)}Z`;
  const error = expectAuthError(() => verifyAccessToken(tampered, env()), AUTH_ERROR_CODES.INVALID);

  const serialized = `${error.message} ${JSON.stringify({ code: error.code, message: error.message })}`;
  assert.ok(!serialized.includes(TEST_SECRET));
  assert.ok(!serialized.includes(tampered));
  assert.ok(!serialized.includes(p));
  assert.ok(!/invalid signature|jwt malformed|JsonWebTokenError/i.test(serialized));
});

console.log(`\n🎉 ${passed}개 테스트 통과`);
