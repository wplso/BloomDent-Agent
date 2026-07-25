/**
 * scripts/reset-e2e-fixture.js
 * ----------------------------------------------------------------------------
 * E2E 시연용 fixture 를 안전하게 정리하는 개발 전용 도구.
 * 수동 전체 DELETE 를 대체한다. 상세 사용법: docs/DEVELOPMENT_RESET.md
 *
 * 기본 동작은 dry-run 이다. --confirm 없이는 DB 를 단 한 행도 바꾸지 않는다.
 *
 * 사용법:
 *   node scripts/reset-e2e-fixture.js --user-id 4                 # dry-run
 *   node scripts/reset-e2e-fixture.js --username-prefix e2e_      # dry-run
 *   node scripts/reset-e2e-fixture.js --user-id 4 --confirm       # 실제 삭제
 *
 * 주요 옵션:
 *   --user-id <n>              대상 사용자 ID (반복 지정 가능)
 *   --username-prefix <s>      대상 username 접두사 (--user-id 와 택일)
 *   --mode <m>                 preserve-cart-audit(기본) | full-delete
 *   --expect-users <n>         매칭될 사용자 수(기본 1). 다르면 중단.
 *   --confirm                  실제 삭제 수행 (없으면 dry-run)
 *   --db-name <s>              DB_NAME 대신 사용할 DB 이름(스크래치 검증용)
 *
 * 안전 규칙:
 *   - production 실행 금지
 *   - DB_HOST 는 로컬만, DB_NAME 은 allowlist/접미사 규칙만
 *   - Seed 사용자 1~3 보호, users/설문 문항·선택지 테이블은 절대 미변경
 *   - 대상 사용자 수가 예상과 다르면 중단
 *   - WHERE 없는 DELETE / TRUNCATE / DROP 없음
 *   - 외부 Shopify / Cloudinary API 호출 0회 (Cloudinary 정리는 별도 opt-in 도구)
 *   - 개인정보 값(username/email/phone/URL/Cart ID/Checkout URL)은 출력하지 않음
 */

require('dotenv').config();
const mysql = require('mysql2/promise');

const {
  MODES,
  PROTECTED_USER_IDS,
  ResetSafetyError,
  assertNotProduction,
  assertDbHostAllowed,
  assertDbNameAllowed,
  assertTargetUsers,
  assertModeAllowed,
  buildDeletionPlan,
  assertPlanIsSafe,
} = require('./resetE2eFixturePlan');

function parseArgs(argv) {
  const options = {
    userIds: [],
    usernamePrefix: null,
    mode: MODES.PRESERVE_CART_AUDIT,
    expectUsers: 1,
    confirm: false,
    dbName: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[i + 1];

    if (arg === '--user-id') { options.userIds.push(Number(next())); i += 1; }
    else if (arg === '--username-prefix') { options.usernamePrefix = next(); i += 1; }
    else if (arg === '--mode') { options.mode = next(); i += 1; }
    else if (arg === '--expect-users') { options.expectUsers = Number(next()); i += 1; }
    else if (arg === '--db-name') { options.dbName = next(); i += 1; }
    else if (arg === '--confirm') { options.confirm = true; }
    else if (arg === '--dry-run') { options.confirm = false; }
  }

  return options;
}

function assertTargetSelectorGiven(options) {
  const hasIds = options.userIds.length > 0;
  const hasPrefix = typeof options.usernamePrefix === 'string' && options.usernamePrefix.trim() !== '';

  if (!hasIds && !hasPrefix) {
    throw new ResetSafetyError(
      'RESET_TARGET_REQUIRED',
      '대상이 필요합니다: --user-id <n> 또는 --username-prefix <s> 중 하나를 반드시 지정하세요.'
    );
  }
  if (hasIds && hasPrefix) {
    throw new ResetSafetyError(
      'RESET_TARGET_AMBIGUOUS',
      '--user-id 와 --username-prefix 는 동시에 쓸 수 없습니다.'
    );
  }
  if (hasPrefix && options.usernamePrefix.trim().length < 3) {
    throw new ResetSafetyError(
      'RESET_PREFIX_TOO_SHORT',
      '--username-prefix 는 최소 3자 이상이어야 합니다(광범위 매칭 방지).'
    );
  }
}

/** 대상 사용자 ID 를 해석한다. username 등 개인정보 값은 반환/출력하지 않는다. */
async function resolveTargetUserIds(connection, options) {
  if (options.userIds.length > 0) {
    const placeholders = options.userIds.map(() => '?').join(', ');
    const [rows] = await connection.query(
      `SELECT id FROM users WHERE id IN (${placeholders}) ORDER BY id`,
      options.userIds
    );
    const found = rows.map((r) => Number(r.id));
    const missing = options.userIds.filter((id) => !found.includes(Number(id)));
    if (missing.length > 0) {
      throw new ResetSafetyError(
        'RESET_TARGET_NOT_FOUND',
        `존재하지 않는 사용자 ID 가 포함돼 있습니다: [${missing.join(', ')}]`
      );
    }
    return found;
  }

  // LIKE 특수문자를 이스케이프해 의도치 않은 광범위 매칭을 막는다.
  const escaped = options.usernamePrefix.replace(/[\\%_]/g, (c) => `\\${c}`);
  const [rows] = await connection.query(
    'SELECT id FROM users WHERE username LIKE ? ORDER BY id',
    [`${escaped}%`]
  );
  return rows.map((r) => Number(r.id));
}

