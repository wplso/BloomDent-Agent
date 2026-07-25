from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


ROOT_DIR = Path(__file__).resolve().parent.parent


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _env_optional_float(name: str) -> float | None:
    value = os.getenv(name)
    return float(value) if value is not None and value.strip() else None


@dataclass(frozen=True)
class Settings:
    segmentation_model_path: Path = Path(
        os.getenv(
            "SEGMENTATION_MODEL_PATH",
            ROOT_DIR / "models" / "maskrcnn_mobilenet_v3_large_fpn_tight_best.pt",
        )
    )
    caries_model_path: Path = Path(
        os.getenv(
            "CARIES_MODEL_PATH",
            ROOT_DIR / "models" / "mobilenet_v3_small.pt",
        )
    )
    node_callback_url: str = os.getenv(
        "NODE_CALLBACK_URL", "http://localhost:3000/api/images/analyze-result"
    )
    device: str = os.getenv("DEVICE", "auto")
    score_threshold: float = float(os.getenv("SCORE_THRESHOLD", "0.35"))
    caries_threshold: float | None = _env_optional_float("CARIES_THRESHOLD")
    max_image_bytes: int = int(os.getenv("MAX_IMAGE_BYTES", str(15 * 1024 * 1024)))
    max_image_pixels: int = int(os.getenv("MAX_IMAGE_PIXELS", "24000000"))
    download_timeout_seconds: float = float(os.getenv("DOWNLOAD_TIMEOUT_SECONDS", "30"))
    callback_timeout_seconds: float = float(os.getenv("CALLBACK_TIMEOUT_SECONDS", "60"))
    allowed_image_hosts: tuple[str, ...] = tuple(
        host.strip().lower()
        for host in os.getenv("ALLOWED_IMAGE_HOSTS", "res.cloudinary.com").split(",")
        if host.strip()
    )
    allow_private_image_hosts: bool = _env_bool("ALLOW_PRIVATE_IMAGE_HOSTS", False)
