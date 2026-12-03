const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MemoryStore, TestTimestamp } = require("../helpers/memory-store");
const { frames } = require("../helpers/liveness-fixture");
const { evidence, photo } = require("../helpers/identity-fixture");
const ApiError = require("../../src/shared/api-error");
const createFace = require("../../src/identity/face-verification");

test("onboarding requires an officer ID check and both photos, then stores the enrollment photo", async () => {
  const db = new MemoryStore({ "users/officer": { role: "officer" } }), calls = [];
  let saved;
  const actions = require("../../src/accounts/account-actions")({
    db, FieldValue: { serverTimestamp: () => 1700 },
    storage: { saveImage: async (path, image) => { calls.push("storage"); saved = { path, image }; } },
    auth: { createUser: async () => { calls.push("auth"); return { uid: "created" }; } },
  });
  const request = (fields = {}) => ({ auth: { uid: "officer" }, data: { ...evidence, email: "fresh@example.test",
    fullName: "Test Customer", phone: "0333123456", accountType: "checking", ...fields } });
  await assert.rejects(actions.createCustomer(request({ documentChecked: false })), { code: "failed-precondition" });
  await assert.rejects(actions.createCustomer(request({ documentImage: "aW52YWxpZA==" })), { code: "invalid-argument" });
  await assert.rejects(actions.createCustomer(request({ faceImage: "aW52YWxpZA==" })), { code: "invalid-argument" });
  assert.deepEqual(calls, []);
  assert.deepEqual(Object.keys(db.records), ["users/officer"]);
  const result = await actions.createCustomer(request());
  assert.deepEqual(calls, ["storage", "auth"]);
  assert.equal(result.ekycStatus, "verified");
  assert.equal(db.records["users/created"].ekycReferencePhotoPath, saved.path);
  assert.equal(saved.image.bytes.toString("base64"), evidence.faceImage);
  assert.equal(db.records[`accounts/${result.accountId}`].ownerId, "created");
});

test("Face Service request sends the reference and server challenge with the ordered frames", async () => {
  let verified = true;
  const candidate = createFace.decodeImage(photo(23)), reference = createFace.decodeImage(photo(52));
  const actions = ["turn_left", "look_up", "turn_right"], samples = [{ at: 0, bytes: candidate.bytes }];
  const client = createFace({ url: "http://127.0.0.1:8000", key: "integration-test-key-at-least-32-characters",
    storage: { readImage: async (path) => { assert.equal(path, "registered"); return reference; } },
    fetcher: async (url, options) => {
      assert.equal(url.pathname, "/v1/verify-live");
      assert.equal(options.method, "POST");
      assert.ok(options.headers["X-Service-API-Key"].startsWith("integration-test"));
      assert.deepEqual(Buffer.from(await options.body.get("reference_image").arrayBuffer()), reference.bytes);
      assert.equal(options.body.has("candidate_image"), false);
      assert.deepEqual(JSON.parse(options.body.get("challenge")), { actions, times: [0] });
      assert.deepEqual(Buffer.from(await options.body.get("frames").arrayBuffer()), candidate.bytes);
      return { ok: true, json: async () => ({ verified }) };
    } });
  await client.verifyRegistered("registered", { actions, samples });
  verified = false;
  await assert.rejects(client.verifyRegistered("registered", { actions, samples }), { code: "failed-precondition" });
});

test("phone change is verified automatically, keeps recipient routing and retries a partial Auth update", async () => {
  let time = 300_000, phoneAuth = "+84333123456", writes = 0, match = false;
  const db = new MemoryStore({
    "users/customer": { role: "customer", phone: phoneAuth, ekycReferencePhotoPath: "registered" },
    "customerPhones/+84333123456": { uid: "customer", phone: phoneAuth, accountId: "1000000001", accountType: "checking" },
  });
  const transaction = db.runTransaction.bind(db);
  const change = require("../../src/accounts/change-phone")({ db, Timestamp: TestTimestamp,
    FieldValue: { serverTimestamp: () => 1700 }, now: () => time,
    face: { verifyRegistered: async (path) => {
      assert.equal(path, "registered");
      if (!match) throw new ApiError("failed-precondition", "Face mismatch");
    } }, auth: {
      getUser: async () => ({ phoneNumber: phoneAuth }),
      updateUser: async (_uid, { phoneNumber }) => {
        phoneAuth = phoneNumber;
        if (++writes === 1) db.runTransaction = () => {
          db.runTransaction = transaction;
          return Promise.reject(new Error("temporary Firestore failure"));
        };
      },
    } });
  const request = { auth: { uid: "customer" }, data: { phone: "0901234567" } };
  async function proof() {
    const { attemptId } = await change.begin(request);
    time += 11_000;
    return { ...request, data: { ...request.data, attemptId, frames: frames() } };
  }
  const first = await proof();
  await assert.rejects(change.change({ ...first, data: { ...first.data, phone: "0912345678" } }), { code: "permission-denied" });
  await assert.rejects(change.change(first), { code: "failed-precondition" });
  assert.equal(writes, 0);
  match = true; time += 2000;
  await assert.rejects(change.change(await proof()), { code: "unavailable" });
  assert.notEqual(db.records["users/customer"].phone, phoneAuth);
  time += 2000;
  assert.deepEqual(await change.change(await proof()), { phone: "+84901234567" });
  assert.equal(writes, 1);
  assert.equal(db.records["users/customer"].phone, phoneAuth);
  assert.equal(db.records["customerPhones/+84333123456"], undefined);
  assert.equal(db.records["customerPhones/+84901234567"].accountId, "1000000001");
  assert.equal(db.records["phoneChangeReservations/+84901234567"], undefined);
});
