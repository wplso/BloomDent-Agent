// __tests__/services/coreApiAuth.test.js
// Core API client 의 JWT 배선 / 만료 처리 / 레거시 토큰 폐기 테스트.
// 실제 네트워크 호출 0회 (fetch 는 전부 mock).
// 테스트 값은 모두 명백한 가짜(*.invalid).

jest.mock('react-native-config', () => ({
  __esModule: true,
  default: {
    API_BASE_URL: 'https://api.invalid/api',
    AGENT_DEMO_TOKEN: 'fake-demo-token-invalid',
    AGENT_DEMO_TOKEN_FALLBACK_ENABLED: 'false',
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import Config from 'react-native-config';
import { get, post, isPublicEndpoint } from '../../src/services/api';
import {
  getCoreAccessToken,
  getAgentAccessToken,
  purgeLegacyAuthToken,
  isAuthError,
} from '../../src/services/authToken';

const FAKE_JWT = 'fakeheader.fakepayload.fakesignature-invalid';

function mockFetchOnce({ ok = true, status = 200, json = { success: true, data: {} } }) {
  global.fetch = jest.fn().mockResolvedValueOnce({ ok, status, json: async () => json });
}

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  global.__DEV__ = true;
  Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'false';
  Config.AGENT_DEMO_TOKEN = 'fake-demo-token-invalid';
});

afterEach(() => {
  delete global.fetch;
});

describe('Core API JWT 배선', () => {
  test('보호된 endpoint 에 저장된 JWT 를 Authorization 헤더로 보낸다', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    mockFetchOnce({});

    await get('/users/4');

    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('https://api.invalid/api/users/4');
    expect(opts.headers.Authorization).toBe(`Bearer ${FAKE_JWT}`);
  });

  test('토큰이 없으면 보호된 endpoint 는 fetch 전에 차단된다', async () => {
    const fetchSpy = (global.fetch = jest.fn());

    await expect(get('/users/4')).rejects.toMatchObject({
      status: 401,
      error_code: 'AUTH_TOKEN_MISSING',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('공개 endpoint 는 토큰 없이도 요청을 보낸다', async () => {
    mockFetchOnce({});
    await post('/users/login', { username: 'x', password: 'y' });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  test('공개 endpoint 판정이 서버 분류와 일치한다', () => {
    ['/users/login', '/users/register', '/users/check-username?username=a', '/clinics/nearby?x=1',
     '/survey/start', '/survey/questions/3', '/scores/leaderboard', '/scores/categories',
     '/ai/today-tip', '/appointments/surveys/questions'].forEach((p) => {
      expect(isPublicEndpoint(p)).toBe(true);
    });
    ['/users/4', '/scores/user/4/chart', '/survey/submit', '/survey/responses/4',
     '/images/user/4/histories', '/ai/combined-analysis', '/survey-detail/history/4'].forEach((p) => {
      expect(isPublicEndpoint(p)).toBe(false);
    });
  });

  test('Authorization 헤더 외 body/query 로 토큰을 보내지 않는다', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    mockFetchOnce({});

    await post('/survey/submit', { session_id: 's1', answers: [] });

    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).not.toContain(FAKE_JWT);
    expect(opts.body).not.toContain(FAKE_JWT);
    expect(opts.body).not.toContain('access_token');
  });
});

describe('401 만료 처리', () => {
  test('401 응답이면 저장된 세션을 정리하고 error_code 를 전달한다', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    await AsyncStorage.setItem('user_id', '4');
    mockFetchOnce({
      ok: false,
      status: 401,
      json: { success: false, error_code: 'AUTH_TOKEN_EXPIRED', message: '인증 토큰이 만료되었습니다.' },
    });

    await expect(get('/users/4')).rejects.toMatchObject({
      status: 401,
      error_code: 'AUTH_TOKEN_EXPIRED',
    });

    expect(await AsyncStorage.getItem('access_token')).toBeNull();
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
  });

  test('401 이 아닌 오류는 세션을 지우지 않는다', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    mockFetchOnce({ ok: false, status: 500, json: { success: false, message: '서버 오류' } });

    await expect(get('/users/4')).rejects.toMatchObject({ status: 500 });
    expect(await AsyncStorage.getItem('access_token')).toBe(FAKE_JWT);
  });

  test('isAuthError 가 인증 오류를 식별한다', () => {
    expect(isAuthError({ status: 401 })).toBe(true);
    expect(isAuthError({ error_code: 'AUTH_TOKEN_EXPIRED' })).toBe(true);
    expect(isAuthError({ errorCode: 'AUTH_TOKEN_MISSING' })).toBe(true);
    expect(isAuthError({ status: 500 })).toBe(false);
    expect(isAuthError(null)).toBe(false);
  });
});

describe('토큰 출처 단일화', () => {
  test('Core 와 Agent 가 같은 access_token 을 쓴다', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    expect(await getCoreAccessToken()).toBe(FAKE_JWT);
    expect(await getAgentAccessToken()).toBe(FAKE_JWT);
  });

  test('Core 는 demo-token fallback 을 절대 쓰지 않는다', async () => {
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'true';
    global.__DEV__ = true;

    expect(await getCoreAccessToken()).toBeNull();
    // 같은 조건에서 Agent 만 fallback 을 허용한다.
    expect(await getAgentAccessToken()).toBe('fake-demo-token-invalid');
  });

  test('release 빌드에서는 Agent 도 fallback 을 쓰지 않는다', async () => {
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'true';
    global.__DEV__ = false;

    expect(await getAgentAccessToken()).toBeNull();
    global.__DEV__ = true;
  });
});

describe('레거시 토큰 처리', () => {
  test('@auth_token 을 access_token 으로 옮기지 않고 폐기한다', async () => {
    await AsyncStorage.setItem('@auth_token', 'legacy-token-invalid');

    const result = await purgeLegacyAuthToken();

    expect(result.removed).toBe(true);
    expect(await AsyncStorage.getItem('@auth_token')).toBeNull();
    expect(await AsyncStorage.getItem('access_token')).toBeNull();
  });

  test('레거시 키가 없으면 아무것도 하지 않는다', async () => {
    const result = await purgeLegacyAuthToken();
    expect(result.removed).toBe(false);
  });

  test('레거시 키 정리가 기존 access_token 세션을 건드리지 않는다', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    await AsyncStorage.setItem('user_id', '4');
    await AsyncStorage.setItem('@auth_token', 'legacy-token-invalid');

    await purgeLegacyAuthToken();

    expect(await AsyncStorage.getItem('access_token')).toBe(FAKE_JWT);
    expect(await AsyncStorage.getItem('user_id')).toBe('4');
  });

  test('레거시 값은 로그로 출력하지 않는다', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await AsyncStorage.setItem('@auth_token', 'legacy-token-invalid');

    await purgeLegacyAuthToken();

    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ');
    expect(logged).not.toContain('legacy-token-invalid');
    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});
