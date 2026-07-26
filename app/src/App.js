import React, { useState, useEffect } from 'react';
import { View, StyleSheet, SafeAreaView, ActivityIndicator } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import Icon from 'react-native-vector-icons/MaterialIcons';

import HomeScreen from './screens/HomeScreen';
import CareScreen from './screens/CareScreen';
import AppointmentScreen from './screens/AppointmentScreen';
import MyPageScreen from './screens/MyPageScreen';
import EditProfileScreen from './screens/EditProfileScreen';
import LoginScreen from './screens/LoginScreen';
import SignUpScreen from './screens/SignUpScreen';
import Start_SurveyScreen from './screens/Start_SurveyScreen';
import LearnScreen from './screens/LearnScreen';
import StatisticsScreen from './screens/StatisticsScreen';
import SubscriptionScreen from './screens/SubscriptionScreen';
import NotificationSettingsScreen from './screens/NotificationSettingsScreen';
import PrivacySettingsScreen from './screens/PrivacySettingsScreen';
import AppSettingsScreen from './screens/AppSettingsScreen';
import HelpScreen from './screens/HelpScreen';
import TermsOfServiceScreen from './screens/TermsOfServiceScreen';
import PrivacyPolicyScreen from './screens/PrivacyPolicyScreen';
import ProductRecommendationScreen from './screens/care/ProductRecommendationScreen';
import CartReviewScreen from './screens/care/CartReviewScreen';
import DentalPassScreen from './screens/care/DentalPassScreen';
import AgentChatScreen from './screens/care/AgentChatScreen';
import { getCurrentUser } from './services/authService';
import {
  purgeLegacyAuthToken,
  migrateLegacyTokens,
  getCoreAccessToken,
  handleExpiredSession,
} from './services/authToken';
import { getSurveyCompleted } from './utils/storage';

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

// Care Stack Navigator 컴포넌트
// 기존 Care 탭(CareMain)을 유지하면서 6B 추천/장바구니 화면을 push할 수 있도록
// native-stack으로 승격한다. (MyPageStack과 동일 패턴)
export function CareStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="CareMain" component={CareScreen} />
      <Stack.Screen name="ProductRecommendation" component={ProductRecommendationScreen} />
      <Stack.Screen name="CartReview" component={CartReviewScreen} />
      <Stack.Screen name="DentalPass" component={DentalPassScreen} />
      <Stack.Screen name="AgentChat" component={AgentChatScreen} />
    </Stack.Navigator>
  );
}

