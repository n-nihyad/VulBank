const { test } = require("node:test");
const assert = require("node:assert/strict");
const ApiError = require("../../src/shared/api-error");
const createRouteHandler = require("../../src/branches/branch-routes");
const { MemoryStore } = require("../helpers/memory-store");

function fixture(routeFor) {
  const db = new MemoryStore({
    "users/customer": { role: "customer" },
    "users/disabled": { role: "customer", disabled: true },
    "branches/near": { name: "Near by air", type: "branch", latitude: 10.001, longitude: 106 },
    "branches/short": { name: "Short walking route", type: "branch", latitude: 10.002, longitude: 106 },
    "branches/atm": { name: "ATM", type: "atm", latitude: 10.0001, longitude: 106 },
    "branches/far": { name: "Far", type: "branch", latitude: 10.4, longitude: 106 },
  });
  const requests = [];
  const handler = createRouteHandler({ db, HttpsError: ApiError, key: () => "test", fetchRoute: async (url) => {
    const parameters = new URL(url).searchParams;
    const destination = parameters.get("waypoints").split("|")[1];
    requests.push(destination);
    assert.equal(parameters.get("mode"), "walk");
    assert.equal(parameters.get("type"), "short");
    return routeFor(destination);
  } });
  const search = (uid = "customer") => handler({ auth: { uid }, data: { latitude: 10, longitude: 106 } });
  return { search, requests };
}

function route(distance) {
  return { ok: true, json: async () => ({ features: [{ properties: { distance, time: 250, polyline5: "encoded" } }] }) };
}

test("walking directions compare nearby branches by route length and ignore ATMs", async () => {
  const f = fixture((destination) => route(destination === "10.001,106" ? 600 : 350));
  const recommended = await f.search();
  assert.equal(recommended.branchId, "short");
  assert.equal(recommended.distanceMeters, 350);
  assert.equal(recommended.branchesCompared, 2);
  assert.deepEqual(f.requests.sort(), ["10.001,106", "10.002,106"]);
  await assert.rejects(f.search(), { code: "resource-exhausted" });
  await assert.rejects(f.search("disabled"), { code: "permission-denied" });
});

test("walking directions report a provider failure rather than return a partial comparison", async () => {
  const f = fixture((destination) => destination === "10.001,106" ? route(600) : { ok: false });
  await assert.rejects(f.search(), { code: "unavailable" });
  assert.equal(f.requests.length, 2);
});
