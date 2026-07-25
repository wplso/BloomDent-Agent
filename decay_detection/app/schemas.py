from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator


ImagePosition = Literal["upper", "front", "lower"]


class BatchImage(BaseModel):
    image_type: ImagePosition
    cloudinary_url: str = Field(min_length=8, max_length=2048)

    @field_validator("cloudinary_url")
    @classmethod
    def validate_url_scheme(cls, value: str) -> str:
        if not value.lower().startswith(("http://", "https://")):
            raise ValueError("cloudinary_url must be an HTTP(S) URL")
        return value


class BatchAnalyzeRequest(BaseModel):
    history_id: str = Field(min_length=1, max_length=128)
    images: list[BatchImage] = Field(min_length=3, max_length=3)

    @field_validator("images")
    @classmethod
    def require_all_positions(cls, images: list[BatchImage]) -> list[BatchImage]:
        positions = [image.image_type for image in images]
        expected = {"upper", "front", "lower"}
        if set(positions) != expected or len(set(positions)) != 3:
            raise ValueError("images must contain upper, front, and lower exactly once")
        return images
