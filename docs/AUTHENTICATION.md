# 인증 (플랫폼 안정화 v1)

이번 단계에서 도입한 것은 **MVP access token(JWT)** 이다.
운영용 인증 완성이 아니며, 아래 "미구현" 절의 항목은 의도적으로 뺐다.

## 요약

| 항목 | 값 |
| --- | --- |
| 알고리즘 | HS256 (verify 시에도 `algorithms: ['HS256']` 고정) |
| Secret | `JWT_SECRET` (최소 32자) |
| 수명 | `JWT_ACCESS_TOKEN_TTL`, 기본 `30m` (Refresh 도입으로 1h → 30m 단축) |
| issuer | `JWT_ISSUER`, 기본 `bloomdent-agent` |
| audience | `JWT_AUDIENCE`, 기본 `bloomdent-app` |
| subject | 사용자 ID 문자열 |
| payload | `{ sub, type: "access" }` + 표준 클레임(`iss`/`aud`/`iat`/`exp`) |

### Refresh Token

| 항목 | 값 |
| --- | --- |
| 형식 | **JWT 아님.** 32바이트 랜덤 → base64url 43자 (opaque) |
| 저장 | DB 에 **SHA-256 hex 만**. 원문은 발급 응답에만 1회 나가고 서버에 남지 않음 |
| 수명 | `REFRESH_TOKEN_TTL_DAYS`, 기본 30일 |
| 회전 | refresh 할 때마다 새 토큰 발급, 기존 토큰은 `rotated` |
| 재사용 감지 | 이미 쓰인 토큰이 다시 오면 **family 전체 폐기** |
| 폐기 | 로그아웃 / 만료 / 재사용 감지 |

opaque 토큰을 택한 이유: JWT 로 만들면 만료 전 무효화를 위해 별도 블랙리스트가
또 필요해진다. DB 조회 기반이면 즉시 폐기가 자연스럽다.

### payload 에 절대 넣지 않는 것

비밀번호, 이메일, 전화번호, 이름, 설문 응답, 이미지 정보, 의료정보,
Shopify 정보, Gemini 정보. `auth/jwtService.test.js` 가 payload 키 집합을
정확히 고정해 회귀를 막는다.

## 발급 (로그인 / 회원가입)

- `POST /api/users/login`
- `POST /api/users/register`

성공 응답은 **기존 구조를 그대로 유지**하고 `data` 안에 세 필드만 추가한다.

```jsonc
{
  "success": true,
  "message": "로그인 성공",
  "data": {
    "user": { /* 기존 필드 그대로, password 없음 */ },
    "access_token": "<JWT>",
    "token_type": "Bearer",
    "expires_in": 3600
  }
}
```

규칙:

- 토큰 발급에 실패하면 **성공 응답을 보내지 않는다.**
  회원가입은 토큰 서명을 `commit` **앞에** 두어, 실패 시 사용자 생성까지 rollback 한다.
- 로그인 실패 응답은 기존과 동일하다(토큰 필드 없음).
- 존재하지 않는 사용자 ID 로 토큰을 만들지 않는다.
- `expires_in` 은 TTL 을 초로 파싱한 실제 값이다. 파싱할 수 없는 TTL 은
  `AUTH_CONFIGURATION_ERROR` 로 거부하며, 허위 숫자를 만들지 않는다.

## Refresh / 로그아웃 API

이 세 경로에는 **access token 인증을 붙이지 않는다.**
`/refresh` 는 access token 이 만료된 뒤에 호출되고, `/logout` 은 만료된 토큰으로도
세션을 끊을 수 있어야 하기 때문이다. 사용자 ID 는 body 에서 읽지 않고 refresh
token 으로 DB 에서 확인한다.

### `POST /api/users/refresh`

```jsonc
// 요청
{ "refresh_token": "..." }

// 응답 — access/refresh 를 **함께** 새로 발급하고 기존 refresh 는 즉시 폐기
{ "success": true, "data": {
    "access_token": "...", "refresh_token": "...",
    "token_type": "Bearer", "expires_in": 1800 } }
```

실패는 전부 `401` + `{ error_code, message: "다시 로그인해 주세요." }` 로 통일한다.
토큰 원문·사유 상세를 응답과 로그 어디에도 남기지 않는다.

### `POST /api/users/logout`

