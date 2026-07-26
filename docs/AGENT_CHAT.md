# Agent 채팅

사용자가 자신의 구강 분석 결과에 대해 질문하고 답을 받는 대화 기능이다.

## 데이터 흐름

```
앱                          백엔드                         Gemini
 │
 │ POST /agent/sessions       ┌─ Context Snapshot 생성 ─┐
 ├──────────────────────────► │  (이미지 분석 + 설문)   │
 │ ◄──── session_id ───────── └─────────────────────────┘
 │
 │ POST /sessions/:id/messages
 │  { message, client_message_id }
 ├──────────────────────────► ① 세션 소유권 검증(JWT)
 │                            ② client_message_id 중복 확인
 │                            ③ Snapshot + 최근 대화로 프롬프트 구성 ──►
 │                            ④ tool call 처리(로컬 계산) ◄────────────
 │                            ⑤ 응답 검증 + 비용 숫자 정규화
 │                            ⑥ user/assistant 메시지 원자적 저장
 │ ◄──── assistant_message ──
 │
 │ GET /sessions/:id/messages   (재진입·재설치 시 복원)
 ├──────────────────────────► seq_no 오름차순 + 커서 페이지네이션
 │ ◄──── messages ───────────
```

## 백엔드 계약

### `POST /api/agent/sessions/:sessionId/messages`

body 는 `message` 와 `client_message_id` **두 키만** 허용한다(그 외는 `UNKNOWN_FIELD`).

| 규칙 | 내용 |
| --- | --- |
| 소유권 | JWT 사용자의 세션이 아니면 `404 AGENT_SESSION_NOT_FOUND` |
| 멱등성 | 같은 `client_message_id` 재전송 시 **Gemini 재호출 없이** 저장된 결과 재현 |
| 충돌 | 같은 ID + 다른 본문이면 `409 CLIENT_MESSAGE_ID_CONFLICT` |
| 순서 | `seq_no` 는 세션 행을 잠근 뒤 계산해 사용자/모델 메시지가 연속 번호를 갖는다 |
| 저장 | 사용자 메시지, 모델 메시지, tool 실행 기록을 **한 트랜잭션**에 저장 |
| timeout | 요청 전체 예산을 초과하면 Gemini 를 더 부르지 않고 안전한 fallback 문구로 응답 |
| 로그 | Gemini 원문·의료정보·토큰을 로그에 남기지 않는다 |

### `GET /api/agent/sessions/:sessionId/messages` (이번 단계 신규)

| 항목 | 내용 |
| --- | --- |
| 정렬 | `seq_no` **오름차순**(오래된 → 최신) |
| 커서 | `before_seq` — 응답의 `next_before_seq` 를 그대로 넘겨 과거를 이어 읽는다 |
| `limit` | 기본 30, 최대 100 (초과 시 상한으로 clamp) |
| 소유권 | 타인 세션은 `404` 로 존재 은닉 |
| 캐시 | `no-store` |

응답:

```jsonc
{
  "success": true,
  "data": {
    "session_id": "...",
    "messages": [ /* 아래 공개 필드만 */ ],
    "next_before_seq": 8,   // 없으면 null
    "has_more": true,
    "limit": 30
  }
}
```

### 공개 메시지 필드 (allowlist)

`agent/shared/chatMessagePublicView.js` 를 통과한 것만 나간다.

포함: `id`, `seq_no`, `role`, `type`, `content`, `evidence`(source_type/position),
`tool_results`(tool_name **만**), `actions`(허용된 type 만),
`needs_professional_review`, `disclaimer`, `created_at`

**제외**: Gemini 원문 응답, tool 입력/출력 payload, `tool_run_id`, `prompt_version`,
내부 디버그 필드, 그리고 방어적으로 다음 패턴을 본문에서 제거한다.

- Shopify hosted checkout URL (`/checkouts/c/...`)
- Shopify GID (`gid://shopify/...`)
- Dental Pass share token 경로
- `Bearer <token>` 형태의 토큰 원문

제거된 자리에는 `[민감정보 제거됨]` 이 들어간다. 알 수 없는 `message_type` 은
`unsupported` 로 정규화되어 앱이 안전한 안내 문구를 보여준다.

