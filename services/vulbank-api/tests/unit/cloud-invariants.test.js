const { test } = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("../helpers/demo-fixture");
const { MemoryStore } = require("../helpers/memory-store");

const { evidence, faceStorage } = require("../helpers/identity-fixture");

test("two concurrent customers cannot claim the same normalized phone; failed Auth creation is cleaned up", async () => {
  const db = new MemoryStore({ "users/officer": { role: "officer" } }), deleted = [];
  let uid = 0, number = 1234567890;
  const actions = require("../../src/accounts/account-actions")({ db, ...faceStorage, FieldValue: { serverTimestamp: () => "stamp" },
    auth: { createUser: async () => ({ uid: `customer-${++uid}` }), deleteUser: async (id) => deleted.push(id) },
    generateAccountNumber: () => String(number++) });
  const request = (phone, email) => ({ auth: { uid: "officer" }, data: { ...evidence, phone, email, fullName: "Test Customer",
    temporaryPassword: "TestPassword#2026", accountType: "checking", initialDeposit: 0 } });
  const results = await Promise.allSettled([actions.createCustomer(request("0333123456", "one@example.test")),
    actions.createCustomer(request("+84333123456", "two@example.test"))]);
  assert.equal(results.filter((row) => row.status === "fulfilled").length, 1);
  assert.equal(results.find((row) => row.status === "rejected").reason.code, "already-exists");
  assert.equal(deleted.length, 1);
  assert.equal(Object.keys(db.records).filter((key) => key.startsWith("accounts/")).length, 1);
});
test("phone changes cannot steal another phone, and moving a phone preserves the primary receiving account", async () => {
  const f = fixture(), registry = require("../../src/accounts/phone-registry")({ db: f.db });
  await f.db.runTransaction(async (tx) => (await registry.claim(tx, "customer", "0333123456", { id: "1000000001", type: "checking" }))());
  await assert.rejects(f.db.runTransaction(async (tx) => (await registry.move(tx, "customer", "0333123456", "0901234567"))()), { code: "already-exists" });
  assert.equal(f.db.records["customerPhones/+84333123456"].uid, "customer");
  await f.db.runTransaction(async (tx) => {
    const apply = await registry.move(tx, "customer", "0333123456", "0888123456"); apply();
    tx.update(f.db.collection("users").doc("customer"), { phone: "+84888123456" });
  });
  assert.equal(f.db.records["customerPhones/+84333123456"], undefined);
  const target = await f.operations.actions.lookupRecipient(f.request({ identifier: "0888123456" }, "other"));
  assert.equal(target.accountId, "1000000001");
  assert.equal(target.phone, undefined); assert.equal(target.balance, undefined);
});
test("a phone recipient is resolved again before settlement", async () => {
  const f = fixture();
  const challenge = await f.transactions.begin(f.request({ operation: { type: "transfer", sourceAccountId: "1000000001",
    recipientIdentifier: "0901234567", destinationAccountId: "1000000002", amount: 100000 } }));
  const proof = await f.proof(challenge.challengeId);
  f.db.records["users/other"].phone = "+84999888777";
  await assert.rejects(f.transactions.complete(proof), { code: "not-found" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 20000000);
});
async function large(f) {
  return f.transactions.begin(f.request({ operation: { type: "transfer", sourceAccountId: "1000000001", destinationAccountId: "1000000002", amount: 5000000 } }));
}
test("changing the registered eKYC photo during Face Verification prevents posting", async () => {
  const f = fixture(), challenge = await large(f);
  await f.transactions.complete(f.proof(challenge.challengeId));
  f.face.verifyRegistered = async () => { f.db.records["users/customer"].ekycReferencePhotoPath = "new-reference"; };
  await assert.rejects(f.transactions.completeFace(await f.faceProof(challenge.challengeId)), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 20_000_000);
});
test("loan repayments update debt and balance atomically, enforce installments and can close the loan", async () => {
  const f = fixture(); f.db.records["accounts/1000000003"] = { ownerId: "customer", type: "mortgage", status: "active",
    remainingBalance: 150000, installmentAmount: 100000, installmentFrequency: "monthly" };
  const op = { type: "loan_repayment", sourceAccountId: "1000000001", loanAccountId: "1000000003", amount: 50000 };
  const small = await f.transactions.begin(f.request({ operation: op }));
  await assert.rejects(f.transactions.complete(await f.proof(small.challengeId)), { code: "failed-precondition" });
  f.advance(10000);
  const first = await f.transactions.begin(f.request({ operation: { ...op, amount: 100000 } })); const proof = await f.proof(first.challengeId);
  await f.transactions.complete(proof);
  await assert.rejects(f.transactions.complete(proof), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000003"].remainingBalance, 50000); f.advance(10000);
  const final = await f.transactions.begin(f.request({ operation: op })); await f.transactions.complete(await f.proof(final.challengeId));
  assert.equal(f.db.records["accounts/1000000003"].status, "paid_off");
  assert.equal(f.db.records["accounts/1000000001"].balance, 19850000);
  assert.equal(f.db.records[`transactions/${final.challengeId}`].destinationAccountId, "1000000003");
  assert.equal(f.db.records[`transactions/${final.challengeId}`].destinationOwnerId, "customer");
});
test("notifications are private and marking them read is idempotent", async () => {
  const f = fixture(); await f.cashDeposits.postCashDeposit(f.request({ accountId: "1000000001", customerUid: "customer", amount: 100000,
    cashReceived: true, receiptNumber: "NT-2026-NOTIFICATION", note: "Cash received" }, "officer"));
  const rows = await f.notifications.actions.getNotifications(f.request()); assert.equal(rows.items.length, 1);
  const request = { notificationId: rows.items[0].notificationId };
  await assert.rejects(f.notifications.actions.markNotificationRead(f.request(request, "other")), { code: "permission-denied" });
  await f.notifications.actions.markNotificationRead(f.request(request)); await f.notifications.actions.markNotificationRead(f.request(request));
  assert.equal((await f.notifications.actions.getNotifications(f.request())).items[0].read, true);
  assert.equal((await f.notifications.actions.getNotifications(f.request({}, "other"))).items.length, 0);
});
