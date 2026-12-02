const crypto = require("node:crypto");
const ApiError = require("../shared/api-error");

function publicKey(encoded) {
  try {
    if (typeof encoded !== "string" || encoded.length > 256) throw new Error();
    const key = crypto.createPublicKey({ key: Buffer.from(encoded, "base64"), type: "spki", format: "der" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails.namedCurve !== "prime256v1") throw new Error();
    return key;
  } catch { throw new ApiError("invalid-argument", "Invalid biometric login key."); }
}

function deviceId(encoded) {
  return crypto.createHash("sha256").update(publicKey(encoded).export({ type: "spki", format: "der" })).digest("hex");
}

function verify(encoded, payload, signature) {
  if (typeof signature !== "string" || !/^[A-Za-z0-9+/]{80,108}={0,2}$/.test(signature)) return false;
  const bytes = Buffer.from(signature, "base64");
  try {
    return bytes.length >= 64 && bytes.length <= 80 && crypto.verify("sha256", Buffer.from(payload), publicKey(encoded), bytes);
  } catch { return false; }
}

const enrollmentPayload = (uid, id) => `VULBANK-BIOMETRIC-LOGIN-ENROLL-v1\n${uid}\n${id}`;
module.exports = { deviceId, verify, enrollmentPayload };
