const { createHash } = require("node:crypto");
const ApiError = require("../shared/api-error");

module.exports = function verificationQuota(db, now) {
  return async function check(key, maximum, delay = 0) {
    const ref = db.collection("faceVerificationQuota").doc(createHash("sha256").update(key).digest("hex"));
    await db.runTransaction(async (tx) => {
      const row = await tx.get(ref), time = now();
      const same = row.exists && time - row.get("windowStartedAtMs") < 3600_000;
      if (same && (row.get("count") >= maximum || time - row.get("lastRequestedAtMs") < delay)) {
        throw new ApiError("resource-exhausted", "Vui lòng chờ trước khi thử xác minh lại.");
      }
      tx.set(ref, { windowStartedAtMs: same ? row.get("windowStartedAtMs") : time,
        lastRequestedAtMs: time, count: same ? row.get("count") + 1 : 1 });
    });
  };
};
