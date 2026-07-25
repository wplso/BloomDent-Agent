// __tests__/services/agentService.test.js
// agentService 단위 테스트 (fetch mock 기반, 실제 네트워크/Secret 없음).
// 테스트 값은 모두 명백한 가짜(*.invalid).
//
// 플랫폼 안정화 v1: 인증은 "AsyncStorage 의 JWT access_token" 이 기본 경로이고,
// Config.AGENT_DEMO_TOKEN 은 __DEV__ + AGENT_DEMO_TOKEN_FALLBACK_ENABLED='true'
// 일 때만 쓰이는 개발 fallback 이다.
jest.mock('react-native-config', () => ({
  __esModule: true,
  default: {
    AGENT_DEMO_TOKEN: 'fake-demo-token-invalid',
    AGENT_DEMO_TOKEN_FALLBACK_ENABLED: 'false',
    API_BASE_URL: 'https://api.invalid/api',
  },
}));

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map();
  return {
    __esModule: true,
    default: {
      __store: store,
      getItem: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
      setItem: jest.fn(async (key, value) => { store.set(key, value); }),
      removeItem: jest.fn(async (key) => { store.delete(key); }),
      multiSet: jest.fn(async (pairs) => { pairs.forEach(([k, v]) => store.set(k, v)); }),
      multiRemove: jest.fn(async (keys) => { keys.forEach((k) => store.delete(k)); }),
    },
  };
});

import Config from 'react-native-config';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createSession,
  getProductRecommendations,
  createShopifyCart,
} from '../../src/services/agentService';

// 명백한 가짜 JWT(서명 검증 대상이 아님 — 앱은 토큰을 해석하지 않는다).
const FAKE_JWT = 'fakeheader.fakepayload.fakesignature-invalid';
const FAKE_DEMO_TOKEN = 'fake-demo-token-invalid';

function mockFetchOnce({ ok = true, status = 200, json }) {
  global.fetch = jest.fn().mockResolvedValueOnce({
    ok,
    status,
    json: async () => json,
  });
}

beforeEach(async () => {
  AsyncStorage.__store.clear();
  await AsyncStorage.setItem('access_token', FAKE_JWT);
  Config.AGENT_DEMO_TOKEN = FAKE_DEMO_TOKEN;
  Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'false';
});

afterEach(() => {
  jest.restoreAllMocks();
  delete global.fetch;
});

