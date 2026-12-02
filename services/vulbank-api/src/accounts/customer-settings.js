const ApiError = require("../shared/api-error");
const { requireAuth, requireRole, requireText, requireRecentPassword } = require("../shared/validation");
const { normalizeVietnamesePhoneNumber } = require("../shared/phone-number");
const { searchName } = require("../shared/customer-search");

module.exports = function customerSettings({ db, auth, FieldValue, Timestamp, now = Date.now }) {
  const fail = (message) => new ApiError("failed-precondition", message);
  const stamp = () => FieldValue.serverTimestamp();
  async function customer(request, recent = false) {
    const uid = requireAuth(request);
    await requireRole(db, uid, "customer");
    if (recent) requireRecentPassword(request, now());
    return uid;
  }
  function accountId(request) {
    const id = requireText(request.data.accountId, "account ID", 100);
    if (!/^[\w-]{1,100}$/.test(id)) throw new ApiError("invalid-argument", "Invalid account ID.");
    return id;
  }
  async function owned(tx, uid, id) {
    const rows = await tx.get(db.collection("accounts").where("ownerId", "==", uid).limit(101));
    if (rows.size > 100) throw fail("Contact bank staff to manage this account portfolio.");
    const target = rows.docs.find((doc) => doc.id === id);
    if (!target) throw new ApiError("permission-denied", "This account does not belong to you.");
    return { rows: rows.docs, target };
  }
  const audit = (tx, uid, id, action, details) => tx.create(db.collection("accountAudits").doc(), {
    customerId: uid, accountId: id, action, ...details, createdAt: stamp(),
  });
  return {
    async signOutEverywhere(request) {
      const uid = requireAuth(request), profileRef = db.collection("users").doc(uid), profile = await profileRef.get();
      if (!profile.exists || !["customer", "officer"].includes(profile.get("role"))) throw new ApiError("permission-denied", "A banking profile is required.");
      // Device keys remain sign-in credentials, just like a password. Active Firebase sessions are revoked.
      await profileRef.update({ sessionRevokedAtSeconds: Math.floor(now() / 1000) });
      await auth.revokeRefreshTokens(uid);
      return { signedOut: true };
    },
    async changePassword(request) {
      const uid = requireAuth(request), password = request.data.password;
      requireRecentPassword(request, now());
      require("../shared/password-policy")(password);
      await db.runTransaction(async (tx) => {
        const ref = db.collection("biometricLoginDevices").doc(uid), device = await tx.get(ref);
        const profileRef = db.collection("users").doc(uid), profile = await tx.get(profileRef);
        if (!profile.exists || !["customer", "officer"].includes(profile.get("role")) || profile.get("disabled") === true) {
          throw new ApiError("permission-denied", "An active banking profile is required.");
        }
        if (device.exists) tx.update(ref, { status: "revoked", revokedAt: stamp() });
        tx.update(profileRef, { sessionRevokedAtSeconds: Math.floor(now() / 1000) });
      });
      await auth.updateUser(uid, { password });
      await auth.revokeRefreshTokens(uid);
      try { await db.collection("securityAudits").doc().set({ uid, action: "password_changed", createdAt: stamp() }); }
      catch { console.error(JSON.stringify({ event: "security_audit_write_failed", action: "password_changed" })); }
      return { changed: true, signInRequired: true };
    },
    async updateCustomerProfile(request) {
      const uid = await customer(request), data = request.data;
      if (Object.keys(data).some((field) => !["fullName", "address", "dateOfBirth"].includes(field))) {
        throw new ApiError("invalid-argument", "Only name, address and date of birth can be updated here.");
      }
      const fullName = requireText(data.fullName, "name", 100);
      if (typeof data.address !== "string" || data.address.length > 200) throw new ApiError("invalid-argument", "Invalid address.");
      const updates = { fullName, searchName: searchName(fullName), address: data.address.trim(), updatedAt: stamp() };
      if (Object.hasOwn(data, "dateOfBirth")) {
        const value = data.dateOfBirth;
        if (value === "") updates.dateOfBirth = null;
        else {
          const time = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00+07:00`) : NaN;
          if (!Number.isFinite(time) || time < Date.parse("1900-01-01T00:00:00+07:00") || time > now()
            || new Date(time + 7 * 3600000).toISOString().slice(0, 10) !== value) throw new ApiError("invalid-argument", "Invalid date of birth.");
          updates.dateOfBirth = Timestamp.fromMillis(time);
        }
      }
      await db.collection("users").doc(uid).update(updates);
      return { updated: true };
    },
    async updateOfficerProfile(request) {
      const uid = requireAuth(request), data = request.data;
      await requireRole(db, uid, "officer");
      const fields = Object.keys(data);
      if (!fields.length || fields.some((field) => !["phone", "address"].includes(field))) {
        throw new ApiError("invalid-argument", "Only phone and address can be updated here.");
      }
      const updates = { updatedAt: stamp() };
      if (Object.hasOwn(data, "phone")) {
        const phone = normalizeVietnamesePhoneNumber(data.phone);
        if (!phone) throw new ApiError("invalid-argument", "Enter a valid Vietnamese mobile number.");
        updates.phone = phone;
      }
      if (Object.hasOwn(data, "address")) {
        if (typeof data.address !== "string" || data.address.length > 200) {
          throw new ApiError("invalid-argument", "Invalid address.");
        }
        updates.address = data.address.trim();
      }
      await db.collection("users").doc(uid).update(updates);
      return { updated: true };
    },
    async updateDailyLimit(request) {
      const uid = await customer(request, true), amount = request.data.amount;
      if (!Number.isSafeInteger(amount) || amount < 1000 || amount > 100000000) throw new ApiError("invalid-argument", "Daily limit must be 1,000–100,000,000 VND.");
      await db.runTransaction(async (tx) => {
        const ref = db.collection("users").doc(uid), profile = await tx.get(ref);
        if (profile.get("role") !== "customer") throw new ApiError("permission-denied", "Customer access is required.");
        tx.update(ref, { dailyLimitVnd: amount });
        audit(tx, uid, null, "daily_limit_changed", { previousLimitVnd: profile.get("dailyLimitVnd") || 100000000, dailyLimitVnd: amount });
      });
      return { dailyLimitVnd: amount };
    },
    async updateAccountPreferences(request) {
      const uid = await customer(request), id = accountId(request), { nickname, makeDefault } = request.data;
      if (typeof nickname !== "string" || nickname.length > 40 || typeof makeDefault !== "boolean") throw new ApiError("invalid-argument", "Invalid account preferences.");
      await db.runTransaction(async (tx) => {
        const { target, rows } = await owned(tx, uid, id);
        const profile = await tx.get(db.collection("users").doc(uid));
        if (profile.get("role") !== "customer") throw new ApiError("permission-denied", "Customer access is required.");
        if (target.get("status") === "closed") throw fail("This account is closed.");
        if (makeDefault && (target.get("status") !== "active" || !["checking", "saving"].includes(target.get("type")))) throw fail("Choose an active checking or saving account as the default.");
        if (makeDefault) for (const row of rows) if (row.id !== id && row.get("defaultAccount")) {
          tx.update(db.collection("accounts").doc(row.id), { defaultAccount: false });
        }
        tx.update(db.collection("accounts").doc(id), { nickname: nickname.trim(), ...(makeDefault ? { defaultAccount: true } : {}) });
        audit(tx, uid, id, "preferences_changed", { nickname: nickname.trim(), makeDefault });
      });
      return { updated: true };
    },
    async setAccountStatus(request) {
      const uid = await customer(request, true), id = accountId(request), status = request.data.status;
      if (!["active", "frozen", "closed"].includes(status)) throw new ApiError("invalid-argument", "Unsupported account status.");
      await db.runTransaction(async (tx) => {
        const { target, rows } = await owned(tx, uid, id);
        const profile = await tx.get(db.collection("users").doc(uid)), phone = normalizeVietnamesePhoneNumber(profile.get("phone"));
        if (profile.get("role") !== "customer") throw new ApiError("permission-denied", "Customer access is required.");
        const phoneRef = phone ? db.collection("customerPhones").doc(phone) : null, phoneRow = phoneRef ? await tx.get(phoneRef) : null;
        const previous = target.get("status");
        const pendingPayments = status === "closed" ? await tx.get(db.collection("paymentOrders")
          .where("accountId", "==", id).where("state", "==", "awaiting_payment").limit(1)) : null;
        const counterRequests = status === "closed" ? await tx.get(db.collection("cashDeposits")
          .where("accountId", "==", id).where("status", "==", "awaiting_confirmation").limit(1)) : null;
        if (previous === status) return;
        if (previous === "closed" || previous === "paid_off" && status !== "closed") throw fail("This account cannot be reopened.");
        if (target.get("type") === "mortgage" && status !== "closed") throw fail("Loan accounts cannot be frozen or reopened here.");
        if (status === "closed" && (target.get("balance") !== 0 || target.get("type") === "mortgage" && target.get("remainingBalance") !== 0)) {
          throw fail("An account can only be closed with zero balance and no outstanding debt.");
        }
        if (pendingPayments && !pendingPayments.empty) throw fail("A pending bank payment must be settled before this account can be closed.");
        if (counterRequests && !counterRequests.empty) throw fail("Resolve pending counter receipts before closing this account.");
        const receiving = rows.filter((row) => ["checking", "saving"].includes(row.get("type")) && (row.id === id ? status : row.get("status")) === "active")
          .sort((a, b) => Number(b.get("type") === "checking") - Number(a.get("type") === "checking") || a.id.localeCompare(b.id));
        if (phoneRow?.exists && phoneRow.get("uid") !== uid) throw fail("Phone registration needs bank staff review.");
        tx.update(db.collection("accounts").doc(id), { status, ...(status !== "active" ? { defaultAccount: false } : {}) });
        if (target.get("defaultAccount") && status !== "active" && receiving.length) tx.update(db.collection("accounts").doc(receiving[0].id), { defaultAccount: true });
        if (phoneRef) tx.set(phoneRef, { uid, phone, accountId: receiving[0]?.id || null, accountType: receiving[0]?.get("type") || null });
        audit(tx, uid, id, "status_changed", { previousStatus: previous, status });
      });
      return { accountId: id, status };
    },
  };
};
