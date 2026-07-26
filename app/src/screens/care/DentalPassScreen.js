// src/screens/care/DentalPassScreen.js
//
// Dental Pass 발급/철회/공유 화면.
//
// 원칙:
// - 발급은 사용자의 명시적 동의(consent) 탭 이후에만 호출한다. 화면 진입만으로
//   POST 하지 않는다.
// - share_token / 링크 문자열을 화면에 그대로 표시하지 않고 로그로도 남기지 않는다.
//   공유는 OS 공유 시트(Share)로만 넘긴다.
// - 개발용 로컬 주소(10.0.2.2 등)는 외부 공유가 불가능하므로 공유 버튼을 막고
//   이유를 한국어로 설명한다.
// - 상태: idle(생성 전) / creating / active / expired / revoked / error
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Share,
} from 'react-native';

import { createDentalPass, revokeDentalPass } from '../../services/agentService';
import { buildDentalPassUrl, SHARE_BLOCK_MESSAGES } from '../../utils/dentalPassUrl';

// 같은 요청을 그대로 다시 시도해도 안전한 오류들
const RETRYABLE_CODES = new Set(['NETWORK_ERROR', 'AGENT_TIMEOUT', 'INVALID_RESPONSE']);

// 서버가 만료/철회를 구분해서 알려주는 코드
const EXPIRED_CODES = new Set(['DENTAL_PASS_EXPIRED', 'AGENT_SESSION_EXPIRED']);
const REVOKED_CODES = new Set(['DENTAL_PASS_REVOKED']);

