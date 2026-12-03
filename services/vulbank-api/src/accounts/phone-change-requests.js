const { randomUUID } = require("node:crypto");
const ApiError = require("../shared/api-error");
const { requireAuth, requireRole, requireText, requireRecentPassword } = require("../shared/validation");
const { decodeImage, requireReference } = require("../identity/face-verification");
const referencePhotoPath = require("../identity/identity-reference");
const { normalizeVietnamesePhoneNumber } = require("../shared/phone-number");

const OPEN = ["pending", "updating"];
const stale = () => new ApiError("failed-precondition", "Yêu cầu hoặc hồ sơ đã thay đổi. Vui lòng tải lại.");

module.exports = function phoneChangeRequests({ db, storage, FieldValue, phoneChange, notifications, now = Date.now }) {
  const rows = db.collection("phoneChangeRequests");
  const users = db.collection("users");
  const quota = require("../identity/verification-quota")(db, now);
  const phones = require("./phone-registry")({ db });
  const stamp = () => FieldValue.serverTimestamp();

  function present(row) {
    const data = row.data();
    return data ? { requestId: data.requestId, customerUid: row.id, customerName: data.customerName,
      newPhone: data.target, reason: data.reason, status: data.status, rejectionReason: data.rejectionReason || null,
      hasDocument: Boolean(data.documentPath), createdAtMillis: data.createdAt?.toMillis() || 0 } : null;
  }

  function audit(tx, uid, requestId, actorUid, action, reason) {
    tx.create(db.collection("securityAudits").doc(), { uid, requestId, actorUid, action, createdAt: stamp(),
      ...(reason ? { reason } : {}) });
  }

  async function officer(request, decision = false) {
    const uid = requireAuth(request);
    await requireRole(db, uid, "officer");
    if (decision) requireRecentPassword(request, now());
    return uid;
  }

  async function ensureOfficer(tx, uid) {
    const user = await tx.get(users.doc(uid));
    if (user.get("role") !== "officer" || user.get("disabled") === true)
      throw new ApiError("permission-denied", "Officer access is required.");
  }

  function reviewRef(data) {
    const uid = requireText(data.customerUid, "customer ID", 128);
    if (!/^[\w-]+$/.test(uid)) throw stale();
    return rows.doc(uid);
  }

  function checkRequest(row, data, statuses = OPEN) {
    if (row.get("requestId") !== data.requestId || !statuses.includes(row.get("status"))) throw stale();
    return row.data();
  }

  return {
    async getMyPhoneChangeRequest(request) {
      const uid = requireAuth(request);
      await requireRole(db, uid, "customer");
      return { request: present(await rows.doc(uid).get()) };
    },
    async submitPhoneChangeRequest(request) {
      const uid = requireAuth(request);
      const profile = await requireRole(db, uid, "customer");
      const path = requireReference(profile);
      const { phone, documentImage } = request.data;
      const target = normalizeVietnamesePhoneNumber(phone);
      if (!target || target === normalizeVietnamesePhoneNumber(profile.phone))
        throw new ApiError("invalid-argument", "Nhập số điện thoại Việt Nam mới.");
      const reason = requireText(request.data.reason, "reason", 500);
      const ref = rows.doc(uid);
      if (OPEN.includes((await ref.get()).get("status")))
        throw new ApiError("already-exists", "Bạn đã có yêu cầu đổi số đang được xử lý.");
      await quota(`phone-change-request:${uid}`, 5, 2_000);
      const requestId = randomUUID();
      const image = documentImage == null ? null : decodeImage(documentImage);
      const documentPath = image ? `phone-change-requests/${requestId}.${image.type === "image/png" ? "png" : "jpg"}` : null;
      if (image) await storage.saveImage(documentPath, image);
      try {
        await db.runTransaction(async (tx) => {
          const [current, user, pending] = await Promise.all([
            tx.get(ref), tx.get(users.doc(uid)), tx.get(db.collection("customerPhoneChanges").doc(uid)),
          ]);
          if (OPEN.includes(current.get("status")) || pending.exists)
            throw new ApiError("already-exists", "Bạn đã có yêu cầu đổi số đang được xử lý.");
          if (user.get("role") !== "customer" || user.get("disabled") === true
            || user.get("phone") !== profile.phone || referencePhotoPath(user) !== path) throw stale();
          await phones.claim(tx, uid, target, null, { lookupOnly: true });
          tx.set(ref, { requestId, customerName: profile.fullName || "", previousPhone: profile.phone || "",
            target, reason, documentPath, referencePath: path, status: "pending", createdAt: stamp() });
          audit(tx, uid, requestId, uid, "phone_change_requested");
        });
      } catch (error) {
        const current = await ref.get().catch(() => null);
        if (current?.get("requestId") === requestId) return { requestId, status: "pending" };
        if (documentPath && current) await storage.removeImage(documentPath).catch(() => {});
        throw error;
      }
      return { requestId, status: "pending" };
    },
    async getPhoneChangeRequests(request) {
      await officer(request);
      const results = await rows.where("status", "in", OPEN).limit(50).get();
      return { items: results.docs.map(present).sort((a, b) => a.createdAtMillis - b.createdAtMillis) };
    },
    async getPhoneChangeEvidence(request) {
      await officer(request);
      const ref = reviewRef(request.data);
      const row = checkRequest(await ref.get(), request.data);
      const profile = await users.doc(ref.id).get();
      if (referencePhotoPath(profile) !== row.referencePath) throw stale();
      const [reference, document] = await Promise.all([
        storage.createRead(row.referencePath), row.documentPath ? storage.createRead(row.documentPath) : null,
      ]);
      return { referenceUrl: reference.imageUrl, documentUrl: document?.imageUrl || null };
    },
    async rejectPhoneChangeRequest(request) {
      const actor = await officer(request, true);
      const ref = reviewRef(request.data);
      const reason = requireText(request.data.reason, "rejection reason", 500);
      return db.runTransaction(async (tx) => {
        await ensureOfficer(tx, actor);
        const row = checkRequest(await tx.get(ref), request.data, ["pending"]);
        tx.update(ref, { status: "rejected", rejectionReason: reason, reviewerUid: actor, resolvedAt: stamp() });
        audit(tx, ref.id, row.requestId, actor, "phone_change_rejected", reason);
        notifications.write(tx, ref.id, row.requestId, "phone_change_rejected", { reason });
        return { status: "rejected" };
      });
    },
    async approvePhoneChangeRequest(request) {
      const actor = await officer(request, true);
      const ref = reviewRef(request.data);
      const snapshot = await ref.get();
      if (snapshot.get("requestId") === request.data.requestId && snapshot.get("status") === "approved")
        return { status: "approved", phone: snapshot.get("target") };
      const row = checkRequest(snapshot, request.data);
      if (row.status === "pending" && request.data.identityCheckedAtBranch !== true)
        throw new ApiError("failed-precondition", "Nhân viên phải kiểm tra danh tính khách và CCCD gốc tại quầy.");
      const { requestId } = row;
      const result = await phoneChange.synchronize({ uid: ref.id, target: row.target, previousPhone: row.previousPhone,
        path: row.referencePath, reviewId: requestId,
        prepare: async (tx, review) => {
          await ensureOfficer(tx, actor);
          const current = checkRequest(review, request.data);
          if (current.status === "updating") return () => {};
          if (request.data.identityCheckedAtBranch !== true) throw stale();
          return () => {
            tx.update(ref, { status: "updating", reviewerUid: actor, reviewedAt: stamp() });
            audit(tx, ref.id, requestId, actor, "phone_change_approved_pending_sync");
          };
        },
        finish: async (tx, review) => {
          checkRequest(review, request.data, ["updating"]);
          return () => {
            tx.update(ref, { status: "approved", resolvedAt: stamp() });
            audit(tx, ref.id, requestId, actor, "phone_change_applied");
            notifications.write(tx, ref.id, requestId, "phone_change_approved");
          };
        },
        onConflict: (tx, review) => {
          if (review.get("requestId") !== requestId || review.get("status") !== "updating") return;
          tx.update(ref, { status: "pending", reviewerUid: null, reviewedAt: null });
          audit(tx, ref.id, requestId, actor, "phone_change_sync_conflict");
        },
      });
      return { status: "approved", phone: result.phone };
    },
  };
};
