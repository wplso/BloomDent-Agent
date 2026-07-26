import Config from 'react-native-config';
import {
  getCoreAccessToken,
  handleExpiredSession,
  refreshAccessToken,
  setRefreshExecutor,
} from './authToken';

// API 기본 설정
const API_BASE_URL = Config.API_BASE_URL;

// 인증이 필요 없는(공개) endpoint. 여기 매칭되면 토큰이 없어도 요청을 보낸다.
// 서버의 공개 라우트 목록과 일치해야 한다(docs/AUTHENTICATION.md 분류표 참고).
const PUBLIC_ENDPOINT_PATTERNS = [
  /^\/users\/login\b/,
  /^\/users\/register\b/,
  /^\/users\/check-username\b/,
  /^\/clinics\b/,
  /^\/appointments\/surveys\/questions\b/,
  /^\/survey\/start\b/,
  /^\/survey\/questions\//,
  /^\/scores\/leaderboard\b/,
  /^\/scores\/categories\b/,
  /^\/ai\/today-tip\b/,
  /^\/ai\/test\b/,
  /^\/hello\b/,
  /^\/health\b/,
];

export function isPublicEndpoint(endpoint) {
  const path = String(endpoint || '').split('?')[0];
  return PUBLIC_ENDPOINT_PATTERNS.some((re) => re.test(path));
}

// refresh 흐름에서 제외해야 하는 경로.
// /refresh 자체가 401 을 받으면 다시 refresh 를 시도해선 안 된다(무한 루프 방지).
const NO_AUTO_REFRESH_PATTERNS = [/^\/users\/refresh\b/, /^\/users\/logout\b/];

export function isAutoRefreshExcluded(endpoint) {
  const path = String(endpoint || '').split('?')[0];
  return NO_AUTO_REFRESH_PATTERNS.some((re) => re.test(path));
}

/**
 * authToken 모듈에 refresh 실행기를 주입한다.
 * 여기서 등록해야 authToken 이 api 를 import 하지 않아도 되어 순환 참조가 없다.
 * refresh 경로 자체는 토큰을 붙이지 않고(rawFetchJson) 호출한다.
 */
setRefreshExecutor(async (refreshToken) => {
  const response = await fetch(`${API_BASE_URL}/users/refresh`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'ngrok-skip-browser-warning': 'true',
    },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  const data = await response.json();
  if (!response.ok || data?.success !== true) {
    throw new Error('REFRESH_FAILED');
  }
  return data.data;
});

/**
 * Authorization 헤더를 한 곳에서만 만든다.
 * 토큰 출처는 services/authToken.js 하나뿐이라 Core/Agent 가 같은 토큰을 쓴다.
 * 값은 헤더에만 넣고 로그로 출력하지 않는다.
 */
async function buildAuthHeaders(endpoint) {
  const token = await getCoreAccessToken();
  if (token) {
    return { Authorization: `Bearer ${token}` };
  }
  if (isPublicEndpoint(endpoint)) {
    return {};
  }
  // 보호된 endpoint 인데 토큰이 없다 — 네트워크 요청을 보내지 않고 차단한다.
  throw {
    status: 401,
    error_code: 'AUTH_TOKEN_MISSING',
    message: '로그인이 필요합니다. 다시 로그인해 주세요.',
    data: null,
  };
}

// 공통 fetch 함수
//
// 401 을 받으면 refresh 를 1회 시도하고 원래 요청을 1회만 재시도한다.
// refresh 는 authToken 모듈에서 single-flight 로 묶이므로, 동시에 여러 요청이
// 401 을 받아도 실제 refresh 요청은 1회만 나간다.
export const apiRequest = async (endpoint, options = {}, { allowRefresh = true } = {}) => {
  const url = `${API_BASE_URL}${endpoint}`;

  const defaultHeaders = {
    'Content-Type': 'application/json',
    // ngrok 무료 플랜 브라우저 경고 페이지 우회 (직접 IP 접속 시엔 무시됨)
    'ngrok-skip-browser-warning': 'true',
    ...(await buildAuthHeaders(endpoint)),
  };

  const config = {
    ...options,
    headers: {
      ...defaultHeaders,
      ...options.headers,
    },
  };

  try {
    const response = await fetch(url, config);
    const data = await response.json();

    if (!response.ok) {
      if (response.status === 401) {
        // refresh 로 회복할 수 있는 경우에만 1회 재시도한다.
        // allowRefresh=false 로 재귀 호출하므로 재시도는 최대 1번뿐이다.
        const canRetry =
          allowRefresh && !isPublicEndpoint(endpoint) && !isAutoRefreshExcluded(endpoint);

        if (canRetry) {
          const refreshed = await refreshAccessToken();
          if (refreshed) {
            return apiRequest(endpoint, options, { allowRefresh: false });
          }
        }

        // 회복 불가. 로컬 세션을 정리한다(값은 로그하지 않는다).
        // 화면 이동은 호출한 화면이 error_code 를 보고 결정한다.
        await handleExpiredSession();
      }
      throw {
        status: response.status,
        error_code: data.error_code,
        message: data.message || '요청 처리 중 오류가 발생했습니다.',
        data: data,
      };
    }

    return data;
  } catch (error) {
    // 네트워크 오류 처리
    if (error.message === 'Network request failed') {
      throw {
        status: 0,
        message: '네트워크 연결을 확인해주세요.',
        data: null,
      };
    }
    throw error;
  }
};

// GET 요청
export const get = (endpoint, options = {}) => {
  return apiRequest(endpoint, {
    ...options,
    method: 'GET',
  });
};

