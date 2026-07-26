import { post, get } from './api';
import {
  setUser,
  getUser,
  removeUser,
  clearAuthData,
  clearAuthSession,
  setAuthSession,
  setSurveyCompleted,
  removeTempSignUpData,
} from '../utils/storage';
import { persistTokens, handleExpiredSession } from './authToken';
import { clearChatSession } from '../utils/chatSession';

/**
 * 로그인/회원가입 성공 응답에서 access token 과 사용자 ID 를 꺼내 저장한다.
 *
 * 규칙:
 *   - access_token 과 user_id 는 항상 함께 저장한다(부분 저장 금지).
 *   - 저장에 실패하면 기존에 남아 있을 수 있는 잘못된 토큰까지 지우고
 *     실패를 알린다. 호출한 화면이 "로그인 성공"으로 전환하면 안 되기 때문이다.
 *   - user_id=0 같은 fallback 은 만들지 않는다.
 *   - 토큰 값은 절대 로그로 출력하지 않는다.
 *
 * @returns {{ ok: true } | { ok: false, error_code: string, message: string }}
 */
const persistAuthSession = async (data) => {
  const accessToken = data?.access_token;
  const userId = data?.user?.id;

  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    await clearAuthSession();
    return {
      ok: false,
      error_code: 'AUTH_TOKEN_MISSING',
      message: '로그인 토큰을 받지 못했습니다. 잠시 후 다시 시도해 주세요.',
    };
  }

  try {
    // access/refresh 토큰은 OS 보안 저장소에, user_id 는 AsyncStorage 에 저장한다.
    const secured = await persistTokens({
      accessToken,
      refreshToken: data?.refresh_token,
    });
    if (!secured) {
      await clearAuthSession();
      return {
        ok: false,
        error_code: 'AUTH_SESSION_SAVE_FAILED',
        message: '로그인 정보를 저장하지 못했습니다. 다시 시도해 주세요.',
      };
    }
    await setAuthSession({ userId });
    return { ok: true };
  } catch (error) {
    await clearAuthSession();
    return {
      ok: false,
      error_code: error?.message === 'AUTH_USER_ID_INVALID' ? 'AUTH_USER_ID_INVALID' : 'AUTH_SESSION_SAVE_FAILED',
      message: '로그인 정보를 저장하지 못했습니다. 다시 시도해 주세요.',
    };
  }
};

/**
 * 회원가입
 * @param {Object} userData - { username, password, name, phone?, email?, surveyAnswers? }
 * @returns {Promise<Object>} - { success, message, data: { user, access_token, token_type, expires_in } }
 */
export const register = async (userData) => {
  try {
    const response = await post('/users/register', userData);

    if (response.success && response.data?.user) {
      // access_token / user_id 저장이 끝나야 성공으로 취급한다.
      const persisted = await persistAuthSession(response.data);
      if (!persisted.ok) {
        return { success: false, error_code: persisted.error_code, message: persisted.message };
      }

      // 사용자 정보 저장
      await setUser(response.data.user);
      // 설문 완료 여부 저장
      await setSurveyCompleted(true);
      // 임시 회원가입 정보 삭제
      await removeTempSignUpData();
    }

    return response;
  } catch (error) {
    throw error;
  }
};

/**
 * 로그인
 * @param {string} username - 사용자 아이디
 * @param {string} password - 비밀번호
 * @returns {Promise<Object>} - { success, message, data: { user, access_token, token_type, expires_in } }
 */
export const login = async (username, password) => {
  try {
    const response = await post('/users/login', { username, password });

    if (response.success && response.data?.user) {
      // access_token / user_id 저장이 끝나야 성공으로 취급한다.
      const persisted = await persistAuthSession(response.data);
      if (!persisted.ok) {
        return { success: false, error_code: persisted.error_code, message: persisted.message };
      }

      // 사용자 정보 저장
      await setUser(response.data.user);
      // 로그인한 사용자는 이미 설문을 완료한 것으로 간주 (DB에 저장된 사용자)
      await setSurveyCompleted(true);
    }

    return response;
  } catch (error) {
    throw error;
  }
};

/**
 * 로그아웃
 */
export const logout = async () => {
  try {
    // 보안 저장소의 토큰, AsyncStorage 인증 데이터, 채팅 Session 식별자를 모두 정리한다.
    await handleExpiredSession();
    await clearChatSession();
    await clearAuthData();
    return { success: true, message: '로그아웃되었습니다.' };
  } catch (error) {
    console.error('로그아웃 오류:', error);
    throw error;
  }
};

/**
 * 현재 사용자 정보 조회 (저장된 정보)
 * @returns {Promise<Object|null>} - 사용자 정보 또는 null
 */
export const getCurrentUser = async () => {
  try {
    const user = await getUser();
    return user;
  } catch (error) {
    console.error('사용자 정보 조회 오류:', error);
    return null;
  }
};

/**
 * 사용자 정보 조회 (서버에서)
 * @param {number} userId - 사용자 ID
 * @returns {Promise<Object>} - 사용자 정보
 */
export const getUserById = async (userId) => {
  try {
    const response = await get(`/users/${userId}`);
    return response;
  } catch (error) {
    throw error;
  }
};

/**
 * 설문 완료 여부 조회
 * @returns {Promise<boolean>} - 설문 완료 여부
 */
export const checkSurveyCompleted = async () => {
  try {
    const { getSurveyCompleted } = await import('../utils/storage');
    return await getSurveyCompleted();
  } catch (error) {
    console.error('설문 완료 여부 조회 오류:', error);
    return false;
  }
};

