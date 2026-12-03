const { randomBytes, createHash } = require("node:crypto");
const ApiError = require("../shared/api-error");
const { requireText } = require("../shared/validation");
const { requireReference } = require("./face-verification");
const createLiveness = require("./liveness-challenge");
const referencePhotoPath = require("./identity-reference");
const passwordPolicy = require("../shared/password-policy");

const FIVE_MINUTES = 300_000;
const token = () => randomBytes(32).toString("hex");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const unavailable = () => new ApiError("not-found", "Không tìm thấy tài khoản khách hàng phù hợp.");
const invalidGrant = () => new ApiError("permission-denied", "Phiên đặt lại mật khẩu đã được dùng hoặc hết hạn. Vui lòng xác minh lại.");

module.exports = function passwordRecovery({ db, auth, face, FieldValue, Timestamp, now = Date.now }) {
  const rows = db.collection("passwordResetGrants");
  const customers = db.collection("passwordResetCustomers");
  const profiles = db.collection("users");
  const quota = require("./verification-quota")(db, now);
  const liveness = createLiveness({ db, Timestamp, now });
  const stamp = () => FieldValue.serverTimestamp();
  function reference(data, field) {
    const value = data[field];
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw invalidGrant();
    return rows.doc(digest(value));
  }
  function eligible(profile, row) {
    return profile.get("role") === "customer" && profile.get("disabled") !== true
      && profile.get("email") === row.email && referencePhotoPath(profile) === row.path;
  }
  function active(row, state) {
    if (!row || row.state !== state || row.expiresAt.toMillis() <= now()) throw invalidGrant();
  }
  return {
    async begin(request) {
      const email = requireText(request.data.email, "email", 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError("invalid-argument", "Nhập email đã đăng ký.");
      await quota(`recovery-ip:${request.rawRequest?.ip || "unknown"}`, 100);
      await quota(`recovery-email:${email}`, 5, 10_000);
      let user;
      try { user = await auth.getUserByEmail(email); }
      catch (error) { if (error.code === "auth/user-not-found") throw unavailable(); throw error; }
      if (user.disabled) throw unavailable();
      const profile = await profiles.doc(user.uid).get();
      if (profile.get("role") !== "customer" || profile.get("disabled") === true || profile.get("email") !== email) throw unavailable();
      const path = requireReference(profile);
      const recoveryId = token();
      await reference({ recoveryId }, "recoveryId").set({ uid: user.uid, email, path, state: "awaiting_face",
        attempts: 0, expiresAt: Timestamp.fromMillis(now() + FIVE_MINUTES), createdAt: stamp() });
      return { recoveryId, expiresInSeconds: FIVE_MINUTES / 1000 };
    },
    async beginLiveness(request) {
      const challenge = reference(request.data, "recoveryId");
      return db.runTransaction(async (tx) => {
        const row = (await tx.get(challenge)).data();
        active(row, "awaiting_face");
        if (!eligible(await tx.get(profiles.doc(row.uid)), row)) throw invalidGrant();
        return liveness.issue(tx, challenge, row, { expiresAt: row.expiresAt.toMillis(), counter: "attempts" });
      });
    },
    async verify(request) {
      const challenge = reference(request.data, "recoveryId");
      const proof = createLiveness.capture(request.data);
      const pending = await db.runTransaction(async (tx) => {
        const row = (await tx.get(challenge)).data();
        active(row, "awaiting_face");
        if (!eligible(await tx.get(profiles.doc(row.uid)), row)) throw invalidGrant();
        return { ...await liveness.claim(tx, challenge, row, proof, { expiresAt: row.expiresAt.toMillis() }), path: row.path };
      });
      if (pending.repeated) throw createLiveness.rejected();
      try {
        await face.verifyRegistered(pending.path, { actions: pending.actions, samples: proof.samples });
        const resetToken = token(), grant = reference({ resetToken }, "resetToken");
        await db.runTransaction(async (tx) => {
          const row = (await tx.get(challenge)).data();
          active(row, "awaiting_face");
          liveness.requireCurrent(row, proof);
          const customer = customers.doc(row.uid);
          const [profile, current] = await Promise.all([tx.get(profiles.doc(row.uid)), tx.get(customer)]);
          if (!eligible(profile, row)) throw invalidGrant();
          if (current.get("processingUntil") > now()) throw new ApiError("unavailable", "Đang cập nhật mật khẩu. Vui lòng chờ.");
          liveness.requireCurrent(row, proof);
          tx.update(challenge, { state: "used", faceAttempt: null, usedAt: stamp() });
          tx.create(grant, { uid: row.uid, email: row.email, path: row.path, state: "granted",
            expiresAt: Timestamp.fromMillis(now() + FIVE_MINUTES), createdAt: stamp() });
          tx.set(customer, { grantId: grant.id });
        });
        return { resetToken, expiresInSeconds: FIVE_MINUTES / 1000 };
      } finally {
        await liveness.release(challenge, proof);
      }
    },
    async complete(request) {
      const grant = reference(request.data, "resetToken");
      const password = passwordPolicy(request.data.password);
      const uid = await db.runTransaction(async (tx) => {
        const row = (await tx.get(grant)).data();
        active(row, "granted");
        const profileRef = profiles.doc(row.uid), customer = customers.doc(row.uid);
        const deviceRef = db.collection("biometricLoginDevices").doc(row.uid);
        const [profile, current, device] = await Promise.all([tx.get(profileRef), tx.get(customer), tx.get(deviceRef)]);
        if (!eligible(profile, row) || current.get("grantId") !== grant.id) throw invalidGrant();
        tx.update(grant, { state: "used", usedAt: stamp() });
        tx.set(customer, { processingUntil: now() + FIVE_MINUTES, grantId: grant.id });
        tx.update(profileRef, { sessionRevokedAtSeconds: Math.floor(now() / 1000) });
        if (device.exists) tx.update(deviceRef, { status: "revoked", revokedAt: stamp() });
        return row.uid;
      });
      try {
        await auth.updateUser(uid, { password });
        await auth.revokeRefreshTokens(uid);
      } finally {
        await customers.doc(uid).update({ processingUntil: 0 }).catch(() => {});
      }
      return { changed: true };
    },
  };
};
