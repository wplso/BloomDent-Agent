# 환경변수 가이드

BloomDent-Agent 저장소의 환경변수 정본 문서다.
실제 Secret 값은 이 문서에도, `.env.example` 에도 절대 넣지 않는다.

관련 문서: [AUTHENTICATION.md](AUTHENTICATION.md) ·
[SECURITY_ROTATION.md](SECURITY_ROTATION.md) ·
[DEVELOPMENT_RESET.md](DEVELOPMENT_RESET.md) ·
[DENTAL_PASS.md](DENTAL_PASS.md) ·
[CART_CHECKOUT_STATES.md](CART_CHECKOUT_STATES.md)

## 원칙

0. **설정 파일에 fallback 실제값을 넣지 않는다.** `docker-compose.yml` 의
   `${DB_PASSWORD:-실제값}` 같은 기본값은 그 값을 저장소에 커밋하는 것과 같다.
   비밀값은 `${VAR:?메시지}` 로 두어 값이 없으면 기동이 실패하게 한다.
   (실제 사고 사례와 회전 절차: [SECURITY_ROTATION.md](SECURITY_ROTATION.md))
1. **한 키는 한 번만 정의한다.** `.env` 안에서든 `.env.example` 안에서든 같은 키를
   두 번 쓰지 않는다. dotenv 는 먼저 나온 정의를 유지하지만, 중복 정의는 사람이
   잘못 읽는 원인이 되므로 금지한다.
2. **실제 `.env` 는 Git 추적 대상이 아니다.** 루트 `.gitignore` 가
   `**/.env`, `**/.env.*` 를 제외하고 `**/.env.example` 만 허용한다.
3. **앱(`app/.env`)에 들어가는 값은 앱 번들에 그대로 포함된다.** 서버 Secret,
   JWT_SECRET, Shopify Private Token 을 앱 쪽에 두지 않는다.
4. **사용자 식별 값은 앱에 두지 않는다.** `AGENT_DEMO_USER_ID` 는 백엔드 전용이다.

## 소유 주체별 분류 (backend/.env)

| 분류 | 키 | 필수 | Secret | 기본값 / 비고 |
| --- | --- | --- | --- | --- |
| 서버 일반 | `PORT` | 선택 | | 3000 |
| 서버 일반 | `NODE_ENV` | 선택 | | development |
| DB | `DB_HOST` | 필수 | | localhost |
| DB | `DB_PORT` | 선택 | | 3306 |
| DB | `DB_USER` | 필수 | | |
| DB | `DB_PASSWORD` | 필수 | ✅ | |
| DB | `DB_NAME` | 필수 | | bloomdent_db |
| Cloudinary | `CLOUDINARY_CLOUD_NAME` | 이미지 기능 필수 | | |
| Cloudinary | `CLOUDINARY_API_KEY` | 이미지 기능 필수 | ✅ | |
| Cloudinary | `CLOUDINARY_API_SECRET` | 이미지 기능 필수 | ✅ | |
| AI 서버 | `AI_SERVER_URL` | 선택 | | `http://localhost:5000` |
| JWT | `JWT_SECRET` | 필수 | ✅ | 최소 32자. production 누락 시 기동 실패 |
| JWT | `JWT_ACCESS_TOKEN_TTL` | 선택 | | `30m` (`3600`/`60s`/`30m`/`1h`/`7d`) |
| JWT | `REFRESH_TOKEN_TTL_DAYS` | 선택 | | `30` (1~365). Refresh Token 수명 |
| 공개 페이지 | `PUBLIC_APP_BASE_URL` | **production 필수** | | Dental Pass 공개 링크 origin. HTTPS 공인 호스트만 |
| JWT | `JWT_ISSUER` | 선택 | | `bloomdent-agent` |
| JWT | `JWT_AUDIENCE` | 선택 | | `bloomdent-app` |
| Agent 인증 | `AGENT_AUTH_MODE` | 선택 | | `jwt` (개발 한정 `demo-token`) |
| Agent 인증 | `AGENT_DEMO_TOKEN` | 개발 전용 | ✅ | demo-token 모드에서만 |
| Agent 인증 | `AGENT_DEMO_USER_ID` | 개발 전용 | | 양의 정수 |
| Gemini | `GEMINI_API_KEY` | Agent 대화 필수 | ✅ | |
| Gemini | `GEMINI_MODEL` | 선택 | | `gemini-2.5-flash` |
| Gemini | `GEMINI_TIMEOUT_MS` | 선택 | | 15000 (1000~30000 clamp) |
| Gemini | `GEMINI_MAX_TOOL_CALLS` | 선택 | | 3 (최대 3 clamp) |
| Shopify | `SHOPIFY_ENABLED` | 선택 | | **false** (안전 플래그) |
| Shopify | `SHOPIFY_STORE_DOMAIN` | Cart 기능 필수 | | hostname 만 |
| Shopify | `SHOPIFY_STOREFRONT_PRIVATE_TOKEN` | Cart 기능 필수 | ✅ | 서버 전용 |
| Shopify | `SHOPIFY_STOREFRONT_API_VERSION` | 선택 | | `YYYY-MM` |
| Shopify | `SHOPIFY_TIMEOUT_MS` | 선택 | | 10000 |
| Shopify | `SHOPIFY_MAX_QUERY_RETRIES` | 선택 | | 2 (Mutation 은 재시도 0) |
| Shopify | `SHOPIFY_PENDING_LEASE_MS` | 선택 | | 60000 |
| Shopify | `SHOPIFY_LEASE_SAFETY_MARGIN_MS` | 선택 | | 5000 |
| Shopify | `SHOPIFY_VARIANT_GID_*` (7종) | Cart 기능 필수 | ✅ | 없으면 해당 상품만 담기 불가 |
| 테스트 전용 | `RUN_SHOPIFY_INTEGRATION_TEST` | 선택 | | **false** (안전 플래그) |
| 테스트 전용 | `ALLOW_SHOPIFY_CART_MUTATION_TEST` | 선택 | | **false** (안전 플래그) |
| 테스트 전용 | `SHOPIFY_TEST_STORE_DOMAIN` | 선택 | | |
| 테스트 전용 | `RUN_GEMINI_INTEGRATION_TEST` | 선택 | | 미설정이면 통합 테스트 skip |
| fixture 정리 | `RUN_CLOUDINARY_FIXTURE_DELETE` | 선택 | | **false** (외부 삭제 opt-in) |
| fixture 정리 | `ALLOW_EXTERNAL_FIXTURE_DELETE` | 선택 | | **false** (외부 삭제 opt-in) |

