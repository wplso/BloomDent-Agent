// src/screens/care/CartReviewScreen.js
//
// 6B ② 장바구니 검토/승인 화면.
// - 승인 버튼을 누르기 전에는 POST /shopify-cart 를 절대 호출하지 않는다.
// - 첫 승인 탭 즉시 버튼 disabled + 동기 ref 가드로 빠른 이중 탭을 1회로 막는다.
// - cartCreateKey 는 첫 승인 시 useRef에 1회 생성하고, 같은 논리적 요청의 수동 재시도에
//   동일하게 유지한다(새 렌더마다 재생성 금지). 자동 retry 없음.
// - 성공 후에만 예상 금액/통화/disclaimer 를 표시한다(치료비와 합산 금지).
// - checkout_url 은 문자열로 표시하지 않고, https 검증 후 Linking 으로만 연다.
import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Linking,
} from 'react-native';
import uuid from 'react-native-uuid';

import { createShopifyCart } from '../../services/agentService';
import { isSafeCheckoutUrl } from '../../utils/checkoutUrl';
import { saveCartAttempt, loadCartAttempt, clearCartAttempt } from '../../utils/cartRecovery';

// 같은 key로 수동 재시도가 안전한 오류(멱등 재현 or 순수 네트워크성)
const RETRY_SAME_KEY_CODES = new Set([
  'NETWORK_ERROR',
  'AGENT_TIMEOUT',
  'SHOPIFY_CART_IN_PROGRESS',
  'INVALID_RESPONSE',
]);

// 결과를 알 수 없는 상태. Cart 가 실제로 만들어졌을 수 있으므로 절대 재시도하지 않는다.
const OUTCOME_UNKNOWN_CODES = new Set([
  'SHOPIFY_CART_OUTCOME_UNKNOWN',
  'SHOPIFY_CART_ABORTED_BEFORE_DISPATCH',
]);

