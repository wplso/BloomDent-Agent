/**
 * agent/config/publicUrlConfig.js
 * ----------------------------------------------------------------------------
 * Dental Pass 공개 링크의 base URL 검증.
 *
 * 앱이 임의로 호스트를 조립하지 않도록, **백엔드가 share_url 을 완성해서** 내려준다.
 * (share_path 는 하위 호환을 위해 계속 함께 내려보낸다)
 *
 * 규칙:
 *   - production 에서는 유효한 HTTPS URL 필수. 없거나 잘못되면 서버 기동 실패.
 *   - localhost / 사설 IP 는 development 에서만 허용.
 *   - userinfo(user:pass@host), fragment, query, 예상치 못한 path 는 거부.
 *   - trailing slash 는 제거해 정규화한다.
 */

const LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\.\d+\.\d+\.\d+$/,
  /^10\.0\.2\.2$/,
  /^0\.0\.0\.0$/,
  /^\[?::1\]?$/,
  /^192\.168\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
];

class PublicUrlConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PublicUrlConfigError';
    this.code = 'PUBLIC_APP_BASE_URL_INVALID';
  }
}

function isLocalHost(host) {
  return !!host && LOCAL_HOST_PATTERNS.some((re) => re.test(host));
}

/**
 * PUBLIC_APP_BASE_URL 을 검증·정규화한다.
 *
 * @param {object} env
 * @returns {{ baseUrl: string|null, isLocal: boolean }}
 *          production 이 아니고 값이 없으면 baseUrl=null (앱이 공유를 차단한다).
 * @throws {PublicUrlConfigError} 형식이 잘못됐거나 production 에서 누락/로컬인 경우
 */
function resolvePublicAppBaseUrl(env = process.env) {
  const isProduction = env.NODE_ENV === 'production';
  const raw = env.PUBLIC_APP_BASE_URL;

  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (isProduction) {
      throw new PublicUrlConfigError('production 에서는 PUBLIC_APP_BASE_URL 이 필요합니다.');
    }
    return { baseUrl: null, isLocal: false };
  }

  const trimmed = String(raw).trim();

  const match = trimmed.match(/^(https?):\/\/([^/?#]+)(\/[^?#]*)?$/i);
  if (!match) {
    throw new PublicUrlConfigError('PUBLIC_APP_BASE_URL 형식이 올바르지 않습니다(query/fragment 금지).');
  }

  const scheme = match[1].toLowerCase();
  const authority = match[2];
  const pathPart = match[3] || '';

  if (authority.includes('@')) {
    throw new PublicUrlConfigError('PUBLIC_APP_BASE_URL 에 userinfo 를 포함할 수 없습니다.');
  }

  // path 는 없거나 '/' 만 허용한다. 예상치 못한 경로가 붙으면 링크가 깨진다.
  if (pathPart !== '' && pathPart !== '/') {
    throw new PublicUrlConfigError('PUBLIC_APP_BASE_URL 에는 경로를 포함할 수 없습니다.');
  }

  const host = authority.split(':')[0];
  const local = isLocalHost(host);

  if (isProduction && scheme !== 'https') {
    throw new PublicUrlConfigError('production 에서는 HTTPS 만 허용됩니다.');
  }
  if (isProduction && local) {
    throw new PublicUrlConfigError('production 에서는 로컬/사설 주소를 쓸 수 없습니다.');
  }

  // trailing slash 정규화
  const baseUrl = `${scheme}://${authority}`;
  return { baseUrl, isLocal: local };
}

/**
 * share_path 로 완성된 공개 URL 을 만든다.
 * base URL 이 없으면 null (앱이 "공유 불가"로 안내한다).
 */
function buildShareUrl(sharePath, env = process.env) {
  if (typeof sharePath !== 'string' || !sharePath.startsWith('/')) return null;
  const { baseUrl } = resolvePublicAppBaseUrl(env);
  if (!baseUrl) return null;
  return `${baseUrl}${sharePath}`;
}

/** 서버 기동 시 호출. production 설정 오류면 던진다. */
function assertPublicUrlConfigured(env = process.env) {
  const resolved = resolvePublicAppBaseUrl(env);
  return { ok: true, ...resolved };
}

module.exports = {
  PublicUrlConfigError,
  isLocalHost,
  resolvePublicAppBaseUrl,
  buildShareUrl,
  assertPublicUrlConfigured,
};
