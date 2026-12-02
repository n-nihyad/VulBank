const ApiError = require("../shared/api-error");
const { requireAuth, requireRole, requireText } = require("../shared/validation");
const referencePhotoPath = require("./identity-reference");

module.exports = function enrollmentPhoto({ db, storage }) {
  return {
    async getEkycImage(request) {
      await requireRole(db, requireAuth(request), "officer");
      const uid = requireText(request.data.customerUid, "customer ID", 128);
      if (!/^[\w-]{1,128}$/.test(uid)) throw new ApiError("invalid-argument", "Invalid customer ID.");
      const profile = await db.collection("users").doc(uid).get(), path = referencePhotoPath(profile);
      if (profile.get("role") !== "customer" || profile.get("disabled") === true || !path) {
        throw new ApiError("not-found", "Identity photo is unavailable.");
      }
      return storage.createRead(path);
    },
  };
};
