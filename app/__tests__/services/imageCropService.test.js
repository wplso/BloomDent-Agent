// __tests__/services/imageCropService.test.js
// 크롭 어댑터의 좌표 검증 / fallback / 로그 정책 테스트.
// 네이티브 모듈은 주입 mock 으로 대체하고 실제 이미지는 쓰지 않는다.

jest.mock('@react-native-community/image-editor', () => ({
  __esModule: true,
  default: { cropImage: jest.fn() },
}));

import {
  cropImage,
  normalizeCropRect,
  isSupportedUri,
  describeUri,
  FALLBACK_REASON,
  MIN_CROP_SIZE_PX,
} from '../../src/services/imageCropService';

const URI = 'file:///data/user/0/com.bloomdent/cache/photo-invalid.jpg';
const OUT_URI = 'file:///data/user/0/com.bloomdent/cache/cropped-invalid.jpg';
const RECT = { originX: 100, originY: 200, width: 400, height: 300 };

function editorReturning(value) {
  return { cropImage: jest.fn().mockResolvedValue(value) };
}

describe('URI 처리', () => {
  test('지원 스킴만 허용한다', () => {
    ['file:///a.jpg', 'content://media/1', 'ph://ABC', 'assets-library://x'].forEach((u) =>
      expect(isSupportedUri(u)).toBe(true),
    );
    ['http://a.jpg', 'https://a.jpg', '/data/a.jpg', '', null, 123].forEach((u) =>
      expect(isSupportedUri(u)).toBe(false),
    );
  });

  test('describeUri 는 경로와 파일명을 노출하지 않는다', () => {
    const described = describeUri(URI);
    expect(described).not.toContain('photo-invalid');
    expect(described).not.toContain('/data/user');
    expect(described).toContain('file://');
    expect(described).toContain('.jpg');
    expect(describeUri(null)).toBe('(none)');
  });

  test('지원하지 않는 URI 는 UNSUPPORTED_URI 로 원본 반환', async () => {
    const editor = editorReturning(OUT_URI);
    const result = await cropImage(
      { uri: 'https://example.invalid/a.jpg', sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor },
    );
    expect(result.wasCropped).toBe(false);
    expect(result.fallbackReason).toBe(FALLBACK_REASON.UNSUPPORTED_URI);
    expect(editor.cropImage).not.toHaveBeenCalled();
  });
});

describe('normalizeCropRect — 좌표 검증', () => {
  test('정상 사각형은 정수로 반환한다', () => {
    const r = normalizeCropRect({ originX: 10.7, originY: 20.2, width: 100.9, height: 80.4 }, 1000, 1000);
    expect(r.ok).toBe(true);
    expect(r.rect).toEqual({ originX: 10, originY: 20, width: 100, height: 80 });
  });

  test('NaN / Infinity 를 거부한다', () => {
    [
      { originX: NaN, originY: 0, width: 100, height: 100 },
      { originX: 0, originY: Infinity, width: 100, height: 100 },
      { originX: 0, originY: 0, width: NaN, height: 100 },
      { originX: 0, originY: 0, width: 100, height: -Infinity },
    ].forEach((rect) => {
      expect(normalizeCropRect(rect, 1000, 1000).reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
    });
  });

  test('음수 / zero-size 크기를 거부한다', () => {
    [
      { originX: 0, originY: 0, width: -10, height: 100 },
      { originX: 0, originY: 0, width: 100, height: 0 },
      { originX: 0, originY: 0, width: 0, height: 0 },
    ].forEach((rect) => {
      expect(normalizeCropRect(rect, 1000, 1000).reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
    });
  });

  test('음수 origin 은 0 으로 clamp 한다', () => {
    const r = normalizeCropRect({ originX: -50, originY: -30, width: 200, height: 200 }, 1000, 1000);
    expect(r.ok).toBe(true);
    expect(r.rect.originX).toBe(0);
    expect(r.rect.originY).toBe(0);
  });

  test('경계를 넘는 사각형을 이미지 안으로 clamp 한다', () => {
    const r = normalizeCropRect({ originX: 900, originY: 900, width: 400, height: 400 }, 1000, 1000);
    expect(r.ok).toBe(true);
    expect(r.rect.originX + r.rect.width).toBeLessThanOrEqual(1000);
    expect(r.rect.originY + r.rect.height).toBeLessThanOrEqual(1000);
  });

  test('최소 크기 미만은 거부한다', () => {
    const small = MIN_CROP_SIZE_PX - 1;
    const r = normalizeCropRect({ originX: 0, originY: 0, width: small, height: small }, 1000, 1000);
    expect(r.reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
  });

  test('이미지 크기를 모르면 거부한다', () => {
    expect(normalizeCropRect(RECT, 0, 1000).reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
    expect(normalizeCropRect(RECT, NaN, 1000).reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
    expect(normalizeCropRect(RECT, undefined, undefined).reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
  });

  test('사각형 자체가 없으면 거부한다', () => {
    expect(normalizeCropRect(null, 1000, 1000).reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
    expect(normalizeCropRect('rect', 1000, 1000).reason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
  });

  test('이미지보다 작은 최소 크기 요구는 실패로 처리한다', () => {
    // 이미지 자체가 최소 크기보다 작다
    const r = normalizeCropRect({ originX: 0, originY: 0, width: 10, height: 10 }, 10, 10);
    expect(r.ok).toBe(false);
  });
});

describe('cropImage — 성공 경로', () => {
  test('문자열 URI 를 반환하는 구현을 처리한다', async () => {
    const editor = editorReturning(OUT_URI);
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor },
    );

    expect(result.wasCropped).toBe(true);
    expect(result.fallbackReason).toBeNull();
    expect(result.uri).toBe(OUT_URI);
    // 크기를 모르면 요청한 사각형 크기를 쓴다.
    expect(result.width).toBe(400);
    expect(result.height).toBe(300);
    expect(result.mimeType).toBe('image/jpeg');
  });

  test('객체를 반환하는 구현의 실제 크기를 사용한다', async () => {
    const editor = editorReturning({ uri: OUT_URI, width: 390, height: 290 });
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor },
    );
    expect(result.width).toBe(390);
    expect(result.height).toBe(290);
  });

  test('네이티브에 offset/size 형태로 전달한다', async () => {
    const editor = editorReturning(OUT_URI);
    await cropImage({ uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT }, { editor });

    expect(editor.cropImage).toHaveBeenCalledTimes(1);
    const [calledUri, options] = editor.cropImage.mock.calls[0];
    expect(calledUri).toBe(URI);
    expect(options.offset).toEqual({ x: 100, y: 200 });
    expect(options.size).toEqual({ width: 400, height: 300 });
    expect(options.format).toBe('jpeg');
  });

  test('png 출력과 quality 를 지정할 수 있다', async () => {
    const editor = editorReturning(OUT_URI);
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT, outputFormat: 'png', quality: 0.5 },
      { editor },
    );
    expect(result.mimeType).toBe('image/png');
    expect(editor.cropImage.mock.calls[0][1].quality).toBe(0.5);
  });

  test('비정상 quality 는 기본값으로 대체한다', async () => {
    const editor = editorReturning(OUT_URI);
    await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT, quality: NaN },
      { editor },
    );
    expect(editor.cropImage.mock.calls[0][1].quality).toBe(0.9);
  });
});

