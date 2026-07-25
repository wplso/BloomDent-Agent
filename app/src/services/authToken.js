// src/services/authToken.js
//
// Core API 와 Agent API 가 **같은 access token 을 같은 방식으로** 얻도록 하는
// 단일 창구. 요청마다 토큰 출처가 갈라지지 않게 하기 위해 모든 API client 는
// 여기서만 토큰을 가져온다.
//
// - Core API: getCoreAccessToken()  — JWT 만. demo-token fallback 없음.
// - Agent API: getAgentAccessToken() — JWT 우선, 개발 fallback 은 명시 조건에서만.
// - 토큰 값은 어떤 함수에서도 로그로 출력하지 않는다.

import Config from 'react-native-config';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAccessToken, clearAuthSession, LEGACY_AUTH_TOKEN_KEY } from '../utils/storage';

// __DEV__ 는 RN 전역이지만 순수 Node 테스트 환경에는 없을 수 있다.
function isDevBuild() {
  return typeof __DEV__ !== 'undefined' && __DEV__ === true;
}

function isDemoFallbackEnabled() {
  return isDevBuild() && Config && Config.AGENT_DEMO_TOKEN_FALLBACK_ENABLED === 'true';
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Core API 용 토큰. 로그인/회원가입으로 받은 JWT 만 쓴다.
 * 개발용 demo-token 은 Agent 계층 전용이므로 여기서는 절대 쓰지 않는다.
 * @returns {Promise<string|null>}
 */
export async function getCoreAccessToken() {
  try {
    const stored = await getAccessToken();
    return isNonEmptyString(stored) ? stored : null;
  } catch (error) {
    return null;
  }
}

/**
 * Agent API 용 토큰.
 *   1) 저장된 JWT access_token (기본 경로 — Core API 와 동일한 토큰)
 *   2) __DEV__ 이고 AGENT_DEMO_TOKEN_FALLBACK_ENABLED === 'true' 일 때만
 *      Config.AGENT_DEMO_TOKEN
 * release 빌드에서는 2)가 절대 동작하지 않는다.
 * @returns {Promise<string|null>}
 */
export async function getAgentAccessToken() {
  const jwt = await getCoreAccessToken();
  if (jwt) return jwt;

  if (isDemoFallbackEnabled() && isNonEmptyString(Config.AGENT_DEMO_TOKEN)) {
    return Config.AGENT_DEMO_TOKEN;
  }
  return null;
}

/**
 * 레거시 토큰 키(@auth_token) 정리.
 *
 * 정책 — 값을 access_token 으로 "마이그레이션하지 않고 폐기"한다:
 *   - 이 키에 값을 쓰는 코드(storage.setToken)는 앱 어디에서도 호출된 적이 없다.
 *     로그인/회원가입은 이 키를 건드리지 않았으므로 실사용자 단말에 유효한 값이
 *     들어 있을 수 없다.
 *   - 설령 값이 있더라도 그것은 이 백엔드가 발급한 JWT 가 아니다. 서버에 보내면
 *     AUTH_TOKEN_INVALID 로 거부될 뿐이므로 옮길 이유가 없다.
 *   - 두 키를 병행 지원하면 "어느 토큰이 쓰였는지" 알 수 없는 상태가 영구화된다.
 *
 * 따라서 발견 즉시 제거만 하고 세션 상태는 건드리지 않는다(이미 로그인한
 * 사용자를 강제 로그아웃시키지 않는다).
 *
 * @returns {Promise<{ removed: boolean }>}
 */
export async function purgeLegacyAuthToken() {
  try {
    const legacy = await AsyncStorage.getItem(LEGACY_AUTH_TOKEN_KEY);
    if (legacy === null) {
      return { removed: false };
    }
    // 값은 읽기만 하고 절대 로그하거나 다른 키로 옮기지 않는다.
    await AsyncStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
    return { removed: true };
  } catch (error) {
    return { removed: false };
  }
}

/**
 * access token 이 만료/무효로 판정됐을 때 로컬 세션을 정리한다.
 * 화면 이동은 호출한 쪽(App/화면)이 결정한다.
 */
export async function handleExpiredSession() {
  await clearAuthSession();
}

/** 인증 오류 여부 판정. 서버가 내려주는 error_code 를 기준으로 한다. */
export const AUTH_ERROR_CODES = ['AUTH_TOKEN_MISSING', 'AUTH_TOKEN_INVALID', 'AUTH_TOKEN_EXPIRED'];

export function isAuthError(error) {
  if (!error) return false;
  if (error.status === 401) return true;
  const code = error.errorCode || error.error_code || (error.data && error.data.error_code);
  return AUTH_ERROR_CODES.includes(code);
}

export default {
  getCoreAccessToken,
  getAgentAccessToken,
  purgeLegacyAuthToken,
  handleExpiredSession,
  isAuthError,
};
