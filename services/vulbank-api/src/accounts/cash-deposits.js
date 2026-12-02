const crypto = require("node:crypto");
const ApiError = require("../shared/api-error");
const { requireAuth, requireRole, requireText, requireRecentPassword } = require("../shared/validation");

/** Counter receipts are proposals. Only the customer's transaction-bound OTP settles money. */
module.exports = function cashCounter({ db, FieldValue, Timestamp, notifications, now = Date.now }) {
  const stamp = () => FieldValue.serverTimestamp();
  const fail = (message) => new ApiError("failed-precondition", message);
  function requestId(value) {
    const id = requireText(value, "counter request", 64);
    if (!/^[a-f0-9]{64}$/.test(id)) throw new ApiError("invalid-argument", "Invalid counter request.");
    return id;
  }
  function check(row, uid, op) {
    if (!row.exists || row.get("customerId") !== uid || row.get("accountId") !== op.sourceAccountId
      || row.get("amount") !== op.amount || row.get("type") !== op.type) {
      throw new ApiError("permission-denied", "Counter receipt does not match this transaction.");
    }
    if (row.get("status") !== "awaiting_confirmation" || row.get("expiresAt").toMillis() <= now()) {
      throw fail("This counter request has expired or has already been processed.");
    }
  }
  const actions = {
    async postCashDeposit(request) {
      const officerId = requireAuth(request); await requireRole(db, officerId, "officer");
      requireRecentPassword(request, now());
      const data = request.data || {}, type = data.type || "deposit";
      const accountId = requireText(data.accountId, "account", 10);
      const customerId = requireText(data.customerUid, "customer", 128);
      const receiptNumber = requireText(data.receiptNumber, "receipt number", 80).toUpperCase();
      const note = typeof data.note === "string" ? data.note.trim() : "", amount = data.amount;
      if (!/^\d{10}$/.test(accountId) || !/^[\w-]{1,128}$/.test(customerId)
        || !/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(receiptNumber) || !["deposit", "withdraw"].includes(type)
        || !Number.isSafeInteger(amount) || amount <= 0 || amount > 100000000 || note.length > 300
        || (type === "deposit" ? data.cashReceived !== true : data.cashPrepared !== true)) {
        throw new ApiError("invalid-argument", "Check the counter receipt and confirm the cash handling instructions.");
      }
      const id = crypto.createHash("sha256").update("cash:" + receiptNumber).digest("hex");
      const ref = db.collection("cashDeposits").doc(id);
      return db.runTransaction(async (tx) => {
        const [existing, officer, customer, account] = await Promise.all([
          tx.get(ref), tx.get(db.collection("users").doc(officerId)),
          tx.get(db.collection("users").doc(customerId)), tx.get(db.collection("accounts").doc(accountId)),
        ]);
        if (officer.get("role") !== "officer" || officer.get("disabled") === true) throw new ApiError("permission-denied", "Officer access is required.");
        if (existing.exists) {
          if (existing.get("officerId") !== officerId || existing.get("customerId") !== customerId
            || existing.get("accountId") !== accountId || existing.get("amount") !== amount
            || existing.get("note") !== note || existing.get("type") !== type) {
            throw new ApiError("already-exists", "This paper receipt has already been used for another deposit.");
          }
          return { cashRequestId: id, receiptNumber, accountId, amount, type, status: existing.get("status") };
        }
        if (customer.get("role") !== "customer" || customer.get("disabled") === true) throw fail("An active customer is required.");
        if (!account.exists || account.get("ownerId") !== customerId || account.get("status") !== "active"
          || !["checking", "saving"].includes(account.get("type"))) throw fail("Choose an active checking or saving account of this customer.");
        if (type === "withdraw" && account.get("balance") < amount) throw fail("Insufficient account balance.");
        tx.create(ref, { cashRequestId: id, officerId, officerName: officer.get("fullName") || officerId,
          customerId, customerName: customer.get("fullName") || customerId, accountId, amount, type, note,
          receiptNumber, status: "awaiting_confirmation", createdAt: stamp(), expiresAt: Timestamp.fromMillis(now() + 86400000) });
        tx.create(db.collection("accountAudits").doc(), { action: "counter_request_created", cashRequestId: id,
          officerId, customerId, accountId, type, amount, receiptNumber, createdAt: stamp() });
        notifications.write(tx, customerId, "cash-request:" + id, "counter_confirmation", { cashRequestId: id, accountId, amount, transactionType: type });
        return { cashRequestId: id, receiptNumber, accountId, amount, type, status: "awaiting_confirmation" };
      });
    },
    async getCashRequests(request) {
      const uid = requireAuth(request), profile = await db.collection("users").doc(uid).get();
      if (!["customer", "officer"].includes(profile.get("role")) || profile.get("disabled") === true) throw new ApiError("permission-denied", "A banking profile is required.");
      let query = db.collection("cashDeposits").where("status", "==", "awaiting_confirmation");
      if (profile.get("role") === "customer") query = query.where("customerId", "==", uid);
      else if (request.data.customerUid) query = query.where("customerId", "==", requireText(request.data.customerUid, "customer", 128));
      const rows = await query.orderBy("createdAt", "desc").limit(100).get();
      return { items: rows.docs.map((row) => ({ cashRequestId: row.id, accountId: row.get("accountId"),
        customerName: row.get("customerName"), amount: row.get("amount"), type: row.get("type"),
        receiptNumber: row.get("receiptNumber"), note: row.get("note"), expired: row.get("expiresAt").toMillis() <= now(),
        expiresAtMillis: row.get("expiresAt").toMillis() })) };
    },
    async cancelCashRequest(request) {
      const uid = requireAuth(request); await requireRole(db, uid, "officer"); requireRecentPassword(request, now());
      const id = requestId(request.data.cashRequestId), reason = requireText(request.data.reason, "cancellation reason", 300);
      if (reason.length < 5 || request.data.cashResolved !== true) throw new ApiError("invalid-argument", "Confirm the cash was returned or was never paid, and enter a reason.");
      return db.runTransaction(async (tx) => {
        const ref = db.collection("cashDeposits").doc(id), row = await tx.get(ref);
        const officer = await tx.get(db.collection("users").doc(uid));
        if (officer.get("role") !== "officer" || officer.get("disabled") === true) throw new ApiError("permission-denied", "Officer access is required.");
        if (!row.exists) throw new ApiError("not-found", "Counter request not found.");
        if (row.get("status") === "cancelled") return { cancelled: true };
        if (row.get("status") !== "awaiting_confirmation") throw fail("This counter request has already been processed.");
        tx.update(ref, { status: "cancelled", cancelledBy: uid, reason, cancelledAt: stamp() });
        tx.create(db.collection("accountAudits").doc(), { action: "counter_request_cancelled", cashRequestId: id,
          officerId: uid, customerId: row.get("customerId"), reason, cashResolved: true, createdAt: stamp() });
        return { cancelled: true };
      });
    },
  };
  return { ...actions,
    async prepare(uid, operation) {
      if (operation.fundingMethod !== "cash") return operation;
      const id = requestId(operation.cashRequestId), row = await db.collection("cashDeposits").doc(id).get();
      check(row, uid, operation);
      return { ...operation, cashRequestId: id, receiptNumber: row.get("receiptNumber"), officerId: row.get("officerId"),
        officerName: row.get("officerName"), note: row.get("note"), channel: "counter" };
    },
    async readSettlement(tx, { uid, operation, challengeId }) {
      if (operation.fundingMethod !== "cash") return () => {};
      const ref = db.collection("cashDeposits").doc(requestId(operation.cashRequestId)), row = await tx.get(ref);
      const account = await tx.get(db.collection("accounts").doc(operation.sourceAccountId));
      check(row, uid, operation);
      const balanceBefore = account.get("balance"), balanceAfter = balanceBefore + (operation.type === "deposit" ? operation.amount : -operation.amount);
      if (!Number.isSafeInteger(balanceBefore) || !Number.isSafeInteger(balanceAfter) || balanceAfter < 0) throw fail("Insufficient account balance.");
      return () => {
        tx.update(ref, { status: "completed", transactionId: challengeId, balanceBefore, balanceAfter, completedAt: stamp() });
        tx.create(db.collection("accountAudits").doc(challengeId), { action: operation.type === "deposit" ? "cash_deposited" : "cash_withdrawn",
          cashRequestId: row.id, customerId: uid, officerId: row.get("officerId"), receiptNumber: row.get("receiptNumber"),
          accountId: operation.sourceAccountId, amount: operation.amount, balanceBefore, balanceAfter, otpVerified: true, createdAt: stamp() });
      };
    },
  };
};

