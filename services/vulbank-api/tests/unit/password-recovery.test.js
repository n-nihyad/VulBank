const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MemoryStore, TestTimestamp } = require("../helpers/memory-store");
const { photo } = require("../helpers/identity-fixture");
const ApiError = require("../../src/shared/api-error");

function fixture() {
  let now = 1_000_000, match = true;
  const db = new MemoryStore({ "users/customer": { role: "customer", email: "customer@example.test", ekycReferencePhotoPath: "enrolled" },
    "biometricLoginDevices/customer": { status: "active" } });
  const writes = [], revoked = [];
  const service = require("../../src/identity/password-recovery")({ db, Timestamp: TestTimestamp,
    FieldValue: { serverTimestamp: () => new TestTimestamp(now) }, now: () => now,
    face: { verifyRegistered: async (path) => {
      assert.equal(path, "enrolled");
      if (!match) throw new ApiError("failed-precondition", "Face mismatch");
    } },
    auth: { getUserByEmail: async () => ({ uid: "customer" }),
      updateUser: async (uid, patch) => writes.push({ uid, ...patch }),
      revokeRefreshTokens: async uid => revoked.push(uid) } });
  const begin = () => service.begin({ data: { email: "customer@example.test" } });
  const verify = recoveryId => service.verify({ data: { recoveryId, faceImage: photo(2) } });
  const complete = resetToken => service.complete({ data: { resetToken, password: "ChangedPassword#2034" } });
  return { db, writes, revoked, begin, verify, complete, setMatch: value => { match = value; }, advance: ms => { now += ms; } };
}

test("only a fresh successful face match grants an in-app reset; both challenge and reset token are single use", async () => {
  const f = fixture(), { recoveryId } = await f.begin();
  f.setMatch(false);
  await assert.rejects(f.verify(recoveryId), { code: "failed-precondition" });
  await assert.rejects(f.complete(recoveryId), { code: "permission-denied" });
  assert.equal(f.writes.length, 0);
  f.setMatch(true);
  const { resetToken } = await f.verify(recoveryId);
  assert.ok(!JSON.stringify(f.db.records).includes(resetToken));
  await assert.rejects(f.verify(recoveryId), { code: "permission-denied" });
  const attempts = await Promise.allSettled([f.complete(resetToken), f.complete(resetToken)]);
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.revoked, ["customer"]);
  assert.equal(f.db.records["biometricLoginDevices/customer"].status, "revoked");
});

test("an expired or superseded reset grant cannot change the password", async () => {
  const f = fixture();
  const first = await f.begin(), firstGrant = await f.verify(first.recoveryId);
  f.advance(10_000);
  const second = await f.begin(), secondGrant = await f.verify(second.recoveryId);
  await assert.rejects(f.complete(firstGrant.resetToken), { code: "permission-denied" });
  f.advance(300_000);
  await assert.rejects(f.complete(secondGrant.resetToken), { code: "permission-denied" });
  assert.equal(f.writes.length, 0);
});
