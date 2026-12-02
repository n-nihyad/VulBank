const { test } = require("node:test");
const assert = require("node:assert/strict");
const { requireRecentPassword, requireBankingSession } = require("../../src/shared/validation");
const { MemoryStore } = require("../helpers/memory-store");
const fixture = require("../helpers/demo-fixture");

test("a fresh device custom-token login cannot authorize a password change", async () => {
  const f = fixture();
  const actions = require("../../src/accounts/customer-settings")({ ...f,
    auth: { updateUser: () => assert.fail("Password must not change"), revokeRefreshTokens: () => assert.fail("Session must not change") } });
  const request = f.request({ password: "ChangedPassword#2026" });
  request.auth.firebase.sign_in_provider = "custom";
  await assert.rejects(actions.changePassword(request), { code: "unauthenticated" });
  assert.equal(f.db.records["biometricLoginDevices/customer"].status, "active");
});

test("password confirmation rejects stale, future and missing authentication claims", () => {
  const time = 1000000;
  const request = (auth_time) => ({ auth: { uid: "customer", auth_time, firebase: { sign_in_provider: "password" } } });
  requireRecentPassword(request(time / 1000), time);
  for (const value of [undefined, NaN, 1, time / 1000 + 61]) {
    assert.throws(() => requireRecentPassword(request(value), time), { code: "unauthenticated" });
  }
});

test("banking sessions reject disabled profiles and tokens from the exact revocation second", async () => {
  const db = new MemoryStore({ "users/customer": { role: "customer", sessionRevokedAtSeconds: 1000 } });
  for (const auth_time of [999, 1000]) {
    await assert.rejects(requireBankingSession(db, { uid: "customer", auth_time }), { code: "unauthenticated" });
  }
  const claims = { uid: "customer", auth_time: 1001 };
  assert.equal(await requireBankingSession(db, claims), claims);
  db.records["users/customer"].disabled = true;
  await assert.rejects(requireBankingSession(db, claims), { code: "permission-denied" });
  await assert.rejects(requireBankingSession(db, { uid: "unknown", auth_time: 1001 }), { code: "permission-denied" });
});
