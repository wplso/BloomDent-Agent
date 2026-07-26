# 패키지 매니저 현황과 권장안

`app/` 에 `package-lock.json` 과 `yarn.lock` 이 **둘 다 추적**되고 있다.
이 문서는 현황·근거·권장안을 정리한다. **아직 어느 쪽도 삭제하지 않았다.**

## 현황

| 항목 | backend | app |
| --- | --- | --- |
| `package-lock.json` | 추적 (2026-07 정상화) | 추적 |
| `yarn.lock` | 없음 | **추적** |
| `packageManager` 필드 | 없음 | 없음 |
| CI/배포 명령 | `npm install` / `npm ci` | (기존 CI 없음) |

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

## 권장안 — npm 으로 일원화

근거상 npm 이 사실상의 정본이다. 다만 `app/README.md` 가 yarn 명령을 함께
안내하고 있어 "명시적 팀 결정"이라고 단정하기에는 한 가지 근거가 어긋난다.
추적 파일을 임의로 지우지 않기 위해 **삭제는 보류하고 권장안만 남긴다.**

승인 시 수행할 절차:

```bash
# 1) yarn.lock 제거
git rm app/yarn.lock

# 2) package.json 에 정본 명시 (Corepack 이 강제해 준다)
#    "packageManager": "npm@11.16.0"

# 3) app/README.md 의 yarn 명령 제거 또는 npm 으로 통일

# 4) 설치 재현성 확인
cd app && npm ci && npx jest
```

기대 효과:

- `prepare` 훅에 의한 `yarn.lock` 오염이 사라진다
- CI(`app-ci.yml`, `android-ci.yml`)와 로컬 설치 방식이 완전히 일치한다
- 신규 참여자가 어느 명령을 써야 하는지 헷갈리지 않는다

반대로 **yarn 이 정본이라고 판단된다면**, `app/package-lock.json` 을 제거하고
CI 의 `npm ci` 를 `yarn install --frozen-lockfile` 로 바꾸며 backend 와 app 의
패키지 매니저가 다르다는 점을 문서에 명시해야 한다.

## 현재 상태

- **결정 대기 중.** 어느 lockfile 도 삭제하지 않았다.
- CI 는 npm 기준으로 동작한다(`npm ci`).
- `yarn.lock` 이 stale 하므로, 지금 `yarn install` 을 실행하면 `npm ci` 와
  **다른 의존성 트리**가 만들어질 수 있다. 그 전까지는 npm 만 사용할 것.
