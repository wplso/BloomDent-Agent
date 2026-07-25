/**
 * middleware/coreAuth.test.js
 * ----------------------------------------------------------------------------
 * Core API JWT 미들웨어 테스트 + 실제 Core 라우터의 인증 배선 검증.
 * DB / Gemini / Shopify / Cloudinary 호출 0회 (라우터는 require 만 하고
 * 핸들러를 실행하지 않으며, 미들웨어는 순수 함수로 검증한다).
 *
 * 실행: node middleware/coreAuth.test.js  (npm run test:core-auth)
 */

const assert = require('node:assert');
const path = require('path');
const Module = require('module');
const jwt = require('jsonwebtoken');

const TEST_SECRET = 'test-only-jwt-secret-value-0123456789abcdef';
process.env.NODE_ENV = 'development';
process.env.JWT_SECRET = TEST_SECRET;
process.env.JWT_ACCESS_TOKEN_TTL = '1h';
process.env.JWT_ISSUER = 'bloomdent-agent';
process.env.JWT_AUDIENCE = 'bloomdent-app';

const BACKEND_ROOT = path.join(__dirname, '..');

// config/database 를 stub 으로 갈아끼워 라우터 require 시 실제 DB 풀을 만들지 않는다.
function stubModule(relativePath, exports) {
  const resolved = require.resolve(path.join(BACKEND_ROOT, relativePath));
  require.cache[resolved] = new Module(resolved, null);
  require.cache[resolved].filename = resolved;
  require.cache[resolved].loaded = true;
  require.cache[resolved].exports = exports;
}
stubModule('config/database.js', {
  pool: { query: async () => [[]], getConnection: async () => ({}) },
  testConnection: async () => true,
});

