from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from app.liveness import ACTIONS, Challenge, LivenessVerifier, STEP_MS

TIMES = list(range(0, 10800, 250))
SEQUENCE = ["turn_left", "look_up", "turn_right"]


class FaceSequence:
    def __init__(self, movements, swap_at=None, missing_at=None):
        self.movements = movements
        self.swap_at = swap_at
        self.missing_at = missing_at
        self.index = -1

    def detect_live(self, _):
        self.index += 1
        if self.index == self.missing_at:
            return None
        step, offset = divmod(TIMES[self.index], STEP_MS)
        nose = np.array([100.0, 100.0])
        if 1450 <= offset < 2500 and self.movements:
            axis, sign = ACTIONS[self.movements[step]]
            nose[axis] += sign * 15
        return SimpleNamespace(kps=np.array([[75, 80], [125, 80], nose, [80, 120], [120, 120]]),
                               bbox=np.array([53, 53, 147, 147]), det_score=0.95)

    def embed_live(self, _, face):
        return np.array([0.0, 1.0]) if self.index == self.swap_at else np.array([1.0, 0.0])


class SpoofCheck:
    def __init__(self, spoof_at=None):
        self.index = 0
        self.spoof_at = spoof_at

    def is_live(self, _):
        self.index += 1
        return self.index != self.spoof_at


@pytest.fixture
def capture():
    frame = cv2.imencode(".jpg", np.full((200, 200, 3), 127, dtype=np.uint8))[1].tobytes()
    return [frame] * len(TIMES)


def test_selects_frontal_frame_after_correct_sequence_and_spoof_checks(settings, capture):
    verifier = LivenessVerifier(settings, FaceSequence(SEQUENCE), SpoofCheck())
    candidate = verifier.candidate(Challenge(actions=SEQUENCE, times=TIMES), capture)
    assert candidate.face_count == 1
    assert candidate.embedding.tolist() == [1.0, 0.0]


@pytest.mark.parametrize(("movements", "swap_at", "missing_at", "spoof_at"), [
    (None, None, None, None),
    (list(reversed(SEQUENCE)), None, None, None),
    (SEQUENCE, 25, None, None),
    (SEQUENCE, None, 19, None),
    (SEQUENCE, None, None, 3),
    (SEQUENCE, None, None, 5),
])
def test_rejects_static_wrong_order_discontinuous_or_spoofed_evidence(
    settings, capture, movements, swap_at, missing_at, spoof_at
):
    verifier = LivenessVerifier(settings, FaceSequence(movements, swap_at, missing_at), SpoofCheck(spoof_at))
    assert verifier.candidate(Challenge(actions=SEQUENCE, times=TIMES), capture) is None
