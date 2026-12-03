from functools import lru_cache
from pathlib import Path

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="FACE_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    match_threshold: float = Field(ge=-1.0, le=1.0)
    review_threshold: float = Field(ge=-1.0, le=1.0)
    api_key: SecretStr = Field(min_length=32)
    model_name: str = "buffalo_sc"
    spoof_model_path: Path = Path("models/anti-spoof-mn3.onnx")
    spoof_live_threshold: float = Field(default=0.80, gt=0.5, lt=1.0)
    continuity_threshold: float = Field(default=0.50, gt=0, lt=1.0)
    max_image_bytes: int = Field(default=5 * 1024 * 1024, gt=0)
    max_image_pixels: int = Field(default=4_000_000, gt=0)
    min_image_width: int = Field(default=160, gt=0)
    min_image_height: int = Field(default=160, gt=0)
    min_blur_variance: float = Field(default=30.0, ge=0.0)
    min_brightness: float = Field(default=30.0, ge=0.0, le=255.0)
    max_brightness: float = Field(default=225.0, ge=0.0, le=255.0)

    @model_validator(mode="after")
    def validate_thresholds(self):
        if self.review_threshold >= self.match_threshold:
            raise ValueError("review_threshold must be lower than match_threshold")
        if self.min_brightness >= self.max_brightness:
            raise ValueError("min_brightness must be lower than max_brightness")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
