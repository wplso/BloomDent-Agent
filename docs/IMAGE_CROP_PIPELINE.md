# 이미지 크롭 파이프라인

촬영한 구강 사진에서 입술 영역만 잘라 분석 서버로 보내는 흐름이다.

> ⚠️ **이 문서는 소프트웨어 동작을 설명한다.**
> 크롭 영역이 임상적으로 적절한지(분석 정확도에 미치는 영향)는 **별도의 의료 검증
> 대상**이며 이 작업에서 검증하지 않았다. padding 비율 등 수치는 기존 구현 값을
> 그대로 옮긴 것이고 근거 없이 변경하지 않았다.

## 전체 흐름

```
촬영(VisionCamera)
   │  photo.path (+ width/height)
   ▼
getRealImageSize(Image.getSize)          ← 실제 원본 픽셀 크기
   │
   ▼
detectLips(lip-detection 서버)           ← lipPoints + 서버가 본 width/height
   │
   ▼
evaluateDetection()                      ← 검출 유효성 / confidence
   │
   ▼
toSourcePixels()                         ← 좌표 공간 정규화(검출 → 원본 픽셀)
   │
   ▼
buildLipCropRect()                       ← padding + 최소 크기 + 경계 clamp
   │
   ▼
imageCropService.cropImage()             ← 좌표 재검증 → 네이티브 크롭
   │
   ▼
{ uri, width, height, wasCropped, fallbackReason }
   │
   ▼
onCapture(asset) → 업로드 → 분석
```

각 단계는 실패할 수 있고, **어느 단계에서 실패해도 원본 이미지로 계속 진행한다.**
크롭은 "되면 좋은" 최적화이지 필수 단계가 아니다.

## 모듈 구성

| 파일 | 역할 | 네이티브 의존성 |
| --- | --- | --- |
| `src/utils/lipCropGeometry.js` | 좌표 정규화·크롭 영역 계산 | **없음**(순수 함수) |
| `src/services/imageCropService.js` | 크롭 어댑터, 좌표 재검증, fallback | 있음(격리됨) |
| `src/components/CameraGuideComponent.js` | 촬영 UI | **없음** |

화면 컴포넌트는 네이티브 크롭 라이브러리를 직접 import 하지 않는다.
라이브러리를 교체할 때 `imageCropService.js` 만 바꾸면 된다.

## 좌표 공간

lip-detection 서버는 **자신이 본 이미지 크기**(`width`/`height`)와 그 좌표계의
`lipPoints` 를 돌려준다. 앱이 가진 원본 크기와 다를 수 있어 스케일을 맞춰야 한다.

```js
scaleX = sourceWidth / detectedWidth
scaleY = sourceHeight / detectedHeight
```

### 좌표 타입은 추측하지 않는다

값의 범위만 보고 "0~1이니까 normalized겠지"라고 판단하지 않는다.
작은 이미지에서는 픽셀 좌표도 작은 값이 될 수 있다.

| 소스 | 처리 |
| --- | --- |
| `data.coordinateSpace === 'normalized'` | 0~1 로 보고 원본 크기를 곱한다 |
| `data.coordinateSpace === 'pixel'` | 픽셀로 보고 detected 크기로 스케일한다 |
| 필드 없음 | **`pixel` 로 취급**(기존 계약) |

### 서버 응답 계약

현재 `/detect-lips` 응답에는 `coordinate_space` 필드가 **없다.**

```jsonc
// 현재 실제 응답
{ "lipPoints": [{ "x": 400, "y": 600 }], "faceDetected": true,
  "width": 1080, "height": 1920, "pointCount": 20 }
```

기존 클라이언트를 깨지 않기 위해 **필드를 추가하지 않았고**, 앱이 없을 때
`pixel` 을 기본값으로 쓴다. 서버가 나중에 `coordinate_space`(그리고 선택적으로
`confidence`)를 추가하면 앱은 그 값을 우선 사용한다 — 코드는 이미 준비돼 있다.

권장 확장(호환 유지, 선택 필드):

```jsonc
{ "lipPoints": [...], "faceDetected": true, "width": 1080, "height": 1920,
  "coordinate_space": "pixel",   // 추가 시 앱이 우선 사용
  "confidence": 0.87 }           // 추가 시 하한 검사 활성화
```

## Orientation / EXIF

**현재 상태: 명시적 회전 보정을 하지 않는다.**

- VisionCamera 는 촬영 시 기기 방향을 반영한 이미지를 저장한다.
- `Image.getSize()` 가 돌려주는 크기를 기준으로 좌표를 계산한다.
- lip-detection 서버도 같은 파일을 받으므로 **양쪽이 같은 픽셀 좌표계를 본다.**
  따라서 실무상 회전 불일치가 발생하지 않는다.

