from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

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
        self._detection = None
        self._recognition = None

    def initialize(self) -> None:
        from insightface.model_zoo.model_zoo import ModelRouter
        from insightface.utils.storage import ensure_available
        from onnxruntime import SessionOptions

        cv2.setNumThreads(1)
        options = SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        directory = Path(ensure_available("models", self._model_name))
        models = {}
        for path in sorted(directory.glob("*.onnx")):
            # InsightFace 0.7.3's public factory drops SessionOptions before creating the session.
            model = ModelRouter(str(path)).get_model(providers=["CPUExecutionProvider"], sess_options=options)
            if model and model.taskname in {"detection", "recognition"}:
                models.setdefault(model.taskname, model)
        self._detection = models["detection"]
        self._recognition = models["recognition"]
        self._detection.prepare(ctx_id=-1, input_size=(640, 640), det_thresh=0.5)
        self._recognition.prepare(ctx_id=-1)

    def get(self, image: np.ndarray):
        if self._detection is None:
            raise RuntimeError("InsightFace model has not been initialized")
        faces = self._faces(image)
        if len(faces) == 1:
            self._recognition.get(image, faces[0])
        return faces

    def _faces(self, frame: np.ndarray, size=None) -> list:
        from insightface.app.common import Face

        boxes, points = self._detection.detect(frame, input_size=size)
        return [Face(bbox=box[:4], kps=points[i] if points is not None else None, det_score=box[4])
                for i, box in enumerate(boxes)]

    def detect_live(self, frame: np.ndarray):
        faces = self._faces(frame, size=(320, 320))
        return faces[0] if len(faces) == 1 and faces[0].kps is not None else None

    def embed_live(self, frame: np.ndarray, face) -> np.ndarray:
        self._recognition.get(frame, face)
        return normalized_embedding(face.embedding)


def normalized_embedding(embedding) -> np.ndarray:
    values = np.asarray(embedding, dtype=np.float32)
    norm = float(np.linalg.norm(values))
    if values.ndim != 1 or not np.isfinite(values).all() or not np.isfinite(norm) or norm == 0:
        raise RuntimeError("InsightFace returned an invalid face embedding")
    return values / norm


def decode_image(image_bytes: bytes, max_pixels: int, formats=("JPEG", "PNG"), max_side=None) -> np.ndarray:
    try:
        with Image.open(BytesIO(image_bytes)) as image:
            if image.format not in formats:
                raise InvalidImageError(f"Only {' and '.join(formats)} images are supported.")
            width, height = image.size
    except (Image.DecompressionBombError, UnidentifiedImageError, OSError, ValueError) as error:
        if isinstance(error, InvalidImageError):
            raise
        raise InvalidImageError("The uploaded file is not a valid image.") from error

    if width * height > max_pixels or (max_side is not None and max(width, height) > max_side):
        raise InvalidImageError("Image dimensions exceed the configured pixel limit.")

    frame = cv2.imdecode(np.frombuffer(image_bytes, dtype=np.uint8), cv2.IMREAD_COLOR)
    if frame is None:
        raise InvalidImageError("The uploaded image could not be decoded.")
    return frame


class FaceProcessor:
    def __init__(self, settings: Settings, detector=None):
        self._settings = settings
        self._detector = detector or InsightFaceDetector(settings.model_name)

    def initialize(self) -> None:
        self._detector.initialize()

    def extract(self, image_bytes: bytes) -> FaceExtraction:
        if not image_bytes or len(image_bytes) > self._settings.max_image_bytes:
            raise InvalidImageError("Image is empty or exceeds the configured size limit.")

        frame = decode_image(image_bytes, self._settings.max_image_pixels)
        height, width = frame.shape[:2]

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
        return FaceExtraction(embedding=normalized_embedding(faces[0].embedding), face_count=1)
