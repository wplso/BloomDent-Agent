# Cart / Checkout 상태 머신

Shopify Storefront 로 장바구니를 만드는 경로의 상태와 UX 규칙이다.

> ⚠️ **Checkout 은 Order 도 Payment 도 아니다.**
> 이 시스템이 하는 일은 Shopify **Cart 생성**과 그 결과로 받은 **hosted checkout URL 열기**까지다.
> 주문 확정·결제·배송은 전부 Shopify 결제 페이지에서 사용자가 직접 한다.
> 앱과 백엔드는 Order / Payment API 를 호출하지 않는다.

## 서버 상태 (`shopify_cart_requests.status`)

```
                     POST /agent/sessions/:id/shopify-cart
                     (Idempotency-Key 필수)
                                │
                                ▼
                          ┌──────────┐
                          │ pending  │  ← 외부 호출 전 claim
                          └──────────┘
                                │
              ┌─────────────────┼─────────────────┐
              ▼                 ▼                 ▼
        ┌───────────┐     ┌──────────┐    ┌─────────────────┐
        │ succeeded │     │  failed  │    │ outcome_unknown │
        └───────────┘     └──────────┘    └─────────────────┘
          checkout_url      정규화 오류      Cart 가 생겼는지 모름
```

- `pending` 은 lease 시간이 지나면 `outcome_unknown` 으로 정리된다.
- 세 종착 상태는 모두 **DB 에 영속화**되고, 같은 Idempotency-Key 로 다시 오면
  **Shopify 재호출 없이 그대로 재현**된다(`buildResultFromRow`).
- `request_hash` 가 다른데 같은 키를 쓰면 `409` 로 거부한다(키 재사용 방지).

## 앱 화면 상태 (`CartReviewScreen`)

| phase | 진입 조건 | UI |
| --- | --- | --- |
| `review` | 화면 진입 | 선택 상품 목록 + [장바구니 만들기] (+복구 가능 시 [이전 장바구니 불러오기]) |
| `submitting` | 승인 탭 | 버튼 disabled + 스피너 |
| `success` | `succeeded` | 예상 금액 / 통화 / disclaimer + [결제 진행] |
| `error` | 그 외 오류 | 오류 문구 + 코드별 복구 버튼 |
| `unknown` | `outcome_unknown` 계열 | **재시도 버튼 없음** + 안내 |

### 승인 전에는 절대 POST 하지 않는다

화면 진입, 복구 기록 로드, 화면 재진입 어느 것도 자동으로 Cart 를 만들지 않는다.
POST 는 사용자가 버튼을 누른 경우에만 발생한다.

### 이중 탭 방지

`submittingRef` 동기 가드 + 버튼 `disabled` 로 빠른 이중 탭에도 POST 는 1회다.
`cartCreateKey` 는 첫 승인 때 `useRef` 에 1회 생성하고, 같은 논리적 요청의
수동 재시도에서 동일하게 유지한다. **자동 retry 는 어떤 경로에도 없다.**

## 오류 코드별 UX

| error_code | 재시도 | 화면 동작 |
| --- | --- | --- |
| `NETWORK_ERROR` | ✅ 같은 키 | [다시 시도] |
| `AGENT_TIMEOUT` | ✅ 같은 키 | [다시 시도] |
| `SHOPIFY_CART_IN_PROGRESS` | ✅ 같은 키 | [다시 시도] (서버가 진행 중 상태를 재현) |
| `INVALID_RESPONSE` | ✅ 같은 키 | [다시 시도] |
| `PRODUCT_PROPOSAL_STALE` | ❌ | [추천 다시 보기] → 새 제안 → 새 키 |
| `SHOPIFY_CART_OUTCOME_UNKNOWN` | ❌ **금지** | `unknown` 상태 (아래 참조) |
| `SHOPIFY_CART_ABORTED_BEFORE_DISPATCH` | ❌ **금지** | `unknown` 상태 |
| `SHOPIFY_NOT_CONFIGURED` (503) | ❌ | 안내만 (`SHOPIFY_ENABLED=false`) |
| `SHOPIFY_CART_CLAIM_CONFLICT` (409) | ❌ | 안내만 |

## outcome_unknown 대응

**원칙: 결과를 모를 때 새 Cart 를 만들지 않는다.**

Shopify 호출이 나갔지만 응답을 확인하지 못한 상태다. Cart 가 **이미 만들어졌을 수
있으므로**, 여기서 재시도하면 사용자에게 중복 장바구니가 생긴다.

앱이 하는 것:

- `unknown` 전용 화면으로 전이한다.
- **[다시 시도] 버튼을 렌더링하지 않는다.** [장바구니 만들기] 버튼도 없다.
- 새 `idempotency key` 를 생성하지 않는다.
- "장바구니가 실제로 만들어졌을 수도 있어요. 중복 생성을 막기 위해 이 화면에서는
  다시 시도하지 않습니다." 를 `accessibilityLiveRegion="assertive"` 로 알린다.
- 같은 추천으로 재진입하면 저장된 키로 결과를 다시 확인할 수 있음을 안내한다.
- 문제가 지속되면 고객센터 문의를 안내한다.