해당 refresh 세션만 폐기한다. 존재하지 않는 토큰이어도 `200` 을 반환한다
(세션 존재 여부를 알려주지 않는다).

### `POST /api/users/logout-all`

이 경로만 유효한 access token 을 요구한다. 사용자의 모든 세션을 폐기한다.

### 회전 / 재사용 감지

```
발급 ──► [A active] ──refresh──► [A rotated] ──► [B active]
                                      │
                                      └── A 를 다시 쓰면? → family 전체 revoked
```

- 회전은 **트랜잭션 + 조건부 UPDATE**(`WHERE status='active'`)로 원자적이다.
  동시에 두 요청이 같은 토큰으로 refresh 하면 한쪽만 성공하고 다른 쪽은 401 이다.
- 이미 `rotated`/`revoked` 인 토큰이 다시 오면 **탈취**로 간주한다. 어느 쪽이
  공격자인지 알 수 없으므로 `family_id` 로 묶인 체인 전체를 폐기한다.
  정상 사용자도 함께 로그아웃되지만, 탈취된 세션이 살아 있는 것보다 안전하다.
- **만료는 탈취 신호가 아니다.** family 를 끊지 않고 해당 세션만 정리한다.
- 다른 기기(다른 family)는 영향을 받지 않는다.

### access token 블랙리스트

**구현하지 않았다.** 로그아웃 후에도 남은 access token 은 최대 30분간 유효하다.
TTL 을 1h → 30m 로 줄여 노출 창을 좁혔다. 즉시 무효화가 필요해지면 그때 도입한다.

## DB 스키마 (`auth_refresh_sessions`, migration 005)

| 컬럼 | 용도 |
| --- | --- |
| `id` | 세션 식별자(UUID) |
| `user_id` | FK → `users`, ON DELETE CASCADE |
| `token_hash` | **SHA-256 hex 64자.** UNIQUE. 원문은 저장하지 않음 |
| `family_id` | 회전 체인 식별자. 최초 발급 시 `id` 와 동일 |
| `replaced_by_id` | 회전으로 대체한 다음 세션 |
| `status` | `active` / `rotated` / `revoked` |
| `device_label` | 짧은 기기 라벨(선택). **원문 IP/User-Agent 는 저장하지 않음** |
| `expires_at` / `last_used_at` / `revoked_at` | 수명 관리 |
| `created_at` / `updated_at` | 애플리케이션 Clock 이 bind |

개인정보 최소화를 위해 원문 IP·User-Agent 를 저장하지 않는다. `device_label` 은
제어문자를 제거하고 40자로 자른다.

## 앱 보안 저장소 (Keychain / Keystore)

`react-native-keychain@10` 을 도입했다.

선정 근거:

| 후보 | 판정 |
| --- | --- |
| **react-native-keychain 10.0.0** | ✅ 채택. `codegenConfig` 보유 → New Architecture(TurboModule) 지원. Expo 인프라 불필요. Android Keystore / iOS Keychain 사용 |
| react-native-encrypted-storage | ❌ 최종 배포 2022년. 사실상 미유지보수 |
| expo-secure-store | ❌ 활발히 유지되지만 bare RN 에 Expo 모듈 인프라를 끌어와야 함 |

저장 형태: **access/refresh 를 하나의 service 에 JSON 으로 함께** 저장한다.
두 service 로 나누면 쓰기가 2회로 쪼개져 "access 만 갱신되고 refresh 는 옛것"인
중간 상태가 생긴다. 회전은 두 토큰이 항상 짝이어야 하므로 한 번의 쓰기로 묶었다.

| 저장 위치 | 대상 |
| --- | --- |
| Keychain/Keystore | `access_token`, `refresh_token` |
| AsyncStorage | `user_id`, 채팅 Session 식별자, 설문 완료 여부, UI 설정 |

### AsyncStorage → Keychain 마이그레이션

`migrateLegacyTokens()` 가 앱 기동 시 1회 수행한다.

1. AsyncStorage 의 `access_token` 을 찾는다
2. 보안 저장소에 이미 토큰이 있으면 덮어쓰지 않고 원본만 정리한다
3. 없으면 보안 저장소로 옮긴다(구버전에는 refresh 가 없어 access 만 이전)
4. **이전에 성공한 뒤에만** AsyncStorage 원본을 지운다
5. 실패하면 원본을 남겨 다음 실행에서 재시도한다 — **중간에 토큰이 사라지지 않는다**
6. 토큰 값을 로그로 출력하지 않는다

