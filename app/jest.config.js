module.exports = {
  preset: 'react-native',
  // AsyncStorage 네이티브 모듈 mock 을 전역 등록한다(jest.setup.js 주석 참고).
  setupFiles: ['<rootDir>/jest.setup.js'],
};
