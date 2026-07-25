/**
 * scripts/reset-e2e-fixture.test.js
 * ----------------------------------------------------------------------------
 * fixture reset 계획/안전장치와 Cloudinary 정리 도구의 오프라인 테스트.
 * DB / Cloudinary / Shopify 어떤 외부 호출도 하지 않는다(mock 어댑터만 사용).
 *
 * 실행: node scripts/reset-e2e-fixture.test.js  (npm run test:reset-e2e-fixture)
 */

const assert = require('node:assert');

const {
  MODES,
  PROTECTED_USER_IDS,
  NEVER_TOUCHED_TABLES,
  HARD_MAX_TARGET_USERS,
  assertNotProduction,
  assertDbHostAllowed,
  assertDbNameAllowed,
  assertTargetUsers,
  assertModeAllowed,
  buildDeletionPlan,
  assertPlanIsSafe,
} = require('./resetE2eFixturePlan');

const { assertTargetSelectorGiven, parseArgs } = require('./reset-e2e-fixture');

const {
  isValidPublicId,
  isExternalDeleteAllowed,
  cleanupCloudinaryFixture,
} = require('./cloudinaryFixtureCleanup');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

function expectCode(fn, code) {
  try {
    fn();
  } catch (error) {
    assert.strictEqual(error.code, code, `기대 code=${code}, 실제=${error.code} (${error.message})`);
    return error;
  }
  throw new assert.AssertionError({ message: `예상한 ${code} 오류가 발생하지 않았습니다.` });
}

async function expectCodeAsync(fn, code) {
  try {
    await fn();
  } catch (error) {
    assert.strictEqual(error.code, code, `기대 code=${code}, 실제=${error.code} (${error.message})`);
    return error;
  }
  throw new assert.AssertionError({ message: `예상한 ${code} 오류가 발생하지 않았습니다.` });
}

