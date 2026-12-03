const { test } = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("../helpers/demo-fixture");
const vnpay = require("../../src/transactions/vnpay");
const ApiError = require("../../src/shared/api-error");
const createTransactions = require("../../src/transactions/transaction-service");

const source = "1000000001", destination = "1000000002";
const transfer = (amount) => ({ type: "transfer", sourceAccountId: source, destinationAccountId: destination, amount });
const start = (f, amount, pin) => f.transactions.begin(f.request({ operation: transfer(amount), ...(pin ? { pin } : {}) }));
const complete = (f, authorization) => f.transactions.complete(f.proof(authorization.challengeId));
const journal = (f, authorization) => f.db.records[`transactions/${authorization.challengeId}`];
const pending = (f, authorization) => f.db.records[`pendingTransactions/${authorization.challengeId}`];

test("PIN must match before OTP issuance; repeated wrong PINs are locked", async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) await assert.rejects(start(f, 1000, "999999"), { code: "permission-denied" });
  await assert.rejects(start(f, 1000), { code: "resource-exhausted" });
  assert.ok(!Object.keys(f.db.records).some(key => key.startsWith("pendingTransactions/")));
  f.advance(900_000);
  const authorization = await start(f, 1000);
  assert.match(authorization.otp, /^\d{6}$/);
  assert.equal(pending(f, authorization).otp, undefined);
  assert.notEqual(pending(f, authorization).otpHash, authorization.otp);
  assert.equal((await f.transactions.status(f.request({ challengeId: authorization.challengeId }))).otp, undefined);
});

test("4,999,999 VND posts only after confirmation and without a face reference; concurrent OTP replay is denied", async () => {
  const f = fixture();
  delete f.db.records["users/customer"].ekycReferencePhotoPath;
  f.db.records["users/customer"].ekycStatus = "pending";
  const authorization = await start(f, 4_999_999);
  assert.equal(authorization.requiresPhoto, false);
  assert.equal(journal(f, authorization), undefined);
  const outcomes = await Promise.allSettled([complete(f, authorization), complete(f, authorization)]);
  assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 1);
  assert.equal(outcomes.find(row => row.status === "rejected").reason.code, "failed-precondition");
  assert.equal(f.db.records[`accounts/${source}`].balance, 15_000_001);
  assert.equal(f.db.records[`accounts/${destination}`].balance, 4_999_999);
  assert.equal(f.db.records[`accountEntries/${authorization.challengeId}_source`].direction, "debit");
  assert.equal(f.db.records[`accountEntries/${authorization.challengeId}_destination`].direction, "credit");
  assert.equal(pending(f, authorization).otpHash, null);
});

test("exactly 5,000,000 VND requires OTP followed by a successful face match", async () => {
  const f = fixture();
  const authorization = await start(f, 5_000_000);
  assert.equal(authorization.requiresPhoto, true);
  await assert.rejects(f.faceProof(authorization.challengeId), { code: "failed-precondition" });
  assert.equal((await complete(f, authorization)).status, "awaiting_face");
  await assert.rejects(complete(f, authorization), { code: "failed-precondition" });
  assert.equal(journal(f, authorization), undefined);
  f.face.verifyRegistered = async () => { throw new ApiError("failed-precondition", "Face mismatch"); };
  const failed = await f.faceProof(authorization.challengeId);
  await assert.rejects(f.transactions.completeFace(failed), { code: "failed-precondition" });
  await assert.rejects(f.transactions.completeFace(failed), { code: "permission-denied" });
  assert.equal(f.db.records[`accounts/${source}`].balance, 20_000_000);
  f.face.verifyRegistered = async (path) => assert.equal(path, f.db.records["users/customer"].ekycReferencePhotoPath);
  const proof = await f.faceProof(authorization.challengeId);
  assert.equal((await f.transactions.completeFace(proof)).status, "completed");
  await assert.rejects(f.transactions.completeFace(proof), { code: "failed-precondition" });
  assert.equal(journal(f, authorization).faceVerification, undefined);
  assert.equal(f.db.records[`transactionPrivate/${authorization.challengeId}`].faceVerification.status, "verified");
  assert.equal(f.db.records[`accounts/${source}`].balance, 15_000_000);
});

test("a large transaction without a registered photo tells the client how to enroll", async () => {
  const f = fixture();
  delete f.db.records["users/customer"].ekycReferencePhotoPath;
  await assert.rejects(start(f, 5_000_000), { code: "failed-precondition", message: /bổ sung ảnh đăng ký/ });
});

test("wrong user, wrong operation and wrong code cannot post a transaction", async () => {
  const f = fixture();
  const authorization = await start(f, 1000);
  await assert.rejects(f.transactions.complete(f.request(f.proof(authorization.challengeId).data, "other")), { code: "permission-denied" });
  pending(f, authorization).operation.amount = 2000;
  await assert.rejects(complete(f, authorization), { code: "permission-denied" });
  for (let i = 1; i < 5; i++) await assert.rejects(complete(f, authorization), { code: i === 4 ? "resource-exhausted" : "permission-denied" });
  assert.equal(pending(f, authorization).state, "locked");
  assert.equal(journal(f, authorization), undefined);
});

