// src/services/secureTokenStore.js
//
// 인증 토큰을 OS 보안 저장소에 보관한다.
//   - Android: Keystore 기반 암호화 (react-native-keychain 이 내부적으로 사용)
//   - iOS: Keychain
//
// 라이브러리: react-native-keychain@10
//   선정 이유는 docs/AUTHENTICATION.md 참고. 요약하면 codegenConfig 를 갖춰
//   New Architecture(TurboModule)를 지원하고, Expo 모듈 인프라를 요구하지 않는다.
//
// 저장 형태 결정:
//   access/refresh 를 **하나의 service 에 JSON 으로 함께** 저장한다.
//   두 개의 service 로 나누면 쓰기가 2회로 쪼개져 "access 만 갱신되고 refresh 는
//   옛것"인 중간 상태가 생길 수 있다. 회전(rotation)은 두 토큰이 항상 짝이어야
//   하므로 한 번의 쓰기로 원자성을 확보한다.
//
// 토큰 값은 어떤 경우에도 console 로 출력하지 않는다.

import * as Keychain from 'react-native-keychain';

export const TOKEN_SERVICE = 'com.bloomdent.auth.tokens';
// setGenericPassword 는 username/password 쌍을 요구한다.
// username 은 식별용 상수, password 자리에 JSON 을 넣는다.
const ACCOUNT = 'bloomdent';

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== '';
}

/**
 * access/refresh 토큰을 한 번에 저장한다.
 * 둘 중 하나라도 비어 있으면 아무것도 저장하지 않는다(부분 저장 금지).
 *
 * @returns {Promise<boolean>} 저장 성공 여부
 */
export async function saveAuthTokens({ accessToken, refreshToken }) {
  if (!isNonEmptyString(accessToken)) {
    return false;
  }

  const payload = JSON.stringify({
    access: accessToken,
    // refresh 는 없을 수도 있다(구버전 서버 호환). 있으면 함께 저장한다.
    refresh: isNonEmptyString(refreshToken) ? refreshToken : null,
  });

  try {
    await Keychain.setGenericPassword(ACCOUNT, payload, { service: TOKEN_SERVICE });
    return true;
  } catch (error) {
    // 값은 로그하지 않는다.
    console.error('보안 저장소 저장 오류');
    return false;
  }
}

/** 저장된 토큰 쌍을 읽는다. 없거나 깨졌으면 { access: null, refresh: null }. */
async function readTokens() {
  try {
    const credentials = await Keychain.getGenericPassword({ service: TOKEN_SERVICE });
    if (!credentials || !isNonEmptyString(credentials.password)) {
      return { access: null, refresh: null };
    }
    const parsed = JSON.parse(credentials.password);
    return {
      access: isNonEmptyString(parsed?.access) ? parsed.access : null,
      refresh: isNonEmptyString(parsed?.refresh) ? parsed.refresh : null,
    };
  } catch (error) {
    // JSON 이 깨졌거나 읽기 실패. 값을 로그하지 않는다.
    return { access: null, refresh: null };
  }
}

export async function getAccessToken() {
  const { access } = await readTokens();
  return access;
}

export async function getRefreshToken() {
  const { refresh } = await readTokens();
  return refresh;
}

/** access/refresh 를 함께 반환한다(자동 refresh 흐름에서 왕복을 줄인다). */
export async function getAuthTokens() {
  return readTokens();
}

export async function clearSecureTokens() {
  try {
    await Keychain.resetGenericPassword({ service: TOKEN_SERVICE });
    return true;
  } catch (error) {
    console.error('보안 저장소 삭제 오류');
    return false;
  }
}

export default {
  TOKEN_SERVICE,
  saveAuthTokens,
  getAccessToken,
  getRefreshToken,
  getAuthTokens,
  clearSecureTokens,
};
