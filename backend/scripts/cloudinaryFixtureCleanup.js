/**
 * scripts/cloudinaryFixtureCleanup.js
 * ----------------------------------------------------------------------------
 * Cloudinary fixture 자산 삭제 로직. DB reset 과 완전히 분리돼 있고, 실제 삭제는
 * 명시적 opt-in 이중 가드를 모두 통과해야만 시도한다.
 *
 * 이 모듈은 destroy 어댑터를 주입받는다(테스트는 mock 어댑터만 사용).
 * 여기서 직접 cloudinary SDK 를 require 하지 않으므로 import 만으로
 * 외부 호출이 발생할 여지가 없다.
 *
 * 안전 규칙:
 *   - RUN_CLOUDINARY_FIXTURE_DELETE=true 그리고 ALLOW_EXTERNAL_FIXTURE_DELETE=true
 *     둘 다여야 하고 NODE_ENV !== production 이어야 한다.
 *   - dry-run 이 기본. confirm 없이는 어댑터를 단 한 번도 호출하지 않는다.
 *   - URL 이 아니라 public_id 로만 동작한다(URL 이 들어오면 거부).
 *   - public_id 는 정확 매칭만 허용한다(와일드카드/prefix 삭제 금지).
 *   - 예상 자산 수 상한을 넘으면 중단한다.
 *   - 삭제 대상 public_id 전체 목록을 로그로 출력하지 않는다(개수만 보고).
 *   - 한 건 실패 시 나머지를 계속 지울지는 continueOnError 로 명시한다(기본 false).
 */

const DEFAULT_MAX_ASSETS = 50;

class CloudinaryCleanupError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CloudinaryCleanupError';
    this.code = code;
  }
}

/** public_id 로 볼 수 있는 형태인지. URL / 와일드카드 / 상위 경로 탈출은 거부한다. */
function isValidPublicId(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === '') return false;
  if (/^https?:\/\//i.test(trimmed)) return false; // URL 금지
  if (/[*?%]/.test(trimmed)) return false; // 와일드카드 금지
  if (trimmed.includes('..')) return false;
  if (trimmed.length > 255) return false;
  return /^[A-Za-z0-9_\-./]+$/.test(trimmed);
}

/** 외부 삭제가 허용된 환경인지 검사한다(이중 가드 + production 차단). */
function isExternalDeleteAllowed(env = process.env) {
  if (env.NODE_ENV === 'production') return false;
  return env.RUN_CLOUDINARY_FIXTURE_DELETE === 'true' && env.ALLOW_EXTERNAL_FIXTURE_DELETE === 'true';
}

/**
 * fixture Cloudinary 자산을 정리한다.
 *
 * @param {object} params
 * @param {string[]} params.publicIds       정확 매칭할 public_id 목록
 * @param {boolean}  [params.confirm]       true 여야 실제 destroy 를 호출한다
 * @param {number}   [params.maxAssets]     상한(기본 50)
 * @param {boolean}  [params.continueOnError] 한 건 실패 시 계속할지(기본 false)
 * @param {(publicId:string)=>Promise<{result:string}>} params.destroyAdapter
 * @param {object}   [params.env]
 * @returns {Promise<{dryRun:boolean, requested:number, deleted:number, failed:number, skipped:number}>}
 *          개수만 반환한다. public_id 값은 반환하지 않는다.
 */
async function cleanupCloudinaryFixture({
  publicIds,
  confirm = false,
  maxAssets = DEFAULT_MAX_ASSETS,
  continueOnError = false,
  destroyAdapter,
  env = process.env,
} = {}) {
  if (!Array.isArray(publicIds)) {
    throw new CloudinaryCleanupError('CLOUDINARY_INVALID_TARGET', 'public_id 목록이 필요합니다.');
  }

  const unique = [...new Set(publicIds)];
  if (unique.length === 0) {
    throw new CloudinaryCleanupError('CLOUDINARY_NO_TARGET', '삭제 대상 public_id 가 없습니다.');
  }

  const invalidCount = unique.filter((id) => !isValidPublicId(id)).length;
  if (invalidCount > 0) {
    // 잘못된 값 자체는 출력하지 않는다(URL/자산 경로 노출 방지).
    throw new CloudinaryCleanupError(
      'CLOUDINARY_INVALID_PUBLIC_ID',
      `public_id 형식이 아닌 항목이 ${invalidCount}건 있습니다(URL/와일드카드 금지).`
    );
  }

  if (unique.length > maxAssets) {
    throw new CloudinaryCleanupError(
      'CLOUDINARY_TOO_MANY_ASSETS',
      `삭제 대상이 상한(${maxAssets})을 초과했습니다: ${unique.length}건`
    );
  }

  if (!confirm) {
    return { dryRun: true, requested: unique.length, deleted: 0, failed: 0, skipped: unique.length };
  }

  if (!isExternalDeleteAllowed(env)) {
    throw new CloudinaryCleanupError(
      'CLOUDINARY_DELETE_NOT_ALLOWED',
      'RUN_CLOUDINARY_FIXTURE_DELETE=true 와 ALLOW_EXTERNAL_FIXTURE_DELETE=true 가 모두 필요하며 production 에서는 불가합니다.'
    );
  }

  if (typeof destroyAdapter !== 'function') {
    throw new CloudinaryCleanupError('CLOUDINARY_ADAPTER_REQUIRED', 'destroyAdapter 가 필요합니다.');
  }

  let deleted = 0;
  let failed = 0;
  let skipped = 0;

  for (let i = 0; i < unique.length; i += 1) {
    try {
      const response = await destroyAdapter(unique[i]);
      if (response && (response.result === 'ok' || response.result === 'not found')) {
        deleted += 1;
      } else {
        failed += 1;
        if (!continueOnError) {
          skipped = unique.length - (i + 1);
          break;
        }
      }
    } catch (error) {
      failed += 1;
      if (!continueOnError) {
        skipped = unique.length - (i + 1);
        break;
      }
    }
  }

  // 결과는 개수만 보고한다. public_id 값은 어디에도 남기지 않는다.
  return { dryRun: false, requested: unique.length, deleted, failed, skipped };
}

module.exports = {
  DEFAULT_MAX_ASSETS,
  CloudinaryCleanupError,
  isValidPublicId,
  isExternalDeleteAllowed,
  cleanupCloudinaryFixture,
};