async function main() {
  console.log('E2E fixture reset 도구 테스트\n');

  // ===== 기본값 =====
  await test('인자를 주지 않으면 dry-run + preserve-cart-audit 가 기본이다', () => {
    const options = parseArgs([]);
    assert.strictEqual(options.confirm, false);
    assert.strictEqual(options.mode, MODES.PRESERVE_CART_AUDIT);
    assert.strictEqual(options.expectUsers, 1);
  });

  await test('--confirm 을 줘야만 실제 삭제 모드가 된다', () => {
    assert.strictEqual(parseArgs(['--user-id', '4']).confirm, false);
    assert.strictEqual(parseArgs(['--user-id', '4', '--confirm']).confirm, true);
    assert.strictEqual(parseArgs(['--user-id', '4', '--confirm', '--dry-run']).confirm, false);
  });

  // ===== 환경 안전장치 =====
  await test('production 에서는 실행할 수 없다', () => {
    expectCode(() => assertNotProduction({ NODE_ENV: 'production' }), 'RESET_PRODUCTION_FORBIDDEN');
    assert.doesNotThrow(() => assertNotProduction({ NODE_ENV: 'development' }));
  });

  await test('DB_HOST 는 로컬만 허용한다', () => {
    ['localhost', '127.0.0.1', '::1'].forEach((h) => assert.doesNotThrow(() => assertDbHostAllowed(h)));
    ['10.0.0.5', 'db.production.internal', 'example.com', ''].forEach((h) =>
      expectCode(() => assertDbHostAllowed(h), 'RESET_DB_HOST_FORBIDDEN')
    );
  });

  await test('DB_NAME 은 allowlist 또는 허용 접미사만 통과한다', () => {
    ['bloomdent_db', 'bloomdent', 'anything_scratch', 'foo_test', 'bar_e2e'].forEach((n) =>
      assert.doesNotThrow(() => assertDbNameAllowed(n))
    );
    ['mysql', 'production_db', 'bloomdent_prod', ''].forEach((n) =>
      expectCode(() => assertDbNameAllowed(n), 'RESET_DB_NAME_FORBIDDEN')
    );
  });

  await test('대상 지정이 없으면 중단한다', () => {
    expectCode(
      () => assertTargetSelectorGiven({ userIds: [], usernamePrefix: null }),
      'RESET_TARGET_REQUIRED'
    );
  });

  await test('--user-id 와 --username-prefix 를 동시에 쓰면 중단한다', () => {
    expectCode(
      () => assertTargetSelectorGiven({ userIds: [4], usernamePrefix: 'e2e_' }),
      'RESET_TARGET_AMBIGUOUS'
    );
  });

  await test('너무 짧은 username prefix 는 거부한다(광범위 매칭 방지)', () => {
    expectCode(
      () => assertTargetSelectorGiven({ userIds: [], usernamePrefix: 'e' }),
      'RESET_PREFIX_TOO_SHORT'
    );
    assert.doesNotThrow(() => assertTargetSelectorGiven({ userIds: [], usernamePrefix: 'e2e' }));
  });

  // ===== 대상 사용자 검증 =====
  await test('Seed 사용자 1~3 은 삭제 대상이 될 수 없다', () => {
    PROTECTED_USER_IDS.forEach((id) => {
      expectCode(() => assertTargetUsers([id]), 'RESET_PROTECTED_USER');
    });
    expectCode(() => assertTargetUsers([4, 1], { expectedCount: 2 }), 'RESET_PROTECTED_USER');
  });

  await test('대상이 0명이면 중단한다(잘못된 대상 ID 차단)', () => {
    expectCode(() => assertTargetUsers([]), 'RESET_NO_TARGET_USER');
  });

  await test('양의 정수가 아닌 ID 는 거부한다', () => {
    [[0], [-1], ['abc'], [1.5]].forEach((ids) => {
      const code = ids[0] === 0 || ids[0] === -1 || ids[0] === 'abc' || ids[0] === 1.5
        ? 'RESET_INVALID_TARGET_USER'
        : 'RESET_INVALID_TARGET_USER';
      expectCode(() => assertTargetUsers(ids), code);
    });
  });

  await test('예상 사용자 수와 다르면 중단한다(다수 매칭 차단)', () => {
    expectCode(() => assertTargetUsers([4, 5], { expectedCount: 1 }), 'RESET_UNEXPECTED_USER_COUNT');
    assert.deepStrictEqual(assertTargetUsers([4, 5], { expectedCount: 2 }), [4, 5]);
  });

  await test(`하드 상한(${HARD_MAX_TARGET_USERS}명)을 넘으면 예상 수와 무관하게 중단한다`, () => {
    const many = [10, 11, 12, 13, 14, 15];
    expectCode(() => assertTargetUsers(many, { expectedCount: many.length }), 'RESET_TOO_MANY_USERS');
  });

  await test('허용되지 않은 모드는 거부한다', () => {
    expectCode(() => assertModeAllowed('nuke-everything'), 'RESET_INVALID_MODE');
    assert.strictEqual(assertModeAllowed(MODES.FULL_DELETE), MODES.FULL_DELETE);
  });

  // ===== 삭제 계획 =====
  await test('모든 DELETE 에 WHERE 가 있고 TRUNCATE/DROP 이 없다', () => {
    [MODES.PRESERVE_CART_AUDIT, MODES.FULL_DELETE].forEach((mode) => {
      const steps = buildDeletionPlan({ userIds: [4], mode, preservedSessionIds: ['sess-1'] });
      assert.ok(steps.length > 0);
      steps.forEach((s) => {
        assert.ok(/^DELETE FROM \w+ WHERE /.test(s.sql), `WHERE 없는 구문: ${s.sql}`);
        assert.ok(!/TRUNCATE|DROP/i.test(s.sql));
        assert.ok(s.params.length > 0, 'bind 파라미터가 있어야 한다');
      });
      assert.strictEqual(assertPlanIsSafe(steps), true);
    });
  });

  await test('users / 설문 문항 / 선택지 테이블은 계획에 절대 포함되지 않는다', () => {
    [MODES.PRESERVE_CART_AUDIT, MODES.FULL_DELETE].forEach((mode) => {
      const steps = buildDeletionPlan({ userIds: [4], mode, preservedSessionIds: [] });
      const tables = steps.map((s) => s.table);
      NEVER_TOUCHED_TABLES.forEach((t) => {
        assert.ok(!tables.includes(t), `${t} 이(가) 삭제 계획에 있으면 안 됩니다.`);
      });
    });
  });

  await test('preserve-cart-audit 는 shopify_cart_requests 를 지우지 않는다', () => {
    const steps = buildDeletionPlan({
      userIds: [4],
      mode: MODES.PRESERVE_CART_AUDIT,
      preservedSessionIds: ['sess-cart-1'],
    });
    assert.ok(!steps.some((s) => s.table === 'shopify_cart_requests'));
  });

  await test('preserve-cart-audit 는 감사 기록이 참조하는 Agent 세션을 보존한다', () => {
    const steps = buildDeletionPlan({
      userIds: [4],
      mode: MODES.PRESERVE_CART_AUDIT,
      preservedSessionIds: ['sess-cart-1'],
    });
    const sessionStep = steps.find((s) => s.table === 'agent_sessions');
    assert.ok(/id NOT IN \(\?\)/.test(sessionStep.sql), 'NOT IN 으로 보존 세션을 제외해야 합니다.');
    assert.ok(sessionStep.params.includes('sess-cart-1'));

    // 보존 세션의 대화/도구 기록도 함께 남는다.
    ['agent_chat_history', 'agent_tool_runs'].forEach((table) => {
      const step = steps.find((s) => s.table === table);
      assert.ok(step.params.includes('sess-cart-1'), `${table} 도 보존 세션을 제외해야 합니다.`);
    });
  });

  await test('full-delete 는 shopify_cart_requests 를 agent_sessions 보다 먼저 지운다', () => {
    const steps = buildDeletionPlan({ userIds: [4], mode: MODES.FULL_DELETE, preservedSessionIds: [] });
    const cartIndex = steps.findIndex((s) => s.table === 'shopify_cart_requests');
    const sessionIndex = steps.findIndex((s) => s.table === 'agent_sessions');
    assert.ok(cartIndex >= 0, 'full-delete 에는 shopify_cart_requests 삭제가 있어야 합니다.');
    assert.ok(cartIndex < sessionIndex, 'FK 의존성상 감사 기록을 먼저 지워야 합니다.');
  });

  await test('full-delete 는 보존 세션 목록을 무시한다', () => {
    const steps = buildDeletionPlan({
      userIds: [4],
      mode: MODES.FULL_DELETE,
      preservedSessionIds: ['sess-cart-1'],
    });
    const sessionStep = steps.find((s) => s.table === 'agent_sessions');
    assert.ok(!/NOT IN/.test(sessionStep.sql));
    assert.deepStrictEqual(sessionStep.params, [4]);
  });

  await test('삭제 순서는 FK 자식 → 부모 순이다', () => {
    const steps = buildDeletionPlan({ userIds: [4], mode: MODES.FULL_DELETE, preservedSessionIds: [] });
    const order = steps.map((s) => s.table);
    const idx = (t) => order.indexOf(t);
    assert.ok(idx('agent_tool_runs') < idx('agent_sessions'));
    assert.ok(idx('agent_chat_history') < idx('agent_sessions'));
    assert.ok(idx('dental_passes') < idx('agent_sessions'));
    assert.ok(idx('image_analysis') < idx('dental_images'));
  });

  await test('안전 검증기는 WHERE 없는 계획을 거부한다', () => {
    expectCode(
      () => assertPlanIsSafe([{ table: 'dental_images', sql: 'DELETE FROM dental_images', params: [4] }]),
      'RESET_MISSING_WHERE'
    );
    expectCode(
      () => assertPlanIsSafe([{ table: 'users', sql: 'DELETE FROM users WHERE id=?', params: [4] }]),
      'RESET_FORBIDDEN_TABLE'
    );
    // WHERE 가 붙어 있어도 TRUNCATE/DROP 이면 걸러진다.
    expectCode(
      () => assertPlanIsSafe([{ table: 'dental_images', sql: 'TRUNCATE dental_images WHERE 1=1', params: [4] }]),
      'RESET_DESTRUCTIVE_STATEMENT'
    );
    // DELETE 도 TRUNCATE 도 아닌 구문은 애초에 계획에 들어올 수 없다.
    expectCode(
      () => assertPlanIsSafe([{ table: 'dental_images', sql: 'UPDATE dental_images SET x=1 WHERE user_id=?', params: [4] }]),
      'RESET_UNEXPECTED_STATEMENT'
    );
    expectCode(() => assertPlanIsSafe([]), 'RESET_EMPTY_PLAN');
  });

  // ===== Cloudinary 정리 =====
  await test('public_id 검증: URL / 와일드카드 / 경로 탈출은 거부한다', () => {
    ['bloomdent/e2e/upper', 'a_b-c.d/e', 'x'].forEach((v) => assert.strictEqual(isValidPublicId(v), true, v));
    [
      'https://res.cloudinary.com/demo/image/upload/x.jpg',
      'bloomdent/*',
      'bloomdent/../secret',
      '',
      '   ',
      null,
      undefined,
      123,
      'a'.repeat(256),
    ].forEach((v) => assert.strictEqual(isValidPublicId(v), false, String(v)));
  });

  await test('외부 삭제는 이중 플래그 + 비 production 일 때만 허용된다', () => {
    assert.strictEqual(
      isExternalDeleteAllowed({ NODE_ENV: 'development', RUN_CLOUDINARY_FIXTURE_DELETE: 'true', ALLOW_EXTERNAL_FIXTURE_DELETE: 'true' }),
      true
    );
    assert.strictEqual(
      isExternalDeleteAllowed({ NODE_ENV: 'production', RUN_CLOUDINARY_FIXTURE_DELETE: 'true', ALLOW_EXTERNAL_FIXTURE_DELETE: 'true' }),
      false
    );
    assert.strictEqual(
      isExternalDeleteAllowed({ NODE_ENV: 'development', RUN_CLOUDINARY_FIXTURE_DELETE: 'true' }),
      false
    );
    assert.strictEqual(isExternalDeleteAllowed({ NODE_ENV: 'development' }), false);
  });

  await test('dry-run 이 기본이며 어댑터를 한 번도 호출하지 않는다', async () => {
    let calls = 0;
    const result = await cleanupCloudinaryFixture({
      publicIds: ['bloomdent/e2e/a', 'bloomdent/e2e/b'],
      destroyAdapter: async () => { calls += 1; return { result: 'ok' }; },
      env: { NODE_ENV: 'development', RUN_CLOUDINARY_FIXTURE_DELETE: 'true', ALLOW_EXTERNAL_FIXTURE_DELETE: 'true' },
    });
    assert.strictEqual(calls, 0);
    assert.deepStrictEqual(result, { dryRun: true, requested: 2, deleted: 0, failed: 0, skipped: 2 });
  });

  await test('confirm 이어도 opt-in 플래그가 없으면 어댑터를 호출하지 않는다', async () => {
    let calls = 0;
    await expectCodeAsync(
      () => cleanupCloudinaryFixture({
        publicIds: ['bloomdent/e2e/a'],
        confirm: true,
        destroyAdapter: async () => { calls += 1; return { result: 'ok' }; },
        env: { NODE_ENV: 'development' },
      }),
      'CLOUDINARY_DELETE_NOT_ALLOWED'
    );
    assert.strictEqual(calls, 0);
  });

  await test('production 에서는 플래그가 모두 켜져 있어도 삭제하지 않는다', async () => {
    let calls = 0;
    await expectCodeAsync(
      () => cleanupCloudinaryFixture({
        publicIds: ['bloomdent/e2e/a'],
        confirm: true,
        destroyAdapter: async () => { calls += 1; return { result: 'ok' }; },
        env: { NODE_ENV: 'production', RUN_CLOUDINARY_FIXTURE_DELETE: 'true', ALLOW_EXTERNAL_FIXTURE_DELETE: 'true' },
      }),
      'CLOUDINARY_DELETE_NOT_ALLOWED'
    );
    assert.strictEqual(calls, 0);
  });

  await test('상한을 넘는 자산 수는 거부한다', async () => {
    await expectCodeAsync(
      () => cleanupCloudinaryFixture({
        publicIds: Array.from({ length: 11 }, (_, i) => `bloomdent/e2e/${i}`),
        maxAssets: 10,
        destroyAdapter: async () => ({ result: 'ok' }),
      }),
      'CLOUDINARY_TOO_MANY_ASSETS'
    );
  });

  await test('URL 이 섞여 있으면 아무것도 삭제하지 않고 중단한다', async () => {
    let calls = 0;
    await expectCodeAsync(
      () => cleanupCloudinaryFixture({
        publicIds: ['bloomdent/e2e/a', 'https://res.cloudinary.com/demo/image/upload/x.jpg'],
        confirm: true,
        destroyAdapter: async () => { calls += 1; return { result: 'ok' }; },
        env: { NODE_ENV: 'development', RUN_CLOUDINARY_FIXTURE_DELETE: 'true', ALLOW_EXTERNAL_FIXTURE_DELETE: 'true' },
      }),
      'CLOUDINARY_INVALID_PUBLIC_ID'
    );
    assert.strictEqual(calls, 0);
  });

  await test('opt-in 이 모두 켜지면 public_id 정확 매칭으로 삭제하고 개수만 보고한다', async () => {
    const seen = [];
    const result = await cleanupCloudinaryFixture({
      publicIds: ['bloomdent/e2e/a', 'bloomdent/e2e/b'],
      confirm: true,
      destroyAdapter: async (id) => { seen.push(id); return { result: 'ok' }; },
      env: { NODE_ENV: 'development', RUN_CLOUDINARY_FIXTURE_DELETE: 'true', ALLOW_EXTERNAL_FIXTURE_DELETE: 'true' },
    });
    assert.deepStrictEqual(seen, ['bloomdent/e2e/a', 'bloomdent/e2e/b']);
    assert.deepStrictEqual(result, { dryRun: false, requested: 2, deleted: 2, failed: 0, skipped: 0 });
    // 결과에 public_id 값이 담기지 않아야 한다.
    assert.ok(!JSON.stringify(result).includes('bloomdent'));
  });

  await test('기본값은 첫 실패에서 중단이고, continueOnError 로만 계속한다', async () => {
    const failingAdapter = async (id) => {
      if (id.endsWith('b')) throw new Error('boom');
      return { result: 'ok' };
    };
    const env = { NODE_ENV: 'development', RUN_CLOUDINARY_FIXTURE_DELETE: 'true', ALLOW_EXTERNAL_FIXTURE_DELETE: 'true' };
    const ids = ['bloomdent/e2e/a', 'bloomdent/e2e/b', 'bloomdent/e2e/c'];

    const stopped = await cleanupCloudinaryFixture({ publicIds: ids, confirm: true, destroyAdapter: failingAdapter, env });
    assert.deepStrictEqual(stopped, { dryRun: false, requested: 3, deleted: 1, failed: 1, skipped: 1 });

    const continued = await cleanupCloudinaryFixture({
      publicIds: ids, confirm: true, continueOnError: true, destroyAdapter: failingAdapter, env,
    });
    assert.deepStrictEqual(continued, { dryRun: false, requested: 3, deleted: 2, failed: 1, skipped: 0 });
  });

  console.log(`\n🎉 ${passed}개 테스트 통과`);
}

main().catch((error) => {
  console.error('\n❌ 테스트 실패:');
  console.error(error);
  process.exit(1);
});
