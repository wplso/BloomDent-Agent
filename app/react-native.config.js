/**
 * react-native.config.js
 *
 * react-native-image-manipulator 를 Android autolinking 에서만 제외한다.
 *
 * 근거(2026-07-25 재확인, node_modules/react-native-image-manipulator/android/build.gradle):
 *   - buildscript 가 이미 종료된 `jcenter()` 저장소를 사용한다
 *   - AGP 3.3.1 (com.android.tools.build:gradle:3.3.1) 을 고정한다
 *   - compileSdkVersion 28 / buildToolsVersion 28.0.3
 *   이 조합은 RN 0.82 + AGP 8 + Gradle 9 환경에서 구성 자체가 실패한다.
 *
 * JS 측 영향:
 *   CameraGuideComponent 가 모듈 부재를 감지하면 크롭을 건너뛰고 원본 이미지를
 *   그대로 반환하는 fallback 을 이미 갖고 있다. 촬영/업로드 흐름은 동작하며
 *   분석 입력 이미지가 크롭되지 않을 뿐이다.
 *
 * iOS 는 건드리지 않는다(Podfile 경로는 별도 검증 대상).
 */
module.exports = {
  dependencies: {
    'react-native-image-manipulator': {
      platforms: {
        android: null,
      },
    },
  },
};
