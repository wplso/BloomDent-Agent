# E2E fixture 정리 (개발 전용)

시연/E2E 검증용으로 쌓인 fixture 를 안전하게 지우는 도구다.
수동 `DELETE` 나 `TRUNCATE` 를 대체한다. **운영 DB 에서는 실행되지 않는다.**

도구는 두 개로 분리돼 있다.

| 도구 | 대상 | 기본 |
| --- | --- | --- |
| `scripts/reset-e2e-fixture.js` | 로컬 DB 행 | dry-run |
| `scripts/cleanup-cloudinary-fixture.js` | Cloudinary 원격 자산 | dry-run + 이중 opt-in |

DB reset 은 Cloudinary 를 호출하지 않고, Cloudinary 정리는 DB 를 변경하지 않는다.

## 1. DB fixture reset

### 사용법

```bash
# 1) 무엇이 지워질지 먼저 본다 (DB 변경 0건)
npm run dev:reset-e2e:check -- --user-id 4

# 2) 확인 후 실제 삭제
npm run dev:reset-e2e -- --user-id 4

# username 접두사로 지정 (3자 이상)
npm run dev:reset-e2e:check -- --username-prefix e2e_

# 감사 기록까지 전부 지우기
npm run dev:reset-e2e -- --user-id 4 --mode full-delete
```

### 옵션

| 옵션 | 기본 | 설명 |
| --- | --- | --- |
| `--user-id <n>` | | 대상 사용자 ID (반복 지정 가능) |
| `--username-prefix <s>` | | 대상 username 접두사. 최소 3자. `--user-id` 와 택일 |
| `--mode <m>` | `preserve-cart-audit` | `preserve-cart-audit` \| `full-delete` |
| `--expect-users <n>` | `1` | 매칭될 사용자 수. 다르면 중단 |
| `--confirm` | (없음) | 없으면 dry-run |
| `--db-name <s>` | `DB_NAME` | 스크래치 DB 검증용 |

### 모드 A — `preserve-cart-audit` (기본)

Shopify Cart 감사 기록과, 그것이 FK 로 참조하는 **최소한의 Agent 세션**을 보존한다.

- 보존: `shopify_cart_requests`, 해당 `agent_sessions` 행,
  그 세션의 `agent_chat_history` / `agent_tool_runs`
- 삭제: `user_survey_responses`, `user_health_scores`, `score_history`,
  `dental_images`, `image_analysis`, `combined_analysis`,
  `dental_passes`, 그 외 `agent_sessions` 및 그 자식

`shopify_cart_requests.session_id` 는 `agent_sessions` 에 `ON DELETE CASCADE` 로
묶여 있다. 세션을 지우면 감사 기록도 함께 사라지므로, 이 모드는 참조 중인 세션을
`NOT IN` 으로 제외한다.

### 모드 B — `full-delete`

`shopify_cart_requests` 를 포함해 테스트 fixture 를 전부 지운다.
FK 의존성상 감사 기록을 `agent_sessions` 보다 먼저 지운다.

> ⚠️ **삭제되는 것은 로컬 감사 행뿐이다.**
> Shopify 에 실제로 생성된 Cart / Checkout 객체는 그대로 남는다.
> 이 도구는 어떤 경우에도 외부 Shopify API 를 호출하지 않으며,
> Cart 삭제 / Checkout / Order / Payment 를 시도하지 않는다.

### 절대 삭제하지 않는 것

- **Seed 사용자 `id = 1, 2, 3`** — 대상으로 지정하면 `RESET_PROTECTED_USER` 로 중단
- **`users` 행 자체** — 어떤 모드에서도 지우지 않는다.
  (FK CASCADE 연쇄로 예상 못 한 데이터가 날아가는 것을 막기 위함)
- `survey_questions`, `survey_question_options`, `reservation_survey_questions`
- `dental_clinics`, `dentists`, `appointment_slots`

### 안전장치

| 검사 | 실패 코드 |
| --- | --- |
| `NODE_ENV=production` | `RESET_PRODUCTION_FORBIDDEN` |
| `DB_HOST` 가 `localhost`/`127.0.0.1`/`::1` 이 아님 | `RESET_DB_HOST_FORBIDDEN` |
| `DB_NAME` 이 allowlist(`bloomdent_db`,`bloomdent`)도 아니고 허용 접미사(`_scratch`,`_test`,`_verify`,`_e2e`)도 아님 | `RESET_DB_NAME_FORBIDDEN` |
| 대상 미지정 | `RESET_TARGET_REQUIRED` |
| `--user-id` 와 `--username-prefix` 동시 사용 | `RESET_TARGET_AMBIGUOUS` |
| prefix 3자 미만 | `RESET_PREFIX_TOO_SHORT` |
| 매칭 0명 | `RESET_NO_TARGET_USER` |
| 존재하지 않는 ID | `RESET_TARGET_NOT_FOUND` |
| Seed 사용자 포함 | `RESET_PROTECTED_USER` |
| 매칭 수 ≠ `--expect-users` | `RESET_UNEXPECTED_USER_COUNT` |
| 매칭 6명 이상 (하드 상한 5) | `RESET_TOO_MANY_USERS` |
| WHERE 없는 DELETE | `RESET_MISSING_WHERE` |
| TRUNCATE/DROP | `RESET_DESTRUCTIVE_STATEMENT` |
| 금지 테이블 | `RESET_FORBIDDEN_TABLE` |

