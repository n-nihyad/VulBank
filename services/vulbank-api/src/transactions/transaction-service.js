const { normalizeOperation, OperationValidationError } = require("./operation-validation");
const vnpay = require("./vnpay");
const referencePhotoPath = require("../identity/identity-reference");
const { requireReference } = require("../identity/face-verification");
const createLiveness = require("../identity/liveness-challenge");
const ApiError = require("../shared/api-error");
const accountEntries = require("./account-entries");

const DAILY_LIMIT = 100_000_000;
const EKYC_THRESHOLD = 5_000_000;
const OTP_LIFETIME = 5 * 60 * 1000;
const FACE_LIFETIME = 5 * 60 * 1000;

module.exports = function createTransactionHandlers({
  db, FieldValue, Timestamp, HttpsError, gatewayConfig, now = Date.now, validateExecution = () => {},
  operations = {}, notifications, systemOtp, face,
}) {
  const error = (code, message) => new HttpsError(code, message);
  const stamp = () => FieldValue.serverTimestamp();
  const ref = (collection, id) => db.collection(collection).doc(id);
  const numbers = require("../accounts/account-numbers")({ db, FieldValue });
  const liveness = createLiveness({ db, Timestamp, now });
  const authenticated = (request) => {
    if (!request.auth) throw error("unauthenticated", "Sign in to continue.");
    return request.auth.uid;
  };
  const id = (value) => {
    if (typeof value !== "string" || !/^[\w-]{1,100}$/.test(value)) {
      throw error("invalid-argument", "Invalid transaction reference.");
    }
    return value;
  };
  const dayKey = () => new Date(now() + 7 * 3600_000).toISOString().slice(0, 10);
  function authorization(challengeId, challenge) {
    const status = ["pending", "awaiting_face"].includes(challenge.state)
      && challenge.expiresAt.toMillis() <= now() ? "expired" : challenge.state;
    return { challengeId, status, expiresInSeconds: Math.max(0, Math.floor((challenge.expiresAt.toMillis() - now()) / 1000)),
      expiresAtMillis: challenge.expiresAt.toMillis(), operation: challenge.operation,
      requiresPhoto: challenge.operation.amount >= EKYC_THRESHOLD };
  }
  function checkProfile(profile) {
    if (!profile || profile.role !== "customer" || profile.disabled === true) throw error("permission-denied", "Customer access is required.");
  }
  function checkAccount(account, uid) {
    if (!account || account.ownerId !== uid || account.status !== "active"
      || !["checking", "saving"].includes(account.type)
      || !Number.isSafeInteger(account.balance) || account.balance < 0) {
      throw error("permission-denied", "An active checking or saving account is required.");
    }
  }
  function checkDestination(account) {
    if (!account || account.status !== "active" || !["checking", "saving"].includes(account.type)
      || !Number.isSafeInteger(account.balance) || account.balance < 0) {
      throw error("not-found", "Recipient account is unavailable.");
    }
  }
  function checkLimit(snapshot, amount, profile = {}) {
    const total = snapshot.exists ? snapshot.get("totalVnd") : 0;
    const configured = profile.dailyLimitVnd;
    const limit = Number.isSafeInteger(configured) && configured >= 1000 ? Math.min(configured, DAILY_LIMIT) : DAILY_LIMIT;
    if (!Number.isSafeInteger(total) || total < 0 || total + amount > limit) {
      throw error("resource-exhausted", "The daily transaction limit has been reached.");
    }
    return total + amount;
  }
  function record(transaction, challengeId, uid, operation, destinationOwnerId, { faceVerification, ...extra } = {}) {
    const ledger = {
      transactionId: challengeId, ...operation, currency: "VND", status: "completed",
      sourceOwnerId: uid, destinationOwnerId: operation.type === "loan_repayment" ? uid : destinationOwnerId,
      ...(operation.type === "loan_repayment" ? { destinationAccountId: operation.loanAccountId } : {}), initiatedByUserId: uid,
      environment: operation.fundingMethod === "vnpay" ? "sandbox" : "demo",
      otpVerifiedAt: stamp(), createdAt: stamp(), completedAt: stamp(), ...extra,
    };
    transaction.create(ref("transactions", challengeId), ledger);
    if (faceVerification) transaction.create(ref("transactionPrivate", challengeId), { faceVerification });
    for (const [entryId, entry] of accountEntries(challengeId, ledger)) {
      transaction.create(ref("accountEntries", entryId), entry);
    }
    if (["bill_payment", "topup", "purchase"].includes(operation.type)) {
      transaction.create(ref("bills", challengeId), {
        billId: challengeId, customerId: uid, billerType: operation.billerType,
        billerCustomerCode: operation.billerCustomerCode, amount: operation.amount,
        relatedTransactionId: challengeId, status: "paid", createdAt: stamp(),
      });
    }
    if (notifications) {
      notifications.write(transaction, uid, `${challengeId}:source`, operation.type === "deposit" ? "money_received" : "money_sent",
        { amount: operation.amount, accountId: operation.sourceAccountId, transactionId: challengeId, transactionType: operation.type });
      if (destinationOwnerId) notifications.write(transaction, destinationOwnerId, `${challengeId}:destination`, "money_received",
        { amount: operation.amount, accountId: operation.destinationAccountId, transactionId: challengeId, transactionType: operation.type });
    }
  }

  async function begin(request) {
    const uid = authenticated(request);
    let operation;
    try { operation = normalizeOperation(request.data && request.data.operation); }
    catch (e) {
      if (e instanceof OperationValidationError) throw error("invalid-argument", e.message);
      throw e;
    }
    id(operation.sourceAccountId);
    if (operations.prepare) operation = await operations.prepare(uid, operation);
    if (operation.type === "transfer" && operation.destinationAccountNumber && !operation.destinationBankName) {
      const recipient = await numbers.resolve(operation.destinationAccountNumber);
      if (operation.destinationAccountId && operation.destinationAccountId !== recipient.accountId) {
        throw error("failed-precondition", "Recipient details changed. Look up the account again.");
      }
      operation.destinationAccountId = recipient.accountId;
      operation.destinationDisplayName = recipient.recipientName;
    }
    validateExecution(operation);
    const [profile, source, daily] = await Promise.all([
      ref("users", uid).get(), ref("accounts", operation.sourceAccountId).get(),
      ref("transactionLimits", `${uid}_${dayKey()}`).get(),
    ]);
    checkProfile(profile.data());
    if (operation.amount >= EKYC_THRESHOLD) requireReference(profile);
    checkAccount(source.data(), uid);
    operation.sourceAccountNumber = source.get("accountNumber") || null;
    checkLimit(daily, operation.amount, profile.data());
    if (operation.type !== "deposit" && source.get("balance") < operation.amount) {
      throw error("failed-precondition", "Insufficient account balance.");
    }
    if (operation.destinationAccountId) {
      id(operation.destinationAccountId);
      if (operation.destinationAccountId === operation.sourceAccountId) {
        throw error("invalid-argument", "Choose a different recipient account.");
      }
      checkDestination((await ref("accounts", operation.destinationAccountId).get()).data());
    }
    if (operation.fundingMethod === "vnpay" && !gatewayConfig().secret) {
      throw error("failed-precondition", "VNPay sandbox is not configured. Contact the bank administrator.");
    }
    const phone = profile.get("phone");
    if (typeof phone !== "string" || !/^\+[1-9]\d{7,14}$/.test(phone)) {
      throw error("failed-precondition", "A valid registered international phone number is required.");
    }
    const challengeRef = db.collection("pendingTransactions").doc();
    const quotaRef = ref("otpRequests", uid);
    const outcome = await db.runTransaction(async (transaction) => {
      const quota = await transaction.get(quotaRef);
      const time = now();
      const withinWindow = quota.exists && time - quota.get("windowStartedAtMs") < 3600_000;
      if (quota.exists && time - quota.get("lastSentAtMs") < 10_000) {
        throw error("resource-exhausted", "Wait 10 seconds before requesting another transaction.");
      }
      if (withinWindow && quota.get("count") >= 30) {
        throw error("resource-exhausted", "The hourly verification-code limit has been reached.");
      }
      const pin = await systemOtp.checkPin(transaction, uid, request.data?.pin);
      pin.apply();
      if (!pin.correct) return { failure: error("permission-denied", "PIN giao dịch không đúng.") };
      const { code, hash } = systemOtp.issue(uid, challengeRef.id, operation);
      transaction.set(quotaRef, {
        lastSentAtMs: time, windowStartedAtMs: withinWindow ? quota.get("windowStartedAtMs") : time,
        count: withinWindow ? quota.get("count") + 1 : 1, challengeId: challengeRef.id,
      });
      const expiresAt = Timestamp.fromMillis(time + OTP_LIFETIME);
      const challenge = { uid, operation, phone, otpHash: hash,
        attempts: 0, state: "pending", expiresAt, createdAt: stamp() };
      transaction.create(challengeRef, challenge);
      return { ...authorization(challengeRef.id, challenge), otp: code };
    });
    if (outcome.failure) throw outcome.failure;
    return outcome;
  }

  async function status(request) {
    const uid = authenticated(request), challengeId = id(request.data && request.data.challengeId);
    const challenge = await ref("pendingTransactions", challengeId).get();
    if (!challenge.exists || challenge.get("uid") !== uid) throw error("permission-denied", "Transaction unavailable.");
    const result = authorization(challengeId, challenge.data());
    if (result.status === "authorized") {
      const order = await ref("paymentOrders", challengeId).get();
      if (order.exists) Object.assign(result, { orderId: challengeId, paymentUrl: order.get("paymentUrl"), paymentEnvironment: "sandbox" });
    }
    return result;
  }

  async function complete(request) {
    const uid = authenticated(request);
    const challengeId = id(request.data && request.data.challengeId);
    const code = request.data && request.data.otp;
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
      throw error("invalid-argument", "Enter the six-digit verification code.");
    }
    const challengeRef = ref("pendingTransactions", challengeId);
    const outcome = await db.runTransaction(async (transaction) => {
      const challenge = requireChallenge(await transaction.get(challengeRef), uid, "pending");
      if (challenge.expiresAt.toMillis() <= now()) return expire(transaction, challengeRef);
      if (!systemOtp.matches(uid, challengeId, challenge.operation, code, challenge.otpHash)) {
        const attempts = challenge.attempts + 1;
        transaction.update(challengeRef, attempts >= 5 ? { attempts, state: "locked", otpHash: null } : { attempts });
        return { failure: error(attempts >= 5 ? "resource-exhausted" : "permission-denied",
          attempts >= 5 ? "Too many incorrect codes. Start again." : "Incorrect verification code. Try again.") };
      }
      return applyAuthorization(transaction, challengeRef, challenge, async () => {
        if (challenge.operation.amount < EKYC_THRESHOLD) return prepareSettlement(transaction, uid, challengeRef, challenge);
        const profile = await transaction.get(ref("users", uid));
        checkProfile(profile.data());
        const faceReferencePath = requireReference(profile);
        if (profile.get("phone") !== challenge.phone) throw error("failed-precondition", "Your registered phone changed. Request a new code.");
        return () => {
          const update = { state: "awaiting_face", otpHash: null, otpVerifiedAt: stamp(), faceAttempts: 0, faceReferencePath,
            expiresAt: Timestamp.fromMillis(now() + FACE_LIFETIME) };
          transaction.update(challengeRef, update);
          return authorization(challengeId, { ...challenge, ...update });
        };
      });
    });
    if (outcome.failure) throw outcome.failure;
    return outcome;
  }

  function requireChallenge(row, uid, state) {
    if (!row.exists || row.get("uid") !== uid) throw error("permission-denied", "Verification request is unavailable.");
    if (row.get("state") === "expired") throw error("deadline-exceeded", "Phiên xác nhận đã hết hạn. Vui lòng thực hiện lại.");
    if (row.get("state") !== state) throw error("failed-precondition", "Phiên xác nhận đã được sử dụng hoặc không ở bước này.");
    return row.data();
  }

  function expire(tx, challengeRef) {
    tx.update(challengeRef, { state: "expired", otpHash: null });
    return { failure: error("deadline-exceeded", "Phiên xác nhận đã hết hạn. Vui lòng thực hiện lại.") };
  }

  async function applyAuthorization(tx, challengeRef, challenge, prepare) {
    let apply;
    try {
      apply = await prepare();
    } catch (failure) {
      if (!(failure instanceof HttpsError || failure instanceof ApiError)) throw failure;
      if (challenge.expiresAt.toMillis() <= now()) return expire(tx, challengeRef);
      // A valid proof is consumed even when current business rules prevent settlement.
      tx.update(challengeRef, { state: "failed", otpHash: null, otpVerifiedAt: challenge.otpVerifiedAt || stamp() });
      return { failure };
    }
    if (challenge.expiresAt.toMillis() <= now()) return expire(tx, challengeRef);
    return apply();
  }

  async function transactionFace(request, proof) {
    const uid = authenticated(request), challengeId = id(request.data?.challengeId);
    const challengeRef = ref("pendingTransactions", challengeId);
    const attempt = await db.runTransaction(async (tx) => {
      const challenge = requireChallenge(await tx.get(challengeRef), uid, "awaiting_face");
      if (challenge.expiresAt.toMillis() <= now()) return expire(tx, challengeRef);
      const profile = await tx.get(ref("users", uid));
      checkProfile(profile.data());
      const path = requireReference(profile);
      if (path !== challenge.faceReferencePath) throw error("failed-precondition", "Ảnh eKYC đã thay đổi. Vui lòng thực hiện lại giao dịch.");
      const expiresAt = challenge.expiresAt.toMillis();
      if (!proof) return liveness.issue(tx, challengeRef, challenge, { expiresAt, counter: "faceAttempts" });
      return { ...await liveness.claim(tx, challengeRef, challenge, proof, { expiresAt }), path };
    });
    if (attempt.failure) throw attempt.failure;
    if (!proof) return attempt;
    if (attempt.repeated) throw createLiveness.rejected();
    try {
      await face.verifyRegistered(attempt.path, { actions: attempt.actions, samples: proof.samples });
      const outcome = await db.runTransaction(async (tx) => {
        const challenge = requireChallenge(await tx.get(challengeRef), uid, "awaiting_face");
        if (challenge.expiresAt.toMillis() <= now()) return expire(tx, challengeRef);
        liveness.requireCurrent(challenge, proof);
        const faceVerification = { status: "verified", challengeId, referencePhotoPath: attempt.path, verifiedAt: stamp() };
        return applyAuthorization(tx, challengeRef, challenge, async () => {
          const settle = await prepareSettlement(tx, uid, challengeRef, challenge, faceVerification);
          liveness.requireCurrent(challenge, proof);
          return () => {
            tx.update(challengeRef, { faceAttempt: null });
            return settle();
          };
        });
      });
      if (outcome.failure) throw outcome.failure;
      return outcome;
    } finally {
      await liveness.release(challengeRef, proof);
    }
  }

  async function prepareSettlement(transaction, uid, challengeRef, challenge, faceVerification = null) {
    const { operation } = challenge, challengeId = challengeRef.id;
    validateExecution(operation);
    const sourceRef = ref("accounts", operation.sourceAccountId);
    const date = dayKey();
    const limitRef = ref("transactionLimits", `${uid}_${date}`);
    const [profile, sourceSnapshot, limitSnapshot, destinationSnapshot] = await Promise.all([
      transaction.get(ref("users", uid)), transaction.get(sourceRef), transaction.get(limitRef),
      operation.destinationAccountId ? transaction.get(ref("accounts", operation.destinationAccountId)) : null,
    ]);
    if (operation.type === "transfer" && operation.destinationAccountNumber && !operation.destinationBankName) {
      const recipient = await numbers.resolve(operation.destinationAccountNumber, transaction);
      if (recipient.accountId !== operation.destinationAccountId) {
        throw error("failed-precondition", "Recipient details changed. Look up the account again.");
      }
    }
    checkProfile(profile.data());
    if (operation.amount >= EKYC_THRESHOLD && (!faceVerification || faceVerification.referencePhotoPath !== referencePhotoPath(profile))) {
      throw error("failed-precondition", "Ảnh eKYC đã thay đổi. Vui lòng thực hiện lại giao dịch.");
    }
    if (profile.get("phone") !== challenge.phone) {
      throw error("failed-precondition", "Your registered phone changed. Request a new code.");
    }
    checkAccount(sourceSnapshot.data(), uid);
    const dailyTotal = checkLimit(limitSnapshot, operation.amount, profile.data());
    const settle = operations.readSettlement ? await operations.readSettlement(transaction, { uid, operation, challengeId }) : () => {};
    const otpVerifiedAt = challenge.otpVerifiedAt || stamp();
    if (operation.fundingMethod === "vnpay") {
      const configuration = gatewayConfig();
      if (!configuration.secret) throw error("failed-precondition", "VNPay sandbox is not configured.");
      const url = vnpay.paymentUrl({ orderId: challengeId, amount: operation.amount,
        ...configuration, now: now() });
      return () => {
        transaction.create(ref("paymentOrders", challengeId), {
          uid, accountId: operation.sourceAccountId, amount: operation.amount,
          operation, paymentUrl: url, paymentEnvironment: "sandbox", state: "awaiting_payment", otpVerifiedAt,
          createdAt: stamp(), expiresAt: Timestamp.fromMillis(now() + 15 * 60_000),
          faceVerification,
        });
        transaction.update(challengeRef, { state: "authorized", otpHash: null, otpVerifiedAt });
        return { orderId: challengeId, paymentUrl: url, status: "awaiting_payment", paymentEnvironment: "sandbox" };
      };
    }
    if (operation.type !== "deposit" && sourceSnapshot.get("balance") < operation.amount) {
      throw error("failed-precondition", "Insufficient account balance.");
    }
    const balance = sourceSnapshot.get("balance") + (operation.type === "deposit" ? operation.amount : -operation.amount);
    if (!Number.isSafeInteger(balance)) throw error("out-of-range", "Balance exceeds the supported range.");
    let destinationOwnerId = null, recipientBalance;
    if (destinationSnapshot) {
      checkDestination(destinationSnapshot.data());
      recipientBalance = destinationSnapshot.get("balance") + operation.amount;
      if (!Number.isSafeInteger(recipientBalance)) throw error("out-of-range", "Recipient balance exceeds the supported range.");
      destinationOwnerId = destinationSnapshot.get("ownerId");
    }
    return () => {
      settle();
      if (destinationSnapshot) transaction.update(ref("accounts", operation.destinationAccountId), { balance: recipientBalance });
      transaction.update(sourceRef, { balance });
      transaction.set(limitRef, { uid, date, totalVnd: dailyTotal, updatedAt: stamp() });
      record(transaction, challengeId, uid, operation, destinationOwnerId, {
        sourceAccountNumber: sourceSnapshot.get("accountNumber") || null,
        faceVerification, otpVerifiedAt,
        ...(destinationSnapshot ? { destinationAccountNumber: destinationSnapshot.get("accountNumber") || operation.destinationAccountNumber || null } : {}),
      });
      transaction.update(challengeRef, { state: "completed", otpHash: null, otpVerifiedAt, completedAt: stamp() });
      return { transactionId: challengeId, status: "completed" };
    };
  }

  async function paymentStatus(request) {
    const uid = authenticated(request);
    const orderId = id(request.data && request.data.orderId);
    const order = await ref("paymentOrders", orderId).get();
    if (!order.exists || order.get("uid") !== uid) throw error("permission-denied", "Payment is unavailable.");
    const status = order.get("state") === "awaiting_payment" && order.get("expiresAt").toMillis() <= now()
      ? "expired" : order.get("state");
    return { orderId, status, amount: order.get("amount"), paymentEnvironment: "sandbox", transactionId: status === "completed" ? orderId : null };
  }

  async function activity(request) {
    const uid = authenticated(request);
    await require("../shared/validation").requireRole(db, uid, "customer");
    const rows = await db.collection("pendingTransactions").where("uid", "==", uid)
      .where("state", "in", ["pending", "awaiting_face", "authorized", "expired", "locked", "cancelled", "failed"])
      .orderBy("createdAt", "desc").limit(100).get();
    return { items: rows.docs.filter((row) => row.get("state") !== "completed").map((row) => ({
      challengeId: row.id, status: authorization(row.id, row.data()).status, operation: row.get("operation"),
      createdAtMillis: row.get("createdAt")?.toMillis() || 0,
    })) };
  }
  async function cancel(request) {
    const uid = authenticated(request), challengeId = id(request.data && request.data.challengeId);
    await require("../shared/validation").requireRole(db, uid, "customer");
    return db.runTransaction(async (tx) => {
      const challengeRef = ref("pendingTransactions", challengeId), row = await tx.get(challengeRef);
      if (!row.exists || row.get("uid") !== uid) throw error("permission-denied", "Transaction unavailable.");
      if (row.get("state") === "cancelled") return { cancelled: true };
      if (!["awaiting_face", "pending"].includes(row.get("state"))) throw error("failed-precondition", "This verification request is no longer active.");
      tx.update(challengeRef, { state: "cancelled", otpHash: null, cancelledAt: stamp() });
      tx.create(db.collection("accountAudits").doc(), { action: "transaction_cancelled", customerId: uid,
        challengeId, accountId: row.get("operation").sourceAccountId, createdAt: stamp() });
      return { cancelled: true };
    });
  }

  async function ipn(request, response) {
    const parameters = request.query || {};
    const respond = (RspCode, Message) => response.status(200).json({ RspCode, Message });
    let configuration;
    try { configuration = gatewayConfig(); }
    catch { return respond("97", "Payment verification is unavailable"); }
    if (!vnpay.verify(parameters, configuration.secret)
      || parameters.vnp_TmnCode !== configuration.merchant) return respond("97", "Invalid signature");
    if (!/^[\w-]{1,100}$/.test(parameters.vnp_TxnRef || "")) return respond("01", "Order not found");
    try {
      const result = await db.runTransaction(async (transaction) => {
        const orderRef = ref("paymentOrders", parameters.vnp_TxnRef);
        const orderSnapshot = await transaction.get(orderRef);
        if (!orderSnapshot.exists) return ["01", "Order not found"];
        const order = orderSnapshot.data();
        validateExecution(order.operation);
        if (parameters.vnp_Amount !== String(order.amount * 100)) return ["04", "Invalid amount"];
        if (order.state !== "awaiting_payment") return ["02", "Order already confirmed"];
        if (parameters.vnp_ResponseCode !== "00" || parameters.vnp_TransactionStatus !== "00") {
          transaction.update(orderRef, { state: "failed", gatewayResponseCode: parameters.vnp_ResponseCode });
          return ["00", "Confirmed"];
        }
        if (!/^\d{14}$/.test(parameters.vnp_PayDate || "")
          || parameters.vnp_PayDate > vnpay.vietnamDate(order.expiresAt.toMillis())
          || parameters.vnp_PayDate < vnpay.vietnamDate(order.createdAt.toMillis())) {
          return ["99", "Invalid payment time"];
        }
        const accountRef = ref("accounts", order.accountId);
        const date = dayKey();
        const limitRef = ref("transactionLimits", `${order.uid}_${date}`);
        const [profile, account, limit] = await Promise.all([
          transaction.get(ref("users", order.uid)), transaction.get(accountRef), transaction.get(limitRef),
        ]);
        checkProfile(profile.data());
        if (!order.otpVerifiedAt || order.amount >= EKYC_THRESHOLD && (order.faceVerification?.status !== "verified"
          || order.faceVerification.challengeId !== orderRef.id)) {
          throw error("failed-precondition", "Transaction authorization is required before settlement.");
        }
        checkAccount(account.data(), order.uid);
        const total = checkLimit(limit, order.amount, profile.data());
        const balance = account.get("balance") + order.amount;
        if (!Number.isSafeInteger(balance)) throw error("out-of-range", "Balance exceeds the supported range.");
        transaction.update(accountRef, { balance });
        transaction.set(limitRef, { uid: order.uid, date, totalVnd: total, updatedAt: stamp() });
        record(transaction, orderRef.id, order.uid, order.operation, null, {
          otpVerifiedAt: order.otpVerifiedAt, gatewayTransactionId: parameters.vnp_TransactionNo,
          fundingMethod: "vnpay", paymentEnvironment: "sandbox",
          faceVerification: order.faceVerification || null,
        });
        transaction.update(orderRef, { state: "completed", gatewayTransactionId: parameters.vnp_TransactionNo, completedAt: stamp() });
        transaction.update(ref("pendingTransactions", orderRef.id), { state: "completed", completedAt: stamp() });
        return ["00", "Confirmed"];
      });
      return respond(...result);
    } catch {
      // A signed, successful payment that cannot be credited remains pending for retry/reconciliation.
      return respond("99", "Settlement requires retry or reconciliation");
    }
  }
  return { begin, complete, beginFace: (request) => transactionFace(request),
    completeFace: (request) => transactionFace(request, createLiveness.capture(request.data || {})),
    status, paymentStatus, ipn, activity, cancel };
};
