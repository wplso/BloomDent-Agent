/**
 * agent/shared/chatMessagePublicView.js
 * ----------------------------------------------------------------------------
 * agent_chat_history 행을 앱에 내보낼 수 있는 최소 형태로 변환한다.
 *
 * 원칙:
 *   - allowlist 방식. content_json 을 그대로 흘려보내지 않고, 화면에 필요한
 *     필드만 골라 담는다. 컬럼이나 내부 필드가 추가돼도 자동으로 새어 나가지 않는다.
 *   - Gemini 원문 응답, tool 내부 입력/출력, prompt_version, 내부 디버그 필드는
 *     어떤 경우에도 포함하지 않는다.
 *   - share token / checkout_url / cart id 같은 민감값이 혹시라도 content 에
 *     섞여 있으면 마지막 관문에서 제거한다(방어적 이중화).
 *   - 사용자에게 보여줄 수 없는 message_type 은 안전한 안내 문구로 대체한다.
 */

// 앱이 렌더링할 수 있는 메시지 타입. 그 외는 'unsupported' 로 정규화한다.
const RENDERABLE_TYPES = ['text', 'tool_call', 'tool_result', 'action_proposal', 'summary', 'error'];

// 앱이 처리할 수 있는 action 종류. 그 외는 버린다.
const ALLOWED_ACTION_TYPES = ['product_recommendation', 'dental_pass', 'shopify_cart'];

const MAX_CONTENT_LENGTH = 4000;
const MAX_EVIDENCE_ITEMS = 5;
const MAX_TOOL_RESULTS = 3;
const MAX_ACTIONS = 3;

// 민감값이 본문에 섞여 나가는 것을 막는 마지막 관문.
// (정상 경로에서는 발생하지 않지만, 프롬프트 주입이나 회귀로 새는 것을 차단한다)
const SENSITIVE_PATTERNS = [
  /https?:\/\/\S*\/(checkouts|cart)\/c\/\S*/gi, // Shopify hosted checkout URL
  /gid:\/\/shopify\/\w+\/\S+/gi, // Shopify GID (Cart / Variant 등)
  /\/api\/dental-pass\/[A-Za-z0-9_-]{16,}/gi, // Dental Pass share token 경로
  /\bBearer\s+[A-Za-z0-9._-]{20,}/gi, // 토큰 원문
];

const REDACTED = '[민감정보 제거됨]';

function redactSensitive(text) {
  if (typeof text !== 'string') return null;
  let out = text;
  for (const re of SENSITIVE_PATTERNS) {
    out = out.replace(re, REDACTED);
  }
  return out;
}

function clampText(text) {
  const redacted = redactSensitive(text);
  if (redacted === null) return null;
  return redacted.length > MAX_CONTENT_LENGTH ? redacted.slice(0, MAX_CONTENT_LENGTH) : redacted;
}

/** evidence 는 출처 유형과 위치 정도만 내보낸다(원본 이미지 URL 등은 제외). */
function toPublicEvidence(evidence) {
  if (!Array.isArray(evidence)) return [];
  return evidence.slice(0, MAX_EVIDENCE_ITEMS).map((item) => ({
    source_type: typeof item?.source_type === 'string' ? item.source_type : null,
    position: typeof item?.position === 'string' ? item.position : null,
  }));
}

/**
 * tool 결과는 "무엇을 실행했는지"만 알린다. 입력/출력 payload 는 내보내지 않는다.
 * 앱은 이 이름으로 요약 카드를 그린다.
 */
function toPublicToolResults(used) {
  if (!Array.isArray(used)) return [];
  return used.slice(0, MAX_TOOL_RESULTS).map((item) => ({
    tool_name: typeof item?.tool_name === 'string' ? item.tool_name : null,
  }));
}

/** action proposal 은 허용된 종류만, 그리고 이동에 필요한 최소 식별자만 내보낸다. */
function toPublicActions(actions) {
  if (!Array.isArray(actions)) return [];
  return actions
    .filter((a) => a && ALLOWED_ACTION_TYPES.includes(a.type))
    .slice(0, MAX_ACTIONS)
    .map((a) => ({ type: a.type }));
}

/**
 * @param {object} row agent_chat_history 행
 * @returns {object|null} 공개 가능한 메시지. 내보낼 수 없으면 null.
 */
function toPublicMessage(row) {
  if (!row || typeof row !== 'object') return null;

  const role = row.role === 'user' ? 'user' : 'assistant';
  const rawType = typeof row.message_type === 'string' ? row.message_type : 'text';
  const type = RENDERABLE_TYPES.includes(rawType) ? rawType : 'unsupported';

  // content_json 은 문자열(JSON)로 올 수도, 이미 객체로 올 수도 있다.
  let content = row.content_json;
  if (typeof content === 'string') {
    try {
      content = JSON.parse(content);
    } catch (error) {
      content = null;
    }
  }
  if (content === null || typeof content !== 'object') {
    content = {};
  }

  // 사용자 메시지는 text, 모델 메시지는 content 필드를 쓴다.
  const text = role === 'user' ? clampText(content.text) : clampText(content.content);

  return {
    id: String(row.id),
    seq_no: Number(row.seq_no),
    role,
    type,
    // 내보낼 텍스트가 없으면 null. 앱이 안전한 기본 문구를 보여준다.
    content: text,
    evidence: role === 'assistant' ? toPublicEvidence(content.evidence) : [],
    tool_results: role === 'assistant' ? toPublicToolResults(content.used_tool_results) : [],
    actions: role === 'assistant' ? toPublicActions(content.actions) : [],
    needs_professional_review:
      role === 'assistant' ? content.needs_professional_review !== false : false,
    disclaimer: role === 'assistant' && typeof content.disclaimer === 'string' ? content.disclaimer : null,
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at || null,
  };
}

function toPublicMessages(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(toPublicMessage).filter(Boolean);
}

module.exports = {
  RENDERABLE_TYPES,
  ALLOWED_ACTION_TYPES,
  MAX_CONTENT_LENGTH,
  REDACTED,
  redactSensitive,
  toPublicEvidence,
  toPublicToolResults,
  toPublicActions,
  toPublicMessage,
  toPublicMessages,
};
