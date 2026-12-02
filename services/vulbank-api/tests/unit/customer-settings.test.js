const { test } = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("../helpers/demo-fixture");
const createSettings = require("../../src/accounts/customer-settings");

function setup() {
  const f = fixture(), events = [];
  f.db.records["accounts/1000000001"].defaultAccount = true;
  f.db.records["accounts/1000000003"] = { ownerId: "customer", accountNumber: "1000000003", type: "saving", balance: 0, status: "active" };
  f.db.records["customerPhones/+84333123456"] = { uid: "customer", phone: "+84333123456", accountId: "1000000001", accountType: "checking" };
  const actions = createSettings({ ...f, auth: { updateUser: async (uid, fields) => events.push({ uid, fields }),
    revokeRefreshTokens: async (uid) => events.push({ revoked: uid }) } });
  return { ...f, actions, events };
}

test("account changes reject another customer's account, nonzero closing and reopening a closed account", async () => {
  const f = setup();
  await assert.rejects(f.actions.setAccountStatus(f.request({ accountId: "1000000002", status: "frozen" })), { code: "permission-denied" });
  await assert.rejects(f.actions.setAccountStatus(f.request({ accountId: "1000000001", status: "closed" })), { code: "failed-precondition" });
  await f.actions.setAccountStatus(f.request({ accountId: "1000000003", status: "closed" }));
  await assert.rejects(f.actions.setAccountStatus(f.request({ accountId: "1000000003", status: "active" })), { code: "failed-precondition" });
});

test("an unsettled provider payment prevents permanent account closure", async () => {
  const f = setup();
  f.db.records["paymentOrders/waiting"] = { accountId: "1000000003", state: "awaiting_payment" };
  await assert.rejects(f.actions.setAccountStatus(f.request({ accountId: "1000000003", status: "closed" })), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000003"].status, "active");
});

test("freezing the default receiver moves phone lookup to an active account and invalidates a pending debit", async () => {
  const f = setup();
  const challenge = await f.transactions.begin(f.request({ operation: { type: "transfer", sourceAccountId: "1000000001", destinationAccountId: "1000000002", amount: 100000 } }));
  const proof = await f.proof(challenge.challengeId);
  await f.actions.setAccountStatus(f.request({ accountId: "1000000001", status: "frozen" }));
  assert.equal(f.db.records["customerPhones/+84333123456"].accountId, "1000000003");
  assert.equal(f.db.records["accounts/1000000003"].defaultAccount, true);
  await assert.rejects(f.transactions.complete(proof), { code: "permission-denied" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 20000000);
});

test("chosen daily limits apply at begin and are rechecked before settlement", async () => {
  const f = setup();
  await f.actions.updateDailyLimit(f.request({ amount: 500000 }));
  const operation = { type: "transfer", sourceAccountId: "1000000001", destinationAccountId: "1000000002", amount: 600000 };
  await assert.rejects(f.transactions.begin(f.request({ operation })), { code: "resource-exhausted" });
  const challenge = await f.transactions.begin(f.request({ operation: { ...operation, amount: 100000 } }));
  const proof = await f.proof(challenge.challengeId);
  await f.actions.updateDailyLimit(f.request({ amount: 50000 }));
  await assert.rejects(f.transactions.complete(proof), { code: "resource-exhausted" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 20000000);
});

test("profile changes validate calendar dates and reject privilege or phone edits", async () => {
  const f = setup(), profile = { fullName: "Updated Customer", address: "Updated address", dateOfBirth: "2000-02-29" };
  await f.actions.updateCustomerProfile(f.request(profile));
  assert.equal(f.db.records["users/customer"].dateOfBirth.toMillis(), Date.parse("2000-02-29T00:00:00+07:00"));
  await assert.rejects(f.actions.updateCustomerProfile(f.request({ ...profile, dateOfBirth: "2000-02-30" })), { code: "invalid-argument" });
  await assert.rejects(f.actions.updateCustomerProfile(f.request({ ...profile, role: "officer" })), { code: "invalid-argument" });
  await assert.rejects(f.actions.updateCustomerProfile(f.request({ ...profile, phone: "+84900111222" })), { code: "invalid-argument" });
});

test("default-account updates leave one default, while both banking roles can change their own password", async () => {
  const f = setup();
  await f.actions.updateAccountPreferences(f.request({ accountId: "1000000003", nickname: "Savings", makeDefault: true }));
  assert.equal(f.db.records["accounts/1000000001"].defaultAccount, false);
  assert.equal(f.db.records["accounts/1000000003"].defaultAccount, true);
  await f.actions.changePassword(f.request({ password: "ChangedPassword#2026" }, "officer"));
  assert.equal(f.events[0].uid, "officer");
  const stale = f.request({ password: "ChangedPassword#2026" }); stale.auth.auth_time -= 301;
  await assert.rejects(f.actions.changePassword(stale), { code: "unauthenticated" });
  await f.actions.changePassword(f.request({ password: "ChangedPassword#2026" }));
  assert.equal(f.db.records["biometricLoginDevices/customer"].status, "revoked");
  assert.equal(f.events.length, 4);
});

test("sign-out revokes Firebase sessions and leaves the enrolled device usable for a fresh biometric sign-in", async () => {
  const f = setup();
  await f.actions.signOutEverywhere(f.request({}));
  assert.deepEqual(f.events, [{ revoked: "customer" }]);
  assert.equal(f.db.records["biometricLoginDevices/customer"].status, "active");
});
