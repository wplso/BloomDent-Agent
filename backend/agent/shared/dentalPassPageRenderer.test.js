/**
 * agent/shared/dentalPassPageRenderer.test.js
 * ----------------------------------------------------------------------------
 * Dental Pass 공개 웹페이지 렌더러 + 라우트 테스트.
 * DB / 네트워크 호출 0회 (service 를 stub 으로 주입).
 *
 * 실행: node agent/shared/dentalPassPageRenderer.test.js
 *      (npm run test:dental-pass-page)
 */

const assert = require('node:assert');
const path = require('path');
const Module = require('module');

const BACKEND_ROOT = path.join(__dirname, '..', '..');

function stubModule(relativePath, exports) {
  const resolved = require.resolve(path.join(BACKEND_ROOT, relativePath));
  require.cache[resolved] = new Module(resolved, null);
  require.cache[resolved].filename = resolved;
  require.cache[resolved].loaded = true;
  require.cache[resolved].exports = exports;
}

stubModule('config/database.js', {
  pool: { query: async () => [[]], getConnection: async () => ({}) },
  testConnection: async () => true,
});

// dentalPassService 를 stub 으로 갈아끼워 라우트를 DB 없이 실행한다.
const serviceState = { result: null, error: null };
class FakeDentalPassError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
stubModule('agent/services/dentalPassService.js', {
  async getPublicDentalPass() {
    if (serviceState.error) throw serviceState.error;
    return serviceState.result;
  },
  DentalPassError: FakeDentalPassError,
});

const renderer = require('./dentalPassPageRenderer');
const pageRouter = require(path.join(BACKEND_ROOT, 'routes/dentalPassPage.js'));

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
}

/** Express 라우터를 서버 없이 직접 호출한다. */
function callRoute(shareToken) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      contentType: null,
      body: null,
      set(obj) {
        Object.assign(this.headers, obj);
        return this;
      },
      type(t) {
        this.contentType = t;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      send(payload) {
        this.body = payload;
        resolve(this);
        return this;
      },
    };
    const layer = pageRouter.stack.find((l) => l.route && l.route.path === '/:shareToken');
    layer.route.stack[0].handle({ params: { shareToken } }, res, () => {});
  });
}

const ACTIVE_PASS = {
  status: 'active',
  expires_at: '2026-07-26T12:00:00.000Z',
  summary: {
    schema_version: 1,
    images: [
      { position: 'upper', occlusion_status: 'normal', cavity_detected: false, overall_score: 8.5 },
      { position: 'lower', occlusion_status: 'abnormal', cavity_detected: true, overall_score: 6.1 },
    ],
    survey: null,
    disclaimer: '이 요약은 참고용입니다.',
  },
};

const FAKE_TOKEN = 'faketokenvalue-invalid-0123456789abcdef';