function formatExpiresAt(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}. ${pad(date.getMonth() + 1)}. ${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export default function DentalPassScreen({ route, navigation }) {
  const sessionId = route?.params?.sessionId;

  const [phase, setPhase] = useState('idle'); // idle | creating | active | expired | revoked | error
  const [pass, setPass] = useState(null); // { pass_id, share_path, expires_at }
  const [error, setError] = useState(null); // { code, message }
  const [shareError, setShareError] = useState(null);
  const [shareDone, setShareDone] = useState(false);
  const [revoking, setRevoking] = useState(false);

  const busyRef = useRef(false); // 동기 이중 탭 가드
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 만료 시각이 지나면 화면 상태를 만료로 내린다(서버 재확인 없이도 UI 는 정직해야 한다).
  useEffect(() => {
    if (phase !== 'active' || !pass?.expires_at) return undefined;
    const remaining = new Date(pass.expires_at).getTime() - Date.now();
    if (remaining <= 0) {
      setPhase('expired');
      return undefined;
    }
    const timer = setTimeout(() => {
      if (mountedRef.current) setPhase('expired');
    }, Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [phase, pass]);

  const link = useMemo(
    () => (pass?.share_path ? buildDentalPassUrl(pass.share_path, undefined, pass.share_url) : null),
    [pass],
  );

  const handleCreate = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;

    setPhase('creating');
    setError(null);
    setShareError(null);
    setShareDone(false);

    try {
      const data = await createDentalPass(sessionId);
      if (!mountedRef.current) return;
      // share_token 값 자체는 상태에 담지 않는다. 링크 생성에 필요한 share_path 만 쓴다.
      setPass({
        pass_id: data?.pass_id,
        share_path: data?.share_path,
        // 서버가 완성해 준 공개 URL(있으면 이쪽이 우선). 화면에 표시하지 않는다.
        share_url: data?.share_url || null,
        expires_at: data?.expires_at,
      });
      setPhase('active');
    } catch (err) {
      if (!mountedRef.current) return;
      const code = err?.errorCode || null;
      if (EXPIRED_CODES.has(code)) {
        setPhase('expired');
      } else if (REVOKED_CODES.has(code)) {
        setPhase('revoked');
      } else {
        setError({ code, message: err?.message || '요청 처리 중 오류가 발생했습니다.' });
        setPhase('error');
      }
    } finally {
      busyRef.current = false;
    }
  }, [sessionId]);

  const handleRevoke = useCallback(async () => {
    if (busyRef.current || !pass?.pass_id) return;
    busyRef.current = true;
    setRevoking(true);
    setError(null);

    try {
      await revokeDentalPass(pass.pass_id);
      if (!mountedRef.current) return;
      setPhase('revoked');
    } catch (err) {
      if (!mountedRef.current) return;
      const code = err?.errorCode || null;
      if (code === 'DENTAL_PASS_NOT_FOUND') {
        // 이미 없어진 Pass. 사용자 입장에서는 철회된 것과 같다.
        setPhase('revoked');
      } else {
        setError({ code, message: err?.message || '철회 중 오류가 발생했습니다.' });
      }
    } finally {
      setRevoking(false);
      busyRef.current = false;
    }
  }, [pass]);

  const handleShare = useCallback(async () => {
    setShareError(null);
    setShareDone(false);

    if (!link || !link.shareable) {
      setShareError(SHARE_BLOCK_MESSAGES[link?.reason] || SHARE_BLOCK_MESSAGES.MISSING_BASE_URL);
      return;
    }

    try {
      // URL 은 OS 공유 시트로만 넘긴다. 화면 표시/로그 출력 없음.
      const result = await Share.share({ message: link.url });
      if (!mountedRef.current) return;
      if (result?.action === Share.dismissedAction) {
        return; // 사용자가 취소한 것은 오류가 아니다.
      }
      setShareDone(true);
    } catch (err) {
      if (!mountedRef.current) return;
      setShareError('공유에 실패했어요. 다시 시도해 주세요.');
    }
  }, [link]);

  const canRetry = phase === 'error' && (!error?.code || RETRYABLE_CODES.has(error.code));

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.title} accessibilityRole="header">
        Dental Pass
      </Text>
      <Text style={styles.subtitle}>
        치과에 보여줄 수 있는 요약 링크를 만듭니다. 링크를 가진 사람은 요약을 볼 수 있으니
        필요한 사람에게만 공유해 주세요.
      </Text>

      {/* ── 생성 전 ── */}
      {phase === 'idle' && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>아직 만들지 않았어요</Text>
          <Text style={styles.body}>
            만들기를 누르면 요약 링크가 생성됩니다. 기본 유효기간은 24시간이며 언제든 철회할 수
            있어요.
          </Text>
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={handleCreate}
            accessibilityRole="button"
            accessibilityLabel="Dental Pass 만들기"
            accessibilityHint="치과에 보여줄 요약 링크를 생성합니다"
          >
            <Text style={styles.primaryButtonText}>Dental Pass 만들기</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ── 생성 중 ── */}
      {phase === 'creating' && (
        <View style={styles.card} accessibilityLiveRegion="polite">
          <ActivityIndicator accessibilityLabel="Dental Pass 생성 중" />
          <Text style={styles.body}>Dental Pass를 만들고 있어요...</Text>
        </View>
      )}

      {/* ── 생성 성공(활성) ── */}
      {phase === 'active' && (
        <View style={styles.card} accessibilityLiveRegion="polite">
          <Text style={styles.cardTitle}>Dental Pass가 준비됐어요</Text>
          {formatExpiresAt(pass?.expires_at) && (
            <Text style={styles.body}>유효기간: {formatExpiresAt(pass.expires_at)}까지</Text>
          )}
          <Text style={styles.caption}>
            보안을 위해 링크 주소는 화면에 표시하지 않습니다. 공유 버튼으로만 전달해 주세요.
          </Text>

          <TouchableOpacity
            style={[styles.primaryButton, !link?.shareable && styles.buttonDisabled]}
            onPress={handleShare}
            disabled={!link?.shareable}
            accessibilityRole="button"
            accessibilityLabel="링크 공유"
            accessibilityState={{ disabled: !link?.shareable }}
            accessibilityHint={
              link?.shareable
                ? '공유 시트를 열어 링크를 전달합니다'
                : SHARE_BLOCK_MESSAGES[link?.reason] || SHARE_BLOCK_MESSAGES.MISSING_BASE_URL
            }
          >
            <Text style={styles.primaryButtonText}>링크 공유</Text>
          </TouchableOpacity>

          {!link?.shareable && (
            <Text style={styles.warning} accessibilityLiveRegion="polite">
              {SHARE_BLOCK_MESSAGES[link?.reason] || SHARE_BLOCK_MESSAGES.MISSING_BASE_URL}
            </Text>
          )}
          {shareDone && (
            <Text style={styles.success} accessibilityLiveRegion="polite">
              공유를 완료했어요.
            </Text>
          )}
          {shareError && (
            <Text style={styles.error} accessibilityLiveRegion="assertive">
              {shareError}
            </Text>
          )}

          <TouchableOpacity
            style={[styles.secondaryButton, revoking && styles.buttonDisabled]}
            onPress={handleRevoke}
            disabled={revoking}
            accessibilityRole="button"
            accessibilityLabel="Dental Pass 철회"
            accessibilityState={{ disabled: revoking, busy: revoking }}
            accessibilityHint="링크를 즉시 사용할 수 없게 만듭니다"
          >
            <Text style={styles.secondaryButtonText}>
              {revoking ? '철회하는 중...' : '철회하기'}
            </Text>
          </TouchableOpacity>

          {error && (
            <Text style={styles.error} accessibilityLiveRegion="assertive">
              {error.message}
            </Text>
          )}
        </View>
      )}

      {/* ── 만료 ── */}
      {phase === 'expired' && (
        <View style={styles.card} accessibilityLiveRegion="polite">
          <Text style={styles.cardTitle}>유효기간이 지났어요</Text>
          <Text style={styles.body}>
            이 링크는 더 이상 열리지 않습니다. 필요하면 새로 만들어 주세요.
          </Text>
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={handleCreate}
            accessibilityRole="button"
            accessibilityLabel="Dental Pass 다시 만들기"
          >
            <Text style={styles.primaryButtonText}>다시 만들기</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ── 철회됨 ── */}
      {phase === 'revoked' && (
        <View style={styles.card} accessibilityLiveRegion="polite">
          <Text style={styles.cardTitle}>철회했어요</Text>
          <Text style={styles.body}>
            이 링크는 즉시 사용할 수 없게 되었습니다. 필요하면 새로 만들 수 있어요.
          </Text>
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={handleCreate}
            accessibilityRole="button"
            accessibilityLabel="Dental Pass 다시 만들기"
          >
            <Text style={styles.primaryButtonText}>다시 만들기</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ── 오류(네트워크 포함) ── */}
      {phase === 'error' && (
        <View style={styles.card} accessibilityLiveRegion="assertive">
          <Text style={styles.cardTitle}>만들지 못했어요</Text>
          <Text style={styles.error}>{error?.message}</Text>
          {canRetry ? (
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={handleCreate}
              accessibilityRole="button"
              accessibilityLabel="다시 시도"
            >
              <Text style={styles.primaryButtonText}>다시 시도</Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.caption}>
              같은 요청을 반복해도 결과가 같을 수 있어요. 잠시 후 다시 들어와 주세요.
            </Text>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  content: { padding: 20, paddingBottom: 40 },
  title: { fontSize: 22, fontWeight: '700', color: '#0f172a', marginBottom: 8 },
  subtitle: { fontSize: 14, color: '#475569', lineHeight: 20, marginBottom: 20 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  cardTitle: { fontSize: 17, fontWeight: '700', color: '#0f172a', marginBottom: 10 },
  body: { fontSize: 14, color: '#334155', lineHeight: 20, marginBottom: 8 },
  caption: { fontSize: 12, color: '#64748b', lineHeight: 18, marginBottom: 12 },
  warning: { fontSize: 13, color: '#b45309', lineHeight: 19, marginTop: 10 },
  success: { fontSize: 13, color: '#15803d', marginTop: 10 },
  error: { fontSize: 13, color: '#dc2626', lineHeight: 19, marginTop: 10, marginBottom: 8 },
  primaryButton: {
    backgroundColor: '#2563eb',
    borderRadius: 10,
    // 최소 터치 영역 48dp 확보
    minHeight: 48,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  primaryButtonText: { color: '#ffffff', fontSize: 15, fontWeight: '700' },
  secondaryButton: {
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    minHeight: 48,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 12,
  },
  secondaryButtonText: { color: '#334155', fontSize: 15, fontWeight: '600' },
  buttonDisabled: { opacity: 0.5 },
});
