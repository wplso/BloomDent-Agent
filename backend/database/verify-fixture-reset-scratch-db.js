/**
 * database/verify-fixture-reset-scratch-db.js
 * ----------------------------------------------------------------------------
 * scripts/reset-e2e-fixture.js 를 "실제 DB 에 대해" 검증하는 스크립트.
 * 단, 대상은 하드코딩된 스크래치 DB 뿐이며 .env 의 실 개발 DB(DB_NAME)는
 * 어떤 단계에서도 건드리지 않는다 — 접속 정보(DB_HOST/PORT/USER/PASSWORD)만
 * 재사용하고 DB 이름은 .env 값을 전혀 참조하지 않는다.
 * (database/verify-migration-scratch-db.js 와 동일한 안전 원칙)
 *
 * 검증 항목:
 *   1. schema + seed + Agent migration 으로 스크래치 DB 재현
 *   2. 테스트 사용자 + survey/image/analysis/session/cart fixture 생성
 *   3. dry-run 이 DB 를 0건 변경하는지
 *   4. preserve-cart-audit 모드 결과
 *   5. full-delete 모드 결과
 *   6. Seed 사용자 보호 / 잘못된 대상 차단 / 다수 매칭 차단 / production 차단
 *   7. 실행 후 FK 정합성과 예상 행 수
 *
 * 외부 호출 0회: Shopify / Gemini / Cloudinary 를 호출하지 않는다.
 *
 * 사용법: node database/verify-fixture-reset-scratch-db.js
 *         npm run verify:fixture-reset-scratch-db
 */

require('dotenv').config();
const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { loadMigrationFiles, findSafetyViolations, MIGRATIONS_DIR } = require('./run-migration');
const { main: resetMain } = require('../scripts/reset-e2e-fixture');
const { MODES } = require('../scripts/resetE2eFixturePlan');

// 스크래치 DB 이름의 유일한 출처. 패턴이 아니라 정확한 문자열만 허용한다.
const ALLOWED_SCRATCH_DB_NAMES = ['bloomdent_fixture_reset_verify'];
const SCRATCH_DB_NAME = 'bloomdent_fixture_reset_verify';

const TEST_USER_ID = 9001;
const TEST_USERNAME = 'e2e_fixture_tester';
const HISTORY_ID = 'history-fixture-reset-verify';
const SURVEY_SESSION_ID = 'survey-fixture-reset-verify';

function assertScratchDbNameAllowed(name) {
  if (!ALLOWED_SCRATCH_DB_NAMES.includes(name)) {
    throw new Error(`허용되지 않은 스크래치 DB 이름: "${name}"`);
  }
}

let checks = 0;
function check(label, condition, detail = '') {
  if (!condition) {
    throw new Error(`검증 실패: ${label}${detail ? ` — ${detail}` : ''}`);
  }
  checks += 1;
  console.log(`   ✅ ${label}`);
}

