-- ============================================================================
-- 005_create_auth_refresh_sessions.sql
-- ----------------------------------------------------------------------------
-- Refresh Token 세션 저장소.
--
-- 안전 원칙(database/run-migration.js 의 검사 대상):
--   * CREATE TABLE IF NOT EXISTS 만 사용한다. 여러 번 실행해도 안전하다.
--   * Core 테이블(users 등)을 ALTER/DROP/CREATE 하지 않는다.
--   * DELETE / TRUNCATE / DROP / SET FOREIGN_KEY_CHECKS 를 쓰지 않는다.
--
-- 설계:
--   * token_hash: Refresh Token 원문은 저장하지 않고 SHA-256 hex(64자)만 저장한다.
--     DB 가 유출돼도 원문 토큰을 복원할 수 없다.
--   * family_id: rotation 체인을 묶는 식별자. 재사용이 감지되면 이 family 전체를
--     한 번에 폐기한다(토큰 탈취 대응).
--   * replaced_by_id: rotation 으로 이 세션을 대체한 다음 세션. 재사용 감지의 근거.
--   * status: active / rotated / revoked. 만료는 expires_at 으로 판정한다.
--   * device_label: 사용자가 식별할 수 있는 짧은 라벨(예: "Android"). 선택 값이며
--     원문 User-Agent 나 원문 IP 는 저장하지 않는다(개인정보 최소화).
--
-- created_at/updated_at 은 애플리케이션 Clock 이 bind 한다(테스트 결정성).
-- ============================================================================

CREATE TABLE IF NOT EXISTS auth_refresh_sessions (
    id CHAR(36) PRIMARY KEY,
    user_id INT NOT NULL,

    -- SHA-256 hex. 원문 토큰은 어떤 컬럼에도 저장하지 않는다.
    token_hash CHAR(64) NOT NULL,

    -- rotation 체인 식별자. 최초 발급 시 id 와 같은 값으로 시작한다.
    family_id CHAR(36) NOT NULL,

    -- 이 세션을 대체한 다음 세션 id. rotation 되지 않았으면 NULL.
    replaced_by_id CHAR(36) NULL,

    status ENUM('active', 'rotated', 'revoked') NOT NULL DEFAULT 'active',

    -- 사용자에게 보여줄 짧은 기기 라벨. 원문 UA/IP 는 저장 금지.
    device_label VARCHAR(40) NULL,

    expires_at TIMESTAMP(6) NOT NULL,
    last_used_at TIMESTAMP(6) NULL,
    revoked_at TIMESTAMP(6) NULL,

    created_at TIMESTAMP(6) NOT NULL,
    updated_at TIMESTAMP(6) NOT NULL,

    FOREIGN KEY (user_id)
        REFERENCES users(id)
        ON DELETE CASCADE,

    -- 같은 해시가 두 번 저장될 수 없다. refresh 조회의 진입점이기도 하다.
    UNIQUE KEY uq_auth_refresh_token_hash (token_hash),

    -- family 전체 폐기를 한 번에 수행하기 위한 인덱스
    INDEX idx_auth_refresh_family (family_id, status),

    -- 사용자별 활성 세션 목록 조회(logout-all, 기기 목록)
    INDEX idx_auth_refresh_user (user_id, status, expires_at)
) ENGINE=InnoDB
  DEFAULT CHARSET=utf8mb4
  COLLATE=utf8mb4_unicode_ci
  COMMENT='Refresh Token 회전 세션(원문 미저장, 해시만)';
