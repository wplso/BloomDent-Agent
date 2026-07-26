// src/services/imageCropService.js
//
// 이미지 크롭 어댑터.
//
// 목적: 화면 컴포넌트가 네이티브 크롭 라이브러리를 직접 import 하지 않게 한다.
// 라이브러리를 교체할 때 이 파일만 바꾸면 되고, 좌표 검증과 fallback 정책을
// 한 곳에 모아 테스트할 수 있다.
//
// 네이티브 구현: @react-native-community/image-editor
//   RN 0.82 / New Architecture(codegenConfig type: modules) 지원, MIT.
//   선정 근거는 docs/IMAGE_CROP_PIPELINE.md 참고.
//
// 원칙:
//   - 크롭은 "실패해도 되는" 최적화다. 어떤 실패도 업로드 흐름을 중단시키지 않고
//     원본 이미지로 진행한다(wasCropped: false + fallbackReason).
//   - URI 전체와 이미지 내용을 로그로 출력하지 않는다.
//   - 좌표 검증은 네이티브 호출 "전에" 끝낸다.

// 네이티브 모듈이 없을 수 있다(autolink 미적용, 테스트 환경 등).
let ImageEditor = null;
try {
  const mod = require('@react-native-community/image-editor');
  ImageEditor = mod && (mod.default || mod);
} catch (error) {
  // 값을 로그하지 않는다. 모듈 부재는 아래 MODULE_UNAVAILABLE 로 처리된다.
  ImageEditor = null;
}

/** 내부 전용 fallback 사유. 사용자 화면에 그대로 표시하지 않는다. */
export const FALLBACK_REASON = Object.freeze({
  NO_DETECTION: 'NO_DETECTION',
  LOW_CONFIDENCE: 'LOW_CONFIDENCE',
  INVALID_BOUNDS: 'INVALID_BOUNDS',
  CROP_FAILED: 'CROP_FAILED',
  MODULE_UNAVAILABLE: 'MODULE_UNAVAILABLE',
  INVALID_OUTPUT: 'INVALID_OUTPUT',
  UNSUPPORTED_URI: 'UNSUPPORTED_URI',
});

// 크롭 결과가 이보다 작으면 분석에 쓸 수 없다고 본다.
export const MIN_CROP_SIZE_PX = 64;

const SUPPORTED_URI_SCHEMES = ['file://', 'content://', 'ph://', 'assets-library://'];

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveFinite(value) {
  return isFiniteNumber(value) && value > 0;
}

/** 로그용 URI 축약. 스킴과 확장자만 남기고 경로·파일명은 노출하지 않는다. */
export function describeUri(uri) {
  if (typeof uri !== 'string' || uri === '') return '(none)';
  const scheme = SUPPORTED_URI_SCHEMES.find((s) => uri.startsWith(s));
  const extMatch = uri.match(/\.([a-z0-9]{2,5})(?:\?|$)/i);
  return `${scheme || 'unknown://'}…${extMatch ? `.${extMatch[1].toLowerCase()}` : ''}`;
}

export function isSupportedUri(uri) {
  return typeof uri === 'string' && SUPPORTED_URI_SCHEMES.some((s) => uri.startsWith(s));
}

/**
 * 크롭 사각형을 검증하고 이미지 경계 안으로 clamp 한다.
 *
 * 거부 조건(= INVALID_BOUNDS):
 *   - NaN / Infinity / 음수 크기
 *   - zero-size
 *   - 이미지 크기를 모르는 경우
 *   - clamp 후에도 최소 크기 미만
 *
 * @returns {{ ok: true, rect: {originX,originY,width,height} } | { ok: false, reason: string }}
 */
export function normalizeCropRect(cropRect, sourceWidth, sourceHeight, minSize = MIN_CROP_SIZE_PX) {
  if (!isPositiveFinite(sourceWidth) || !isPositiveFinite(sourceHeight)) {
    return { ok: false, reason: FALLBACK_REASON.INVALID_BOUNDS };
  }
  if (!cropRect || typeof cropRect !== 'object') {
    return { ok: false, reason: FALLBACK_REASON.INVALID_BOUNDS };
  }

  const { originX, originY, width, height } = cropRect;

  // NaN / Infinity / 음수 폭·높이는 여기서 전부 걸러진다.
  if (![originX, originY].every(isFiniteNumber) || ![width, height].every(isPositiveFinite)) {
    return { ok: false, reason: FALLBACK_REASON.INVALID_BOUNDS };
  }

  // 이미지 경계 안으로 clamp
  let x = Math.max(0, Math.min(originX, sourceWidth));
  let y = Math.max(0, Math.min(originY, sourceHeight));
  let w = Math.min(width, sourceWidth - x);
  let h = Math.min(height, sourceHeight - y);

  // clamp 로 폭이 사라졌다면 왼쪽으로 밀어 다시 확보를 시도한다.
  if (w < minSize && sourceWidth >= minSize) {
    x = Math.max(0, sourceWidth - Math.min(width, sourceWidth));
    w = Math.min(width, sourceWidth - x);
  }
  if (h < minSize && sourceHeight >= minSize) {
    y = Math.max(0, sourceHeight - Math.min(height, sourceHeight));
    h = Math.min(height, sourceHeight - y);
  }

  const rect = {
    originX: Math.floor(x),
    originY: Math.floor(y),
    width: Math.floor(w),
    height: Math.floor(h),
  };

  // 정수화 후 최종 검증
  if (rect.width < minSize || rect.height < minSize) {
    return { ok: false, reason: FALLBACK_REASON.INVALID_BOUNDS };
  }
  if (rect.originX + rect.width > sourceWidth || rect.originY + rect.height > sourceHeight) {
    return { ok: false, reason: FALLBACK_REASON.INVALID_BOUNDS };
  }

  return { ok: true, rect };
}

