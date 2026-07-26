// src/screens/care/AgentChatScreen.js
//
// Agent 채팅 화면.
//
// 원칙:
// - 대화 본문은 로컬에 장기 저장하지 않는다. 재진입 시 서버에서 다시 불러온다.
//   (utils/chatSession.js 는 Session 식별자만 보관)
// - client_message_id 는 전송 시작 전에 1회 만들고, 네트워크 재시도에서 같은 값을
//   재사용한다. 서버가 중복 Gemini 호출 없이 기존 결과를 재현한다.
// - tool_call 내부 JSON 을 사용자에게 노출하지 않는다. 상태 문구/요약 카드로만 표현.
// - Checkout 을 이 화면에서 자동으로 열지 않는다. 기존 CartReview 확인 흐름을 탄다.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from 'react-native';
import uuid from 'react-native-uuid';

import { createSession, sendAgentMessage, getAgentMessages } from '../../services/agentService';
import { saveChatSession, loadChatSession, clearChatSession } from '../../utils/chatSession';
import { getUserId } from '../../utils/storage';

const PAGE_LIMIT = 30;
const MESSAGE_MAX_LENGTH = 2000;

// 같은 client_message_id 로 다시 시도해도 안전한 오류(멱등 재현 또는 순수 네트워크성)
const RETRY_SAME_ID_CODES = new Set(['NETWORK_ERROR', 'AGENT_TIMEOUT', 'INVALID_RESPONSE']);

// 세션 자체가 더 이상 쓸 수 없는 상태
const SESSION_GONE_CODES = new Set([
  'AGENT_SESSION_NOT_FOUND',
  'AGENT_SESSION_EXPIRED',
  'AGENT_SESSION_NOT_READY',
]);

const AUTH_CODES = new Set(['AUTH_TOKEN_MISSING', 'AUTH_TOKEN_INVALID', 'AUTH_TOKEN_EXPIRED']);

// 앱이 이동할 수 있는 action 종류 → 화면 이름과 버튼 문구
const ACTION_ROUTES = {
  product_recommendation: { screen: 'ProductRecommendation', label: '추천 상품 보기' },
  dental_pass: { screen: 'DentalPass', label: 'Dental Pass 만들기' },
  shopify_cart: { screen: 'ProductRecommendation', label: '장바구니 담기' },
};

// tool_name → 사용자에게 보여줄 안전한 요약 문구(내부 값 노출 금지)
const TOOL_LABELS = {
  calculate_oop_cost: '예상 자기부담 비용을 계산했어요',
};

function toolLabel(name) {
  return TOOL_LABELS[name] || '추가 정보를 확인했어요';
}

/** 서버 메시지를 화면용으로 정규화한다. */
function normalizeMessage(m) {
  return {
    key: `s${m.seq_no}`,
    seq_no: m.seq_no,
    role: m.role,
    type: m.type,
    content: m.content,
    toolResults: Array.isArray(m.tool_results) ? m.tool_results : [],
    actions: Array.isArray(m.actions) ? m.actions : [],
    disclaimer: m.disclaimer || null,
    pending: false,
    failed: false,
  };
}

