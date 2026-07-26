# BloomDent-Agent

구강 사진 분석과 설문을 바탕으로 상담·상품 추천·치과 공유를 제공하는 모바일 앱과
백엔드 통합 저장소.

## 구성

| 디렉터리 | 내용 | 런타임 |
| --- | --- | --- |
| `app/` | React Native 앱 (Android/iOS) | RN 0.82, Node 22 |
| `backend/` | Core + Agent API 서버 | Node 22, Express 4, MariaDB 11.4 |
| `decay_detection/` | 충치 분석 서버 | Python |
| `lip-detection/` | 입술/구강 검출 서버 | Python |

## 문서

| 문서 | 내용 |
| --- | --- |
| [ENVIRONMENT.md](docs/ENVIRONMENT.md) | 환경변수 전체 목록, 필수/선택, 개발·운영 차이 |
| [AUTHENTICATION.md](docs/AUTHENTICATION.md) | JWT access token, Refresh 회전, Keychain, Core/Agent 인증 범위 |
| [AGENT_CHAT.md](docs/AGENT_CHAT.md) | 채팅 데이터 흐름, 메시지 멱등성, Session 복구 |
| [DENTAL_PASS.md](docs/DENTAL_PASS.md) | Dental Pass 상태 머신, 공개 범위, 공개 웹페이지 |
| [CART_CHECKOUT_STATES.md](docs/CART_CHECKOUT_STATES.md) | Cart 상태 머신, outcome_unknown, Checkout 안전 UX |
| [DEVELOPMENT_RESET.md](docs/DEVELOPMENT_RESET.md) | E2E fixture 초기화, Cloudinary 정리 도구 |
| [SECURITY_ROTATION.md](docs/SECURITY_ROTATION.md) | Secret 회전 절차, Git history 대응 |
| [DEPLOYMENT_PUBLIC_DENTAL_PASS.md](docs/DEPLOYMENT_PUBLIC_DENTAL_PASS.md) | 공개 페이지 배포 옵션 비교와 준비 목록 |
| [IMAGE_CROP_PIPELINE.md](docs/IMAGE_CROP_PIPELINE.md) | 촬영→검출→좌표 정규화→크롭→업로드 흐름과 fallback |
| [CI.md](docs/CI.md) | GitHub Actions 워크플로 4종 |
| [PACKAGE_MANAGER_DECISION.md](docs/PACKAGE_MANAGER_DECISION.md) | npm/yarn 현황과 권장안 |

## 빠르게 시작하기

### 백엔드

```bash
cd backend
cp .env.example .env      # 실제 값을 채운다. 커밋하지 않는다.
npm ci
docker compose up -d      # 로컬 MariaDB (DB_PASSWORD 필수)
npm run setup-db
npm run migrate:agent     # 001~005
npm run seed:survey
npm run dev
```

### 앱

```bash
cd app
cp .env.example .env      # API_BASE_URL 등을 채운다
npm ci
npm run android           # 또는 npm run ios
```

> ⚠️ Windows 에서 **저장소 경로에 한글이 있으면 Android 빌드가 실패한다.**
> Android Gradle Plugin 이 비ASCII 경로를 차단한다. `C:\dev\BloomDent-Agent` 처럼
> ASCII 경로에 복사하거나 클론해서 빌드한다.

## 테스트

```bash
# 백엔드 — 39개 오프라인 테스트 (외부 API 호출 0회)
cd backend && npm run test:jwt-service   # 개별 실행
                                          # 전체 목록은 package.json 의 test:* 참고

# 스크래치 DB 검증 (실 개발 DB 미접촉)
npm run verify:migration-scratch-db
npm run verify:fixture-reset-scratch-db

# 앱
cd app && npx jest
```

## 외부 API 기본값

개발·CI 에서 실제 외부 호출이 나가지 않도록 다음 플래그는 **기본이 `false`** 다.

```
SHOPIFY_ENABLED=false
RUN_SHOPIFY_INTEGRATION_TEST=false
ALLOW_SHOPIFY_CART_MUTATION_TEST=false
RUN_GEMINI_INTEGRATION_TEST=(미설정)
RUN_CLOUDINARY_FIXTURE_DELETE=false
ALLOW_EXTERNAL_FIXTURE_DELETE=false
```

Gemini 는 `GEMINI_API_KEY` 가 있어야만 실제 호출되고, 통합 테스트는
`RUN_GEMINI_INTEGRATION_TEST=true` 일 때만 돈다.

## 패키지 매니저

**npm 만 쓴다.** 양쪽 `package.json` 에 `packageManager: "npm@11.16.0"` 이
명시돼 있고 `app/yarn.lock` 은 제거했다. 의존성 추가는 `npm install` 로만 한다.
판단 근거는 [PACKAGE_MANAGER_DECISION.md](docs/PACKAGE_MANAGER_DECISION.md) 참고.

## 알려진 남은 작업

- 추천 규칙 확장 및 의료 안전 검토
- 크롭 영역(padding 비율)의 임상 정확도 검증
- iOS 실기기 빌드·Keychain·크롭 검증
- Dental Pass 실제 HTTPS 배포
- AI 서버 콜백(`POST /api/images/analyze-result`) 서비스 인증
- appointments 접근 권한 정책
- `GET /api/scores/leaderboard` 공개 범위 결정
- access token 블랙리스트 필요성 판단
- 개발 DB 비밀번호 회전 ([SECURITY_ROTATION.md](docs/SECURITY_ROTATION.md))
