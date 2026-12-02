const { randomUUID } = require("node:crypto");
const ApiError = require("../shared/api-error");
const { requireAuth, requireRole } = require("../shared/validation");
const { normalizeVietnamesePhoneNumber } = require("../shared/phone-number");
const referencePhotoPath = require("../identity/identity-reference");
const { decodeImage, requireReference } = require("../identity/face-verification");

module.exports = function changePhone({ db, auth, face, FieldValue, now = Date.now }) {
  const phones = require("./phone-registry")({ db });
  const quota = require("../identity/verification-quota")(db, now);
  const retry = () => new ApiError("unavailable", "Đồng bộ số điện thoại đang chờ. Vui lòng xác minh lại với cùng số mới.");
  return async (request) => {
    const uid = requireAuth(request);
    const profile = await requireRole(db, uid, "customer"), path = requireReference(profile);
    const target = normalizeVietnamesePhoneNumber(request.data.phone);
    if (!target || target === profile.phone) throw new ApiError("invalid-argument", "Nhập số điện thoại Việt Nam mới.");
    const candidate = decodeImage(request.data.faceImage);
    await quota(`change-phone:${uid}`, 8, 2_000);
    await face.verifyRegistered(path, candidate);
    const lease = randomUUID(), profileRef = db.collection("users").doc(uid);
    const changeRef = db.collection("customerPhoneChanges").doc(uid);
    const operationId = await db.runTransaction(async (tx) => {
      const [user, pending] = await Promise.all([tx.get(profileRef), tx.get(changeRef)]);
      if (user.get("role") !== "customer" || user.get("disabled") === true
        || user.get("phone") !== profile.phone || referencePhotoPath(user) !== path) {
        throw new ApiError("failed-precondition", "Hồ sơ đã thay đổi. Vui lòng thử lại.");
      }
      if (pending.exists && (pending.get("target") !== target || pending.get("leaseUntil") > now())) throw retry();
      const id = pending.get("operationId") || lease;
      await phones.claim(tx, uid, target, null, { operationId: id, lookupOnly: true });
      tx.set(phones.reservationRef(target), { uid, operationId: id });
      tx.set(changeRef, { operationId: id, target, lease, leaseUntil: now() + 120_000 });
      return id;
    });
    async function release(conflict) {
      await db.runTransaction(async (tx) => {
        if ((await tx.get(changeRef)).get("lease") !== lease) return;
        if (conflict) {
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
    try {
      await db.runTransaction(async (tx) => {
        const [pending, user] = await Promise.all([tx.get(changeRef), tx.get(profileRef)]);
        if (pending.get("lease") !== lease) throw retry();
        const move = await phones.move(tx, uid, user.get("phone"), target, operationId);
        move();
        tx.update(profileRef, { phone: target, updatedAt: FieldValue.serverTimestamp() });
        tx.create(db.collection("securityAudits").doc(), { uid, action: "phone_changed", createdAt: FieldValue.serverTimestamp() });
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
  };
};
