const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const { pool } = require('../config/database');
const { nameExpr, addressExpr } = require('../utils/dentist');
const { signAccessToken, AuthError, AUTH_ERROR_CODES } = require('../auth/jwtService');
const refreshTokenService = require('../auth/refreshTokenService');
const refreshTokenRepository = require('../auth/refreshTokenRepository');
const { authenticateAccessToken, requireSelfUser, resolveAuthenticatedUserId } = require('../middleware/coreAuth');

// 본인 조회 전용 가드. path 의 :id 가 JWT 사용자와 다르면 404.
// ⚠️ /register 와 /login 에는 절대 붙이지 않는다 — 토큰을 발급받는 경로다.
const selfUserOnly = [authenticateAccessToken, requireSelfUser('id')];

// dentists 테이블을 치과로 조인할 때 사용하는 계산 컬럼 (별칭 dc 기준)
const DC_NAME = nameExpr('dc');
const DC_ADDRESS = addressExpr('dc');

// 설문 답변 검증 함수
const validateSurveyAnswers = (surveyAnswers) => {
  // 필수 키 목록
  const requiredKeys = [
    'visitedDentist',
    'brushTwiceDaily',
    'useOralCareProducts',
    'replaceToothbrush',
    'limitSweets',
    'brushAfterMeal',
    'scalingFluoride',
    'noGumBleeding',
    'noSmoking'
  ];

  // surveyAnswers가 객체인지 확인
  if (!surveyAnswers || typeof surveyAnswers !== 'object') {
    return { valid: false, message: '설문 답변은 객체 형식이어야 합니다.' };
  }

  // 모든 필수 키가 존재하는지 확인
  for (const key of requiredKeys) {
    if (!(key in surveyAnswers)) {
      return { valid: false, message: `필수 설문 항목 '${key}'가 누락되었습니다.` };
    }
    
    // 각 값이 boolean인지 확인
    if (typeof surveyAnswers[key] !== 'boolean') {
      return { valid: false, message: `'${key}'는 boolean 값이어야 합니다.` };
    }
  }

  return { valid: true };
};

// 아이디 중복 체크
router.get('/check-username', async (req, res) => {
  try {
    const { username } = req.query;

    // username 파라미터 검증
    if (!username) {
      return res.status(400).json({
        success: false,
        message: '아이디를 입력해주세요.'
      });
    }

    // username 중복 확인
    const [existingUsers] = await pool.query(
      'SELECT id FROM users WHERE username = ?',
      [username]
    );

    const isAvailable = existingUsers.length === 0;

    res.json({
      success: true,
      available: isAvailable,
      message: isAvailable 
        ? '사용 가능한 아이디입니다.' 
        : '이미 사용 중인 아이디입니다.'
    });

  } catch (error) {
    console.error('아이디 중복 체크 오류:', error);
    res.status(500).json({
      success: false,
      message: '아이디 중복 체크 중 오류가 발생했습니다.',
      error: error.message
    });
  }
});

