# CI 워크플로

`.github/workflows/` 에 4개 워크플로가 있다. **모두 Secret 없이 실행된다.**

현재 저장소에는 Repository / Environment secrets 가 하나도 없으므로, CI 는
Secret 을 요구하지 않는 검사만 수행하도록 설계했다.

## 워크플로 목록

| 파일 | 트리거 | 하는 일 |
| --- | --- | --- |
| `backend-ci.yml` | push(main) / PR / 수동 | 구문 검사 + 오프라인 테스트 + 스크래치 DB 검증 |
| `app-ci.yml` | push(main) / PR / 수동 | Jest + lint |
| `android-ci.yml` | push(main) / 수동 | Android debug build |
| `security-ci.yml` | push(main) / PR / 수동 | 의존성 audit + Secret 스캔 + compose 구조 검증 |

## backend-ci.yml

두 job 으로 나뉜다.

### `offline-tests`

DB 없이 도는 39개 `test:*` 스크립트를 그룹별로 실행한다.

- 인증: JWT / Refresh / Agent / Core
- Agent: session / message / chat history / tool / codebook
- Dental Pass: token / snapshot / service / controller / **공개 페이지** / URL 설정
- Shopify: 전부 mock (외부 호출 0회)
- 기타: migration 안전성, fixture reset, JSON 파서, 캐시 헤더

환경변수는 전부 **워크플로 파일에 적힌 테스트 전용 더미값**이다.

```yaml
JWT_SECRET: ci-only-test-secret-value-0123456789abcdef   # 실 Secret 아님
SHOPIFY_ENABLED: 'false'
RUN_SHOPIFY_INTEGRATION_TEST: 'false'
ALLOW_SHOPIFY_CART_MUTATION_TEST: 'false'
RUN_GEMINI_INTEGRATION_TEST: 'false'
RUN_CLOUDINARY_FIXTURE_DELETE: 'false'
ALLOW_EXTERNAL_FIXTURE_DELETE: 'false'
```

외부 API 플래그가 전부 `false` 이므로 Gemini / Shopify / Cloudinary 실호출이 없다.

### `scratch-db-tests`

MariaDB 11.4 service container 를 띄우고 스크래치 DB 검증 4종을 돌린다.

- 비밀번호는 **CI 전용 더미**(`ci-throwaway-password`). 운영 Secret 을 쓰지 않는다.
- DB 이름은 `bloomdent_ci_test` — 이름에 `test` 를 명시해 실 개발 DB 와 구분한다.
- 각 검증 스크립트는 **하드코딩된 스크래치 DB 이름**만 생성·검증·삭제하며
  `.env` 의 `DB_NAME` 을 참조하지 않는다.

## app-ci.yml

`npm ci` → `npx jest --ci` → lint.

lint 는 두 단계다.

1. **전체 baseline** (`continue-on-error: true`) — 기존 경고를 참고로 출력
2. **신규 error 0건 확인** — error 가 하나라도 있으면 실패

저장소에는 이전부터 있던 lint 경고가 있어 전부 실패로 처리하면 CI 가 항상 빨간불이
된다. 그래서 "새로 error 를 추가하지 않았는가"만 게이트로 삼는다.

## android-ci.yml

- JDK 17 + Android SDK + Node 22
- Gradle 캐시로 재빌드 시간을 줄인다
- `assembleDebug` 만 수행 (서명·릴리스·배포 없음)
- **`.env` placeholder 를 CI 에서 생성**한다.
  `react-native-config` 의 `dotenv.gradle` 이 빌드 시점에 `.env` 를 읽기 때문이다.
  실제 Token/URL 을 넣지 않고 `127.0.0.1` 과 빈 값만 쓴다. 이 파일은 러너에만 있고
  저장소에 커밋되지 않는다.
- Emulator 실행은 **기본 CI 에서 제외**했다(러너에서 매우 느리고 불안정).
- APK 는 약 150MB 라 **수동 실행(`workflow_dispatch`)일 때만** artifact 로 올리고
  보존 기간을 3일로 제한한다.
- 빌드 시간이 길어 PR 에서는 돌지 않고 `main` push 와 수동 실행에서만 동작한다.

## security-ci.yml

| job | 내용 |
| --- | --- |
| `audit` | backend 는 high 이상 취약점에서 실패, app 은 보고만(기존 RN 의존성 다수) |
| `secret-scan` | 추적되는 `.env` / 금지 파일 / 대형 파일 / Secret 패턴 |
| `compose-config` | `DB_PASSWORD` 없이 `docker compose config` 가 **실패해야** 통과 |

Secret 패턴 스캔은 **매치된 값을 출력하지 않고** 파일 경로와 패턴 이름만 알린다.
테스트 파일·문서·`.env.example`·워크플로 자신은 제외한다(더미값이 들어 있다).

`compose-config` job 은 이번 단계에서 제거한 평문 비밀번호가 되돌아오는 것을 막는다.
`${DB_PASSWORD:-<값>}` 형태의 fallback 이 생기면 값 없이도 config 가 통과하므로 실패한다.

## 사용 중인 Action

| Action | 버전 |
| --- | --- |
| `actions/checkout` | v4 |
| `actions/setup-node` | v4 |
| `actions/setup-java` | v4 |
| `actions/cache` | v4 |
| `actions/upload-artifact` | v4 |
| `android-actions/setup-android` | v3 |

전부 major 태그로 고정했다. **commit SHA pinning 은 아직 적용하지 않았다.**

- `actions/*` 는 GitHub 공식 조직이라 태그 이동 위험이 상대적으로 낮다.
- `android-actions/setup-android` 는 서드파티다. 공급망 보안을 더 강화하려면
  이 항목부터 SHA 로 고정하는 것을 권장한다.
- gitleaks 등 외부 Secret 스캔 action 은 **도입하지 않았다.** 대신 `git grep`
  기반 자체 스캔으로 외부 의존성 없이 처리한다.

## 로컬 검증

```bash
# YAML 구조 확인 (name/on/jobs 존재, 탭 문자 없음)
node -e "..."   # 이번 작업에서 4개 파일 모두 통과 확인

# CI 가 참조하는 npm script 가 실제로 존재하는지
#   → 39개 참조 전부 존재 확인
```

`act` 로 로컬 실행은 하지 않았다(Docker-in-Docker service container 와
Android SDK 설치가 로컬 재현에 부적합).

## 아직 확인되지 않은 것

**이 워크플로들은 아직 GitHub 에서 한 번도 실행된 적이 없다.**
main 에 push 된 뒤 첫 실행 결과를 확인해야 한다. 특히 다음이 실제 러너에서
검증되지 않았다.

- MariaDB service container 의 health check 타이밍
- `android-actions/setup-android@v3` 의 SDK 라이선스 자동 수락
- Gradle 캐시 키 적중률
- `npm audit --audit-level=high` 가 현재 의존성에서 통과하는지