/** 원본을 그대로 쓰는 결과를 만든다. */
function passthrough(uri, sourceWidth, sourceHeight, reason) {
  return {
    uri,
    width: isPositiveFinite(sourceWidth) ? Math.floor(sourceWidth) : null,
    height: isPositiveFinite(sourceHeight) ? Math.floor(sourceHeight) : null,
    mimeType: 'image/jpeg',
    wasCropped: false,
    fallbackReason: reason,
  };
}

/**
 * 이미지를 크롭한다. 실패하면 원본을 그대로 돌려준다.
 *
 * @param {object} params
 * @param {string} params.uri            원본 이미지 URI (file:// / content:// / ph://)
 * @param {number} params.sourceWidth    원본 픽셀 폭
 * @param {number} params.sourceHeight   원본 픽셀 높이
 * @param {object} params.cropRect       { originX, originY, width, height } (픽셀)
 * @param {number} [params.rotation]     0/90/180/270. 지원하지 않는 값은 무시하고 0으로 본다
 * @param {'jpeg'|'png'} [params.outputFormat]
 * @param {number} [params.quality]      0~1
 * @param {object} [deps]                테스트 주입용 { editor }
 *
 * @returns {Promise<{uri,width,height,mimeType,wasCropped,fallbackReason}>}
 */
export async function cropImage(
  { uri, sourceWidth, sourceHeight, cropRect, rotation = 0, outputFormat = 'jpeg', quality = 0.9 } = {},
  deps = {},
) {
  const editor = deps.editor !== undefined ? deps.editor : ImageEditor;

  if (!isSupportedUri(uri)) {
    return passthrough(uri, sourceWidth, sourceHeight, FALLBACK_REASON.UNSUPPORTED_URI);
  }

  const normalized = normalizeCropRect(cropRect, sourceWidth, sourceHeight);
  if (!normalized.ok) {
    return passthrough(uri, sourceWidth, sourceHeight, normalized.reason);
  }

  if (!editor || typeof editor.cropImage !== 'function') {
    return passthrough(uri, sourceWidth, sourceHeight, FALLBACK_REASON.MODULE_UNAVAILABLE);
  }

  const { rect } = normalized;
  const safeRotation = [0, 90, 180, 270].includes(rotation) ? rotation : 0;
  const format = outputFormat === 'png' ? 'png' : 'jpeg';
  const safeQuality = isFiniteNumber(quality) && quality > 0 && quality <= 1 ? quality : 0.9;

  try {
    const result = await editor.cropImage(uri, {
      offset: { x: rect.originX, y: rect.originY },
      size: { width: rect.width, height: rect.height },
      format,
      quality: safeQuality,
      ...(safeRotation !== 0 ? { displaySize: undefined } : {}),
    });

    // 라이브러리 버전에 따라 문자열 URI 또는 { uri, width, height } 를 돌려준다.
    const outUri = typeof result === 'string' ? result : result && result.uri;
    if (!isSupportedUri(outUri)) {
      return passthrough(uri, sourceWidth, sourceHeight, FALLBACK_REASON.INVALID_OUTPUT);
    }

    const outWidth = result && isPositiveFinite(result.width) ? Math.floor(result.width) : rect.width;
    const outHeight = result && isPositiveFinite(result.height) ? Math.floor(result.height) : rect.height;

    if (outWidth < MIN_CROP_SIZE_PX || outHeight < MIN_CROP_SIZE_PX) {
      return passthrough(uri, sourceWidth, sourceHeight, FALLBACK_REASON.INVALID_OUTPUT);
    }

    return {
      uri: outUri,
      width: outWidth,
      height: outHeight,
      mimeType: format === 'png' ? 'image/png' : 'image/jpeg',
      wasCropped: true,
      fallbackReason: null,
    };
  } catch (error) {
    // 오류 메시지에 경로가 들어올 수 있으므로 원문을 로그하지 않는다.
    return passthrough(uri, sourceWidth, sourceHeight, FALLBACK_REASON.CROP_FAILED);
  }
}

export default { cropImage, normalizeCropRect, isSupportedUri, describeUri, FALLBACK_REASON, MIN_CROP_SIZE_PX };
