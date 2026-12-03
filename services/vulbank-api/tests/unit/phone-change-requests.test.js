const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MemoryStore, TestTimestamp } = require("../helpers/memory-store");

test("an interrupted approved change stays open, preserves the old profile and can be resumed once", async () => {
  const oldPhone = "+84333123456", newPhone = "+84911234567";
  const db = new MemoryStore({
    "users/customer": { role: "customer", phone: oldPhone, ekycReferencePhotoPath: "ekyc/original.jpg" },
    "users/officer": { role: "officer" },
    [`customerPhones/${oldPhone}`]: { uid: "customer", accountId: "12345", accountType: "checking" },
  });
  const now = () => 1_000_000;
  const FieldValue = { serverTimestamp: () => TestTimestamp.fromMillis(now()) };
  let authPhone = oldPhone, revocations = 0, updates = 0;
  const auth = {
    async getUser() { return { phoneNumber: authPhone }; },
    async updateUser(uid, { phoneNumber }) { assert.equal(uid, "customer"); authPhone = phoneNumber; updates++; },
    async revokeRefreshTokens() { if (++revocations === 1) throw new Error("temporary provider failure"); },
  };
  const phoneChange = require("../../src/accounts/change-phone")({ db, auth, FieldValue, Timestamp: TestTimestamp, now });
  const notifications = require("../../src/shared/notifications")({ db, FieldValue });
  const requests = require("../../src/accounts/phone-change-requests")({ db, FieldValue, phoneChange, notifications, now });
  const request = (uid, data) => ({ auth: { uid, auth_time: 1000, firebase: { sign_in_provider: "password" } }, data });
  const { requestId } = await requests.submitPhoneChangeRequest(request("customer", { phone: newPhone, reason: "Cannot verify" }));
  const id = { customerUid: "customer", requestId };
  await assert.rejects(phoneChange.begin(request("customer", { phone: newPhone })), { code: "failed-precondition" });
  await assert.rejects(requests.approvePhoneChangeRequest(request("officer", { ...id, identityCheckedAtBranch: true })), { code: "unavailable" });
  assert.equal(authPhone, newPhone);
  assert.equal(db.records["users/customer"].phone, oldPhone);
  assert.equal(db.records["phoneChangeRequests/customer"].status, "updating");
  assert.ok(db.records[`phoneChangeReservations/${newPhone}`]);
  await assert.rejects(requests.rejectPhoneChangeRequest(request("officer", { ...id, reason: "Declined" })), { code: "failed-precondition" });
  const approved = await requests.approvePhoneChangeRequest(request("officer", id));
  assert.deepEqual(approved, { status: "approved", phone: newPhone });
  assert.deepEqual(await requests.approvePhoneChangeRequest(request("officer", id)), approved);
  assert.equal(updates, 1);
  assert.equal(revocations, 2);
  assert.equal(db.records["users/customer"].sessionRevokedAtSeconds, 1000);
  assert.equal(db.records[`customerPhones/${newPhone}`].accountId, "12345");
  assert.equal(db.records[`customerPhones/${oldPhone}`], undefined);
  assert.equal(db.records[`phoneChangeReservations/${newPhone}`], undefined);
  assert.equal(Object.keys(db.records).filter(key => key.startsWith("notifications/")).length, 1);
});
