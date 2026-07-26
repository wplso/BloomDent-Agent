// src/utils/dentalPassUrl.js
//
// Dental Pass 공개 링크를 만드는 유틸.
//
// 백엔드는 share_path(`/api/dental-pass/<token>`)만 돌려주고 호스트는 알려주지
// 않는다. 앱이 호스트를 붙여야 하는데, 개발 환경의 API_BASE_URL 은
// http://10.0.2.2:3000 처럼 **에뮬레이터 안에서만 유효한 주소**라 그대로 공유하면
// 상대방이 열 수 없다.
//
// 그래서 두 가지를 구분한다.
//   - shareable : 외부에 공유해도 되는 링크인가
//   - reason    : 공유 불가라면 왜인가 (UI 가 사용자에게 설명)
//
// Token 값은 링크를 만들 때만 쓰고 로그로 출력하지 않는다.

import Config from 'react-native-config';

// 에뮬레이터/로컬 전용 호스트. 외부 공유가 불가능한 주소들.
const LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\.\d+\.\d+\.\d+$/,
  /^10\.0\.2\.2$/, // Android 에뮬레이터의 호스트 루프백
  /^10\.0\.3\.2$/, // Genymotion
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /^192\.168\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
];

function parseHost(url) {
  const match = String(url || '').match(/^https?:\/\/([^/:?#]+)/i);
  return match ? match[1] : null;
}

function isLocalHost(host) {
  return !!host && LOCAL_HOST_PATTERNS.some((re) => re.test(host));
}

/**
 * API_BASE_URL(`http://host:3000/api`)에서 origin(`http://host:3000`)만 뽑는다.
 */
export function deriveOriginFromApiBaseUrl(apiBaseUrl) {
  const match = String(apiBaseUrl || '').match(/^(https?:\/\/[^/]+)/i);
  return match ? match[1] : null;
}

/**
 * share_path 로 공개 링크를 만든다.
 *
 * @param {string} sharePath 백엔드가 준 `/api/dental-pass/<token>`
 * @param {object} [config] 테스트 주입용 (기본은 react-native-config)
 * @returns {{ url: string|null, shareable: boolean, reason: string|null }}
 *   reason: 'MISSING_BASE_URL' | 'LOCAL_ONLY' | 'INSECURE_SCHEME' | null
 */
export function buildDentalPassUrl(sharePath, config = Config, serverShareUrl = null) {
  // 0순위: 서버가 완성해 준 share_url.
  // 앱이 호스트를 조립하지 않는 것이 원칙이고, 서버는 PUBLIC_APP_BASE_URL 을
  // production 에서 HTTPS 로 강제하므로 이 값이 가장 신뢰할 수 있다.
  if (typeof serverShareUrl === 'string' && serverShareUrl.trim() !== '') {
    const url = serverShareUrl.trim();
    const host = parseHost(url);
    if (!/^https:\/\//i.test(url)) {
      return { url, shareable: false, reason: 'INSECURE_SCHEME' };
    }
    if (isLocalHost(host)) {
      return { url, shareable: false, reason: 'LOCAL_ONLY' };
    }
    return { url, shareable: true, reason: null };
  }

  if (typeof sharePath !== 'string' || !sharePath.startsWith('/')) {
    return { url: null, shareable: false, reason: 'MISSING_BASE_URL' };
  }

  // 1순위: 명시적으로 설정된 공개 배포 주소
  const explicit = config && config.DENTAL_PASS_PUBLIC_BASE_URL;
  if (typeof explicit === 'string' && explicit.trim() !== '') {
    const origin = explicit.trim().replace(/\/+$/, '');
    const host = parseHost(origin);
    if (!/^https:\/\//i.test(origin)) {
      // 공개 링크는 HTTPS 만 허용한다.
      return { url: `${origin}${sharePath}`, shareable: false, reason: 'INSECURE_SCHEME' };
    }
    if (isLocalHost(host)) {
      return { url: `${origin}${sharePath}`, shareable: false, reason: 'LOCAL_ONLY' };
    }
    return { url: `${origin}${sharePath}`, shareable: true, reason: null };
  }

  // 2순위: API_BASE_URL 에서 유도 (개발 환경에서는 대부분 공유 불가)
  const origin = deriveOriginFromApiBaseUrl(config && config.API_BASE_URL);
  if (!origin) {
    return { url: null, shareable: false, reason: 'MISSING_BASE_URL' };
  }

  const host = parseHost(origin);
  if (isLocalHost(host)) {
    return { url: `${origin}${sharePath}`, shareable: false, reason: 'LOCAL_ONLY' };
  }
  if (!/^https:\/\//i.test(origin)) {
    return { url: `${origin}${sharePath}`, shareable: false, reason: 'INSECURE_SCHEME' };
  }
  return { url: `${origin}${sharePath}`, shareable: true, reason: null };
}

export const SHARE_BLOCK_MESSAGES = {
  MISSING_BASE_URL: '공유 주소가 설정되지 않았습니다. 개발 설정을 확인해 주세요.',
  LOCAL_ONLY:
    '지금 링크는 이 기기에서만 열 수 있는 개발용 주소예요. 외부 공유는 배포 주소가 설정된 뒤에 가능합니다.',
  INSECURE_SCHEME: '보안 연결(HTTPS)이 아닌 주소는 공유할 수 없습니다.',
};

export default { buildDentalPassUrl, deriveOriginFromApiBaseUrl, SHARE_BLOCK_MESSAGES };
