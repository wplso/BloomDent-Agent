// __tests__/services/authService.test.js
// 로그인/회원가입/로그아웃의 토큰 저장 규약 테스트.
// 실제 로그인 API / Gemini / Shopify / Cloudinary 호출은 0회이며 모두 mock 이다.
// 테스트 값은 모두 명백한 가짜(*.invalid).

jest.mock('react-native-config', () => ({
  __esModule: true,
  default: { API_BASE_URL: 'https://api.invalid/api' },
}));


// api 모듈을 통째로 mock 해 네트워크를 완전히 차단한다.
jest.mock('../../src/services/api', () => ({
  __esModule: true,
  post: jest.fn(),
  get: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import Keychain from 'react-native-keychain';
import { getAccessToken, getRefreshToken, clearSecureTokens } from '../../src/services/secureTokenStore';
import { post } from '../../src/services/api';
import { login, register, logout } from '../../src/services/authService';

const FAKE_JWT = 'fakeheader.fakepayload.fakesignature-invalid';
const USER = { id: 4, username: 'e2e_tester', name: '테스터' };

const FAKE_REFRESH = 'fake-refresh-token-invalid';

const successPayload = (overrides = {}) => ({
  success: true,
  message: '로그인 성공',
  data: {
    user: USER,
    access_token: FAKE_JWT,
    refresh_token: FAKE_REFRESH,
    token_type: 'Bearer',
    expires_in: 1800,
    ...overrides,
  },
});

beforeEach(async () => {
  await AsyncStorage.clear();
  await clearSecureTokens();
  jest.clearAllMocks();
  // 기본은 정상 동작. 실패 주입이 필요한 테스트가 개별로 덮어쓴다.
  Keychain.setGenericPassword.mockImplementation(async (u, p, o = {}) => {
    Keychain.__store.set(o.service || 'default', { username: u, password: p });
    return true;
  });
});

describe('authService 토큰 저장', () => {
  test('로그인 성공 시 토큰은 보안 저장소에, user_id 는 AsyncStorage 에 저장한다', async () => {
    post.mockResolvedValueOnce(successPayload());

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(true);
    expect(await getAccessToken()).toBe(FAKE_JWT);
    expect(await getRefreshToken()).toBe(FAKE_REFRESH);
    expect(await AsyncStorage.getItem('user_id')).toBe('4');
    // 토큰이 AsyncStorage 평문으로 남으면 안 된다.
    expect(await AsyncStorage.getItem('access_token')).toBeNull();
  });

  test('access 와 refresh 는 한 번의 쓰기로 함께 저장된다(부분 저장 방지)', async () => {
    post.mockResolvedValueOnce(successPayload());

    await login('e2e_tester', 'pw');

    // 두 토큰이 하나의 service 에 한 번에 기록된다.
    expect(Keychain.setGenericPassword).toHaveBeenCalledTimes(1);
    const [, payload, options] = Keychain.setGenericPassword.mock.calls[0];
    expect(options.service).toBe('com.bloomdent.auth.tokens');
    expect(JSON.parse(payload)).toEqual({ access: FAKE_JWT, refresh: FAKE_REFRESH });
  });

  test('회원가입 성공 시에도 access_token 과 user_id 를 저장한다', async () => {
    post.mockResolvedValueOnce({
      success: true,
      message: '회원가입이 완료되었습니다.',
      data: { user: { id: 77 }, access_token: FAKE_JWT, token_type: 'Bearer', expires_in: 3600 },
    });

    const response = await register({ username: 'new_user', password: 'pw', name: '신규' });

    expect(response.success).toBe(true);
    expect(await getAccessToken()).toBe(FAKE_JWT);
    expect(await AsyncStorage.getItem('user_id')).toBe('77');
  });

  test('로그인 실패(401 throw)면 아무것도 저장하지 않는다', async () => {
    post.mockRejectedValueOnce({ status: 401, message: '아이디 또는 비밀번호가 일치하지 않습니다.' });

    await expect(login('e2e_tester', 'wrong')).rejects.toMatchObject({ status: 401 });

    expect(await AsyncStorage.getItem('access_token')).toBeNull();
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
    expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
  });

  test('회원가입 실패(409 throw)면 아무것도 저장하지 않는다', async () => {
    post.mockRejectedValueOnce({ status: 409, message: '이미 사용 중인 아이디입니다.' });

    await expect(register({ username: 'dup', password: 'pw', name: 'x' })).rejects.toMatchObject({ status: 409 });

    expect(await AsyncStorage.getItem('access_token')).toBeNull();
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
  });

  test('응답에 access_token 이 없으면 성공으로 취급하지 않고 저장도 하지 않는다', async () => {
    post.mockResolvedValueOnce({ success: true, message: 'ok', data: { user: USER } });

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(false);
    expect(response.error_code).toBe('AUTH_TOKEN_MISSING');
    expect(await AsyncStorage.getItem('access_token')).toBeNull();
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
  });

  test('user_id 가 0 이면 fallback 없이 실패하고 저장하지 않는다', async () => {
    post.mockResolvedValueOnce({
      success: true,
      data: { user: { id: 0 }, access_token: FAKE_JWT },
    });

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(false);
    expect(response.error_code).toBe('AUTH_USER_ID_INVALID');
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
    expect(await AsyncStorage.getItem('access_token')).toBeNull();
  });

  test('보안 저장소 저장이 실패하면 부분 저장을 남기지 않고 실패를 반환한다', async () => {
    Keychain.setGenericPassword.mockRejectedValueOnce(new Error('keystore unavailable'));
    post.mockResolvedValueOnce(successPayload());

    const response = await login('e2e_tester', 'pw');

    expect(response.success).toBe(false);
    expect(response.error_code).toBe('AUTH_SESSION_SAVE_FAILED');
    expect(await getAccessToken()).toBeNull();
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
  });

  test('기존에 남아 있던 잘못된 세션은 저장 실패 시 함께 제거된다', async () => {
    await AsyncStorage.setItem('user_id', '999');
    Keychain.setGenericPassword.mockRejectedValueOnce(new Error('keystore unavailable'));
    post.mockResolvedValueOnce(successPayload());

    await login('e2e_tester', 'pw');

    expect(await AsyncStorage.getItem('user_id')).toBeNull();
    expect(await getAccessToken()).toBeNull();
  });

  test('로그아웃하면 보안 저장소 토큰과 로컬 세션이 모두 삭제된다', async () => {
    post.mockResolvedValueOnce(successPayload());
    await login('e2e_tester', 'pw');
    expect(await getAccessToken()).toBe(FAKE_JWT);

    await logout();

    expect(await getAccessToken()).toBeNull();
    expect(await getRefreshToken()).toBeNull();
    expect(await AsyncStorage.getItem('user_id')).toBeNull();
    expect(await AsyncStorage.getItem('@user_data')).toBeNull();
    expect(await AsyncStorage.getItem('@auth_token')).toBeNull();
    expect(await AsyncStorage.getItem('@survey_completed')).toBeNull();
    // 채팅 Session 식별자도 함께 정리된다.
    expect(await AsyncStorage.getItem('agent_chat_session_v1')).toBeNull();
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
