// __tests__/services/authService.test.js
// 로그인/회원가입/로그아웃의 토큰 저장 규약 테스트.
// 실제 로그인 API / Gemini / Shopify / Cloudinary 호출은 0회이며 모두 mock 이다.
// 테스트 값은 모두 명백한 가짜(*.invalid).

jest.mock('react-native-config', () => ({
  __esModule: true,
  default: { API_BASE_URL: 'https://api.invalid/api' },
}));

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map();
  const fail = { multiSet: false };
  return {
    __esModule: true,
    default: {
      __store: store,
      __fail: fail,
      getItem: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
      setItem: jest.fn(async (key, value) => { store.set(key, value); }),
      removeItem: jest.fn(async (key) => { store.delete(key); }),
      multiSet: jest.fn(async (pairs) => {
        if (fail.multiSet) throw new Error('quota exceeded');
        pairs.forEach(([k, v]) => store.set(k, v));
      }),
      multiRemove: jest.fn(async (keys) => { keys.forEach((k) => store.delete(k)); }),
    },
  };
});

// api 모듈을 통째로 mock 해 네트워크를 완전히 차단한다.
jest.mock('../../src/services/api', () => ({
  __esModule: true,
  post: jest.fn(),
  get: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { post } from '../../src/services/api';
import { login, register, logout } from '../../src/services/authService';

const FAKE_JWT = 'fakeheader.fakepayload.fakesignature-invalid';
const USER = { id: 4, username: 'e2e_tester', name: '테스터' };

const successPayload = (overrides = {}) => ({
  success: true,
  message: '로그인 성공',
  data: { user: USER, access_token: FAKE_JWT, token_type: 'Bearer', expires_in: 3600, ...overrides },
});

beforeEach(() => {
  AsyncStorage.__store.clear();
  AsyncStorage.__fail.multiSet = false;
  jest.clearAllMocks();
});

describe('authService 토큰 저장', () => {
  test('로그인 성공 시 access_token 과 user_id 를 저장한다', async () => {
    post.mockResolvedValueOnce(successPayload());

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(true);
    expect(AsyncStorage.__store.get('access_token')).toBe(FAKE_JWT);
    expect(AsyncStorage.__store.get('user_id')).toBe('4');
  });

  test('로그인 시 토큰과 user_id 는 한 번의 multiSet 으로 함께 저장된다(부분 저장 방지)', async () => {
    post.mockResolvedValueOnce(successPayload());

    await login('e2e_tester', 'pw');

    expect(AsyncStorage.multiSet).toHaveBeenCalledTimes(1);
    expect(AsyncStorage.multiSet.mock.calls[0][0]).toEqual([
      ['access_token', FAKE_JWT],
      ['user_id', '4'],
    ]);
  });

  test('회원가입 성공 시에도 access_token 과 user_id 를 저장한다', async () => {
    post.mockResolvedValueOnce({
      success: true,
      message: '회원가입이 완료되었습니다.',
      data: { user: { id: 77 }, access_token: FAKE_JWT, token_type: 'Bearer', expires_in: 3600 },
    });

    const response = await register({ username: 'new_user', password: 'pw', name: '신규' });

    expect(response.success).toBe(true);
    expect(AsyncStorage.__store.get('access_token')).toBe(FAKE_JWT);
    expect(AsyncStorage.__store.get('user_id')).toBe('77');
  });

  test('로그인 실패(401 throw)면 아무것도 저장하지 않는다', async () => {
    post.mockRejectedValueOnce({ status: 401, message: '아이디 또는 비밀번호가 일치하지 않습니다.' });

    await expect(login('e2e_tester', 'wrong')).rejects.toMatchObject({ status: 401 });

    expect(AsyncStorage.__store.has('access_token')).toBe(false);
    expect(AsyncStorage.__store.has('user_id')).toBe(false);
    expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
  });

  test('회원가입 실패(409 throw)면 아무것도 저장하지 않는다', async () => {
    post.mockRejectedValueOnce({ status: 409, message: '이미 사용 중인 아이디입니다.' });

    await expect(register({ username: 'dup', password: 'pw', name: 'x' })).rejects.toMatchObject({ status: 409 });

    expect(AsyncStorage.__store.has('access_token')).toBe(false);
    expect(AsyncStorage.__store.has('user_id')).toBe(false);
  });

  test('응답에 access_token 이 없으면 성공으로 취급하지 않고 저장도 하지 않는다', async () => {
    post.mockResolvedValueOnce({ success: true, message: 'ok', data: { user: USER } });

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(false);
    expect(response.error_code).toBe('AUTH_TOKEN_MISSING');
    expect(AsyncStorage.__store.has('access_token')).toBe(false);
    expect(AsyncStorage.__store.has('user_id')).toBe(false);
  });

  test('user_id 가 0 이면 fallback 없이 실패하고 저장하지 않는다', async () => {
    post.mockResolvedValueOnce({
      success: true,
      data: { user: { id: 0 }, access_token: FAKE_JWT },
    });

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(false);
    expect(response.error_code).toBe('AUTH_USER_ID_INVALID');
    expect(AsyncStorage.__store.has('user_id')).toBe(false);
    expect(AsyncStorage.__store.has('access_token')).toBe(false);
  });

  test('저장이 실패하면 부분 저장을 남기지 않고 실패를 반환한다', async () => {
    AsyncStorage.__fail.multiSet = true;
    post.mockResolvedValueOnce(successPayload());

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(false);
    expect(response.error_code).toBe('AUTH_SESSION_SAVE_FAILED');
    expect(AsyncStorage.__store.has('access_token')).toBe(false);
    expect(AsyncStorage.__store.has('user_id')).toBe(false);
  });

  test('기존에 남아 있던 잘못된 토큰은 저장 실패 시 함께 제거된다', async () => {
    AsyncStorage.__store.set('access_token', 'stale-token-invalid');
    AsyncStorage.__store.set('user_id', '999');
    AsyncStorage.__fail.multiSet = true;
    post.mockResolvedValueOnce(successPayload());

    await login('e2e_tester', 'pw');

    expect(AsyncStorage.__store.has('access_token')).toBe(false);
    expect(AsyncStorage.__store.has('user_id')).toBe(false);
  });

  test('로그아웃하면 access_token 과 user_id 가 모두 삭제된다', async () => {
    post.mockResolvedValueOnce(successPayload());
    await login('e2e_tester', 'pw');
    expect(AsyncStorage.__store.has('access_token')).toBe(true);

    await logout();

    expect(AsyncStorage.__store.has('access_token')).toBe(false);
    expect(AsyncStorage.__store.has('user_id')).toBe(false);
    expect(AsyncStorage.__store.has('@user_data')).toBe(false);
    expect(AsyncStorage.__store.has('@auth_token')).toBe(false);
    expect(AsyncStorage.__store.has('@survey_completed')).toBe(false);
  });

  test('토큰 값을 로그로 출력하지 않는다', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    post.mockResolvedValueOnce(successPayload());

    await login('e2e_tester', 'pw');
    await logout();

    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ');
    expect(logged).not.toContain(FAKE_JWT);

    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});
