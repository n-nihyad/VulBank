const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { MemoryStore, TestTimestamp } = require("../helpers/memory-store");
const deviceKey = require("../../src/identity/device-key");

function fixture() {
  let time = 1_000_000, disabled = false;
  const keys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const deviceId = deviceKey.deviceId(publicKey), issued = [];
  const db = new MemoryStore({ "users/customer": { role: "customer" }, "biometricLoginDevices/customer": {
    publicKey, deviceId, registrationId: "enrollment-1", status: "active",
  } });
  const actions = require("../../src/identity/device-login")({ db, Timestamp: TestTimestamp,
    FieldValue: { serverTimestamp: () => new TestTimestamp(time) }, now: () => time,
    auth: { getUser: async () => ({ disabled }), createCustomToken: async (uid) => { issued.push(uid); return "custom-token"; } } });
  const request = (data) => ({ data });
  const begin = () => actions.begin(request({ uid: "customer", deviceId }));
  const proof = (challenge, payload = challenge.payload) => request({ challengeId: challenge.challengeId,
    signature: crypto.sign("sha256", Buffer.from(payload), keys.privateKey).toString("base64") });
  return { actions, begin, proof, db, issued, advance: (ms) => { time += ms; }, disable: () => { disabled = true; } };
}

test("device sign-in requires a purpose-bound signature and consumes each login nonce once", async () => {
  const f = fixture(), challenge = await f.begin();
  assert.equal(JSON.parse(challenge.payload).purpose, "VULBANK-DEVICE-LOGIN-v1");
  await assert.rejects(f.actions.complete(f.proof(challenge, challenge.payload.replace("LOGIN", "OTP"))), { code: "permission-denied" });
  const proof = f.proof(challenge);
  const results = await Promise.allSettled([f.actions.complete(proof), f.actions.complete(proof)]);
  assert.equal(results.filter((row) => row.status === "fulfilled").length, 1);
  assert.deepEqual(f.issued, ["customer"]);
});
test("expired, revoked, replaced and disabled devices cannot sign in", async () => {
  for (const mutate of [
    (f) => f.advance(120000),
    (f) => { f.db.records["biometricLoginDevices/customer"].status = "revoked"; },
    (f) => { f.db.records["biometricLoginDevices/customer"].registrationId = "enrollment-2"; },
    (f) => f.disable(),
  ]) {
    const f = fixture(), challenge = await f.begin(); mutate(f);
    await assert.rejects(f.actions.complete(f.proof(challenge)), { code: "permission-denied" });
    assert.equal(f.issued.length, 0);
  }
});
test("login requests are throttled and five invalid proofs lock the nonce", async () => {
  const f = fixture(), challenge = await f.begin();
  await assert.rejects(f.begin(), { code: "resource-exhausted" });
  for (let i = 0; i < 5; i++) await assert.rejects(f.actions.complete(f.proof(challenge, "wrong payload")), { code: "permission-denied" });
  assert.equal(f.db.records[`deviceLoginChallenges/${challenge.challengeId}`].state, "locked");
  await assert.rejects(f.actions.complete(f.proof(challenge)), { code: "permission-denied" });
});
