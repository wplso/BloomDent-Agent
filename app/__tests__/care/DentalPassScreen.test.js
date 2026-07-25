// __tests__/care/DentalPassScreen.test.js
// Dental Pass 화면의 상태 전이 / 공유 안전성 / 접근성 속성 테스트.
// 실제 네트워크 호출 0회 (agentService 는 전부 mock).
// 테스트 값은 모두 명백한 가짜(*.invalid).

import React from 'react';
import { Share } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';

jest.mock('react-native-config', () => ({
  __esModule: true,
  default: { API_BASE_URL: 'http://10.0.2.2:3000/api' },
}));

jest.mock('../../src/services/agentService', () => ({
  createSession: jest.fn(),
  getProductRecommendations: jest.fn(),
  createShopifyCart: jest.fn(),
  createDentalPass: jest.fn(),
  revokeDentalPass: jest.fn(),
}));

import Config from 'react-native-config';
import DentalPassScreen from '../../src/screens/care/DentalPassScreen';
import { createDentalPass, revokeDentalPass } from '../../src/services/agentService';

const navigation = { navigate: jest.fn(), goBack: jest.fn() };
const FAKE_TOKEN = 'faketokenvalue-invalid';
const SHARE_PATH = `/api/dental-pass/${FAKE_TOKEN}`;

function renderScreen(params = { sessionId: 'sess-1' }) {
  return render(<DentalPassScreen route={{ params }} navigation={navigation} />);
}

const activePass = (expiresInMs = 60 * 60 * 1000) => ({
  pass_id: 'pass-1',
  share_token: FAKE_TOKEN,
  share_path: SHARE_PATH,
  expires_at: new Date(Date.now() + expiresInMs).toISOString(),
  status: 'active',
});

beforeEach(() => {
  jest.clearAllMocks();
  Config.API_BASE_URL = 'http://10.0.2.2:3000/api';
  Config.DENTAL_PASS_PUBLIC_BASE_URL = '';
  jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('DentalPassScreen 상태 UI', () => {
  test('생성 전에는 API 를 호출하지 않는다', () => {
    const { getByText } = renderScreen();
    expect(getByText('아직 만들지 않았어요')).toBeTruthy();
    expect(createDentalPass).not.toHaveBeenCalled();
  });

  test('생성 성공 시 활성 상태와 유효기간을 보여준다', async () => {
    createDentalPass.mockResolvedValue(activePass());
    const { getByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));

    await waitFor(() => getByText('Dental Pass가 준비됐어요'));
    expect(createDentalPass).toHaveBeenCalledWith('sess-1');
    expect(getByText(/유효기간:/)).toBeTruthy();
  });

  test('share_token 과 링크 문자열을 화면에 표시하지 않는다', async () => {
    createDentalPass.mockResolvedValue(activePass());
    const { getByText, queryByText, toJSON } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));

    const rendered = JSON.stringify(toJSON());
    expect(rendered).not.toContain(FAKE_TOKEN);
    expect(rendered).not.toContain('10.0.2.2');
    expect(queryByText(new RegExp(FAKE_TOKEN))).toBeNull();
  });

  test('만료 시각이 지난 Pass 는 만료 상태로 표시된다', async () => {
    createDentalPass.mockResolvedValue(activePass(-1000));
    const { getByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('유효기간이 지났어요'));
    expect(getByText('다시 만들기')).toBeTruthy();
  });

  test('철회에 성공하면 철회 상태로 전이한다', async () => {
    createDentalPass.mockResolvedValue(activePass());
    revokeDentalPass.mockResolvedValue({ pass_id: 'pass-1', status: 'revoked' });
    const { getByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));
    fireEvent.press(getByText('철회하기'));

    await waitFor(() => getByText('철회했어요'));
    expect(revokeDentalPass).toHaveBeenCalledWith('pass-1');
  });

  test('이미 없는 Pass 를 철회해도 사용자에게는 철회로 보인다', async () => {
    createDentalPass.mockResolvedValue(activePass());
    revokeDentalPass.mockRejectedValue({ status: 404, errorCode: 'DENTAL_PASS_NOT_FOUND', message: '없음' });
    const { getByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));
    fireEvent.press(getByText('철회하기'));

    await waitFor(() => getByText('철회했어요'));
  });

  test('네트워크 오류는 재시도 버튼을 제공한다', async () => {
    createDentalPass.mockRejectedValue({ status: 0, errorCode: 'NETWORK_ERROR', message: '네트워크 연결을 확인해 주세요.' });
    const { getByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('만들지 못했어요'));
    expect(getByText('네트워크 연결을 확인해 주세요.')).toBeTruthy();
    expect(getByText('다시 시도')).toBeTruthy();
  });

  test('재시도가 무의미한 오류에는 재시도 버튼을 주지 않는다', async () => {
    createDentalPass.mockRejectedValue({
      status: 409, errorCode: 'ACTIVE_DENTAL_PASS_LIMIT_REACHED', message: '활성 Pass가 너무 많아요.',
    });
    const { getByText, queryByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('만들지 못했어요'));
    expect(queryByText('다시 시도')).toBeNull();
  });

  test('세션 만료 오류는 만료 상태로 처리한다', async () => {
    createDentalPass.mockRejectedValue({ status: 410, errorCode: 'AGENT_SESSION_EXPIRED', message: '세션 만료' });
    const { getByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('유효기간이 지났어요'));
  });

  test('빠른 이중 탭에도 생성 요청은 1회', async () => {
    createDentalPass.mockResolvedValue(activePass());
    const { getByText } = renderScreen();

    const button = getByText('Dental Pass 만들기');
    fireEvent.press(button);
    fireEvent.press(button);

    await waitFor(() => getByText('Dental Pass가 준비됐어요'));
    expect(createDentalPass).toHaveBeenCalledTimes(1);
  });
});

