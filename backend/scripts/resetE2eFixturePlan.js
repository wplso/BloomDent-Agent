/**
 * scripts/resetE2eFixturePlan.js
 * ----------------------------------------------------------------------------
 * E2E fixture reset 의 "무엇을 지울지"만 결정하는 순수 로직.
 * DB / 네트워크 / 파일시스템을 전혀 건드리지 않으므로 오프라인 테스트가 가능하다.
 * 실제 실행은 scripts/reset-e2e-fixture.js 가 담당한다.
 *
 * 설계 원칙:
 *   - 모든 DELETE 는 반드시 WHERE 를 가진다. TRUNCATE/DROP/전체 DELETE 는 만들지 않는다.
 *   - Seed 사용자(1~3)와 설문 문항/선택지는 어떤 모드에서도 삭제 대상이 아니다.
 *   - users 행 자체는 어떤 모드에서도 삭제하지 않는다(FK CASCADE 연쇄 방지).
 *   - 삭제 순서는 FK 의존성 역순으로 고정한다.
 */

// 절대 삭제하지 않는 Seed 사용자 ID
const PROTECTED_USER_IDS = [1, 2, 3];

// 어떤 모드에서도 이 스크립트가 건드리지 않는 테이블
const NEVER_TOUCHED_TABLES = [
  'users',
  'survey_questions',
  'survey_question_options',
  'reservation_survey_questions',
  'dental_clinics',
  'dentists',
  'appointment_slots',
];

const MODES = { PRESERVE_CART_AUDIT: 'preserve-cart-audit', FULL_DELETE: 'full-delete' };

// 로컬 개발 DB 로만 허용하는 호스트
const ALLOWED_DB_HOSTS = ['localhost', '127.0.0.1', '::1'];

// 정확 일치 allowlist + 접미사 규칙. 둘 중 하나를 만족해야 한다.
const ALLOWED_DB_NAMES = ['bloomdent_db', 'bloomdent'];
const ALLOWED_DB_NAME_SUFFIXES = ['_scratch', '_test', '_verify', '_e2e'];

// 한 번의 실행이 다룰 수 있는 대상 사용자 수의 하드 상한
const HARD_MAX_TARGET_USERS = 5;

class ResetSafetyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ResetSafetyError';
    this.code = code;
  }
}

function assertNotProduction(env = process.env) {
  if (env.NODE_ENV === 'production') {
    throw new ResetSafetyError('RESET_PRODUCTION_FORBIDDEN', 'production 환경에서는 실행할 수 없습니다.');
  }
}

function assertDbHostAllowed(host) {
  if (!ALLOWED_DB_HOSTS.includes(String(host))) {
    throw new ResetSafetyError(
      'RESET_DB_HOST_FORBIDDEN',
      `허용되지 않은 DB_HOST 입니다. 허용: [${ALLOWED_DB_HOSTS.join(', ')}]`
    );
  }
}

function assertDbNameAllowed(name) {
  const dbName = String(name || '');
  const exact = ALLOWED_DB_NAMES.includes(dbName);
  const bySuffix = ALLOWED_DB_NAME_SUFFIXES.some((suffix) => dbName.endsWith(suffix));
  if (!exact && !bySuffix) {
    throw new ResetSafetyError(
      'RESET_DB_NAME_FORBIDDEN',
      `허용되지 않은 DB_NAME 입니다. allowlist [${ALLOWED_DB_NAMES.join(', ')}] 또는 ` +
        `접미사 [${ALLOWED_DB_NAME_SUFFIXES.join(', ')}] 중 하나여야 합니다.`
    );
  }
}

/**
 * 실제로 매칭된 사용자 목록을 검증한다.
 *  - 비어 있으면 중단(잘못된 대상 ID)
 *  - Seed 사용자(1~3)가 포함되면 중단
 *  - 예상 개수(expectedCount)와 다르면 중단
 *  - 하드 상한을 넘으면 중단
 */
