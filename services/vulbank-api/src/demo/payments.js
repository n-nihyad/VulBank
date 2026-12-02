const ApiError = require("../shared/api-error");
const { requireAuth, requireText, requireRole } = require("../shared/validation");
const { normalizeVietnamesePhoneNumber } = require("../shared/phone-number");
const fail = (message) => new ApiError("failed-precondition", message);

module.exports = function demoPayments({ db, FieldValue, catalog, services, cash, now = Date.now }) {
  const numbers = require("../accounts/account-numbers")({ db });
  async function recipient(data, tx = null) {
    const read = (ref) => tx ? tx.get(ref) : ref.get();
    if (data.bank && data.bank !== "VULBANK") {
      if (!tx) await catalog.ensure();
      const aliases = { mb: "MB", mbbank: "MB", mbbankdemo: "MB", vcb: "VCB", vietcombank: "VCB", vietcombankdemo: "VCB" };
      const bankId = aliases[String(data.bank).toLowerCase().replace(/[^a-z]/g, "")];
      const bank = catalog.banks.find((row) => row.id === bankId);
      const number = requireText(data.identifier || data.accountNumber, "recipient account number", 20);
      if (!bank || !/^\d{10}$/.test(number)) throw new ApiError("invalid-argument", "Choose MB or Vietcombank demo and a ten-digit account.");
      const id = `${bank.id}_${number}`, snapshot = await read(db.collection("demoBankRecipients").doc(id));
      if (!snapshot.exists || snapshot.get("status") !== "active") throw new ApiError("not-found", "Demo recipient not found. Use an account listed in the demo bank directory.");
      return { accountNumber: number, bankId: bank.id, bankName: bank.name,
        recipientName: snapshot.get("recipientName"), demoRecipientId: id, environment: "demo" };
    }
    let identifier = requireText(data.identifier || data.accountNumber, "recipient", 40);
    if (!/^[1-9]\d{9}$/.test(identifier)) {
      const phone = normalizeVietnamesePhoneNumber(identifier);
      if (!phone) throw new ApiError("invalid-argument", "Enter a ten-digit account number or registered phone.");
      const index = await read(db.collection("customerPhones").doc(phone));
      const profiles = await read(db.collection("users").where("phone", "==", phone).limit(2));
      if (profiles.size !== 1 || index.exists && index.get("uid") !== profiles.docs[0].id) throw new ApiError("not-found", "Phone recipient unavailable. Contact a bank officer if this phone was registered more than once.");
      const change = await read(db.collection("customerPhoneChanges").doc(profiles.docs[0].id));
      if (change.exists) throw new ApiError("unavailable", "This recipient is updating their registered phone. Try again later.");
      if (index.exists && index.get("accountId")) identifier = index.get("accountId");
      else {
        const accounts = await read(db.collection("accounts").where("ownerId", "==", profiles.docs[0].id).where("status", "==", "active").limit(100));
        const eligible = accounts.docs.filter((doc) => ["checking", "saving"].includes(doc.get("type")))
          .sort((a, b) => Number(b.get("type") === "checking") - Number(a.get("type") === "checking") || a.id.localeCompare(b.id));
        if (!eligible.length) throw new ApiError("not-found", "Recipient has no active receiving account.");
        identifier = eligible[0].id;
      }
    }
    return { ...await numbers.resolve(identifier, tx), bankId: "VULBANK", environment: "demo" };
  }
  async function prepare(uid, operation) {
    if (operation.fundingMethod === "cash") {
      if (!cash) throw fail("Counter service is unavailable.");
      operation = await cash.prepare(uid, operation);
    }
    if (operation.recipientIdentifier || operation.destinationBankName) {
      const found = await recipient({ identifier: operation.recipientIdentifier || operation.destinationAccountNumber,
        bank: operation.destinationBankName || "VULBANK" });
      if (operation.destinationAccountId && found.accountId !== operation.destinationAccountId) throw fail("Recipient changed. Look up the recipient again.");
      operation.destinationAccountNumber = found.accountNumber; operation.destinationDisplayName = found.recipientName;
      if (found.bankId === "VULBANK") operation.destinationAccountId = found.accountId;
      else { operation.destinationBankName = found.bankId; operation.demoRecipientId = found.demoRecipientId; }
    }
    if (["bill_payment", "topup", "purchase"].includes(operation.type)) {
      const order = await db.collection("serviceOrders").doc(operation.serviceOrderId).get();
      checkOrder(order, uid, operation);
      operation.billerCustomerCode = order.get("customerCode") || order.get("reference");
      operation.orderReference = order.get("reference");
    }
    return operation;
  }
  function checkOrder(order, uid, operation) {
    if (!order.exists || order.get("uid") !== uid || order.get("status") !== "quoted"
      || order.get("expiresAt").toMillis() <= now() || order.get("service") !== operation.billerType
      || order.get("amount") !== operation.amount) throw fail("Order unavailable, expired or already paid. Request a new quote.");
  }
  async function readSettlement(tx, { uid, operation: op, challengeId }) {
    const writes = [];
    if (op.fundingMethod === "cash") {
      if (!cash) throw fail("Counter service is unavailable.");
      writes.push(await cash.readSettlement(tx, { uid, operation: op, challengeId }));
    }
    if (op.recipientIdentifier || op.destinationBankName) {
      const found = await recipient({ identifier: op.recipientIdentifier || op.destinationAccountNumber, bank: op.destinationBankName || "VULBANK" }, tx);
      if (op.destinationBankName) {
        if (found.demoRecipientId !== op.demoRecipientId) throw fail("Recipient changed. Look up the recipient again.");
        const ref = db.collection("demoBankRecipients").doc(found.demoRecipientId), target = await tx.get(ref);
        const balance = target.get("balance") + op.amount;
        if (!Number.isSafeInteger(balance)) throw fail("Unsupported recipient balance.");
        writes.push(() => {
          tx.update(ref, { balance });
          tx.create(db.collection("externalTransfers").doc(challengeId), { uid, bankId: found.bankId,
            accountNumber: found.accountNumber, recipientName: found.recipientName, amount: op.amount,
            status: "completed", environment: "demo", createdAt: FieldValue.serverTimestamp() });
        });
      } else if (found.accountId !== op.destinationAccountId) throw fail("Recipient changed. Look up the recipient again.");
    }
    if (["bill_payment", "topup", "purchase"].includes(op.type)) {
      const ref = db.collection("serviceOrders").doc(op.serviceOrderId), snapshot = await tx.get(ref);
      checkOrder(snapshot, uid, op);
      const order = snapshot.data();
      let invoiceRef;
      if (order.invoiceId) {
        invoiceRef = db.collection("utilityInvoices").doc(order.invoiceId);
        const invoice = await tx.get(invoiceRef);
        if (!invoice.exists || invoice.get("status") !== "unpaid" || invoice.get("amount") !== op.amount) throw fail("This bill was already paid or changed.");
      }
      const inventory = await services.readInventory(tx, order.inventory);
      writes.push(() => {
        for (const row of inventory) tx.set(row.ref, { sold: row.sold + row.allocation.units,
          seats: [...row.seats, ...(row.allocation.seats || [])], environment: "demo" });
        const bookingCode = `${order.service.toUpperCase()}-${op.serviceOrderId.slice(0, 10).toUpperCase()}`;
        tx.update(ref, { status: "paid", transactionId: challengeId, bookingCode, paidAt: FieldValue.serverTimestamp() });
        if (invoiceRef) tx.update(invoiceRef, { status: "paid", transactionId: challengeId, paidAt: FieldValue.serverTimestamp() });
        if (op.type === "purchase") tx.create(db.collection("bookings").doc(challengeId), { uid, service: order.service,
          orderId: op.serviceOrderId, bookingCode, amount: op.amount, details: order.values, status: "confirmed",
          environment: "demo", createdAt: FieldValue.serverTimestamp() });
        if (op.type === "topup") tx.create(db.collection("topups").doc(challengeId), { uid, phone: order.customerCode,
          providerId: order.values.providerId, amount: op.amount, status: "completed", environment: "demo", createdAt: FieldValue.serverTimestamp() });
      });
    }
    if (op.type === "loan_repayment") {
      const ref = db.collection("accounts").doc(op.loanAccountId), loan = await tx.get(ref);
      if (!loan.exists || loan.get("ownerId") !== uid || loan.get("type") !== "mortgage" || loan.get("status") !== "active"
        || !Number.isSafeInteger(loan.get("remainingBalance")) || loan.get("remainingBalance") < op.amount) throw fail("Invalid loan repayment amount or account.");
      if (op.amount < Math.min(loan.get("installmentAmount") || loan.get("remainingBalance"), loan.get("remainingBalance"))) throw fail("Pay at least the next installment or the remaining loan balance.");
      writes.push(() => tx.update(ref, { remainingBalance: loan.get("remainingBalance") - op.amount,
        status: loan.get("remainingBalance") === op.amount ? "paid_off" : "active",
        nextDueDate: loan.get("remainingBalance") === op.amount ? null : new Date(now() + (loan.get("installmentFrequency") === "biweekly" ? 14 : 30) * 86400_000) }));
    }
    return () => { for (const write of writes) write(); };
  }
  return {
    prepare, readSettlement,
    actions: {
      async lookupRecipient(request) {
        const uid = requireAuth(request); await requireRole(db, uid, "customer");
        return recipient(request.data || {});
      },
      async getDemoBanks(request) { requireAuth(request); await catalog.ensure(); return { banks: catalog.banks, environment: "demo" }; },
      async createTransferQr(request) {
        const uid = requireAuth(request), accountId = requireText(request.data.accountId, "account ID", 100);
        await requireRole(db, uid, "customer");
        if (!/^\d{10}$/.test(accountId)) throw new ApiError("invalid-argument", "Invalid account.");
        const account = await db.collection("accounts").doc(accountId).get();
        if (!account.exists || account.get("ownerId") !== uid || account.get("status") !== "active"
          || !["checking", "saving"].includes(account.get("type"))) throw new ApiError("permission-denied", "Receiving account unavailable.");
        const params = new URLSearchParams({ bank: "VULBANK", account: accountId });
        return { qrPayload: `vulbank://pay?${params}`, accountNumber: accountId, environment: "demo" };
      },
    },
  };
};
