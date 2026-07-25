# BloomDent Dental AI API 문서

버전: `1.0.0`

로컬 Base URL: `http://localhost:5000`

BloomDent Dental AI Server는 치아 사진을 입력받아 치아별 세그멘테이션, 충치 의심 확률, 전처리 결과, 2D 치열 복잡도를 반환하는 FastAPI 서버입니다.

> 이 API의 결과는 연구·보조 목적이며 치과의사의 진단을 대체하지 않습니다. `occlusion_complexity` 또한 2D 사진에서 계산한 시각적 배열 복잡도이지 임상 교합 진단이 아닙니다.

## 빠른 링크

서버 실행 후 다음 문서를 브라우저에서 확인할 수 있습니다.

- Swagger UI: `http://localhost:5000/docs`
- ReDoc: `http://localhost:5000/redoc`
- OpenAPI JSON: `http://localhost:5000/openapi.json`
- 테스트용 웹 화면: `http://localhost:5000/`

## 엔드포인트 요약

| Method | Path | 설명 |
|---|---|---|
| `GET` | `/api/info` | 서비스 및 실행 장치 정보 |
| `GET` | `/healthz` | 서버와 모델 로드 상태 확인 |
| `POST` | `/api/analyze` | 사진 한 장을 직접 업로드해 분석 |
| `POST` | `/api/analyze-batch` | 상악·정면·하악 URL을 분석하고 Node 서버로 결과 콜백 |

`image_type`은 아래 값 중 하나입니다.

| 값 | 의미 |
|---|---|
| `upper` | 상악 교합면 사진 |
| `front` | 정면 치열 사진 |
| `lower` | 하악 교합면 사진 |

---

## 1. 서비스 정보

### `GET /api/info`

현재 서비스명, 추론 장치와 Swagger 경로를 반환합니다.

```bash
curl http://localhost:5000/api/info
```

응답 예시:

```json
{
  "success": true,
  "service": "BloomDent Dental AI Server",
  "device": "cpu",
  "docs": "/docs"
}
```

## 2. 상태 확인

### `GET /healthz`

애플리케이션이 시작되고 두 모델이 메모리에 로드된 상태인지 확인합니다.

```bash
curl http://localhost:5000/healthz
```

응답 예시:

```json
{
  "status": "healthy",
  "device": "cpu",
  "models_loaded": true
}
```

## 3. 단일 이미지 분석

### `POST /api/analyze`

프론트엔드 테스트나 한 장 단위 분석에 사용하는 API입니다.

요청 형식: `multipart/form-data`

| 구분 | 이름 | 타입 | 필수 | 설명 |
|---|---|---|---|---|
| form | `image` | file | 예 | JPEG, PNG 등 OpenCV가 읽을 수 있는 이미지 |
| form | `image_type` | string | 예 | `upper`, `front`, `lower` 중 하나 |
| query | `include_result_image` | boolean | 아니요 | `true`이면 오버레이 JPEG를 Base64로 응답에 포함. 기본값 `false` |

요청 예시:

```bash
curl -X POST \
  "http://localhost:5000/api/analyze?include_result_image=true" \
  -F "image=@front.png" \
  -F "image_type=front"
```

응답 예시:

