# 패키지 매니저 결정 — npm

**결정: npm 이 정본이다.** `app/yarn.lock` 을 제거하고 양쪽 `package.json` 에
`packageManager: "npm@11.16.0"` 을 명시했다.

이 문서는 그 판단 근거와 실행한 조치를 남긴다.

## 결정 이후 상태

| 항목 | backend | app |
| --- | --- | --- |
| `package-lock.json` | 추적 | 추적 |
| `yarn.lock` | 없음 | **제거함** |
| `packageManager` 필드 | `npm@11.16.0` | `npm@11.16.0` |
| CI 설치 명령 | `npm ci` | `npm ci` |

## 근거

### npm 을 가리키는 근거

1. **backend 는 명확히 npm 이다.** `.github/workflows/deploy.yml`, `test.yml`,
   `deploy.sh`, `DEPLOYMENT.md`, `README.md` 가 전부 `npm install` 을 쓰고
   backend 에는 `yarn.lock` 이 아예 없다. 저장소 차원의 관행이 npm 이다.
2. **`package-lock.json` 만 최신이다.** `app/package.json` 의 dependencies 와
   `package-lock.json` 은 불일치 0건이다. 반면 `yarn.lock` 에는 최근 추가한
   `react-native-keychain` 이 **없다** — 이미 stale 하다.
3. **`npm ci` 가 실제로 동작한다.** 격리 복사본과 ASCII 경로 빌드 환경에서
   `npm ci` 로 설치 후 Android debug build 와 에뮬레이터 실행까지 성공했다.
4. **이번 단계에서 추가한 CI 도 npm 기준으로 작성했다.**

### yarn 을 가리키는 근거

1. `app/README.md` 에 `yarn start` / `yarn android` / `yarn ios` 가 있다.
   다만 이는 **React Native 템플릿 기본 README** 이고 같은 문서에 `npm` 명령도
   나란히 적혀 있다. 프로젝트의 선택이라기보다 보일러플레이트다.
2. `yarn.lock` 이 최초 커밋(`41e869b`)부터 추적돼 있다. 단, `package-lock.json`
   **도** 같은 커밋에 함께 들어와 있어 어느 쪽이 정본인지 구분되지 않는다.

## 두 lockfile 을 함께 두면 생기는 실제 피해

이번 작업 중 재현된 문제다.

`npm install` 을 실행하면 일부 의존 패키지의 `prepare` 스크립트가 `yarn` 을
호출하고, yarn 이 상위 디렉터리의 `yarn.lock` 을 찾아 **갱신해 버린다.**

```
ansi-fragments        → prepare: yarn clean && yarn build
fbjs                  → prepare: yarn run build
keyv                  → prepare: yarn build
logkitty              → prepare: yarn build:source && yarn build:def
react-native-chart-kit→ prepare: yarn build
react-native-video    → prepare: yarn build
use-latest-callback   → prepare: yarn build
```

결과적으로 npm 만 썼는데도 `yarn.lock` 이 diff 에 나타나, 매번 수동으로
되돌려야 했다. 두 lockfile 공존은 실질적인 유지보수 비용이다.

## 결정을 확정한 추가 근거 (2026-07-26)

이전 판단에서는 `app/README.md` 가 yarn 명령을 함께 안내한다는 이유로 보류했다.
그 사이 결정적인 근거가 확인됐다.

1. **`yarn.lock` 이 이미 깨져 있었다.** `react-native-keychain` 이 커밋된
   `yarn.lock` 에 **없었다**. 즉 그 시점에 `yarn install` 을 실행하면 인증 토큰
   저장 모듈이 빠진 트리가 만들어지고, 앱이 기동 중 `migrateLegacyTokens()` 에서
   깨진다. lockfile 로서 이미 기능하지 않는 상태였다.
2. **CI 4종이 모두 `npm ci` 로 병합돼 있었다.** 저장소의 실행 기준이 npm 으로
   확정된 상태였다.
3. **README 의 yarn 명령은 RN 템플릿 보일러플레이트**였다. 같은 문서에 npm
   명령이 나란히 있었고 프로젝트 고유의 선택을 나타내지 않았다.
4. 이번에 이미지 크롭 라이브러리를 추가하면서 두 lockfile 의 괴리가 더 벌어질
   상황이었다.

## 실행한 조치

```bash
git rm --cached app/yarn.lock        # 추적 해제 + 파일 삭제
# app/package.json, backend/package.json 에 packageManager 추가
# app/README.md 의 yarn 명령 제거
```

기대 효과:

- `prepare` 훅에 의한 `yarn.lock` 오염이 사라진다
- CI(`app-ci.yml`, `android-ci.yml`)와 로컬 설치 방식이 완전히 일치한다
- 신규 참여자가 어느 명령을 써야 하는지 헷갈리지 않는다

반대로 **yarn 이 정본이라고 판단된다면**, `app/package-lock.json` 을 제거하고
CI 의 `npm ci` 를 `yarn install --frozen-lockfile` 로 바꾸며 backend 와 app 의
패키지 매니저가 다르다는 점을 문서에 명시해야 한다.

## 현재 상태

- ✅ `app/yarn.lock` 제거 완료
- ✅ `packageManager: "npm@11.16.0"` 명시 (Corepack 이 다른 매니저 사용을 막는다)
- ✅ `app/README.md` 의 yarn 명령 제거
- ✅ CI 는 `npm ci` 만 사용
- ✅ `npm ci` 로 931 패키지 설치 후 Android 빌드·실행 확인

**앞으로 `yarn` 을 사용하지 않는다.** 의존성 추가는 `npm install` 로만 한다.
