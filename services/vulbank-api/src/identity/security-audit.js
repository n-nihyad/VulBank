const crypto = require("node:crypto");
const { requireAuth } = require("../shared/validation");
const ApiError = require("../shared/api-error");
module.exports = function securityAudit({ db, FieldValue, now = Date.now }) {
  return {
    async recordSignIn(request) {
      const uid = requireAuth(request), time = request.auth.auth_time;
      if (!Number.isSafeInteger(time) || time * 1000 > now() + 60000 || now() - time * 1000 > 300000) throw new ApiError("unauthenticated", "Sign in again to continue.");
      const id = crypto.createHash("sha256").update(`${uid}:${time}`).digest("hex");
      return db.runTransaction(async (tx) => {
        const ref = db.collection("securityAudits").doc(id), old = await tx.get(ref);
        if (!old.exists) tx.create(ref, { uid, action: "signed_in", provider: request.auth.firebase?.sign_in_provider === "password" ? "password" : "device",
          authenticatedAtSeconds: time, createdAt: FieldValue.serverTimestamp() });
        return { recorded: true };
      });
    },
  };
};