## 앱 자동 refresh (single-flight)

Core API 와 Agent API 가 **같은 refresh 흐름**을 공유한다.

```
요청 → 401 → refreshAccessToken() → 새 토큰 저장 → 원 요청 1회 재시도
                    │
                    └─ 실패 → 세션 정리 → 로그인 요구
```

| 규칙 | 구현 |
| --- | --- |
| single-flight | 진행 중인 refresh Promise 를 공유. 동시 401 이 여러 개여도 refresh 는 1회 |
| 재시도 횟수 | `allowRefresh=false` 로 재귀하므로 **최대 1회** |
| 무한 루프 방지 | `/users/refresh`, `/users/logout` 은 자동 refresh 대상에서 제외 |
| refresh token 없음 | refresh 시도조차 하지 않고 즉시 로그아웃 |
| 실패 시 | 보안 저장소 + AsyncStorage 세션을 모두 정리 |
| Agent API | 같은 `refreshAccessToken()` 을 쓰며, 재시도 시 Idempotency-Key 를 유지해 중복 생성이 없다 |

## 적용 범위 — Core / Agent 공통 JWT

같은 access token 하나로 Core API 와 Agent API 를 모두 호출한다.
미들웨어만 계층별로 분리돼 있고 토큰·서명·검증 규칙은 완전히 동일하다.

| 계층 | 미들웨어 | 응답 envelope |
| --- | --- | --- |
| Agent (`/api/agent/*`) | `middleware/agentAuth.js` | `{ success, error_code, message }` |
| Core (그 외) | `middleware/coreAuth.js` | `{ success, error_code, message }` (기존 필드 보존 + `error_code` 추가) |

Core 미들웨어 3종:

| 이름 | 용도 |
| --- | --- |
| `authenticateAccessToken` | JWT 필수. 없으면 401 |
| `optionalAccessToken` | 토큰이 없으면 통과, **있는데 무효면 거부**(만료를 익명으로 오인시키지 않기 위함) |
| `requireSelfUser(param)` | path 의 사용자 ID 가 JWT 사용자와 다르면 **404**(403 아님) |

핸들러는 `req.params` / `req.body` 대신 `resolveAuthenticatedUserId(req)` 만 쓴다.

### Core endpoint 분류

**A — JWT 전환 완료 (21개)**

| 라우터 | endpoint |
| --- | --- |
| users | `GET /:id`, `GET /:id/appointments` |
| scores | `GET·POST·DELETE /user/:userId`, `GET /user/:userId/history`, `GET /user/:userId/chart` |
| survey | `POST /submit`, `POST /calculate`, `GET /responses/:userId` |
| survey-detail | `GET /history/:userId`, `GET /session/:sessionId`, `GET /detail/:surveySessionId` |
| images | `POST /upload`, `GET /user/:userId`, `GET /user/:userId/histories`, `GET /history/:historyId/analysis`, `DELETE /:id` |
| ai | `POST /survey-analysis`, `/combined-analysis`, `/recommendations`, `/image-analysis`, `GET /image-analysis/history/:historyId` |

`survey-detail/session`·`/detail`, `images/history/:historyId/analysis`,
`images DELETE /:id` 는 SQL `WHERE` 에도 `user_id` 를 함께 걸어 IDOR 을 막았다.

**B — 정책 결정 필요 (미전환)**

| endpoint | 사유 |
| --- | --- |
| `POST /api/images/analyze-result` | AI 서버(Flask)가 호출하는 machine-to-machine 경로. 사용자 JWT 가 없다. 서비스 토큰 설계 필요 |
| `GET /api/appointments/:id`, `PUT /:id/cancel` | 치과/관리자 접근 정책 미정 |
| `GET /api/appointments/patient/:phone` | 전화번호 기반 조회. 사용자 개념이 없음 |
| `POST /api/appointments` | 비로그인 예약 허용 여부 미정 |

**C — 공개 (JWT 강제 안 함)**

`users/login`, `users/register`, `users/check-username`,
`survey/start`, `survey/questions/:n`, `scores/leaderboard`, `scores/categories`,
`clinics/*`, `appointments/surveys/questions`, `ai/test`, `ai/today-tip`,
`api/hello`, `api/health`, `dental-pass/:shareToken`

