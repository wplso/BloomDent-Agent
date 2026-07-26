const express = require('express');
const router = express.Router();
const agentAuth = require('../middleware/agentAuth');
const noStoreCache = require('../middleware/noStoreCache');
const sessionController = require('../agent/controllers/sessionController');
const messageController = require('../agent/controllers/messageController');
const chatHistoryController = require('../agent/controllers/chatHistoryController');
const dentalPassController = require('../agent/controllers/dentalPassController');
const productRecommendationController = require('../agent/controllers/productRecommendationController');
const shopifyCartController = require('../agent/controllers/shopifyCartController');

// JWT 우선, development 한정 demo-token fallback. req.authUser / req.agentUser 세팅.
router.use(agentAuth);

router.post('/sessions', sessionController.createSession);
router.post('/sessions/:sessionId/messages', messageController.createMessage);
// 대화 기록 조회(읽기 전용). 의료 대화이므로 캐시에 남기지 않는다.
router.get('/sessions/:sessionId/messages', noStoreCache, (req, res) =>
  chatHistoryController.getMessages(req, res)
);
router.post('/sessions/:sessionId/dental-pass', noStoreCache, dentalPassController.createDentalPass);
router.delete('/dental-passes/:passId', noStoreCache, dentalPassController.revokeDentalPass);

// 상품 추천은 외부 API를 호출하지 않는 로컬 계산이라 Shopify 설정이 없어도 동작한다.
router.get(
  '/sessions/:sessionId/product-recommendations',
  noStoreCache,
  (req, res) => productRecommendationController.getProductRecommendations(req, res)
);
router.post(
  '/sessions/:sessionId/shopify-cart',
  noStoreCache,
  (req, res) => shopifyCartController.createShopifyCart(req, res)
);
// 공개 Dental Pass 조회(Share Token만, Demo Auth 없음)는 이 라우터에 없다.
// routes/dentalPassPublic.js 를 참고 — server.js가 /api/dental-pass 로 별도 마운트한다.

router.get('/health', (req, res) => {
  res.json({
    success: true,
    status: 'healthy',
    service: 'agent',
    user_id: req.authUser.id,
    timestamp: new Date().toISOString(),
  });
});

module.exports = router;