다만 EXIF orientation 플래그만 있고 픽셀은 회전되지 않은 이미지(일부 갤러리
소스)가 들어오면 좌표가 어긋날 수 있다. 이를 대비해 `lipCropGeometry` 에
회전 유틸을 준비해 두었다.

| 함수 | 용도 |
| --- | --- |
| `applyRotationToSize(w, h, rotation)` | 90/270 도에서 폭·높이 교환 |
| `rotatePoint(p, w, h, rotation)` | 좌표를 회전 후 좌표계로 변환 |

두 함수 모두 테스트돼 있으나 **현재 파이프라인에서는 호출하지 않는다.**
갤러리 업로드 경로를 추가할 때 연결한다. → 기술부채로 기록.

## 크롭 영역 정책 (padding)

```js
PADDING_RATIO_X = 0.2   // 가로 20%
PADDING_RATIO_Y = 0.1   // 세로 10% (더 타이트)
MIN_CROP_SIZE_PX = 80
MAX_CROP_AREA_RATIO = 0.9
```

- **`PADDING_RATIO_*` 와 `MIN_CROP_SIZE_PX` 는 기존 구현 값을 그대로 옮겼다.**
  임상 분석 정확도에 영향을 주는 값이므로 근거 없이 바꾸지 않았다.
- `MAX_CROP_AREA_RATIO` 는 이번에 새로 추가했다. 크롭 영역이 이미지의 90% 를
  넘으면 "입술 확대"라는 목적을 잃으므로 크롭하지 않고 원본을 쓴다. 보수적인
  기본값이며 상수로 분리해 두었다.
- 크롭은 입술 bbox 의 **중심을 유지**하되, 경계를 넘으면 이미지 안으로 민다
  (잘라내지 않는다 — 중심이 밀릴 뿐 크기는 유지된다).

전부 `lipCropGeometry.js` 상단 상수이고 `buildLipCropRect(points, w, h, options)`
의 `options` 로 덮어쓸 수 있다.

## fallback 정책

크롭 실패는 **업로드 흐름을 중단시키지 않는다.** 원본 이미지로 계속 진행한다.

| `fallbackReason` | 상황 |
| --- | --- |
| `NO_DETECTION` | bbox 없음 / 얼굴 미검출 / 검출 API 실패 |
| `LOW_CONFIDENCE` | `confidence` 가 하한(0.5) 미만 |
| `INVALID_BOUNDS` | NaN·Infinity·음수·zero-size·경계 밖·최소 크기 미만·이미지 크기 불명 |
| `CROP_FAILED` | 네이티브 crop 호출이 예외를 던짐(메모리 오류 포함) |
| `MODULE_UNAVAILABLE` | 네이티브 모듈 없음(autolink 미적용, 테스트 환경) |
| `INVALID_OUTPUT` | 결과 URI 없음 / 지원하지 않는 스킴 / 결과 크기 비정상 |
| `UNSUPPORTED_URI` | 입력 URI 가 `file://`/`content://`/`ph://` 계열이 아님 |

**이 코드들은 내부 enum 이다. 사용자 화면에 그대로 표시하지 않는다.**
화면에는 "원본 이미지로 진행합니다" 수준의 문구만 쓴다.

분석 API 에는 `asset.wasCropped` 로 크롭 성공 여부를 전달한다.
기존 필드(`uri`/`type`/`fileName`/`width`/`height`)는 그대로 유지해 요청 계약을
깨지 않는다.

### 이번에 함께 고친 결함

기존 구현은 크롭 성공 시 `width`/`height` 를 **원본 크기 × 0.7** 로 보냈다.
실제 크롭 크기와 무관한 임의 값이라 분석 서버가 잘못된 메타데이터를 받았다.
이제 크롭 결과의 실제 크기를 그대로 전달한다.

## 라이브러리

### 선정: `@react-native-community/image-editor@4.3.0`

| 기준 | 결과 |
| --- | --- |
| RN 0.82 호환 | ✅ peerDep `react-native >=0.57.0`, 실제 빌드 성공 |
| New Architecture | ✅ `codegenConfig` (`type: "modules"` = TurboModule) |
| Android Gradle | ✅ `mavenCentral()`/`google()`, `isNewArchitectureEnabled()` 분기 |
| JDK 17 | ✅ 빌드 확인 |
| iOS | ✅ podspec + `install_modules_dependencies` + TurboModule 의존성 |
| 라이선스 | MIT |
| 유지보수 | react-native-community 조직, 최종 배포 2025-01 |
| API | `cropImage(uri, { offset, size, format, quality })` — 필요한 것만 |
| APK 증가 | +0.79 MB (148.20 → 148.99 MB) |
| Keychain 충돌 | 없음(빌드·실행 동시 확인) |

### 폐기: `react-native-image-manipulator@1.0.6`

RN 0.82 / AGP 8 / Gradle 9 와 **근본 비호환**이라 제거했다.

