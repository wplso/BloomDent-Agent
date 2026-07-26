/**
 * agent/controllers/chatHistoryController.test.js
 * ----------------------------------------------------------------------------
 * 채팅 기록 조회 endpoint 와 공개 메시지 변환기 테스트.
 * DB / Gemini 호출 0회 (repository 를 주입으로 대체).
 *
 * 실행: node agent/controllers/chatHistoryController.test.js
 *      (npm run test:chat-history)
 */

const assert = require('node:assert');
const path = require('path');
const Module = require('module');

const BACKEND_ROOT = path.join(__dirname, '..', '..');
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

const controller = require('./chatHistoryController');
const view = require('../shared/chatMessagePublicView');

const SESSION_ID = '11111111-2222-4333-8444-555555555555';

function mockRes() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function makeRow(seq, role, contentJson, type = 'text') {
  return {
    id: seq * 10,
    seq_no: seq,
    role,
    message_type: type,
    content_json: contentJson,
    created_at: new Date('2026-07-25T00:00:00Z'),
  };
}

function deps(rows, session = { id: SESSION_ID, user_id: 4 }) {
  return {
    sessionRepository: { findByIdAndUser: async (id, userId) => (session && session.user_id === userId ? session : null) },
    chatRepository: {
      findMessagePage: async (sessionId, { beforeSeq, limit }) => {
        const filtered = beforeSeq ? rows.filter((r) => r.seq_no < beforeSeq) : rows;
        return filtered.slice(Math.max(0, filtered.length - limit));
      },
    },
  };
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

async function main() {
  console.log('채팅 기록 조회 테스트\n');

  // --- 공개 변환기 ---
  await test('사용자 메시지는 text, 모델 메시지는 content 를 쓴다', () => {
    const user = view.toPublicMessage(makeRow(1, 'user', { text: '안녕하세요' }));
    const model = view.toPublicMessage(makeRow(2, 'model', { content: '반갑습니다' }));
    assert.strictEqual(user.content, '안녕하세요');
    assert.strictEqual(user.role, 'user');
    assert.strictEqual(model.content, '반갑습니다');
    assert.strictEqual(model.role, 'assistant');
  });

  await test('tool 입력/출력 payload 를 내보내지 않는다', () => {
    const row = makeRow(1, 'model', {
      content: '계산했어요',
      used_tool_results: [
        { tool_name: 'calculate_oop_cost', tool_run_id: 'run-1', input: { secret: 'x' }, output: { min: 1 } },
      ],
      prompt_version: 'v9',
      raw_gemini_response: '{"internal":"stuff"}',
    });
    const publicMsg = view.toPublicMessage(row);
    const serialized = JSON.stringify(publicMsg);

    assert.deepStrictEqual(publicMsg.tool_results, [{ tool_name: 'calculate_oop_cost' }]);
    assert.ok(!serialized.includes('secret'));
    assert.ok(!serialized.includes('raw_gemini_response'));
    assert.ok(!serialized.includes('prompt_version'));
    assert.ok(!serialized.includes('tool_run_id'));
  });

  await test('민감값(Checkout URL / GID / share token / Bearer)이 본문에서 제거된다', () => {
    const cases = [
      'https://shop.example.com/checkouts/c/abc123 로 가세요',
      'gid://shopify/Cart/xyz789 를 확인하세요',
      '링크는 /api/dental-pass/abcdefghijklmnopqrstuvwxyz 입니다',
      'Bearer eyJhbGciOiJIUzI1NiJ9.payloadvalue.signature 를 쓰세요',
    ];
    cases.forEach((text) => {
      const msg = view.toPublicMessage(makeRow(1, 'model', { content: text }));
      assert.ok(msg.content.includes(view.REDACTED), `제거되지 않음: ${text}`);
      assert.ok(!/checkouts\/c\//.test(msg.content));
      assert.ok(!/gid:\/\/shopify/.test(msg.content));
    });
  });

  await test('허용되지 않은 action 종류는 버린다', () => {
    const msg = view.toPublicMessage(
      makeRow(1, 'model', {
        content: 'x',
        actions: [
          { type: 'product_recommendation' },
          { type: 'delete_account', payload: { danger: true } },
          { type: 'dental_pass' },
        ],
      })
    );
    assert.deepStrictEqual(msg.actions, [{ type: 'product_recommendation' }, { type: 'dental_pass' }]);
    assert.ok(!JSON.stringify(msg).includes('delete_account'));
  });

  await test('알 수 없는 message_type 은 unsupported 로 정규화한다', () => {
    const msg = view.toPublicMessage(makeRow(1, 'model', { content: 'x' }, 'weird_new_type'));
    assert.strictEqual(msg.type, 'unsupported');
  });

  await test('content_json 이 문자열이거나 깨져 있어도 안전하다', () => {
    assert.strictEqual(view.toPublicMessage(makeRow(1, 'user', '{"text":"문자열 JSON"}')).content, '문자열 JSON');
    assert.strictEqual(view.toPublicMessage(makeRow(1, 'user', '{broken')).content, null);
    assert.strictEqual(view.toPublicMessage(makeRow(1, 'user', null)).content, null);
  });

  await test('본문 길이를 상한으로 자른다', () => {
    const long = 'a'.repeat(view.MAX_CONTENT_LENGTH + 500);
    const msg = view.toPublicMessage(makeRow(1, 'model', { content: long }));
    assert.strictEqual(msg.content.length, view.MAX_CONTENT_LENGTH);
  });

  // --- 파라미터 검증 ---
  await test('limit 파싱은 기본값과 상한을 지킨다', () => {
    assert.strictEqual(controller.parseLimit(undefined), controller.DEFAULT_LIMIT);
    assert.strictEqual(controller.parseLimit('10'), 10);
    assert.strictEqual(controller.parseLimit('9999'), controller.MAX_LIMIT);
    ['0', '-1', 'abc', '1.5'].forEach((v) => assert.strictEqual(controller.parseLimit(v), null, v));
  });

  await test('before_seq 파싱은 양의 정수만 허용한다', () => {
    assert.deepStrictEqual(controller.parseBeforeSeq(undefined), { ok: true, value: null });
    assert.deepStrictEqual(controller.parseBeforeSeq('12'), { ok: true, value: 12 });
    ['0', '-3', 'abc', '1.5'].forEach((v) => assert.strictEqual(controller.parseBeforeSeq(v).ok, false, v));
  });

  // --- 라우트 동작 ---
  await test('sessionId 가 UUID 가 아니면 400', async () => {
    const res = mockRes();
    await controller.getMessages({ params: { sessionId: 'not-uuid' }, query: {}, authUser: { id: 4 } }, res, deps([]));
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(res.body.error_code, 'VALIDATION_ERROR');
  });

  await test('타인 세션은 404 로 존재를 숨긴다', async () => {
    const res = mockRes();
    await controller.getMessages(
      { params: { sessionId: SESSION_ID }, query: {}, authUser: { id: 999 } },
      res,
      deps([makeRow(1, 'user', { text: 'x' })])
    );
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(res.body.error_code, 'AGENT_SESSION_NOT_FOUND');
    assert.ok(!/403|forbidden|권한/i.test(JSON.stringify(res.body)));
  });

  await test('본인 세션은 seq_no 오름차순으로 반환한다', async () => {
    const rows = [1, 2, 3].map((n) => makeRow(n, n % 2 ? 'user' : 'model', { text: `m${n}`, content: `m${n}` }));
    const res = mockRes();
    await controller.getMessages({ params: { sessionId: SESSION_ID }, query: {}, authUser: { id: 4 } }, res, deps(rows));

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.body.data.messages.map((m) => m.seq_no), [1, 2, 3]);
    assert.strictEqual(res.body.data.session_id, SESSION_ID);
  });

  await test('limit 을 넘으면 has_more 와 next_before_seq 를 준다', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => makeRow(i + 1, 'user', { text: `m${i + 1}` }));
    const res = mockRes();
    await controller.getMessages(
      { params: { sessionId: SESSION_ID }, query: { limit: '3' }, authUser: { id: 4 } },
      res,
      deps(rows)
    );

    const data = res.body.data;
    assert.strictEqual(data.messages.length, 3);
    assert.deepStrictEqual(data.messages.map((m) => m.seq_no), [8, 9, 10]);
    assert.strictEqual(data.has_more, true);
    assert.strictEqual(data.next_before_seq, 8, '다음 페이지 커서는 현재 페이지의 가장 오래된 seq');
  });

  await test('before_seq 로 과거 페이지를 이어서 읽는다', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => makeRow(i + 1, 'user', { text: `m${i + 1}` }));
    const res = mockRes();
    await controller.getMessages(
      { params: { sessionId: SESSION_ID }, query: { limit: '3', before_seq: '8' }, authUser: { id: 4 } },
      res,
      deps(rows)
    );
    assert.deepStrictEqual(res.body.data.messages.map((m) => m.seq_no), [5, 6, 7]);
  });

  await test('마지막 페이지에서는 has_more 가 false 다', async () => {
    const rows = [makeRow(1, 'user', { text: 'only' })];
    const res = mockRes();
    await controller.getMessages(
      { params: { sessionId: SESSION_ID }, query: { limit: '10' }, authUser: { id: 4 } },
      res,
      deps(rows)
    );
    assert.strictEqual(res.body.data.has_more, false);
    assert.strictEqual(res.body.data.next_before_seq, null);
  });

  await test('body/query 의 user_id 는 소유권 판단에 쓰이지 않는다', async () => {
    const res = mockRes();
    await controller.getMessages(
      {
        params: { sessionId: SESSION_ID },
        query: { user_id: '4' },
        body: { user_id: 4 },
        authUser: { id: 999 },
      },
      res,
      deps([makeRow(1, 'user', { text: 'x' })])
    );
    // authUser 가 999 이므로 404 여야 한다.
    assert.strictEqual(res.statusCode, 404);
  });

  await test('DB 오류는 내부 정보를 노출하지 않는다', async () => {
    const res = mockRes();
    await controller.getMessages({ params: { sessionId: SESSION_ID }, query: {}, authUser: { id: 4 } }, res, {
      sessionRepository: {
        findByIdAndUser: async () => {
          throw new Error('SELECT ... FROM agent_chat_history 실패: user:pass@host');
        },
      },
      chatRepository: { findMessagePage: async () => [] },
    });
    assert.strictEqual(res.statusCode, 500);
    assert.ok(!JSON.stringify(res.body).includes('user:pass@host'));
    assert.ok(!JSON.stringify(res.body).includes('SELECT'));
  });

  console.log(`\n🎉 ${passed}개 테스트 통과`);
}

main().catch((error) => {
  console.error('\n❌ 테스트 실패:');
  console.error(error);
  process.exit(1);
});
