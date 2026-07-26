// __tests__/care/AgentChatScreen.test.js
// Agent 채팅 화면의 Session 초기화 / 전송 멱등성 / 복구 / Tool·action 카드 / 접근성 테스트.
// 실제 네트워크 호출 0회 (agentService 는 전부 mock).
// 테스트 값은 모두 명백한 가짜(*.invalid).

import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('react-native-config', () => ({
  __esModule: true,
  default: { API_BASE_URL: 'https://api.invalid/api' },
}));

const mockV4 = jest.fn(() => 'fixed-client-id');
jest.mock('react-native-uuid', () => ({
  __esModule: true,
  default: { v4: (...args) => mockV4(...args) },
}));

jest.mock('../../src/services/agentService', () => ({
  createSession: jest.fn(),
  sendAgentMessage: jest.fn(),
  getAgentMessages: jest.fn(),
  getProductRecommendations: jest.fn(),
  createShopifyCart: jest.fn(),
  createDentalPass: jest.fn(),
  revokeDentalPass: jest.fn(),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import AgentChatScreen from '../../src/screens/care/AgentChatScreen';
import { createSession, sendAgentMessage, getAgentMessages } from '../../src/services/agentService';
import { CHAT_SESSION_KEY, saveChatSession, loadChatSession } from '../../src/utils/chatSession';

const navigation = { navigate: jest.fn(), goBack: jest.fn() };
const SESSION_ID = 'sess-invalid-1';
const HISTORY_ID = 'hist-invalid-1';

function renderScreen(params = { historyId: HISTORY_ID }) {
  return render(<AgentChatScreen route={{ params }} navigation={navigation} />);
}

const emptyHistory = { messages: [], has_more: false, next_before_seq: null };

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  mockV4.mockReturnValue('fixed-client-id');
  await AsyncStorage.setItem('user_id', '4');
  createSession.mockResolvedValue({ status: 'ready', session_id: SESSION_ID });
  getAgentMessages.mockResolvedValue(emptyHistory);
});

describe('Session 초기화', () => {
  test('저장된 Session 이 없으면 새로 만든다', async () => {
    const { getByLabelText } = renderScreen();

    await waitFor(() => getByLabelText('메시지 입력'));
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession.mock.calls[0][0]).toMatchObject({ history_id: HISTORY_ID });
  });

  test('생성된 Session 식별자가 저장된다(본문은 저장하지 않음)', async () => {
    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    await waitFor(async () => {
      const raw = await AsyncStorage.getItem(CHAT_SESSION_KEY);
      expect(raw).not.toBeNull();
    });

    const record = JSON.parse(await AsyncStorage.getItem(CHAT_SESSION_KEY));
    expect(record.sessionId).toBe(SESSION_ID);
    expect(Object.keys(record).sort()).toEqual(
      ['historyId', 'lastReadSeq', 'sessionId', 'surveySessionId', 'updatedAt', 'userId'].sort(),
    );
    // 대화 본문이 저장되면 안 된다.
    expect(JSON.stringify(record)).not.toContain('messages');
  });

  test('저장된 Session 이 있으면 새로 만들지 않고 기록을 불러온다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages.mockResolvedValue({
      messages: [
        { seq_no: 1, role: 'user', type: 'text', content: '이전 질문', tool_results: [], actions: [] },
        { seq_no: 2, role: 'assistant', type: 'text', content: '이전 답변', tool_results: [], actions: [] },
      ],
      has_more: false,
      next_before_seq: null,
    });

    const { getByText } = renderScreen();

    await waitFor(() => getByText('이전 답변'));
    expect(createSession).not.toHaveBeenCalled();
    expect(getAgentMessages).toHaveBeenCalledWith(SESSION_ID, { limit: 30 });
  });

  test('history_id 가 없고 저장된 Session 도 없으면 안내한다', async () => {
    const { getByText } = renderScreen({});
    await waitFor(() => getByText(/사진 분석을 먼저 완료하면/));
    expect(createSession).not.toHaveBeenCalled();
  });

  test('Session 이 만료되면 만료 화면을 보여주고 로컬 상태를 지운다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages.mockRejectedValue({ status: 410, errorCode: 'AGENT_SESSION_EXPIRED', message: '만료' });
    createSession.mockRejectedValue({ status: 410, errorCode: 'AGENT_SESSION_EXPIRED', message: '만료' });

    const { getByText } = renderScreen();

    await waitFor(() => getByText('상담이 만료되었어요'));
    expect(await AsyncStorage.getItem(CHAT_SESSION_KEY)).toBeNull();
  });

  test('인증이 만료되면 재로그인을 안내한다', async () => {
    createSession.mockRejectedValue({ status: 401, errorCode: 'AUTH_TOKEN_EXPIRED', message: '만료' });

    const { getByText } = renderScreen();
    await waitFor(() => getByText('다시 로그인해 주세요'));
  });
});

