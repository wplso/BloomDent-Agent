/**
 * middleware/agentAuth.test.js
 * ----------------------------------------------------------------------------
 * Agent API 인증 미들웨어(JWT 우선 + development 한정 demo-token fallback) 테스트.
 * 표준 node:assert 로 작성하고 Express 서버 없이 req/res/next mock 으로 검증한다.
 *
 * 실행: node middleware/agentAuth.test.js  (npm run test:agent-auth-jwt)
 *
 * 외부 호출 0회: DB / Gemini / Shopify / Cloudinary 를 전혀 건드리지 않는다.
 */

const assert = require('node:assert');
const jwt = require('jsonwebtoken');

// 실 .env 값이 테스트에 새어 들어오지 않도록 필요한 값만 명시적으로 세팅한다.
const TEST_SECRET = 'test-only-jwt-secret-value-0123456789abcdef';
process.env.NODE_ENV = 'development';
process.env.JWT_SECRET = TEST_SECRET;
process.env.JWT_ACCESS_TOKEN_TTL = '1h';
process.env.JWT_ISSUER = 'bloomdent-agent';
process.env.JWT_AUDIENCE = 'bloomdent-app';
process.env.AGENT_AUTH_MODE = 'demo-token';
process.env.AGENT_DEMO_TOKEN = 'test-demo-token-without-dots';
process.env.AGENT_DEMO_USER_ID = '9';

const agentAuth = require('./agentAuth');
const { assertAgentAuthConfigured, isDemoFallbackAllowed } = require('./agentAuth');
const { extractBearerToken, looksLikeJwt } = require('./jwtAuth');
const { signAccessToken } = require('../auth/jwtService');
const { AUTH_ERROR_CODES } = require('../auth/jwtService');

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function run(req) {
  const res = mockRes();
  let nextCalled = false;
  agentAuth(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

function bearer(token, extra = {}) {
  return { headers: { authorization: `Bearer ${token}` }, ...extra };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

function withEnv(overrides, fn) {
  const saved = {};
  Object.keys(overrides).forEach((k) => { saved[k] = process.env[k]; });
  Object.entries(overrides).forEach(([k, v]) => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
  try {
    return fn();
  } finally {
    Object.entries(saved).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    });
  }
}

console.log('agentAuth 미들웨어 테스트\n');

// --- Bearer 추출 -----------------------------------------------------------
test('extractBearerToken 은 Bearer 스킴만 받아들인다', () => {
  assert.strictEqual(extractBearerToken({ headers: { authorization: 'Bearer abc' } }), 'abc');
  assert.strictEqual(extractBearerToken({ headers: { authorization: 'bearer abc' } }), null);
  assert.strictEqual(extractBearerToken({ headers: { authorization: 'Basic abc' } }), null);
  assert.strictEqual(extractBearerToken({ headers: { authorization: 'abc' } }), null);
  assert.strictEqual(extractBearerToken({ headers: { authorization: 'Bearer' } }), null);
  assert.strictEqual(extractBearerToken({ headers: {} }), null);
  assert.strictEqual(extractBearerToken({}), null);
});

test('JWT 판별 규칙은 base64url 3-세그먼트만 JWT 로 본다', () => {
  assert.strictEqual(looksLikeJwt('aaa.bbb.ccc'), true);
  assert.strictEqual(looksLikeJwt('test-demo-token-without-dots'), false);
  assert.strictEqual(looksLikeJwt('aaa.bbb'), false);
  assert.strictEqual(looksLikeJwt('aaa.bbb.ccc.ddd'), false);
  assert.strictEqual(looksLikeJwt('aaa.bbb.c+c'), false);
});

// --- 토큰 누락 -------------------------------------------------------------
test('토큰이 없으면 401 AUTH_TOKEN_MISSING', () => {
  const { res, nextCalled } = run({ headers: {} });
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.MISSING);
  assert.strictEqual(nextCalled, false);
});

// --- JWT 경로 --------------------------------------------------------------
test('유효한 JWT 면 통과하고 req.authUser / req.agentUser 를 세운다', () => {
  const { token } = signAccessToken(42);
  const req = bearer(token);
  const { res, nextCalled } = run(req);
  assert.strictEqual(nextCalled, true);
  assert.strictEqual(res.statusCode, null);
  assert.deepStrictEqual(req.authUser, { id: 42 });
  assert.deepStrictEqual(req.agentUser, { id: 42 });
  assert.strictEqual(req.authUser, req.agentUser, 'agentUser 는 authUser 의 alias 여야 한다');
});

test('만료된 JWT 는 401 AUTH_TOKEN_EXPIRED', () => {
  const expired = jwt.sign({ type: 'access' }, TEST_SECRET, {
    algorithm: 'HS256', subject: '42', issuer: 'bloomdent-agent', audience: 'bloomdent-app', expiresIn: -10,
  });
  const { res, nextCalled } = run(bearer(expired));
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.EXPIRED);
  assert.strictEqual(nextCalled, false);
});

test('변조된 JWT 는 401 AUTH_TOKEN_INVALID 이고 demo-token 으로 되돌아가지 않는다', () => {
  const { token } = signAccessToken(42);
  const [h, p, s] = token.split('.');
  const { res, nextCalled } = run(bearer(`${h}.${p}.${s.slice(0, -1)}Z`));
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.INVALID);
  assert.strictEqual(nextCalled, false);
});

