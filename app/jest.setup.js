/* eslint-env jest */
// jest.setup.js
//
// AsyncStorage 는 네이티브 모듈이라 Jest(node) 환경에서 그대로 require 하면
// "NativeModule: AsyncStorage is null" 로 실패한다. 공식 mock 을 전역으로 등록해
// 개별 테스트가 매번 mock 을 선언하지 않아도 되게 한다.
//
// 개별 테스트가 자체 mock 을 선언하면 그쪽이 우선한다(jest.mock 이 더 구체적).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
