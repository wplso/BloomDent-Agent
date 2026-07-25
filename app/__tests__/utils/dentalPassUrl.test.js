// __tests__/utils/dentalPassUrl.test.js
// Dental Pass 공개 링크 생성 규칙 테스트(순수 함수, 네트워크 0회).
// 테스트 값은 모두 명백한 가짜(*.invalid).

// react-native-config 는 ESM 으로 배포돼 Jest 가 그대로 파싱하지 못한다.
// 이 테스트는 config 를 인자로 주입해 검증하므로 빈 mock 이면 충분하다.
jest.mock('react-native-config', () => ({ __esModule: true, default: {} }));

import { buildDentalPassUrl, deriveOriginFromApiBaseUrl } from '../../src/utils/dentalPassUrl';

const SHARE_PATH = '/api/dental-pass/faketoken-invalid';

describe('deriveOriginFromApiBaseUrl', () => {
  test('origin 만 추출한다', () => {
    expect(deriveOriginFromApiBaseUrl('https://api.invalid/api')).toBe('https://api.invalid');
    expect(deriveOriginFromApiBaseUrl('http://10.0.2.2:3000/api')).toBe('http://10.0.2.2:3000');
    expect(deriveOriginFromApiBaseUrl('')).toBeNull();
    expect(deriveOriginFromApiBaseUrl(undefined)).toBeNull();
  });
});

describe('buildDentalPassUrl', () => {
  test('공개 HTTPS 주소가 설정되면 공유 가능하다', () => {
    const result = buildDentalPassUrl(SHARE_PATH, { DENTAL_PASS_PUBLIC_BASE_URL: 'https://pass.invalid' });
    expect(result).toEqual({ url: `https://pass.invalid${SHARE_PATH}`, shareable: true, reason: null });
  });

  test('끝의 슬래시를 중복시키지 않는다', () => {
    const result = buildDentalPassUrl(SHARE_PATH, { DENTAL_PASS_PUBLIC_BASE_URL: 'https://pass.invalid/' });
    expect(result.url).toBe(`https://pass.invalid${SHARE_PATH}`);
  });

  test('HTTP 주소는 공유를 막는다', () => {
    const result = buildDentalPassUrl(SHARE_PATH, { DENTAL_PASS_PUBLIC_BASE_URL: 'http://pass.invalid' });
    expect(result.shareable).toBe(false);
    expect(result.reason).toBe('INSECURE_SCHEME');
  });

  test('에뮬레이터/사설 주소는 공유를 막는다', () => {
    [
      'http://10.0.2.2:3000/api',
      'http://localhost:3000/api',
      'http://127.0.0.1:3000/api',
      'http://192.168.0.10:3000/api',
      'http://172.16.0.5:3000/api',
    ].forEach((apiBaseUrl) => {
      const result = buildDentalPassUrl(SHARE_PATH, { API_BASE_URL: apiBaseUrl });
      expect(result.shareable).toBe(false);
      expect(result.reason).toBe('LOCAL_ONLY');
    });
  });

  test('공개 주소가 로컬이어도 공유를 막는다', () => {
    const result = buildDentalPassUrl(SHARE_PATH, { DENTAL_PASS_PUBLIC_BASE_URL: 'https://localhost' });
    expect(result.shareable).toBe(false);
    expect(result.reason).toBe('LOCAL_ONLY');
  });

  test('API_BASE_URL 이 공인 HTTPS 면 유도해서 공유할 수 있다', () => {
    const result = buildDentalPassUrl(SHARE_PATH, { API_BASE_URL: 'https://api.invalid/api' });
    expect(result).toEqual({ url: `https://api.invalid${SHARE_PATH}`, shareable: true, reason: null });
  });

  test('DENTAL_PASS_PUBLIC_BASE_URL 이 API_BASE_URL 보다 우선한다', () => {
    const result = buildDentalPassUrl(SHARE_PATH, {
      DENTAL_PASS_PUBLIC_BASE_URL: 'https://pass.invalid',
      API_BASE_URL: 'https://api.invalid/api',
    });
    expect(result.url).toBe(`https://pass.invalid${SHARE_PATH}`);
  });

  test('설정이 없으면 URL 자체를 만들지 않는다', () => {
    expect(buildDentalPassUrl(SHARE_PATH, {})).toEqual({
      url: null, shareable: false, reason: 'MISSING_BASE_URL',
    });
  });

  test('잘못된 share_path 는 거부한다', () => {
    [null, undefined, '', 'api/dental-pass/x', 123].forEach((bad) => {
      const result = buildDentalPassUrl(bad, { DENTAL_PASS_PUBLIC_BASE_URL: 'https://pass.invalid' });
      expect(result.shareable).toBe(false);
      expect(result.url).toBeNull();
    });
  });
});