앱이 하지 않는 것: 자동 재시도, 새 키 생성, 낙관적 성공 처리.

## 성공 상태 복구 (앱 재시작 / 화면 이탈)

`src/utils/cartRecovery.js`

**설계 근거**: 서버가 같은 `(user, Idempotency-Key)` + 같은 `request_hash` 로
결과를 Shopify 재호출 0회로 재현해 준다. 따라서 앱은 **결과를 저장할 필요가 없다.**
재현에 필요한 최소 입력만 저장한다.

저장하는 것 (`AsyncStorage`, key `cart_attempt_v1`):

```jsonc
{ "sessionId": "...", "cartCreateKey": "<앱이 만든 UUID>",
  "proposalHash": "...", "items": [{ "product_key": "...", "quantity": 1 }],
  "savedAt": 1234567890 }
```

**저장하지 않는 것**: `checkout_url`, Shopify cart id, 결제 금액, 통화,
상품 표시명(`display_name`), 사용자 식별 정보.

| 규칙 | 내용 |
| --- | --- |
| 저장 시점 | POST 를 **보내기 전**. 응답 못 받고 앱이 죽어도 복구 가능해야 하므로 |
| TTL | 24시간. 지나면 읽는 시점에 폐기 |
| 스코프 | `sessionId` + `proposalHash` 가 모두 같아야 복구 대상 |
| 제안 변경 | `proposalHash` 가 다르면 복구하지 않음 → stale key 재사용 없음 |
| 자동 복구 | ❌ 없음. [이전 장바구니 불러오기] 버튼을 눌러야 요청이 나간다 |
| 정리 시점 | 결제 페이지를 연 뒤 |

민감한 checkout URL 을 장기 저장하지 않으므로, 단말이 탈취돼도 결제 링크가
그대로 노출되지 않는다.

## Checkout 열기 UX

`src/utils/checkoutUrl.js` 의 `isSafeCheckoutUrl()` 을 통과해야만 버튼이 보인다.

| 검사 | 거부 사유 |
| --- | --- |
| 문자열 아님 / 빈 값 | 거부 |
| `https://` 아님 (`http://` 포함) | 거부 |
| userinfo 포함 (`user:pass@host`) | 거부 |
| host 없음 / 공백 포함 | 거부 |

열기 절차:

1. `isSafeCheckoutUrl` 통과 확인
2. **1차 탭** — 아직 열지 않는다. 확인 문구를 노출한다:
   > "Shopify 결제 페이지를 브라우저에서 엽니다. 아직 주문이나 결제가 이루어진 것은
   > 아니며, 결제는 그 페이지에서 직접 진행하셔야 합니다."
3. **2차 탭** ([결제 페이지 열기]) — `Linking.canOpenURL` 확인 후 `Linking.openURL`
4. 열기 성공 시 복구 기록 정리

추가 규칙:

- **URL 문자열을 화면에 표시하지 않고 로그에도 남기지 않는다.**
- `openingRef` 동기 가드로 이중 오픈을 막는다. 다만 이는 브라우저 중복 실행 방지일
  뿐이고, **Cart 재생성과는 무관하다**(열기는 Cart 를 만들지 않는다).
- 사용자가 결제 페이지를 여러 번 여는 것 자체는 막지 않는다.

## 가격 표시 규칙

- `estimated_cart_total.amount` 는 **Decimal 문자열 그대로** 표시한다.
  `Number()` 로 변환하지 않는다 (부동소수점 오차 방지).
- `currency_code` 를 항상 함께 표시한다.
- `is_estimated: true` 면 "예상 금액이며 결제 단계에서 달라질 수 있어요." 를 붙인다.
- `pricing_disclaimer` 를 서버가 준 그대로 표시한다.
- **치료비(OOP cost)와 상품 가격을 절대 합산하거나 같은 줄에 표시하지 않는다.**
  둘은 성격이 다른 금액이다.
- 금액을 못 받으면 "금액 정보를 불러오지 못했어요."로 정직하게 표시한다(0원 표시 금지).

## 접근성

- 체크박스: `accessibilityRole="checkbox"` + `accessibilityState={{ checked }}`
- 버튼: `accessibilityRole="button"` + `accessibilityLabel` + `accessibilityHint`
- 진행 중: `accessibilityState={{ disabled: true, busy: true }}`
- 오류/상태 전이: `accessibilityLiveRegion` (`assertive`=오류, `polite`=안내)
- 최소 터치 영역 48dp (`minHeight: 48`)
- 모든 문구는 한국어 존댓말로 통일
- 이모지에 의미를 싣지 않는다 — 이모지를 지워도 정보가 온전해야 한다

## 안전 플래그

`SHOPIFY_ENABLED=false` 이면:

- 서버와 기존 API 는 정상 동작
- 상품 추천도 정상 동작 (Shopify 호출 0회 — 로컬 계산)
- `POST /shopify-cart` 만 `503 SHOPIFY_NOT_CONFIGURED`

실제 Variant GID 7개가 전부 검증되기 전까지 `false` 를 유지한다.