// MyPage Stack Navigator 컴포넌트
function MyPageStack({ onLogout }) {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="MyPageMain">
        {(props) => <MyPageScreen {...props} onLogout={onLogout} />}
      </Stack.Screen>
      <Stack.Screen
        name="EditProfile"
        component={EditProfileScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="Statistics"
        component={StatisticsScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="Subscription"
        component={SubscriptionScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="NotificationSettings"
        component={NotificationSettingsScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="PrivacySettings"
        component={PrivacySettingsScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="AppSettings"
        component={AppSettingsScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="Help"
        component={HelpScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="TermsOfService"
        component={TermsOfServiceScreen}
        options={{
          headerShown: false,
        }}
      />
      <Stack.Screen
        name="PrivacyPolicy"
        component={PrivacyPolicyScreen}
        options={{
          headerShown: false,
        }}
      />
    </Stack.Navigator>
  );
}

function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [surveyCompleted, setSurveyCompleted] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [showSignUp, setShowSignUp] = useState(false);
  const [showSurvey, setShowSurvey] = useState(false);
  const [isNewUser, setIsNewUser] = useState(false);

  // 앱 시작 시 저장된 사용자 정보 확인 (자동 로그인)
  useEffect(() => {
    checkAuthStatus();
  }, []);

  const checkAuthStatus = async () => {
    try {
      // 레거시 토큰 키(@auth_token)를 1회 정리한다. 값은 옮기지 않고 폐기한다
      // (services/authToken.js 의 purgeLegacyAuthToken 주석 참고).
      await purgeLegacyAuthToken();

      // AsyncStorage 에 남아 있던 access_token 을 보안 저장소로 1회 이전한다.
      // 이전에 성공한 뒤에만 원본을 지우므로 중간에 실패해도 토큰이 사라지지 않는다.
      await migrateLegacyTokens();

      const user = await getCurrentUser();
      const accessToken = await getCoreAccessToken();

      // 사용자 정보와 access token 이 둘 다 있어야 로그인 상태로 본다.
      // 한쪽만 남은 단말(구버전에서 올라온 경우 등)은 세션을 정리하고
      // 로그인 화면으로 보낸다 — 반쪽 상태로 API 를 호출하면 전부 401 이 된다.
      if (user && accessToken) {
        setIsLoggedIn(true);
        // 설문 완료 여부 확인
        const completed = await getSurveyCompleted();
        setSurveyCompleted(completed);
      } else if (user || accessToken) {
        await handleExpiredSession();
      }
    } catch (error) {
      console.error('인증 상태 확인 오류:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const handleLogin = async (user) => {
    setIsLoggedIn(true);
    setShowSignUp(false);
    // 로그인한 사용자는 이미 설문을 완료한 것으로 간주 (DB에 저장된 사용자)
    setSurveyCompleted(true);
  };

  const handleLogout = () => {
    setIsLoggedIn(false);
    setSurveyCompleted(false);
    setShowSurvey(false);
    setIsNewUser(false);
  };

  const handleSignUpComplete = () => {
    // 회원가입 완료 후 로그인 상태로 전환
    setShowSignUp(false);
    setIsLoggedIn(true);
    setSurveyCompleted(true);
  };

  const handleSurveyComplete = (answers) => {
    // 설문 완료 후 메인 화면으로 이동
    setSurveyCompleted(true);
    setShowSurvey(false);
    setIsNewUser(false);
    setIsLoggedIn(true);
  };

  // 로딩 중
  if (isLoading) {
    return (
      <View style={[styles.container, styles.centerContent]}>
        <ActivityIndicator size="large" color="#007AFF" />
      </View>
    );
  }

  // 로그인 화면 또는 회원가입 화면
  if (!isLoggedIn && !showSurvey) {
    if (showSignUp) {
      return (
        <SignUpScreen
          onSignUpComplete={handleSignUpComplete}
          onBackToLogin={() => setShowSignUp(false)}
        />
      );
    }
    return (
      <LoginScreen
        onLogin={handleLogin}
        onNavigateToSignUp={() => setShowSignUp(true)}
      />
    );
  }

  // 신규 회원가입 후 설문 화면
  if (showSurvey && isNewUser) {
    return <Start_SurveyScreen onComplete={handleSurveyComplete} isNewUser={true} />;
  }

  // 기존 사용자 설문 (현재는 사용하지 않지만 나중을 위해 유지)
  if (isLoggedIn && !surveyCompleted && !isNewUser) {
    return <Start_SurveyScreen onComplete={handleSurveyComplete} isNewUser={false} />;
  }

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.topSafeArea} />
      <NavigationContainer>
        <Tab.Navigator
          initialRouteName="Home"
          screenOptions={{
            headerShown: false,
          }}
        >
          <Tab.Screen
            name="Home"
            component={HomeScreen}
            options={{
              title: '홈',
              tabBarIcon: ({ color, size }) => (
                <Icon name="home" color={color} size={size} />
              ),
            }}
          />
          
          <Tab.Screen
            name="Learn"
            component={LearnScreen} // ✅ LearnNavigator → LearnScreen
            options={{
              title: '학습',
              tabBarIcon: ({ color, size }) => (
                <Icon name="menu-book" color={color} size={size} />
              ),
            }}
          />

          <Tab.Screen
            name="Care"
            component={CareStack}
            options={{
              title: '관리',
              tabBarIcon: ({ color, size }) => (
                <Icon name="camera" color={color} size={size} />
              ),
            }}
          />

          <Tab.Screen
            name="Appointment"
            component={AppointmentScreen}
            options={{
              title: '예약',
              tabBarIcon: ({ color, size }) => (
                <Icon name="calendar-month" color={color} size={size} />
              ),
            }}
          />

          <Tab.Screen
            name="My Page"
            options={{
              title: '마이페이지',
              tabBarIcon: ({ color, size }) => (
                <Icon name="person" color={color} size={size} />
              ),
            }}>
            {() => <MyPageStack onLogout={handleLogout} />}
          </Tab.Screen>
        </Tab.Navigator>
      </NavigationContainer>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topSafeArea: { flex: 0, backgroundColor: '#f8f9fa' },
  centerContent: {
    justifyContent: 'center',
    alignItems: 'center',
  },
});

export default App;
