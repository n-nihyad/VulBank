# Face Verification Service

Python/FastAPI service called by the VulBank Express API. During onboarding, it detects and aligns the portrait on the front of the CCCD and compares the resulting embedding with the counter photo. For later operations, Express supplies the enrolled counter photo as the reference. Express owns authorization, account creation and settlement.

## Architecture

- `app/api.py`: multipart REST API, API key authentication, and per-image byte limits.
- `app/verification.py`: cosine similarity and configurable decision bands.
- `app/face_processing.py`: JPEG/PNG validation, OpenCV quality checks, and InsightFace embeddings.
- `app/config.py`: environment-based settings and threshold validation.

The service computes embeddings in memory and keeps no persistent image or embedding store. FastAPI may spool multipart uploads to temporary files and closes them at the end of the request. Keep request-body logging and capture disabled.

## Requirements and running locally

Use Python 3.11 or the Docker image below. Building InsightFace directly on Windows requires Microsoft C++ Build Tools. Install dependencies from this directory:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-dev.txt
Copy-Item .env.example .env
# Replace FACE_API_KEY with a unique random secret of at least 32 characters.
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Set `FACE_MATCH_THRESHOLD` and `FACE_REVIEW_THRESHOLD` for your model, deployment, and validation data before startup. The service refuses to start when either is missing or when the review threshold is not lower than the match threshold. Thresholds should be calibrated on representative, consented data; they are not universal biometric guarantees. On first startup, InsightFace may download the configured model to its runtime model cache. Allow outbound access for this or pre-provision the model cache in a controlled deployment.

## API

Interactive API documentation: `http://localhost:8000/docs`  
OpenAPI schema: `http://localhost:8000/openapi.json`

### `POST /v1/verify`

Send a JPEG or PNG for each of the two multipart fields. The reference is either the front of a CCCD with one visible portrait or the enrolled counter photo. The candidate is a fresh capture.

```powershell
curl.exe -X POST http://localhost:8000/v1/verify `
  -H "X-Service-API-Key: your-service-secret" `
  -F "reference_image=@reference.jpg;type=image/jpeg" `
  -F "candidate_image=@candidate.jpg;type=image/jpeg"
```

Example response:

```json
{
  "decision": "MATCH",
  "similarity": 0.82,
  "reasons": ["similarity_above_match_threshold"],
  "reference_face_count": 1,
  "candidate_face_count": 1,
  "match_threshold": 0.8,
  "review_threshold": 0.5
}
```

`MATCH` means the similarity reached the configured match threshold. `NO_MATCH` means it fell below the review threshold. `REVIEW_REQUIRED` covers scores in between and images whose quality or face count prevents a reliable comparison. In the latter case, `similarity` is `null`. Invalid or unsupported image bytes return HTTP 422. An image over the configured byte limit returns HTTP 413. A missing or invalid service API key returns HTTP 401.

The endpoint only produces a comparison result. Callers must make their own authorization and human-review decisions; this service does not approve transactions, establish liveness, or verify a person's identity by itself.

### `GET /health`

Returns `{"status":"ok"}` after successful application startup and model initialization.

## Express integration

Set `FACE_VERIFICATION_URL` in the Express environment to the service base URL, without `/v1/verify`, and set `FACE_SERVICE_API_KEY` to the same value as `FACE_API_KEY` here. For local development on the same machine, Express accepts `http://127.0.0.1:8000`. Use HTTPS when the services run on separate hosts. The Express deployment preflight requires HTTPS. Express accepts the comparison only when the response is `MATCH` and reports exactly one face in each image.

## Configuration

See [.env.example](.env.example). All settings use the `FACE_` prefix. `FACE_API_KEY` is a required secret of at least 32 characters and is checked in constant time on the verification route. Image byte/pixel limits and basic blur, brightness, and minimum-resolution checks are configurable. The match and review thresholds are mandatory: set them in the environment or `.env`; there are deliberately no code defaults.

## Docker

The image downloads `buffalo_sc` during the build. On the Render Face Service, set `FACE_MODEL_NAME=buffalo_sc` or remove an existing model override so the container uses the packaged model. Set `PORT=8000` and use `/health` to confirm startup. The container uses one worker and processes one verification at a time. The default decoded-image limit is 4,000,000 pixels per image.

```powershell
docker build -t face-verification-service .
docker run --rm -p 127.0.0.1:8000:8000 --env-file .env face-verification-service
```

Create and configure `.env` from `.env.example` before running the container. Check startup from another terminal with `curl.exe http://127.0.0.1:8000/health`.

Recalibrate the match and review thresholds for the selected model with representative images before using it for banking decisions. To package another supported model, pass `--build-arg MODEL_PACK=<name>` and use a host with sufficient memory. Keep the build model and runtime model settings aligned.

Local smoke test of the packaged image used a 512 MiB container with swap and external networking disabled. The health check and three identical-sample comparisons passed. Peak process RSS was approximately 278 MiB and Docker reported no OOM kill.

## Tests

Tests use a fake detector and do not download or load InsightFace weights:

```powershell
python -m pytest
```
