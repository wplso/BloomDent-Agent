// __tests__/services/coreApiAuth.test.js
// Core API client 의 JWT 배선 / 자동 refresh / 보안 저장소 / 레거시 마이그레이션 테스트.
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
import Keychain from 'react-native-keychain';
import Config from 'react-native-config';
import { get, post, isPublicEndpoint, isAutoRefreshExcluded } from '../../src/services/api';
import {
  getCoreAccessToken,
  getAgentAccessToken,
  getRefreshToken,
  purgeLegacyAuthToken,
  migrateLegacyTokens,
  refreshAccessToken,
  resetRefreshState,
  isAuthError,
} from '../../src/services/authToken';
import {
  saveAuthTokens,
  getAccessToken as getSecureAccess,
  clearSecureTokens,
} from '../../src/services/secureTokenStore';

const FAKE_JWT = 'fakeheader.fakepayload.fakesignature-invalid';
const FAKE_JWT_2 = 'newheader.newpayload.newsignature-invalid';
const FAKE_REFRESH = 'fake-refresh-token-invalid';
const FAKE_REFRESH_2 = 'rotated-refresh-token-invalid';

function jsonResponse({ ok = true, status = 200, json = { success: true, data: {} } } = {}) {
  return { ok, status, json: async () => json };
}

const UNAUTHORIZED = {
  ok: false,
  status: 401,
  json: async () => ({ success: false, error_code: 'AUTH_TOKEN_EXPIRED', message: '만료' }),
};

const REFRESH_OK = {
  ok: true,
  status: 200,
  json: async () => ({
    success: true,
    data: { access_token: FAKE_JWT_2, refresh_token: FAKE_REFRESH_2 },
  }),
};

beforeEach(async () => {
  await AsyncStorage.clear();
  await clearSecureTokens();
  jest.clearAllMocks();
  resetRefreshState();
  global.__DEV__ = true;
  Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'false';
  Config.AGENT_DEMO_TOKEN = 'fake-demo-token-invalid';
  Keychain.setGenericPassword.mockImplementation(async (u, p, o = {}) => {
    Keychain.__store.set(o.service || 'default', { username: u, password: p });
    return true;
  });
});

afterEach(() => {
  delete global.fetch;
});

describe('Core API JWT 배선', () => {
  test('보호된 endpoint 에 보안 저장소의 JWT 를 Authorization 헤더로 보낸다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest.fn().mockResolvedValueOnce(jsonResponse());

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
    global.fetch = jest.fn().mockResolvedValueOnce(jsonResponse());
    await post('/users/login', { username: 'x', password: 'y' });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  test('공개 endpoint 판정이 서버 분류와 일치한다', () => {
    [
      '/users/login', '/users/register', '/users/check-username?username=a',
      '/clinics/nearby?x=1', '/survey/start', '/survey/questions/3',
      '/scores/leaderboard', '/scores/categories', '/ai/today-tip',
      '/appointments/surveys/questions',
    ].forEach((p) => expect(isPublicEndpoint(p)).toBe(true));

    [
      '/users/4', '/scores/user/4/chart', '/survey/submit', '/survey/responses/4',
      '/images/user/4/histories', '/ai/combined-analysis', '/survey-detail/history/4',
    ].forEach((p) => expect(isPublicEndpoint(p)).toBe(false));
  });

  test('Authorization 헤더 외 body/query 로 토큰을 보내지 않는다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest.fn().mockResolvedValueOnce(jsonResponse());

    await post('/survey/submit', { session_id: 's1', answers: [] });

    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).not.toContain(FAKE_JWT);
    expect(opts.body).not.toContain(FAKE_JWT);
    expect(opts.body).not.toContain(FAKE_REFRESH);
  });
});

