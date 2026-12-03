import json

import numpy as np
from fastapi.testclient import TestClient

from app.api import create_app
from app.errors import InvalidImageError
from app.face_processing import FaceExtraction
from app.verification import FaceVerifier

TIMES = list(range(0, 10800, 250))
ACTIONS = ["turn_left", "look_up", "turn_right"]


class FakeProcessor:
    def initialize(self):
        pass

    def extract(self, image):
        if image == b"bad":
            raise InvalidImageError("Invalid image.")
        return FaceExtraction(np.array([1.0, 0.0]), 1)


class FakeLiveness:
    def __init__(self, candidate):
        self.extraction = candidate

    def initialize(self):
        pass

    def candidate(self, challenge, frames):
        assert challenge.actions == ACTIONS
        assert frames == [str(index).encode() for index in range(len(TIMES))]
        return self.extraction


def post(settings, candidate, reference=b"reference", times=TIMES, authenticated=True, frame_count=len(TIMES)):
    app = create_app(settings, FaceVerifier(settings, FakeProcessor()), FakeLiveness(candidate))
    with TestClient(app) as client:
        return client.post(
            "/v1/verify-live",
            headers={"X-Service-API-Key": settings.api_key.get_secret_value()} if authenticated else {},
            data={"challenge": json.dumps({"actions": ACTIONS, "times": times})},
            files=[
                ("reference_image", ("reference.jpg", reference, "image/jpeg")),
                *[("frames", ("frame.jpg", str(index).encode(), "image/jpeg")) for index in range(frame_count)],
            ],
        )


def test_only_returns_positive_when_liveness_and_match_pass(settings):
    for candidate, expected in [
        (FaceExtraction(np.array([1.0, 0.0]), 1), True),
        (FaceExtraction(np.array([0.0, 1.0]), 1), False),
        (None, False),
    ]:
        response = post(settings, candidate)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {"verified": expected}


def test_rejects_invalid_capture_without_diagnostic_details(settings):
    candidate = FaceExtraction(np.array([1.0, 0.0]), 1)
    for response in [
        post(settings, candidate, reference=b"bad"),
        post(settings, candidate, times=list(reversed(TIMES))),
        post(settings, candidate, frame_count=len(TIMES) - 1),
    ]:
        assert response.status_code == 422
        assert response.json() == {"detail": "Invalid verification upload."}


def test_rejects_oversized_upload(settings):
    response = post(settings.model_copy(update={"max_image_bytes": 4}), None, reference=b"12345")
    assert response.status_code == 413


def test_requires_service_credentials(settings):
    assert post(settings, None, authenticated=False).status_code == 401
