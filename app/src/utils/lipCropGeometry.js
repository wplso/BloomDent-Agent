// src/utils/lipCropGeometry.js
//
// 입술 검출 결과 → 크롭 사각형 계산 (순수 함수. 네이티브 의존성 없음).
//
// 좌표 공간 문제:
//   lip-detection 서버는 자신이 본 이미지 크기(width/height)와 그 좌표계의
//   lipPoints 를 돌려준다. 앱이 가진 원본 이미지 크기와 다를 수 있으므로
//   반드시 스케일을 맞춰야 한다.
//
//   좌표 타입을 값만 보고 추측하지 않는다. 서버 응답의 coordinate_space 를
//   우선 사용하고, 없으면 기존 계약(픽셀)을 기본값으로 삼는다.
//   자세한 내용은 docs/IMAGE_CROP_PIPELINE.md 참고.

/** 서버가 명시할 수 있는 좌표 공간. */
export const COORDINATE_SPACE = Object.freeze({
  PIXEL: 'pixel',
  NORMALIZED: 'normalized', // 0~1
});

/**
 * 기존 lip-detection 응답에는 coordinate_space 필드가 없다.
 * 지금까지의 실제 동작(픽셀 좌표를 detected width/height 로 스케일)을 그대로
 * 유지하기 위해 기본값을 pixel 로 둔다. 서버가 필드를 추가하면 그 값이 우선한다.
 */
export const DEFAULT_COORDINATE_SPACE = COORDINATE_SPACE.PIXEL;

// 크롭 여백 비율.
// 기존 CameraGuideComponent 구현에서 쓰던 값을 그대로 옮겨왔다.
// 임상 분석 정확도에 영향을 주는 값이므로 근거 없이 바꾸지 않는다.
export const PADDING_RATIO_X = 0.2; // 가로 20%
export const PADDING_RATIO_Y = 0.1; // 세로 10% (더 타이트)
export const MIN_CROP_SIZE_PX = 80; // 기존 minCropSize

// 크롭이 이미지 대부분을 덮으면 "입술 확대"라는 목적을 잃는다.
// 이 비율을 넘으면 크롭하지 않고 원본을 쓴다(보수적 기본값).
export const MAX_CROP_AREA_RATIO = 0.9;

// 검출 신뢰도 하한. 서버가 confidence 를 주지 않으면 이 검사를 건너뛴다.
export const MIN_CONFIDENCE = 0.5;

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPositiveFinite(v) {
  return isFiniteNumber(v) && v > 0;
}

/**
 * 검출 좌표를 원본 이미지 픽셀 좌표로 변환한다.
 *
 * @param {Array<{x:number,y:number}>} points
 * @param {object} params
 * @param {number} params.detectedWidth   서버가 본 이미지 폭 (pixel space 일 때 필요)
 * @param {number} params.detectedHeight
 * @param {number} params.sourceWidth     앱이 가진 원본 폭
 * @param {number} params.sourceHeight
 * @param {string} params.coordinateSpace COORDINATE_SPACE 값
 * @returns {{ ok: true, points: Array } | { ok: false }}
 */
export function toSourcePixels(points, {
  detectedWidth,
  detectedHeight,
  sourceWidth,
  sourceHeight,
  coordinateSpace = DEFAULT_COORDINATE_SPACE,
} = {}) {
  if (!Array.isArray(points) || points.length === 0) return { ok: false };
  if (!isPositiveFinite(sourceWidth) || !isPositiveFinite(sourceHeight)) return { ok: false };

  let scaleX;
  let scaleY;

  if (coordinateSpace === COORDINATE_SPACE.NORMALIZED) {
    // 0~1 좌표 → 원본 픽셀
    scaleX = sourceWidth;
    scaleY = sourceHeight;
  } else {
    // 픽셀 좌표 → 원본 픽셀. 서버가 본 크기를 모르면 원본과 같다고 본다.
    const dw = isPositiveFinite(detectedWidth) ? detectedWidth : sourceWidth;
    const dh = isPositiveFinite(detectedHeight) ? detectedHeight : sourceHeight;
    scaleX = sourceWidth / dw;
    scaleY = sourceHeight / dh;
  }

  if (!isPositiveFinite(scaleX) || !isPositiveFinite(scaleY)) return { ok: false };

  const scaled = [];
  for (const p of points) {
    if (!p || !isFiniteNumber(p.x) || !isFiniteNumber(p.y)) {
      // 좌표 하나라도 이상하면 전체를 신뢰하지 않는다.
      return { ok: false };
    }
    scaled.push({ x: p.x * scaleX, y: p.y * scaleY });
  }
  return { ok: true, points: scaled };
}

/**
 * EXIF/기기 회전을 반영해 원본 크기를 바꾼다.
 * 90/270 도면 폭과 높이가 뒤바뀐다.
 */
export function applyRotationToSize(width, height, rotation) {
  const r = ((Number(rotation) % 360) + 360) % 360;
  if (r === 90 || r === 270) {
    return { width: height, height: width };
  }
  return { width, height };
}

