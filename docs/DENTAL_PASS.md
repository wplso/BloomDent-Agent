# Dental Pass

치과에 보여줄 수 있는 **읽기 전용 요약 링크**다. 진료 기록 전체를 넘기지 않고,
공유 시점에 필요한 최소 정보만 담은 스냅샷을 공개한다.

## 상태 머신

```
        (없음)
          │  POST /agent/sessions/:sessionId/dental-pass  { consent: true }
          ▼
       active ──────── 만료 시각 도달 ────────▶ expired
          │                                        (410 DENTAL_PASS_EXPIRED)
          │  DELETE /agent/dental-passes/:passId
          ▼
       revoked
   (410 DENTAL_PASS_REVOKED)
```

- `active` → `expired` 는 시간 경과로 자동 전이한다(별도 호출 없음).
- `active` → `revoked` 는 소유자의 명시적 철회로만 일어난다.
- `revoked` / `expired` 는 되돌릴 수 없다. 필요하면 **새 Pass 를 만든다.**
- 공개 조회는 이 세 상태를 **구분해서** 응답한다. 만료와 철회를 뭉뚱그리지 않는다.

## API

### 발급 — `POST /api/agent/sessions/:sessionId/dental-pass`

인증: **JWT 필수** (Agent 계층, `middleware/agentAuth.js`)

```jsonc
// 요청 body — 이 두 키 외에는 UNKNOWN_FIELD 로 거부된다
{ "consent": true, "expires_in_hours": 24 }
```

- `consent: true` 가 없으면 `400 DENTAL_PASS_CONSENT_REQUIRED`.
  화면 진입만으로는 절대 발급되지 않는다.
- `expires_in_hours` 는 1~168 정수. 생략 시 24시간.
- 세션 소유자만 발급할 수 있다. 타인 세션은 `404 AGENT_SESSION_NOT_FOUND`.
- 동시에 유지할 수 있는 active Pass 수에 상한이 있다
  (`409 ACTIVE_DENTAL_PASS_LIMIT_REACHED`).

응답:

```jsonc
{
  "success": true,
  "data": {
    "pass_id": "<uuid>",
    "share_token": "<원문 토큰 — 이때 딱 한 번만 내려온다>",
    "share_path": "/api/dental-pass/<token>",
    "expires_at": "2026-07-26T12:00:00.000Z",
    "status": "active"
  }
}
```

서버는 `share_token` 의 **해시만** 저장한다(`share_token_hash`). 원문은 이 응답
이후 어디에도 남지 않으므로 분실하면 재발급해야 한다.

### 철회 — `DELETE /api/agent/dental-passes/:passId`

인증: **JWT 필수.** 저장소 쿼리가 `WHERE id = ? AND user_id = ?` 이므로
타인의 Pass 는 `404 DENTAL_PASS_NOT_FOUND` 로 존재 자체를 숨긴다.

### 공개 조회 — `GET /api/dental-pass/:shareToken`

인증: **없음.** 링크를 가진 사람이면 누구나 볼 수 있다.
이 경로만 JWT 예외이며, `server.js` 가 `/api/dental-pass` 로 별도 마운트한다.

| 상황 | 응답 |
| --- | --- |
| 정상 | `200` + 최소 스냅샷 |
| 토큰 없음/형식 오류/draft | `404 DENTAL_PASS_NOT_FOUND` |
| 철회됨 | `410 DENTAL_PASS_REVOKED` |
| 만료됨 | `410 DENTAL_PASS_EXPIRED` |

## 공개 범위 (무엇이 나가고 무엇이 안 나가는가)

공개 스냅샷에 **포함되는 것**:

- `schema_version`
- 위치별 이미지 소견: `position`, `occlusion_status`, `cavity_detected`,
  `overall_score`, `recommendations`
- `disclaimer` (진단이 아니라는 고지)
- `expires_at`

공개 스냅샷에 **포함되지 않는 것**:

- 사용자 식별 정보 (`user_id`, 이름, 이메일, 전화번호, username)
- `session_id`, `pass_id`, `consent_at`
- 원본 이미지 URL / Cloudinary public_id
- 설문 응답 원문 (`survey` 는 현재 `null`)
- Shopify / Cart / 결제 관련 어떤 정보도 없음

공개 조회 저장소 함수는 필요한 컬럼만 `SELECT` 한다. 행 전체를 그대로
내보내지 않으므로 컬럼이 추가돼도 자동으로 새어 나가지 않는다.

## 캐시 정책

발급 / 철회 / 공개 조회 세 경로 모두 `middleware/noStoreCache.js` 를 거쳐
`Cache-Control: no-store` 를 내려보낸다. 공유 링크가 프록시나 브라우저 캐시에
남아 철회 후에도 열리는 상황을 막기 위함이다.

## 앱 UI (`src/screens/care/DentalPassScreen.js`)

제공하는 상태:

| 상태 | 화면 |
| --- | --- |
| 생성 전 | "아직 만들지 않았어요" + [Dental Pass 만들기] |
| 생성 중 | 스피너 + "만들고 있어요" (`accessibilityLiveRegion="polite"`) |
| 생성 성공 | 유효기간 표시 + [링크 공유] + [철회하기] |
| 만료 | "유효기간이 지났어요" + [다시 만들기] |
| 철회됨 | "철회했어요" + [다시 만들기] |
| 네트워크 오류 | 오류 문구 + (재시도 가능한 코드일 때만) [다시 시도] |
| 공유 성공/실패 | "공유를 완료했어요." / "공유에 실패했어요." |

