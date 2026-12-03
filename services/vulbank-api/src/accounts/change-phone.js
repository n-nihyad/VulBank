const { randomUUID } = require("node:crypto");
const ApiError = require("../shared/api-error");
const { requireAuth, requireRole } = require("../shared/validation");
const { normalizeVietnamesePhoneNumber } = require("../shared/phone-number");
const referencePhotoPath = require("../identity/identity-reference");
const { requireReference } = require("../identity/face-verification");
const createLiveness = require("../identity/liveness-challenge");

module.exports = function changePhone({ db, auth, face, FieldValue, Timestamp, now = Date.now }) {
  const phones = require("./phone-registry")({ db });
  const quota = require("../identity/verification-quota")(db, now);
  const liveness = createLiveness({ db, Timestamp, now });
  const retry = () => new ApiError("unavailable", "Đồng bộ số điện thoại đang chờ. Vui lòng xác minh lại với cùng số mới.");
  async function prepare(request) {
    const uid = requireAuth(request);
    const profile = await requireRole(db, uid, "customer"), path = requireReference(profile);
    const target = normalizeVietnamesePhoneNumber(request.data.phone);
    if (!target || target === profile.phone) throw new ApiError("invalid-argument", "Nhập số điện thoại Việt Nam mới.");
    const review = await db.collection("phoneChangeRequests").doc(uid).get();
    if (["pending", "updating"].includes(review.get("status"))) {
      throw new ApiError("failed-precondition", "Yêu cầu đổi số đang được ngân hàng xử lý.");
    }
    const binding = JSON.stringify([profile.phone, target, path]);
    const challenge = db.collection("phoneLivenessSessions").doc(uid);
    return { uid, profile, path, target, binding, challenge };
  }

  async function begin(request) {
    const { uid, binding, challenge } = await prepare(request);
    await quota(`change-phone:${uid}`, 8, 2_000);
    return db.runTransaction(async (tx) => {
      const row = (await tx.get(challenge)).data();
      const active = row && row.expiresAt.toMillis() > now();
      const expiresAt = active ? row.expiresAt.toMillis() : now() + 300_000;
      return liveness.issue(tx, challenge, active ? row : {}, { expiresAt, counter: "attempts", binding,
        fields: active ? {} : { expiresAt: Timestamp.fromMillis(expiresAt) } });
    });
  }

  async function change(request) {
    const { uid, profile, path, target, binding, challenge } = await prepare(request);
    const proof = createLiveness.capture(request.data);
    const attempt = await db.runTransaction(async (tx) => {
      const row = (await tx.get(challenge)).data();
      if (!row) throw createLiveness.rejected();
      return liveness.claim(tx, challenge, row, proof, { expiresAt: row.expiresAt.toMillis(), binding });
    });
    if (attempt.repeated) throw createLiveness.rejected();
    try {
      await face.verifyRegistered(path, { actions: attempt.actions, samples: proof.samples });
      return await synchronize({ uid, target, previousPhone: profile.phone, path, prepare: async (tx) => {
        const session = await tx.get(challenge);
        liveness.requireCurrent(session.data(), proof, binding);
        return () => tx.update(challenge, { faceAttempt: null });
      } });
    } finally {
      await liveness.release(challenge, proof);
    }
  }

  async function synchronize({ uid, target, previousPhone, path, reviewId = null, prepare, finish, onConflict }) {
    const lease = randomUUID(), profileRef = db.collection("users").doc(uid);
    const changeRef = db.collection("customerPhoneChanges").doc(uid);
    const reviewRef = db.collection("phoneChangeRequests").doc(uid);
    const operationId = await db.runTransaction(async (tx) => {
      const [user, pending, review] = await Promise.all([tx.get(profileRef), tx.get(changeRef), tx.get(reviewRef)]);
      if (!reviewId && ["pending", "updating"].includes(review.get("status"))) {
        throw new ApiError("failed-precondition", "Yêu cầu đổi số đang được ngân hàng xử lý.");
      }
      if (user.get("role") !== "customer" || user.get("disabled") === true
        || (user.get("phone") || "") !== (previousPhone || "") || referencePhotoPath(user) !== path) {
        throw new ApiError("failed-precondition", "Hồ sơ đã thay đổi. Vui lòng thử lại.");
      }
      if (pending.exists && (pending.get("target") !== target || (pending.get("reviewId") || null) !== reviewId
        || pending.get("leaseUntil") > now())) throw retry();
      const id = pending.get("operationId") || lease;
      await phones.claim(tx, uid, target, null, { operationId: id, lookupOnly: true });
      const apply = await prepare(tx, review);
      apply();
      tx.set(phones.reservationRef(target), { uid, operationId: id });
      tx.set(changeRef, { operationId: id, target, lease, reviewId, leaseUntil: now() + 120_000 });
      return id;
    });
    async function release(conflict) {
      await db.runTransaction(async (tx) => {
        if ((await tx.get(changeRef)).get("lease") !== lease) return;
        if (conflict) {
          if (onConflict) await onConflict(tx, await tx.get(reviewRef));
          tx.delete(phones.reservationRef(target));
          tx.delete(changeRef);
        } else {
          tx.update(changeRef, { leaseUntil: 0 });
        }
      }).catch(() => {});
    }
    try {
      const user = await auth.getUser(uid);
      if (user.phoneNumber !== target) await auth.updateUser(uid, { phoneNumber: target });
    } catch (error) {
      const conflict = ["auth/phone-number-already-exists", "auth/user-not-found"].includes(error.code);
      await release(conflict);
      if (error.code === "auth/phone-number-already-exists") throw new ApiError("already-exists", "Số điện thoại đã được sử dụng.");
      if (error.code === "auth/user-not-found") throw new ApiError("not-found", "Không tìm thấy tài khoản.");
      throw retry();
    }
    if (reviewId) {
      try { await auth.revokeRefreshTokens(uid); }
      catch { await release(false); throw retry(); }
    }
    try {
      await db.runTransaction(async (tx) => {
        const [pending, user] = await Promise.all([tx.get(changeRef), tx.get(profileRef)]);
        if (pending.get("lease") !== lease) throw retry();
        const move = await phones.move(tx, uid, user.get("phone"), target, operationId);
        const apply = finish ? await finish(tx, await tx.get(reviewRef)) : null;
        move();
        tx.update(profileRef, { phone: target, updatedAt: FieldValue.serverTimestamp(),
          ...(reviewId ? { sessionRevokedAtSeconds: Math.floor(now() / 1000) } : {}) });
        if (apply) apply();
        else tx.create(db.collection("securityAudits").doc(), { uid, action: "phone_changed", createdAt: FieldValue.serverTimestamp() });
        tx.delete(phones.reservationRef(target));
        tx.delete(changeRef);
      });
    } catch (error) {
      const current = await profileRef.get().catch(() => null);
      if (current?.get("phone") !== target) {
        console.error("Phone synchronization finalization failed", { code: error.code, uid });
        await release(false);
        throw retry();
      }
    }
    return { phone: target };
  }
  return { begin, change, synchronize };
};
