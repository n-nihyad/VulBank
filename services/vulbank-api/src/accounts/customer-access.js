const ApiError = require("../shared/api-error");
const { requireAuth, requireRole, requireRecentPassword, requireText } = require("../shared/validation");

module.exports = function customerAccess({ db, auth, FieldValue, now = Date.now }) {
  return {
    async setCustomerAccess(request) {
      const officerId = requireAuth(request); await requireRole(db, officerId, "officer");
      requireRecentPassword(request, now());
      const customerId = requireText(request.data.customerUid, "customer", 128);
      const { disabled } = request.data, reason = requireText(request.data.reason, "reason", 300);
      if (!/^[\w-]{1,128}$/.test(customerId) || typeof disabled !== "boolean" || reason.length < 5) {
        throw new ApiError("invalid-argument", "Choose a customer and enter the reason for this change.");
      }
      const ref = db.collection("users").doc(customerId);
      // Enable Auth first when unlocking. Until the DB change succeeds, every data path still denies access.
      const target = await ref.get();
      if (!target.exists || target.get("role") !== "customer") throw new ApiError("not-found", "Customer was not found.");
      if (!disabled) await auth.updateUser(customerId, { disabled: false });
      await db.runTransaction(async (tx) => {
        const [officer, customer, device] = await Promise.all([
          tx.get(db.collection("users").doc(officerId)), tx.get(ref), tx.get(db.collection("biometricLoginDevices").doc(customerId)),
        ]);
        if (officer.get("role") !== "officer" || officer.get("disabled") === true) throw new ApiError("permission-denied", "Officer access is required.");
        if (customer.get("role") !== "customer") throw new ApiError("permission-denied", "Only customer access can be changed.");
        if (customer.get("disabled") === disabled) return;
        tx.update(ref, { disabled, sessionRevokedAtSeconds: Math.floor(now() / 1000), updatedAt: FieldValue.serverTimestamp() });
        if (disabled && device.exists) tx.update(db.collection("biometricLoginDevices").doc(customerId), { status: "revoked", revokedAt: FieldValue.serverTimestamp() });
        tx.create(db.collection("accountAudits").doc(), { action: disabled ? "customer_locked" : "customer_unlocked",
          officerId, customerId, reason, createdAt: FieldValue.serverTimestamp() });
      });
      // Lock banking data before touching Auth: a provider outage cannot leave banking access open.
      if (disabled) await auth.updateUser(customerId, { disabled: true });
      await auth.revokeRefreshTokens(customerId);
      return { customerUid: customerId, disabled };
    },
  };
};
