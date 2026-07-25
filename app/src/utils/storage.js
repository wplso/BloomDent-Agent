import AsyncStorage from '@react-native-async-storage/async-storage';

// ---------------------------------------------------------------------------
// 인증 세션 (JWT access token + user_id)
// ---------------------------------------------------------------------------
// 기술부채: 현재는 AsyncStorage 평문 저장이다. react-native-keychain 등
// OS 보안 저장소 이관은 후속 작업으로 남긴다(docs/AUTHENTICATION.md).
// 토큰 값은 어떤 경우에도 console 로 출력하지 않는다.
export const ACCESS_TOKEN_KEY = 'access_token';
export const USER_ID_KEY = 'user_id';

// 레거시 키. 값을 쓴 적이 없는 미사용 키이며 폐기 대상이다.
// 정책은 services/authToken.js 의 purgeLegacyAuthToken() 참고.
export const LEGACY_AUTH_TOKEN_KEY = '@auth_token';

const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== '';
const isPositiveIntegerLike = (value) => {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric > 0;
};

/**
 * access_token 과 user_id 를 한 번에 저장한다.
 * - 둘 중 하나라도 값이 이상하면 아무것도 저장하지 않는다(부분 저장 금지).
 * - 저장 도중 실패하면 두 키를 모두 지우고 오류를 던진다.
 * - user_id=0 같은 fallback 은 허용하지 않는다.
 */
export const setAuthSession = async ({ accessToken, userId }) => {
  if (!isNonEmptyString(accessToken)) {
    throw new Error('AUTH_TOKEN_MISSING');
  }
  if (!isPositiveIntegerLike(userId)) {
    throw new Error('AUTH_USER_ID_INVALID');
  }

  try {
    await AsyncStorage.multiSet([
      [ACCESS_TOKEN_KEY, accessToken],
      [USER_ID_KEY, String(Number(userId))],
    ]);
  } catch (error) {
    // 절반만 저장된 상태를 남기지 않는다. 토큰 값은 로그하지 않는다.
    try {
      await AsyncStorage.multiRemove([ACCESS_TOKEN_KEY, USER_ID_KEY]);
    } catch (cleanupError) {
      console.error('인증 세션 정리 오류');
    }
    throw new Error('AUTH_SESSION_SAVE_FAILED');
  }
};

export const getAccessToken = async () => {
  try {
    return await AsyncStorage.getItem(ACCESS_TOKEN_KEY);
  } catch (error) {
    console.error('access token 조회 오류');
    return null;
  }
};

export const getUserId = async () => {
  try {
    return await AsyncStorage.getItem(USER_ID_KEY);
  } catch (error) {
    console.error('user_id 조회 오류');
    return null;
  }
};

export const clearAuthSession = async () => {
  try {
    await AsyncStorage.multiRemove([ACCESS_TOKEN_KEY, USER_ID_KEY]);
  } catch (error) {
    console.error('인증 세션 삭제 오류');
  }
};

// 레거시 토큰 API — 제거됨.
//
// setToken()/getToken()/removeToken() 은 '@auth_token' 키를 다뤘지만 이 키에
// 값을 쓰는 호출자가 앱 전체에 하나도 없었다(로그인/회원가입은 이 키를 쓰지
// 않았다). 남겨 두면 access_token 과 두 종류의 토큰이 병행되어 "어느 토큰으로
// 요청했는지" 알 수 없게 되므로 삭제한다.
//
// access token 은 setAuthSession() / getAccessToken() 을 쓴다.
// 단말에 남아 있을 수 있는 레거시 키 정리는
// services/authToken.js 의 purgeLegacyAuthToken() 이 담당한다.

// 사용자 정보 관련
export const setUser = async (user) => {
  try {
    await AsyncStorage.setItem('@user_data', JSON.stringify(user));
  } catch (error) {
    console.error('사용자 정보 저장 오류:', error);
  }
};

export const getUser = async () => {
  try {
    const userData = await AsyncStorage.getItem('@user_data');
    return userData ? JSON.parse(userData) : null;
  } catch (error) {
    console.error('사용자 정보 조회 오류:', error);
    return null;
  }
};

export const removeUser = async () => {
  try {
    await AsyncStorage.removeItem('@user_data');
  } catch (error) {
    console.error('사용자 정보 삭제 오류:', error);
  }
};

// 설문 완료 여부 관련
export const setSurveyCompleted = async (completed) => {
  try {
    await AsyncStorage.setItem('@survey_completed', JSON.stringify(completed));
  } catch (error) {
    console.error('설문 완료 여부 저장 오류:', error);
  }
};

export const getSurveyCompleted = async () => {
  try {
    const completed = await AsyncStorage.getItem('@survey_completed');
    return completed ? JSON.parse(completed) : false;
  } catch (error) {
    console.error('설문 완료 여부 조회 오류:', error);
    return false;
  }
};

// 임시 회원가입 정보 저장 (설문 전)
export const setTempSignUpData = async (signUpData) => {
  try {
    await AsyncStorage.setItem('@temp_signup_data', JSON.stringify(signUpData));
  } catch (error) {
    console.error('임시 회원가입 정보 저장 오류:', error);
  }
};

export const getTempSignUpData = async () => {
  try {
    const data = await AsyncStorage.getItem('@temp_signup_data');
    return data ? JSON.parse(data) : null;
  } catch (error) {
    console.error('임시 회원가입 정보 조회 오류:', error);
    return null;
  }
};

export const removeTempSignUpData = async () => {
  try {
    await AsyncStorage.removeItem('@temp_signup_data');
  } catch (error) {
    console.error('임시 회원가입 정보 삭제 오류:', error);
  }
};

// 모든 인증 데이터 삭제 (JWT access_token / user_id 포함)
export const clearAuthData = async () => {
  try {
    await AsyncStorage.multiRemove([
      ACCESS_TOKEN_KEY,
      USER_ID_KEY,
      LEGACY_AUTH_TOKEN_KEY,
      '@user_data',
      '@survey_completed',
      '@temp_signup_data',
    ]);
  } catch (error) {
    console.error('인증 데이터 삭제 오류:', error);
  }
};