describe('메시지 전송', () => {
  test('전송 시 client_message_id 를 함께 보낸다', async () => {
    sendAgentMessage.mockResolvedValue({
      user_message: { id: '1', role: 'user', content: '안녕' },
      assistant_message: { id: '2', role: 'assistant', content: '반가워요', tool_results: [] },
    });

    const { getByLabelText, getByText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    fireEvent.changeText(getByLabelText('메시지 입력'), '안녕');
    fireEvent.press(getByLabelText('보내기'));

    await waitFor(() => getByText('반가워요'));
    expect(sendAgentMessage).toHaveBeenCalledWith(SESSION_ID, '안녕', 'fixed-client-id');
  });

  test('빠른 이중 탭에도 전송은 1회', async () => {
    sendAgentMessage.mockResolvedValue({ assistant_message: { content: 'ok', tool_results: [] } });

    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    fireEvent.changeText(getByLabelText('메시지 입력'), '안녕');
    const button = getByLabelText('보내기');
    fireEvent.press(button);
    fireEvent.press(button);

    await waitFor(() => expect(sendAgentMessage).toHaveBeenCalledTimes(1));
  });

  test('네트워크 실패 후 재시도는 같은 client_message_id 를 재사용한다', async () => {
    sendAgentMessage
      .mockRejectedValueOnce({ status: 0, errorCode: 'NETWORK_ERROR', message: '네트워크 연결을 확인해 주세요.' })
      .mockResolvedValueOnce({ assistant_message: { content: '복구됨', tool_results: [] } });
    mockV4.mockReturnValueOnce('session-key').mockReturnValueOnce('client-id-1').mockReturnValueOnce('client-id-2');

    const { getByLabelText, getByText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    fireEvent.changeText(getByLabelText('메시지 입력'), '안녕');
    fireEvent.press(getByLabelText('보내기'));

    await waitFor(() => getByText('네트워크 연결을 확인해 주세요.'));
    fireEvent.press(getByLabelText('다시 보내기'));

    await waitFor(() => getByText('복구됨'));
    expect(sendAgentMessage).toHaveBeenCalledTimes(2);
    // 두 호출의 client_message_id 가 같아야 중복 생성되지 않는다.
    expect(sendAgentMessage.mock.calls[1][2]).toBe(sendAgentMessage.mock.calls[0][2]);
  });

  test('빈 입력은 전송되지 않는다', async () => {
    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    fireEvent.changeText(getByLabelText('메시지 입력'), '   ');
    fireEvent.press(getByLabelText('보내기'));

    expect(sendAgentMessage).not.toHaveBeenCalled();
  });

  test('재시도가 무의미한 오류에는 다시 보내기를 제공하지 않는다', async () => {
    sendAgentMessage.mockRejectedValue({
      status: 409, errorCode: 'CLIENT_MESSAGE_ID_CONFLICT', message: '중복 요청입니다.',
    });

    const { getByLabelText, getByText, queryByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    fireEvent.changeText(getByLabelText('메시지 입력'), '안녕');
    fireEvent.press(getByLabelText('보내기'));

    await waitFor(() => getByText('중복 요청입니다.'));
    expect(queryByLabelText('다시 보내기')).toBeNull();
  });
});

describe('Tool / action 렌더링', () => {
  test('tool 결과는 내부 값 대신 안전한 요약 문구로 표시한다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages.mockResolvedValue({
      messages: [
        {
          seq_no: 1,
          role: 'assistant',
          type: 'tool_result',
          content: '비용을 계산했어요',
          tool_results: [{ tool_name: 'calculate_oop_cost' }],
          actions: [],
        },
      ],
      has_more: false,
      next_before_seq: null,
    });

    const { getByText, queryByText } = renderScreen();

    await waitFor(() => getByText('예상 자기부담 비용을 계산했어요'));
    // 내부 tool 식별자가 화면에 노출되면 안 된다.
    expect(queryByText(/calculate_oop_cost/)).toBeNull();
    expect(queryByText(/tool_run_id/)).toBeNull();
  });

  test('action 카드에서 추천 화면으로 이동한다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages.mockResolvedValue({
      messages: [
        {
          seq_no: 1, role: 'assistant', type: 'action_proposal', content: '이런 제품은 어떠세요?',
          tool_results: [], actions: [{ type: 'product_recommendation' }],
        },
      ],
      has_more: false,
      next_before_seq: null,
    });

    const { getByLabelText } = renderScreen();

    await waitFor(() => getByLabelText('추천 상품 보기'));
    fireEvent.press(getByLabelText('추천 상품 보기'));

    expect(navigation.navigate).toHaveBeenCalledWith('ProductRecommendation', { sessionId: SESSION_ID });
  });

  test('Dental Pass action 은 생성 화면으로 이동한다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages.mockResolvedValue({
      messages: [
        { seq_no: 1, role: 'assistant', type: 'action_proposal', content: 'x', tool_results: [], actions: [{ type: 'dental_pass' }] },
      ],
      has_more: false, next_before_seq: null,
    });

    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('Dental Pass 만들기'));
    fireEvent.press(getByLabelText('Dental Pass 만들기'));

    expect(navigation.navigate).toHaveBeenCalledWith('DentalPass', { sessionId: SESSION_ID });
  });

  test('지원하지 않는 메시지 타입은 안전한 안내로 대체한다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages.mockResolvedValue({
      messages: [
        { seq_no: 1, role: 'assistant', type: 'unsupported', content: null, tool_results: [], actions: [] },
      ],
      has_more: false, next_before_seq: null,
    });

    const { getByText } = renderScreen();
    await waitFor(() => getByText('이 앱에서 표시할 수 없는 내용이에요.'));
  });
});

