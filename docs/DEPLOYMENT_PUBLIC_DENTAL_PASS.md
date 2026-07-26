# Dental Pass 공개 페이지 배포 구성

`GET /dental-pass/:shareToken` 을 인터넷에서 열 수 있게 하기 위한 준비 문서다.

> **이번 단계에서 실제 배포·도메인 구매·DNS 변경은 하지 않았다.**
> 아래는 옵션 비교와 필요한 준비 목록이다. 특정 서비스를 선택해 결제하지 않았다.

## 왜 배포가 필요한가

현재 앱은 공개 링크를 만들 수 있지만 **공유 버튼이 비활성화**된다.
개발 `API_BASE_URL` 이 `http://10.0.2.2:3000` 이라 에뮬레이터 밖에서는 열리지 않고,
앱이 이를 감지해 `LOCAL_ONLY` 로 차단하기 때문이다.
공인 HTTPS 도메인이 생겨야 실제 공유가 가능해진다.

## 현재 구조

| 항목 | 값 |
| --- | --- |
| 런타임 | Node.js 22 + Express 4 |
| DB | MariaDB 11.4 (mysql2 드라이버) |
| 프로세스 관리 | PM2 (`ecosystem.config.js`) — 기존 배포 스크립트 |
| Docker | `backend/docker-compose.yml` 은 **개발 DB 전용**. 앱 서버 Dockerfile 은 아직 없다 |
| 정적 자산 | 없음. 공개 페이지는 서버가 문자열로 렌더링(외부 리소스 0개) |
| 공개 경로 | `/dental-pass/:shareToken` (HTML), `/api/dental-pass/:shareToken` (JSON) |
| health check | `GET /api/health` (기존) |

공개 페이지는 프레임워크·빌드 산출물이 없어 **서버만 띄우면 바로 동작**한다.

## 배포 옵션 비교