// 회원가입
router.post('/register', async (req, res) => {
  const connection = await pool.getConnection();
  
  try {
    const { username, password, name, phone, email, surveyAnswers } = req.body;

    // 필수 필드 검증
    if (!username || !password || !name) {
      connection.release();
      return res.status(400).json({
        success: false,
        message: '아이디, 비밀번호, 이름은 필수입니다.'
      });
    }

    // 설문 답변 검증 (있는 경우)
    if (surveyAnswers) {
      const validation = validateSurveyAnswers(surveyAnswers);
      if (!validation.valid) {
        connection.release();
        return res.status(400).json({
          success: false,
          message: validation.message
        });
      }
    }

    await connection.beginTransaction();

    // username 중복 확인
    const [existingUsers] = await connection.query(
      'SELECT id FROM users WHERE username = ?',
      [username]
    );

    if (existingUsers.length > 0) {
      await connection.rollback();
      return res.status(409).json({
        success: false,
        message: '이미 사용 중인 아이디입니다.'
      });
    }

    // 비밀번호 해싱
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // 사용자 생성
    const [result] = await connection.query(
      'INSERT INTO users (username, password, name, phone, email) VALUES (?, ?, ?, ?, ?)',
      [username, hashedPassword, name, phone || null, email || null]
    );

    const userId = result.insertId;

    // 설문 답변이 있으면 추후 설문 시스템과 연동 가능
    // (현재는 별도의 설문 시스템(/api/survey)을 통해 관리)

    // access token 발급을 commit 앞에 둔다 — 토큰 발급에 실패하면 사용자 생성
    // 자체를 rollback 해서 "성공 응답인데 토큰이 없는" 상태를 만들지 않는다.
    const accessToken = signAccessToken(userId);

    await connection.commit();

    // Refresh 세션은 사용자 생성이 확정된 뒤에 만든다(별도 커넥션 사용).
    const refresh = await refreshTokenService.issueRefreshSession({
      userId,
      deviceLabel: req.body.device_label,
      repository: refreshTokenRepository,
    });

    // 생성된 사용자 정보 조회 (비밀번호 제외)
    const [newUsers] = await connection.query(
      'SELECT id, username, name, phone, email, created_at FROM users WHERE id = ?',
      [userId]
    );

    res.status(201).json({
      success: true,
      message: '회원가입이 완료되었습니다.',
      data: {
        user: newUsers[0],
        access_token: accessToken.token,
        refresh_token: refresh.token,
        token_type: accessToken.tokenType,
        expires_in: accessToken.expiresIn
      }
    });

  } catch (error) {
    await connection.rollback();

    // 인증 설정 오류는 원문/Secret 을 노출하지 않고 정규화된 code 로만 응답한다.
    if (error instanceof AuthError) {
      console.error('회원가입 access token 발급 실패:', error.code);
      return res.status(500).json({
        success: false,
        error_code: error.code,
        message: '로그인 토큰을 발급하지 못했습니다.'
      });
    }

    console.error('회원가입 오류:', error);

    // MySQL 에러 코드 처리
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({
        success: false,
        message: '이미 사용 중인 아이디입니다.'
      });
    }

    res.status(500).json({
      success: false,
      message: '회원가입 중 오류가 발생했습니다.',
      error: error.message
    });
  } finally {
    connection.release();
  }
});

// 로그인
router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    // 필수 필드 검증
    if (!username || !password) {
      return res.status(400).json({
        success: false,
        message: '아이디와 비밀번호를 입력해주세요.'
      });
    }

    // 사용자 조회
    const [users] = await pool.query(
      'SELECT * FROM users WHERE username = ?',
      [username]
    );

    if (users.length === 0) {
      return res.status(401).json({
        success: false,
        message: '아이디 또는 비밀번호가 일치하지 않습니다.'
      });
    }

    const user = users[0];

    // 비밀번호 확인
    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      return res.status(401).json({
        success: false,
        message: '아이디 또는 비밀번호가 일치하지 않습니다.'
      });
    }

    // 비밀번호 제외하고 응답
    const { password: _, ...userWithoutPassword } = user;

    // 토큰 발급에 실패하면 성공 응답을 보내지 않는다(부분 성공 금지).
    const accessToken = signAccessToken(user.id);
    const refresh = await refreshTokenService.issueRefreshSession({
      userId: user.id,
      deviceLabel: req.body.device_label,
      repository: refreshTokenRepository,
    });

    res.json({
      success: true,
      message: '로그인 성공',
      data: {
        user: userWithoutPassword,
        access_token: accessToken.token,
        refresh_token: refresh.token,
        token_type: accessToken.tokenType,
        expires_in: accessToken.expiresIn
      }
    });

  } catch (error) {
    if (error instanceof AuthError) {
      console.error('로그인 access token 발급 실패:', error.code);
      return res.status(500).json({
        success: false,
        error_code: error.code,
        message: '로그인 토큰을 발급하지 못했습니다.'
      });
    }

    console.error('로그인 오류:', error);
    res.status(500).json({
      success: false,
      message: '로그인 중 오류가 발생했습니다.',
      error: error.message
    });
  }
});

// ---------------------------------------------------------------------------
// Refresh Token
// ---------------------------------------------------------------------------
// 이 두 경로에는 access token 인증을 붙이지 않는다.
//  - /refresh: access token 이 만료된 뒤에 호출되는 경로다.
//  - /logout : 만료된 토큰으로도 세션을 끊을 수 있어야 한다.
// 사용자 ID 는 body 에서 읽지 않고 refresh token 으로 DB 에서 확인한다.

/** body 에서 refresh token 을 안전하게 꺼낸다. 값은 로그하지 않는다. */
function readRefreshToken(req) {
  const raw = req.body ? req.body.refresh_token : undefined;
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null;
}