test('JWT 형태이면 demo-token 과 값이 겹쳐도 JWT 경로로만 처리한다(모호성 없음)', () => {
  // demo-token 을 일부러 JWT 형태로 설정해도 JWT 검증에 실패하면 그대로 거부된다.
  withEnv({ AGENT_DEMO_TOKEN: 'aaa.bbb.ccc' }, () => {
    const { res, nextCalled } = run(bearer('aaa.bbb.ccc'));
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.INVALID);
  });
});

test('body/query/params/헤더의 user_id 는 무시된다', () => {
  const { token } = signAccessToken(42);
  const req = bearer(token, {
    body: { user_id: 999 },
    query: { user_id: 999 },
    params: { user_id: 999 },
  });
  req.headers['x-user-id'] = '999';
  const { nextCalled } = run(req);
  assert.strictEqual(nextCalled, true);
  assert.strictEqual(req.authUser.id, 42);
});

// --- demo-token fallback ---------------------------------------------------
test('development + AGENT_AUTH_MODE=demo-token 이면 demo-token fallback 이 동작한다', () => {
  const req = bearer('test-demo-token-without-dots');
  const { res, nextCalled } = run(req);
  assert.strictEqual(nextCalled, true);
  assert.strictEqual(res.statusCode, null);
  assert.deepStrictEqual(req.authUser, { id: 9 });
});

test('AGENT_AUTH_MODE 가 demo-token 이 아니면 fallback 없이 401', () => {
  withEnv({ AGENT_AUTH_MODE: 'jwt' }, () => {
    const { res, nextCalled } = run(bearer('test-demo-token-without-dots'));
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.INVALID);
  });
});

test('production 에서는 demo-token 이 절대 통하지 않는다', () => {
  withEnv({ NODE_ENV: 'production' }, () => {
    assert.strictEqual(isDemoFallbackAllowed(), false);
    const { res, nextCalled } = run(bearer('test-demo-token-without-dots'));
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.INVALID);
    // demo-token 이라는 개념 자체를 응답으로 드러내지 않는다.
    assert.ok(!/demo/i.test(JSON.stringify(res.body)));
  });
});

test('production 에서도 유효한 JWT 는 정상 통과한다', () => {
  withEnv({ NODE_ENV: 'production' }, () => {
    const { token } = signAccessToken(42);
    const req = bearer(token);
    const { nextCalled } = run(req);
    assert.strictEqual(nextCalled, true);
    assert.strictEqual(req.authUser.id, 42);
  });
});

test('assertAgentAuthConfigured 는 production + demo-token 모드면 기동을 막는다', () => {
  assert.throws(
    () => assertAgentAuthConfigured({ NODE_ENV: 'production', AGENT_AUTH_MODE: 'demo-token' }),
    /production/
  );
  assert.deepStrictEqual(assertAgentAuthConfigured({ NODE_ENV: 'production', AGENT_AUTH_MODE: 'jwt' }), { ok: true });
  assert.deepStrictEqual(assertAgentAuthConfigured({ NODE_ENV: 'development', AGENT_AUTH_MODE: 'demo-token' }), { ok: true });
});

test('AGENT_DEMO_USER_ID 가 양의 정수가 아니면 통과시키지 않는다', () => {
  ['0', '-1', 'abc', ''].forEach((bad) => {
    withEnv({ AGENT_DEMO_USER_ID: bad }, () => {
      const { res, nextCalled } = run(bearer('test-demo-token-without-dots'));
      assert.strictEqual(nextCalled, false, `AGENT_DEMO_USER_ID=${bad} 인데 통과함`);
      assert.ok(res.statusCode === 401 || res.statusCode === 500);
    });
  });
});

// --- 응답 안전성 -----------------------------------------------------------
test('JWT_SECRET 미설정 시 500 AUTH_CONFIGURATION_ERROR (Secret 비노출)', () => {
  withEnv({ JWT_SECRET: undefined }, () => {
    const { token } = withEnv({ JWT_SECRET: TEST_SECRET }, () => signAccessToken(42));
    const { res, nextCalled } = run(bearer(token));
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.CONFIGURATION);
    assert.ok(!JSON.stringify(res.body).includes(TEST_SECRET));
  });
});

test('오류 응답에 Token/Secret/payload/stack 이 담기지 않는다', () => {
  const { token } = signAccessToken(42);
  const [h, p, s] = token.split('.');
  const tampered = `${h}.${p}.${s.slice(0, -1)}Z`;
  const { res } = run(bearer(tampered));
  const serialized = JSON.stringify(res.body);

  assert.ok(!serialized.includes(TEST_SECRET));
  assert.ok(!serialized.includes(tampered));
  assert.ok(!serialized.includes(p));
  assert.ok(!serialized.includes(process.env.AGENT_DEMO_TOKEN));
  assert.ok(!/stack|JsonWebTokenError|invalid signature/i.test(serialized));
  assert.deepStrictEqual(Object.keys(res.body).sort(), ['error_code', 'message', 'success']);
});

console.log(`\n🎉 ${passed}개 테스트 통과`);
