import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Dimensions,
  Alert,
  ActivityIndicator,
  Image, // ✅ 실제 원본 크기 계산용
  Animated,
} from 'react-native';

import {
  Camera,
  useCameraDevice,
  useCameraPermission,
} from 'react-native-vision-camera';

import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path, Circle } from 'react-native-svg';
import { detectLips } from '../services/lipDetectionService';
import { cropImage, FALLBACK_REASON } from '../services/imageCropService';
import {
  toSourcePixels,
  buildLipCropRect,
  evaluateDetection,
} from '../utils/lipCropGeometry';

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

const POSITION_LABELS = {
  upper: '윗니',
  lower: '아랫니',
  front: '앞니',
};

// 실제 원본 이미지 크기. 크롭 좌표는 이 크기를 기준으로 계산한다.
const getRealImageSize = uri =>
  new Promise((resolve, reject) => {
    Image.getSize(
      uri,
      (width, height) => resolve({ width, height }),
      error => reject(error),
    );
  });

export default function CameraGuideComponent({ position, onCapture, onClose }) {
  const camera = useRef(null);
  const [isReady, setIsReady] = useState(false);
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const { hasPermission, requestPermission } = useCameraPermission();
  const [cameraType, setCameraType] = useState('front');
  const device = useCameraDevice(cameraType);
  const insets = useSafeAreaInsets();

  const [lipPoints, setLipPoints] = useState([]);
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [isDetecting, setIsDetecting] = useState(false);
  const [showFlash, setShowFlash] = useState(false);
  const [guideVerticalPosition, setGuideVerticalPosition] = useState('center'); // 'top', 'center', 'bottom'
  const [isFlipped, setIsFlipped] = useState(false);
  const flipAnimation = useRef(new Animated.Value(0)).current;
  const detectionIntervalRef = useRef(null);
  const isProcessingRef = useRef(false);
  const lastPhotoRef = useRef(null);
  const autoCaptureTriggeredRef = useRef(false);
  const alignmentTimerRef = useRef(null);

  const checkPermission = useCallback(async () => {
    if (!hasPermission) {
      const granted = await requestPermission();
      if (!granted) {
        Alert.alert(
          '카메라 권한 필요',
          '구강 사진 촬영을 위해 카메라 권한이 필요합니다.',
          [{ text: '확인', onPress: onClose }],
        );
      }
    }
  }, [hasPermission, requestPermission, onClose]);

  useEffect(() => {
    checkPermission();
    return () => {
      if (detectionIntervalRef.current)
        clearInterval(detectionIntervalRef.current);
      if (alignmentTimerRef.current) clearTimeout(alignmentTimerRef.current);
    };
  }, [checkPermission]);

  // 가이드라인 정렬 체크
  const checkAlignment = useCallback(
    (points, pos) => {
      if (!points || points.length === 0) return false;

      // 뒤집힌 상태면 Y 좌표를 뒤집기
      const adjustedPoints = isFlipped
        ? points.map(p => ({ x: p.x, y: SCREEN_HEIGHT - p.y }))
        : points;

      const guideStyle = getGuideStyle(pos, guideVerticalPosition);
      // 뒤집힌 상태면 가이드라인 Y 위치도 뒤집기
      const guideY = isFlipped
        ? SCREEN_HEIGHT - guideStyle.top - guideStyle.height
        : guideStyle.top;

      const guideBounds = {
        x: guideStyle.left,
        y: guideY,
        width: guideStyle.width,
        height: guideStyle.height,
      };

      const lipMinX = Math.min(...adjustedPoints.map(p => p.x));
      const lipMaxX = Math.max(...adjustedPoints.map(p => p.x));
      const lipMinY = Math.min(...adjustedPoints.map(p => p.y));
      const lipMaxY = Math.max(...adjustedPoints.map(p => p.y));
      const lipWidth = lipMaxX - lipMinX;
      const lipHeight = lipMaxY - lipMinY;
      const lipArea = lipWidth * lipHeight;

      const lipCenterX = (lipMinX + lipMaxX) / 2;
      const lipCenterY = (lipMinY + lipMaxY) / 2;

      const guideCenterX = guideBounds.x + guideBounds.width / 2;
      const guideCenterY = guideBounds.y + guideBounds.height / 2;

      const overlapMinX = Math.max(lipMinX, guideBounds.x);
      const overlapMaxX = Math.min(lipMaxX, guideBounds.x + guideBounds.width);
      const overlapMinY = Math.max(lipMinY, guideBounds.y);
      const overlapMaxY = Math.min(lipMaxY, guideBounds.y + guideBounds.height);

      const overlapWidth = Math.max(0, overlapMaxX - overlapMinX);
      const overlapHeight = Math.max(0, overlapMaxY - overlapMinY);
      const overlapArea = overlapWidth * overlapHeight;

      const guideArea = guideBounds.width * guideBounds.height;
      const unionArea = lipArea + guideArea - overlapArea;
      const overlapRatio = unionArea > 0 ? overlapArea / unionArea : 0;
      const lipOverlapRatio = lipArea > 0 ? overlapArea / lipArea : 0;
      const guideOverlapRatio = guideArea > 0 ? overlapArea / guideArea : 0;

      const centerDistanceX =
        Math.abs(lipCenterX - guideCenterX) / guideBounds.width;
      const centerDistanceY =
        Math.abs(lipCenterY - guideCenterY) / guideBounds.height;
      const normalizedCenterDistance = Math.sqrt(
        centerDistanceX * centerDistanceX + centerDistanceY * centerDistanceY,
      );

      const isOptimalAlignment =
        overlapRatio >= 0.4 &&
        lipOverlapRatio >= 0.5 &&
        guideOverlapRatio >= 0.5 &&
        normalizedCenterDistance <= 0.3;

      if (isOptimalAlignment) {
        console.log('🎯 최적 겹침 조건:', {
          overlapRatio: (overlapRatio * 100).toFixed(1) + '%',
          lipOverlapRatio: (lipOverlapRatio * 100).toFixed(1) + '%',
          guideOverlapRatio: (guideOverlapRatio * 100).toFixed(1) + '%',
          centerDistance: (normalizedCenterDistance * 100).toFixed(1) + '%',
        });
      }

      return isOptimalAlignment;
    },
    [guideVerticalPosition, isFlipped],
  );

  // 플래시 효과
  const triggerFlash = useCallback(() => {
    setShowFlash(true);
    setTimeout(() => setShowFlash(false), 150);
  }, []);

  // ✅ 입술 영역 크롭 (crop rectangle 완전 방어)
  // 입술 영역 크롭.
  //
  // 좌표 계산은 utils/lipCropGeometry(순수 함수), 실제 크롭은
  // services/imageCropService(어댑터)가 담당한다. 이 컴포넌트는 네이티브
  // 크롭 라이브러리를 직접 import 하지 않는다.
  //
  // 어떤 실패도 촬영·업로드 흐름을 중단시키지 않는다. 크롭에 실패하면
  // 원본 이미지를 그대로 쓰고 사유만 내부 enum 으로 남긴다.
  const cropLipArea = useCallback(
    async (photoPath, rawWidth, rawHeight) => {
      let sourceWidth = rawWidth;
      let sourceHeight = rawHeight;

      // 실제 원본 크기를 우선 사용한다(VisionCamera 값과 다를 수 있다).
      try {
        const realSize = await getRealImageSize(photoPath);
        sourceWidth = realSize.width;
        sourceHeight = realSize.height;
      } catch (e) {
        // 크기를 못 얻으면 VisionCamera 값을 그대로 쓴다. 값은 로그하지 않는다.
      }

      const passthrough = (reason) => ({
        uri: photoPath,
        width: sourceWidth,
        height: sourceHeight,
        wasCropped: false,
        fallbackReason: reason,
      });

      if (!sourceWidth || !sourceHeight) {
        return passthrough(FALLBACK_REASON.INVALID_BOUNDS);
      }

      let detection;
      try {
        detection = await detectLips(photoPath);
      } catch (e) {
        return passthrough(FALLBACK_REASON.NO_DETECTION);
      }

      const evaluated = evaluateDetection(detection);
      if (!evaluated.ok) {
        return passthrough(FALLBACK_REASON[evaluated.reason] || FALLBACK_REASON.NO_DETECTION);
      }

      const scaled = toSourcePixels(detection.data.lipPoints, {
        detectedWidth: detection.data.width,
        detectedHeight: detection.data.height,
        sourceWidth,
        sourceHeight,
        coordinateSpace: detection.data.coordinateSpace,
      });
      if (!scaled.ok) {
        return passthrough(FALLBACK_REASON.INVALID_BOUNDS);
      }

      const built = buildLipCropRect(scaled.points, sourceWidth, sourceHeight);
      if (!built.ok) {
        return passthrough(FALLBACK_REASON.INVALID_BOUNDS);
      }

      return cropImage({
        uri: photoPath,
        sourceWidth,
        sourceHeight,
        cropRect: built.rect,
      });
    },
    [],
  );

  // 자동 촬영 실행
  const triggerAutoCapture = useCallback(async () => {
    if (
      autoCaptureTriggeredRef.current ||
      isCapturing ||
      !camera.current ||
      !isReady
    ) {
      return;
    }

    try {
      autoCaptureTriggeredRef.current = true;
      setIsCapturing(true);
      console.log('🤖 자동 촬영 시작 - 구도 적합');

      triggerFlash();

      const photo = await camera.current.takePhoto({
        qualityPrioritization: 'quality',
        flash: 'on',
        enableShutterSound: true,
      });

      const photoPath = photo.path.startsWith('file://')
        ? photo.path
        : `file://${photo.path}`;

      const cropped = await cropLipArea(photoPath, photo.width, photo.height);

      // 크기는 크롭 결과에서 그대로 가져온다.
      // (이전 구현은 원본 크기에 고정 비율 0.7 을 곱한 값을 보냈는데,
      //  실제 크롭 크기와 무관한 값이라 잘못된 메타데이터였다)
      const asset = {
        uri: cropped.uri,
        type: cropped.mimeType || 'image/jpeg',
        fileName: `dental_${position}_${Date.now()}.jpg`,
        width: cropped.width || photo.width,
        height: cropped.height || photo.height,
        // 분석 API 가 크롭 여부를 알 수 있게 함께 전달한다(기존 필드는 그대로 유지).
        wasCropped: cropped.wasCropped,
      };

      // URI 와 이미지 내용을 로그하지 않는다. 성공 여부와 사유만 남긴다.
      console.log(
        '✅ 자동 촬영 완료',
        cropped.wasCropped ? '(입술 영역 크롭)' : `(원본 사용: ${cropped.fallbackReason})`,
      );
      if (alignmentTimerRef.current) {
        clearTimeout(alignmentTimerRef.current);
        alignmentTimerRef.current = null;
      }

      onCapture(asset);
    } catch (error) {
      console.error('❌ 자동 촬영 오류:', error);
      autoCaptureTriggeredRef.current = false;
      if (alignmentTimerRef.current) {
        clearTimeout(alignmentTimerRef.current);
        alignmentTimerRef.current = null;
      }
    } finally {
      setIsCapturing(false);
    }
  }, [isReady, isCapturing, position, onCapture, triggerFlash, cropLipArea]);

  // 0.5초마다 사진 촬영 및 입술 검출
  const captureAndUploadPhoto = useCallback(async () => {
    if (
      !camera.current ||
      isProcessingRef.current ||
      !hasPermission ||
      !isReady
    )
      return;

    if (isProcessingRef.current) return;

    try {
      isProcessingRef.current = true;

      const photo = await camera.current.takePhoto({
        qualityPrioritization: 'speed',
        flash: 'off', // 입술 검출용이므로 플래시 끄기
        enableShutterSound: false,
      });

      const photoPath = photo.path.startsWith('file://')
        ? photo.path
        : `file://${photo.path}`;

      lastPhotoRef.current = photoPath;
      console.log('📸 사진 촬영 완료 (무음)');

      try {
        setIsDetecting(true);
        const result = await detectLips(photoPath);

        if (result.success && result.data.faceDetected) {
          setLipPoints(result.data.lipPoints);
          setImageSize({
            width: result.data.width,
            height: result.data.height,
          });

          const scaleX = SCREEN_WIDTH / result.data.width;
          const scaleY = SCREEN_HEIGHT / result.data.height;
          const screenPoints = result.data.lipPoints.map(point => ({
            x: point.x * scaleX,
            y: point.y * scaleY,
          }));

          if (
            screenPoints.length > 0 &&
            checkAlignment(screenPoints, position)
          ) {
            if (!alignmentTimerRef.current) {
              console.log('🎯 구도 적합 - 3초 유지 대기 중...');
              alignmentTimerRef.current = setTimeout(() => {
                console.log('✅ 3초 유지 완료 - 자동 촬영 실행');
                alignmentTimerRef.current = null;
                triggerAutoCapture();
              }, 3000);
            }
          } else {
            if (alignmentTimerRef.current) {
              console.log('⚠️ 구도 불일치 - 타이머 리셋');
              clearTimeout(alignmentTimerRef.current);
              alignmentTimerRef.current = null;
            }
          }
        } else {
          setLipPoints([]);
        }
      } catch (error) {
        console.error('입술 검출 오류:', error);
      } finally {
        setIsDetecting(false);
      }
    } catch (error) {
      const errorCode = error?.code || error?.message || 'unknown';
      if (errorCode !== -11803 && errorCode !== -16409) {
        console.warn('사진 촬영 경고:', errorCode);
      }
    } finally {
      setTimeout(() => {
        isProcessingRef.current = false;
      }, 100);
    }
  }, [hasPermission, isReady, position, checkAlignment, triggerAutoCapture]);

  // 수동 촬영
  const takePhoto = async () => {
    console.log(
      '📸 촬영 시도 - 카메라 준비:',
      isReady,
      '카메라 ref:',
      !!camera.current,
    );

    if (!camera.current || !isReady || isCapturing || !hasPermission) {
      console.warn('⚠️ 촬영 불가 - 카메라가 준비되지 않음');
      return;
    }

    try {
      setIsCapturing(true);
      triggerFlash();

      const photo = await camera.current.takePhoto({
        qualityPrioritization: 'speed',
        flash: 'on',
        enableShutterSound: true,
      });

      const photoPath = photo.path.startsWith('file://')
        ? photo.path
        : `file://${photo.path}`;

      // 수동 촬영은 크롭하지 않고 원본 이미지 사용
      const asset = {
        uri: photoPath,
        type: 'image/jpeg',
        fileName: `dental_${position}_${Date.now()}.jpg`,
        width: photo.width,
        height: photo.height,
      };

      console.log('✅ 수동 촬영 완료 (원본 이미지)');
      onCapture(asset);
    } catch (error) {
      console.error('❌ 촬영 오류:', error);
      Alert.alert('오류', '사진 촬영에 실패했습니다. 다시 시도해주세요.');
    } finally {
      setIsCapturing(false);
    }
  };

  const handleCameraReady = useCallback(() => {
    setIsReady(true);
    console.log('✅ 카메라 준비 완료');
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      console.log('🎬 카메라 활성화');
      setIsCameraActive(true);
    }, 100);

    return () => {
      clearTimeout(timer);
      console.log('🛑 카메라 비활성화');
      setIsCameraActive(false);
    };
  }, []);

  useEffect(() => {
    if (hasPermission && device && isReady && isCameraActive) {
      const initialDelay = setTimeout(() => {
        captureAndUploadPhoto();
      }, 500);

      detectionIntervalRef.current = setInterval(() => {
        captureAndUploadPhoto();
      }, 500);

      return () => {
        clearTimeout(initialDelay);
        if (detectionIntervalRef.current)
          clearInterval(detectionIntervalRef.current);
      };
    }

    return () => {
      if (detectionIntervalRef.current)
        clearInterval(detectionIntervalRef.current);
    };
  }, [hasPermission, device, isReady, isCameraActive, captureAndUploadPhoto]);

  if (!hasPermission) {
    return (
      <View style={styles.container}>
        <View style={styles.permissionContainer}>
          <Text style={styles.permissionText}>카메라 권한이 필요합니다</Text>
          <TouchableOpacity
            style={styles.permissionButton}
            onPress={checkPermission}
          >
            <Text style={styles.permissionButtonText}>권한 요청</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (!device) {
    return (
      <View style={styles.container}>
        <View style={styles.permissionContainer}>
          <Text style={styles.permissionText}>카메라를 찾을 수 없습니다</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      {device && (
        <Camera
          ref={camera}
          style={styles.camera}
          device={device}
          isActive={isCameraActive}
          photo={true}
          onInitialized={handleCameraReady}
          onError={error => {
            console.error('Camera error:', error);
            console.error('Error code:', error.code);
            console.error('Error message:', error.message);
          }}
        />
      )}

      {showFlash && <View style={styles.flashOverlay} />}

      <View style={styles.overlay}>
        <View style={styles.guideContainer}>
          <MouthGuide
            position={position}
            verticalPosition={guideVerticalPosition}
            flipAnimation={flipAnimation}
          />
        </View>

        {lipPoints.length > 0 && imageSize.width > 0 && (
          <LipOverlay
            lipPoints={lipPoints}
            imageSize={imageSize}
            screenWidth={SCREEN_WIDTH}
            screenHeight={SCREEN_HEIGHT}
            isFlipped={isFlipped}
          />
        )}
      </View>

      <View
        style={[styles.bottomControls, { paddingBottom: insets.bottom + 20 }]}
      >
        <View style={styles.bottomHeader}>
          <View style={styles.titleContainer}>
            <Text style={styles.title}>{POSITION_LABELS[position]} 촬영</Text>
            <Text style={styles.subtitle}>
              가이드라인에 맞춰 입을 맞춰주세요
            </Text>
          </View>
          <TouchableOpacity style={styles.closeButton} onPress={onClose}>
            <Text style={styles.closeButtonText}>✕</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.captureControls}>
          {/* 카메라 전환 버튼 */}
          <TouchableOpacity
            style={styles.flipButton}
            onPress={() => {
              setCameraType(prev => (prev === 'front' ? 'back' : 'front'));
              setIsReady(false);
              setLipPoints([]);
              setImageSize({ width: 0, height: 0 });
              if (alignmentTimerRef.current) {
                clearTimeout(alignmentTimerRef.current);
                alignmentTimerRef.current = null;
              }
              autoCaptureTriggeredRef.current = false;
            }}
          >
            <Text style={styles.flipButtonText}>🔄</Text>
          </TouchableOpacity>

          <View style={styles.captureButtonContainer}>
            {isReady ? (
              <TouchableOpacity
                style={[
                  styles.captureButton,
                  isCapturing && styles.captureButtonDisabled,
                ]}
                onPress={takePhoto}
                disabled={isCapturing}
              >
                <View style={styles.captureButtonInner} />
              </TouchableOpacity>
            ) : (
              <View style={styles.loadingIndicator}>
                <ActivityIndicator size="small" color="white" />
                <Text style={styles.loadingText}>준비 중...</Text>
              </View>
            )}
          </View>

          {/* 가이드라인 위치 전환 버튼 */}
          <TouchableOpacity
            style={styles.guidePositionButton}
            onPress={() => {
              // 데칼코마니 180도 회전 애니메이션 (토글)
              const targetValue = isFlipped ? 0 : 1;
              setIsFlipped(!isFlipped);
              Animated.timing(flipAnimation, {
                toValue: targetValue,
                duration: 400,
                useNativeDriver: true,
              }).start();
            }}
          >
            <Text style={styles.guidePositionButtonText}>
              {guideVerticalPosition === 'top'
                ? '⬆️'
                : guideVerticalPosition === 'center'
                ? '↕️'
                : '⬇️'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

// ====== 오버레이 컴포넌트들 ======

function LipOverlay({
  lipPoints,
  imageSize,
  screenWidth,
  screenHeight,
  isFlipped = false,
}) {
  const scaleX = screenWidth / imageSize.width;
  const scaleY = screenHeight / imageSize.height;

  const screenPoints = lipPoints.map(point => {
    const x = point.x * scaleX;
    const y = point.y * scaleY;

    // 가이드라인이 뒤집혔으면 Y 좌표도 뒤집기 (화면 중앙 기준)
    if (isFlipped) {
      return {
        x: x,
        y: screenHeight - y,
      };
    }

    return { x, y };
  });

  const pathData =
    screenPoints
      .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`)
      .join(' ') + ' Z';

  return (
    <Svg
      style={StyleSheet.absoluteFill}
      width={screenWidth}
      height={screenHeight}
    >
      <Path
        d={pathData}
        fill="none"
        stroke="#10b981"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {screenPoints.map((point, index) => (
        <Circle key={index} cx={point.x} cy={point.y} r="3" fill="#10b981" />
      ))}
    </Svg>
  );
}

function MouthGuide({ position, verticalPosition = 'center', flipAnimation }) {
  const guideStyles = getGuideStyle(position, verticalPosition);

  return (
    <View style={styles.guideWrapper}>
      <Animated.View
        style={[
          styles.guideOutline,
          guideStyles,
          {
            transform: [
              { perspective: 1000 },
              {
                rotateX: flipAnimation.interpolate({
                  inputRange: [0, 1],
                  outputRange: ['0deg', '180deg'],
                }),
              },
            ],
          },
        ]}
      >
        {position === 'upper' && (
          <>
            <View style={[styles.upperTeethGuide, guideStyles.upperTeeth]} />
            <Animated.Text
              style={[
                styles.guideText,
                {
                  transform: [
                    {
                      scaleX: flipAnimation.interpolate({
                        inputRange: [0, 1],
                        outputRange: [1, -1],
                      }),
                    },
                  ],
                },
              ]}
            >
              윗니를 가이드라인에 맞춰주세요
            </Animated.Text>
          </>
        )}

        {position === 'lower' && (
          <>
            <View style={[styles.lowerTeethGuide, guideStyles.lowerTeeth]} />
            <Animated.Text
              style={[
                styles.guideText,
                {
                  transform: [
                    {
                      scaleX: flipAnimation.interpolate({
                        inputRange: [0, 1],
                        outputRange: [1, -1],
                      }),
                    },
                  ],
                },
              ]}
            >
              아랫니를 가이드라인에 맞춰주세요
            </Animated.Text>
          </>
        )}

        {position === 'front' && (
          <>
            <View style={[styles.frontTeethGuide, guideStyles.frontTeeth]} />
            <Animated.Text
              style={[
                styles.guideText,
                {
                  transform: [
                    {
                      scaleX: flipAnimation.interpolate({
                        inputRange: [0, 1],
                        outputRange: [1, -1],
                      }),
                    },
                  ],
                },
              ]}
            >
              앞니를 가이드라인에 맞춰주세요
            </Animated.Text>
          </>
        )}
      </Animated.View>
    </View>
  );
}

function getGuideStyle(position, verticalPosition = 'center') {
  const baseSize = SCREEN_WIDTH * 0.7;
  const centerX = SCREEN_WIDTH / 2;
  const centerY = SCREEN_HEIGHT / 2;

  // 세로 위치에 따른 top 값 계산
  let topOffset;
  switch (verticalPosition) {
    case 'top':
      topOffset = SCREEN_HEIGHT * 0.2; // 화면 상단 20% 위치
      break;
    case 'bottom':
      topOffset = SCREEN_HEIGHT * 0.6; // 화면 하단 40% 위치
      break;
    case 'center':
    default:
      topOffset = centerY - baseSize * 0.25; // 중앙
      break;
  }

  switch (position) {
    case 'upper':
      return {
        width: baseSize,
        height: baseSize * 0.5,
        top: topOffset,
        left: centerX - baseSize / 2,
        borderTopLeftRadius: baseSize * 0.3,
        borderTopRightRadius: baseSize * 0.3,
        borderBottomLeftRadius: baseSize * 0.1,
        borderBottomRightRadius: baseSize * 0.1,
        upperTeeth: {
          width: baseSize * 0.9,
          height: baseSize * 0.25,
          top: 0,
          left: baseSize * 0.05,
          borderTopLeftRadius: baseSize * 0.3,
          borderTopRightRadius: baseSize * 0.3,
        },
      };

    case 'lower':
      return {
        width: baseSize,
        height: baseSize * 0.5,
        top: topOffset,
        left: centerX - baseSize / 2,
        borderTopLeftRadius: baseSize * 0.1,
        borderTopRightRadius: baseSize * 0.1,
        borderBottomLeftRadius: baseSize * 0.3,
        borderBottomRightRadius: baseSize * 0.3,
        lowerTeeth: {
          width: baseSize * 0.9,
          height: baseSize * 0.25,
          bottom: 0,
          left: baseSize * 0.05,
          borderBottomLeftRadius: baseSize * 0.3,
          borderBottomRightRadius: baseSize * 0.3,
        },
      };

    case 'front':
      return {
        width: baseSize * 0.8,
        height: baseSize * 0.5,
        top: topOffset,
        left: centerX - baseSize * 0.4,
        borderRadius: baseSize * 0.2,
        frontTeeth: {
          width: baseSize * 0.7,
          height: baseSize * 0.35,
          top: baseSize * 0.075,
          left: baseSize * 0.05,
          borderRadius: baseSize * 0.15,
        },
      };

    default:
      return {};
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: 'black',
  },
  camera: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
  },
  guideContainer: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  guideWrapper: {
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  guideOutline: {
    position: 'absolute',
    borderWidth: 3,
    borderColor: '#3b82f6',
    borderStyle: 'dashed',
    backgroundColor: 'rgba(59, 130, 246, 0.1)',
  },
  upperTeethGuide: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: '#10b981',
    borderStyle: 'solid',
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
    borderBottomWidth: 0,
  },
  lowerTeethGuide: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: '#10b981',
    borderStyle: 'solid',
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
    borderTopWidth: 0,
  },
  frontTeethGuide: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: '#10b981',
    borderStyle: 'solid',
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
  },
  guideText: {
    position: 'absolute',
    bottom: -40,
    color: 'white',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    alignSelf: 'center',
  },
  bottomControls: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    paddingTop: 20,
  },
  bottomHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    paddingHorizontal: 20,
    marginBottom: 20,
  },
  titleContainer: {
    flex: 1,
    marginRight: 12,
  },
  title: {
    color: 'white',
    fontSize: 18,
    fontWeight: '700',
  },
  subtitle: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 12,
    marginTop: 2,
  },
  closeButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeButtonText: {
    color: 'white',
    fontSize: 24,
    fontWeight: 'bold',
  },
  captureControls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    paddingHorizontal: 20,
  },
  captureButtonContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  captureButton: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: 'white',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 4,
    borderColor: '#3b82f6',
  },
  captureButtonInner: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#3b82f6',
  },
  captureButtonDisabled: {
    opacity: 0.5,
  },
  permissionContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  permissionText: {
    color: 'white',
    fontSize: 16,
    marginBottom: 20,
    textAlign: 'center',
  },
  permissionButton: {
    backgroundColor: '#3b82f6',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
  },
  permissionButtonText: {
    color: 'white',
    fontSize: 16,
    fontWeight: '600',
  },
  loadingIndicator: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    color: 'white',
    marginTop: 8,
    fontSize: 12,
  },
  flashOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'white',
    zIndex: 9999,
  },
  flipButton: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.5)',
  },
  flipButtonText: {
    fontSize: 28,
  },
  guidePositionButton: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.5)',
  },
  guidePositionButtonText: {
    fontSize: 28,
  },
});