export default function AgentChatScreen({ route, navigation }) {
  const historyId = route?.params?.historyId || null;
  const surveySessionId = route?.params?.surveySessionId || null;

  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [phase, setPhase] = useState('loading'); // loading | ready | error | session_gone | auth_required
  const [error, setError] = useState(null); // { code, message }
  const [sending, setSending] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextBeforeSeq, setNextBeforeSeq] = useState(null);

  const listRef = useRef(null);
  const mountedRef = useRef(true);
  const sendingRef = useRef(false); // 동기 이중 탭 가드
  // 진행 중인 논리적 전송의 client_message_id. 재시도에서 그대로 재사용한다.
  const pendingIdRef = useRef(null);
  const pendingTextRef = useRef('');
  const userIdRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyError = useCallback((err) => {
    const code = err?.errorCode || null;
    if (AUTH_CODES.has(code)) {
      setPhase('auth_required');
    } else if (SESSION_GONE_CODES.has(code)) {
      setPhase('session_gone');
      clearChatSession();
    } else {
      setPhase('error');
    }
    setError({ code, message: err?.message || '요청 처리 중 오류가 발생했습니다.' });
  }, []);

  // --- 초기화: 저장된 Session 복원 또는 신규 생성 ---
  const bootstrap = useCallback(async () => {
    setPhase('loading');
    setError(null);

    let userId = null;
    try {
      userId = await getUserId();
    } catch (e) {
      userId = null;
    }
    userIdRef.current = userId;

    // 1) 저장된 Session 식별자 복원 (다른 사용자면 loadChatSession 이 폐기한다)
    const saved = await loadChatSession(userId);
    if (saved?.sessionId) {
      try {
        const data = await getAgentMessages(saved.sessionId, { limit: PAGE_LIMIT });
        if (!mountedRef.current) return;
        setSessionId(saved.sessionId);
        setMessages((data?.messages || []).map(normalizeMessage));
        setHasMore(!!data?.has_more);
        setNextBeforeSeq(data?.next_before_seq ?? null);
        setPhase('ready');
        return;
      } catch (err) {
        if (!mountedRef.current) return;
        const code = err?.errorCode || null;
        if (!SESSION_GONE_CODES.has(code)) {
          applyError(err);
          return;
        }
        // 세션이 사라졌으면 아래에서 새로 만든다.
        await clearChatSession();
      }
    }

    // 2) 신규 Session 생성 — history_id 가 있어야 만들 수 있다.
    if (!historyId) {
      setPhase('error');
      setError({
        code: 'HISTORY_REQUIRED',
        message: '사진 분석을 먼저 완료하면 상담을 시작할 수 있어요.',
      });
      return;
    }

    try {
      const created = await createSession(
        { history_id: historyId, survey_session_id: surveySessionId || undefined },
        String(uuid.v4()),
      );
      if (!mountedRef.current) return;

      if (created?.status !== 'ready' || !created?.session_id) {
        setPhase('error');
        setError({
          code: created?.status || 'SESSION_NOT_READY',
          message: '분석 결과를 준비하는 중이에요. 잠시 후 다시 시도해 주세요.',
        });
        return;
      }

      setSessionId(created.session_id);
      setMessages([]);
      setHasMore(false);
      setNextBeforeSeq(null);
      setPhase('ready');
      await saveChatSession({
        userId,
        sessionId: created.session_id,
        historyId,
        surveySessionId,
        lastReadSeq: 0,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      applyError(err);
    }
  }, [historyId, surveySessionId, applyError]);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // --- 과거 메시지 더 불러오기 ---
  const loadOlder = useCallback(async () => {
    if (!sessionId || !hasMore || loadingMore || nextBeforeSeq === null) return;
    setLoadingMore(true);
    try {
      const data = await getAgentMessages(sessionId, {
        beforeSeq: nextBeforeSeq,
        limit: PAGE_LIMIT,
      });
      if (!mountedRef.current) return;
      const older = (data?.messages || []).map(normalizeMessage);
      setMessages((prev) => [...older, ...prev]);
      setHasMore(!!data?.has_more);
      setNextBeforeSeq(data?.next_before_seq ?? null);
    } catch (err) {
      // 과거 불러오기 실패는 현재 대화를 막지 않는다. 조용히 중단한다.
      if (mountedRef.current) setHasMore(false);
    } finally {
      if (mountedRef.current) setLoadingMore(false);
    }
  }, [sessionId, hasMore, loadingMore, nextBeforeSeq]);

  // --- 전송 ---
  const doSend = useCallback(
    async (text, clientMessageId) => {
      setSending(true);
      setError(null);

      try {
        const data = await sendAgentMessage(sessionId, text, clientMessageId);
        if (!mountedRef.current) return;

        const assistant = data?.assistant_message;
        setMessages((prev) => {
          const next = prev.map((m) =>
            m.key === `c${clientMessageId}` ? { ...m, pending: false, failed: false } : m,
          );
          if (assistant) {
            next.push({
              key: `a${clientMessageId}`,
              seq_no: null,
              role: 'assistant',
              type: 'text',
              content: assistant.content,
              toolResults: (assistant.tool_results || []).map((t) => ({ tool_name: t.tool_name })),
              actions: [],
              disclaimer: assistant.disclaimer || null,
              pending: false,
              failed: false,
            });
          }
          return next;
        });

        pendingIdRef.current = null;
        pendingTextRef.current = '';
      } catch (err) {
        if (!mountedRef.current) return;
        setMessages((prev) =>
          prev.map((m) => (m.key === `c${clientMessageId}` ? { ...m, pending: false, failed: true } : m)),
        );
        applyError(err);
      } finally {
        if (mountedRef.current) setSending(false);
        sendingRef.current = false;
      }
    },
    [sessionId, applyError],
  );

  const handleSend = useCallback(() => {
    if (sendingRef.current) return; // 동기 이중 탭 가드
    const text = input.trim();
    if (!text || text.length > MESSAGE_MAX_LENGTH || !sessionId) return;

    sendingRef.current = true;
    // 전송 시작 전에 1회 생성. 재시도에서 같은 값을 재사용한다.
    const clientMessageId = String(uuid.v4());
    pendingIdRef.current = clientMessageId;
    pendingTextRef.current = text;

    setMessages((prev) => [
      ...prev,
      {
        key: `c${clientMessageId}`,
        seq_no: null,
        role: 'user',
        type: 'text',
        content: text,
        toolResults: [],
        actions: [],
        disclaimer: null,
        pending: true,
        failed: false,
      },
    ]);
    setInput('');
    doSend(text, clientMessageId);
  }, [input, sessionId, doSend]);

  // 네트워크 실패 재시도 — 같은 client_message_id 를 유지한다(중복 생성 방지).
  const handleRetry = useCallback(() => {
    if (sendingRef.current) return;
    const id = pendingIdRef.current;
    const text = pendingTextRef.current;
    if (!id || !text) return;
    sendingRef.current = true;
    setMessages((prev) =>
      prev.map((m) => (m.key === `c${id}` ? { ...m, pending: true, failed: false } : m)),
    );
    doSend(text, id);
  }, [doSend]);

  const canRetry = !!error && RETRY_SAME_ID_CODES.has(error.code) && !!pendingIdRef.current;

  const scrollToBottom = useCallback(() => {
    listRef.current?.scrollToEnd?.({ animated: true });
  }, []);

  useEffect(() => {
    if (messages.length > 0) {
      const t = setTimeout(scrollToBottom, 50);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [messages.length, scrollToBottom]);

  const goAction = useCallback(
    (type) => {
      const target = ACTION_ROUTES[type];
      if (!target || !sessionId) return;
      navigation.navigate(target.screen, { sessionId });
    },
    [navigation, sessionId],
  );

  // --- 렌더 ---
  const renderItem = useCallback(
    ({ item }) => {
      const isUser = item.role === 'user';
      const body = item.content || (isUser ? '' : '답변을 표시할 수 없어요.');

      const label = `${isUser ? '내 메시지' : 'BloomDent 상담'}: ${body}`;

      return (
        <View
          style={[styles.bubbleRow, isUser ? styles.rowRight : styles.rowLeft]}
          accessible
          accessibilityRole="text"
          accessibilityLabel={label}
        >
          <View style={[styles.bubble, isUser ? styles.userBubble : styles.agentBubble]}>
            <Text style={isUser ? styles.userText : styles.agentText}>{body}</Text>

            {item.pending && (
              <Text style={styles.metaText} accessibilityLiveRegion="polite">
                보내는 중...
              </Text>
            )}
            {item.failed && <Text style={styles.failedText}>전송하지 못했어요</Text>}

            {/* tool 결과는 내부 값 대신 안전한 요약 문구로만 표시한다 */}
            {item.toolResults.length > 0 && (
              <View style={styles.toolCard}>
                {item.toolResults.map((t, i) => (
                  <Text key={`${item.key}-t${i}`} style={styles.toolText}>
                    {toolLabel(t.tool_name)}
                  </Text>
                ))}
              </View>
            )}

            {item.type === 'tool_call' && !item.content && (
              <Text style={styles.metaText}>필요한 정보를 확인하고 있어요...</Text>
            )}

            {item.type === 'unsupported' && (
              <Text style={styles.metaText}>이 앱에서 표시할 수 없는 내용이에요.</Text>
            )}

            {item.actions.map((a) => {
              const target = ACTION_ROUTES[a.type];
              if (!target) return null;
              return (
                <TouchableOpacity
                  key={`${item.key}-a${a.type}`}
                  style={styles.actionButton}
                  onPress={() => goAction(a.type)}
                  accessibilityRole="button"
                  accessibilityLabel={target.label}
                  accessibilityHint="관련 화면으로 이동합니다. 결제가 바로 진행되지는 않습니다"
                >
                  <Text style={styles.actionButtonText}>{target.label}</Text>
                </TouchableOpacity>
              );
            })}

            {!!item.disclaimer && <Text style={styles.disclaimer}>{item.disclaimer}</Text>}
          </View>
        </View>
      );
    },
    [goAction],
  );

  if (phase === 'loading') {
    return (
      <View style={styles.centered} accessibilityLiveRegion="polite">
        <ActivityIndicator accessibilityLabel="상담을 준비하는 중" />
        <Text style={styles.metaText}>상담을 준비하고 있어요...</Text>
      </View>
    );
  }

  if (phase === 'auth_required') {
    return (
      <View style={styles.centered}>
        <Text style={styles.title}>다시 로그인해 주세요</Text>
        <Text style={styles.body} accessibilityLiveRegion="assertive">
          로그인 정보가 만료되었어요. 로그인 후 상담을 이어갈 수 있어요.
        </Text>
      </View>
    );
  }

  if (phase === 'session_gone') {
    return (
      <View style={styles.centered}>
        <Text style={styles.title}>상담이 만료되었어요</Text>
        <Text style={styles.body}>이전 대화는 더 이상 이어갈 수 없어요. 새로 시작해 주세요.</Text>
        <TouchableOpacity
          style={styles.primaryButton}
          onPress={bootstrap}
          accessibilityRole="button"
          accessibilityLabel="새 상담 시작"
        >
          <Text style={styles.primaryButtonText}>새 상담 시작</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (phase === 'error' && messages.length === 0) {
    return (
      <View style={styles.centered}>
        <Text style={styles.title}>상담을 시작하지 못했어요</Text>
        <Text style={styles.errorText} accessibilityLiveRegion="assertive">
          {error?.message}
        </Text>
        <TouchableOpacity
          style={styles.primaryButton}
          onPress={bootstrap}
          accessibilityRole="button"
          accessibilityLabel="다시 시도"
        >
          <Text style={styles.primaryButtonText}>다시 시도</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const sendDisabled = sending || input.trim().length === 0;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 80 : 0}
    >
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        onEndReachedThreshold={0.2}
        ListHeaderComponent={
          hasMore ? (
            <TouchableOpacity
              style={styles.loadMoreButton}
              onPress={loadOlder}
              disabled={loadingMore}
              accessibilityRole="button"
              accessibilityLabel="이전 대화 더 보기"
              accessibilityState={{ disabled: loadingMore, busy: loadingMore }}
            >
              <Text style={styles.loadMoreText}>
                {loadingMore ? '불러오는 중...' : '이전 대화 더 보기'}
              </Text>
            </TouchableOpacity>
          ) : null
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.body}>
              분석 결과에 대해 궁금한 점을 물어보세요. 진단이 아닌 참고용 안내를 드려요.
            </Text>
          </View>
        }
      />

      {!!error && messages.length > 0 && (
        <View style={styles.errorBar} accessibilityLiveRegion="assertive">
          <Text style={styles.errorText}>{error.message}</Text>
          {canRetry && (
            <TouchableOpacity
              onPress={handleRetry}
              style={styles.retryButton}
              accessibilityRole="button"
              accessibilityLabel="다시 보내기"
              accessibilityHint="같은 메시지를 다시 보냅니다. 중복으로 처리되지 않습니다"
            >
              <Text style={styles.retryText}>다시 보내기</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <View style={styles.inputBar}>
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder="궁금한 점을 입력해 주세요"
          placeholderTextColor="#94a3b8"
          multiline
          maxLength={MESSAGE_MAX_LENGTH}
          editable={!sending}
          accessibilityLabel="메시지 입력"
          accessibilityHint="상담 내용을 입력한 뒤 보내기를 누르세요"
        />
        <TouchableOpacity
          style={[styles.sendButton, sendDisabled && styles.buttonDisabled]}
          onPress={handleSend}
          disabled={sendDisabled}
          accessibilityRole="button"
          accessibilityLabel="보내기"
          accessibilityState={{ disabled: sendDisabled, busy: sending }}
        >
          {sending ? (
            <ActivityIndicator color="#ffffff" accessibilityLabel="전송 중" />
          ) : (
            <Text style={styles.sendButtonText}>보내기</Text>
          )}
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#f8fafc' },
  listContent: { padding: 16, paddingBottom: 8 },
  empty: { paddingVertical: 40, paddingHorizontal: 8 },
  title: { fontSize: 18, fontWeight: '700', color: '#0f172a', marginBottom: 10, textAlign: 'center' },
  body: { fontSize: 14, color: '#475569', lineHeight: 20, textAlign: 'center' },
  bubbleRow: { flexDirection: 'row', marginBottom: 10 },
  rowLeft: { justifyContent: 'flex-start' },
  rowRight: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '82%', borderRadius: 14, paddingVertical: 10, paddingHorizontal: 14 },
  userBubble: { backgroundColor: '#2563eb' },
  agentBubble: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e2e8f0' },
  userText: { color: '#ffffff', fontSize: 15, lineHeight: 21 },
  agentText: { color: '#0f172a', fontSize: 15, lineHeight: 21 },
  metaText: { fontSize: 12, color: '#64748b', marginTop: 6 },
  failedText: { fontSize: 12, color: '#fecaca', marginTop: 6 },
  toolCard: {
    marginTop: 10,
    padding: 10,
    backgroundColor: '#f1f5f9',
    borderRadius: 8,
  },
  toolText: { fontSize: 13, color: '#334155', lineHeight: 18 },
  disclaimer: { fontSize: 11, color: '#64748b', marginTop: 8, lineHeight: 16 },
  actionButton: {
    marginTop: 10,
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionButtonText: { color: '#1d4ed8', fontSize: 14, fontWeight: '700' },
  loadMoreButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  loadMoreText: { color: '#2563eb', fontSize: 14, fontWeight: '600' },
  errorBar: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: '#fef2f2',
    borderTopWidth: 1,
    borderTopColor: '#fecaca',
  },
  errorText: { color: '#dc2626', fontSize: 13, lineHeight: 19 },
  retryButton: { minHeight: 48, justifyContent: 'center' },
  retryText: { color: '#b91c1c', fontSize: 14, fontWeight: '700' },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    backgroundColor: '#ffffff',
  },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 120,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 15,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  sendButton: {
    marginLeft: 8,
    minHeight: 48,
    minWidth: 72,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: '#2563eb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonText: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
  buttonDisabled: { opacity: 0.5 },
  primaryButton: {
    marginTop: 16,
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 10,
    backgroundColor: '#2563eb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
});
