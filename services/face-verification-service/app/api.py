import secrets
from asyncio import Lock
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, File, HTTPException, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.security import APIKeyHeader
from pydantic import BaseModel

from app.config import Settings
from app.errors import InvalidImageError
from app.face_processing import FaceProcessor
from app.verification import Decision, FaceVerifier


class VerificationResponse(BaseModel):
    decision: Decision
    similarity: float | None
    reasons: list[str]
    reference_face_count: int
    candidate_face_count: int
    match_threshold: float
    review_threshold: float


def create_app(settings: Settings, verifier: FaceVerifier | None = None) -> FastAPI:
    active_verifier = verifier or FaceVerifier(settings, FaceProcessor(settings))
    inference_lock = Lock()
    api_key_header = APIKeyHeader(name="X-Service-API-Key", auto_error=False)

    async def require_api_key(api_key: str | None = Depends(api_key_header)):
        expected = settings.api_key.get_secret_value().encode("utf-8")
        supplied = api_key.encode("utf-8") if api_key is not None else b""
        if not api_key or not secrets.compare_digest(supplied, expected):
            raise HTTPException(
                status_code=401,
                detail={"code": "unauthorized", "message": "Valid service credentials are required."},
            )

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        await run_in_threadpool(active_verifier.initialize)
        yield

    app = FastAPI(
        title="Face Verification Service",
        description=(
            "Compares a current face image with a reference image. "
            "Images and embeddings are processed in memory and are not persisted."
        ),
        version="1.0.0",
        lifespan=lifespan,
    )

    async def read_bounded(upload: UploadFile) -> bytes:
        content = await upload.read(settings.max_image_bytes + 1)
        if len(content) > settings.max_image_bytes:
            raise HTTPException(
                status_code=413,
                detail={"code": "image_too_large", "message": "Image exceeds the configured size limit."},
            )
        return content

    @app.get("/health", tags=["service"])
    async def health():
        return {"status": "ok"}

    @app.post(
        "/v1/verify",
        response_model=VerificationResponse,
        tags=["verification"],
        summary="Compare a current face with its reference",
        dependencies=[Depends(require_api_key)],
    )
    async def verify_faces(
        response: Response,
        reference_image: UploadFile = File(description="Front of an ID card with one visible portrait, or the enrolled face photo (JPEG/PNG)"),
        candidate_image: UploadFile = File(description="Current image to verify (JPEG or PNG)"),
    ):
        response.headers["Cache-Control"] = "no-store"
        try:
            async with inference_lock:
                reference_bytes = await read_bounded(reference_image)
                candidate_bytes = await read_bounded(candidate_image)
                result = await run_in_threadpool(active_verifier.verify, reference_bytes, candidate_bytes)
        except InvalidImageError as error:
            raise HTTPException(
                status_code=422,
                detail={"code": "invalid_image", "message": str(error)},
            ) from error
        return VerificationResponse(
            decision=result.decision,
            similarity=result.similarity,
            reasons=list(result.reasons),
            reference_face_count=result.reference_face_count,
            candidate_face_count=result.candidate_face_count,
            match_threshold=result.match_threshold,
            review_threshold=result.review_threshold,
        )

    return app