describe('이전 대화 불러오기', () => {
  test('has_more 면 더 보기 버튼으로 과거를 이어 붙인다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages
      .mockResolvedValueOnce({
        messages: [{ seq_no: 5, role: 'user', type: 'text', content: '최근', tool_results: [], actions: [] }],
        has_more: true,
        next_before_seq: 5,
      })
      .mockResolvedValueOnce({
        messages: [{ seq_no: 4, role: 'user', type: 'text', content: '과거', tool_results: [], actions: [] }],
        has_more: false,
        next_before_seq: null,
      });

    const { getByLabelText, getByText } = renderScreen();

    await waitFor(() => getByLabelText('이전 대화 더 보기'));
    fireEvent.press(getByLabelText('이전 대화 더 보기'));

    await waitFor(() => getByText('과거'));
    expect(getAgentMessages).toHaveBeenLastCalledWith(SESSION_ID, { beforeSeq: 5, limit: 30 });
  });
});

describe('Session 격리', () => {
  test('다른 사용자가 로그인하면 이전 사용자의 Session 을 쓰지 않는다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    await AsyncStorage.setItem('user_id', '9');

    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    // 이전 사용자 Session 을 재사용하지 않고 새로 만든다.
    expect(getAgentMessages).not.toHaveBeenCalled();
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  test('loadChatSession 은 다른 사용자 기록을 폐기한다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    expect(await loadChatSession(9)).toBeNull();
    expect(await AsyncStorage.getItem(CHAT_SESSION_KEY)).toBeNull();
  });

  test('깨진 JSON 은 안전하게 폐기한다', async () => {
    await AsyncStorage.setItem(CHAT_SESSION_KEY, '{broken');
    expect(await loadChatSession(4)).toBeNull();
    expect(await AsyncStorage.getItem(CHAT_SESSION_KEY)).toBeNull();
  });
});

describe('접근성', () => {
  test('입력창과 전송 버튼에 label/role 이 있다', async () => {
    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    expect(getByLabelText('보내기').props.accessibilityRole).toBe('button');
    expect(getByLabelText('메시지 입력').props.accessibilityHint).toBeTruthy();
  });

  test('입력이 비면 전송 버튼이 disabled 로 표시된다', async () => {
    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('메시지 입력'));

    expect(getByLabelText('보내기').props.accessibilityState.disabled).toBe(true);

    fireEvent.changeText(getByLabelText('메시지 입력'), '안녕');
    expect(getByLabelText('보내기').props.accessibilityState.disabled).toBe(false);
  });

  test('메시지에 accessibilityLabel 이 붙는다', async () => {
    await saveChatSession({ userId: 4, sessionId: SESSION_ID, historyId: HISTORY_ID });
    getAgentMessages.mockResolvedValue({
      messages: [{ seq_no: 1, role: 'assistant', type: 'text', content: '안내드릴게요', tool_results: [], actions: [] }],
      has_more: false, next_before_seq: null,
    });

    const { getByLabelText } = renderScreen();
    await waitFor(() => getByLabelText('BloomDent 상담: 안내드릴게요'));
  });
});
