const { test } = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("../helpers/demo-fixture");

async function receipt(f, type = "withdraw", extra = {}) {
  return f.cashDeposits.postCashDeposit(f.request({ accountId: "1000000001", customerUid: "customer", amount: 100000,
    type, cashReceived: type === "deposit", cashPrepared: type === "withdraw", receiptNumber: "CASH-0001", ...extra }, "officer"));
}
const operation = (r) => ({ type: r.type, fundingMethod: "cash", cashRequestId: r.cashRequestId, sourceAccountId: r.accountId, amount: r.amount });

test("a counter withdrawal requires customer OTP and only debits once under concurrent retries", async () => {
  const f = fixture(), r = await receipt(f);
  assert.equal(f.db.records["accounts/1000000001"].balance, 20000000);
  assert.equal(Object.keys(f.db.records).filter((p) => p.startsWith("transactions/")).length, 0);
  const challenge = await f.transactions.begin(f.request({ operation: operation(r) }));
  await assert.rejects(f.transactions.complete(f.request({ challengeId: challenge.challengeId, otp: "123456" })), { code: "permission-denied" });
  const proof = await f.proof(challenge.challengeId);
  await f.transactions.complete(proof);
  await assert.rejects(f.transactions.complete(proof), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 19900000);
  assert.equal(f.db.records[`cashDeposits/${r.cashRequestId}`].status, "completed");
  assert.equal(f.db.records[`transactions/${challenge.challengeId}`].type, "withdraw");
  assert.equal(f.db.records[`accountAudits/${challenge.challengeId}`].otpVerified, true);
});
test("counter settlement rechecks receipt ownership, amount, expiry, available funds and cancellation", async () => {
  const f = fixture(), r = await receipt(f);
  await assert.rejects(f.transactions.begin(f.request({ operation: operation(r) }, "other")), { code: "permission-denied" });
  await assert.rejects(f.transactions.begin(f.request({ operation: { ...operation(r), amount: 1 } })), { code: "permission-denied" });
  const challenge = await f.transactions.begin(f.request({ operation: operation(r) })), proof = await f.proof(challenge.challengeId);
  f.db.records["accounts/1000000001"].balance = 1;
  await assert.rejects(f.transactions.complete(proof), { code: "failed-precondition" });
  f.db.records["accounts/1000000001"].balance = 20000000;
  await f.cashDeposits.cancelCashRequest(f.request({ cashRequestId: r.cashRequestId, reason: "Customer cancelled", cashResolved: true }, "officer"));
  await assert.rejects(f.transactions.complete(proof), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 20000000);
  const expired = fixture(), old = await receipt(expired); expired.advance(86400001);
  await assert.rejects(expired.transactions.begin(expired.request({ operation: operation(old) })), { code: "failed-precondition" });
});
test("two distinct OTP challenges cannot settle one paper receipt twice", async () => {
  const f = fixture(), r = await receipt(f, "deposit");
  const first = await f.transactions.begin(f.request({ operation: operation(r) })); f.advance(10000);
  const second = await f.transactions.begin(f.request({ operation: operation(r) }));
  await f.transactions.complete(await f.proof(first.challengeId));
  await assert.rejects(f.transactions.complete(await f.proof(second.challengeId)), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 20100000);
});
test("large cash withdrawals require a face match after System OTP", async () => {
  const f = fixture(), r = await receipt(f, "withdraw", { amount: 5000000 });
  const challenge = await f.transactions.begin(f.request({ operation: operation(r) }));
  assert.equal(challenge.status, "pending");
  await assert.rejects(f.transactions.completeFace(f.faceProof(challenge.challengeId)), { code: "failed-precondition" });
  assert.equal((await f.transactions.complete(f.proof(challenge.challengeId))).status, "awaiting_face");
  assert.equal(f.db.records["accounts/1000000001"].balance, 20_000_000);
  await f.transactions.completeFace(f.faceProof(challenge.challengeId));
  assert.equal(f.db.records["accounts/1000000001"].balance, 15000000);
});
test("customers cannot create/cancel receipts and counter operations cannot bypass a receipt", async () => {
  const f = fixture();
  await assert.rejects(f.cashDeposits.postCashDeposit(f.request({})), { code: "permission-denied" });
  await assert.rejects(f.cashDeposits.cancelCashRequest(f.request({})), { code: "permission-denied" });
  await assert.rejects(f.transactions.begin(f.request({ operation: { type: "withdraw", sourceAccountId: "1000000001", amount: 1000 } })), { code: "invalid-argument" });
  assert.equal((await f.cashDeposits.getCashRequests(f.request({}, "other"))).items.length, 0);
});
test("cancelling a pending OTP invalidates its proof and preserves money", async () => {
  const f = fixture(), r = await receipt(f);
  const challenge = await f.transactions.begin(f.request({ operation: operation(r) })), proof = await f.proof(challenge.challengeId);
  await assert.rejects(f.transactions.cancel(f.request({ challengeId: challenge.challengeId }, "other")), { code: "permission-denied" });
  await f.transactions.cancel(f.request({ challengeId: challenge.challengeId }));
  await assert.rejects(f.transactions.complete(proof), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 20000000);
  const activity = await f.transactions.activity(f.request());
  assert.equal(activity.items[0].status, "cancelled");
  assert.equal((await f.transactions.activity(f.request({}, "other"))).items.length, 0);
});
