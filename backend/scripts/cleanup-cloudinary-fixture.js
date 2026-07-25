/**
 * scripts/cleanup-cloudinary-fixture.js
 * ----------------------------------------------------------------------------
 * Cloudinary fixture 자산 정리 CLI. DB reset(scripts/reset-e2e-fixture.js)과
 * 완전히 분리된 별도 도구이며, 실제 삭제는 명시적 opt-in 이중 가드를 모두
 * 통과해야만 시도한다. 기본은 dry-run.
 *
 * 사용법:
 *   node scripts/cleanup-cloudinary-fixture.js --user-id 4              # dry-run
 *   node scripts/cleanup-cloudinary-fixture.js --user-id 4 --history-id <id>
 *   RUN_CLOUDINARY_FIXTURE_DELETE=true ALLOW_EXTERNAL_FIXTURE_DELETE=true \
 *     node scripts/cleanup-cloudinary-fixture.js --user-id 4 --confirm  # 실제 삭제
 *
 * 안전 규칙(scripts/cloudinaryFixtureCleanup.js 와 동일):
 *   - RUN_CLOUDINARY_FIXTURE_DELETE=true + ALLOW_EXTERNAL_FIXTURE_DELETE=true
 *   - production 금지
 *   - dry-run 기본, --confirm 없이는 Cloudinary 를 단 한 번도 호출하지 않음
 *   - URL 이 아니라 dental_images.cloudinary_id(public_id)만 사용
 *   - public_id 정확 매칭, 예상 자산 수 상한
 *   - public_id 값은 로그에 출력하지 않고 개수만 보고
 *
 * 주의: 이 도구는 Cloudinary 자산만 지운다. DB 행은 건드리지 않는다.
 */

require('dotenv').config();
const mysql = require('mysql2/promise');

const {
  DEFAULT_MAX_ASSETS,
  CloudinaryCleanupError,
  isExternalDeleteAllowed,
  cleanupCloudinaryFixture,
} = require('./cloudinaryFixtureCleanup');

const {
  PROTECTED_USER_IDS,
  assertNotProduction,
  assertDbHostAllowed,
  assertDbNameAllowed,
  assertTargetUsers,
} = require('./resetE2eFixturePlan');

function parseArgs(argv) {
  const options = { userIds: [], historyId: null, confirm: false, maxAssets: DEFAULT_MAX_ASSETS, continueOnError: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--user-id') { options.userIds.push(Number(argv[i + 1])); i += 1; }
    else if (arg === '--history-id') { options.historyId = argv[i + 1]; i += 1; }
    else if (arg === '--max-assets') { options.maxAssets = Number(argv[i + 1]); i += 1; }
    else if (arg === '--confirm') { options.confirm = true; }
    else if (arg === '--continue-on-error') { options.continueOnError = true; }
  }
  return options;
}

/** Cloudinary SDK 어댑터. --confirm 이고 가드를 통과했을 때만 생성한다. */
function createDestroyAdapter() {
  // require 자체를 지연시켜, dry-run 경로에서는 SDK 를 로드조차 하지 않는다.
  const cloudinary = require('../config/cloudinary');
  const api = cloudinary.uploader ? cloudinary : cloudinary.cloudinary;
  if (!api || !api.uploader || typeof api.uploader.destroy !== 'function') {
    throw new CloudinaryCleanupError('CLOUDINARY_ADAPTER_REQUIRED', 'Cloudinary uploader 를 찾을 수 없습니다.');
  }
  return (publicId) => api.uploader.destroy(publicId, { invalidate: true });
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);

  console.log('🖼️  Cloudinary fixture 정리 도구');
  console.log(`   실행: ${options.confirm ? '실제 삭제(--confirm)' : 'dry-run (Cloudinary 호출 0회)'}\n`);

  assertNotProduction();
  if (options.userIds.length === 0) {
    throw new CloudinaryCleanupError('CLOUDINARY_TARGET_REQUIRED', '--user-id 를 반드시 지정하세요.');
  }
  assertDbHostAllowed(process.env.DB_HOST);
  assertDbNameAllowed(process.env.DB_NAME);
  assertTargetUsers(options.userIds, { expectedCount: options.userIds.length });

  console.log(`👤 대상 사용자: ${options.userIds.join(', ')} (보호 Seed: ${PROTECTED_USER_IDS.join(', ')})`);

  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
  });

  let publicIds;
  try {
    const placeholders = options.userIds.map(() => '?').join(', ');
    const params = [...options.userIds];
    let sql = `SELECT cloudinary_id FROM dental_images
                WHERE user_id IN (${placeholders})
                  AND cloudinary_id IS NOT NULL AND cloudinary_id <> ''`;
    if (options.historyId) {
      sql += ' AND history_id = ?';
      params.push(options.historyId);
    }
    const [rows] = await connection.query(sql, params);
    publicIds = rows.map((r) => String(r.cloudinary_id));
  } finally {
    await connection.end();
  }

  // 값이 아니라 개수만 출력한다.
  console.log(`🔎 삭제 후보 자산: ${publicIds.length}건 (public_id 값은 출력하지 않습니다.)`);

  if (publicIds.length === 0) {
    console.log('   대상이 없어 종료합니다.');
    return { dryRun: !options.confirm, requested: 0, deleted: 0, failed: 0, skipped: 0 };
  }

  if (options.confirm && !isExternalDeleteAllowed()) {
    throw new CloudinaryCleanupError(
      'CLOUDINARY_DELETE_NOT_ALLOWED',
      'RUN_CLOUDINARY_FIXTURE_DELETE=true 와 ALLOW_EXTERNAL_FIXTURE_DELETE=true 가 모두 필요합니다(production 불가).'
    );
  }

  const result = await cleanupCloudinaryFixture({
    publicIds,
    confirm: options.confirm,
    maxAssets: options.maxAssets,
    continueOnError: options.continueOnError,
    destroyAdapter: options.confirm ? createDestroyAdapter() : undefined,
  });

  console.log('\n📋 결과(개수만 보고):');
  console.log(`   요청 ${result.requested} / 삭제 ${result.deleted} / 실패 ${result.failed} / 미시도 ${result.skipped}`);
  if (result.dryRun) {
    console.log('\n🔎 dry-run 종료 — Cloudinary 호출 0회. 실제로 지우려면 두 opt-in 환경변수 + --confirm 이 필요합니다.');
  }
  console.log('   ※ DB 행은 이 도구가 건드리지 않습니다(scripts/reset-e2e-fixture.js 참고).');
  return result;
}

if (require.main === module) {
  main().catch((error) => {
    console.error('\n❌ Cloudinary fixture 정리 중단:');
    console.error(`   ${error.code ? `[${error.code}] ` : ''}${error.message}`);
    process.exit(1);
  });
}

module.exports = { main, parseArgs };