안전 규칙:

- **`share_token` 과 링크 문자열을 화면에 표시하지 않는다.** 상태에도 담지 않고
  `share_path` 만 보관한다. 공유는 OS 공유 시트(`Share.share`)로만 넘긴다.
- 토큰 값을 `console` 로 출력하지 않는다.
- 빠른 이중 탭에도 발급 요청은 1회 (`busyRef` 동기 가드).
- 만료 시각이 지나면 서버 재확인 없이도 UI 가 만료 상태로 내려간다.
- 이미 사라진 Pass 를 철회해도 사용자에게는 "철회됨"으로 보인다(`404` → `revoked`).

접근성:

- 모든 버튼에 `accessibilityRole="button"` + `accessibilityLabel` + `accessibilityHint`
- 철회 진행 중 `accessibilityState={{ disabled: true, busy: true }}`
- 상태 전이 영역에 `accessibilityLiveRegion`
- 최소 터치 영역 48dp
- 이모지에 의미를 싣지 않는다 (모든 정보는 텍스트로 전달)

## 공유 링크 정책

백엔드는 `share_path` 만 주고 호스트는 알려주지 않는다. 앱이
`src/utils/dentalPassUrl.js` 에서 호스트를 붙이며, **공유 가능 여부를 판정**한다.

| 조건 | 결과 |
| --- | --- |
| `DENTAL_PASS_PUBLIC_BASE_URL` 이 공인 HTTPS | 공유 가능 |
| HTTP 주소 | 차단 (`INSECURE_SCHEME`) |
| `localhost`/`127.*`/`10.0.2.2`/`192.168.*`/`10.*`/`172.16~31.*` | 차단 (`LOCAL_ONLY`) |
| 설정 없음 | 차단 (`MISSING_BASE_URL`) |

차단 시 공유 버튼은 `disabled` 이고 이유를 한국어로 안내한다.
잘못된 링크를 상대방에게 보내 "안 열린다"는 상황을 만들지 않기 위함이다.

## 공개 웹페이지 (이번 단계 신규)

`GET /dental-pass/:shareToken` — 사람이 읽는 HTML.
API(`/api/dental-pass/:shareToken`, JSON)와 **경로를 분리**했다.

- 프레임워크를 추가하지 않고 Express 에서 문자열 템플릿으로 렌더링한다.
- **`<script>` 가 하나도 없다.** 그래서 CSP 를 `script-src 'none'` 으로 완전히 막는다.
- 모든 동적 값은 `escapeHtml()` 을 거친다(XSS 방어).
- share token 을 페이지 본문에 절대 출력하지 않는다.
- 외부 링크·폰트·이미지·analytics 가 0개다(개인정보 자동 수집 없음).
- 모바일 반응형 + 인쇄용 CSS(`@media print`).
- `noindex` 메타 + `robots.txt` 로 검색 색인을 차단한다.

상태별 응답:

| 상태 | HTTP | 문구 |
| --- | --- | --- |
| active | 200 | 분석 요약 표 + 유효기간 + 진단 대체 아님 고지 |
| expired | 410 | "유효기간이 지났습니다" |
| revoked | 410 | "환자가 공유를 철회했습니다" |
| not found | 404 | "요청하신 정보를 찾을 수 없습니다" |

### 보안 헤더

```
Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline';
  img-src 'none'; font-src 'none'; script-src 'none'; connect-src 'none';
  form-action 'none'; frame-ancestors 'none'; base-uri 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: DENY
Cache-Control: no-store, no-cache, must-revalidate, private
```

`style-src 'unsafe-inline'` 만 허용하는 이유: 단일 `<style>` 블록을 쓰기 때문이다.
script 가 아예 없으므로 실질적인 실행 위험은 없다.

### 공개 URL 계약

백엔드가 `PUBLIC_APP_BASE_URL` 로 **`share_url` 을 완성해서** 내려준다.
앱이 호스트를 조립하지 않는다.

```jsonc
{ "pass_id": "...", "share_token": "...",
  "share_path": "/dental-pass/<token>",
  "share_url": "https://pass.example.com/dental-pass/<token>",  // 없으면 null
  "expires_at": "...", "status": "active" }
```

`PUBLIC_APP_BASE_URL` 검증 규칙(`agent/config/publicUrlConfig.js`):
production 은 HTTPS 공인 호스트 필수, userinfo/query/fragment/경로 금지,
trailing slash 정규화. 위반 시 서버가 기동하지 않는다.

## 현재 blocker / 미구현

1. **공개 배포 도메인이 없다.** 페이지와 URL 계약은 준비됐지만 실제 HTTPS 배포가
   아직이라 외부 공유가 불가능하다. 앱은 이를 감지해 공유를 차단하고 안내만 한다.
   배포 옵션 비교와 준비 목록은 `docs/DEPLOYMENT_PUBLIC_DENTAL_PASS.md` 참고.
2. **QR 코드 없음.** 새 네이티브 의존성(`react-native-qrcode-svg` 등)이 필요해
   임의로 추가하지 않았다.
3. **딥링크 없음.** URL scheme / App Links 설정과 배포 도메인 검증이 필요하다.
4. **클립보드 복사 없음.** `@react-native-clipboard/clipboard` 는 미설치이며,
   RN core 의 `Clipboard` 는 deprecated 다. 대신 core `Share` 로 공유 시트를 띄우고,
   복사는 시트 안의 "복사" 항목으로 처리한다(새 의존성 0개).
5. **QR 코드·딥링크 없음** (위 2·3 참고).
