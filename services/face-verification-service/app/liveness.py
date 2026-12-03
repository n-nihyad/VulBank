from dataclasses import dataclass

import cv2
import numpy as np
from pydantic import BaseModel, Field, StrictInt, model_validator

from app.config import Settings
from app.face_processing import FaceExtraction, InsightFaceDetector, decode_image

MAX_FRAMES = 46
MAX_FRAME_BYTES = 64 * 1024
MAX_CAPTURE_BYTES = 2 * 1024 * 1024
STEP_MS = 3600
CAPTURE_MS = 3 * STEP_MS
ACTIONS = {"turn_left": (0, 1), "turn_right": (0, -1), "nod_down": (1, 1), "look_up": (1, -1)}
MOTION = np.array([0.17, 0.14])
NEUTRAL = np.array([0.105, 0.095])


class Challenge(BaseModel):
    actions: list[str] = Field(min_length=3, max_length=3)
    times: list[StrictInt] = Field(min_length=30, max_length=MAX_FRAMES)

    @model_validator(mode="after")
    def check_sequence(self):
        if len(set(self.actions)) != 3 or any(action not in ACTIONS for action in self.actions):
            raise ValueError("Invalid actions")
        if not 0 <= self.times[0] <= 450 or not CAPTURE_MS - 500 <= self.times[-1] < CAPTURE_MS:
            raise ValueError("Incomplete capture")
        if any(not 150 <= b - a <= 550 for a, b in zip(self.times, self.times[1:])):
            raise ValueError("Invalid frame cadence")
        return self


class SpoofClassifier:
    def __init__(self, settings: Settings):
        self._settings = settings
        self._session = None

    def initialize(self):
        from onnxruntime import InferenceSession, SessionOptions

        options = SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        self._session = InferenceSession(str(self._settings.spoof_model_path), options, ["CPUExecutionProvider"])
        self._session.run(None, {"actual_input_1": np.zeros((1, 3, 128, 128), dtype=np.float32)})

    def is_live(self, crop: np.ndarray) -> bool:
        rgb = cv2.cvtColor(cv2.resize(crop, (128, 128)), cv2.COLOR_BGR2RGB).astype(np.float32)
        rgb -= np.array([151.2405, 119.5950, 107.8395], dtype=np.float32)
        rgb /= np.array([63.0105, 56.4570, 55.0035], dtype=np.float32)
        probabilities = self._session.run(None, {"actual_input_1": rgb.transpose(2, 0, 1)[None]})[0][0]
        return bool(probabilities[0] >= self._settings.spoof_live_threshold)


def face_pose(points: np.ndarray) -> np.ndarray | None:
    left_eye, right_eye, nose, left_mouth, right_mouth = points
    eye_axis = right_eye - left_eye
    eye_distance = np.linalg.norm(eye_axis)
    if eye_distance < 18:
        return None
    eye_axis /= eye_distance
    down_axis = np.array([-eye_axis[1], eye_axis[0]])
    eyes = (left_eye + right_eye) / 2
    mouth = (left_mouth + right_mouth) / 2
    height = float((mouth - eyes) @ down_axis)
    if height < 15 or abs(eye_axis[1]) > 0.4:
        return None
    return np.array([(nose - (eyes + mouth) / 2) @ eye_axis / eye_distance, (nose - eyes) @ down_axis / height])


@dataclass
class Step:
    axis: int
    direction: int
    neutral_before: int = 0
    held: int = 0
    passed: bool = False
    neutral_after: int = 0

    def accept(self, offset: int, delta: np.ndarray, neutral: bool) -> bool:
        if offset < 1050:
            self.neutral_before += neutral
        elif offset < 2700:
            amount = delta[self.axis] * self.direction
            other_axis = 1 - self.axis
            if amount <= -MOTION[self.axis] or abs(delta[other_axis]) > MOTION[other_axis] * 1.4:
                return False
            self.held = self.held + 1 if amount >= MOTION[self.axis] else 0
        elif offset >= 3000:
            self.neutral_after += neutral
        return True

    @property
    def complete(self) -> bool:
        return self.neutral_before >= 2 and self.passed and self.neutral_after >= 2


class LivenessVerifier:
    def __init__(self, settings: Settings, detector: InsightFaceDetector, spoof=None):
        self._settings = settings
        self._detector = detector
        self._spoof = spoof or SpoofClassifier(settings)

    def initialize(self):
        self._spoof.initialize()

    def candidate(self, challenge: Challenge, frames: list[bytes]) -> FaceExtraction | None:
        steps = [Step(*ACTIONS[action]) for action in challenge.actions]
        baseline, identity, previous_box = None, None, None
        best_embedding, best_crop, best_quality = None, None, -1.0
        for at, image in zip(challenge.times, frames, strict=True):
            frame = decode_image(image, 512 * 512, formats=("JPEG",), max_side=512)
            face = self._detector.detect_live(frame)
            if face is None or not np.isfinite(face.kps).all() or not np.isfinite(face.bbox).all():
                return None
            pose = face_pose(face.kps)
            box = np.rint(face.bbox).astype(int)
            x1, y1, x2, y2 = box
            if pose is None or min(x1, y1) < 0 or x2 > frame.shape[1] or y2 > frame.shape[0] or min(x2 - x1, y2 - y1) < 64:
                return None
            if previous_box is not None and np.max(np.abs(box - previous_box)) > (x2 - x1) * 0.5:
                return None
            previous_box = box
            crop = frame[y1:y2, x1:x2]
            embedding = self._detector.embed_live(frame, face)
            if baseline is None:
                if abs(pose[0]) > 0.15 or not 0.29 <= pose[1] <= 0.75 or not self._spoof.is_live(crop):
                    return None
                baseline, identity = pose, embedding
            elif float(identity @ embedding) < self._settings.continuity_threshold:
                return None

            delta = pose - baseline
            neutral = bool(np.all(np.abs(delta) <= NEUTRAL))
            index, offset = divmod(at, STEP_MS)
            step = steps[index]
            if not step.accept(offset, delta, neutral):
                return None
            if not step.passed and step.held >= 2:
                if not self._spoof.is_live(crop):
                    return None
                step.passed = True

            if neutral and (offset < 1050 or offset >= 3000):
                gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
                brightness = float(gray.mean())
                blur = float(cv2.Laplacian(gray, cv2.CV_32F).var())
                quality = blur * (face.det_score ** 2)
                if quality > best_quality and blur >= self._settings.min_blur_variance and (
                    self._settings.min_brightness <= brightness <= self._settings.max_brightness
                ):
                    best_embedding, best_crop, best_quality = embedding, crop.copy(), quality

        if best_embedding is None or not all(step.complete for step in steps) or not self._spoof.is_live(best_crop):
            return None
        return FaceExtraction(best_embedding, 1)
