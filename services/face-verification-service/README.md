# Face Verification Service

FastAPI verifies an active camera challenge and compares the best frontal frame from that capture with the enrolled eKYC photo. Express issues and consumes challenges in Firestore, loads the private reference from Supabase and authorizes the banking action. Android uses CameraX to capture the evidence.

## API

`POST /v1/verify-live` is an Express-to-FastAPI endpoint authenticated with `X-Service-API-Key`. Send multipart form data with a Content-Length header and these fields.

| Field | Value |
| --- | --- |
| `reference_image` | One JPEG or PNG loaded from the registered eKYC reference |
| `challenge` | JSON with three server-selected `actions` and a `times` array of elapsed milliseconds |
| `frames` | Repeated JPEG fields in the corresponding order, at most 46 frames, 64 KiB per frame, 2 MiB total and 512 pixels on the longest side |

Actions are `turn_left`, `turn_right`, `nod_down` and `look_up`. Each of the three 3,600 ms steps begins with a forward-facing interval at 0–1,050 ms. The action is held in the 1,050–2,700 ms interval, then the user returns to center. The last 600 ms are checked for the return to center. CameraX samples about four times per second over the 10,800 ms session.

The service requires one continuous face across the sequence, evaluates presentation attack signals with the ONNX classifier and checks the movement against the server challenge. It compares a sharp, frontal frame from the sequence with the reference. The reply is only `{"verified":true}` or `{"verified":false}`. Invalid uploads and temporary service failures use HTTP error status codes. `GET /health` returns `{"status":"ok"}` once both models are initialized.

Express allows three issued attempts per banking session and consumes each valid submission atomically. A byte fingerprint catches exact capture reuse even if frame timestamps or order were changed. Firestore TTL removes expired fingerprints and phone-change verification sessions. Camera frames, face embeddings and classifier scores are not retained. Keep request-body logging disabled.

## Docker and Render

The Docker build packs InsightFace `buffalo_sc` and the [Open Model Zoo anti-spoof-mn3 model](https://github.com/openvinotoolkit/open_model_zoo/tree/master/models/public/anti-spoof-mn3). The anti-spoof weights are 12.3 MB and are checksum-pinned. All inference uses ONNX Runtime on CPU, with one thread per session, one Uvicorn worker and one active verification request.

```powershell
Copy-Item .env.example .env
docker build -t vulbank-face-verification .
docker run --rm -p 127.0.0.1:8000:8000 --memory 512m --memory-swap 512m --cpus 0.1 --env-file .env vulbank-face-verification
```

Set a unique API key and tune the thresholds in `.env` before running the container. On Render set `PORT=8000` and `FACE_MODEL_NAME=buffalo_sc`, and use `/health` as the health check. Configure `FACE_VERIFICATION_URL` in Express with the service base URL and `FACE_SERVICE_API_KEY` with the same secret as `FACE_API_KEY`. Use HTTPS across hosts.

The Express request waits up to 55 seconds. Render Free spin-up can exceed that limit. A timed-out attempt counts toward the session budget and the user can request a fresh challenge.

With the same Docker base and Python dependencies, the local image size reported by Docker increased from 2.084 GB to 2.108 GB. At 0.1 CPU and 512 MiB RAM with swap disabled, three requests with 43 frames of a static sample were rejected in 15–19 seconds each. Peak process RSS was 262 MiB and the container reported zero OOM events. A local container restart took about 30 seconds to answer `/health`. These measurements cover static-evidence rejection under the local resource limit.

## Local development and validation

For Python 3.11 outside Docker, install `requirements-dev.txt`, download the ONNX model to `models/anti-spoof-mn3.onnx` or set `FACE_SPOOF_MODEL_PATH` to its local path, and start `python -m uvicorn app.main:app --host 127.0.0.1 --port 8000`. The model URL and SHA-256 are in the Dockerfile. InsightFace uses its local model cache and may download the selected model if it has not been provisioned.

```powershell
python -m pytest -q
```

The tests use simulated motion, identities and classifier decisions. Validate the matching, continuity and spoof thresholds on consented captures from target phones, under different lighting conditions and with printed photos, displays and replayed video before production use. Standard RGB camera evidence and this classifier offer limited protection against sophisticated replay or injected video. Check model and training-data licensing before commercial use.