const {
  authenticateAccessToken,
  optionalAccessToken,
  requireSelfUser,
  resolveAuthenticatedUserId,
} = require('./coreAuth');
const { signAccessToken, AUTH_ERROR_CODES } = require('../auth/jwtService');

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function run(middleware, req) {
  const res = mockRes();
  let nextCalled = false;
  middleware(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

function bearer(token, extra = {}) {
  return { headers: { authorization: `Bearer ${token}` }, params: {}, ...extra };
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

console.log('coreAuth 미들웨어 테스트\n');

// --- authenticateAccessToken ------------------------------------------------
test('토큰이 없으면 401 AUTH_TOKEN_MISSING', () => {
  const { res, nextCalled } = run(authenticateAccessToken, { headers: {} });
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.MISSING);
  assert.strictEqual(nextCalled, false);
});

test('유효한 JWT 면 req.authUser 를 세운다', () => {
  const { token } = signAccessToken(4);
  const req = bearer(token);
  const { nextCalled } = run(authenticateAccessToken, req);
  assert.strictEqual(nextCalled, true);
  assert.deepStrictEqual(req.authUser, { id: 4 });
});

test('만료 토큰은 401 AUTH_TOKEN_EXPIRED', () => {
  const expired = jwt.sign({ type: 'access' }, TEST_SECRET, {
    algorithm: 'HS256', subject: '4', issuer: 'bloomdent-agent', audience: 'bloomdent-app', expiresIn: -10,
  });
  const { res } = run(authenticateAccessToken, bearer(expired));
  assert.strictEqual(res.statusCode, 401);
  assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.EXPIRED);
});

test('Core 오류 응답은 success/message 를 유지하고 error_code 만 추가한다', () => {
  const { res } = run(authenticateAccessToken, { headers: {} });
  assert.deepStrictEqual(Object.keys(res.body).sort(), ['error_code', 'message', 'success']);
  assert.strictEqual(res.body.success, false);
  assert.strictEqual(typeof res.body.message, 'string');
  assert.ok(!JSON.stringify(res.body).includes(TEST_SECRET));
});

// --- optionalAccessToken ----------------------------------------------------
test('optionalAccessToken 은 토큰이 없으면 그냥 통과시킨다', () => {
  const req = { headers: {} };
  const { res, nextCalled } = run(optionalAccessToken, req);
  assert.strictEqual(nextCalled, true);
  assert.strictEqual(res.statusCode, null);
  assert.strictEqual(req.authUser, undefined);
});

test('optionalAccessToken 은 유효 토큰이면 authUser 를 세운다', () => {
  const { token } = signAccessToken(7);
  const req = bearer(token);
  run(optionalAccessToken, req);
  assert.deepStrictEqual(req.authUser, { id: 7 });
});

test('optionalAccessToken 은 무효 토큰을 조용히 익명 처리하지 않는다', () => {
  const { res, nextCalled } = run(optionalAccessToken, bearer('aaa.bbb.ccc'));
  assert.strictEqual(nextCalled, false);
  assert.strictEqual(res.statusCode, 401);
});

// --- requireSelfUser --------------------------------------------------------
test('본인 ID 면 통과한다', () => {
  const req = { headers: {}, authUser: { id: 4 }, params: { userId: '4' } };
  const { nextCalled } = run(requireSelfUser('userId'), req);
  assert.strictEqual(nextCalled, true);
});

test('타인 ID 면 403 이 아니라 404 로 존재를 숨긴다', () => {
  const req = { headers: {}, authUser: { id: 4 }, params: { userId: '5' } };
  const { res, nextCalled } = run(requireSelfUser('userId'), req);
  assert.strictEqual(nextCalled, false);
  assert.strictEqual(res.statusCode, 404);
  assert.strictEqual(res.body.error_code, 'RESOURCE_NOT_FOUND');
  // 권한 개념을 드러내지 않는다.
  assert.ok(!/403|forbidden|권한|소유/i.test(JSON.stringify(res.body)));
});

test('비정상 path 값도 404 로 처리한다', () => {
  ['abc', '', '-1', '4a', '0x4'].forEach((bad) => {
    const req = { headers: {}, authUser: { id: 4 }, params: { userId: bad } };
    const { res, nextCalled } = run(requireSelfUser('userId'), req);
    assert.strictEqual(nextCalled, false, `통과하면 안 됨: ${bad}`);
    assert.strictEqual(res.statusCode, 404);
  });
});

test('숫자 앞뒤 공백/부호가 붙은 값은 통과하지 않는다', () => {
  [' 4', '4 ', '+4', '04 '].forEach((bad) => {
    const req = { headers: {}, authUser: { id: 4 }, params: { userId: bad } };
    const { nextCalled } = run(requireSelfUser('userId'), req);
    assert.strictEqual(nextCalled, false, `통과하면 안 됨: "${bad}"`);
  });
});

test('authUser 가 없으면 401 로 막는다(미들웨어 순서 실수 방어)', () => {
  const req = { headers: {}, params: { userId: '4' } };
  const { res, nextCalled } = run(requireSelfUser('userId'), req);
  assert.strictEqual(nextCalled, false);
  assert.strictEqual(res.statusCode, 401);
});

test('path 파라미터가 없으면 인증만 확인하고 통과한다', () => {
  const req = { headers: {}, authUser: { id: 4 }, params: {} };
  const { nextCalled } = run(requireSelfUser('userId'), req);
  assert.strictEqual(nextCalled, true);
});

// --- resolveAuthenticatedUserId ---------------------------------------------
test('resolveAuthenticatedUserId 는 authUser 만 신뢰한다', () => {
  const req = {
    authUser: { id: 4 },
    body: { user_id: 999 },
    query: { user_id: 999 },
    params: { userId: '999' },
    headers: { 'x-user-id': '999' },
  };
  assert.strictEqual(resolveAuthenticatedUserId(req), 4);
});

test('authUser 가 없거나 비정상이면 던진다', () => {
  [{}, { authUser: null }, { authUser: { id: 0 } }, { authUser: { id: -1 } }, { authUser: { id: '4' } }].forEach((req) => {
    assert.throws(() => resolveAuthenticatedUserId(req), /로그인이 필요합니다/);
  });
});

// --- 실제 라우터 배선 -------------------------------------------------------
const EXPECTED = {
  'routes/users.js': {
    protected: ['/:id', '/:id/appointments'],
    public: ['/login', '/register', '/check-username'],
  },
  'routes/scores.js': {
    protected: ['/user/:userId', '/user/:userId/history', '/user/:userId/chart'],
    public: ['/leaderboard', '/categories'],
  },
  'routes/survey.js': {
    protected: ['/submit', '/calculate', '/responses/:userId'],
    public: ['/start', '/questions/:questionNumber'],
  },
  'routes/survey_detail.js': {
    protected: ['/history/:userId', '/session/:sessionId', '/detail/:surveySessionId'],
    public: [],
  },
  'routes/images.js': {
    protected: ['/upload', '/user/:userId', '/user/:userId/histories', '/history/:historyId/analysis', '/:id'],
    public: [],
  },
  'routes/ai.js': {
    protected: ['/survey-analysis', '/combined-analysis', '/recommendations', '/image-analysis', '/image-analysis/history/:historyId'],
    public: ['/test', '/today-tip'],
  },
};

function collectLayers(router) {
  const map = new Map();
  for (const layer of router.stack) {
    if (!layer.route) continue;
    const handlers = layer.route.stack.map((s) => s.handle.name);
    const existing = map.get(layer.route.path) || [];
    map.set(layer.route.path, existing.concat(handlers));
  }
  return map;
}

for (const [file, spec] of Object.entries(EXPECTED)) {
  const router = require(path.join(BACKEND_ROOT, file));
  const layers = collectLayers(router);

  test(`${file}: 보호 대상 ${spec.protected.length}개에 인증 미들웨어가 붙어 있다`, () => {
    for (const routePath of spec.protected) {
      const handlers = layers.get(routePath);
      assert.ok(handlers, `${file} 에 ${routePath} 라우트가 없습니다.`);
      assert.ok(
        handlers.includes('authenticateAccessToken'),
        `${file} ${routePath} 에 authenticateAccessToken 이 없습니다: [${handlers.join(', ')}]`
      );
    }
  });

  if (spec.public.length > 0) {
    test(`${file}: 공개 endpoint ${spec.public.length}개에는 인증을 강제하지 않는다`, () => {
      for (const routePath of spec.public) {
        const handlers = layers.get(routePath);
        assert.ok(handlers, `${file} 에 ${routePath} 라우트가 없습니다.`);
        assert.ok(
          !handlers.includes('authenticateAccessToken'),
          `${file} ${routePath} 는 공개여야 하는데 인증이 붙어 있습니다.`
        );
      }
    });
  }
}

test('로그인/회원가입에는 절대 JWT 미들웨어가 붙지 않는다', () => {
  const layers = collectLayers(require(path.join(BACKEND_ROOT, 'routes/users.js')));
  ['/login', '/register'].forEach((p) => {
    const handlers = layers.get(p);
    assert.ok(!handlers.includes('authenticateAccessToken'), `${p} 에 인증이 붙으면 토큰을 받을 수 없습니다.`);
    assert.ok(!handlers.includes('requireSelfUserMiddleware'));
  });
});

test('사용자 소유 path 라우트에는 requireSelfUser 가 함께 붙어 있다', () => {
  const cases = [
    ['routes/users.js', '/:id'],
    ['routes/scores.js', '/user/:userId'],
    ['routes/survey.js', '/responses/:userId'],
    ['routes/survey_detail.js', '/history/:userId'],
    ['routes/images.js', '/user/:userId'],
  ];
  for (const [file, routePath] of cases) {
    const handlers = collectLayers(require(path.join(BACKEND_ROOT, file))).get(routePath);
    assert.ok(
      handlers.includes('requireSelfUserMiddleware'),
      `${file} ${routePath} 에 requireSelfUser 가 없습니다: [${handlers.join(', ')}]`
    );
  }
});

test('전환된 핸들러는 req.params/req.body 의 user_id 를 더 이상 읽지 않는다', () => {
  const fs = require('fs');
  const checks = [
    ['routes/scores.js', /const \{ userId \} = req\.params;/],
    ['routes/survey_detail.js', /const \{ userId \} = req\.params;/],
    ['routes/ai.js', /const \{ user_id, /],
    ['routes/images.js', /const \{ user_id, image_type, position \} = req\.body;/],
  ];
  for (const [file, forbidden] of checks) {
    const src = fs.readFileSync(path.join(BACKEND_ROOT, file), 'utf8');
    assert.ok(!forbidden.test(src), `${file} 에 위조 가능한 user_id 사용이 남아 있습니다.`);
  }
});

test('사용자 스코프 SQL 에 user_id 조건이 함께 걸려 있다', () => {
  const fs = require('fs');
  const cases = [
    ['routes/survey_detail.js', 'WHERE survey_session_id = ? AND user_id = ?'],
    ['routes/survey_detail.js', 'WHERE usr.survey_session_id = ? AND usr.user_id = ?'],
    ['routes/images.js', 'WHERE di.history_id = ? AND di.user_id = ?'],
    ['routes/images.js', 'SELECT cloudinary_id FROM dental_images WHERE id = ? AND user_id = ?'],
    ['routes/images.js', 'DELETE FROM dental_images WHERE id = ? AND user_id = ?'],
  ];
  for (const [file, needle] of cases) {
    const src = fs.readFileSync(path.join(BACKEND_ROOT, file), 'utf8');
    assert.ok(src.includes(needle), `${file} 에 "${needle}" 조건이 없습니다.`);
  }
});

console.log(`\n🎉 ${passed}개 테스트 통과`);
