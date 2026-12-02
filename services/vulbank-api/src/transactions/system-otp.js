const crypto = require("node:crypto");
const { promisify } = require("node:util");
const ApiError = require("../shared/api-error");
const { requireAuth, requireRole, requireRecentPassword } = require("../shared/validation");

const scrypt = promisify(crypto.scrypt);
const SIX_DIGITS = /^\d{6}$/;
const equal = (actual, expected) => typeof expected === "string" && actual.length === expected.length
  && crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

module.exports = function systemOtp({ db, FieldValue, secret, now = Date.now }) {
  const ref = (uid) => db.collection("transactionPins").doc(uid);
  function protectedValue(purpose, ...values) {
    if (typeof secret !== "string" || secret.length < 32) {
      throw new ApiError("failed-precondition", "Transaction authorization is not configured.");
    }
    return crypto.createHmac("sha256", secret).update(JSON.stringify([purpose, ...values])).digest("hex");
  }
  async function pinHash(uid, pin, salt) {
    return (await scrypt(protectedValue("pin", uid, pin), salt, 32)).toString("hex");
  }
  function validatePin(pin) {
    if (typeof pin !== "string" || !SIX_DIGITS.test(pin)) throw new ApiError("invalid-argument", "Nhập PIN giao dịch gồm 6 chữ số.");
  }
  return {
    actions: {
      async setTransactionPin(request) {
        const uid = requireAuth(request), pin = request.data?.pin;
        await requireRole(db, uid, "customer");
        requireRecentPassword(request, now());
        validatePin(pin);
        const salt = crypto.randomBytes(16).toString("hex");
        await ref(uid).set({ salt, hash: await pinHash(uid, pin, salt), failures: 0, lockedUntil: 0,
          updatedAt: FieldValue.serverTimestamp() });
        return { configured: true };
      },
    },
    async checkPin(tx, uid, pin) {
      validatePin(pin);
      const row = await tx.get(ref(uid));
      if (!row.exists) throw new ApiError("failed-precondition", "Hãy thiết lập PIN giao dịch trong Hồ sơ.");
      const time = now();
      if (row.get("lockedUntil") > time) throw new ApiError("resource-exhausted", "PIN tạm khóa. Vui lòng thử lại sau 15 phút.");
      const correct = equal(await pinHash(uid, pin, row.get("salt")), row.get("hash"));
      const failures = correct ? 0 : (row.get("lockedUntil") ? 0 : row.get("failures")) + 1;
      // Defer writes until the caller has finished reading the transaction quota.
      return { correct, apply: () => tx.update(ref(uid), { failures, lockedUntil: failures >= 5 ? time + 900_000 : 0 }) };
    },
    issue(uid, challengeId, operation) {
      const code = String(crypto.randomInt(1_000_000)).padStart(6, "0");
      return { code, hash: protectedValue("otp", uid, challengeId, canonical(operation), code) };
    },
    matches(uid, challengeId, operation, code, hash) {
      return typeof code === "string" && SIX_DIGITS.test(code)
        && equal(protectedValue("otp", uid, challengeId, canonical(operation), code), hash);
    },
  };
};
