const { test } = require("node:test");
const assert = require("node:assert/strict");
const { classify } = require("../../src/chatbot/chatbot");
const { accountTerms } = require("../../src/accounts/account-terms");
const createRouteHandler = require("../../src/branches/branch-routes");
const { MemoryStore } = require("../helpers/memory-store");

test("Vietnamese chatbot resolves exact services and current-month history", () => {
  for (const [text, expected] of [
    ["Cho tôi xem giao dịch tháng này", "vulbank://accounts/history?currentMonth=true"],
    ["toi muon nap tien dien thoai", "vulbank://utilities/pay?service=phone_topup"],
    ["Thanh toán tiền nước", "vulbank://utilities/pay?service=water"],
    ["pay electricity bill this month", "vulbank://utilities/pay?service=electricity"],
    ["Find a branch near me", "vulbank://branches"],
    ["chuyen tien cho ban", "vulbank://transfer"],
  ]) assert.equal(classify(text).deepLink, expected);
});
test("chatbot does not invent a balance or route for an unknown request", () => {
  assert.equal(classify("calculate quantum mechanics").deepLink, null);
});
test("additional account validation covers saving and mortgage terms", () => {
  const fail = (message) => new Error(message);
  assert.equal(accountTerms({ accountType: "saving", initialDeposit: 1000 }, fail).interestRate, 0);
  assert.throws(() => accountTerms({ accountType: "checking", initialDeposit: -1 }, fail));
  assert.throws(() => accountTerms({ accountType: "mortgage", principal: 10, remainingBalance: 20,
    installmentAmount: 1, termMonths: 12, installmentFrequency: "monthly" }, fail));
  assert.equal(accountTerms({ accountType: "mortgage", principal: 1000, remainingBalance: 500,
    installmentAmount: 100, termMonths: 12, installmentFrequency: "biweekly" }, fail).installmentFrequency, "biweekly");
});
function routeFixture(overrides = {}, extraBranches = []) {
  const branches = [{ id: "near", name: "Near", latitude: 10, longitude: 106.001 },
    { id: "far", name: "Far", latitude: 10, longitude: 106.002 }, ...extraBranches];
  const db = new MemoryStore({
    "users/customer": { role: "customer" },
    ...Object.fromEntries(branches.map(({ id, ...branch }) => ["branches/" + id, branch])),
  });
  class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  const handler = createRouteHandler({ db, HttpsError, key: () => "test-key", fetchRoute: async (url) => {
    const params = new URL(url).searchParams;
    assert.equal(params.get("mode"), "walk");
    assert.equal(params.get("type"), "short");
    assert.equal(params.get("units"), "metric");
    assert.equal(params.get("details"), "polyline5");
    const longitude = Number(params.get("waypoints").split("|")[1].split(",")[1]);
    return { ok: true, json: async () => ({ features: [{ properties: {
      distance: longitude === 106.001 ? 1000 : 300, time: 100, polyline5: "test-polyline",
    } }] }) };
  }, ...overrides });
  return { handler, request: { auth: { uid: "customer" }, data: { latitude: 10, longitude: 106 } } };
}
test("nearest branch compares actual walking routes instead of straight-line distance", async () => {
  const f = routeFixture(); const result = await f.handler(f.request);
  assert.equal(result.branchId, "far"); assert.equal(result.branchesCompared, 2);
});
test("nearby branches are found after more than 50 distant records", async () => {
  const distant = Array.from({ length: 55 }, (_, index) => ({
    id: "a-" + index, latitude: 11, longitude: 106,
  }));
  const f = routeFixture({}, distant);
  const result = await f.handler(f.request);
  assert.equal(result.branchId, "far");
  assert.equal(result.branchesCompared, 2);
});
test("routes reject missing credentials, invalid coordinates and anonymous requests", async () => {
  const f = routeFixture({ key: () => "" });
  await assert.rejects(f.handler(f.request), { code: "failed-precondition" });
  await assert.rejects(f.handler({ ...f.request, data: { latitude: 999, longitude: 0 } }), { code: "invalid-argument" });
  await assert.rejects(f.handler({ data: f.request.data }), { code: "unauthenticated" });
  await assert.rejects(f.handler({ ...f.request, auth: { uid: "unprovisioned" } }), { code: "permission-denied" });
});
test("failed route comparisons do not claim a shortest result", async () => {
  const f = routeFixture({ fetchRoute: async () => { throw new Error("Offline"); } });
  await assert.rejects(f.handler(f.request), { code: "unavailable" });
});
