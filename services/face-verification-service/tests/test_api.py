from dataclasses import dataclass

import numpy as np
from fastapi.testclient import TestClient

from app.api import create_app
from app.face_processing import FaceExtraction
from app.verification import FaceVerifier


@dataclass
class FakeProcessor:
    def initialize(self):
        pass

    def extract(self, image):
        if image == b"bad":
            from app.errors import InvalidImageError

            raise InvalidImageError("The uploaded file is not a valid JPEG or PNG image.")
        return FaceExtraction(np.array([1.0, 0.0]), 1)


def test_verify_endpoint_returns_result(settings):
    app = create_app(settings, FaceVerifier(settings, FakeProcessor()))

    with TestClient(app) as client:
        response = client.post(
            "/v1/verify",
            headers={"X-Service-API-Key": settings.api_key.get_secret_value()},
            files={
                "reference_image": ("reference.jpg", b"reference", "image/jpeg"),
                "candidate_image": ("candidate.jpg", b"candidate", "image/jpeg"),
            },
        )

    assert response.status_code == 200
    assert response.json()["decision"] == "MATCH"
    assert response.json()["similarity"] == 1.0


def test_verify_endpoint_reports_invalid_image(settings):
    app = create_app(settings, FaceVerifier(settings, FakeProcessor()))

    with TestClient(app) as client:
        response = client.post(
            "/v1/verify",
            headers={"X-Service-API-Key": settings.api_key.get_secret_value()},
            files={
                "reference_image": ("reference.jpg", b"bad", "image/jpeg"),
                "candidate_image": ("candidate.jpg", b"candidate", "image/jpeg"),
            },
        )

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_image"


def test_verify_endpoint_rejects_oversized_upload(settings):
    app = create_app(settings.model_copy(update={"max_image_bytes": 4}), FaceVerifier(settings, FakeProcessor()))

    with TestClient(app) as client:
        response = client.post(
            "/v1/verify",
            headers={"X-Service-API-Key": settings.api_key.get_secret_value()},
            files={
                "reference_image": ("reference.jpg", b"12345", "image/jpeg"),
                "candidate_image": ("candidate.jpg", b"123", "image/jpeg"),
            },
        )

    assert response.status_code == 413
    assert response.json()["detail"]["code"] == "image_too_large"


def test_verify_endpoint_requires_service_credentials(settings):
    app = create_app(settings, FaceVerifier(settings, FakeProcessor()))

    with TestClient(app) as client:
        response = client.post(
            "/v1/verify",
            files={
                "reference_image": ("reference.jpg", b"reference", "image/jpeg"),
                "candidate_image": ("candidate.jpg", b"candidate", "image/jpeg"),
            },
        )

    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "unauthorized"
