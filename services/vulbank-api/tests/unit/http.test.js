const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const createApp = require("../../src/http");
const ApiError = require("../../src/shared/api-error");
const createAccountActions = require("../../src/accounts/account-actions");
const { MemoryStore } = require("../helpers/memory-store");

async function fixture(t, options = {}) {
  const checks = [], calls = [];
  const app = createApp({
    actions: { inspect: async (request) => { calls.push(request); return { uid: request.auth.uid, value: request.data.value }; } },
    verifyIdToken: async (token, revoked) => {
      checks.push({ token, revoked });
      if (token !== "valid") throw new Error("Revoked or invalid token");
      return { uid: "customer" };
    },
    verifyAppCheck: async (token) => { if (token !== "app-check") throw new Error("Invalid attestation"); },
    ipn: (_request, response) => response.json({ RspCode: "97" }), ...options,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = (action, data = {}, headers = {}) => fetch(`${url}/api/banking/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer valid",
      "X-Firebase-AppCheck": "app-check", ...headers }, body: typeof data === "string" ? data : JSON.stringify(data),
  });
  return { url, post, checks, calls };
}

test("HTTP: health is public, banking rejects missing auth and checks revoked tokens", async (t) => {
  const f = await fixture(t);
  assert.equal((await fetch(`${f.url}/health`)).status, 200);
  assert.equal((await f.post("inspect", {}, { Authorization: "" })).status, 401);
  assert.equal((await f.post("inspect", {}, { Authorization: "Bearer revoked" })).status, 401);
  assert.equal(f.checks[0].revoked, true);
  assert.equal(f.calls.length, 0);
});
test("HTTP: missing or invalid App Check cannot reach business handlers", async (t) => {
  const f = await fixture(t);
  for (const check of ["", "bad"]) assert.equal((await f.post("inspect", {}, { "X-Firebase-AppCheck": check })).status, 401);
  assert.equal(f.calls.length, 0);
});
test("HTTP: JSON contract preserves authenticated identity, errors and no-store headers", async (t) => {
  const f = await fixture(t, { actions: { inspect: async (request) => ({ uid: request.auth.uid, value: request.data.value }),
    denied: async () => { throw new ApiError("permission-denied", "Officer access is required."); } } });
  const response = await f.post("inspect", { value: 42, uid: "attacker" });
  assert.deepEqual(await response.json(), { data: { uid: "customer", value: 42 } });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-powered-by"), null);
  const denied = await f.post("denied");
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, "permission-denied");
});
test("HTTP: malformed, oversized, non-object and inherited action requests are rejected", async (t) => {
  const f = await fixture(t);
  for (const body of ["{", "[]", JSON.stringify({ value: "a".repeat(70000) })]) {
    assert.equal((await f.post("inspect", body)).status, 400);
  }
  assert.equal((await f.post("constructor")).status, 404);
  assert.equal((await f.post("__proto__")).status, 404);
  assert.equal(f.calls.length, 0);
});
test("HTTP: customer role cannot create another customer", async (t) => {
  const db = new MemoryStore({ "users/customer": { role: "customer" } });
  const actions = createAccountActions({ db, auth: { createUser: () => assert.fail("Unexpected Auth mutation") }, FieldValue: {} });
  const f = await fixture(t, { actions });
  const response = await f.post("createCustomer", { email: "someone@example.test" });
  assert.equal(response.status, 403);
});
test("HTTP: VNPay callback is public but unsigned callback is not a settlement", async (t) => {
  const f = await fixture(t);
  const response = await fetch(`${f.url}/api/payments/vnpay/ipn?vnp_Amount=1&vnp_Amount=2`);
  assert.deepEqual(await response.json(), { RspCode: "97" });
  assert.equal(f.calls.length, 0);
});

test("HTTP device sign-in is App Check protected, accepts no banking actions and does not require an existing Firebase session", async (t) => {
  let calls = 0;
  const app = createApp({ actions: {}, verifyIdToken: () => assert.fail("Unexpected Firebase session check"),
    verifyAppCheck: async (token) => { if (token !== "valid-app") throw new Error(); },
    deviceLogin: { begin: async () => { calls++; return { challengeId: "test" }; } }, ipn: () => {} });
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const post = (action, token) => fetch(`http://127.0.0.1:${server.address().port}/api/device-login/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Firebase-AppCheck": token }, body: "{}",
  });
  assert.equal((await post("begin", "")).status, 401);
  assert.equal((await post("begin", "bad")).status, 401);
  assert.equal((await post("begin", "valid-app")).status, 200);
  assert.equal((await post("createCustomer", "valid-app")).status, 404);
  assert.equal((await post("constructor", "valid-app")).status, 404);
  assert.equal(calls, 1);
});
