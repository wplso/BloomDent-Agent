// src/utils/chatSession.js
//
// Agent 채팅 Session 을 앱 재시작 후에도 이어가기 위한 **식별자 전용** 저장소.
//
// 저장하는 것 (비민감 식별자만):
//   userId, sessionId, historyId, surveySessionId, lastReadSeq, updatedAt
//
// 저장하지 않는 것:
//   채팅 본문, Gemini raw response, tool raw payload, checkout URL,
//   Dental Pass share token, 의료 이미지 URL, Cart ID
//
// 대화 내용은 항상 서버에서 다시 조회한다. 서버가 JWT 로 소유권을 검증하므로
// 로컬에 남은 식별자만으로는 남의 대화를 볼 수 없다.
//
// userId 를 함께 저장해, 다른 사용자가 로그인하면 이전 사용자의 Session 상태를
// 쓰지 않고 폐기한다.

import AsyncStorage from '@react-native-async-storage/async-storage';

export const CHAT_SESSION_KEY = 'agent_chat_session_v1';
export const CHAT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7일

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== '';
}

function isPositiveIntLike(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0;
}

/**
 * 채팅 Session 식별자를 저장한다. 실패해도 화면 흐름을 막지 않는다.
 * @returns {Promise<boolean>}
 */
export async function saveChatSession(
  { userId, sessionId, historyId, surveySessionId, lastReadSeq } = {},
  now = Date.now,
) {
  if (!isPositiveIntLike(userId) || !isNonEmptyString(sessionId)) {
    return false;
  }

  const record = {
    userId: Number(userId),
    sessionId,
    historyId: isNonEmptyString(historyId) ? historyId : null,
    surveySessionId: isNonEmptyString(surveySessionId) ? surveySessionId : null,
    lastReadSeq: Number.isSafeInteger(Number(lastReadSeq)) ? Number(lastReadSeq) : 0,
    updatedAt: now(),
  };

  try {
    await AsyncStorage.setItem(CHAT_SESSION_KEY, JSON.stringify(record));
    return true;
  } catch (error) {
    return false;
  }
}

/**
 * 저장된 Session 을 읽는다.
 * 다른 사용자의 것이거나 TTL 이 지났거나 형식이 깨졌으면 폐기하고 null 을 반환한다.
 *
 * @param {number|string} userId 현재 로그인한 사용자 ID
 */
export async function loadChatSession(userId, now = Date.now) {
  let raw;
  try {
    raw = await AsyncStorage.getItem(CHAT_SESSION_KEY);
  } catch (error) {
    return null;
  }
  if (!raw) return null;

  let record;
  try {
    record = JSON.parse(raw);
  } catch (error) {
    await clearChatSession();
    return null;
  }

  if (!record || typeof record !== 'object' || !isNonEmptyString(record.sessionId)) {
    await clearChatSession();
    return null;
  }

  // 다른 사용자가 로그인한 상태 — 이전 사용자의 Session 을 쓰지 않는다.
  if (!isPositiveIntLike(userId) || Number(record.userId) !== Number(userId)) {
    await clearChatSession();
    return null;
  }

  if (typeof record.updatedAt !== 'number' || now() - record.updatedAt > CHAT_SESSION_TTL_MS) {
    await clearChatSession();
    return null;
  }

  return {
    userId: Number(record.userId),
    sessionId: record.sessionId,
    historyId: record.historyId || null,
    surveySessionId: record.surveySessionId || null,
    lastReadSeq: Number.isSafeInteger(Number(record.lastReadSeq)) ? Number(record.lastReadSeq) : 0,
    updatedAt: record.updatedAt,
  };
}

export async function clearChatSession() {
  try {
    await AsyncStorage.removeItem(CHAT_SESSION_KEY);
  } catch (error) {
    // 정리 실패는 무시한다. 다음 로드에서 TTL/사용자 검사로 걸러진다.
  }
}

export default { saveChatSession, loadChatSession, clearChatSession, CHAT_SESSION_KEY, CHAT_SESSION_TTL_MS };