describe('자동 refresh', () => {
  test('401 이면 refresh 후 원래 요청을 1회 재시도한다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(UNAUTHORIZED)
      .mockResolvedValueOnce(REFRESH_OK)
      .mockResolvedValueOnce(jsonResponse({ json: { success: true, data: { id: 4 } } }));

    const result = await get('/users/4');

    expect(result.data.id).toBe(4);
    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(global.fetch.mock.calls[2][1].headers.Authorization).toBe(`Bearer ${FAKE_JWT_2}`);
    expect(await getSecureAccess()).toBe(FAKE_JWT_2);
    expect(await getRefreshToken()).toBe(FAKE_REFRESH_2);
  });

  test('refresh 요청은 refresh_token 만 보내고 Authorization 을 붙이지 않는다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(UNAUTHORIZED)
      .mockResolvedValueOnce(REFRESH_OK)
      .mockResolvedValueOnce(jsonResponse());

    await get('/users/4');

    const [url, opts] = global.fetch.mock.calls[1];
    expect(url).toBe('https://api.invalid/api/users/refresh');
    expect(opts.headers.Authorization).toBeUndefined();
    expect(JSON.parse(opts.body)).toEqual({ refresh_token: FAKE_REFRESH });
  });

  test('재시도도 401 이면 세션을 정리하고 더 재시도하지 않는다(무한 루프 없음)', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(UNAUTHORIZED)
      .mockResolvedValueOnce(REFRESH_OK)
      .mockResolvedValueOnce(UNAUTHORIZED);

    await expect(get('/users/4')).rejects.toMatchObject({ status: 401 });

    expect(global.fetch).toHaveBeenCalledTimes(3);
    expect(await getSecureAccess()).toBeNull();
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
  });

  test('refresh 자체가 실패하면 로그아웃 상태가 된다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(UNAUTHORIZED)
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ success: false }) });

    await expect(get('/users/4')).rejects.toMatchObject({ status: 401 });

    expect(await getSecureAccess()).toBeNull();
    expect(await getRefreshToken()).toBeNull();
  });

  test('refresh token 이 없으면 refresh 를 시도하지 않고 로그아웃한다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: null });
    global.fetch = jest.fn().mockResolvedValueOnce(UNAUTHORIZED);

    await expect(get('/users/4')).rejects.toMatchObject({ status: 401 });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(await getSecureAccess()).toBeNull();
  });

  test('동시에 여러 401 이 나도 refresh 요청은 1회만 나간다(single-flight)', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });

    let refreshCalls = 0;
    global.fetch = jest.fn(async (url, opts) => {
      if (String(url).endsWith('/users/refresh')) {
        refreshCalls += 1;
        return REFRESH_OK;
      }
      return opts.headers.Authorization === `Bearer ${FAKE_JWT_2}` ? jsonResponse() : UNAUTHORIZED;
    });

    await Promise.all([get('/users/4'), get('/scores/user/4/chart'), get('/images/user/4')]);

    expect(refreshCalls).toBe(1);
  });

  test('refresh / logout endpoint 자체는 자동 refresh 대상에서 제외된다', () => {
    expect(isAutoRefreshExcluded('/users/refresh')).toBe(true);
    expect(isAutoRefreshExcluded('/users/logout')).toBe(true);
    expect(isAutoRefreshExcluded('/users/4')).toBe(false);
  });

  test('401 이 아닌 오류는 세션을 지우지 않는다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ success: false, message: '서버 오류' }),
    });

    await expect(get('/users/4')).rejects.toMatchObject({ status: 500 });
    expect(await getSecureAccess()).toBe(FAKE_JWT);
  });

  test('refreshAccessToken 은 토큰 값을 로그로 출력하지 않는다', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    global.fetch = jest.fn().mockResolvedValueOnce(REFRESH_OK);

    await refreshAccessToken();

    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ');
    expect(logged).not.toContain(FAKE_REFRESH);
    expect(logged).not.toContain(FAKE_JWT_2);
    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  test('isAuthError 가 인증 오류를 식별한다', () => {
    expect(isAuthError({ status: 401 })).toBe(true);
    expect(isAuthError({ error_code: 'AUTH_TOKEN_EXPIRED' })).toBe(true);
    expect(isAuthError({ errorCode: 'AUTH_TOKEN_MISSING' })).toBe(true);
    expect(isAuthError({ status: 500 })).toBe(false);
    expect(isAuthError(null)).toBe(false);
  });
});