describe('agentService', () => {
  test('createSession: Authorization Bearer + Idempotency-Key, user_id 미전송, data 언랩', async () => {
    mockFetchOnce({ json: { success: true, data: { status: 'ready', session_id: 'sess.invalid' } } });

    const data = await createSession(
      { history_id: 'hist-1', survey_session_id: 'surv-1' },
      'idem-session-1',
    );
    expect(data).toEqual({ status: 'ready', session_id: 'sess.invalid' });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('https://api.invalid/api/agent/sessions');
    expect(opts.method).toBe('POST');
    expect(opts.headers.Authorization).toBe(`Bearer ${FAKE_JWT}`);
    expect(opts.headers['Idempotency-Key']).toBe('idem-session-1');

    const body = JSON.parse(opts.body);
    expect(body).toEqual({ history_id: 'hist-1', survey_session_id: 'surv-1' });
    expect('user_id' in body).toBe(false);
    expect(JSON.stringify(global.fetch.mock.calls[0])).not.toContain('user_id');
  });

  test('createSession: survey_session_id 없으면 body에 포함하지 않음', async () => {
    mockFetchOnce({ json: { success: true, data: { status: 'ready', session_id: 's' } } });
    await createSession({ history_id: 'hist-1' }, 'k');
    const body = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(body).toEqual({ history_id: 'hist-1' });
  });

  test('getProductRecommendations: GET + Authorization, data 언랩', async () => {
    mockFetchOnce({ json: { success: true, data: { items: [], proposal_hash: 'abc' } } });
    const data = await getProductRecommendations('sess.invalid');
    expect(data).toEqual({ items: [], proposal_hash: 'abc' });
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('https://api.invalid/api/agent/sessions/sess.invalid/product-recommendations');
    expect(opts.method).toBe('GET');
    expect(opts.headers.Authorization).toBe(`Bearer ${FAKE_JWT}`);
  });

  test('createShopifyCart: Idempotency-Key + product_key/quantity만, display_name/user_id 미전송', async () => {
    mockFetchOnce({
      json: { success: true, data: { status: 'succeeded', checkout_url: 'https://checkout.invalid/x' } },
    });
    await createShopifyCart(
      'sess.invalid',
      {
        proposal_hash: 'p'.repeat(64),
        items: [{ product_key: 'TOOTHBRUSH_SOFT', quantity: 1, display_name: '부드러운 칫솔' }],
      },
      'idem-cart-1',
    );
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('https://api.invalid/api/agent/sessions/sess.invalid/shopify-cart');
    expect(opts.headers['Idempotency-Key']).toBe('idem-cart-1');
    expect(opts.headers.Authorization).toBe(`Bearer ${FAKE_JWT}`);

    const body = JSON.parse(opts.body);
    expect(body.confirmed).toBe(true);
    expect(body.proposal_hash).toBe('p'.repeat(64));
    expect(body.items).toEqual([{ product_key: 'TOOTHBRUSH_SOFT', quantity: 1 }]);
    expect(JSON.stringify(body)).not.toContain('display_name');
    expect(JSON.stringify(body)).not.toContain('user_id');
  });

  test('실패 envelope의 error_code 보존', async () => {
    mockFetchOnce({
      ok: false,
      status: 409,
      json: { success: false, error_code: 'PRODUCT_PROPOSAL_STALE', message: '변경됨', cart_request_id: 'cr-1' },
    });
    await expect(
      createShopifyCart('s', { proposal_hash: 'x', items: [] }, 'k'),
    ).rejects.toMatchObject({ status: 409, errorCode: 'PRODUCT_PROPOSAL_STALE', cartRequestId: 'cr-1' });
  });

  test('AbortError → AGENT_TIMEOUT(408)', async () => {
    global.fetch = jest.fn().mockRejectedValueOnce(
      Object.assign(new Error('aborted'), { name: 'AbortError' }),
    );
    await expect(getProductRecommendations('s')).rejects.toMatchObject({
      status: 408,
      errorCode: 'AGENT_TIMEOUT',
    });
  });

  test('네트워크 오류 → NETWORK_ERROR, Cart POST 자동 retry 0회 (fetch 1회)', async () => {
    global.fetch = jest.fn().mockRejectedValueOnce(new Error('Network request failed'));
    await expect(
      createShopifyCart('s', { proposal_hash: 'x', items: [{ product_key: 'A', quantity: 1 }] }, 'k'),
    ).rejects.toMatchObject({ status: 0, errorCode: 'NETWORK_ERROR' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  // --- 인증 우선순위 -------------------------------------------------------
  test('저장된 JWT 가 Config 데모 토큰보다 항상 우선한다', async () => {
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'true';
    global.__DEV__ = true;
    mockFetchOnce({ json: { success: true, data: {} } });

    await getProductRecommendations('s');

    const [, opts] = global.fetch.mock.calls[0];
    expect(opts.headers.Authorization).toBe(`Bearer ${FAKE_JWT}`);
    expect(opts.headers.Authorization).not.toContain(FAKE_DEMO_TOKEN);
  });

  test('JWT 가 없고 개발 fallback 이 켜져 있으면 데모 토큰을 쓴다', async () => {
    await AsyncStorage.removeItem('access_token');
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'true';
    global.__DEV__ = true;
    mockFetchOnce({ json: { success: true, data: {} } });

    await getProductRecommendations('s');

    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${FAKE_DEMO_TOKEN}`);
  });

  test('개발 fallback 스위치가 꺼져 있으면 데모 토큰을 쓰지 않고 요청 자체를 막는다', async () => {
    await AsyncStorage.removeItem('access_token');
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'false';
    global.__DEV__ = true;
    const fetchSpy = (global.fetch = jest.fn());

    await expect(createSession({ history_id: 'h' }, 'k')).rejects.toMatchObject({
      errorCode: 'AUTH_TOKEN_MISSING',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('release 빌드(__DEV__=false)에서는 데모 토큰 fallback 이 동작하지 않는다', async () => {
    await AsyncStorage.removeItem('access_token');
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'true';
    global.__DEV__ = false;
    const fetchSpy = (global.fetch = jest.fn());

    await expect(createShopifyCart('s', { proposal_hash: 'x', items: [] }, 'k')).rejects.toMatchObject({
      errorCode: 'AUTH_TOKEN_MISSING',
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    global.__DEV__ = true;
  });

  test('토큰이 전혀 없으면 네트워크 요청 0회 + AUTH_TOKEN_MISSING + 값 로그 0회', async () => {
    await AsyncStorage.removeItem('access_token');
    delete Config.AGENT_DEMO_TOKEN;
    const fetchSpy = (global.fetch = jest.fn());
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(createSession({ history_id: 'h' }, 'k')).rejects.toMatchObject({
      errorCode: 'AUTH_TOKEN_MISSING',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(errSpy).not.toHaveBeenCalled();
  });

  test('Authorization 헤더 외 body/query 로 토큰이나 user_id 를 보내지 않는다', async () => {
    mockFetchOnce({ json: { success: true, data: {} } });
    await createSession({ history_id: 'h' }, 'k');

    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).not.toContain(FAKE_JWT);
    expect(url).not.toContain('token');
    expect(url).not.toContain('user_id');
    expect(opts.body).not.toContain(FAKE_JWT);
    expect(opts.body).not.toContain('user_id');
    expect(Object.keys(opts.headers)).toEqual(
      expect.arrayContaining(['Accept', 'Authorization', 'Content-Type']),
    );
  });

  test('토큰 값을 로그하지 않는다', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockFetchOnce({ json: { success: true, data: {} } });
    await getProductRecommendations('s');
    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ');
    expect(logged).not.toContain(FAKE_JWT);
    expect(logged).not.toContain(FAKE_DEMO_TOKEN);
  });
});
