import secrets
from asyncio import Lock
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.security import APIKeyHeader
from pydantic import ValidationError
from starlette.datastructures import UploadFile

from app.config import Settings
from app.errors import InvalidImageError
from app.face_processing import FaceProcessor, InsightFaceDetector
from app.liveness import Challenge, LivenessVerifier, MAX_CAPTURE_BYTES, MAX_FRAME_BYTES, MAX_FRAMES
from app.verification import FaceVerifier


def create_app(settings: Settings, verifier: FaceVerifier | None = None, liveness: LivenessVerifier | None = None) -> FastAPI:
    detector = InsightFaceDetector(settings.model_name)
    active_verifier = verifier or FaceVerifier(settings, FaceProcessor(settings, detector))
    active_liveness = liveness or LivenessVerifier(settings, detector)
    inference_lock = Lock()
    api_key_header = APIKeyHeader(name="X-Service-API-Key", auto_error=False)

    async def require_api_key(api_key: str | None = Depends(api_key_header)):
        expected = settings.api_key.get_secret_value().encode("utf-8")
        supplied = api_key.encode("utf-8") if api_key is not None else b""
        if not secrets.compare_digest(supplied, expected):
            raise HTTPException(status_code=401, detail="Valid service credentials are required.")

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        await run_in_threadpool(active_verifier.initialize)
        await run_in_threadpool(active_liveness.initialize)
        yield

    app = FastAPI(title="Face Verification Service", version="2.0.0", lifespan=lifespan)

    @app.get("/health", tags=["service"])
    async def health():
        return {"status": "ok"}

    def verify(reference: bytes, challenge: Challenge, frames: list[bytes]) -> bool:
        candidate = active_liveness.candidate(challenge, frames)
        return candidate is not None and active_verifier.verify_live(reference, candidate)

    @app.post("/v1/verify-live", dependencies=[Depends(require_api_key)])
    async def verify_live(request: Request, response: Response) -> dict[str, bool]:
        response.headers["Cache-Control"] = "no-store"
        # The service client sends a fixed-length multipart request. Bound it before parsing.
        length = request.headers.get("content-length", "")
        if "transfer-encoding" in request.headers or not length.isascii() or not length.isdecimal():
            raise HTTPException(411, "Content-Length is required.")
        if len(length) > 9 or int(length) > settings.max_image_bytes + MAX_CAPTURE_BYTES + 64 * 1024:
            raise HTTPException(413, "Request is too large.")
        if inference_lock.locked():
            raise HTTPException(503, "Verification service is busy.")
        async with inference_lock:
            try:
                async with request.form(max_files=MAX_FRAMES + 1, max_fields=1, max_part_size=4096) as form:
                    reference = form.getlist("reference_image")
                    frames = form.getlist("frames")
                    challenge = form.get("challenge")
                    if len(reference) != 1 or not isinstance(challenge, str) or not all(
                        isinstance(file, UploadFile) and file.size is not None for file in [*reference, *frames]
                    ):
                        raise InvalidImageError("Invalid verification upload.")
                    sequence = Challenge.model_validate_json(challenge)
                    if len(frames) != len(sequence.times):
                        raise InvalidImageError("Incomplete verification upload.")
                    if reference[0].size > settings.max_image_bytes or any(
                        frame.size > MAX_FRAME_BYTES for frame in frames
                    ) or sum(frame.size for frame in frames) > MAX_CAPTURE_BYTES:
                        raise HTTPException(413, "Request is too large.")
                    reference_bytes = await reference[0].read()
                    capture = [await frame.read() for frame in frames]
                verified = await run_in_threadpool(verify, reference_bytes, sequence, capture)
            except (InvalidImageError, ValidationError) as error:
                raise HTTPException(422, "Invalid verification upload.") from error
        return {"verified": verified}

    return app