// POST 요청
export const post = (endpoint, body, options = {}) => {
  return apiRequest(endpoint, {
    ...options,
    method: 'POST',
    body: JSON.stringify(body),
  });
};

// PUT 요청
export const put = (endpoint, body, options = {}) => {
  return apiRequest(endpoint, {
    ...options,
    method: 'PUT',
    body: JSON.stringify(body),
  });
};

// DELETE 요청
export const del = (endpoint, options = {}) => {
  return apiRequest(endpoint, {
    ...options,
    method: 'DELETE',
  });
};

// FormData 업로드 (이미지 등) - 타임아웃 및 재시도 로직 포함
export const uploadFormData = async (endpoint, formData, options = {}) => {
  const url = `${API_BASE_URL}${endpoint}`;
  const timeout = options.timeout || 60000; // 기본 60초 타임아웃
  const maxRetries = options.maxRetries || 2; // 최대 2회 재시도
  const retryDelay = options.retryDelay || 1000; // 재시도 간격 1초
  
  // Authorization 은 apiRequest 와 완전히 동일한 창구를 쓴다(토큰 출처 단일화).
  // 보호된 endpoint 인데 토큰이 없으면 여기서 throw 되어 업로드 자체가 시작되지 않는다.
  const defaultHeaders = { ...(await buildAuthHeaders(endpoint)) };

  const makeRequest = async (attempt = 0) => {
    // AbortController로 타임아웃 구현
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const config = {
      ...options,
      method: 'POST',
      signal: controller.signal,
      headers: {
        ...defaultHeaders,
        ...options.headers,
        // FormData 사용 시 Content-Type은 자동으로 설정되므로 명시하지 않음
      },
      body: formData,
    };

    try {
      const response = await fetch(url, config);
      clearTimeout(timeoutId);
      
      const data = await response.json();

      if (!response.ok) {
        throw {
          status: response.status,
          message: data.message || '업로드 중 오류가 발생했습니다.',
          data: data,
        };
      }

      return data;
    } catch (error) {
      clearTimeout(timeoutId);
      
      // AbortError는 타임아웃
      if (error.name === 'AbortError' || error.message?.includes('timeout') || error.message?.includes('ETIMEDOUT')) {
        throw {
          status: 408,
          message: '업로드 시간이 초과되었습니다. 네트워크 연결을 확인해주세요.',
          data: null,
          error: error.message || 'Request timeout',
        };
      }
      
      // 네트워크 오류 처리
      if (error.message === 'Network request failed' || error.message?.includes('Network')) {
        throw {
          status: 0,
          message: '네트워크 연결을 확인해주세요.',
          data: null,
          error: error.message,
        };
      }
      
      // 재시도 가능한 오류인지 확인 (5xx 서버 오류 또는 타임아웃)
      const isRetryable = 
        (error.status >= 500 && error.status < 600) || 
        error.status === 408 || 
        error.status === 0 ||
        attempt < maxRetries;
      
      if (isRetryable && attempt < maxRetries) {
        console.log(`🔄 업로드 재시도 ${attempt + 1}/${maxRetries}...`);
        await new Promise(resolve => setTimeout(resolve, retryDelay * (attempt + 1)));
        return makeRequest(attempt + 1);
      }
      
      throw error;
    }
  };

  return makeRequest();
};
  
  
// ============================================
// 치과 API
// ============================================

// 주변 치과 검색
export const getNearbyDentists = async (latitude, longitude, radius = 5) => {
  try {
    const response = await get(`/clinics/nearby?latitude=${latitude}&longitude=${longitude}&radius=${radius}`);
    return response;
  } catch (error) {
    console.error('주변 치과 검색 실패:', error);
    throw error;
  }
};

// 전체 치과 목록 (페이지네이션)
export const getClinics = async (page = 1, limit = 20) => {
  try {
    const response = await get(`/clinics?page=${page}&limit=${limit}`);
    return response;
  } catch (error) {
    console.error('치과 목록 조회 실패:', error);
    throw error;
  }
};

// 사용자의 예약 목록 조회
export const getUserAppointments = async (userId, status = null) => {
  try {
    let endpoint = `/users/${userId}/appointments`;
    if (status) {
      endpoint += `?status=${status}`;
    }
    const response = await get(endpoint);
    return response;
  } catch (error) {
    console.error('예약 목록 조회 실패:', error);
    throw error;
  }
};

// 예약 가능한 날짜 조회
export const getAvailableDates = async (clinicId, fromDate = null, toDate = null) => {
  try {
    let endpoint = `/clinics/${clinicId}/available-dates`;
    const params = [];
    if (fromDate) params.push(`from_date=${fromDate}`);
    if (toDate) params.push(`to_date=${toDate}`);
    if (params.length > 0) endpoint += `?${params.join('&')}`;
    const response = await get(endpoint);
    return response;
  } catch (error) {
    console.error('예약 가능한 날짜 조회 실패:', error);
    throw error;
  }
};

// 예약 가능한 시간 조회
export const getAvailableSlots = async (clinicId, date) => {
  try {
    const response = await get(`/clinics/${clinicId}/available-slots?date=${date}`);
    return response;
  } catch (error) {
    console.error('예약 가능한 시간 조회 실패:', error);
    throw error;
  }
};

// 사전 자가진단 설문 질문 조회
export const getSurveyQuestions = async () => {
  try {
    const response = await get('/appointments/surveys/questions');
    return response;
  } catch (error) {
    console.error('설문 질문 조회 실패:', error);
    throw error;
  }
};

// 예약 생성
export const createAppointment = async (appointmentData) => {
  try {
    const response = await post('/appointments', appointmentData);
    return response;
  } catch (error) {
    console.error('예약 생성 실패:', error);
    throw error;
  }
};