추가로:

- dry-run 은 DB 를 **0건** 변경하며 테이블별 예상 삭제 행 수만 출력한다.
- 실제 삭제는 단일 트랜잭션이며, 중간 실패 시 전체 rollback 한다.
- 개인정보 값(username / email / phone / 이미지 URL / Cart ID / Checkout URL /
  session_id)은 출력하지 않는다. 사용자 ID 와 행 수만 보고한다.

## 2. Cloudinary fixture 정리

DB reset 과 **분리된 별도 도구**이며 명시적 opt-in 이 필요하다.

```bash
# dry-run (Cloudinary 호출 0회)
npm run dev:cleanup-cloudinary:check -- --user-id 4

# 실제 삭제 — 두 환경변수가 모두 true 여야 한다
RUN_CLOUDINARY_FIXTURE_DELETE=true \
ALLOW_EXTERNAL_FIXTURE_DELETE=true \
  npm run dev:cleanup-cloudinary -- --user-id 4
```

### 안전장치

- `RUN_CLOUDINARY_FIXTURE_DELETE=true` **그리고** `ALLOW_EXTERNAL_FIXTURE_DELETE=true`
- `NODE_ENV=production` 이면 플래그가 모두 켜져 있어도 거부
- `--confirm` 이 없으면 dry-run 이며 어댑터를 **단 한 번도** 호출하지 않는다
  (dry-run 경로에서는 Cloudinary SDK 를 `require` 조차 하지 않는다)
- URL 이 아니라 `dental_images.cloudinary_id`(public_id)만 사용한다.
  URL / 와일드카드(`*`,`?`,`%`) / `..` 가 섞이면 아무것도 지우지 않고 중단
- public_id **정확 매칭**만 허용 (prefix 일괄 삭제 없음)
- 예상 자산 수 상한 기본 50건 (`--max-assets` 로 조정)
- **한 건 실패 시 기본은 즉시 중단.** 나머지를 계속 지우려면
  `--continue-on-error` 를 명시해야 한다
- 삭제 대상 public_id 목록은 로그에 출력하지 않는다. 결과는 개수만 보고한다
  (`요청 / 삭제 / 실패 / 미시도`)

## 3. 검증

```bash
# 오프라인 단위 테스트 (DB/Cloudinary 호출 0회)
npm run test:reset-e2e-fixture

# 스크래치 DB 통합 검증 (실 개발 DB 미접촉)
npm run verify:fixture-reset-scratch-db
```

`verify:fixture-reset-scratch-db` 는 하드코딩된 스크래치 DB
`bloomdent_fixture_reset_verify` 만 생성·검증·삭제한다. `.env` 의 `DB_NAME` 은
어떤 단계에서도 참조하지 않으며, 접속 정보만 재사용한다.

검증 항목: schema+seed+migration 재현 → fixture 생성 → 안전장치 차단(대상 미지정 /
Seed 사용자 / 없는 ID / 잘못된 모드 / 짧은 prefix / production / 비로컬 host) →
dry-run 0건 → preserve-cart-audit → full-delete → FK 정합성 → 재실행 안전성.

## 4. 앱 로컬 상태 정리

DB / Cloudinary 와 별개로 앱 단말에도 상태가 남는다. reset 도구는 이를 건드리지
못하므로 필요하면 앱에서 직접 정리한다.

| 키 | 내용 | 정리 방법 |
| --- | --- | --- |
| `access_token`, `user_id` | JWT 세션 | 앱에서 로그아웃 |
| `@user_data`, `@survey_completed` | 사용자/설문 상태 | 앱에서 로그아웃 |
| `cart_attempt_v1` | Cart 복구용 최소 기록 (24h TTL) | 결제 페이지 열기 시 자동 정리, 또는 TTL 만료 |
| `@auth_token` | 레거시 키 | 앱 기동 시 자동 폐기 |

`cart_attempt_v1` 에는 checkout URL / cart id / 금액이 들어 있지 않다
(자세한 내용은 [CART_CHECKOUT_STATES.md](CART_CHECKOUT_STATES.md)).

에뮬레이터를 완전히 초기화하려면:

```bash
adb shell pm clear com.bloomdent
```
