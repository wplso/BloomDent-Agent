// src/services/authToken.js
//
// Core API 와 Agent API 가 **같은 토큰을 같은 방식으로** 얻도록 하는 단일 창구.
// 요청마다 토큰 출처가 갈리지 않게 하기 위해 모든 API client 는 여기서만
// 토큰을 가져온다.
//
// 저장 위치:
//   - access / refresh 토큰 → OS 보안 저장소(services/secureTokenStore.js)
//   - user_id 등 비민감 값   → AsyncStorage(utils/storage.js)
//
// 자동 refresh:
//   401 AUTH_TOKEN_EXPIRED 를 받으면 refresh 토큰으로 1회 갱신한다.
//   동시에 여러 요청이 401 을 받아도 refresh 요청은 **1회만** 나가고(single-flight)
//   대기 중인 요청들은 같은 결과를 공유한다.
//
// 토큰 값은 어떤 함수에서도 로그로 출력하지 않는다.

import Config from 'react-native-config';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearAuthSession, LEGACY_AUTH_TOKEN_KEY, ACCESS_TOKEN_KEY } from '../utils/storage';
import {
  saveAuthTokens,
  getAccessToken as getSecureAccessToken,
  getRefreshToken as getSecureRefreshToken,
  clearSecureTokens,
} from './secureTokenStore';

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
 * 로그인/회원가입/refresh 응답의 토큰을 보안 저장소에 저장한다.
 * @returns {Promise<boolean>}
 */
export async function persistTokens({ accessToken, refreshToken }) {
  return saveAuthTokens({ accessToken, refreshToken });
}

/**
 * Core API 용 토큰. 로그인/회원가입으로 받은 JWT 만 쓴다.
 * 개발용 demo-token 은 Agent 계층 전용이므로 여기서는 절대 쓰지 않는다.
 * @returns {Promise<string|null>}
 */
export async function getCoreAccessToken() {
  try {
    return await getSecureAccessToken();
  } catch (error) {
    return null;
  }
}

/**
 * Agent API 용 토큰.
 *   1) 보안 저장소의 JWT access token (Core 와 동일)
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

export async function getRefreshToken() {
  try {
    return await getSecureRefreshToken();
  } catch (error) {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 레거시 정리 / 마이그레이션
// ---------------------------------------------------------------------------

/**
 * 레거시 토큰 키(@auth_token) 정리.
 *
 * 정책 — 값을 옮기지 않고 폐기한다:
 *   이 키에 값을 쓰는 코드가 앱 어디에도 호출된 적이 없어 유효한 값이 들어갈 수
 *   없었다. 설령 값이 있어도 이 백엔드가 발급한 JWT 가 아니므로 옮길 이유가 없다.
 */
export async function purgeLegacyAuthToken() {
  try {
    const legacy = await AsyncStorage.getItem(LEGACY_AUTH_TOKEN_KEY);
    if (legacy === null) {
      return { removed: false };
    }
    await AsyncStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
    return { removed: true };
  } catch (error) {
    return { removed: false };
  }
}

/**
 * AsyncStorage 에 있던 access_token 을 보안 저장소로 1회 이전한다.
 *
 * 안전 규칙:
 *   - 이전에 **성공한 뒤에만** AsyncStorage 원본을 지운다.
 *   - 이전에 실패하면 원본을 남겨 다음 실행에서 다시 시도할 수 있게 한다
 *     (중간 상태에서 토큰이 사라지지 않는다).
 *   - 보안 저장소에 이미 토큰이 있으면 덮어쓰지 않는다.
 *   - 토큰 값은 로그하지 않는다.
 *
 * @returns {Promise<{ migrated: boolean, reason?: string }>}
 */
