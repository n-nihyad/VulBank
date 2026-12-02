const crypto = require("node:crypto");
const ApiError = require("../shared/api-error");
const { requireAuth, requireRole, requireText } = require("../shared/validation");

module.exports = function avatarActions({ db, FieldValue, Timestamp, storage, now = Date.now }) {
  async function owner(request) { const uid = requireAuth(request); await requireRole(db, uid, "customer"); return uid; }
  return {
    async createAvatarUpload(request) {
      const uid = await owner(request), submissionId = crypto.randomUUID(), photoPath = `avatars/${uid}/${submissionId}/image.jpg`;
      await db.runTransaction(async (tx) => {
        const ref = db.collection("avatarUploadQuota").doc(uid), previous = await tx.get(ref), time = now();
        const same = previous.exists && time - previous.get("windowStartedAtMs") < 3600000;
        if (previous.exists && time - previous.get("lastRequestedAtMs") < 30000 || same && previous.get("count") >= 10) {
          throw new ApiError("resource-exhausted", "Wait before uploading another avatar.");
        }
        tx.set(ref, { lastRequestedAtMs: time, windowStartedAtMs: same ? previous.get("windowStartedAtMs") : time,
          count: same ? previous.get("count") + 1 : 1 });
        tx.create(db.collection("avatarUploads").doc(submissionId), { uid, photoPath, state: "issued",
          expiresAt: Timestamp.fromMillis(time + 7200000), createdAt: FieldValue.serverTimestamp() });
      });
      return { submissionId, ...await storage.createUpload(photoPath) };
    },
    async completeAvatarUpload(request) {
      const uid = await owner(request), id = requireText(request.data.submissionId, "avatar upload", 36);
      if (!/^[a-f0-9-]{36}$/.test(id)) throw new ApiError("invalid-argument", "Invalid avatar upload.");
      const ref = db.collection("avatarUploads").doc(id), initial = await ref.get();
      if (!initial.exists || initial.get("uid") !== uid || initial.get("expiresAt").toMillis() <= now()) throw new ApiError("permission-denied", "Avatar upload authorization expired.");
      await storage.validate(initial.get("photoPath"));
      await db.runTransaction(async (tx) => {
        const intent = await tx.get(ref), profileRef = db.collection("users").doc(uid), profile = await tx.get(profileRef);
        if (intent.get("uid") !== uid || intent.get("expiresAt").toMillis() <= now() || profile.get("role") !== "customer") throw new ApiError("permission-denied", "Avatar upload authorization expired.");
        if (intent.get("state") === "submitted" && profile.get("avatarPhotoPath") === intent.get("photoPath")) return;
        if (intent.get("state") !== "issued") throw new ApiError("failed-precondition", "This avatar upload has already been submitted.");
        tx.update(profileRef, { avatarPhotoPath: intent.get("photoPath"), avatarUpdatedAt: FieldValue.serverTimestamp() });
        tx.update(ref, { state: "submitted" });
      });
      return { updated: true };
    },
    async getAvatar(request) {
      const uid = await owner(request), profile = await db.collection("users").doc(uid).get();
      return profile.get("avatarPhotoPath") ? storage.createRead(profile.get("avatarPhotoPath")) : {};
    },
  };
};
