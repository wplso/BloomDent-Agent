require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { testConnection } = require('./config/database');
const { assertJwtConfigured } = require('./auth/jwtService');
const { assertAgentAuthConfigured } = require('./middleware/agentAuth');

const app = express();
const PORT = process.env.PORT || 3000;

// 미들웨어 설정
app.use(helmet()); // 보안 헤더
app.use(cors()); // CORS 허용
app.use(morgan('dev')); // 로깅
app.use(express.json()); // JSON 파싱
app.use(express.urlencoded({ extended: true })); // URL-encoded 파싱

// 라우트 설정
const apiRoutes = require('./routes/api');
const clinicsRoutes = require('./routes/clinics');
const appointmentsRoutes = require('./routes/appointments');
const usersRoutes = require('./routes/users');
const imagesRoutes = require('./routes/images');
const surveyRoutes = require('./routes/survey');
const scoresRoutes = require('./routes/scores');
const aiRoutes = require('./routes/ai');
const surveyDetailRoutes = require('./routes/survey_detail');
const agentRoutes = require('./routes/agent');
const dentalPassPublicRoutes = require('./routes/dentalPassPublic');
const dentalPassPageRoutes = require('./routes/dentalPassPage');


app.use('/api', apiRoutes);
app.use('/api/clinics', clinicsRoutes);
app.use('/api/appointments', appointmentsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/images', imagesRoutes);
app.use('/api/survey', surveyRoutes);
app.use('/api/scores', scoresRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/survey-detail', surveyDetailRoutes);
// Agent Copilot 백엔드 (agentDemoAuth가 라우터 내부에서 전 엔드포인트에 선적용됨)
app.use('/api/agent', agentRoutes);
// Dental Pass 공개 조회 — "/api/agent만 인증" 원칙에 대한 명시적 예외
// (routes/dentalPassPublic.js 상단 주석 참고).
app.use('/api/dental-pass', dentalPassPublicRoutes);
// 사람이 읽는 공개 페이지. API(JSON)와 경로를 분리한다.
app.use('/dental-pass', dentalPassPageRoutes);

// 공개 페이지가 검색엔진에 색인되지 않도록 한다(페이지 자체도 noindex 메타 포함).
app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send('User-agent: *\nDisallow: /dental-pass/\n');
});

// 루트 경로
app.get('/', (req, res) => {
  res.json({
    message: 'BloomDent API Server',
    version: '1.0.0',
    status: 'running'
  });
});

// 404 에러 핸들링
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: '요청하신 API를 찾을 수 없습니다.'
  });
});

// express.json() 파싱 실패(malformed JSON body)를 400으로 정규화 — 원본 parser
// 메시지/stack/요청 body를 노출하는 일반 500 핸들러로 넘어가지 않도록 그 앞에 둔다.
app.use(require('./middleware/jsonParseErrorHandler'));

// 전역 에러 핸들링
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({
    success: false,
    message: '서버 오류가 발생했습니다.',
    error: process.env.NODE_ENV === 'development' ? err.message : {}
  });
});

// 서버 시작
const startServer = async () => {
  // 인증 설정 사전 검증 (fail-fast).
  //  - production: JWT_SECRET 누락/짧음 → 기동 실패, demo-token 모드 → 기동 실패
  //  - development/test: 경고만 남기고 진행(값은 절대 출력하지 않는다)
  try {
    assertAgentAuthConfigured();
    const jwtCheck = assertJwtConfigured();
    if (!jwtCheck.ok) {
      console.warn('⚠️  JWT_SECRET 설정이 올바르지 않습니다(최소 32자). 로그인/Agent 인증이 실패합니다.');
    }
  } catch (error) {
    console.error('❌ 인증 설정 오류로 서버를 기동하지 않습니다:', error.message);
    process.exit(1);
  }

  // DB 연결 테스트
  await testConnection();

  app.listen(PORT, () => {
    console.log(`🚀 서버가 포트 ${PORT}에서 실행중입니다.`);
    console.log(`📍 http://localhost:${PORT}`);
    console.log(`📍 기본 API: http://localhost:${PORT}/api/hello`);
    console.log(`📍 주변 치과: http://localhost:${PORT}/api/clinics/nearby?latitude=37.5012767&longitude=127.0396597`);
    console.log(`📍 설문 질문: http://localhost:${PORT}/api/appointments/surveys/questions`);
  });
};

startServer();

