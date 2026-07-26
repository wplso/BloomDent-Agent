/**
 * agent/controllers/chatHistoryController.js
 * ----------------------------------------------------------------------------
 * GET /api/agent/sessions/:sessionId/messages
 *
 * 앱이 재진입·재설치 후 대화를 복원할 때 쓰는 읽기 전용 endpoint.
 *
 * 계약:
 *   - 정렬: seq_no **오름차순**(오래된 → 최신). 앱은 그대로 아래에 이어 붙이면 된다.
 *   - 페이지네이션: before_seq 커서. 응답의 has_more 와 next_before_seq 로 위쪽
 *     (더 과거) 페이지를 이어서 요청한다.
 *   - 소유권: JWT 사용자의 세션이 아니면 404 로 존재 자체를 숨긴다.
 *   - 내보내는 필드는 chatMessagePublicView 의 allowlist 를 통과한 것만이다.
 *     Gemini 원문, tool 입력/출력, prompt_version, 내부 디버그 값은 나가지 않는다.
 */

const { validate: isUuid } = require('uuid');
const { agentError } = require('../shared/agentResponse');
const defaultSessionRepository = require('../repositories/agentRepository');
const defaultChatRepository = require('../repositories/agentChatRepository');
const { toPublicMessages } = require('../shared/chatMessagePublicView');

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

/** limit 파싱. 비정상 값은 기본값으로, 상한을 넘으면 상한으로 clamp 한다. */
function parseLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT;
  if (!/^\d+$/.test(String(raw))) return null;
  const n = Number(raw);
  if (n <= 0) return null;
  return Math.min(n, MAX_LIMIT);
}

/** before_seq 파싱. 없으면 null(=최신 페이지). 비정상 값은 오류. */
function parseBeforeSeq(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: null };
  if (!/^\d+$/.test(String(raw))) return { ok: false };
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) return { ok: false };
  return { ok: true, value: n };
}

async function getMessages(req, res, deps = {}) {
  const sessionRepository = deps.sessionRepository || defaultSessionRepository;
  const chatRepository = deps.chatRepository || defaultChatRepository;

  try {
    const { sessionId } = req.params;
    if (!isUuid(sessionId)) {
      return agentError(res, 400, 'VALIDATION_ERROR', 'sessionId는 유효한 UUID 형식이어야 합니다.');
    }

    const limit = parseLimit(req.query ? req.query.limit : undefined);
    if (limit === null) {
      return agentError(res, 400, 'VALIDATION_ERROR', `limit은 1~${MAX_LIMIT} 사이의 정수여야 합니다.`);
    }

    const beforeSeq = parseBeforeSeq(req.query ? req.query.before_seq : undefined);
    if (!beforeSeq.ok) {
      return agentError(res, 400, 'VALIDATION_ERROR', 'before_seq는 양의 정수여야 합니다.');
    }

    // 소유권 검증 — body/query 의 user_id 는 읽지 않는다.
    const userId = req.authUser.id;
    const session = await sessionRepository.findByIdAndUser(sessionId, userId);
    if (!session) {
      // 타인 소유이거나 존재하지 않음. 둘을 구분해 주지 않는다.
      return agentError(res, 404, 'AGENT_SESSION_NOT_FOUND', '해당 세션을 찾을 수 없습니다.');
    }

    // has_more 판정을 위해 한 개 더 읽는다.
    const rows = await chatRepository.findMessagePage(sessionId, {
      beforeSeq: beforeSeq.value,
      limit: limit + 1,
    });

    const hasMore = rows.length > limit;
    // 오름차순이므로 초과분은 "가장 오래된" 앞쪽에서 잘라낸다.
    const pageRows = hasMore ? rows.slice(rows.length - limit) : rows;
    const messages = toPublicMessages(pageRows);

    return res.status(200).json({
      success: true,
      data: {
        session_id: sessionId,
        messages,
        // 다음(더 과거) 페이지 커서. 없으면 null.
        next_before_seq: hasMore && messages.length > 0 ? messages[0].seq_no : null,
        has_more: hasMore,
        limit,
      },
    });
  } catch (error) {
    console.error('Agent getMessages Error:', error.message);
    return agentError(res, 500, 'AGENT_INTERNAL_ERROR', '대화 기록을 불러오는 중 오류가 발생했습니다.');
  }
}

module.exports = { getMessages, parseLimit, parseBeforeSeq, DEFAULT_LIMIT, MAX_LIMIT };
