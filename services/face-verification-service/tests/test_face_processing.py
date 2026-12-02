from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from app.errors import InvalidImageError
from app.face_processing import FaceProcessor


class FakeDetector:
    def __init__(self, faces):
        self.faces = faces

    def initialize(self):
        pass

    def get(self, _):
        return self.faces


def encoded_image(width=320, height=320, color=(90, 130, 170)):
    image = np.random.default_rng(42).integers(0, 256, (height, width, 3), dtype=np.uint8)
    image[:] = color
    image[::2, ::2] = (0, 255, 0)
    success, data = cv2.imencode(".jpg", image)
    assert success
    return data.tobytes()


def test_extract_normalizes_embedding(settings):
    processor = FaceProcessor(
        settings,
        FakeDetector([SimpleNamespace(embedding=np.array([3.0, 4.0]))]),
    )

    result = processor.extract(encoded_image())

    np.testing.assert_allclose(result.embedding, [0.6, 0.8])
    assert result.face_count == 1
    assert not result.issues


@pytest.mark.parametrize("data", [b"", b"not an image"])
def test_rejects_invalid_images(settings, data):
    with pytest.raises(InvalidImageError):
        FaceProcessor(settings, FakeDetector([])).extract(data)


def test_rejects_unsupported_image_format(settings):
    success, data = cv2.imencode(".bmp", np.zeros((320, 320, 3), dtype=np.uint8))
    assert success

    with pytest.raises(InvalidImageError, match="Only JPEG and PNG"):
        FaceProcessor(settings, FakeDetector([])).extract(data.tobytes())


def test_reports_zero_and_multiple_faces(settings):
    image = encoded_image()
    no_face = FaceProcessor(settings, FakeDetector([])).extract(image)
    multiple_faces = FaceProcessor(
        settings,
        FakeDetector([SimpleNamespace(embedding=[1, 0]), SimpleNamespace(embedding=[0, 1])]),
    ).extract(image)

    assert no_face.face_count == 0
    assert multiple_faces.face_count == 2
    assert multiple_faces.embedding is None


def test_low_resolution_image_is_flagged_for_review(settings):
    image = encoded_image(width=80, height=80)

    result = FaceProcessor(settings, FakeDetector([])).extract(image)

    assert "image_too_small" in result.issues
    assert result.embedding is None