```json
{
  "success": true,
  "result": {
    "image_type": "front",
    "preprocessing": {
      "mode": "phone_domain_adaptation",
      "actions": ["구강 영역 자동 크롭"],
      "original_size": {"width": 1325, "height": 660},
      "processed_size": {"width": 1180, "height": 520},
      "crop_box": [72, 94, 1252, 614],
      "original_quality_score": 0.7312,
      "selected_quality_score": 0.8041,
      "photo_metrics": {
        "luminance": 0.61,
        "contrast": 0.19,
        "sharpness": 0.72,
        "glare_ratio": 0.03,
        "channel_means": [0.68, 0.51, 0.48]
      },
      "warnings": []
    },
    "occlusion_status": "시각적 복잡도 낮음",
    "occlusion_comment": "정면 2D 치아 좌표 기반 복잡도 20.9/100입니다. 치과 교합 진단이 아닌 화면상 배열 복잡도입니다.",
    "occlusion_complexity": {
      "score": 20.9,
      "grade": "낮음",
      "reliability": 82.4,
      "upper_teeth": 10,
      "lower_teeth": 10,
      "components": {
        "alignment_irregularity": 24.1,
        "spacing_irregularity": 18.6,
        "adjacent_overlap": 15.2,
        "left_right_asymmetry": 21.7
      },
      "method": "front_view_2d_segmentation_geometry",
      "view": "front",
      "disclaimer": "2D 사진의 치아 배치 복잡도이며 치과 교합 진단이 아닙니다."
    },
    "cavity_detected": false,
    "cavity_locations": [],
    "cavity_comment": "검출된 치아 20개 중 충치 의심 치아 0개입니다. AI 결과는 참고용이며 치과의사의 진단이 필요합니다.",
    "overall_score": 10.0,
    "recommendations": ["정기적인 치과 검진과 구강 위생 관리를 유지하세요."],
    "ai_confidence": 0.86,
    "detected_teeth": 20,
    "normal_teeth": 20,
    "decayed_teeth": 0,
    "teeth": [
      {
        "index": 1,
        "box": [31.2, 98.4, 120.7, 260.5],
        "segmentation_score": 0.9321,
        "caries_probability": 0.0814,
        "status": "normal"
      }
    ]
  },
  "result_image_base64": "/9j/4AAQSkZJRgABAQ..."
}
```

응답 필드 해석:

- `box`: 전처리된 이미지 기준 `[x1, y1, x2, y2]` 픽셀 좌표입니다.
- `segmentation_score`: 해당 영역이 치아일 모델 신뢰도입니다.
- `caries_probability`: 치아 크롭의 충치 의심 확률이며 범위는 `0.0`~`1.0`입니다.
- `status`: `caries_probability`가 적용 임계값 이상이면 `caries_suspected`, 아니면 `normal`입니다. 기본적으로 체크포인트에 저장된 검증 최적 임계값을 사용하고 `CARIES_THRESHOLD`가 설정되면 그 값으로 덮어씁니다.
- `index`: 화면 표시 순서입니다. FDI/Universal 치아 번호가 아닙니다.
- `result_image_base64`: `include_result_image=true`일 때만 반환되는 Base64 JPEG 문자열입니다. 브라우저에서는 앞에 `data:image/jpeg;base64,`를 붙여 표시할 수 있습니다.
- 상악·하악 복잡도에는 `upper_teeth`/`lower_teeth` 대신 `detected_teeth`가 포함되고, `method`는 `occlusal_view_arch_segmentation_geometry`입니다.
- 감지 좌표가 부족하면 `occlusion_complexity`는 `null`이고 상태는 `평가 불가`입니다.

## 4. 상악·정면·하악 배치 분석

### `POST /api/analyze-batch`

BloomDent Node 백엔드 연동용 API입니다. 세 이미지 URL에서 파일을 내려받고, 각각 분석한 뒤, 결과 JSON과 세 장의 오버레이 이미지를 Node 콜백 주소로 보냅니다.

요청 형식: `application/json`

제약 조건:

- `history_id`: 길이 1~128자의 문자열
- `images`: 정확히 3개
- `upper`, `front`, `lower`가 각각 정확히 한 번 포함되어야 함
- `cloudinary_url`: `http://` 또는 `https://` URL
- 기본 설정에서는 `res.cloudinary.com` 도메인만 다운로드 가능

요청 예시:

```bash
curl -X POST "http://localhost:5000/api/analyze-batch" \
  -H "Content-Type: application/json" \
  -d '{
    "history_id": "8b7e4b1b-2f04-4bf5-8b89-9507f2d28117",
    "images": [
      {
        "image_type": "upper",
        "cloudinary_url": "https://res.cloudinary.com/your-cloud/image/upload/upper.jpg"
      },
      {
        "image_type": "front",
        "cloudinary_url": "https://res.cloudinary.com/your-cloud/image/upload/front.jpg"
      },
      {
        "image_type": "lower",
        "cloudinary_url": "https://res.cloudinary.com/your-cloud/image/upload/lower.jpg"
      }
    ]
  }'
```