export default function CartReviewScreen({ route, navigation }) {
  const sessionId = route?.params?.sessionId;
  const proposalHash = route?.params?.proposalHash;
  const selectedItems = route?.params?.selectedItems || [];

  const [phase, setPhase] = useState('review'); // review | submitting | success | error | unknown
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null); // { code, message }
  const [openError, setOpenError] = useState(null);
  // 이전에 만든 Cart 를 서버에서 그대로 재현할 수 있는 상태인지
  const [recoverable, setRecoverable] = useState(false);
  const [confirmingOpen, setConfirmingOpen] = useState(false);

  const cartCreateKeyRef = useRef(null); // 논리적 Cart 요청 동안 동일 유지
  const submittingRef = useRef(false); // 동기 이중 탭 가드
  const openingRef = useRef(false); // 결제 페이지 이중 오픈 가드
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 화면 재진입/앱 재시작 복구:
  // checkout_url 을 저장하지 않고, 서버가 같은 Idempotency-Key 로 결과를 그대로
  // 재현해 준다는 성질만 이용한다. 여기서는 자동으로 POST 하지 않고
  // "불러오기" 버튼만 노출한다(사용자 의도 없이 네트워크 요청을 보내지 않기 위함).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!sessionId || !proposalHash) return;
      const saved = await loadCartAttempt({ sessionId, proposalHash });
      if (cancelled || !mountedRef.current) return;
      if (saved && saved.cartCreateKey) {
        cartCreateKeyRef.current = saved.cartCreateKey;
        setRecoverable(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, proposalHash]);

  const submitCart = async () => {
    // 동기 가드: 빠른 이중 탭에도 POST는 1회만.
    if (submittingRef.current) return;
    submittingRef.current = true;

    if (!cartCreateKeyRef.current) {
      cartCreateKeyRef.current = String(uuid.v4()); // 첫 승인 시 1회 생성
    }

    setPhase('submitting');
    setError(null);
    setOpenError(null);

    // Cart body에는 product_key/quantity만 전달(display_name 미포함).
    const items = selectedItems.map((it) => ({
      product_key: it.product_key,
      quantity: it.quantity,
    }));

    // 요청을 보내기 "전에" 복구 정보를 저장한다. 응답을 받지 못한 채 앱이
    // 종료돼도 같은 key 로 결과를 재현할 수 있어야 하기 때문이다.
    // checkout_url / cart id / 금액은 저장하지 않는다.
    await saveCartAttempt({
      sessionId,
      cartCreateKey: cartCreateKeyRef.current,
      proposalHash,
      items,
    });

    try {
      const data = await createShopifyCart(
        sessionId,
        { proposal_hash: proposalHash, items },
        cartCreateKeyRef.current,
      );
      if (!mountedRef.current) return;
      setResult(data || null);
      setPhase('success');
      setRecoverable(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setError({ code: e.errorCode, message: e.message });
      setPhase(OUTCOME_UNKNOWN_CODES.has(e.errorCode) ? 'unknown' : 'error');
    } finally {
      submittingRef.current = false;
    }
  };

  // 이전 시도 복구: 새 Cart 를 만드는 게 아니라, 저장해 둔 같은 Idempotency-Key 로
  // 서버가 기존 결과를 재현하게 한다(Shopify 재호출 0회).
  const recoverCart = () => {
    if (!cartCreateKeyRef.current) return;
    submitCart();
  };

  const openCheckout = async () => {
    // 동기 가드: 빠른 이중 탭에도 openURL 은 1회만. (Cart 재생성과는 무관)
    if (openingRef.current) return;

    const url = result && result.checkout_url;
    if (!isSafeCheckoutUrl(url)) {
      setOpenError('결제 페이지 주소를 확인할 수 없어요.');
      return;
    }

    // 외부 브라우저로 나가기 전에 사용자에게 한 번 명시적으로 확인받는다.
    if (!confirmingOpen) {
      setConfirmingOpen(true);
      return;
    }

    openingRef.current = true;
    try {
      const can = await Linking.canOpenURL(url);
      if (!can) {
        setOpenError('결제 페이지를 열 수 없어요.');
        return;
      }
      await Linking.openURL(url);
      // 결제 페이지를 연 뒤에는 복구 기록을 정리한다.
      // (같은 Cart 를 다시 만들 이유가 없다)
      await clearCartAttempt();
    } catch (e) {
      // URL 문자열은 로그하지 않는다.
      setOpenError('결제 페이지를 여는 중 문제가 발생했어요.');
    } finally {
      openingRef.current = false;
      if (mountedRef.current) setConfirmingOpen(false);
    }
  };

  // --- 렌더 ---

  // 성공 상태
  if (phase === 'success') {
    const total = (result && result.estimated_cart_total) || null;
    const amount = total && typeof total.amount === 'string' ? total.amount : null;
    const currency = total && typeof total.currency_code === 'string' ? total.currency_code : '';
    const isEstimated = !!(total && total.is_estimated);
    const disclaimer = result && typeof result.pricing_disclaimer === 'string' ? result.pricing_disclaimer : null;
    const hasWarnings = Array.isArray(result && result.warnings) && result.warnings.length > 0;
    const checkoutOpenable = isSafeCheckoutUrl(result && result.checkout_url);

    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>장바구니가 준비됐어요</Text>

          {amount !== null ? (
            <View style={styles.card}>
              <Text style={styles.totalLabel}>예상 결제 금액</Text>
              <Text style={styles.totalAmount}>
                {amount} {currency}
              </Text>
              {isEstimated && (
                <Text style={styles.totalNote}>예상 금액이며 결제 단계에서 달라질 수 있어요.</Text>
              )}
              {!!disclaimer && <Text style={styles.disclaimer}>{disclaimer}</Text>}
            </View>
          ) : (
            <View style={styles.card}>
              <Text style={styles.totalNote}>금액 정보를 불러오지 못했어요.</Text>
            </View>
          )}

          {hasWarnings && (
            <Text style={styles.warnNote}>
              일부 상품은 결제 페이지에서 다시 확인이 필요할 수 있어요.
            </Text>
          )}

          {!!openError && (
            <Text style={styles.errorText} accessibilityLiveRegion="assertive">
              {openError}
            </Text>
          )}

          {confirmingOpen && (
            <Text style={styles.confirmNote} accessibilityLiveRegion="polite">
              Shopify 결제 페이지를 브라우저에서 엽니다. 아직 주문이나 결제가 이루어진 것은
              아니며, 결제는 그 페이지에서 직접 진행하셔야 합니다.
            </Text>
          )}
        </ScrollView>

        <View style={styles.footer}>
          {checkoutOpenable ? (
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={openCheckout}
              accessibilityRole="button"
              accessibilityLabel={confirmingOpen ? '결제 페이지 열기' : '결제 진행'}
              accessibilityHint="Shopify 결제 페이지를 브라우저에서 엽니다. 주문이나 결제가 바로 이루어지지는 않습니다"
            >
              <Text style={styles.primaryButtonText}>
                {confirmingOpen ? '결제 페이지 열기' : '결제 진행'}
              </Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.errorText} accessibilityLiveRegion="assertive">
              결제 페이지를 여는 중 문제가 발생했어요.
            </Text>
          )}
        </View>
      </View>
    );
  }

  // 결과 불명 상태: Cart 가 실제로 만들어졌을 수 있다. 절대 새로 만들지 않는다.
  if (phase === 'unknown') {
    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>결과를 확인하지 못했어요</Text>
          <Text style={styles.errorText} accessibilityLiveRegion="assertive">
            {(error && error.message) || '결과를 확인하지 못했어요.'}
          </Text>
          <Text style={styles.errorText}>
            장바구니가 실제로 만들어졌을 수도 있어요. 중복 생성을 막기 위해 이 화면에서는
            다시 시도하지 않습니다.
          </Text>
          <Text style={styles.subtitle}>
            잠시 후 같은 추천 화면으로 다시 들어오면 이전 요청 결과를 그대로 불러올 수 있어요.
            문제가 계속되면 고객센터로 문의해 주세요.
          </Text>
        </ScrollView>
        <View style={styles.footer}>
          <TouchableOpacity
            style={styles.secondaryButton}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="돌아가기"
          >
            <Text style={styles.secondaryButtonText}>돌아가기</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // 오류 상태
  if (phase === 'error') {
    const code = error && error.code;
    const message = (error && error.message) || '문제가 발생했어요.';
    const isStale = code === 'PRODUCT_PROPOSAL_STALE';
    const canRetry = RETRY_SAME_KEY_CODES.has(code);

    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title}>장바구니를 만들지 못했어요</Text>
          <Text style={styles.errorText} accessibilityLiveRegion="assertive">
            {message}
          </Text>
        </ScrollView>
        <View style={styles.footer}>
          {isStale && (
            <TouchableOpacity
              style={styles.primaryButton}
              accessibilityRole="button"
              accessibilityLabel="추천 다시 보기"
              accessibilityHint="상품 추천을 다시 불러와 최신 제안으로 진행합니다"
              onPress={() =>
                // 추천 화면으로 돌아가 재조회를 강제한다(refreshToken 변경).
                // 세션은 유지되고 추천 GET만 다시 호출된다. 이후 CartReview 재진입은
                // 새 인스턴스라 새 cartCreateKey가 생성된다(이전 stale key 미재사용).
                navigation.navigate({
                  name: 'ProductRecommendation',
                  params: { refreshToken: String(uuid.v4()) },
                  merge: true,
                })
              }
            >
              <Text style={styles.primaryButtonText}>추천 다시 보기</Text>
            </TouchableOpacity>
          )}
          {canRetry && (
            <TouchableOpacity
              style={styles.primaryButton}
              onPress={submitCart}
              accessibilityRole="button"
              accessibilityLabel="다시 시도"
              accessibilityHint="같은 요청 키로 다시 시도하므로 장바구니가 중복 생성되지 않습니다"
            >
              <Text style={styles.primaryButtonText}>다시 시도</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={styles.secondaryButton}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="돌아가기"
          >
            <Text style={styles.secondaryButtonText}>돌아가기</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // 검토 / 제출 중
  const submitting = phase === 'submitting';
  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>장바구니 확인</Text>
        <Text style={styles.subtitle}>
          아래 상품으로 Shopify 장바구니를 만들어요. 가격은 장바구니 생성 후에 확인할 수 있어요.
        </Text>

        {selectedItems.map((it) => (
          <View key={it.product_key} style={styles.reviewRow}>
            <Text style={styles.reviewName}>{it.display_name}</Text>
            <Text style={styles.reviewQty}>수량 {it.quantity}</Text>
          </View>
        ))}

        {recoverable && !submitting && (
          <Text style={styles.confirmNote} accessibilityLiveRegion="polite">
            이 추천으로 만든 장바구니 기록이 있어요. 새로 만들지 않고 이전 결과를 그대로
            불러올 수 있습니다.
          </Text>
        )}
      </ScrollView>

      <View style={styles.footer}>
        {recoverable && (
          <TouchableOpacity
            style={[styles.secondaryButton, submitting && styles.buttonDisabled]}
            onPress={recoverCart}
            disabled={submitting}
            accessibilityRole="button"
            accessibilityLabel="이전 장바구니 불러오기"
            accessibilityState={{ disabled: submitting, busy: submitting }}
            accessibilityHint="새로 만들지 않고 이전에 만든 장바구니 결과를 다시 가져옵니다"
          >
            <Text style={styles.secondaryButtonText}>이전 장바구니 불러오기</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={[styles.primaryButton, submitting && styles.buttonDisabled]}
          onPress={submitCart}
          disabled={submitting}
          accessibilityRole="button"
          accessibilityLabel="Shopify 장바구니 만들기"
          accessibilityState={{ disabled: submitting, busy: submitting }}
          accessibilityHint={
            submitting ? '장바구니를 만드는 중입니다' : '선택한 상품으로 Shopify 장바구니를 만듭니다'
          }
        >
          {submitting ? (
            <ActivityIndicator color="#ffffff" accessibilityLabel="장바구니 생성 중" />
          ) : (
            <Text style={styles.primaryButtonText}>Shopify 장바구니 만들기</Text>
          )}
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8f9fa' },
  content: { padding: 16, paddingBottom: 24 },
  title: { fontSize: 22, fontWeight: '700', color: '#111827' },
  subtitle: { fontSize: 14, color: '#6b7280', marginTop: 6, marginBottom: 16 },
  reviewRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#ffffff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e5e7eb',
    padding: 16,
    marginBottom: 10,
  },
  reviewName: { fontSize: 16, fontWeight: '600', color: '#111827', flex: 1 },
  reviewQty: { fontSize: 14, color: '#6b7280', marginLeft: 12 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e5e7eb',
    padding: 16,
    marginBottom: 12,
  },
  totalLabel: { fontSize: 14, color: '#6b7280' },
  totalAmount: { fontSize: 28, fontWeight: '700', color: '#111827', marginTop: 4 },
  totalNote: { fontSize: 13, color: '#6b7280', marginTop: 8 },
  disclaimer: { fontSize: 12, color: '#9ca3af', marginTop: 8, lineHeight: 18 },
  warnNote: { fontSize: 13, color: '#374151', marginTop: 4 },
  errorText: { fontSize: 14, color: '#dc2626', marginTop: 8 },
  footer: {
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: '#e5e7eb',
    backgroundColor: '#ffffff',
  },
  primaryButton: {
    backgroundColor: '#2563eb',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryButtonText: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  // 최소 터치 영역 48dp 확보
  secondaryButton: {
    minHeight: 48,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  confirmNote: {
    fontSize: 13,
    color: '#1d4ed8',
    lineHeight: 19,
    marginTop: 14,
    padding: 12,
    backgroundColor: '#eff6ff',
    borderRadius: 8,
  },
  secondaryButtonText: { color: '#6b7280', fontSize: 14, fontWeight: '600' },
  buttonDisabled: { backgroundColor: '#9ca3af' },
});
