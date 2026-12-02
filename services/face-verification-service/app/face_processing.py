from dataclasses import dataclass
from io import BytesIO

import cv2
import numpy as np
from PIL import Image, UnidentifiedImageError

from app.config import Settings
from app.errors import InvalidImageError


@dataclass(frozen=True)
class FaceExtraction:
    embedding: np.ndarray | None
    face_count: int
    issues: tuple[str, ...] = ()


class InsightFaceDetector:
    def __init__(self, model_name: str):
        self._model_name = model_name
        self._model = None

    def initialize(self) -> None:
        from insightface.app import FaceAnalysis

        cv2.setNumThreads(1)
        model = FaceAnalysis(
            name=self._model_name,
            allowed_modules=["detection", "recognition"],
            providers=["CPUExecutionProvider"],
        )
        model.prepare(ctx_id=-1, det_size=(640, 640))
        self._model = model

    def get(self, image: np.ndarray):
        if self._model is None:
            raise RuntimeError("InsightFace model has not been initialized")
        return self._model.get(image)


class FaceProcessor:
    def __init__(self, settings: Settings, detector=None):
        self._settings = settings
        self._detector = detector or InsightFaceDetector(settings.model_name)

    def initialize(self) -> None:
        self._detector.initialize()

    def extract(self, image_bytes: bytes) -> FaceExtraction:
        if not image_bytes or len(image_bytes) > self._settings.max_image_bytes:
            raise InvalidImageError("Image is empty or exceeds the configured size limit.")

        try:
            with Image.open(BytesIO(image_bytes)) as image:
                if image.format not in {"JPEG", "PNG"}:
                    raise InvalidImageError("Only JPEG and PNG images are supported.")
                width, height = image.size
        except (Image.DecompressionBombError, UnidentifiedImageError, OSError, ValueError) as error:
            if isinstance(error, InvalidImageError):
                raise
            raise InvalidImageError("The uploaded file is not a valid JPEG or PNG image.") from error

        if width * height > self._settings.max_image_pixels:
            raise InvalidImageError("Image dimensions exceed the configured pixel limit.")

        frame = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
        if frame is None:
            raise InvalidImageError("The uploaded image could not be decoded.")

        issues = []
        if width < self._settings.min_image_width or height < self._settings.min_image_height:
            issues.append("image_too_small")

        grayscale = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        blur_variance = float(cv2.Laplacian(grayscale, cv2.CV_64F).var())
        brightness = float(grayscale.mean())
        if blur_variance < self._settings.min_blur_variance:
            issues.append("image_blurry")
        if brightness < self._settings.min_brightness:
            issues.append("image_too_dark")
        elif brightness > self._settings.max_brightness:
            issues.append("image_too_bright")

        if issues:
            return FaceExtraction(embedding=None, face_count=0, issues=tuple(issues))

        faces = self._detector.get(frame)
        if len(faces) != 1:
            return FaceExtraction(embedding=None, face_count=len(faces))

        # InsightFace detects and aligns the portrait within the reference image,
        # including an uncropped front-of-ID image.
        embedding = np.asarray(faces[0].embedding, dtype=np.float32)
        norm = float(np.linalg.norm(embedding))
        if embedding.ndim != 1 or not np.isfinite(embedding).all() or not np.isfinite(norm) or norm == 0:
            raise RuntimeError("InsightFace returned an invalid face embedding")

        return FaceExtraction(embedding=embedding / norm, face_count=1)
