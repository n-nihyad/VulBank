const { test } = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("../helpers/demo-fixture");
const createAccess = require("../../src/accounts/customer-access");
const { requireBankingSession } = require("../../src/shared/validation");

test("customer locks revoke banking sessions and device proofs; unlocking does not revive old sessions", async () => {
  const f = fixture(), events = [];
  const actions = createAccess({ ...f, auth: { updateUser: async (uid, fields) => events.push({ uid, ...fields }), revokeRefreshTokens: async (uid) => events.push({ revoked: uid }) } });
  const data = { customerUid: "customer", disabled: true, reason: "Customer requested lock" };
  await assert.rejects(actions.setCustomerAccess(f.request(data)), { code: "permission-denied" });
  await actions.setCustomerAccess(f.request(data, "officer"));
  assert.equal(f.db.records["users/customer"].disabled, true);
  assert.equal(f.db.records["biometricLoginDevices/customer"].status, "revoked");
  await assert.rejects(requireBankingSession(f.db, f.request().auth), { code: "permission-denied" });
  await actions.setCustomerAccess(f.request({ ...data, disabled: false }, "officer"));
  await assert.rejects(requireBankingSession(f.db, f.request().auth), { code: "unauthenticated" });
  f.advance(1000); await requireBankingSession(f.db, f.request().auth);
  assert.equal(events.length, 4);
});
test("a provider failure during locking leaves database access denied", async () => {
  const f = fixture();
  const actions = createAccess({ ...f, auth: { updateUser: async () => { throw new Error("Provider unavailable"); } } });
  await assert.rejects(actions.setCustomerAccess(f.request({ customerUid: "customer", disabled: true, reason: "Emergency access lock" }, "officer")));
  assert.equal(f.db.records["users/customer"].disabled, true);
});
test("server password policy rejects weak initial passwords", () => {
  const policy = require("../../src/shared/password-policy");
  for (const value of ["123456", "longlowercasepassword", "NoSpecialChar123", "NOLOWERCASE#12", "NoDigitsHere#"]) assert.throws(() => policy(value), { code: "invalid-argument" });
  assert.equal(policy("StrongPassword#2026"), "StrongPassword#2026");
});