describe('보안 저장소', () => {
  test('토큰은 AsyncStorage 가 아니라 Keychain 에 저장된다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });

    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
    const [, payload, options] = Keychain.setGenericPassword.mock.calls[0];
    expect(options.service).toBe('com.bloomdent.auth.tokens');
    expect(JSON.parse(payload)).toEqual({ access: FAKE_JWT, refresh: FAKE_REFRESH });
    const keys = await AsyncStorage.getAllKeys();
    const dump = JSON.stringify(await AsyncStorage.multiGet(keys));
    expect(dump).not.toContain(FAKE_JWT);
  });

  test('access token 이 비면 저장하지 않는다(부분 저장 금지)', async () => {
    expect(await saveAuthTokens({ accessToken: '', refreshToken: FAKE_REFRESH })).toBe(false);
    expect(await getSecureAccess()).toBeNull();
  });

  test('저장된 값이 깨져 있으면 null 을 반환한다', async () => {
    Keychain.__store.set('com.bloomdent.auth.tokens', { username: 'x', password: '{broken' });
    expect(await getSecureAccess()).toBeNull();
    expect(await getRefreshToken()).toBeNull();
  });

  test('clearSecureTokens 로 모두 제거된다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    await clearSecureTokens();
    expect(await getSecureAccess()).toBeNull();
    expect(await getRefreshToken()).toBeNull();
  });
});

describe('토큰 출처 단일화', () => {
  test('Core 와 Agent 가 같은 access token 을 쓴다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT, refreshToken: FAKE_REFRESH });
    expect(await getCoreAccessToken()).toBe(FAKE_JWT);
    expect(await getAgentAccessToken()).toBe(FAKE_JWT);
  });

  test('Core 는 demo-token fallback 을 절대 쓰지 않는다', async () => {
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'true';
    global.__DEV__ = true;

    expect(await getCoreAccessToken()).toBeNull();
    expect(await getAgentAccessToken()).toBe('fake-demo-token-invalid');
  });

  test('release 빌드에서는 Agent 도 fallback 을 쓰지 않는다', async () => {
    Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED = 'true';
    global.__DEV__ = false;

    expect(await getAgentAccessToken()).toBeNull();
    global.__DEV__ = true;
  });
});

describe('레거시 토큰 마이그레이션', () => {
  test('@auth_token 은 옮기지 않고 폐기한다', async () => {
    await AsyncStorage.setItem('@auth_token', 'legacy-token-invalid');

    const result = await purgeLegacyAuthToken();

    expect(result.removed).toBe(true);
    expect(await AsyncStorage.getItem('@auth_token')).toBeNull();
    expect(await getSecureAccess()).toBeNull();
  });

  test('AsyncStorage 의 access_token 을 보안 저장소로 1회 이전한다', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);

    const result = await migrateLegacyTokens();

    expect(result.migrated).toBe(true);
    expect(await getSecureAccess()).toBe(FAKE_JWT);
    expect(await AsyncStorage.getItem('access_token')).toBeNull();
  });

  test('이전에 실패하면 원본을 지우지 않는다(토큰 유실 방지)', async () => {
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    Keychain.setGenericPassword.mockRejectedValueOnce(new Error('keystore unavailable'));

    const result = await migrateLegacyTokens();

    expect(result.migrated).toBe(false);
    expect(result.reason).toBe('SAVE_FAILED');
    expect(await AsyncStorage.getItem('access_token')).toBe(FAKE_JWT);
  });

  test('보안 저장소에 이미 토큰이 있으면 덮어쓰지 않는다', async () => {
    await saveAuthTokens({ accessToken: FAKE_JWT_2, refreshToken: FAKE_REFRESH_2 });
    await AsyncStorage.setItem('access_token', FAKE_JWT);

    const result = await migrateLegacyTokens();

    expect(result.migrated).toBe(false);
    expect(result.reason).toBe('ALREADY_SECURE');
    expect(await getSecureAccess()).toBe(FAKE_JWT_2);
    expect(await AsyncStorage.getItem('access_token')).toBeNull();
  });

  test('옮길 것이 없으면 아무것도 하지 않는다', async () => {
    const result = await migrateLegacyTokens();
    expect(result.migrated).toBe(false);
    expect(result.reason).toBe('NOTHING_TO_MIGRATE');
  });

  test('마이그레이션 중 토큰 값을 로그로 출력하지 않는다', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await AsyncStorage.setItem('access_token', FAKE_JWT);
    await AsyncStorage.setItem('@auth_token', 'legacy-token-invalid');

    await purgeLegacyAuthToken();
    await migrateLegacyTokens();

    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ');
    expect(logged).not.toContain(FAKE_JWT);
    expect(logged).not.toContain('legacy-token-invalid');
    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});
