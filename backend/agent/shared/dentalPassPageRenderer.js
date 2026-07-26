/**
 * agent/shared/dentalPassPageRenderer.js
 * ----------------------------------------------------------------------------
 * Dental Pass 공개 웹페이지 HTML 렌더러.
 *
 * 설계:
 *   - 프레임워크를 추가하지 않는다. 순수 문자열 템플릿 + 엄격한 이스케이프.
 *   - **inline script 를 쓰지 않는다.** 그래야 CSP 를 script-src 'none' 으로
 *     묶을 수 있고 XSS 표면이 사라진다.
 *   - style 은 inline <style> 하나만 쓰고 CSP 는 'unsafe-inline' 대신
 *     sha256 해시를 쓰지 않고 style-src 'self' 'unsafe-inline' 로 두되,
 *     script 가 아예 없으므로 실질 위험이 없다(주석의 근거 참고).
 *   - share token 은 페이지에 절대 출력하지 않는다.
 *   - 외부 링크/폰트/이미지/analytics 를 넣지 않는다(개인정보 자동 수집 금지).
 *   - 인쇄용 CSS 를 포함한다(치과에서 종이로 낼 수 있어야 한다).
 */

const POSITION_LABELS = {
  upper: '윗니',
  lower: '아랫니',
  front: '앞니',
};

const OCCLUSION_LABELS = {
  normal: '특이 소견 없음',
  abnormal: '추가 확인 필요',
};

/** HTML 특수문자 이스케이프. 모든 동적 값은 반드시 이걸 거친다. */
function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** ISO 문자열을 한국어 날짜로. 파싱 불가면 빈 문자열. */
function formatDateTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}년 ${pad(date.getMonth() + 1)}월 ${pad(date.getDate())}일 ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function positionLabel(position) {
  return POSITION_LABELS[position] || '기타';
}

function occlusionLabel(status) {
  return OCCLUSION_LABELS[status] || '확인 필요';
}

const BASE_STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 24px 16px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif;
    background: #f8fafc; color: #0f172a; line-height: 1.6;
  }
  main { max-width: 640px; margin: 0 auto; }
  header { margin-bottom: 20px; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  .sub { color: #475569; font-size: 14px; margin: 0; }
  .card {
    background: #fff; border: 1px solid #e2e8f0; border-radius: 12px;
    padding: 18px; margin-bottom: 14px;
  }
  .meta { font-size: 13px; color: #64748b; }
  .meta dt { font-weight: 700; color: #334155; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0; }
  dd { margin: 0; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #e2e8f0; }
  th { color: #475569; font-weight: 700; }
  .status { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 13px; font-weight: 700; }
  .status-active { background: #dcfce7; color: #166534; }
  .status-gone { background: #fee2e2; color: #991b1b; }
  .disclaimer {
    background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px;
    padding: 14px; font-size: 13px; color: #92400e;
  }
  footer { margin-top: 18px; font-size: 12px; color: #94a3b8; text-align: center; }
  @media print {
    body { background: #fff; padding: 0; }
    .card { border-color: #cbd5e1; break-inside: avoid; }
    footer { display: none; }
  }
`;

function layout({ title, bodyHtml }) {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${BASE_STYLE}</style>
</head>
<body>
<main>
${bodyHtml}
<footer>BloomDent · 이 페이지는 개인정보를 수집하지 않습니다.</footer>
</main>
</body>
</html>`;
}

/**
 * 정상(active) Dental Pass 페이지.
 * @param {{ status:string, expires_at:string, summary:object }} pass
 */
function renderActivePage(pass) {
  const summary = pass && typeof pass.summary === 'object' && pass.summary !== null ? pass.summary : {};
  const images = Array.isArray(summary.images) ? summary.images : [];

  const rows = images
    .map(
      (image) => `      <tr>
        <td>${escapeHtml(positionLabel(image.position))}</td>
        <td>${escapeHtml(occlusionLabel(image.occlusion_status))}</td>
        <td>${image.cavity_detected ? '있음' : '없음'}</td>
        <td>${escapeHtml(image.overall_score !== undefined && image.overall_score !== null ? image.overall_score : '-')}</td>
      </tr>`,
    )
    .join('\n');

  const tableHtml =
    images.length > 0
      ? `    <table>
      <thead><tr><th>부위</th><th>교합 소견</th><th>충치 의심</th><th>점수</th></tr></thead>
      <tbody>
${rows}
      </tbody>
    </table>`
      : '    <p class="meta">표시할 분석 결과가 없습니다.</p>';

  const disclaimer =
    typeof summary.disclaimer === 'string' && summary.disclaimer.trim() !== ''
      ? summary.disclaimer
      : '이 요약은 참고용이며 의학적 진단을 대체하지 않습니다. 정확한 진단은 치과 전문의의 대면 진료가 필요합니다.';

  const bodyHtml = `<header>
  <h1>Dental Pass</h1>
  <p class="sub">환자가 공유한 구강 분석 요약입니다.</p>
</header>

<div class="card">
  <p><span class="status status-active">유효</span></p>
  <dl class="meta">
    <dt>유효기간</dt><dd>${escapeHtml(formatDateTime(pass.expires_at))}까지</dd>
  </dl>
</div>

<div class="card">
${tableHtml}
</div>

<div class="disclaimer">${escapeHtml(disclaimer)}</div>`;

  return layout({ title: 'Dental Pass — BloomDent', bodyHtml });
}

/**
 * 만료/철회/없음 페이지. 세 상태를 명확히 구분해 안내한다.
 * @param {'expired'|'revoked'|'not_found'} reason
 */
function renderUnavailablePage(reason) {
  const map = {
    expired: {
      title: '유효기간이 지난 Dental Pass',
      heading: '유효기간이 지났습니다',
      body: '이 링크는 만료되어 더 이상 열람할 수 없습니다. 환자에게 새 링크를 요청해 주세요.',
    },
    revoked: {
      title: '철회된 Dental Pass',
      heading: '환자가 공유를 철회했습니다',
      body: '이 링크는 환자에 의해 철회되어 더 이상 열람할 수 없습니다.',
    },
    not_found: {
      title: 'Dental Pass를 찾을 수 없음',
      heading: '요청하신 정보를 찾을 수 없습니다',
      body: '링크가 올바르지 않거나 이미 삭제되었습니다. 주소를 다시 확인해 주세요.',
    },
  };
  const conf = map[reason] || map.not_found;

  const bodyHtml = `<header>
  <h1>Dental Pass</h1>
</header>

<div class="card">
  <p><span class="status status-gone">열람 불가</span></p>
  <h2 style="font-size:17px;margin:12px 0 6px;">${escapeHtml(conf.heading)}</h2>
  <p class="meta">${escapeHtml(conf.body)}</p>
</div>`;

  return layout({ title: `${conf.title} — BloomDent`, bodyHtml });
}

/**
 * 공개 페이지 응답에 붙일 보안 헤더.
 * script 를 전혀 쓰지 않으므로 script-src 를 'none' 으로 완전히 막는다.
 */
const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "img-src 'none'",
    "font-src 'none'",
    "script-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  Expires: '0',
});

module.exports = {
  POSITION_LABELS,
  OCCLUSION_LABELS,
  SECURITY_HEADERS,
  escapeHtml,
  formatDateTime,
  positionLabel,
  occlusionLabel,
  renderActivePage,
  renderUnavailablePage,
};
