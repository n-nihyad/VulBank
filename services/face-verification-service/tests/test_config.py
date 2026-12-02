import pytest
from pydantic import ValidationError

from app.config import Settings


def test_thresholds_are_required(settings, monkeypatch):
    monkeypatch.delenv("FACE_MATCH_THRESHOLD", raising=False)
    monkeypatch.delenv("FACE_REVIEW_THRESHOLD", raising=False)
    with pytest.raises(ValidationError):
        Settings(api_key=settings.api_key, _env_file=None)


def test_review_threshold_must_be_lower_than_match(settings):
    with pytest.raises(ValidationError, match="review_threshold must be lower"):
        Settings(
            match_threshold=0.5,
            review_threshold=0.5,
            api_key=settings.api_key,
        )


def test_service_api_key_must_be_long_enough():
    with pytest.raises(ValidationError):
        Settings(
            match_threshold=0.8,
            review_threshold=0.5,
            api_key="too-short",
        )