## 안전 플래그

평상시 정본은 **반드시 `false`** 다. 켜는 순간 외부 부작용이 생긴다.

```
SHOPIFY_ENABLED=false
RUN_SHOPIFY_INTEGRATION_TEST=false
ALLOW_SHOPIFY_CART_MUTATION_TEST=false
RUN_CLOUDINARY_FIXTURE_DELETE=false
ALLOW_EXTERNAL_FIXTURE_DELETE=false
```

이 값들은 `"true"` / `"false"` 문자열만 허용한다. `1` / `yes` / 빈 문자열은
`SHOPIFY_INVALID_CONFIGURATION` 등으로 거부되거나 안전하게 false 로 취급된다.

## 앱 (app/.env)

| 키 | 필수 | 비고 |
| --- | --- | --- |
| `API_BASE_URL` | 필수 | Android 에뮬레이터에서 로컬 백엔드는 `http://10.0.2.2:3000/api` |
| `LIP_DETECTION_API_URL` | 필수 | |
| `AGENT_DEMO_TOKEN_FALLBACK_ENABLED` | 개발 전용 | 기본 `false`. `"true"` + `__DEV__` 일 때만 동작 |
| `AGENT_DEMO_TOKEN` | 개발 전용 | 위 스위치가 켜졌을 때만 사용. 기본은 비움 |
| `DENTAL_PASS_PUBLIC_BASE_URL` | 선택 | 백엔드가 `share_url` 을 내려주면 그 값이 우선한다. 하위 호환용 fallback. Dental Pass 공개 링크 origin. 공인 HTTPS 여야 앱이 공유를 허용한다. 비우면 `API_BASE_URL` 에서 유도하며 개발 로컬 주소는 공유가 차단된다 (docs/DENTAL_PASS.md) |

JWT access token 은 환경변수가 아니라 **로그인/회원가입 시점에 런타임으로 발급**되어
AsyncStorage 에 저장된다. 따라서 앱 `.env` 에 access token 을 넣는 변수는 없다.
`AGENT_DEMO_USER_ID` 도 앱에 두지 않는다.

## 개발 / 운영 차이

| 항목 | development | production |
| --- | --- | --- |
| `JWT_SECRET` 누락 | 경고 후 기동, 인증 요청은 500 | **기동 실패** |
| `JWT_SECRET` 32자 미만 | 경고 후 기동, 인증 요청은 500 | **기동 실패** |
| `PUBLIC_APP_BASE_URL` 누락 | 앱이 공유를 차단하고 안내만 | **기동 실패** |
| `PUBLIC_APP_BASE_URL` 이 HTTP/로컬 | 허용(개발용) | **기동 실패** |
| `AGENT_AUTH_MODE=demo-token` | 허용(fallback 동작) | **기동 실패** |
| demo-token 으로 Agent API 호출 | 조건부 허용 | 항상 401 |
| fixture reset 도구 | 허용 | 실행 거부 |
| Cloudinary fixture 삭제 | 이중 opt-in 시 허용 | 항상 거부 |

## 새 변수를 추가할 때

1. `backend/.env.example` 또는 `app/.env.example` 에 **placeholder 로만** 추가한다.
2. 이 문서의 표에 필수/선택·Secret 여부·기본값을 기록한다.
3. 안전 플래그 성격이면 기본값을 `false` 로 둔다.
4. 실제 값은 로컬 `.env` 에만 넣고 커밋하지 않는다.