- 이미 종료된 `jcenter()` 저장소 사용
- AGP 3.3.1 고정
- `compileSdkVersion 28` / `buildToolsVersion 28.0.3`
- New Architecture 지원 없음

이 때문에 지금까지 Android autolink 에서 **제외**돼 있었고, Android 에서는
크롭이 아예 동작하지 않고 항상 원본이 업로드됐다. 모듈을 교체했으므로
`react-native.config.js`(제외 설정)도 함께 삭제했다.

### 검토했으나 채택하지 않은 후보

| 후보 | 제외 사유 |
| --- | --- |
| `react-native-image-crop-picker` | 피커·카메라 UI 를 통째로 포함. 이미 vision-camera 를 쓰고 있어 과함 |
| `expo-image-manipulator` | 유지보수는 활발하나 bare RN 에 Expo 모듈 인프라 도입이 필요 |
| `react-native-photo-manipulator` | 오버레이·텍스트·배치 등 필요 이상의 기능 범위 |

## Android / iOS 차이

| 항목 | Android | iOS |
| --- | --- | --- |
| 이전 크롭 동작 | **없음**(autolink 제외 → 항상 원본) | 모듈은 연결됐으나 미검증 |
| 현재 크롭 동작 | ✅ 네이티브 등록 확인(`ImageEditorPackage`) | 정적 검증만 |
| URI 형태 | `file://`, `content://` | `file://`, `ph://`, `assets-library://` |
| 검증 수준 | 빌드·설치·실행·FATAL 0 | podspec/autolink 확인까지 |

`imageCropService.isSupportedUri()` 가 양 플랫폼의 URI 스킴을 모두 허용한다.

### iOS 미검증 항목

Windows 환경이라 실제 iOS 빌드·실행을 하지 못했다. **iOS 동작이 검증됐다고
말할 수 없다.** 확인한 것은 다음까지다.

- podspec 존재, `platform :ios, "9.0"` (앱 Podfile 최소 버전보다 낮아 충돌 없음)
- `install_modules_dependencies` 사용 → New Architecture 의존성 자동 구성
- `npx react-native config` 에서 iOS autolink 대상으로 인식됨
- Keychain 과 별개 모듈이라 충돌 요소 없음

**Privacy Manifest 확인 필요**: 이 라이브러리는 `.xcprivacy` 를 제공하지 않는데
`RNCFileSystem.mm` 에서 파일 시스템 API 를 쓴다. App Store 제출 시 앱의
`PrivacyInfo.xcprivacy` 에 `NSPrivacyAccessedAPICategoryFileTimestamp` 등
해당 사유를 선언해야 할 수 있다. → blocker 로 기록.

## 임시 파일 정리

크롭 결과는 앱 캐시 디렉터리에 새 파일로 생성된다.

**현재 명시적 정리를 하지 않는다.** 근거:

- 캐시 디렉터리라 OS 가 저장공간 부족 시 회수한다
- 업로드 직후 삭제하면 재시도 경로에서 파일이 사라진다
- 촬영당 1개 파일이고 세션당 최대 3장(upper/front/lower)이라 누적이 크지 않다

앱 전체 정리는 `adb shell pm clear com.bloomdent` 또는 OS 캐시 정리로 처리한다.
→ 세션 종료 시 정리 로직은 기술부채로 기록.

## 테스트

```bash
cd app
npx jest __tests__/utils/lipCropGeometry.test.js      # 좌표 계산 24개
npx jest __tests__/services/imageCropService.test.js  # 어댑터 27개
```

- **실제 사진과 실제 분석 API 를 쓰지 않는다.** 네이티브 모듈은 주입 mock 으로
  대체하고, 좌표는 합성 값을 쓴다.
- 커버 범위: pixel/normalized 좌표, portrait/landscape, 90·180·270 회전,
  경계 clamp, 음수·NaN·Infinity·zero-size, 최소 크기, 검출 없음, 낮은 confidence,
  네이티브 실패, 결과 파일 오류, fallbackReason enum, URI 로그 미출력.

## 알려진 한계

1. **임상 정확도 미검증.** padding 비율이 분석 품질에 미치는 영향은 이 작업의
   범위가 아니다. 별도 의료 검증이 필요하다.
2. **iOS 실기기 미검증.**
3. **EXIF 전용 회전 이미지 미대응.** 유틸은 있으나 파이프라인에 연결하지 않았다.
4. **HEIC 미검증.** VisionCamera 는 JPEG 로 저장하므로 현재 경로에서는 문제가
   없지만, 갤러리 업로드를 추가하면 HEIC 처리 확인이 필요하다.
5. **대형 이미지 메모리.** 네이티브가 OOM 을 던지면 `CROP_FAILED` 로 원본
   fallback 된다. 사전 다운스케일은 하지 않는다.
6. **수동 촬영 경로는 크롭하지 않는다.** 기존 동작을 유지했다.