| 옵션 | 장점 | 단점 | 현재 구조 적합도 |
| --- | --- | --- | --- |
| **Render** | Git push 배포, HTTPS 자동, 관리형 MySQL 없음(외부 DB 필요), 무료 티어 있음 | 무료 티어는 유휴 시 콜드스타트(수십 초). 공유 링크가 느리게 열릴 수 있음 | 중 — DB 를 따로 둬야 함 |
| **Railway** | MySQL 애드온 제공, 배포 간단, HTTPS 자동 | 무료 크레딧 소진 후 유료. 리전 선택 제한 | **상** — DB+앱을 한 곳에서 |
| **Fly.io** | 리전 선택 자유, Docker 기반, 볼륨 지원 | **Dockerfile 을 새로 작성해야 함**. MySQL 은 별도 구성 | 중 — 작업량 가장 큼 |
| **VPS (예: Oracle Cloud Free, Lightsail)** | 기존 PM2 + deploy.sh 를 그대로 재사용 가능, DB 동거 가능 | HTTPS(Let's Encrypt)·방화벽·백업을 직접 관리 | **상** — 기존 배포 스크립트 재사용 |

### 권장

1. **가장 빠른 경로: Railway** — MySQL 애드온으로 DB 까지 한 번에 해결되고
   HTTPS 가 자동이다. Dockerfile 없이 Node 앱으로 배포된다.
2. **기존 자산 재사용: VPS** — `deploy.sh` 와 `ecosystem.config.js` 가 이미 있어
   PM2 운영 방식을 그대로 가져갈 수 있다. 대신 Nginx + certbot 설정이 필요하다.

Fly.io 는 Dockerfile 작성이 선행돼야 해서 이번 단계 이후로 미룬다.

## 배포에 필요한 환경변수

`docs/ENVIRONMENT.md` 의 전체 목록 중 **배포 시 반드시 설정해야 하는 것**:

| 키 | 값 | 비고 |
| --- | --- | --- |
| `NODE_ENV` | `production` | 이 값이 여러 fail-fast 검증을 켠다 |
| `PORT` | 플랫폼 지정 포트 | Railway/Render 는 `$PORT` 주입 |
| `PUBLIC_APP_BASE_URL` | `https://<배포도메인>` | **production 필수.** 없으면 서버가 기동하지 않음 |
| `JWT_SECRET` | 32자 이상 랜덤 | production 누락 시 기동 실패 |
| `JWT_ACCESS_TOKEN_TTL` | `30m` | |
| `REFRESH_TOKEN_TTL_DAYS` | `30` | |
| `AGENT_AUTH_MODE` | `jwt` | **`demo-token` 이면 production 기동 실패** |
| `DB_HOST` / `DB_PORT` / `DB_USER` / `DB_PASSWORD` / `DB_NAME` | 관리형 DB 값 | |
| `CLOUDINARY_*` | 이미지 기능용 | |
| `GEMINI_API_KEY` | Agent 대화용 | |
| `SHOPIFY_ENABLED` | `false` | Variant GID 검증 전까지 유지 |
| `RUN_SHOPIFY_INTEGRATION_TEST` | `false` | |
| `ALLOW_SHOPIFY_CART_MUTATION_TEST` | `false` | |
| `RUN_CLOUDINARY_FIXTURE_DELETE` | `false` | |
| `ALLOW_EXTERNAL_FIXTURE_DELETE` | `false` | |

`AI_SERVER_URL` 은 분석 서버를 함께 배포할 때만 필요하다.

## Docker 기반 배포 가능 여부

- **DB**: `backend/docker-compose.yml` 이 이미 있다. 단 이 파일은 **로컬 개발 전용**
  이며 볼륨·백업·네트워크 정책이 운영 기준이 아니다. 운영은 관리형 DB 권장.
- **앱 서버**: Dockerfile 이 **없다.** Fly.io 등 컨테이너 기반을 택하면 다음이 필요하다.
  - `node:22-slim` 기반 멀티스테이지
  - `npm ci --omit=dev`
  - `bcrypt` 네이티브 빌드 확인(alpine 은 빌드 도구 추가 필요 — slim 권장)
  - 비루트 사용자 실행
  - `HEALTHCHECK` 로 `/api/health` 확인

## MySQL 연결 요구사항

- MariaDB 11.4 또는 호환 MySQL 8.x
- `utf8mb4` / `utf8mb4_unicode_ci`
- 마이그레이션 적용: `npm run migrate:agent` (001~005)
  - 005 는 `auth_refresh_sessions` 를 만든다. Refresh Token 이 동작하려면 필수다.
- 시드: `npm run seed:survey`
- 관리형 DB 가 TLS 를 요구하면 `mysql2` 연결 옵션에 `ssl` 추가가 필요하다
  (현재 `config/database.js` 에는 TLS 설정이 없다 — **배포 시 확인 필요**)

## HTTPS 요구사항

- `PUBLIC_APP_BASE_URL` 은 production 에서 **HTTPS 만 허용**된다
  (`agent/config/publicUrlConfig.js` 가 강제).
- 앱도 공유 전에 HTTPS 를 재확인하고, 아니면 공유를 차단한다.
- 플랫폼 자동 HTTPS(Railway/Render)를 쓰면 추가 작업이 없다.
- VPS 는 Nginx + certbot 으로 발급하고 자동 갱신을 설정해야 한다.

## Health check

```
GET /api/health   → { success: true, ... }
```

플랫폼 health check 경로로 이 엔드포인트를 지정한다. 인증이 필요 없다.

## 공개 페이지 smoke test 절차

배포 후 아래를 순서대로 확인한다. **실제 환자 데이터로 하지 말고 테스트 계정으로 한다.**

```bash
BASE=https://<배포도메인>

# 1) health
curl -s "$BASE/api/health" | grep -q '"success":true' && echo "health OK"

# 2) 존재하지 않는 토큰 → 404 HTML
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" \
  "$BASE/dental-pass/nonexistent-token-for-smoke-test"
#   기대: 404 text/html

# 3) 보안 헤더 확인
curl -sI "$BASE/dental-pass/nonexistent-token-for-smoke-test" \
  | grep -iE 'content-security-policy|cache-control|x-content-type-options|referrer-policy'
#   기대: script-src 'none' / no-store / nosniff / no-referrer

# 4) robots.txt
curl -s "$BASE/robots.txt"
#   기대: Disallow: /dental-pass/

# 5) 앱에서 Dental Pass 를 만들고 공유 버튼이 활성화되는지 확인
#    (PUBLIC_APP_BASE_URL 이 올바르면 활성화된다)

# 6) 실제 링크를 브라우저로 열어 모바일 레이아웃·인쇄 미리보기 확인

# 7) 앱에서 철회 후 같은 링크가 410 으로 바뀌는지 확인
```

체크리스트:

- [ ] `/dental-pass/<유효토큰>` 이 200 HTML 로 열린다
- [ ] 만료·철회·없음이 서로 다른 문구로 구분된다
- [ ] share token 이 페이지 본문에 나타나지 않는다
- [ ] CSP 에 `script-src 'none'` 이 있다
- [ ] `Cache-Control: no-store` 가 있다
- [ ] 검색엔진 색인이 차단된다(meta noindex + robots.txt)
- [ ] 외부 요청(폰트/이미지/analytics)이 0건이다 — 브라우저 네트워크 탭으로 확인
- [ ] 모바일 화면에서 가로 스크롤이 없다
- [ ] 인쇄 미리보기가 읽을 만하다

## 배포 전 남은 blocker

1. **도메인이 없다.** 구매·DNS 설정은 사용자 결정 사항이다.
2. **앱 서버 Dockerfile 이 없다.** 컨테이너 플랫폼을 택하면 작성이 필요하다.
3. **DB TLS 설정 미확인.** 관리형 DB 사용 시 `config/database.js` 수정이 필요할 수 있다.
4. **운영 Secret 미설정.** 현재 GitHub Actions Secrets 가 비어 있다.
5. **개발 DB 비밀번호 회전 미완료** (`docs/SECURITY_ROTATION.md`).