describe('cropImage — fallback', () => {
  test('네이티브 모듈이 없으면 MODULE_UNAVAILABLE', async () => {
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor: null },
    );
    expect(result.wasCropped).toBe(false);
    expect(result.fallbackReason).toBe(FALLBACK_REASON.MODULE_UNAVAILABLE);
    expect(result.uri).toBe(URI);
  });

  test('cropImage 함수가 없는 모듈도 MODULE_UNAVAILABLE', async () => {
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor: {} },
    );
    expect(result.fallbackReason).toBe(FALLBACK_REASON.MODULE_UNAVAILABLE);
  });

  test('네이티브 호출이 던지면 CROP_FAILED', async () => {
    const editor = { cropImage: jest.fn().mockRejectedValue(new Error('OOM at /data/user/0/photo.jpg')) };
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor },
    );
    expect(result.wasCropped).toBe(false);
    expect(result.fallbackReason).toBe(FALLBACK_REASON.CROP_FAILED);
    expect(result.uri).toBe(URI);
  });

  test('결과 URI 가 없거나 이상하면 INVALID_OUTPUT', async () => {
    for (const bad of [null, undefined, '', { uri: null }, { uri: 'https://x/a.jpg' }]) {
      const editor = editorReturning(bad);
      const result = await cropImage(
        { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
        { editor },
      );
      expect(result.fallbackReason).toBe(FALLBACK_REASON.INVALID_OUTPUT);
    }
  });

  test('결과 크기가 비정상적으로 작으면 INVALID_OUTPUT', async () => {
    const editor = editorReturning({ uri: OUT_URI, width: 10, height: 10 });
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor },
    );
    expect(result.fallbackReason).toBe(FALLBACK_REASON.INVALID_OUTPUT);
    expect(result.uri).toBe(URI);
  });

  test('좌표가 잘못되면 네이티브를 부르지 않고 INVALID_BOUNDS', async () => {
    const editor = editorReturning(OUT_URI);
    const result = await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: { originX: 0, originY: 0, width: NaN, height: 10 } },
      { editor },
    );
    expect(result.fallbackReason).toBe(FALLBACK_REASON.INVALID_BOUNDS);
    expect(editor.cropImage).not.toHaveBeenCalled();
  });

  test('fallback 결과도 원본 크기를 그대로 담는다', async () => {
    const result = await cropImage(
      { uri: URI, sourceWidth: 1234, sourceHeight: 987, cropRect: null },
      { editor: null },
    );
    expect(result.width).toBe(1234);
    expect(result.height).toBe(987);
  });

  test('fallbackReason 은 내부 enum 값만 쓴다', async () => {
    const allowed = Object.values(FALLBACK_REASON);
    const cases = [
      { args: { uri: 'https://x/a.jpg', sourceWidth: 1, sourceHeight: 1, cropRect: RECT }, editor: null },
      { args: { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: null }, editor: null },
      { args: { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT }, editor: null },
    ];
    for (const c of cases) {
      const r = await cropImage(c.args, { editor: c.editor });
      expect(allowed).toContain(r.fallbackReason);
    }
  });
});

describe('로그 정책', () => {
  test('성공·실패 어느 경로에서도 URI 를 로그하지 않는다', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    await cropImage({ uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT }, { editor: editorReturning(OUT_URI) });
    await cropImage({ uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT }, { editor: null });
    await cropImage(
      { uri: URI, sourceWidth: 1000, sourceHeight: 1000, cropRect: RECT },
      { editor: { cropImage: jest.fn().mockRejectedValue(new Error('fail /data/user/0/secret.jpg')) } },
    );

    const logged = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ');
    expect(logged).not.toContain(URI);
    expect(logged).not.toContain(OUT_URI);
    expect(logged).not.toContain('secret.jpg');
    expect(logged).not.toContain('/data/user');

    logSpy.mockRestore();
    warnSpy.mockRestore();
    errSpy.mockRestore();
  });
});
