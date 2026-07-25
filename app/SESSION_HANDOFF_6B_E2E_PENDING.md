# SESSION HANDOFF — 6B (E2E PENDING)

> 로컬 전용 인수인계 문서. **git add/commit/push 금지.** 파일명은 `.git/info/exclude`에 등록되어 `git status`에 나타나지 않는다. 팀 `.gitignore`는 수정하지 않았다.
> **실제 secret(토큰/도메인/IP/Store domain/Variant GID/Checkout URL/DB 비밀번호/개인정보/설문·의료정보)은 이 문서에 절대 기록하지 않는다.** 아래는 변수명과 설정 여부만 기록한다.

## 1. 저장소 경로
`C:\Users\dream\OneDrive\바탕 화면\project\KGPT-app`

## 2. 현재 브랜치
`feat/agent-copilot-ui` (origin/develop에서 분기)

## 3. 최신 commit hash
`0196afb` — `feat(app): add agent product recommendation checkout flow`

## 4. origin 동기화 상태
local HEAD == `origin/feat/agent-copilot-ui` == `0196afb`. tracked working tree clean, staging 비어 있음, untracked 없음. `.serena/`·`.ua/`·이 인수인계 문서는 `.git/info/exclude`로 로컬 제외.

## 5. PR base / compare
- base: `develop`
- compare(head): `feat/agent-copilot-ui`
- master는 base로 사용하지 않음.

## 6. PR 생성 상태
- **PR #1 생성됨(open).** URL: `https://github.com/KGPT-USC-Hackerton/KGPT-app/pull/1`
- head sha `0196afb` == 최신 커밋. base `develop`. draft=false, merged=false.
- **merge 안 함 / auto-merge 비활성 / develop 직접 push 안 함 / 팀원 리뷰 대기.**
- (참고) 이번 세션의 연결된 GitHub 토큰은 PR 생성 write 권한이 없어, 사용자가 브라우저에서 직접 생성함.

## 7. 6B 구현 완료 요약
- Care 탭을 CareStack(native-stack)으로 승격: `CareMain` / `ProductRecommendation` / `CartReview`.
- Care 결과(CombinedResultView "🪥 맞춤 추천")에 **"맞춤 구강관리 상품 보기" CTA**.
- **CTA 진입 후에만 Agent Session 생성**(결과 생성만으로 자동 생성 안 함).
- 상품 추천 조회 → **전체 미선택 상태**에서 사용자가 직접 선택 → 하나 이상 선택 시 "장바구니 검토" 활성.
- CartReview: 선택 상품/수량 재확인 → **명시적 "Shopify 장바구니 만들기" 승인 버튼**.
- **동기 ref 가드로 빠른 이중 탭 방지**(POST 1회). **Cart 자동 재시도 없음.**
- `sessionCreateKey`/`cartCreateKey` 분리, 논리적 재시도 동안 동일 유지(렌더마다 재생성 금지).
- Cart 성공 후에만 `estimated_cart_total.amount`/`currency_code`/`is_estimated`/`pricing_disclaimer` 표시. **치료비와 합산 없음.**
- **checkout_url은 https + userinfo 없음 검증 후 Linking으로만 open, URL 문자열 UI 미표시.**
- `PRODUCT_PROPOSAL_STALE` → "추천 다시 보기"가 `refreshToken`으로 **추천 GET 재조회**(세션 재사용, 선택·proposal_hash 초기화). 재진입 CartReview는 새 인스턴스 → **새 cartCreateKey**.
- `SHOPIFY_CART_OUTCOME_UNKNOWN`/`SHOPIFY_NOT_CONFIGURED` 시 Checkout 버튼 미표시.
- **user_id를 Agent API에 전송하지 않음**(서버가 Bearer 토큰으로 사용자 결정). evidence/설문/의료정보/Variant GID/가격은 추천 UI에 미표시. 상품 이미지 미사용.

