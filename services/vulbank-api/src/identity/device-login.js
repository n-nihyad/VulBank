const crypto = require("node:crypto");
const ApiError = require("../shared/api-error");
const key = require("./device-key");
const { requireAuth, requireRecentPassword, requireText } = require("../shared/validation");

/** Login proofs use a separate purpose and single-use nonce; transaction proofs cannot sign in. */
module.exports = function deviceLogin({ db, Timestamp, FieldValue, auth, now = Date.now }) {
  const unavailable = () => new ApiError("permission-denied", "Device sign-in is unavailable. Sign in with your password and activate this device again.");
  const devices = db.collection("biometricLoginDevices");
  return {
    async register(request) {
      const uid = requireAuth(request);
      requireRecentPassword(request, now());
      const { publicKey, signature } = request.data;
      const deviceId = key.deviceId(publicKey);
      if (!key.verify(publicKey, key.enrollmentPayload(uid, deviceId), signature)) throw unavailable();
      await db.runTransaction(async (tx) => {
        const profile = await tx.get(db.collection("users").doc(uid));
        if (!profile.exists || profile.get("disabled") === true || !["customer", "officer"].includes(profile.get("role"))) throw unavailable();
        tx.set(devices.doc(uid), { uid, deviceId, publicKey, status: "active",
          registrationId: crypto.randomUUID(), activatedAt: FieldValue.serverTimestamp() });
      });
      return { deviceId, active: true };
    },
    async begin(request) {
      const uid = requireText(request.data.uid, "user", 128), deviceId = requireText(request.data.deviceId, "device", 64);
      if (!/^[\w-]{1,128}$/.test(uid) || !/^[a-f0-9]{64}$/.test(deviceId)) throw unavailable();
      const id = crypto.randomUUID(), ref = db.collection("deviceLoginChallenges").doc(id);
      return db.runTransaction(async (tx) => {
        const [device, profile, quota] = await Promise.all([
          tx.get(devices.doc(uid)), tx.get(db.collection("users").doc(uid)), tx.get(db.collection("deviceLoginQuota").doc(uid)),
        ]);
        if (!device.exists || device.get("status") !== "active" || device.get("deviceId") !== deviceId
          || !profile.exists || profile.get("disabled") === true || !["customer", "officer"].includes(profile.get("role"))) throw unavailable();
        const sameWindow = quota.exists && now() - quota.get("windowStartedAtMs") < 3600_000;
        if (quota.exists && now() - quota.get("lastRequestedAtMs") < 3000 || sameWindow && quota.get("count") >= 30) {
          throw new ApiError("resource-exhausted", "Wait before trying device sign-in again.");
        }
        const expiresAt = Timestamp.fromMillis(now() + 120000);
        const payload = JSON.stringify({ purpose: "VULBANK-DEVICE-LOGIN-v1", uid, deviceId, challengeId: id,
          nonce: crypto.randomBytes(32).toString("base64"), expiresAtMillis: expiresAt.toMillis() });
        tx.create(ref, { uid, deviceId, registrationId: device.get("registrationId"), payload, expiresAt, state: "pending", attempts: 0 });
        tx.set(db.collection("deviceLoginQuota").doc(uid), { lastRequestedAtMs: now(),
          windowStartedAtMs: sameWindow ? quota.get("windowStartedAtMs") : now(), count: sameWindow ? quota.get("count") + 1 : 1 });
        return { challengeId: id, payload, expiresInSeconds: 120 };
      });
    },
    async complete(request) {
      const id = requireText(request.data.challengeId, "login challenge", 36);
      if (!/^[a-f0-9-]{36}$/.test(id)) throw unavailable();
      const ref = db.collection("deviceLoginChallenges").doc(id);
      const outcome = await db.runTransaction(async (tx) => {
        const challenge = await tx.get(ref);
        if (!challenge.exists || challenge.get("state") !== "pending" || challenge.get("expiresAt").toMillis() <= now()) throw unavailable();
        const uid = challenge.get("uid");
        const [device, profile] = await Promise.all([tx.get(devices.doc(uid)), tx.get(db.collection("users").doc(uid))]);
        if (!device.exists || device.get("status") !== "active" || device.get("registrationId") !== challenge.get("registrationId")
          || !profile.exists || profile.get("disabled") === true || !["customer", "officer"].includes(profile.get("role"))) throw unavailable();
        if (!key.verify(device.get("publicKey"), challenge.get("payload"), request.data.signature)) {
          const attempts = challenge.get("attempts") + 1;
          tx.update(ref, { attempts, state: attempts >= 5 ? "locked" : "pending" });
          return { failed: true };
        }
        tx.update(ref, { state: "used", usedAt: FieldValue.serverTimestamp() });
        return { uid };
      });
      if (outcome.failed) throw unavailable();
      const user = await auth.getUser(outcome.uid);
      if (!user || user.disabled) throw unavailable();
      return { customToken: await auth.createCustomToken(outcome.uid) };
    },
  };
};