## 앱 화면 (`src/screens/care/AgentChatScreen.js`)

### 메시지 타입별 표시 정책

| type | 표시 |
| --- | --- |
| `text` | 일반 말풍선 |
| `tool_call` | "필요한 정보를 확인하고 있어요..." (내부 JSON 미노출) |
| `tool_result` | 요약 카드 — `calculate_oop_cost` → "예상 자기부담 비용을 계산했어요" |
| `action_proposal` | 이동 버튼 (추천 / Dental Pass / 장바구니) |
| `unsupported` | "이 앱에서 표시할 수 없는 내용이에요." |

**내부 `tool_call` JSON 을 사용자에게 절대 노출하지 않는다.**
tool 이름조차 그대로 쓰지 않고 한국어 문구로 매핑한다.

### Checkout 정책

채팅 화면은 **Checkout 을 자동으로 열지 않는다.** action 카드는 화면 이동만 하고,
결제는 기존 `CartReviewScreen` 의 2단계 확인 흐름을 그대로 탄다
(docs/CART_CHECKOUT_STATES.md).

## Session 복구

`src/utils/chatSession.js` — key `agent_chat_session_v1`

저장하는 것 (**식별자만**):

```jsonc
{ "userId": 4, "sessionId": "...", "historyId": "...",
  "surveySessionId": null, "lastReadSeq": 0, "updatedAt": 1234567890 }
```

**저장하지 않는 것**: 대화 본문, Gemini raw response, tool raw payload,
Checkout URL, Dental Pass share token, 의료 이미지 URL, Cart ID.

복구 절차:

1. AsyncStorage 에서 Session 식별자를 읽는다
2. 서버에서 대화 기록을 다시 조회한다(소유권은 서버가 JWT 로 검증)
3. Session 이 만료·삭제됐으면 로컬 상태를 지우고 새로 만든다
4. 깨진 JSON 은 폐기한다
5. **다른 사용자가 로그인하면** 저장된 `userId` 가 달라 이전 Session 을 폐기한다
6. TTL 7일이 지나면 폐기한다

대화 내용을 로컬에 두지 않으므로 단말 탈취 시에도 의료 대화가 남지 않는다.

## 전송 안정성 (`client_message_id`)

| 규칙 | 구현 |
| --- | --- |
| 생성 시점 | 전송 **시작 전** 1회 (`uuid.v4()`) |
| 네트워크 재시도 | **같은 ID 재사용** → 서버가 중복 Gemini 호출 없이 결과 재현 |
| 새 메시지 | 성공 후 다음 메시지는 새 ID |
| 이중 탭 | `sendingRef` 동기 가드로 1회만 |
| 자동 재시도 | **없음.** 사용자가 [다시 보내기] 를 눌러야 한다 |
| 재시도 가능 코드 | `NETWORK_ERROR`, `AGENT_TIMEOUT`, `INVALID_RESPONSE` 만 |
| unmount | `mountedRef` 로 응답 후 상태 갱신을 막는다 |

사용자가 같은 문장을 **직접 다시 입력**한 것은 새 ID 를 받아 별도 메시지로 처리된다.
네트워크 재전송만 같은 ID 를 유지한다.

## 접근성

- `FlatList` 가상화 목록
- 메시지마다 `accessibilityLabel` ("내 메시지: …" / "BloomDent 상담: …")
- 전송 버튼 `accessibilityRole="button"` + `accessibilityState{disabled, busy}`
- 입력창 `accessibilityLabel` + `accessibilityHint`
- 오류는 `accessibilityLiveRegion="assertive"`, 진행 안내는 `polite`
- `KeyboardAvoidingView` 로 키보드가 입력창을 가리지 않게 한다
- 최소 터치 영역 48dp
- 이모지에 의미를 싣지 않는다 — 모든 정보는 텍스트
- 한국어 존댓말 일관
- URL 자동 노출 없음, tool 내부값 화면 노출 없음

## 미구현 / 남은 작업

- 메시지 스트리밍(현재는 완료 후 한 번에 표시)
- 읽음 위치(`lastReadSeq`)를 실제로 갱신·활용하는 UI
- 대화 검색·삭제
- `action_proposal` 의 세부 파라미터 전달(현재는 화면 이동만)
