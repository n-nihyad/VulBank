const { createHash, randomBytes, randomInt } = require("node:crypto");
const ApiError = require("../shared/api-error");

const ACTIONS = ["turn_left", "turn_right", "nod_down", "look_up"];
const CAPTURE_MS = 10_800;
const MAX_FRAMES = 46;
const MAX_FRAME_BYTES = 64 * 1024;
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const ATTEMPT_MS = 75_000;
const INFERENCE_MS = 65_000;
const DIGEST_TTL_MS = 86_400_000;
const message = "Không thể xác minh khuôn mặt. Vui lòng thử lại.";
const rejected = () => new ApiError("failed-precondition", message);
const inactive = () => new ApiError("permission-denied", "Lượt xác minh đã dùng hoặc hết hạn. Vui lòng thử lại.");
const digest = (data) => createHash("sha256").update(data).digest("hex");

function capture(data) {
  const { attemptId, frames } = data;
  if (typeof attemptId !== "string" || !/^[a-f0-9]{48}$/.test(attemptId)
      || !Array.isArray(frames) || frames.length < 30 || frames.length > MAX_FRAMES) throw rejected();
  let total = 0, previous = -1;
  const hashes = new Set();
  const samples = frames.map((frame) => {
    const { at, jpeg } = frame || {};
    if (!Number.isInteger(at) || at <= previous || at < 0 || at >= CAPTURE_MS
        || typeof jpeg !== "string" || jpeg.length > Math.ceil(MAX_FRAME_BYTES / 3) * 4
        || jpeg.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(jpeg)) throw rejected();
    const bytes = Buffer.from(jpeg, "base64");
    total += bytes.length;
    if (bytes.length > MAX_FRAME_BYTES || total > MAX_CAPTURE_BYTES
        || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) throw rejected();
    const hash = digest(bytes);
    if (hashes.has(hash)) throw rejected();
    hashes.add(hash);
    previous = at;
    return { at, bytes };
  });
  // Exclude client timestamps and order so relabeling or shuffling the same upload cannot reuse it.
  return { id: digest(attemptId), samples, fingerprint: digest([...hashes].sort().join("")) };
}

module.exports = function livenessChallenge({ db, Timestamp, now = Date.now }) {
  function issue(tx, ref, row, { expiresAt, counter, binding = "", fields = {} }) {
    const time = now(), previous = row.faceAttempt;
    if (expiresAt < time + CAPTURE_MS) throw inactive();
    if (previous?.state === "processing" && previous.until > time) {
      throw new ApiError("unavailable", "Đang xử lý lượt xác minh. Vui lòng chờ.");
    }
    const attempts = row[counter] ?? 0;
    if (attempts >= 3) throw new ApiError("resource-exhausted", "Đã hết 3 lượt xác minh. Vui lòng bắt đầu lại.");
    const attemptId = randomBytes(24).toString("hex");
    let actions;
    do {
      const pool = [...ACTIONS];
      actions = Array.from({ length: 3 }, () => pool.splice(randomInt(pool.length), 1)[0]);
    } while (actions.join() === previous?.actions.join());
    const until = Math.min(expiresAt, time + ATTEMPT_MS);
    tx.set(ref, { ...fields, [counter]: attempts + 1, faceAttempt: { id: digest(attemptId), actions, binding,
      state: "issued", issuedAt: time, until } }, { merge: true });
    return { attemptId, actions, expiresInSeconds: Math.floor((until - time) / 1000) };
  }

  async function claim(tx, ref, row, proof, { expiresAt, binding = "" }) {
    const attempt = row.faceAttempt, time = now();
    if (attempt?.id !== proof.id || attempt.state !== "issued" || attempt.binding !== binding
        || attempt.until <= time || expiresAt <= time || time - attempt.issuedAt < CAPTURE_MS) throw inactive();
    const replayRef = db.collection("livenessCaptures").doc(proof.fingerprint);
    const seen = await tx.get(replayRef);
    const repeated = seen.exists && seen.get("expiresAt").toMillis() > time;
    if (!repeated) tx.set(replayRef, { expiresAt: Timestamp.fromMillis(time + DIGEST_TTL_MS) });
    // A repeated submission consumes its challenge too. Commit this before reporting failure.
    tx.update(ref, { faceAttempt: { ...attempt, state: repeated ? "finished" : "processing",
      until: Math.min(expiresAt, time + INFERENCE_MS) } });
    return { actions: attempt.actions, repeated };
  }

  function requireCurrent(row, proof, binding = "") {
    const attempt = row?.faceAttempt;
    if (attempt?.id !== proof.id || attempt.binding !== binding || attempt.state !== "processing"
        || attempt.until <= now()) throw inactive();
  }

  async function release(ref, proof) {
    await db.runTransaction(async (tx) => {
      const attempt = (await tx.get(ref)).get("faceAttempt");
      if (attempt?.id === proof.id && attempt.state === "processing") {
        tx.update(ref, { faceAttempt: { ...attempt, state: "finished" } });
      }
    }).catch(() => {});
  }

  return { issue, claim, requireCurrent, release };
};

module.exports.capture = capture;
module.exports.rejected = rejected;
