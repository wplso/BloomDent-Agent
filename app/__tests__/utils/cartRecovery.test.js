// __tests__/utils/cartRecovery.test.js
// Cart 성공 상태 복구용 최소 저장소 테스트. 네트워크 호출 0회.
// 테스트 값은 모두 명백한 가짜(*.invalid).

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  saveCartAttempt,
  loadCartAttempt,
  clearCartAttempt,
  CART_ATTEMPT_KEY,
  CART_ATTEMPT_TTL_MS,
} from '../../src/utils/cartRecovery';

const SCOPE = { sessionId: 'sess-1', proposalHash: 'h'.repeat(64) };
const ITEMS = [{ product_key: 'TOOTHBRUSH_SOFT', quantity: 2 }];

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('cartRecovery', () => {
  test('저장 후 같은 세션/제안이면 불러올 수 있다', async () => {
    await saveCartAttempt({ ...SCOPE, cartCreateKey: 'key-1', items: ITEMS });

    const loaded = await loadCartAttempt(SCOPE);

    expect(loaded).toMatchObject({ cartCreateKey: 'key-1' });
    expect(loaded.items).toEqual(ITEMS);
  });

  test('민감한 값(checkout URL / cart id / 금액)은 저장하지 않는다', async () => {
    await saveCartAttempt({
      ...SCOPE,
      cartCreateKey: 'key-1',
      items: ITEMS,
      // 실수로 넘겨도 저장되지 않아야 한다.
      checkout_url: 'https://checkout.invalid/abc',
      cart_id: 'gid://shopify/Cart/fake',
      amount: '18.97',
    });

    const raw = await AsyncStorage.getItem(CART_ATTEMPT_KEY);

    expect(raw).not.toContain('checkout.invalid');
    expect(raw).not.toContain('shopify/Cart');
    expect(raw).not.toContain('18.97');
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(
      ['cartCreateKey', 'items', 'proposalHash', 'savedAt', 'sessionId'].sort(),
    );
  });

  test('상품 표시명은 저장하지 않는다', async () => {
    await saveCartAttempt({
      ...SCOPE,
      cartCreateKey: 'key-1',
      items: [{ product_key: 'TOOTHBRUSH_SOFT', quantity: 1, display_name: '부드러운 칫솔' }],
    });

    const raw = await AsyncStorage.getItem(CART_ATTEMPT_KEY);
    expect(raw).not.toContain('display_name');
    expect(raw).not.toContain('부드러운 칫솔');
  });

  test('다른 세션이면 불러오지 않는다', async () => {
    await saveCartAttempt({ ...SCOPE, cartCreateKey: 'key-1', items: ITEMS });

    const loaded = await loadCartAttempt({ ...SCOPE, sessionId: 'sess-2' });
    expect(loaded).toBeNull();
  });

  test('제안이 바뀌면 불러오지 않는다(stale key 재사용 방지)', async () => {
    await saveCartAttempt({ ...SCOPE, cartCreateKey: 'key-1', items: ITEMS });

    const loaded = await loadCartAttempt({ ...SCOPE, proposalHash: 'g'.repeat(64) });
    expect(loaded).toBeNull();
  });

  test('다른 세션 기록은 지우지 않고 남겨 둔다', async () => {
    await saveCartAttempt({ ...SCOPE, cartCreateKey: 'key-1', items: ITEMS });

    await loadCartAttempt({ ...SCOPE, sessionId: 'sess-2' });

    expect(await AsyncStorage.getItem(CART_ATTEMPT_KEY)).not.toBeNull();
    expect(await loadCartAttempt(SCOPE)).toMatchObject({ cartCreateKey: 'key-1' });
  });

  test('TTL 이 지나면 폐기하고 null 을 반환한다', async () => {
    const past = Date.now() - CART_ATTEMPT_TTL_MS - 1000;
    await saveCartAttempt({ ...SCOPE, cartCreateKey: 'key-1', items: ITEMS }, () => past);

    const loaded = await loadCartAttempt(SCOPE);

    expect(loaded).toBeNull();
    expect(await AsyncStorage.getItem(CART_ATTEMPT_KEY)).toBeNull();
  });

  test('깨진 JSON 은 폐기한다', async () => {
    await AsyncStorage.setItem(CART_ATTEMPT_KEY, '{not json');

    expect(await loadCartAttempt(SCOPE)).toBeNull();
    expect(await AsyncStorage.getItem(CART_ATTEMPT_KEY)).toBeNull();
  });

  test('필수 값이 없으면 저장하지 않는다', async () => {
    expect(await saveCartAttempt({ ...SCOPE, cartCreateKey: '', items: ITEMS })).toBe(false);
    expect(await saveCartAttempt({ sessionId: '', proposalHash: 'h', cartCreateKey: 'k' })).toBe(false);
    expect(await AsyncStorage.getItem(CART_ATTEMPT_KEY)).toBeNull();
  });

  test('clearCartAttempt 로 정리된다', async () => {
    await saveCartAttempt({ ...SCOPE, cartCreateKey: 'key-1', items: ITEMS });
    await clearCartAttempt();
    expect(await loadCartAttempt(SCOPE)).toBeNull();
  });

  test('저장된 것이 없으면 null 을 반환한다', async () => {
    expect(await loadCartAttempt(SCOPE)).toBeNull();
  });
});