성공 응답 예시:

```json
{
  "success": true,
  "history_id": "8b7e4b1b-2f04-4bf5-8b89-9507f2d28117",
  "message": "세 장의 분석과 Node 백엔드 콜백이 완료되었습니다.",
  "results": {
    "upper": {"image_type": "upper", "detected_teeth": 14},
    "front": {"image_type": "front", "detected_teeth": 20},
    "lower": {"image_type": "lower", "detected_teeth": 14}
  },
  "callback": {
    "success": true
  }
}
```

실제 `results`의 각 값은 [단일 이미지 분석](#3-단일-이미지-분석)의 `result`와 동일한 전체 구조입니다. 이 API는 동기 방식이므로 이미지 다운로드, 세 장의 추론, Node 콜백이 모두 끝난 뒤 응답합니다. Node 콜백이 실패하면 분석이 끝났더라도 이 API는 `502`를 반환합니다.

## 5. Node 백엔드 콜백 규격

AI 서버가 호출하는 기본 주소:

```text
POST http://localhost:3000/api/images/analyze-result
```

실제 주소는 `NODE_CALLBACK_URL` 환경 변수로 변경할 수 있습니다.

요청 형식: `multipart/form-data`

| 필드 | Content-Type | 내용 |
|---|---|---|
| `analysis_result` | `application/json` | 전체 분석 결과 JSON 문자열 |
| `upper_result_image` | `image/jpeg` | 상악 세그멘테이션 오버레이 |
| `front_result_image` | `image/jpeg` | 정면 세그멘테이션 오버레이 |
| `lower_result_image` | `image/jpeg` | 하악 세그멘테이션 오버레이 |

`analysis_result` 구조:

```json
{
  "history_id": "8b7e4b1b-2f04-4bf5-8b89-9507f2d28117",
  "results": {
    "upper": {},
    "front": {},
    "lower": {}
  },
  "summary": {
    "total_detected_teeth": 48,
    "total_caries_suspected": 2,
    "occlusion_complexity": {
      "average_score": 22.5,
      "grade": "낮음",
      "view_scores": {
        "upper": 27.7,
        "front": 20.9,
        "lower": 19.0
      },
      "calculated_views": 3
    },
    "disclaimer": "본 AI 분석은 참고용이며 치과의사의 진단을 대체하지 않습니다."
  }
}
```

`average_score`는 복잡도 계산에 성공한 뷰 점수들의 산술 평균입니다. 세 뷰 중 일부가 계산 불가인 경우 해당 뷰는 평균에서 제외되고 `calculated_views`에 실제 반영된 수가 표시됩니다.

콜백 서버는 `2xx` 상태 코드를 반환해야 합니다. JSON 응답을 반환하면 배치 API의 `callback` 필드에 그대로 들어가며, JSON이 아니면 상태 코드와 응답 본문의 앞 500자가 들어갑니다.

## 6. 복잡도 점수

| 점수 범위 | 등급 |
|---|---|
| `0.0` 이상, `25.0` 미만 | 낮음 |
| `25.0` 이상, `50.0` 미만 | 보통 |
| `50.0` 이상, `70.0` 미만 | 높음 |
| `70.0` 이상, `100.0` 이하 | 매우 높음 |

점수는 세그멘테이션 박스 좌표에서 정렬 불규칙도, 간격 불규칙도, 인접 중첩, 좌우 비대칭을 계산해 합성합니다. `reliability`는 해당 계산에 사용된 치아 검출 점수 기반의 참고 지표입니다.

## 7. 오류 응답

FastAPI 오류 응답은 일반적으로 다음 형태입니다.

```json
{
  "detail": "오류 설명"
}
```

| HTTP 상태 | 발생 예시 |
|---|---|
| `400 Bad Request` | 손상되거나 지원되지 않는 이미지, 디코딩 후 픽셀 제한 초과 |
| `413 Payload Too Large` | 직접 업로드한 이미지가 `MAX_IMAGE_BYTES` 초과 |
| `422 Unprocessable Entity` | 필수 필드 누락, 잘못된 `image_type`, 세 이미지 구성이 잘못됨 |
| `502 Bad Gateway` | 이미지 다운로드 실패, 허용되지 않은 호스트, 다운로드 크기 초과, Node 콜백 실패 |
| `500 Internal Server Error` | 모델 추론 또는 서버 내부 처리 실패 |

422 응답 예시:

```json
{
  "detail": [
    {
      "type": "value_error",
      "loc": ["body", "images"],
      "msg": "Value error, images must contain upper, front, and lower exactly once"
    }
  ]
}
```

## 8. 환경 변수

| 이름 | 기본값 | 설명 |
|---|---|---|
| `SEGMENTATION_MODEL_PATH` | `models/maskrcnn_mobilenet_v3_large_fpn_tight_best.pt` | 세그멘테이션 모델 경로 |
| `CARIES_MODEL_PATH` | `models/mobilenet_v3_small.pt` | 충치 분류 모델 경로 |
| `NODE_CALLBACK_URL` | `http://localhost:3000/api/images/analyze-result` | 분석 완료 콜백 주소 |
| `DEVICE` | `auto` | PyTorch 장치. `auto`는 CUDA가 있으면 CUDA, 아니면 CPU 사용. `mps`는 명시적으로 지정할 때만 사용 |
| `SCORE_THRESHOLD` | `0.35` | 치아 검출 최소 점수 |
| `CARIES_THRESHOLD` | 미설정 | 충치 의심 판정 임계값. 미설정 시 체크포인트 값 사용(현재 모델 `0.45`) |
| `MAX_IMAGE_BYTES` | `15728640` | 이미지 한 장 최대 바이트 수(15 MiB) |
| `MAX_IMAGE_PIXELS` | `24000000` | 디코딩된 이미지 최대 픽셀 수 |
| `DOWNLOAD_TIMEOUT_SECONDS` | `30` | 원격 이미지 다운로드 제한 시간 |
| `CALLBACK_TIMEOUT_SECONDS` | `60` | Node 콜백 제한 시간 |
| `ALLOWED_IMAGE_HOSTS` | `res.cloudinary.com` | 쉼표로 구분한 원격 이미지 허용 호스트 |
| `ALLOW_PRIVATE_IMAGE_HOSTS` | `false` | 사설·루프백 주소 다운로드 허용 여부 |

## 9. 로컬 실행

Python 3.11 권장:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 5000
```

Node 백엔드에서는 다음과 같이 AI 서버 주소를 지정합니다.

```dotenv
AI_SERVER_URL=http://localhost:5000
```

Docker로 실행할 때 Node가 호스트에서 실행 중이라면 macOS/Windows에서는 다음과 같이 콜백 주소를 지정할 수 있습니다.

```bash
docker build -t bloomdent-ai .
docker run --rm -p 5000:5000 \
  -e NODE_CALLBACK_URL=http://host.docker.internal:3000/api/images/analyze-result \
  bloomdent-ai
```

## 10. 운영 시 주의사항

- 기본 구현에는 인증이 없습니다. 외부 공개 시 API Gateway나 리버스 프록시에서 인증, HTTPS, 요청 제한을 추가하세요.
- 원격 이미지 허용 호스트를 꼭 필요한 신뢰 도메인으로만 제한하세요.
- Base64 결과 이미지는 응답 크기를 크게 만들므로 단일 분석 디버깅 때만 사용하는 것을 권장합니다.
- CPU 환경에서는 세 장의 순차 추론과 콜백까지 시간이 걸릴 수 있으므로 호출 측 타임아웃을 충분히 설정하세요.
- 의료 개인정보가 포함된 사진과 분석 결과의 저장·로그·전송 정책을 별도로 적용하세요.
