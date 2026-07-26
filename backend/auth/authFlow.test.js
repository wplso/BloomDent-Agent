/**
 * auth/authFlow.test.js
 * ----------------------------------------------------------------------------
 * "로그인/회원가입 → access token 발급 → Agent API 가 JWT 사용자만 신뢰" 경로의
 * 회귀 테스트. 실제 DB / Gemini / Shopify / Cloudinary 호출은 0회이며,
 * config/database 와 Agent repository 를 require 캐시에서 stub 으로 갈아끼운다.
 *
 * 실행: node auth/authFlow.test.js  (npm run test:auth-flow)
 */

const assert = require('node:assert');
const path = require('path');
const Module = require('module');

const TEST_SECRET = 'test-only-jwt-secret-value-0123456789abcdef';
process.env.NODE_ENV = 'development';
process.env.JWT_SECRET = TEST_SECRET;
process.env.JWT_ACCESS_TOKEN_TTL = '1h';
process.env.JWT_ISSUER = 'bloomdent-agent';
process.env.JWT_AUDIENCE = 'bloomdent-app';

const BACKEND_ROOT = path.join(__dirname, '..');

// --- require 캐시 stub 주입 -------------------------------------------------
function stubModule(relativePath, exports) {
  const resolved = require.resolve(path.join(BACKEND_ROOT, relativePath));
  require.cache[resolved] = new Module(resolved, null);
  require.cache[resolved].filename = resolved;
  require.cache[resolved].loaded = true;
  require.cache[resolved].exports = exports;
  return resolved;
}

// bcrypt.compare 를 실제로 쓰기 위해 해시는 미리 만들어 둔다(로컬 계산, 외부 호출 없음).
const bcrypt = require('bcrypt');
const TEST_PASSWORD = 'correct-horse-battery';
const TEST_PASSWORD_HASH = bcrypt.hashSync(TEST_PASSWORD, 4);

// pool.query / connection.query 를 시나리오별로 갈아끼운다.
const dbState = {
  queryHandler: null,
  committed: false,
  rolledBack: false,
  released: false,
};

function resetDb() {
  dbState.queryHandler = null;
  dbState.committed = false;
  dbState.rolledBack = false;
  dbState.released = false;
}

const fakeConnection = {
  async query(sql, params) { return dbState.queryHandler(sql, params); },
  async beginTransaction() {},
  async commit() { dbState.committed = true; },
  async rollback() { dbState.rolledBack = true; },
  release() { dbState.released = true; },
};

stubModule('config/database.js', {
  pool: {
    async query(sql, params) { return dbState.queryHandler(sql, params); },
    async getConnection() { return fakeConnection; },
  },
  testConnection: async () => true,
});

// --- 라우터 핸들러 추출 -----------------------------------------------------
const usersRouter = require(path.join(BACKEND_ROOT, 'routes/users.js'));