### 백엔드 계약(참조, 값 아님)
- `POST /api/agent/sessions` (Idempotency-Key; body `{history_id, survey_session_id?}`) → `{session_id, status}` / 202 `waiting_for_analysis`.
- `GET /api/agent/sessions/:id/product-recommendations` → `{proposal_hash, items[{product_key,display_name,quantity,reason_code,rationale}]}` (가격·이미지 없음).
- `POST /api/agent/sessions/:id/shopify-cart` (Idempotency-Key; body `{confirmed:true, proposal_hash, items:[{product_key,quantity}]}`) → `{checkout_url, estimated_cart_total{amount(string),currency_code,is_estimated}, pricing_disclaimer, warnings}`.

## 8. 생성 · 수정 파일
**생성(8):** `src/services/agentService.js` · `src/constants/reasonCodeLabels.js` · `src/utils/checkoutUrl.js` · `src/screens/care/ProductRecommendationScreen.js` · `src/screens/care/CartReviewScreen.js` · `__tests__/services/agentService.test.js` · `__tests__/care/ProductRecommendationScreen.test.js` · `__tests__/care/CartReviewScreen.test.js`
**수정(5):** `.env.example` · `package.json` · `package-lock.json` · `src/App.js` · `src/screens/CareScreen.js`
(commit `0196afb`: 13 files, +1664/-4)

## 9. 테스트 결과
- `npm test -- --runInBand` → **28/28 passed, 4 suites** (agentService 9 · ProductRecommendation 6 · CartReview 12 · App 1). 모두 **Mock 기반**.
- 신규·수정 파일 ESLint **error 0**.
- 실제 Agent API 0회 · 실제 Shopify Query/Mutation 0회 · 실제 Checkout open 0회 · 실제 Secret 사용 0회.

## 10. 패키지 매니저 — npm (확정)
- 팀 답변: **npm 사용.** 향후 KGPT-app은 npm 기준.
- `@testing-library/react-native@13.3.3` devDep 추가, `package-lock.json`만 갱신, **`yarn.lock` 미변경**.
- `--force`/`--legacy-peer-deps` 미사용.
- `react-native-chart-kit` **동일 버전(^6.12.0) 중복 키 1개 제거**(남은 버전 동일, lock의 chart-kit 버전 무변).
- 참고: 저장소에 `package-lock.json`·`yarn.lock` 공존. npm 기준이므로 yarn.lock은 후속 동기화 여부를 팀이 판단.

## 11. 환경 변수 미준비 상태
- 실제 `.env` 없음(생성/복사 안 함).
- `.env.example`에 **`AGENT_DEMO_TOKEN=` placeholder만** 추가. **`AGENT_DEMO_USER_ID` 미추가.**
- 코드가 참조하는 env 변수명: `API_BASE_URL`, `LIP_DETECTION_API_URL`, `AGENT_DEMO_TOKEN` (값은 미기록).
- react-native-config 특성상 `.env` 변경 후 **네이티브 재빌드** 필요.

## 12. 실제 E2E 미실행 상태
실제 E2E **미실행.** 이유: 앱용 실제 환경변수 미확보, 실제 `AGENT_DEMO_TOKEN` 미입력. 팀 환경 정보 수령 후 진행.

## 13. E2E 준비 값(수령 필요, 값은 여기 기록 금지)
**앱:** `API_BASE_URL`, `LIP_DETECTION_API_URL`, `AGENT_DEMO_TOKEN` 설정 가능 여부 · Android Emulator/실기기 여부 · `npm install`(or `npm ci`) 완료 · react-native-config 반영 rebuild.
**Agent 백엔드(§15):** `feat/agent-copilot` 최신 · 백엔드 실행 · Demo Token 일치 · 개발 DB Migration 001~004 적용 · 7개 Shopify Variant 설정 유지.
**Shopify:** 평상시 안전 플래그 false. 추천 조회까지면 Cart Mutation 활성 불필요.