/**
 * preserve-cart-audit 모드에서 살려 두어야 하는 agent_sessions.id 를 찾는다.
 * shopify_cart_requests.session_id 는 agent_sessions 에 ON DELETE CASCADE 로
 * 묶여 있으므로, 세션을 지우면 감사 기록도 함께 사라진다.
 */
async function findSessionsReferencedByCartAudit(connection, userIds) {
  const placeholders = userIds.map(() => '?').join(', ');
  const [rows] = await connection.query(
    `SELECT DISTINCT session_id FROM shopify_cart_requests WHERE user_id IN (${placeholders})`,
    userIds
  );
  return rows.map((r) => String(r.session_id));
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);

  console.log('🧹 BloomDent E2E fixture reset 도구');
  console.log(`   모드: ${options.mode}`);
  console.log(`   실행: ${options.confirm ? '실제 삭제(--confirm)' : 'dry-run (DB 변경 0건)'}\n`);

  // --- 1) 환경 안전 검사 (DB 연결 전) ---
  assertNotProduction();
  assertModeAllowed(options.mode);
  assertTargetSelectorGiven(options);

  const dbHost = process.env.DB_HOST;
  const dbName = options.dbName || process.env.DB_NAME;
  assertDbHostAllowed(dbHost);
  assertDbNameAllowed(dbName);

  console.log('📊 대상 DB:');
  console.log(`   Host: ${dbHost}`);
  console.log(`   Database: ${dbName}`);
  console.log(`   보호 대상 Seed 사용자: ${PROTECTED_USER_IDS.join(', ')}\n`);

  const connection = await mysql.createConnection({
    host: dbHost,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    database: dbName,
  });

  try {
    // --- 2) 대상 사용자 확정 및 검증 ---
    const resolved = await resolveTargetUserIds(connection, options);
    const userIds = assertTargetUsers(resolved, { expectedCount: options.expectUsers });
    console.log(`👤 대상 사용자 ${userIds.length}명 (user_id: ${userIds.join(', ')})`);
    console.log('   ※ users 행 자체는 어떤 모드에서도 삭제하지 않습니다.\n');

    // --- 3) 삭제 계획 수립 ---
    const preservedSessionIds =
      options.mode === MODES.PRESERVE_CART_AUDIT
        ? await findSessionsReferencedByCartAudit(connection, userIds)
        : [];

    if (options.mode === MODES.PRESERVE_CART_AUDIT) {
      console.log(`🧾 preserve-cart-audit: Shopify Cart 감사 기록과 그것이 참조하는 Agent 세션 ${preservedSessionIds.length}건을 보존합니다.`);
      console.log('   (session_id / cart_id / checkout_url 값은 출력하지 않습니다.)\n');
    } else {
      console.log('⚠️  full-delete: Shopify Cart 감사 기록(로컬 DB 행)까지 삭제합니다.');
      console.log('   Shopify 에 실제로 생성된 Cart/Checkout 객체는 삭제되지 않으며,');
      console.log('   이 도구는 외부 Shopify API 를 호출하지 않습니다. 로컬 감사 기록만 사라집니다.\n');
    }

    const steps = buildDeletionPlan({ userIds, mode: options.mode, preservedSessionIds });
    assertPlanIsSafe(steps);

    // --- 4) 예상 삭제 행 수 출력 ---
    console.log('📋 테이블별 예상 삭제 행 수:');
    let total = 0;
    const counts = [];
    for (const s of steps) {
      const [rows] = await connection.query(s.countSql, s.params);
      const n = Number(rows[0].n);
      counts.push({ table: s.table, n });
      total += n;
      console.log(`   ${String(n).padStart(5)} 행  ${s.table.padEnd(24)} ${s.label}`);
    }
    console.log(`   ${String(total).padStart(5)} 행  합계\n`);

    if (!options.confirm) {
      console.log('🔎 dry-run 종료 — DB 변경 0건. 실제로 지우려면 --confirm 을 붙이세요.');
      return { dryRun: true, total, counts, deleted: [] };
    }

    // --- 5) 실제 삭제 (단일 트랜잭션) ---
    await connection.beginTransaction();
    const deleted = [];
    try {
      for (const s of steps) {
        const [result] = await connection.query(s.sql, s.params);
        deleted.push({ table: s.table, affected: result.affectedRows });
        console.log(`   🗑️  ${String(result.affectedRows).padStart(5)} 행 삭제  ${s.table}`);
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    }

    console.log(`\n🎉 정리 완료 — 총 ${deleted.reduce((a, d) => a + d.affected, 0)}행 삭제.`);
    console.log('   Cloudinary 원격 자산은 이 도구가 건드리지 않습니다.');
    console.log('   필요하면 scripts/cleanup-cloudinary-fixture.js 를 별도 opt-in 으로 실행하세요.');
    return { dryRun: false, total, counts, deleted };
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('\n❌ fixture reset 중단:');
    console.error(`   ${error.code ? `[${error.code}] ` : ''}${error.message}`);
    process.exit(1);
  });
}

module.exports = { main, parseArgs, assertTargetSelectorGiven, resolveTargetUserIds, findSessionsReferencedByCartAudit };