function assertTargetUsers(userIds, { expectedCount = 1 } = {}) {
  if (!Array.isArray(userIds) || userIds.length === 0) {
    throw new ResetSafetyError('RESET_NO_TARGET_USER', '대상 사용자를 찾지 못했습니다. 삭제를 진행하지 않습니다.');
  }

  const invalid = userIds.filter((id) => !Number.isSafeInteger(Number(id)) || Number(id) <= 0);
  if (invalid.length > 0) {
    throw new ResetSafetyError('RESET_INVALID_TARGET_USER', '대상 사용자 ID 가 양의 정수가 아닙니다.');
  }

  const protectedHit = userIds.map(Number).filter((id) => PROTECTED_USER_IDS.includes(id));
  if (protectedHit.length > 0) {
    throw new ResetSafetyError(
      'RESET_PROTECTED_USER',
      `Seed 사용자(${PROTECTED_USER_IDS.join(', ')})는 삭제 대상이 될 수 없습니다: [${protectedHit.join(', ')}]`
    );
  }

  if (userIds.length > HARD_MAX_TARGET_USERS) {
    throw new ResetSafetyError(
      'RESET_TOO_MANY_USERS',
      `대상 사용자가 하드 상한(${HARD_MAX_TARGET_USERS})을 초과했습니다: ${userIds.length}명`
    );
  }

  if (Number.isFinite(expectedCount) && userIds.length !== expectedCount) {
    throw new ResetSafetyError(
      'RESET_UNEXPECTED_USER_COUNT',
      `대상 사용자 수가 예상(${expectedCount})과 다릅니다: ${userIds.length}명. --expect-users 로 명시하거나 대상을 좁히세요.`
    );
  }

  return userIds.map(Number);
}

function assertModeAllowed(mode) {
  if (mode !== MODES.PRESERVE_CART_AUDIT && mode !== MODES.FULL_DELETE) {
    throw new ResetSafetyError(
      'RESET_INVALID_MODE',
      `허용되지 않은 모드입니다: ${mode}. [${MODES.PRESERVE_CART_AUDIT}, ${MODES.FULL_DELETE}]`
    );
  }
  return mode;
}

/**
 * 삭제 단계 목록을 만든다. FK 의존성 역순으로 정렬돼 있으며 모든 단계에 WHERE 가 있다.
 *
 * @param {object} params
 * @param {number[]} params.userIds        대상 사용자 ID (검증 완료된 값)
 * @param {string}   params.mode           preserve-cart-audit | full-delete
 * @param {string[]} params.preservedSessionIds
 *        preserve-cart-audit 모드에서 shopify_cart_requests 가 참조 중이라
 *        살려 두어야 하는 agent_sessions.id 목록
 * @returns {{table:string, label:string, sql:string, countSql:string, params:any[]}[]}
 */