/**
 * 좌표를 회전된 이미지 좌표계로 변환한다.
 * 서버가 회전 전 이미지를 봤고 크롭은 회전 후 이미지에 적용해야 할 때 쓴다.
 *
 * @param {{x:number,y:number}} point
 * @param {number} width  회전 전 폭
 * @param {number} height 회전 전 높이
 * @param {number} rotation 0/90/180/270
 */
export function rotatePoint(point, width, height, rotation) {
  const r = ((Number(rotation) % 360) + 360) % 360;
  const { x, y } = point;
  if (r === 90) return { x: height - y, y: x };
  if (r === 180) return { x: width - x, y: height - y };
  if (r === 270) return { x: y, y: width - x };
  return { x, y };
}

/**
 * 입술 좌표에서 크롭 사각형을 만든다.
 *
 * @returns {{ ok: true, rect: {originX,originY,width,height} }
 *          | { ok: false, reason: 'NO_DETECTION'|'INVALID_BOUNDS'|'TOO_LARGE' }}
 */
export function buildLipCropRect(sourcePoints, sourceWidth, sourceHeight, options = {}) {
  const paddingRatioX = isFiniteNumber(options.paddingRatioX) ? options.paddingRatioX : PADDING_RATIO_X;
  const paddingRatioY = isFiniteNumber(options.paddingRatioY) ? options.paddingRatioY : PADDING_RATIO_Y;
  const minSize = isPositiveFinite(options.minCropSize) ? options.minCropSize : MIN_CROP_SIZE_PX;
  const maxAreaRatio = isPositiveFinite(options.maxAreaRatio) ? options.maxAreaRatio : MAX_CROP_AREA_RATIO;

  if (!Array.isArray(sourcePoints) || sourcePoints.length === 0) {
    return { ok: false, reason: 'NO_DETECTION' };
  }
  if (!isPositiveFinite(sourceWidth) || !isPositiveFinite(sourceHeight)) {
    return { ok: false, reason: 'INVALID_BOUNDS' };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const p of sourcePoints) {
    if (!p || !isFiniteNumber(p.x) || !isFiniteNumber(p.y)) {
      return { ok: false, reason: 'INVALID_BOUNDS' };
    }
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const lipWidth = maxX - minX;
  const lipHeight = maxY - minY;

  // 모든 점이 한 위치에 뭉쳐 있으면(zero-size) 신뢰할 수 없다.
  if (!(lipWidth > 0) || !(lipHeight > 0)) {
    return { ok: false, reason: 'INVALID_BOUNDS' };
  }

  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  const desiredWidth = Math.max(lipWidth * (1 + 2 * paddingRatioX), minSize);
  const desiredHeight = Math.max(lipHeight * (1 + 2 * paddingRatioY), minSize);

  // 이미지보다 큰 크롭은 의미가 없다.
  const width = Math.min(desiredWidth, sourceWidth);
  const height = Math.min(desiredHeight, sourceHeight);

  // 중심을 유지하되 경계를 넘지 않게 민다.
  const originX = Math.max(0, Math.min(centerX - width / 2, sourceWidth - width));
  const originY = Math.max(0, Math.min(centerY - height / 2, sourceHeight - height));

  const areaRatio = (width * height) / (sourceWidth * sourceHeight);
  if (areaRatio > maxAreaRatio) {
    // 거의 전체를 자르는 셈이라 크롭할 이유가 없다.
    return { ok: false, reason: 'TOO_LARGE' };
  }

  return {
    ok: true,
    rect: {
      originX: Math.floor(originX),
      originY: Math.floor(originY),
      width: Math.floor(width),
      height: Math.floor(height),
    },
  };
}

/**
 * lip-detection 응답이 크롭에 쓸 만한지 판정한다.
 *
 * @returns {{ ok: true } | { ok: false, reason: 'NO_DETECTION'|'LOW_CONFIDENCE' }}
 */
export function evaluateDetection(detection, minConfidence = MIN_CONFIDENCE) {
  if (!detection || detection.success !== true) {
    return { ok: false, reason: 'NO_DETECTION' };
  }
  const data = detection.data;
  if (!data || data.faceDetected !== true) {
    return { ok: false, reason: 'NO_DETECTION' };
  }
  if (!Array.isArray(data.lipPoints) || data.lipPoints.length === 0) {
    return { ok: false, reason: 'NO_DETECTION' };
  }
  // confidence 는 선택 필드다. 있을 때만 검사한다.
  if (isFiniteNumber(data.confidence) && data.confidence < minConfidence) {
    return { ok: false, reason: 'LOW_CONFIDENCE' };
  }
  return { ok: true };
}

export default {
  COORDINATE_SPACE,
  DEFAULT_COORDINATE_SPACE,
  PADDING_RATIO_X,
  PADDING_RATIO_Y,
  MIN_CROP_SIZE_PX,
  MAX_CROP_AREA_RATIO,
  MIN_CONFIDENCE,
  toSourcePixels,
  applyRotationToSize,
  rotatePoint,
  buildLipCropRect,
  evaluateDetection,
};
