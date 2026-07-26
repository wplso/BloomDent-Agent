// src/services/agentService.js
//
// Agent Copilot(6B) 전용 API 클라이언트.
// - 인증: 로그인/회원가입으로 받은 JWT access token 을 Authorization: Bearer 로만
//   사용한다(서버가 JWT 의 sub 로 사용자를 결정). user_id / 의료정보 / 설문 답변
//   원문을 body/query/header 어디에도 절대 전송하지 않는다.
// - 개발 fallback: 저장된 JWT 가 없고, __DEV__ 이며,
//   Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED === 'true' 일 때만
//   Config.AGENT_DEMO_TOKEN 을 쓴다. release 빌드는 이 경로를 절대 타지 않는다.
// - 토큰이 전혀 없으면 fetch 를 보내기 전에 AUTH_TOKEN_MISSING 으로 차단한다.
// - 응답 envelope({ success, data } / { success:false, error_code, message }) 언랩.
// - 요청별 AbortController 타임아웃(약 15s). 자동 retry 없음(특히 POST /shopify-cart).
// - Token 값은 로그/출력하지 않는다.
import Config from 'react-native-config';
import { getAgentAccessToken, refreshAccessToken } from './authToken';

const DEFAULT_TIMEOUT_MS = 15000;

// 토큰 출처는 services/authToken.js 하나뿐이다. Core API(api.js)와 같은
// access_token 을 쓰며, 개발 fallback 조건도 그곳에서만 판정한다.
// 값은 반환만 하고 절대 로그하지 않는다.
const getToken = getAgentAccessToken;

function getBaseUrl() {
  return Config && Config.API_BASE_URL ? Config.API_BASE_URL : null;
}

// 표준화된 에러(값 비노출). status / errorCode / message (+선택 cartRequestId).
function makeAgentError(status, errorCode, message, extra = {}) {
  const err = new Error(message || 'AGENT_ERROR');
  err.status = typeof status === 'number' ? status : 0;
  err.errorCode = errorCode || null;
  if (extra && extra.cartRequestId) {
    err.cartRequestId = extra.cartRequestId;
  }
  return err;
}

// 공통 Agent fetch 래퍼. 자동 retry 없음.
// 401 을 받으면 refresh 를 1회 시도하고 원래 요청을 1회만 재시도한다.
// refresh 는 authToken 에서 single-flight 로 묶이므로 Core API 와 refresh 요청을
// 공유한다(동시에 여러 401 이 나도 refresh 는 1회).
//
// 주의: Cart 생성처럼 부작용이 있는 POST 도 재시도 대상이지만, Idempotency-Key 를
// 그대로 유지해 보내므로 서버가 중복 생성 없이 같은 결과를 재현한다.
async function agentFetch(method, endpoint, { body, idempotencyKey, timeoutMs = DEFAULT_TIMEOUT_MS, allowRefresh = true } = {}) {
  const token = await getToken();
  if (!token) {
    // 토큰 없음: 네트워크 요청을 보내지 않고 안전한 인증 오류를 던진다(값 비노출).
    throw makeAgentError(0, 'AUTH_TOKEN_MISSING', '로그인이 필요합니다. 다시 로그인해 주세요.');
  }
  const baseUrl = getBaseUrl();
  if (!baseUrl) {
    throw makeAgentError(0, 'API_BASE_URL_MISSING', 'API 기본 주소가 설정되지 않았습니다. 개발 설정을 확인해 주세요.');
  }

  const url = `${baseUrl}${endpoint}`;

  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
    // 앱의 다른 호출과 동일하게 ngrok 경고 페이지 우회.
    'ngrok-skip-browser-warning': 'true',
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      signal: controller.signal,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) {
    clearTimeout(timeoutId);
    if (error && error.name === 'AbortError') {
      throw makeAgentError(408, 'AGENT_TIMEOUT', '응답이 지연되고 있어요. 다시 시도해 주세요.');
    }
    // 네트워크 오류. 자동 재시도하지 않는다.
    throw makeAgentError(0, 'NETWORK_ERROR', '네트워크 연결을 확인해 주세요.');
  }
  clearTimeout(timeoutId);

  let json;
  try {
    json = await response.json();
  } catch (e) {
    throw makeAgentError(response.status || 0, 'INVALID_RESPONSE', '일시적인 오류가 발생했어요. 다시 시도해 주세요.');
  }

  if (!json || typeof json !== 'object') {
    throw makeAgentError(response.status || 0, 'INVALID_RESPONSE', '일시적인 오류가 발생했어요. 다시 시도해 주세요.');
  }

  // 401 이면 refresh 후 1회만 재시도한다(allowRefresh=false 로 재귀하므로 최대 1번).
  if (response.status === 401 && allowRefresh) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      return agentFetch(method, endpoint, { body, idempotencyKey, timeoutMs, allowRefresh: false });
    }
  }

  // 2xx + success:true 만 성공으로 취급한다. data 만 반환(내부 비밀 필드는 백엔드가 이미 제외).
  if (response.ok && json.success === true) {
    return json.data;
  }

  const errorCode = typeof json.error_code === 'string' ? json.error_code : null;
  const message = typeof json.message === 'string' ? json.message : '요청 처리 중 오류가 발생했습니다.';
  throw makeAgentError(response.status || 0, errorCode, message, {
    cartRequestId: typeof json.cart_request_id === 'string' ? json.cart_request_id : undefined,
  });
}