function findHandler(router, method, routePath) {
  const layer = router.stack.find(
    (l) => l.route && l.route.path === routePath && l.route.methods[method]
  );
  assert.ok(layer, `${method.toUpperCase()} ${routePath} 라우트를 찾지 못했습니다.`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

const loginHandler = findHandler(usersRouter, 'post', '/login');
const registerHandler = findHandler(usersRouter, 'post', '/register');

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  return res;
}

const jwt = require('jsonwebtoken');
const { AUTH_ERROR_CODES, signAccessToken } = require('./jwtService');

let passed = 0;
async function test(name, fn) {
  resetDb();
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

// 비동기 핸들러를 감싸므로 반드시 await 한 뒤에 환경 변수를 되돌린다.
async function withEnv(overrides, fn) {
  const saved = {};
  Object.keys(overrides).forEach((k) => { saved[k] = process.env[k]; });
  Object.entries(overrides).forEach(([k, v]) => {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  try {
    return await fn();
  } finally {
    Object.entries(saved).forEach(([k, v]) => {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    });
  }
}

const EXISTING_USER = {
  id: 4,
  username: 'e2e_tester',
  password: TEST_PASSWORD_HASH,
  name: '테스터',
  phone: '010-0000-0000',
  email: 'tester@example.com',
  created_at: '2026-01-01 00:00:00',
};

async function main() {
  console.log('로그인/회원가입 access token 발급 + Agent 소유권 테스트\n');

  // ===== 로그인 =====
  await test('로그인 성공 시 access_token / token_type / expires_in 을 발급한다', async () => {
    dbState.queryHandler = async (sql) => (/INSERT INTO auth_refresh_sessions/i.test(sql) ? [{ affectedRows: 1 }] : [[EXISTING_USER]]);
    const res = mockRes();
    await loginHandler({ body: { username: 'e2e_tester', password: TEST_PASSWORD } }, res);

    assert.strictEqual(res.body.success, true);
    assert.strictEqual(typeof res.body.data.access_token, 'string');
    assert.strictEqual(res.body.data.token_type, 'Bearer');
    assert.strictEqual(typeof res.body.data.refresh_token, 'string');
    assert.ok(res.body.data.refresh_token.length >= 43, 'refresh token 은 충분히 길어야 한다');
    assert.notStrictEqual(res.body.data.refresh_token, res.body.data.access_token);

    const payload = jwt.decode(res.body.data.access_token);
    assert.strictEqual(payload.sub, '4');
    assert.strictEqual(payload.type, 'access');
    assert.strictEqual(payload.iss, 'bloomdent-agent');
    assert.strictEqual(payload.aud, 'bloomdent-app');
  });

  await test('로그인 성공 응답의 기존 user 필드가 그대로 유지되고 비밀번호 hash 는 없다', async () => {
    dbState.queryHandler = async (sql) => (/INSERT INTO auth_refresh_sessions/i.test(sql) ? [{ affectedRows: 1 }] : [[EXISTING_USER]]);
    const res = mockRes();
    await loginHandler({ body: { username: 'e2e_tester', password: TEST_PASSWORD } }, res);

    const user = res.body.data.user;
    ['id', 'username', 'name', 'phone', 'email', 'created_at'].forEach((field) => {
      assert.ok(field in user, `기존 user 필드 ${field} 가 사라졌습니다.`);
    });
    assert.strictEqual(user.password, undefined);
    assert.ok(!JSON.stringify(res.body).includes(TEST_PASSWORD_HASH));
    assert.strictEqual(res.body.message, '로그인 성공');
  });

  await test('로그인 실패(비밀번호 불일치) 응답은 기존과 동일하고 토큰이 없다', async () => {
    dbState.queryHandler = async (sql) => (/INSERT INTO auth_refresh_sessions/i.test(sql) ? [{ affectedRows: 1 }] : [[EXISTING_USER]]);
    const res = mockRes();
    await loginHandler({ body: { username: 'e2e_tester', password: 'wrong-password' } }, res);

    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.success, false);
    assert.strictEqual(res.body.message, '아이디 또는 비밀번호가 일치하지 않습니다.');
    assert.ok(!('access_token' in (res.body.data || {})));
    assert.ok(!JSON.stringify(res.body).includes('access_token'));
  });

  await test('로그인 실패(없는 사용자)여도 존재하지 않는 사용자 ID 로 토큰을 발급하지 않는다', async () => {
    dbState.queryHandler = async (sql) => (/INSERT INTO auth_refresh_sessions/i.test(sql) ? [{ affectedRows: 1 }] : [[]]);
    const res = mockRes();
    await loginHandler({ body: { username: 'ghost', password: TEST_PASSWORD } }, res);
    assert.strictEqual(res.statusCode, 401);
    assert.ok(!JSON.stringify(res.body).includes('access_token'));
  });

  await test('JWT_SECRET 이 없으면 로그인은 성공 응답을 보내지 않는다(AUTH_CONFIGURATION_ERROR)', async () => {
    dbState.queryHandler = async (sql) => (/INSERT INTO auth_refresh_sessions/i.test(sql) ? [{ affectedRows: 1 }] : [[EXISTING_USER]]);
    const res = mockRes();
    await withEnv({ JWT_SECRET: undefined }, async () =>
      loginHandler({ body: { username: 'e2e_tester', password: TEST_PASSWORD } }, res)
    );

    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.body.success, false);
    assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.CONFIGURATION);
    assert.ok(!JSON.stringify(res.body).includes(TEST_SECRET));
    assert.ok(!/JsonWebTokenError|secretOrPrivateKey|stack/i.test(JSON.stringify(res.body)));
  });

  await test('JWT_SECRET 이 너무 짧아도 로그인은 실패한다', async () => {
    dbState.queryHandler = async (sql) => (/INSERT INTO auth_refresh_sessions/i.test(sql) ? [{ affectedRows: 1 }] : [[EXISTING_USER]]);
    const res = mockRes();
    await withEnv({ JWT_SECRET: 'short-secret' }, async () =>
      loginHandler({ body: { username: 'e2e_tester', password: TEST_PASSWORD } }, res)
    );
    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.CONFIGURATION);
  });

  // ===== 회원가입 =====
  await test('회원가입 성공 시 동일한 규격의 access token 을 발급한다', async () => {
    dbState.queryHandler = async (sql) => {
      if (/SELECT id FROM users WHERE username/i.test(sql)) return [[]];
      if (/^INSERT INTO users/i.test(sql.trim())) return [{ insertId: 77 }];
      if (/SELECT id, username/i.test(sql)) {
        return [[{ id: 77, username: 'new_user', name: '신규', phone: null, email: null, created_at: 'now' }]];
      }
      if (/INSERT INTO auth_refresh_sessions/i.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`예상치 못한 SQL: ${sql}`);
    };
    const res = mockRes();
    await registerHandler({ body: { username: 'new_user', password: 'pw12345678', name: '신규' } }, res);

    assert.strictEqual(res.statusCode, 201);
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.data.token_type, 'Bearer');
    assert.strictEqual(res.body.data.expires_in, 3600);
    assert.strictEqual(jwt.decode(res.body.data.access_token).sub, '77');
    assert.ok('user' in res.body.data, '기존 user 객체가 유지돼야 합니다.');
    assert.strictEqual(dbState.committed, true);
  });

  await test('회원가입 중 토큰 발급이 실패하면 rollback 하고 성공 응답을 보내지 않는다', async () => {
    dbState.queryHandler = async (sql) => {
      if (/SELECT id FROM users WHERE username/i.test(sql)) return [[]];
      if (/^INSERT INTO users/i.test(sql.trim())) return [{ insertId: 78 }];
      if (/SELECT id, username/i.test(sql)) return [[{ id: 78 }]];
      if (/INSERT INTO auth_refresh_sessions/i.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`예상치 못한 SQL: ${sql}`);
    };
    const res = mockRes();
    await withEnv({ JWT_SECRET: undefined }, async () =>
      registerHandler({ body: { username: 'new_user', password: 'pw12345678', name: '신규' } }, res)
    );

    assert.strictEqual(res.statusCode, 500);
    assert.strictEqual(res.body.success, false);
    assert.strictEqual(res.body.error_code, AUTH_ERROR_CODES.CONFIGURATION);
    assert.strictEqual(dbState.committed, false, 'commit 되면 안 됩니다.');
    assert.strictEqual(dbState.rolledBack, true, 'rollback 되어야 합니다.');
    assert.strictEqual(dbState.released, true, 'connection 은 반납되어야 합니다.');
  });

  await test('회원가입 실패(중복 아이디) 응답은 기존과 동일하고 토큰이 없다', async () => {
    dbState.queryHandler = async (sql) => {
      if (/SELECT id FROM users WHERE username/i.test(sql)) return [[{ id: 4 }]];
      throw new Error(`예상치 못한 SQL: ${sql}`);
    };
    const res = mockRes();
    await registerHandler({ body: { username: 'e2e_tester', password: 'pw12345678', name: '중복' } }, res);
    assert.strictEqual(res.statusCode, 409);
    assert.ok(!JSON.stringify(res.body).includes('access_token'));
  });

  // ===== Agent Session 소유권 =====
  // sessionController 가 쓰는 repository 를 stub 으로 바꾼 뒤 로드한다.
  const repoState = { images: [], analysis: [], sessions: [] };
  stubModule('agent/repositories/coreReadRepository.js', {
    findImagesByHistoryId: async () => repoState.images,
    findImageAnalysisByHistoryId: async () => repoState.analysis,
    findSurveyResponsesBySessionId: async () => [],
  });
  stubModule('agent/repositories/agentRepository.js', {
    findByIdempotencyKey: async (userId, key) =>
      repoState.sessions.find((s) => s.user_id === userId && s.idempotency_key === key) || null,
    insertReadySession: async (session) => {
      repoState.sessions.push({
        ...session,
        user_id: session.userId,
        idempotency_key: session.idempotencyKey,
        history_id: session.historyId,
        survey_session_id: session.surveySessionId,
        context_hash: session.contextHash,
        context_snapshot: session.contextSnapshot,
        model_name: session.modelName,
        prompt_version: session.promptVersion,
      });
    },
  });

  const sessionController = require(path.join(BACKEND_ROOT, 'agent/controllers/sessionController.js'));
  const agentAuth = require(path.join(BACKEND_ROOT, 'middleware/agentAuth.js'));

  function authenticate(token, reqExtras = {}) {
    const req = { headers: { authorization: `Bearer ${token}` }, ...reqExtras };
    const res = mockRes();
    let ok = false;
    agentAuth(req, res, () => { ok = true; });
    return { req, res, ok };
  }

  const HISTORY = 'history-owned-by-user-4';
  const ownedImages = ['upper', 'lower', 'front'].map((position) => ({
    user_id: 4, position, analysis_status: 'completed', cloudinary_url: 'x', image_type: 'other',
  }));
  const ownedAnalysis = ['upper', 'lower', 'front'].map((position, index) => ({
    id: index + 1,
    user_id: 4,
    history_id: HISTORY,
    image_type: position,
    position,
    analysis_status: 'completed',
    occlusion_status: 'normal',
    occlusion_comment: 'ok',
    cavity_detected: false,
    cavity_locations: null,
    cavity_comment: null,
    overall_score: 8.0,
    recommendations: 'rec',
    ai_confidence: 0.8,
    uploaded_at: '2026-01-01 00:00:00',
  }));

  await test('JWT 사용자와 다른 사용자의 history 는 403 이 아니라 404 HISTORY_NOT_FOUND', async () => {
    repoState.images = ownedImages; // user 4 소유
    repoState.analysis = ownedAnalysis;
    const { token } = signAccessToken(5); // 다른 사용자
    const { req, ok } = authenticate(token);
    assert.strictEqual(ok, true);

    const res = mockRes();
    await sessionController.createSession(
      { ...req, body: { history_id: HISTORY }, headers: { ...req.headers, 'idempotency-key': 'k-other' } },
      res
    );

    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(res.body.error_code, 'HISTORY_NOT_FOUND');
    // 자원 존재 여부를 드러내지 않는다.
    assert.ok(!/403|forbidden|소유/i.test(JSON.stringify(res.body)));
  });

  await test('JWT 사용자와 Agent Session 소유자가 일치하면 세션이 생성된다', async () => {
    repoState.images = ownedImages;
    repoState.analysis = ownedAnalysis;
    repoState.sessions = [];
    const { token } = signAccessToken(4);
    const { req } = authenticate(token);

    const res = mockRes();
    await sessionController.createSession(
      { ...req, body: { history_id: HISTORY }, headers: { ...req.headers, 'idempotency-key': 'k-own' } },
      res
    );

    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.data.status, 'ready');
    assert.strictEqual(repoState.sessions.length, 1);
    assert.strictEqual(repoState.sessions[0].user_id, 4, '세션 소유자는 JWT 의 sub 여야 합니다.');
  });

  await test('body 의 user_id 를 위조해도 세션 소유자는 JWT 사용자다', async () => {
    repoState.images = ownedImages;
    repoState.analysis = ownedAnalysis;
    repoState.sessions = [];
    const { token } = signAccessToken(4);
    const { req } = authenticate(token);

    const res = mockRes();
    await sessionController.createSession(
      {
        ...req,
        body: { history_id: HISTORY, user_id: 999 },
        query: { user_id: 999 },
        headers: { ...req.headers, 'idempotency-key': 'k-forged', 'x-user-id': '999' },
      },
      res
    );

    assert.strictEqual(res.body.success, true);
    assert.strictEqual(repoState.sessions[0].user_id, 4);
  });

  console.log(`\n🎉 ${passed}개 테스트 통과`);
}

main().catch((error) => {
  console.error('\n❌ 테스트 실패:');
  console.error(error);
  process.exit(1);
});