// 토큰 회전. 성공 시 새 access/refresh 를 함께 내리고 기존 refresh 는 즉시 폐기된다.
router.post('/refresh', async (req, res) => {
  try {
    const token = readRefreshToken(req);
    if (!token) {
      return res.status(401).json({
        success: false,
        error_code: AUTH_ERROR_CODES.MISSING,
        message: '다시 로그인해 주세요.'
      });
    }

    const rotated = await refreshTokenService.rotateRefreshSession({
      token,
      repository: refreshTokenRepository
    });

    const accessToken = signAccessToken(rotated.userId);

    return res.json({
      success: true,
      message: '토큰이 갱신되었습니다.',
      data: {
        access_token: accessToken.token,
        refresh_token: rotated.token,
        token_type: accessToken.tokenType,
        expires_in: accessToken.expiresIn
      }
    });
  } catch (error) {
    if (error instanceof AuthError) {
      // 토큰 원문/사유 상세를 로그와 응답 어디에도 남기지 않는다.
      console.error('토큰 갱신 실패:', error.code);
      return res.status(error.statusCode || 401).json({
        success: false,
        error_code: error.code,
        message: '다시 로그인해 주세요.'
      });
    }
    console.error('토큰 갱신 오류');
    return res.status(500).json({
      success: false,
      error_code: AUTH_ERROR_CODES.CONFIGURATION,
      message: '토큰 갱신 중 오류가 발생했습니다.'
    });
  }
});

// 로그아웃. 해당 refresh 세션만 폐기한다.
// 존재하지 않는 토큰이어도 200 을 반환한다(세션 존재 여부를 알려주지 않는다).
router.post('/logout', async (req, res) => {
  try {
    const token = readRefreshToken(req);
    await refreshTokenService.revokeRefreshSession({
      token: token || '',
      repository: refreshTokenRepository
    });
    return res.json({ success: true, message: '로그아웃되었습니다.' });
  } catch (error) {
    console.error('로그아웃 오류');
    return res.status(500).json({
      success: false,
      message: '로그아웃 중 오류가 발생했습니다.'
    });
  }
});

// 모든 기기 로그아웃. 이 경로만 유효한 access token 을 요구한다.
router.post('/logout-all', authenticateAccessToken, async (req, res) => {
  try {
    const userId = resolveAuthenticatedUserId(req);
    const result = await refreshTokenService.revokeAllUserSessions({
      userId,
      repository: refreshTokenRepository
    });
    return res.json({ success: true, message: '모든 기기에서 로그아웃되었습니다.', data: result });
  } catch (error) {
    console.error('전체 로그아웃 오류');
    return res.status(500).json({
      success: false,
      message: '로그아웃 중 오류가 발생했습니다.'
    });
  }
});

// 사용자 정보 조회 (본인만)
// path 의 :id 는 인증 사용자와 같아야 하며, 다르면 404 로 존재 여부를 숨긴다.
router.get('/:id', selfUserOnly, async (req, res) => {
  try {
    const id = resolveAuthenticatedUserId(req);

    const [users] = await pool.query(
      'SELECT id, username, name, phone, email, created_at FROM users WHERE id = ?',
      [id]
    );

    if (users.length === 0) {
      return res.status(404).json({
        success: false,
        message: '사용자를 찾을 수 없습니다.'
      });
    }

    res.json({
      success: true,
      data: users[0]
    });

  } catch (error) {
    console.error('사용자 조회 오류:', error);
    res.status(500).json({
      success: false,
      message: '사용자 조회 중 오류가 발생했습니다.',
      error: error.message
    });
  }
});

// 사용자의 예약 목록 조회 (본인만)
router.get('/:id/appointments', selfUserOnly, async (req, res) => {
  try {
    const id = resolveAuthenticatedUserId(req);
    const { status } = req.query; // 상태 필터 (optional)

    let query = `
      SELECT 
        a.*,
        ${DC_NAME} as clinic_name,
        ${DC_ADDRESS} as clinic_address,
        dc.phone as clinic_phone,
        s.date as appointment_date,
        s.time_slot as appointment_time
      FROM appointments a
      JOIN dentists dc ON a.clinic_id = dc.id
      JOIN appointment_slots s ON a.slot_id = s.id
      WHERE a.user_id = ?
    `;

    const params = [id];

    if (status) {
      query += ' AND a.status = ?';
      params.push(status);
    }

    query += ' ORDER BY s.date DESC, s.time_slot DESC';

    const [appointments] = await pool.query(query, params);

    res.json({
      success: true,
      count: appointments.length,
      data: appointments
    });

  } catch (error) {
    console.error('예약 목록 조회 오류:', error);
    res.status(500).json({
      success: false,
      message: '예약 목록 조회 중 오류가 발생했습니다.',
      error: error.message
    });
  }
});

module.exports = router;

