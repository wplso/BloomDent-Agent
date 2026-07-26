/* eslint-env jest */
// jest.setup.js
//
// 네이티브 모듈은 Jest(node) 환경에서 그대로 require 하면 실패한다.
// 전역 mock 을 등록해 개별 테스트가 매번 선언하지 않아도 되게 한다.
// 개별 테스트가 자체 mock 을 선언하면 그쪽이 우선한다(jest.mock 이 더 구체적).

// AsyncStorage: 공식 mock 사용
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// react-native-keychain: in-memory 구현.
// 실제 Keystore/Keychain 대신 메모리 Map 을 쓰되, service 별 분리와
// setGenericPassword/getGenericPassword/resetGenericPassword 계약은 동일하게 지킨다.
jest.mock('react-native-keychain', () => {
  const store = new Map();
  const api = {
    __store: store,
    setGenericPassword: jest.fn(async (username, password, options = {}) => {
      store.set(options.service || 'default', { username, password });
      return true;
    }),
    getGenericPassword: jest.fn(async (options = {}) => {
      const found = store.get(options.service || 'default');
      return found ? { ...found, service: options.service } : false;
    }),
    resetGenericPassword: jest.fn(async (options = {}) => {
      store.delete(options.service || 'default');
      return true;
    }),
  };
  // `import * as Keychain` 과 `import Keychain from` 를 모두 지원해야 한다.
  return { __esModule: true, ...api, default: api };
});
