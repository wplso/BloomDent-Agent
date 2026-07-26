/**
 * agent/config/publicUrlConfig.test.js
 * ----------------------------------------------------------------------------
 * PUBLIC_APP_BASE_URL 검증 규칙 테스트. 외부 호출 0회.
 *
 * 실행: node agent/config/publicUrlConfig.test.js  (npm run test:public-url-config)
 */

const assert = require('node:assert');
const {
  resolvePublicAppBaseUrl,
  buildShareUrl,
  assertPublicUrlConfigured,
  isLocalHost,
} = require('./publicUrlConfig');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

function expectInvalid(env) {
  assert.throws(() => resolvePublicAppBaseUrl(env), /PUBLIC_APP_BASE_URL|production/);
}

console.log('publicUrlConfig 테스트\n');

test('개발 환경에서 값이 없으면 null 을 반환한다(공유 차단)', () => {
  assert.deepStrictEqual(resolvePublicAppBaseUrl({ NODE_ENV: 'development' }), {
    baseUrl: null,
    isLocal: false,
  });
  assert.deepStrictEqual(resolvePublicAppBaseUrl({ NODE_ENV: 'development', PUBLIC_APP_BASE_URL: '  ' }), {
    baseUrl: null,
    isLocal: false,
  });
});

test('production 에서 값이 없으면 던진다(서버 기동 실패)', () => {
  expectInvalid({ NODE_ENV: 'production' });
  expectInvalid({ NODE_ENV: 'production', PUBLIC_APP_BASE_URL: '' });
});

test('공인 HTTPS 주소를 정규화해 반환한다', () => {
  const result = resolvePublicAppBaseUrl({
    NODE_ENV: 'production',
    PUBLIC_APP_BASE_URL: 'https://pass.example.com',
  });
  assert.deepStrictEqual(result, { baseUrl: 'https://pass.example.com', isLocal: false });
});

test('trailing slash 를 제거해 정규화한다', () => {
  const result = resolvePublicAppBaseUrl({
    NODE_ENV: 'production',
    PUBLIC_APP_BASE_URL: 'https://pass.example.com/',
  });
  assert.strictEqual(result.baseUrl, 'https://pass.example.com');
});

test('production 에서 HTTP 는 거부한다', () => {
  expectInvalid({ NODE_ENV: 'production', PUBLIC_APP_BASE_URL: 'http://pass.example.com' });
});

test('production 에서 로컬/사설 주소는 거부한다', () => {
  [
    'https://localhost',
    'https://127.0.0.1',
    'https://10.0.2.2',
    'https://192.168.0.10',
    'https://172.16.0.5',
  ].forEach((url) => expectInvalid({ NODE_ENV: 'production', PUBLIC_APP_BASE_URL: url }));
});

test('개발 환경에서는 로컬 주소를 허용하되 isLocal 로 표시한다', () => {
  const result = resolvePublicAppBaseUrl({
    NODE_ENV: 'development',
    PUBLIC_APP_BASE_URL: 'http://localhost:3000',
  });
  assert.strictEqual(result.baseUrl, 'http://localhost:3000');
  assert.strictEqual(result.isLocal, true);
});

test('userinfo 를 포함한 URL 은 거부한다', () => {
  expectInvalid({ NODE_ENV: 'development', PUBLIC_APP_BASE_URL: 'https://user:pass@pass.example.com' });
});

test('query / fragment 는 거부한다', () => {
  expectInvalid({ NODE_ENV: 'development', PUBLIC_APP_BASE_URL: 'https://pass.example.com?a=1' });
  expectInvalid({ NODE_ENV: 'development', PUBLIC_APP_BASE_URL: 'https://pass.example.com#x' });
});

test('예상치 못한 경로는 거부한다', () => {
  expectInvalid({ NODE_ENV: 'development', PUBLIC_APP_BASE_URL: 'https://pass.example.com/app' });
  // '/' 하나는 허용(정규화 대상)
  assert.strictEqual(
    resolvePublicAppBaseUrl({ NODE_ENV: 'development', PUBLIC_APP_BASE_URL: 'https://pass.example.com/' }).baseUrl,
    'https://pass.example.com'
  );
});

test('스킴이 없거나 이상하면 거부한다', () => {
  ['pass.example.com', 'ftp://pass.example.com', 'javascript:alert(1)', '//pass.example.com'].forEach((url) =>
    expectInvalid({ NODE_ENV: 'development', PUBLIC_APP_BASE_URL: url })
  );
});

test('isLocalHost 판정', () => {
  ['localhost', '127.0.0.1', '10.0.2.2', '192.168.1.1', '10.5.5.5', '172.20.0.1'].forEach((h) =>
    assert.strictEqual(isLocalHost(h), true, h)
  );
  ['pass.example.com', '8.8.8.8', '172.15.0.1', '172.32.0.1'].forEach((h) =>
    assert.strictEqual(isLocalHost(h), false, h)
  );
});

test('buildShareUrl 은 base 가 있을 때만 완성한다', () => {
  const env = { NODE_ENV: 'production', PUBLIC_APP_BASE_URL: 'https://pass.example.com' };
  assert.strictEqual(buildShareUrl('/dental-pass/abc', env), 'https://pass.example.com/dental-pass/abc');
  assert.strictEqual(buildShareUrl('/dental-pass/abc', { NODE_ENV: 'development' }), null);
});

test('buildShareUrl 은 잘못된 share_path 를 거부한다', () => {
  const env = { NODE_ENV: 'production', PUBLIC_APP_BASE_URL: 'https://pass.example.com' };
  [null, undefined, '', 'dental-pass/abc', 123].forEach((p) =>
    assert.strictEqual(buildShareUrl(p, env), null, String(p))
  );
});

test('assertPublicUrlConfigured 는 production 설정 오류를 던진다', () => {
  assert.throws(() => assertPublicUrlConfigured({ NODE_ENV: 'production' }));
  assert.deepStrictEqual(assertPublicUrlConfigured({ NODE_ENV: 'development' }), {
    ok: true,
    baseUrl: null,
    isLocal: false,
  });
});

console.log(`\n🎉 ${passed}개 테스트 통과`);
