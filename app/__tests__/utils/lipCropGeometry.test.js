// __tests__/utils/lipCropGeometry.test.js
// 좌표 정규화와 크롭 사각형 계산(순수 함수) 테스트.
// 네이티브 모듈·네트워크·실제 이미지 사용 0건.

import {
  COORDINATE_SPACE,
  PADDING_RATIO_X,
  PADDING_RATIO_Y,
  MIN_CROP_SIZE_PX,
  toSourcePixels,
  applyRotationToSize,
  rotatePoint,
  buildLipCropRect,
  evaluateDetection,
} from '../../src/utils/lipCropGeometry';

// 가상의 입술 사각형 (검출 좌표계)
const LIP_POINTS = [
  { x: 400, y: 600 },
  { x: 600, y: 600 },
  { x: 600, y: 700 },
  { x: 400, y: 700 },
];

describe('toSourcePixels — 좌표 공간 정규화', () => {
  test('픽셀 좌표를 원본 크기로 스케일한다', () => {
    const result = toSourcePixels(LIP_POINTS, {
      detectedWidth: 1000,
      detectedHeight: 1000,
      sourceWidth: 2000,
      sourceHeight: 2000,
    });
    expect(result.ok).toBe(true);
    expect(result.points[0]).toEqual({ x: 800, y: 1200 });
  });

  test('검출 크기와 원본 크기가 같으면 그대로 둔다', () => {
    const result = toSourcePixels(LIP_POINTS, {
      detectedWidth: 1000,
      detectedHeight: 1000,
      sourceWidth: 1000,
      sourceHeight: 1000,
    });
    expect(result.points[0]).toEqual({ x: 400, y: 600 });
  });

  test('normalized(0~1) 좌표는 원본 크기를 곱한다', () => {
    const result = toSourcePixels(
      [{ x: 0.4, y: 0.6 }, { x: 0.6, y: 0.7 }],
      {
        sourceWidth: 1000,
        sourceHeight: 2000,
        coordinateSpace: COORDINATE_SPACE.NORMALIZED,
      },
    );
    expect(result.ok).toBe(true);
    expect(result.points[0]).toEqual({ x: 400, y: 1200 });
  });

  test('검출 크기를 모르면 원본과 같다고 본다(기존 계약 유지)', () => {
    const result = toSourcePixels(LIP_POINTS, { sourceWidth: 1000, sourceHeight: 1000 });
    expect(result.points[0]).toEqual({ x: 400, y: 600 });
  });

  test('portrait / landscape 비율이 달라도 축별로 스케일한다', () => {
    const result = toSourcePixels([{ x: 100, y: 100 }], {
      detectedWidth: 200,
      detectedHeight: 400,
      sourceWidth: 400,
      sourceHeight: 400,
    });
    expect(result.points[0]).toEqual({ x: 200, y: 100 });
  });

  test('NaN / Infinity 좌표가 하나라도 있으면 전체를 거부한다', () => {
    [
      [{ x: NaN, y: 1 }],
      [{ x: 1, y: Infinity }],
      [{ x: 1, y: 1 }, { x: -Infinity, y: 2 }],
      [{ x: '10', y: 1 }],
      [null],
    ].forEach((points) => {
      expect(toSourcePixels(points, { sourceWidth: 100, sourceHeight: 100 }).ok).toBe(false);
    });
  });

  test('빈 배열이나 잘못된 원본 크기는 거부한다', () => {
    expect(toSourcePixels([], { sourceWidth: 100, sourceHeight: 100 }).ok).toBe(false);
    expect(toSourcePixels(LIP_POINTS, { sourceWidth: 0, sourceHeight: 100 }).ok).toBe(false);
    expect(toSourcePixels(LIP_POINTS, { sourceWidth: NaN, sourceHeight: 100 }).ok).toBe(false);
  });
});

describe('회전 처리', () => {
  test('90/270 도는 폭과 높이를 바꾼다', () => {
    expect(applyRotationToSize(1000, 2000, 0)).toEqual({ width: 1000, height: 2000 });
    expect(applyRotationToSize(1000, 2000, 90)).toEqual({ width: 2000, height: 1000 });
    expect(applyRotationToSize(1000, 2000, 180)).toEqual({ width: 1000, height: 2000 });
    expect(applyRotationToSize(1000, 2000, 270)).toEqual({ width: 2000, height: 1000 });
  });

  test('음수/360 초과 회전도 정규화한다', () => {
    expect(applyRotationToSize(100, 200, -90)).toEqual({ width: 200, height: 100 });
    expect(applyRotationToSize(100, 200, 450)).toEqual({ width: 200, height: 100 });
  });

  test('rotatePoint 는 각 회전에서 좌표를 옮긴다', () => {
    const W = 100;
    const H = 200;
    expect(rotatePoint({ x: 10, y: 20 }, W, H, 0)).toEqual({ x: 10, y: 20 });
    expect(rotatePoint({ x: 10, y: 20 }, W, H, 90)).toEqual({ x: 180, y: 10 });
    expect(rotatePoint({ x: 10, y: 20 }, W, H, 180)).toEqual({ x: 90, y: 180 });
    expect(rotatePoint({ x: 10, y: 20 }, W, H, 270)).toEqual({ x: 20, y: 90 });
  });
});