async function main() {
  console.log('Dental Pass 공개 페이지 테스트\n');

  // --- 이스케이프 ---
  await test('HTML 특수문자를 이스케이프한다', () => {
    assert.strictEqual(renderer.escapeHtml('<script>alert(1)</script>'),
      '&lt;script&gt;alert(1)&lt;/script&gt;');
    assert.strictEqual(renderer.escapeHtml(`" ' & < >`), '&quot; &#39; &amp; &lt; &gt;');
    assert.strictEqual(renderer.escapeHtml(null), '');
    assert.strictEqual(renderer.escapeHtml(undefined), '');
  });

  await test('XSS 시도가 담긴 disclaimer 는 실행되지 않는 텍스트로 렌더링된다', () => {
    const html = renderer.renderActivePage({
      status: 'active',
      expires_at: ACTIVE_PASS.expires_at,
      summary: { images: [], disclaimer: '<img src=x onerror=alert(1)>' },
    });
    assert.ok(!html.includes('<img src=x'), '원문 태그가 그대로 들어가면 안 된다');
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  });

  await test('position 값에 태그를 넣어도 이스케이프된다', () => {
    const html = renderer.renderActivePage({
      status: 'active',
      expires_at: ACTIVE_PASS.expires_at,
      summary: { images: [{ position: '<b>x</b>', occlusion_status: 'normal', cavity_detected: false, overall_score: 1 }] },
    });
    // 알 수 없는 position 은 '기타' 로 정규화된다.
    assert.ok(!html.includes('<b>x</b>'));
    assert.ok(html.includes('기타'));
  });

  // --- 정상 페이지 ---
  await test('active 페이지에 분석 결과와 유효기간이 표시된다', () => {
    const html = renderer.renderActivePage(ACTIVE_PASS);
    assert.ok(html.includes('윗니'));
    assert.ok(html.includes('아랫니'));
    assert.ok(html.includes('특이 소견 없음'));
    assert.ok(html.includes('추가 확인 필요'));
    assert.ok(html.includes('유효'));
    assert.ok(/2026년 07월/.test(html), '유효기간이 표시돼야 한다');
  });

  await test('진단 대체가 아니라는 고지가 포함된다', () => {
    const html = renderer.renderActivePage(ACTIVE_PASS);
    assert.ok(html.includes('이 요약은 참고용입니다.'));
    const withoutDisclaimer = renderer.renderActivePage({
      status: 'active', expires_at: ACTIVE_PASS.expires_at, summary: { images: [] },
    });
    assert.ok(/진단을 대체하지 않습니다/.test(withoutDisclaimer), '기본 고지 문구가 있어야 한다');
  });

  await test('분석 결과가 없어도 안전하게 렌더링된다', () => {
    [{}, { summary: null }, { summary: { images: null } }].forEach((pass) => {
      const html = renderer.renderActivePage({ expires_at: null, ...pass });
      assert.ok(html.includes('표시할 분석 결과가 없습니다'));
    });
  });

  await test('비공개 정보(보험/비용/사용자 식별)를 표시하지 않는다', () => {
    const html = renderer.renderActivePage(ACTIVE_PASS);
    ['user_id', 'session_id', 'pass_id', '보험', '비용', 'cloudinary', 'checkout'].forEach((forbidden) => {
      assert.ok(!html.toLowerCase().includes(forbidden.toLowerCase()), `${forbidden} 가 노출되면 안 됩니다.`);
    });
  });

  await test('페이지에 script 태그와 외부 리소스가 없다', () => {
    const html = renderer.renderActivePage(ACTIVE_PASS);
    assert.ok(!/<script/i.test(html), 'script 태그가 없어야 한다');
    assert.ok(!/https?:\/\//i.test(html), '외부 링크가 없어야 한다');
    assert.ok(html.includes('noindex'), '검색 색인 차단 메타가 있어야 한다');
    assert.ok(html.includes('@media print'), '인쇄용 CSS 가 있어야 한다');
    assert.ok(html.includes('lang="ko"'), '한국어 문서여야 한다');
    assert.ok(html.includes('viewport'), '모바일 반응형 메타가 있어야 한다');
  });

  // --- 만료/철회/없음 ---
  await test('만료·철회·없음을 서로 다른 문구로 구분한다', () => {
    const expired = renderer.renderUnavailablePage('expired');
    const revoked = renderer.renderUnavailablePage('revoked');
    const notFound = renderer.renderUnavailablePage('not_found');

    assert.ok(expired.includes('유효기간이 지났습니다'));
    assert.ok(revoked.includes('환자가 공유를 철회했습니다'));
    assert.ok(notFound.includes('찾을 수 없습니다'));
    assert.notStrictEqual(expired, revoked);
    assert.notStrictEqual(revoked, notFound);
  });

  await test('알 수 없는 사유는 not_found 로 안전하게 처리한다', () => {
    const html = renderer.renderUnavailablePage('something-else');
    assert.ok(html.includes('찾을 수 없습니다'));
  });

  // --- 보안 헤더 ---
  await test('CSP 가 script 를 완전히 차단한다', () => {
    const csp = renderer.SECURITY_HEADERS['Content-Security-Policy'];
    assert.ok(csp.includes("default-src 'none'"));
    assert.ok(csp.includes("script-src 'none'"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("form-action 'none'"));
    assert.ok(csp.includes("base-uri 'none'"));
    assert.ok(csp.includes("connect-src 'none'"));
  });

  await test('no-store 와 기타 보안 헤더가 설정된다', () => {
    const h = renderer.SECURITY_HEADERS;
    assert.ok(h['Cache-Control'].includes('no-store'));
    assert.strictEqual(h['X-Content-Type-Options'], 'nosniff');
    assert.strictEqual(h['Referrer-Policy'], 'no-referrer');
    assert.strictEqual(h['X-Frame-Options'], 'DENY');
  });

  // --- 라우트 ---
  await test('라우트: active 는 200 HTML 과 보안 헤더를 반환한다', async () => {
    serviceState.error = null;
    serviceState.result = ACTIVE_PASS;

    const res = await callRoute(FAKE_TOKEN);

    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(res.contentType, 'html');
    assert.ok(res.headers['Content-Security-Policy'].includes("script-src 'none'"));
    assert.ok(res.headers['Cache-Control'].includes('no-store'));
    assert.ok(res.body.includes('윗니'));
  });

  await test('라우트: share token 이 페이지에 절대 출력되지 않는다', async () => {
    serviceState.error = null;
    serviceState.result = ACTIVE_PASS;

    const res = await callRoute(FAKE_TOKEN);
    assert.ok(!res.body.includes(FAKE_TOKEN), 'share token 이 노출되면 안 됩니다.');
  });

  await test('라우트: 만료는 410, 철회는 410, 없음은 404', async () => {
    const cases = [
      ['DENTAL_PASS_EXPIRED', 410, '유효기간이 지났습니다'],
      ['DENTAL_PASS_REVOKED', 410, '환자가 공유를 철회했습니다'],
      ['DENTAL_PASS_NOT_FOUND', 404, '찾을 수 없습니다'],
    ];
    for (const [code, status, text] of cases) {
      serviceState.result = null;
      serviceState.error = new FakeDentalPassError(code, 'x');
      const res = await callRoute(FAKE_TOKEN);
      assert.strictEqual(res.statusCode, status, `${code} 는 ${status} 여야 한다`);
      assert.ok(res.body.includes(text));
      assert.ok(res.headers['Cache-Control'].includes('no-store'));
    }
  });

  await test('라우트: 예상 못 한 오류도 내부 정보를 노출하지 않는다', async () => {
    serviceState.result = null;
    serviceState.error = new Error('DB connection string leaked: user:pass@host');

    const res = await callRoute(FAKE_TOKEN);

    assert.strictEqual(res.statusCode, 500);
    assert.ok(!res.body.includes('user:pass@host'));
    assert.ok(!res.body.includes('DB connection'));
    assert.ok(res.body.includes('찾을 수 없습니다'));
  });

  await test('라우트: raw JSON 을 그대로 내보내지 않는다', async () => {
    serviceState.error = null;
    serviceState.result = ACTIVE_PASS;

    const res = await callRoute(FAKE_TOKEN);
    assert.ok(!res.body.includes('"schema_version"'));
    assert.ok(!res.body.includes('schema_version'));
    assert.strictEqual(res.contentType, 'html');
  });

  console.log(`\n🎉 ${passed}개 테스트 통과`);
}

main().catch((error) => {
  console.error('\n❌ 테스트 실패:');
  console.error(error);
  process.exit(1);
});