function buildDeletionPlan({ userIds, mode, preservedSessionIds = [] }) {
  assertModeAllowed(mode);
  if (!Array.isArray(userIds) || userIds.length === 0) {
    throw new ResetSafetyError('RESET_NO_TARGET_USER', '대상 사용자가 없습니다.');
  }

  const userPlaceholders = userIds.map(() => '?').join(', ');
  const preserve = mode === MODES.PRESERVE_CART_AUDIT;
  const keepSessions = preserve ? preservedSessionIds.filter((id) => typeof id === 'string' && id.length > 0) : [];
  const keepPlaceholders = keepSessions.map(() => '?').join(', ');

  // 살려 둘 session 을 제외하는 조건 조각
  const sessionScope = keepSessions.length > 0
    ? `user_id IN (${userPlaceholders}) AND id NOT IN (${keepPlaceholders})`
    : `user_id IN (${userPlaceholders})`;
  const sessionScopeParams = keepSessions.length > 0 ? [...userIds, ...keepSessions] : [...userIds];

  // session 을 참조하는 자식 테이블용 조건(살려 둘 session 의 자식도 함께 보존)
  const childSessionScope = keepSessions.length > 0
    ? `session_id IN (SELECT id FROM agent_sessions WHERE user_id IN (${userPlaceholders}) AND id NOT IN (${keepPlaceholders}))`
    : `session_id IN (SELECT id FROM agent_sessions WHERE user_id IN (${userPlaceholders}))`;
  const childSessionScopeParams = sessionScopeParams;

  const steps = [];
  const step = (table, label, where, params) => {
    steps.push({
      table,
      label,
      sql: `DELETE FROM ${table} WHERE ${where}`,
      countSql: `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`,
      params,
    });
  };

  // 1) Agent 계층 (FK 자식 → 부모 순서)
  step('agent_tool_runs', 'Agent 도구 실행 기록', childSessionScope, [...childSessionScopeParams]);
  step('agent_chat_history', 'Agent 대화 기록', childSessionScope, [...childSessionScopeParams]);
  step('dental_passes', 'Dental Pass', `user_id IN (${userPlaceholders})`, [...userIds]);

  // 2) Shopify Cart 감사 기록 (full-delete 모드에서만)
  if (!preserve) {
    step(
      'shopify_cart_requests',
      'Shopify Cart 감사 기록(로컬 행만 — 외부 Cart 객체는 삭제하지 않음)',
      `user_id IN (${userPlaceholders})`,
      [...userIds]
    );
  }

  // 3) Agent 세션 (보존 대상 제외)
  step('agent_sessions', 'Agent 세션', sessionScope, [...sessionScopeParams]);

  // 4) Core 분석/이미지/점수/설문 응답
  step('combined_analysis', '설문+사진 통합 분석', `user_id IN (${userPlaceholders})`, [...userIds]);
  step('image_analysis', '이미지 분석 결과', `user_id IN (${userPlaceholders})`, [...userIds]);
  step('dental_images', '구강 사진', `user_id IN (${userPlaceholders})`, [...userIds]);
  step('score_history', '점수 이력', `user_id IN (${userPlaceholders})`, [...userIds]);
  step('user_health_scores', '건강 점수', `user_id IN (${userPlaceholders})`, [...userIds]);
  step('user_survey_responses', '설문 응답', `user_id IN (${userPlaceholders})`, [...userIds]);

  return steps;
}

/** 계획 전체가 안전 규칙을 지키는지 재검증한다(실행 직전 마지막 관문). */
function assertPlanIsSafe(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new ResetSafetyError('RESET_EMPTY_PLAN', '삭제 계획이 비어 있습니다.');
  }
  for (const s of steps) {
    if (NEVER_TOUCHED_TABLES.includes(s.table)) {
      throw new ResetSafetyError('RESET_FORBIDDEN_TABLE', `이 스크립트가 건드릴 수 없는 테이블입니다: ${s.table}`);
    }
    if (!/\bWHERE\b/i.test(s.sql)) {
      throw new ResetSafetyError('RESET_MISSING_WHERE', `WHERE 없는 DELETE 는 허용되지 않습니다: ${s.table}`);
    }
    if (/\bTRUNCATE\b|\bDROP\b/i.test(s.sql)) {
      throw new ResetSafetyError('RESET_DESTRUCTIVE_STATEMENT', `TRUNCATE/DROP 은 허용되지 않습니다: ${s.table}`);
    }
    if (!/^DELETE FROM /.test(s.sql)) {
      throw new ResetSafetyError('RESET_UNEXPECTED_STATEMENT', `DELETE 이외의 구문이 계획에 있습니다: ${s.table}`);
    }
    if (!Array.isArray(s.params) || s.params.length === 0) {
      throw new ResetSafetyError('RESET_UNBOUND_PLAN', `bind 파라미터가 없는 계획입니다: ${s.table}`);
    }
  }
  return true;
}

module.exports = {
  MODES,
  PROTECTED_USER_IDS,
  NEVER_TOUCHED_TABLES,
  ALLOWED_DB_HOSTS,
  ALLOWED_DB_NAMES,
  ALLOWED_DB_NAME_SUFFIXES,
  HARD_MAX_TARGET_USERS,
  ResetSafetyError,
  assertNotProduction,
  assertDbHostAllowed,
  assertDbNameAllowed,
  assertTargetUsers,
  assertModeAllowed,
  buildDeletionPlan,
  assertPlanIsSafe,
};