describe('buildLipCropRect — 크롭 영역 계산', () => {
  test('입술 bbox 에 padding 을 더해 중심을 유지한다', () => {
    // bbox: x 400~600(200), y 600~700(100), 중심 (500, 650)
    const result = buildLipCropRect(LIP_POINTS, 2000, 2000);
    expect(result.ok).toBe(true);

    const expectedW = Math.floor(200 * (1 + 2 * PADDING_RATIO_X)); // 280
    const expectedH = Math.floor(100 * (1 + 2 * PADDING_RATIO_Y)); // 120
    expect(result.rect.width).toBe(expectedW);
    expect(result.rect.height).toBe(expectedH);
    // 중심 유지
    expect(result.rect.originX).toBe(Math.floor(500 - 280 / 2));
    expect(result.rect.originY).toBe(Math.floor(650 - 120 / 2));
  });

  test('작은 입술은 최소 크기로 확대한다', () => {
    const tiny = [{ x: 500, y: 500 }, { x: 510, y: 505 }];
    const result = buildLipCropRect(tiny, 2000, 2000);
    expect(result.ok).toBe(true);
    expect(result.rect.width).toBeGreaterThanOrEqual(MIN_CROP_SIZE_PX);
    expect(result.rect.height).toBeGreaterThanOrEqual(MIN_CROP_SIZE_PX);
  });

  test('경계를 넘으면 이미지 안으로 민다', () => {
    // 우하단 모서리에 붙은 입술
    const corner = [{ x: 1950, y: 1950 }, { x: 2000, y: 2000 }];
    const result = buildLipCropRect(corner, 2000, 2000);
    expect(result.ok).toBe(true);
    expect(result.rect.originX).toBeGreaterThanOrEqual(0);
    expect(result.rect.originY).toBeGreaterThanOrEqual(0);
    expect(result.rect.originX + result.rect.width).toBeLessThanOrEqual(2000);
    expect(result.rect.originY + result.rect.height).toBeLessThanOrEqual(2000);
  });

  test('좌상단 모서리에서도 음수 origin 이 나오지 않는다', () => {
    const corner = [{ x: 0, y: 0 }, { x: 20, y: 10 }];
    const result = buildLipCropRect(corner, 2000, 2000);
    expect(result.rect.originX).toBeGreaterThanOrEqual(0);
    expect(result.rect.originY).toBeGreaterThanOrEqual(0);
  });

  test('검출 점이 없으면 NO_DETECTION', () => {
    expect(buildLipCropRect([], 100, 100)).toEqual({ ok: false, reason: 'NO_DETECTION' });
    expect(buildLipCropRect(null, 100, 100)).toEqual({ ok: false, reason: 'NO_DETECTION' });
  });

  test('zero-size bbox 는 거부한다', () => {
    const samePoint = [{ x: 100, y: 100 }, { x: 100, y: 100 }];
    expect(buildLipCropRect(samePoint, 1000, 1000)).toEqual({ ok: false, reason: 'INVALID_BOUNDS' });
  });

  test('NaN 좌표는 거부한다', () => {
    expect(buildLipCropRect([{ x: NaN, y: 1 }, { x: 2, y: 2 }], 100, 100).reason).toBe('INVALID_BOUNDS');
  });

  test('잘못된 원본 크기는 거부한다', () => {
    expect(buildLipCropRect(LIP_POINTS, 0, 100).reason).toBe('INVALID_BOUNDS');
    expect(buildLipCropRect(LIP_POINTS, 100, Infinity).reason).toBe('INVALID_BOUNDS');
  });

  test('이미지 대부분을 덮으면 크롭하지 않는다(TOO_LARGE)', () => {
    // 이미지 전체에 가까운 bbox
    const huge = [{ x: 0, y: 0 }, { x: 1000, y: 1000 }];
    expect(buildLipCropRect(huge, 1000, 1000).reason).toBe('TOO_LARGE');
  });

  test('padding 비율을 옵션으로 덮어쓸 수 있다', () => {
    const a = buildLipCropRect(LIP_POINTS, 2000, 2000, { paddingRatioX: 0, paddingRatioY: 0 });
    expect(a.rect.width).toBe(200);
    expect(a.rect.height).toBe(100);
  });
});

describe('evaluateDetection — 검출 신뢰도', () => {
  const ok = { success: true, data: { faceDetected: true, lipPoints: LIP_POINTS } };

  test('정상 검출은 통과한다', () => {
    expect(evaluateDetection(ok)).toEqual({ ok: true });
  });

  test('실패 응답 / 얼굴 미검출 / 빈 점은 NO_DETECTION', () => {
    expect(evaluateDetection({ success: false }).reason).toBe('NO_DETECTION');
    expect(evaluateDetection({ success: true, data: { faceDetected: false, lipPoints: LIP_POINTS } }).reason)
      .toBe('NO_DETECTION');
    expect(evaluateDetection({ success: true, data: { faceDetected: true, lipPoints: [] } }).reason)
      .toBe('NO_DETECTION');
    expect(evaluateDetection(null).reason).toBe('NO_DETECTION');
  });

  test('confidence 가 하한 미만이면 LOW_CONFIDENCE', () => {
    const low = { success: true, data: { faceDetected: true, lipPoints: LIP_POINTS, confidence: 0.2 } };
    expect(evaluateDetection(low).reason).toBe('LOW_CONFIDENCE');
  });

  test('confidence 가 없으면 검사를 건너뛴다(기존 응답 호환)', () => {
    expect(evaluateDetection(ok).ok).toBe(true);
  });

  test('confidence 하한을 옵션으로 조정할 수 있다', () => {
    const mid = { success: true, data: { faceDetected: true, lipPoints: LIP_POINTS, confidence: 0.6 } };
    expect(evaluateDetection(mid, 0.9).reason).toBe('LOW_CONFIDENCE');
    expect(evaluateDetection(mid, 0.5).ok).toBe(true);
  });
});
