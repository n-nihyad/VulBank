import pytest

from app.config import Settings


@pytest.fixture
def settings():
    return Settings(
        match_threshold=0.8,
        review_threshold=0.5,
        api_key="test-key-with-at-least-32-characters",
        min_blur_variance=0,
        min_brightness=0,
        max_brightness=255,
    )