test("OTP and face confirmation each expire at their own five-minute deadline", async () => {
  const f = fixture();
  const otp = await start(f, 1000);
  f.advance(300_000);
  await assert.rejects(complete(f, otp), { code: "deadline-exceeded" });
  assert.equal(journal(f, otp), undefined);
  const face = await start(f, 5_000_001);
  await complete(f, face);
  const proof = await f.faceProof(face.challengeId);
  f.advance(300_000);
  await assert.rejects(f.transactions.completeFace(proof), { code: "deadline-exceeded" });
  assert.equal(journal(f, face), undefined);
});

test("expiry during settlement reads or external face verification prevents writes", async () => {
  const f = fixture();
  const authorization = await start(f, 1000);
  const snapshot = f.db.snapshot.bind(f.db);
  f.db.snapshot = (path) => {
    if (path === `accounts/${source}`) f.advance(300_000);
    return snapshot(path);
  };
  await assert.rejects(complete(f, authorization), { code: "deadline-exceeded" });
  assert.equal(journal(f, authorization), undefined);
  f.db.snapshot = snapshot;
  const face = await start(f, 5_000_000);
  await complete(f, face);
  f.face.verifyRegistered = async () => f.advance(300_000);
  await assert.rejects(f.transactions.completeFace(await f.faceProof(face.challengeId)), { code: "deadline-exceeded" });
  assert.equal(journal(f, face), undefined);
});

for (const [reason, mutate] of [
  ["disabled customer", f => { f.db.records["users/customer"].disabled = true; }],
  ["changed role", f => { f.db.records["users/customer"].role = "officer"; }],
  ["changed phone", f => { f.db.records["users/customer"].phone = "+84987654321"; }],
  ["frozen account", f => { f.db.records[`accounts/${source}`].status = "frozen"; }],
  ["insufficient funds", f => { f.db.records[`accounts/${source}`].balance = 100; }],
  ["daily limit", f => { f.db.records["users/customer"].dailyLimitVnd = 1000; }],
]) {
  test(`settlement revalidates ${reason}`, async () => {
    const f = fixture(), authorization = await start(f, 2000);
    mutate(f);
    await assert.rejects(complete(f, authorization));
    assert.equal(journal(f, authorization), undefined);
    assert.equal(pending(f, authorization).otpHash, null);
    await assert.rejects(complete(f, authorization), { code: "failed-precondition" });
  });
}

test("small OTP cannot be moved to another transaction and new requests are throttled", async () => {
  const f = fixture(), first = await start(f, 2000);
  await assert.rejects(start(f, 3000), { code: "resource-exhausted" });
  f.advance(10_000);
  const second = await start(f, 3000);
  // Even identical displayed codes have distinct stored bindings.
  assert.notEqual(pending(f, first).otpHash, pending(f, second).otpHash);
  pending(f, second).otpHash = pending(f, first).otpHash;
  await assert.rejects(f.transactions.complete(f.request({ challengeId: second.challengeId, otp: first.otp })), { code: "permission-denied" });
  assert.equal(journal(f, second), undefined);
});

for (const amount of [4_999_999, 5_000_000]) {
  test(`VNPay ${amount} VND credits exactly once through a signed IPN`, async () => {
    const f = fixture();
    const systemOtp = require("../../src/transactions/system-otp")({ ...f, secret: "fixture-transaction-secret-at-least-32" });
    await systemOtp.actions.setTransactionPin(f.request({ pin: "481253" }));
    const gateway = { merchant: "TEST", secret: "unit-test-signing-key", returnUrl: "https://example.test/return" };
    const handlers = createTransactions({ ...f, HttpsError: ApiError, systemOtp, gatewayConfig: () => gateway,
      validateExecution: op => require("../../src/transactions/production-policy").requireIntegratedOperation(op, { vnpaySandboxEnabled: true }) });
    const op = { type: "deposit", sourceAccountId: source, amount, fundingMethod: "vnpay" };
    const authorization = await handlers.begin(f.request({ operation: op }));
    const proof = f.request({ challengeId: authorization.challengeId, otp: authorization.otp });
    let order = await handlers.complete(proof);
    if (amount >= 5_000_000) {
      assert.equal(order.status, "awaiting_face");
      assert.equal(f.db.records[`paymentOrders/${authorization.challengeId}`], undefined);
      order = await handlers.completeFace(await f.faceProof(authorization.challengeId, handlers));
    }
    assert.match(order.paymentUrl, /^https:\/\/sandbox.vnpayment.vn\//);
    assert.equal(journal(f, authorization), undefined);
    assert.equal(f.db.records[`accounts/${source}`].balance, 20_000_000);
    const ipn = async (expected, changes = {}, signed = true) => {
      const query = { vnp_TmnCode: gateway.merchant, vnp_TxnRef: order.orderId, vnp_Amount: String(amount * 100),
        vnp_ResponseCode: "00", vnp_TransactionStatus: "00", vnp_PayDate: vnpay.vietnamDate(f.now()), vnp_TransactionNo: "12345", ...changes };
      if (signed) query.vnp_SecureHash = vnpay.sign(query, gateway.secret);
      await handlers.ipn({ query }, { status: status => ({ json: result => {
        assert.equal(status, 200); assert.equal(result.RspCode, expected);
      } }) });
    };
    await ipn("97", {}, false);
    await ipn("04", { vnp_Amount: "1" });
    assert.equal(journal(f, authorization), undefined);
    await ipn("00");
    await ipn("02");
    assert.equal(f.db.records[`accounts/${source}`].balance, 20_000_000 + amount);
    assert.equal(journal(f, authorization).environment, "sandbox");
    assert.equal((await handlers.paymentStatus(f.request({ orderId: order.orderId }))).status, "completed");
  });
}
