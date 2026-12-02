from dataclasses import dataclass

import numpy as np
import pytest

from app.face_processing import FaceExtraction
from app.verification import Decision, FaceVerifier


@dataclass
class FakeProcessor:
    extractions: list[FaceExtraction]

    def initialize(self):
        pass

    def extract(self, _):
        return self.extractions.pop(0)


def extraction(embedding, face_count=1, issues=()):
    return FaceExtraction(embedding, face_count, issues)


@pytest.mark.parametrize(
    ("candidate", "expected"),
    [
        ([1.0, 0.0], Decision.MATCH),
        ([0.7, float(np.sqrt(0.51))], Decision.REVIEW_REQUIRED),
        ([0.0, 1.0], Decision.NO_MATCH),
    ],
)
def test_similarity_maps_to_configured_decision(settings, candidate, expected):
    verifier = FaceVerifier(
        settings,
        FakeProcessor([extraction(np.array([1.0, 0.0])), extraction(np.array(candidate))]),
    )

    result = verifier.verify(b"reference", b"candidate")

    assert result.decision is expected
    assert result.similarity == pytest.approx(float(np.dot([1.0, 0.0], candidate)))


@pytest.mark.parametrize(
    ("bad_extraction", "expected_reason"),
    [
        (extraction(None, face_count=0), "reference_no_face"),
        (extraction(None, face_count=2), "reference_multiple_faces"),
        (extraction(None, face_count=0, issues=("image_blurry",)), "reference_image_blurry"),
    ],
)
def test_unusable_images_require_review(settings, bad_extraction, expected_reason):
    verifier = FaceVerifier(settings, FakeProcessor([bad_extraction, extraction(np.array([1.0, 0.0]))]))

    result = verifier.verify(b"reference", b"candidate")

    assert result.decision is Decision.REVIEW_REQUIRED
    assert result.similarity is None
    assert expected_reason in result.reasons