> 로그인·회원가입에는 **절대** JWT 미들웨어를 붙이지 않는다. 토큰을 발급받는 경로다.

**D — 단계적 전환 (앱 호환 유지)**

앱은 아직 `user_id` 를 body/query 로 함께 보낸다. **서버는 이를 읽지 않는다.**
호환 필드 제거는 후속 정리 항목이다.

## 검증 (Agent API)

`/api/agent/*` 전체에 `middleware/agentAuth.js` 가 선적용된다.

판별 순서 — 이게 전부이며, 한 문자열이 두 경로로 애매하게 처리되지 않는다:

1. `Authorization: Bearer <token>` 이 없으면 → `401 AUTH_TOKEN_MISSING`
2. token 이 **JWT 형태**(base64url 3-세그먼트)이면 → JWT 로만 검증.
   실패해도 demo-token 으로 재시도하지 않는다.
3. JWT 형태가 아니면 → **비 production** + `AGENT_AUTH_MODE=demo-token` 일 때만
   demo-token 검증
4. production 에서는 demo-token 경로가 존재하지 않는다(항상 401). 또한
   production 기동 시 `AGENT_AUTH_MODE=demo-token` 이면 서버가 뜨지 않는다.

성공 시:

```js
req.authUser = { id }          // 신규 공통 규약
req.agentUser = req.authUser   // 기존 Agent 컨트롤러 호환 alias (같은 객체)
```

`body` / `query` / `path` / 커스텀 헤더의 `user_id` 는 **어떤 경우에도 읽지 않는다.**

### 오류 코드

| code | HTTP | 의미 |
| --- | --- | --- |
| `AUTH_TOKEN_MISSING` | 401 | Bearer 토큰 없음 |
| `AUTH_TOKEN_INVALID` | 401 | 서명/issuer/audience/sub/type 불일치, alg 불일치 |
| `AUTH_TOKEN_EXPIRED` | 401 | 만료 |
| `AUTH_CONFIGURATION_ERROR` | 500 | JWT_SECRET 누락/짧음, TTL 형식 오류 |

응답에는 원문 Token, decoded payload, stack, Secret, 라이브러리 내부 오류 원문을
담지 않는다. `error_code` / `message` / `success` 세 키만 나간다.

### 자원 존재 여부 은닉

타인 소유 history 접근은 `403` 이 아니라 `404 HISTORY_NOT_FOUND` 로 응답한다.
이 동작은 JWT 전환 이후에도 그대로 유지되며 `auth/authFlow.test.js` 가 고정한다.

## 앱 쪽 동작

### 저장

`app/src/utils/storage.js`

- 키: `access_token`, `user_id`
- `setAuthSession({ accessToken, userId })` 가 **단일 `multiSet`** 으로 함께 저장한다.
  둘 중 하나라도 값이 이상하면 아무것도 저장하지 않고, 저장 도중 실패하면 두 키를
  모두 지운다(부분 저장 금지).
- `user_id = 0` 같은 fallback 은 만들지 않는다.
- 토큰 값은 어떤 경우에도 `console` 로 출력하지 않는다.

### 로그인 / 회원가입

`authService.login()` / `authService.register()` 가 응답에서 토큰을 꺼내 저장하고,
**저장이 끝난 뒤에만** 성공을 반환한다. 저장에 실패하면
`{ success:false, error_code }` 를 반환하므로 화면이 로그인 상태로 전환되지 않는다.

### 로그아웃

`clearAuthData()` 가 `access_token`, `user_id`, `@auth_token`, `@user_data`,
`@survey_completed`, `@temp_signup_data` 를 모두 제거한다.

### 토큰 출처 단일화

모든 API client 는 `app/src/services/authToken.js` 한 곳에서만 토큰을 가져온다.
같은 요청에 서로 다른 토큰 출처가 섞이지 않게 하기 위함이다.

| 함수 | 사용처 | demo-token fallback |
| --- | --- | --- |
| `getCoreAccessToken()` | `api.js` (Core API) | ❌ 절대 없음 |
| `getAgentAccessToken()` | `agentService.js` (Agent API) | ⚠️ `__DEV__` + 스위치 ON 일 때만 |