## 14. E2E 실행 순서
1. 앱 실행 → 2. 로그인 → 3. 설문 완료 → 4. 구강 사진 분석 완료 → 5. Care 결과 → 6. "맞춤 구강관리 상품 보기" → 7. Agent Session 생성 → 8. 추천 조회 → 9. 상품 1개 이상 직접 선택 → 10. Cart 검토 → 11. **승인 전 Shopify Cart 요청 0회 확인** → 12. "Shopify 장바구니 만들기" → 13. Cart 생성 성공 → 14. 예상 금액·disclaimer 표시 → 15. checkout URL 문자열 미표시 → 16. "결제 진행" 버튼 표시 → 17. **실제 Checkout open은 별도 승인 범위.**
**확인 항목:** user_id 미전송 · history_id 전달 · survey_session_id 존재 여부 · Session ready · 추천 items 표시 · 추천 단계 가격 미표시 · 이중 탭 시 Cart 1개 · Cart POST 자동 재시도 없음 · 오류별 Checkout 제한 · 치료비/Shopify 금액 미합산.

## 15. Agent 백엔드 경로
`C:\Users\dream\OneDrive\바탕 화면\project\KGPT-USC-Hackerton-Agent\BloomDent-backend-main` (참조/실행 대상, **KGPT-app 저장소에서 수정 금지**).

## 16. Shopify 플래그 안전 규칙
- 평상시 안전 플래그 **false 유지.**
- 추천 조회까지만 테스트하면 Cart Mutation 활성 **불필요.**
- 실제 Cart 생성 E2E는 **명시적 승인 시에만** 해당 플래그 활성.
- 실제 Cart **1개만** 생성, Order 0 / Payment 0.
- 테스트 후 플래그 **false 복구.**

## 17. survey_session_id 위험
기존 `CareScreen.handleSurveySubmit`에서 `session_id`가 null일 수 있음. 백엔드는 optional 처리하나, 실제 E2E에서 **값 전달 여부와 추천 품질**을 확인해야 함(`SURVEY_SESSION_NOT_FOUND` 가능).

## 18. 기존 lint 오류(6B 무관)
프로젝트 전체 `npm run lint`는 **기존 baseline 3 errors**로 exit 1:
- `src/components/PhotoAnalysisComponent.js` (useCallback 누락 dep)
- `src/screens/AppointmentScreen.js` (중복 키 clinicMarker/clinicMarkerText × 2)
이번 6B 변경이 만든 새 lint error 없음. 별도 이슈로 처리.

### 추가 위험
- **API_BASE_URL 형식**: 기존 앱은 `/api` 포함 Base URL 전제, agentService는 `/agent/...`를 덧붙임 → 실제 E2E에서 중복 `/api` 또는 누락 확인.
- **Android 네트워크 주소**: Emulator면 `10.0.2.2`, 실기기면 개발 PC의 동일 네트워크 IP 필요.
- **RN 전체 앱 회귀**: 네이티브 모듈 때문에 Jest 전체 렌더 검증 제한 → 실제 Android/iOS에서 CareStack·기존 탭 회귀 확인.

## 19. Secret 미기록 확인
이 문서 및 커밋/PR/로그에 실제 토큰·API 도메인·내부 IP·Shopify Store domain·Variant GID·Checkout URL·DB 비밀번호·개인정보·설문/의료정보 **미기록**. 변수명·설정 여부만 기록.

## 20. 다음 Claude 세션의 첫 프롬프트
```
현재 KGPT-app의 6B 구현은 feat/agent-copilot-ui 브랜치,
commit 0196afb에서 완료됐고 origin에 push 및 develop 대상 PR까지
생성된 상태입니다.

이번 세션의 목표는 실제 E2E 준비 및 검증입니다.

먼저 SESSION_HANDOFF_6B_E2E_PENDING.md를 읽고,
현재 Git/PR 상태와 환경 변수 준비 상태를 확인하세요.

아직 실제 API나 Shopify Cart를 호출하지 마세요.

사용자가 팀원에게 받은 다음 정보를 제공할 때까지
읽기 전용 조사와 E2E 실행 계획만 작성하세요.

- API_BASE_URL
- LIP_DETECTION_API_URL
- AGENT_DEMO_TOKEN 설정 가능 여부
- Android Emulator 또는 실제 기기 여부
- PR merge 전 테스트인지 merge 후 테스트인지

실제 Secret 값은 출력하지 말고,
환경 변수명과 설정 여부만 보고하세요.

실제 Shopify Cart Mutation은 사용자의 별도 명시적 승인 전에는
실행하지 마세요.
```
