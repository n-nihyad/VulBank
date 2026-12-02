const crypto = require("node:crypto");
const ApiError = require("./api-error");
const { requireAuth, requireText } = require("./validation");

module.exports = function notifications({ db, FieldValue }) {
  const document = (uid, eventId) => db.collection("notifications").doc(
    crypto.createHash("sha256").update(`${uid}:${eventId}`).digest("hex"));
  function write(tx, uid, eventId, kind, details = {}) {
    tx.create(document(uid, eventId), { uid, kind, ...details, read: false, createdAt: FieldValue.serverTimestamp() });
  }
  return {
    write,
    actions: {
      async getNotifications(request) {
        const uid = requireAuth(request);
        const rows = await db.collection("notifications").where("uid", "==", uid)
          .orderBy("createdAt", "desc").limit(50).get();
        return { items: rows.docs.map((doc) => ({ notificationId: doc.id, ...doc.data(), createdAtMillis: doc.get("createdAt")?.toMillis() || 0 })) };
      },
      async markNotificationRead(request) {
        const uid = requireAuth(request);
        const id = requireText(request.data.notificationId, "notification ID", 64);
        if (!/^[a-f0-9]{64}$/.test(id)) throw new ApiError("invalid-argument", "Invalid notification.");
        const ref = db.collection("notifications").doc(id);
        await db.runTransaction(async (tx) => {
          const item = await tx.get(ref);
          if (!item.exists || item.get("uid") !== uid) throw new ApiError("permission-denied", "Notification unavailable.");
          tx.update(ref, { read: true });
        });
        return { notificationId: id, read: true };
      },
    },
  };
};