export async function migrateLegacyTokens() {
  let legacyAccess = null;
  try {
    legacyAccess = await AsyncStorage.getItem(ACCESS_TOKEN_KEY);
  } catch (error) {
    return { migrated: false, reason: 'READ_FAILED' };
  }

  if (!isNonEmptyString(legacyAccess)) {
    return { migrated: false, reason: 'NOTHING_TO_MIGRATE' };
  }

  // 이미 보안 저장소에 토큰이 있으면 그쪽이 최신이다. 원본만 정리한다.
  const existing = await getCoreAccessToken();
  if (isNonEmptyString(existing)) {
    try {
      await AsyncStorage.removeItem(ACCESS_TOKEN_KEY);
    } catch (error) {
      // 정리 실패는 무시한다. 다음 실행에서 다시 시도한다.
    }
    return { migrated: false, reason: 'ALREADY_SECURE' };
  }

  // 구버전에는 refresh token 이 없다. access 만 옮기고, 만료되면 재로그인한다.
  const saved = await saveAuthTokens({ accessToken: legacyAccess, refreshToken: null });
  if (!saved) {
    // 실패 시 원본을 지우지 않는다.
    return { migrated: false, reason: 'SAVE_FAILED' };
  }

  try {
    await AsyncStorage.removeItem(ACCESS_TOKEN_KEY);
  } catch (error) {
    // 저장은 성공했으므로 토큰은 안전하다. 원본 정리는 다음 실행에서 재시도된다.
  }
  return { migrated: true };
}

// ---------------------------------------------------------------------------
// 세션 종료
// ---------------------------------------------------------------------------

/**
 * access token 이 만료/무효로 판정됐을 때 로컬 세션을 정리한다.
 * 보안 저장소와 AsyncStorage 양쪽을 모두 비운다.
 * 화면 이동은 호출한 쪽(App/화면)이 결정한다.
 */
export async function handleExpiredSession() {
  await clearSecureTokens();
  await clearAuthSession();
}

// ---------------------------------------------------------------------------
// 자동 refresh (single-flight)
// ---------------------------------------------------------------------------

// 진행 중인 refresh 요청. 동시에 여러 401 이 나도 이 Promise 하나를 공유한다.
let inFlightRefresh = null;

// refresh 를 수행할 함수. 순환 import 를 피하려고 api.js 가 주입한다.
let refreshExecutor = null;

/**
 * refresh 실행기를 등록한다(services/api.js 가 앱 기동 시 1회 호출).
 * @param {(refreshToken: string) => Promise<{access_token: string, refresh_token: string}>} fn
 */
export function setRefreshExecutor(fn) {
  refreshExecutor = fn;
}

/** 테스트 격리를 위해 진행 중 상태를 비운다. */
export function resetRefreshState() {
  inFlightRefresh = null;
}

/**
 * access token 을 1회 갱신한다.
 *
 * single-flight: 이미 진행 중이면 새 요청을 만들지 않고 같은 Promise 를 돌려준다.
 * 성공하면 새 토큰이 보안 저장소에 저장된 뒤 true 를 반환한다.
 * 실패하면 세션을 정리하고 false 를 반환한다(호출자는 로그인 요구).
 *
 * @returns {Promise<boolean>} 갱신 성공 여부
 */
export function refreshAccessToken() {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  inFlightRefresh = (async () => {
    try {
      if (typeof refreshExecutor !== 'function') {
        await handleExpiredSession();
        return false;
      }

      const refreshToken = await getRefreshToken();
      if (!isNonEmptyString(refreshToken)) {
        // refresh token 이 없다(구버전에서 마이그레이션된 세션 등). 재로그인 필요.
        await handleExpiredSession();
        return false;
      }

      const result = await refreshExecutor(refreshToken);
      const nextAccess = result?.access_token;
      const nextRefresh = result?.refresh_token;

      if (!isNonEmptyString(nextAccess)) {
        await handleExpiredSession();
        return false;
      }

      const saved = await persistTokens({ accessToken: nextAccess, refreshToken: nextRefresh });
      if (!saved) {
        await handleExpiredSession();
        return false;
      }
      return true;
    } catch (error) {
      // 값/사유를 로그하지 않는다. 실패하면 무조건 로그아웃 상태로 만든다.
      await handleExpiredSession();
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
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
  persistTokens,
  getCoreAccessToken,
  getAgentAccessToken,
  getRefreshToken,
  purgeLegacyAuthToken,
  migrateLegacyTokens,
  handleExpiredSession,
  refreshAccessToken,
  setRefreshExecutor,
  resetRefreshState,
  isAuthError,
};