### Core API 호출 (`app/src/services/api.js`)

- `buildAuthHeaders()` 가 Authorization 을 **한 곳에서만** 만든다.
  `apiRequest` 와 `uploadFormData` 가 같은 함수를 쓴다.
- 보호된 endpoint 인데 토큰이 없으면 **fetch 전에** `401 AUTH_TOKEN_MISSING` 으로 차단한다.
- 공개 endpoint(`isPublicEndpoint()`)는 토큰 없이도 요청을 보낸다.
- `401` 응답을 받으면 로컬 세션(`access_token`/`user_id`)을 정리한다.
  화면 이동은 호출한 화면이 `error_code` 를 보고 결정한다.
- 토큰 값은 URL / body / 로그 어디에도 넣지 않는다.

### Agent API 호출

`app/src/services/agentService.js` 의 토큰 선택 순서:

1. AsyncStorage 의 `access_token` (기본 경로 — Core 와 동일한 토큰)
2. `__DEV__` **그리고** `Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED === 'true'` 일 때만
   `Config.AGENT_DEMO_TOKEN`
3. 둘 다 없으면 **fetch 전에** `AUTH_TOKEN_MISSING` 으로 차단

Session 생성 / 상품 추천 / Shopify Cart / Dental Pass 발급·철회 모두 같은 정책을 쓴다.
release 빌드(`__DEV__ === false`)에서는 demo token 경로가 절대 동작하지 않는다.

### 레거시 토큰(`@auth_token`) 처리 — 폐기

`storage.setToken()` 은 앱 어디에서도 호출된 적이 없어 이 키에 유효한 값이
들어갈 수 없었다. 따라서 **마이그레이션하지 않고 폐기**한다.

- `setToken` / `getToken` / `removeToken` 는 삭제했다.
- 앱 기동 시 `purgeLegacyAuthToken()` 이 키를 발견하면 **제거만** 한다.
  값을 `access_token` 으로 옮기지 않고 로그로 남기지도 않는다.
- 이미 로그인한 사용자를 강제 로그아웃시키지 않는다.
- 두 키를 영구 병행하지 않는다 — "어느 토큰으로 요청했는지" 모르는 상태를 없앤다.
- 기동 시 `user` 와 `access_token` 중 한쪽만 있으면 반쪽 세션이므로 정리하고
  로그인 화면으로 보낸다.

## demo-token fallback 정책 정리

| 조건 | 결과 |
| --- | --- |
| production | 서버·앱 양쪽 모두 금지 |
| development + `AGENT_AUTH_MODE=demo-token` | 서버가 demo-token 수락 |
| development + `AGENT_AUTH_MODE=jwt` | demo-token 401 |
| 앱 release 빌드 | demo token 미사용 |
| 앱 `__DEV__` + 스위치 off | demo token 미사용 (요청 자체 차단) |

## 이번 범위에서 제외한 것 (미구현)

- 소셜 로그인, 비밀번호 재설정, 이메일 인증
- 로그아웃 토큰 블랙리스트 (서버는 만료 전 토큰을 무효화하지 못한다)
- 관리자 권한 / 역할 기반 접근 제어
- **B 그룹 endpoint** (appointments, AI 서버 콜백) — 위 분류표 참고

## 기술부채

1. **access token 블랙리스트 없음.** 로그아웃 후에도 남은 access token 이
   최대 30분간 유효하다. TTL 단축으로 노출 창을 좁혔지만 즉시 무효화는 안 된다.
2. **앱이 아직 `user_id` 를 함께 전송.** 서버는 읽지 않지만 불필요한 필드다.
   호환 확인 후 제거 예정.
3. **B 그룹 미전환.** `POST /images/analyze-result` 는 인증 없이 열려 있다.
   AI 서버 전용 서비스 토큰 설계가 필요하다.
4. **`GET /api/scores/leaderboard`** 는 다른 사용자 점수를 노출한다.
   공개 랭킹이 의도인지 확인 필요.
5. **iOS Keychain 미검증.** Android Keystore 는 에뮬레이터에서 확인했으나
   iOS 빌드·실행은 이번 단계 범위 밖이다.
6. **refresh 세션 정리 배치 없음.** 만료된 `auth_refresh_sessions` 행이 쌓인다.
   주기적 정리 작업이 필요하다.
