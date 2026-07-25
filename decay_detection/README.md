# BloomDent Dental AI Server

한국어 API 연동 문서: [API_DOCUMENTATION.md](API_DOCUMENTATION.md)

FastAPI service for the BloomDent Node backend. It uses the supplied MobileNetV3-Large-FPN
Mask R-CNN checkpoint to segment teeth and the MobileNetV3-Small checkpoint to classify
each tooth crop as normal or caries-suspected.

## API contract

The existing BloomDent backend sends this request to `POST /api/analyze-batch`:

```json
{
  "history_id": "uuid",
  "images": [
    {"image_type": "upper", "cloudinary_url": "https://res.cloudinary.com/..."},
    {"image_type": "front", "cloudinary_url": "https://res.cloudinary.com/..."},
    {"image_type": "lower", "cloudinary_url": "https://res.cloudinary.com/..."}
  ]
}
```

After inference, this service calls the Node endpoint configured by `NODE_CALLBACK_URL`
(default: `http://localhost:3000/api/images/analyze-result`) with `analysis_result` JSON
and `upper_result_image`, `front_result_image`, and `lower_result_image` JPEG files.

The service also derives a non-diagnostic visual occlusion-complexity score from the
segmentation geometry of front, upper, and lower views. The final batch score is the mean
of the available view scores. It must not be interpreted as a clinical occlusion diagnosis.

## Run locally

Python 3.11 is recommended.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 5000
```

Open `http://localhost:5000/` for the three-view web interface or
`http://localhost:5000/docs` for Swagger. The web interface accepts front, upper, and lower
photos, runs the real models, and displays segmentation overlays plus per-tooth caries
probabilities. For one-image API testing, use `POST /api/analyze` with
multipart fields `image` and `image_type` (`upper`, `front`, or `lower`). Set
`include_result_image=true` to receive the rendered JPEG as base64.

In the Node backend `.env`:

```dotenv
AI_SERVER_URL=http://localhost:5000
```

## Docker

The repository includes both checkpoints under `models/`, so the image can be built directly:

```bash
docker build -t bloomdent-ai .
docker run --rm -p 5000:5000 \
  -e NODE_CALLBACK_URL=http://host.docker.internal:3000/api/images/analyze-result \
  bloomdent-ai
```

On Linux, use a reachable hostname or Docker Compose service name instead of
`host.docker.internal` unless it has been configured.

## Security and limits

By default, batch image downloads are restricted to `res.cloudinary.com`, 15 MB per image,
and 24 megapixels after decoding. Override `ALLOWED_IMAGE_HOSTS` with a comma-separated list
only when another trusted image host is required. Do not expose this service as a medical
diagnostic system; model output is screening assistance only.