async function countAll(connection, userId) {
  const tables = [
    'user_survey_responses', 'user_health_scores', 'score_history',
    'dental_images', 'image_analysis', 'combined_analysis',
    'agent_sessions', 'agent_chat_history', 'agent_tool_runs',
    'dental_passes', 'shopify_cart_requests',
  ];
  const result = {};
  for (const t of tables) {
    const column = ['agent_chat_history', 'agent_tool_runs'].includes(t) ? null : 'user_id';
    const [rows] = column
      ? await connection.query(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`, [userId])
      : await connection.query(
          `SELECT COUNT(*) n FROM ${t} WHERE session_id IN (SELECT id FROM agent_sessions WHERE user_id = ?)`,
          [userId]
        );
    result[t] = Number(rows[0].n);
  }
  const [users] = await connection.query('SELECT COUNT(*) n FROM users');
  const [questions] = await connection.query('SELECT COUNT(*) n FROM survey_questions');
  const [options] = await connection.query('SELECT COUNT(*) n FROM survey_question_options');
  result.users_total = Number(users[0].n);
  result.survey_questions_total = Number(questions[0].n);
  result.survey_question_options_total = Number(options[0].n);
  return result;
}

async function seedFixture(connection) {
  const sessionId = crypto.randomUUID();
  const messageId = crypto.randomUUID();

  await connection.query(
    'INSERT INTO users (id, username, password, name) VALUES (?, ?, ?, ?)',
    [TEST_USER_ID, TEST_USERNAME, 'not-a-real-hash', '픽스처 테스터']
  );

  // 설문 응답 3건. question_number 는 FK 대상이라 실제 Seed 문항에서 가져온다.
  const [questionRows] = await connection.query(
    'SELECT question_number FROM survey_questions ORDER BY question_number LIMIT 3'
  );
  if (questionRows.length < 3) {
    throw new Error('Seed 설문 문항이 3개 미만입니다. seed_survey_data.sql 적용을 확인하세요.');
  }
  for (const row of questionRows) {
    await connection.query(
      `INSERT INTO user_survey_responses (user_id, survey_session_id, question_number, option_number, score, category)
       VALUES (?, ?, ?, 1, 5.00, 'fixture')`,
      [TEST_USER_ID, SURVEY_SESSION_ID, row.question_number]
    );
  }

  await connection.query(
    `INSERT INTO user_health_scores (user_id, total_score) VALUES (?, 80)`,
    [TEST_USER_ID]
  );
  await connection.query(
    `INSERT INTO score_history (user_id, total_score) VALUES (?, 80), (?, 82)`,
    [TEST_USER_ID, TEST_USER_ID]
  );

  for (const position of ['upper', 'lower', 'front']) {
    await connection.query(
      `INSERT INTO dental_images (user_id, cloudinary_id, cloudinary_url, original_filename, position, image_type, analysis_status, history_id)
       VALUES (?, ?, 'https://example.invalid/x.jpg', 'x.jpg', ?, 'other', 'completed', ?)`,
      [TEST_USER_ID, `fixture/${position}`, position, HISTORY_ID]
    );
    await connection.query(
      `INSERT INTO image_analysis (user_id, history_id, cloudinary_url, image_type, uploaded_at, analysis_status,
        occlusion_status, occlusion_comment, cavity_detected, overall_score, recommendations, ai_confidence)
       VALUES (?, ?, 'x', ?, CURRENT_TIMESTAMP, 'completed', 'normal', 'ok', FALSE, 8.0, 'rec', 0.8)`,
      [TEST_USER_ID, HISTORY_ID, position]
    );
  }

  await connection.query(
    `INSERT INTO combined_analysis (user_id, survey_session_id, history_id, analysis_json)
     VALUES (?, ?, ?, '{}')`,
    [TEST_USER_ID, SURVEY_SESSION_ID, HISTORY_ID]
  );

  await connection.query(
    `INSERT INTO agent_sessions (id, user_id, history_id, survey_session_id, status, context_snapshot,
      context_hash, model_name, prompt_version, idempotency_key)
     VALUES (?, ?, ?, ?, 'ready', '{}', ?, 'test-model', 'v1', 'fixture-key')`,
    [sessionId, TEST_USER_ID, HISTORY_ID, SURVEY_SESSION_ID, 'a'.repeat(64)]
  );
  const [messageResult] = await connection.query(
    `INSERT INTO agent_chat_history (session_id, seq_no, role, message_type, content_json)
     VALUES (?, 1, 'user', 'text', ?)`,
    [sessionId, JSON.stringify({ text: 'fixture' })]
  );
  await connection.query(
    `INSERT INTO agent_tool_runs (id, session_id, message_id, tool_name, status, arguments_json, idempotency_key)
     VALUES (?, ?, ?, 'calculate_oop_cost', 'succeeded', '{}', 'fixture-tool-key')`,
    [crypto.randomUUID(), sessionId, messageResult.insertId]
  );

  await connection.query(
    `INSERT INTO shopify_cart_requests (id, user_id, session_id, idempotency_key_hash, request_hash,
      proposal_hash, shopify_config_fingerprint, selected_items_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'succeeded', NOW(6), NOW(6))`,
    [crypto.randomUUID(), TEST_USER_ID, sessionId, 'b'.repeat(64), 'c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64)]
  );

  return { sessionId };
}

async function runReset(args) {
  // reset 도구가 스크래치 DB 를 보도록 --db-name 을 명시한다.
  return resetMain([...args, '--db-name', SCRATCH_DB_NAME]);
}

async function expectResetFailure(label, args) {
  try {
    await runReset(args);
  } catch (error) {
    check(label, true, error.code);
    return error;
  }
  throw new Error(`검증 실패: ${label} — 중단되지 않고 실행되었습니다.`);
}

async function main() {
  assertScratchDbNameAllowed(SCRATCH_DB_NAME);
  if (process.env.DB_NAME === SCRATCH_DB_NAME) {
    throw new Error('.env DB_NAME 이 스크래치 DB 이름과 같습니다. 중단합니다.');
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('production 에서는 실행할 수 없습니다.');
  }

  console.log('🧪 fixture reset 도구 — 스크래치 DB 검증\n');
  console.log(`   대상 스크래치 DB: ${SCRATCH_DB_NAME}`);
  console.log(`   실 개발 DB(.env DB_NAME=${process.env.DB_NAME || '(미설정)'}) 는 건드리지 않습니다.\n`);

  const admin = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  });

  let connection;
  try {
    console.log('🔧 스크래치 DB 준비 (schema + seed + Agent migration)');
    await admin.query(`DROP DATABASE IF EXISTS \`${SCRATCH_DB_NAME}\``);
    await admin.query(
      `CREATE DATABASE \`${SCRATCH_DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await admin.query(`USE \`${SCRATCH_DB_NAME}\``);
    // seed_survey_questionnaire.sql 이 팀 정본 문진표(survey_questions/options)를 채운다.
    for (const file of ['schema.sql', 'seed_data.sql', 'seed_survey_data.sql', 'seed_survey_questionnaire.sql']) {
      await admin.query(fs.readFileSync(path.join(__dirname, file), 'utf8'));
    }
    for (const file of loadMigrationFiles()) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const violations = findSafetyViolations(sql);
      if (violations.length > 0) throw new Error(`${file} 안전성 위반: ${violations.join(', ')}`);
      await admin.query(sql);
    }
    await admin.end();
    console.log('   완료\n');

    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT || 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD || '',
      database: SCRATCH_DB_NAME,
    });

    // ===== 1) fixture 생성 =====
    console.log('🌱 테스트 fixture 생성');
    await seedFixture(connection);
    const seeded = await countAll(connection, TEST_USER_ID);
    check('설문 응답 3건 생성', seeded.user_survey_responses === 3);
    check('이미지 3건 / 분석 3건 생성', seeded.dental_images === 3 && seeded.image_analysis === 3);
    check('통합 분석 1건 생성', seeded.combined_analysis === 1);
    check('Agent 세션/대화/도구 실행 생성', seeded.agent_sessions === 1 && seeded.agent_chat_history === 1 && seeded.agent_tool_runs === 1);
    check('Shopify Cart 감사 기록 1건 생성', seeded.shopify_cart_requests === 1);
    console.log('');

    // ===== 2) 안전장치 =====
    console.log('🛡️  안전장치 검증');
    await expectResetFailure('대상 미지정 시 중단', []);
    await expectResetFailure('Seed 사용자(1) 지정 시 중단', ['--user-id', '1']);
    await expectResetFailure('존재하지 않는 사용자 ID 는 중단', ['--user-id', '999999']);
    await expectResetFailure('허용되지 않은 모드는 중단', ['--user-id', String(TEST_USER_ID), '--mode', 'nuke']);
    await expectResetFailure('짧은 username prefix 는 중단', ['--username-prefix', 'e']);

    const savedNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    await expectResetFailure('production 에서는 중단', ['--user-id', String(TEST_USER_ID)]);
    process.env.NODE_ENV = savedNodeEnv;

    const savedHost = process.env.DB_HOST;
    process.env.DB_HOST = 'db.production.invalid';
    await expectResetFailure('비로컬 DB_HOST 는 중단', ['--user-id', String(TEST_USER_ID)]);
    process.env.DB_HOST = savedHost;

    const afterGuards = await countAll(connection, TEST_USER_ID);
    check('안전장치 차단 후 DB 변경 0건', JSON.stringify(afterGuards) === JSON.stringify(seeded));
    console.log('');

    // ===== 3) dry-run =====
    console.log('🔎 dry-run 검증');
    const dryRun = await runReset(['--user-id', String(TEST_USER_ID)]);
    check('dry-run 플래그가 true', dryRun.dryRun === true);
    check('dry-run 은 삭제를 수행하지 않는다', dryRun.deleted.length === 0);
    check('dry-run 이 테이블별 예상 삭제 행 수를 계산한다', dryRun.total > 0);
    const afterDryRun = await countAll(connection, TEST_USER_ID);
    check('dry-run 후 DB 변경 0건', JSON.stringify(afterDryRun) === JSON.stringify(seeded));
    console.log('');

    // ===== 4) preserve-cart-audit =====
    console.log('🧾 preserve-cart-audit 모드 검증');
    const preserved = await runReset(['--user-id', String(TEST_USER_ID), '--mode', MODES.PRESERVE_CART_AUDIT, '--confirm']);
    check('실제 삭제가 수행됨', preserved.dryRun === false && preserved.deleted.length > 0);

    const afterPreserve = await countAll(connection, TEST_USER_ID);
    check('Shopify Cart 감사 기록 보존', afterPreserve.shopify_cart_requests === 1);
    check('감사 기록이 참조하는 Agent 세션 보존', afterPreserve.agent_sessions === 1);
    check('보존 세션의 대화/도구 기록도 보존', afterPreserve.agent_chat_history === 1 && afterPreserve.agent_tool_runs === 1);
    check('설문 응답 삭제', afterPreserve.user_survey_responses === 0);
    check('점수/이력 삭제', afterPreserve.user_health_scores === 0 && afterPreserve.score_history === 0);
    check('이미지/분석/통합분석 삭제', afterPreserve.dental_images === 0 && afterPreserve.image_analysis === 0 && afterPreserve.combined_analysis === 0);
    check('users 행은 유지', afterPreserve.users_total === seeded.users_total);
    check('설문 문항/선택지 미변경', afterPreserve.survey_questions_total === seeded.survey_questions_total
      && afterPreserve.survey_question_options_total === seeded.survey_question_options_total);

    const [fkOrphans] = await connection.query(
      `SELECT COUNT(*) n FROM shopify_cart_requests scr
        LEFT JOIN agent_sessions s ON s.id = scr.session_id
        WHERE s.id IS NULL`
    );
    check('FK 정합성 유지 (고아 감사 기록 0건)', Number(fkOrphans[0].n) === 0);
    console.log('');

    // ===== 5) full-delete =====
    console.log('🗑️  full-delete 모드 검증');
    const full = await runReset(['--user-id', String(TEST_USER_ID), '--mode', MODES.FULL_DELETE, '--confirm']);
    check('실제 삭제가 수행됨', full.dryRun === false);

    const afterFull = await countAll(connection, TEST_USER_ID);
    check('Shopify Cart 감사 기록 삭제', afterFull.shopify_cart_requests === 0);
    check('Agent 세션/대화/도구 기록 삭제', afterFull.agent_sessions === 0 && afterFull.agent_chat_history === 0 && afterFull.agent_tool_runs === 0);
    check('users 행은 여전히 유지', afterFull.users_total === seeded.users_total);
    check('설문 문항/선택지 여전히 미변경', afterFull.survey_questions_total === seeded.survey_questions_total
      && afterFull.survey_question_options_total === seeded.survey_question_options_total);

    const [seedUsers] = await connection.query('SELECT COUNT(*) n FROM users WHERE id IN (1,2,3)');
    check('Seed 사용자 1~3 보존', Number(seedUsers[0].n) >= 1);
    console.log('');

    // ===== 6) 재실행 안전성 =====
    console.log('♻️  재실행(idempotency) 검증');
    const rerun = await runReset(['--user-id', String(TEST_USER_ID), '--mode', MODES.FULL_DELETE, '--confirm']);
    check('이미 비어 있어도 오류 없이 0건 삭제', rerun.deleted.every((d) => d.affected === 0));
    console.log('');

    console.log(`🎉 스크래치 DB 검증 완료 — ${checks}개 항목 통과. 외부 API 호출 0회.`);
  } finally {
    if (connection) await connection.end();
    const cleanup = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT || 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD || '',
    });
    try {
      assertScratchDbNameAllowed(SCRATCH_DB_NAME);
      console.log(`\n🧹 스크래치 DB 정리: DROP DATABASE ${SCRATCH_DB_NAME}`);
      await cleanup.query(`DROP DATABASE IF EXISTS \`${SCRATCH_DB_NAME}\``);
      console.log('   완료.');
    } finally {
      await cleanup.end();
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('\n❌ 스크래치 DB 검증 실패:');
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { ALLOWED_SCRATCH_DB_NAMES, SCRATCH_DB_NAME, assertScratchDbNameAllowed };
