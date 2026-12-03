from dataclasses import dataclass
from enum import Enum

import numpy as np

from app.config import Settings
from app.face_processing import FaceExtraction, FaceProcessor


class Decision(str, Enum):
    MATCH = "MATCH"
    NO_MATCH = "NO_MATCH"
    REVIEW_REQUIRED = "REVIEW_REQUIRED"


@dataclass(frozen=True)
class VerificationResult:
    decision: Decision
    similarity: float | None
    reasons: tuple[str, ...]
    reference_face_count: int
    candidate_face_count: int
    match_threshold: float
    review_threshold: float


class FaceVerifier:
    def __init__(self, settings: Settings, processor: FaceProcessor):
        self._settings = settings
        self._processor = processor

    def initialize(self) -> None:
        self._processor.initialize()

    def verify(self, reference_image: bytes, candidate_image: bytes) -> VerificationResult:
        return self.compare(self._processor.extract(reference_image), self._processor.extract(candidate_image))

    def verify_live(self, reference_image: bytes, candidate: FaceExtraction) -> bool:
        return self.compare(self._processor.extract(reference_image), candidate).decision == Decision.MATCH

    def compare(self, reference: FaceExtraction, candidate: FaceExtraction) -> VerificationResult:
        reasons = []

        if reference.issues:
            reasons.extend(f"reference_{issue}" for issue in reference.issues)
        elif reference.face_count == 0:
            reasons.append("reference_no_face")
        elif reference.face_count > 1:
            reasons.append("reference_multiple_faces")

        if candidate.issues:
            reasons.extend(f"candidate_{issue}" for issue in candidate.issues)
        elif candidate.face_count == 0:
            reasons.append("candidate_no_face")
        elif candidate.face_count > 1:
            reasons.append("candidate_multiple_faces")

        if reasons:
            return self._result(
                Decision.REVIEW_REQUIRED,
                None,
                tuple(reasons),
                reference.face_count,
                candidate.face_count,
            )

        similarity = float(np.dot(reference.embedding, candidate.embedding))
        similarity = float(np.clip(similarity, -1.0, 1.0))
        if similarity >= self._settings.match_threshold:
            decision, reason = Decision.MATCH, "similarity_above_match_threshold"
        elif similarity >= self._settings.review_threshold:
            decision, reason = Decision.REVIEW_REQUIRED, "similarity_in_review_band"
        else:
            decision, reason = Decision.NO_MATCH, "similarity_below_review_threshold"

        return self._result(
            decision,
            similarity,
            (reason,),
            reference.face_count,
            candidate.face_count,
        )

    def _result(
        self,
        decision: Decision,
        similarity: float | None,
        reasons: tuple[str, ...],
        reference_face_count: int,
        candidate_face_count: int,
    ) -> VerificationResult:
        return VerificationResult(
            decision=decision,
            similarity=similarity,
            reasons=reasons,
            reference_face_count=reference_face_count,
            candidate_face_count=candidate_face_count,
            match_threshold=self._settings.match_threshold,
            review_threshold=self._settings.review_threshold,
        )
