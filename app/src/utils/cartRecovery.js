// src/utils/cartRecovery.js
//
// Cart 생성 성공 상태를 앱 재시작/화면 이탈 후에도 되찾기 위한 최소 상태 저장소.
//
// 설계 근거:
//   백엔드는 같은 (사용자, Idempotency-Key) + 같은 request_hash 로 다시 POST 하면
//   저장된 결과를 **Shopify 재호출 0회로 그대로 재현**한다(succeeded 행 replay).
//   따라서 앱은 checkout_url / cart id / 금액을 저장할 필요가 없다.
//   재현에 필요한 최소 입력만 저장하고, 민감한 결과값은 매번 서버에서 다시 받는다.
//
// 저장하는 것 (민감도 낮음):
//   sessionId, cartCreateKey(앱이 만든 UUID), proposalHash, items(product_key/quantity)
//
// 저장하지 않는 것 (민감):
//   checkout_url, shopify cart id, 결제 금액, 사용자 식별 정보, 상품 표시명
//
// TTL: 기본 24시간. 만료된 기록은 읽는 시점에 폐기한다.
// 이유: Shopify Cart 자체가 영원하지 않고, 오래된 키를 계속 들고 있으면
//       사용자가 "예전 장바구니"를 현재 것으로 오해할 수 있다.

import AsyncStorage from '@react-native-async-storage/async-storage';

export const CART_ATTEMPT_KEY = 'cart_attempt_v1';
export const CART_ATTEMPT_TTL_MS = 24 * 60 * 60 * 1000; // 24시간

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== '';
}

function normalizeItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((it) => it && isNonEmptyString(it.product_key))
    .map((it) => ({ product_key: it.product_key, quantity: Number(it.quantity) || 1 }));
}

/**
 * 진행/성공한 Cart 시도를 저장한다. 실패해도 화면 흐름을 막지 않는다.
 * @returns {Promise<boolean>} 저장 성공 여부
 */
export async function saveCartAttempt({ sessionId, cartCreateKey, proposalHash, items }, now = Date.now) {
  if (!isNonEmptyString(sessionId) || !isNonEmptyString(cartCreateKey) || !isNonEmptyString(proposalHash)) {
    return false;
  }
  const record = {
    sessionId,
    cartCreateKey,
    proposalHash,
    items: normalizeItems(items),
    savedAt: now(),
  };
  try {
    await AsyncStorage.setItem(CART_ATTEMPT_KEY, JSON.stringify(record));
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * 저장된 Cart 시도를 읽는다.
 * 만료됐거나 형식이 깨졌거나 요청한 session/proposal 과 다르면 null 을 반환하고
 * 저장된 기록을 정리한다(오래된 키로 잘못된 재현을 시도하지 않기 위함).
 *
 * @param {{sessionId:string, proposalHash:string}} scope
 * @returns {Promise<null | {cartCreateKey:string, items:Array, savedAt:number}>}
 */
export async function loadCartAttempt({ sessionId, proposalHash }, now = Date.now) {
  let raw;
  try {
    raw = await AsyncStorage.getItem(CART_ATTEMPT_KEY);
  } catch (error) {
    return null;
  }
  if (!raw) return null;

  let record;
  try {
    record = JSON.parse(raw);
  } catch (error) {
    await clearCartAttempt();
    return null;
  }

  if (!record || typeof record !== 'object' || !isNonEmptyString(record.cartCreateKey)) {
    await clearCartAttempt();
    return null;
  }

  if (typeof record.savedAt !== 'number' || now() - record.savedAt > CART_ATTEMPT_TTL_MS) {
    await clearCartAttempt();
    return null;
  }

  // 다른 세션/다른 제안의 기록은 현재 화면에서 쓸 수 없다.
  if (record.sessionId !== sessionId || record.proposalHash !== proposalHash) {
    return null;
  }

  return {
    cartCreateKey: record.cartCreateKey,
    items: normalizeItems(record.items),
    savedAt: record.savedAt,
  };
}

export async function clearCartAttempt() {
  try {
    await AsyncStorage.removeItem(CART_ATTEMPT_KEY);
  } catch (error) {
    // 정리 실패는 조용히 무시한다(다음 로드에서 TTL 로 걸러진다).
  }
}

export default { saveCartAttempt, loadCartAttempt, clearCartAttempt, CART_ATTEMPT_KEY, CART_ATTEMPT_TTL_MS };
