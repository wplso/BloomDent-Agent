/**
 * routes/dentalPassPage.js
 * ----------------------------------------------------------------------------
 * GET /dental-pass/:shareToken — 사람이 읽는 공개 웹페이지.
 *
 * API(`/api/dental-pass/:shareToken`)와 **경로를 분리**한다.
 *   - API  : JSON. 앱/기계용.
 *   - 페이지: HTML. 치과에서 링크를 열었을 때.
 *
 * 인증 없음(링크를 가진 사람이면 열람 가능). 그래서 다음을 지킨다.
 *   - share token 을 페이지에 출력하지 않는다.
 *   - 최소 정보만 표시한다(공개 범위는 dentalPassPublicSnapshot 이 이미 제한).
 *   - no-store 캐시 + 엄격한 CSP.
 *   - 검색엔진 색인 차단(noindex) + robots.txt.
 */

const express = require('express');
const router = express.Router();

const dentalPassService = require('../agent/services/dentalPassService');
const {
  renderActivePage,
  renderUnavailablePage,
  SECURITY_HEADERS,
} = require('../agent/shared/dentalPassPageRenderer');

// DentalPassError.code → 안내 페이지 종류
const REASON_BY_CODE = {
  DENTAL_PASS_NOT_FOUND: 'not_found',
  DENTAL_PASS_REVOKED: 'revoked',
  DENTAL_PASS_EXPIRED: 'expired',
};

const STATUS_BY_REASON = {
  not_found: 404,
  revoked: 410,
  expired: 410,
};

function sendHtml(res, statusCode, html) {
  res.set(SECURITY_HEADERS);
  res.type('html');
  return res.status(statusCode).send(html);
}

router.get('/:shareToken', async (req, res) => {
  const { shareToken } = req.params;

  try {
    const pass = await dentalPassService.getPublicDentalPass({ shareToken });
    return sendHtml(res, 200, renderActivePage(pass));
  } catch (error) {
    const reason = REASON_BY_CODE[error && error.code];
    if (reason) {
      return sendHtml(res, STATUS_BY_REASON[reason], renderUnavailablePage(reason));
    }
    // 예상 못 한 오류도 내부 정보를 흘리지 않는다. 토큰은 로그하지 않는다.
    console.error('Dental Pass 공개 페이지 오류:', error && error.message);
    return sendHtml(res, 500, renderUnavailablePage('not_found'));
  }
});

module.exports = router;