/**
 * POST /agent/sessions
 * @param {{ history_id: string, survey_session_id?: string }} params  (user_id 금지)
 * @param {string} idempotencyKey  sessionCreateKey
 */
export async function createSession({ history_id, survey_session_id } = {}, idempotencyKey) {
  const body = { history_id };
  if (survey_session_id) {
    body.survey_session_id = survey_session_id;
  }
  return agentFetch('POST', '/agent/sessions', { body, idempotencyKey });
}

/**
 * GET /agent/sessions/:sessionId/product-recommendations
 */
export async function getProductRecommendations(sessionId) {
  return agentFetch('GET', `/agent/sessions/${encodeURIComponent(sessionId)}/product-recommendations`, {});
}

/**
 * POST /agent/sessions/:sessionId/shopify-cart
 * body 는 { confirmed:true, proposal_hash, items:[{product_key, quantity}] } 만 전송한다.
 * (display_name / user_id / 의료정보 금지). 자동 retry 없음.
 * @param {string} idempotencyKey  cartCreateKey
 */
export async function createShopifyCart(sessionId, { proposal_hash, items } = {}, idempotencyKey) {
  const body = {
    confirmed: true,
    proposal_hash,
    items: (items || []).map((it) => ({ product_key: it.product_key, quantity: it.quantity })),
  };
  return agentFetch('POST', `/agent/sessions/${encodeURIComponent(sessionId)}/shopify-cart`, { body, idempotencyKey });
}

/**
 * POST /agent/sessions/:sessionId/messages
 *
 * client_message_id 는 호출한 쪽이 전송 시작 전에 만들어 넘긴다.
 * 네트워크 실패로 재시도할 때 **같은 값을 그대로** 넘겨야 서버가 중복 Gemini
 * 호출 없이 기존 결과를 재현한다(멱등성).
 *
 * @param {string} sessionId
 * @param {string} message 사용자 입력(1~2000자)
 * @param {string} clientMessageId UUID
 */
export async function sendAgentMessage(sessionId, message, clientMessageId) {
  const body = { message };
  if (clientMessageId) {
    body.client_message_id = clientMessageId;
  }
  return agentFetch('POST', `/agent/sessions/${encodeURIComponent(sessionId)}/messages`, { body });
}

/**
 * GET /agent/sessions/:sessionId/messages
 *
 * seq_no 오름차순(오래된 → 최신)으로 돌아온다.
 * 더 과거를 불러오려면 응답의 next_before_seq 를 beforeSeq 로 넘긴다.
 *
 * @param {string} sessionId
 * @param {{ beforeSeq?: number, limit?: number }} [params]
 */
export async function getAgentMessages(sessionId, { beforeSeq, limit } = {}) {
  const query = [];
  if (beforeSeq !== undefined && beforeSeq !== null) {
    query.push(`before_seq=${encodeURIComponent(beforeSeq)}`);
  }
  if (limit !== undefined && limit !== null) {
    query.push(`limit=${encodeURIComponent(limit)}`);
  }
  const qs = query.length > 0 ? `?${query.join('&')}` : '';
  return agentFetch('GET', `/agent/sessions/${encodeURIComponent(sessionId)}/messages${qs}`, {});
}

/**
 * POST /agent/sessions/:sessionId/dental-pass
 * body 는 { consent:true, expires_in_hours? } 만 허용된다(서버가 UNKNOWN_FIELD 로 거부).
 * 응답: { pass_id, share_token, share_path, expires_at, status }
 * share_token 값은 절대 로그하지 않는다.
 * @param {number} [expiresInHours] 1~168 정수. 생략 시 서버 기본값(24h).
 */
export async function createDentalPass(sessionId, { expiresInHours } = {}) {
  const body = { consent: true };
  if (expiresInHours !== undefined) {
    body.expires_in_hours = expiresInHours;
  }
  return agentFetch('POST', `/agent/sessions/${encodeURIComponent(sessionId)}/dental-pass`, { body });
}

/**
 * DELETE /agent/dental-passes/:passId
 * 응답: { pass_id, status }
 * 타인 소유 Pass 는 서버가 404 DENTAL_PASS_NOT_FOUND 로 존재를 숨긴다.
 */
export async function revokeDentalPass(passId) {
  return agentFetch('DELETE', `/agent/dental-passes/${encodeURIComponent(passId)}`, {});
}

export default {
  createSession,
  getProductRecommendations,
  createShopifyCart,
  sendAgentMessage,
  getAgentMessages,
  createDentalPass,
  revokeDentalPass,
};