describe('공유 안전성', () => {
  test('개발용 로컬 주소면 공유 버튼이 비활성화되고 이유를 안내한다', async () => {
    createDentalPass.mockResolvedValue(activePass());
    const { getByText, getByLabelText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));

    const shareButton = getByLabelText('링크 공유');
    expect(shareButton.props.accessibilityState.disabled).toBe(true);
    expect(getByText(/개발용 주소/)).toBeTruthy();

    fireEvent.press(shareButton);
    expect(Share.share).not.toHaveBeenCalled();
  });

  test('공개 HTTPS 주소가 설정되면 공유가 활성화된다', async () => {
    Config.DENTAL_PASS_PUBLIC_BASE_URL = 'https://pass.invalid';
    createDentalPass.mockResolvedValue(activePass());
    const { getByText, getByLabelText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));

    const shareButton = getByLabelText('링크 공유');
    expect(shareButton.props.accessibilityState.disabled).toBe(false);

    fireEvent.press(shareButton);
    await waitFor(() => expect(Share.share).toHaveBeenCalledTimes(1));
    expect(Share.share).toHaveBeenCalledWith({ message: `https://pass.invalid${SHARE_PATH}` });
    await waitFor(() => getByText('공유를 완료했어요.'));
  });

  test('공유 취소는 오류로 처리하지 않는다', async () => {
    Config.DENTAL_PASS_PUBLIC_BASE_URL = 'https://pass.invalid';
    Share.share.mockResolvedValue({ action: 'dismissedAction' });
    createDentalPass.mockResolvedValue(activePass());
    const { getByText, getByLabelText, queryByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));
    fireEvent.press(getByLabelText('링크 공유'));

    await waitFor(() => expect(Share.share).toHaveBeenCalled());
    expect(queryByText('공유를 완료했어요.')).toBeNull();
    expect(queryByText(/공유에 실패/)).toBeNull();
  });

  test('공유 실패는 사용자에게 안내하고 URL 을 노출하지 않는다', async () => {
    Config.DENTAL_PASS_PUBLIC_BASE_URL = 'https://pass.invalid';
    Share.share.mockRejectedValue(new Error('share failed'));
    createDentalPass.mockResolvedValue(activePass());
    const { getByText, getByLabelText, toJSON } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));
    fireEvent.press(getByLabelText('링크 공유'));

    await waitFor(() => getByText('공유에 실패했어요. 다시 시도해 주세요.'));
    expect(JSON.stringify(toJSON())).not.toContain(FAKE_TOKEN);
  });

  test('토큰 값을 로그로 출력하지 않는다', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    createDentalPass.mockResolvedValue(activePass());
    const { getByText } = renderScreen();

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));

    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ');
    expect(logged).not.toContain(FAKE_TOKEN);
  });
});

describe('접근성', () => {
  test('주요 버튼에 role 과 label 이 있다', async () => {
    createDentalPass.mockResolvedValue(activePass());
    const { getByText, getByLabelText } = renderScreen();

    const createButton = getByLabelText('Dental Pass 만들기');
    expect(createButton.props.accessibilityRole).toBe('button');

    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));

    expect(getByLabelText('링크 공유').props.accessibilityRole).toBe('button');
    expect(getByLabelText('Dental Pass 철회').props.accessibilityRole).toBe('button');
  });

  test('철회 진행 중에는 버튼이 disabled/busy 로 표시된다', async () => {
    createDentalPass.mockResolvedValue(activePass());
    let resolveRevoke;
    revokeDentalPass.mockImplementation(() => new Promise((r) => { resolveRevoke = r; }));

    const { getByText, getByLabelText } = renderScreen();
    fireEvent.press(getByText('Dental Pass 만들기'));
    await waitFor(() => getByText('Dental Pass가 준비됐어요'));

    fireEvent.press(getByText('철회하기'));
    await waitFor(() => getByText('철회하는 중...'));

    const revokeButton = getByLabelText('Dental Pass 철회');
    expect(revokeButton.props.accessibilityState).toMatchObject({ disabled: true, busy: true });

    resolveRevoke({ pass_id: 'pass-1', status: 'revoked' });
    await waitFor(() => getByText('철회했어요'));
  });
});
