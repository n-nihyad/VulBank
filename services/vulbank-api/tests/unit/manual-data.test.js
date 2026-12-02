const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { MemoryStore, TestTimestamp } = require("../helpers/memory-store");
const data = require("../../data/firestore-manual-data.json");

function timestampValues(value) {
  if (Array.isArray(value)) return value.map(timestampValues);
  if (value && typeof value === "object") {
    if (Object.hasOwn(value, "$timestamp")) return TestTimestamp.fromMillis(Date.parse(value.$timestamp));
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, timestampValues(child)]));
  }
  return value;
}

async function fixture() {
  let time = Date.parse(data.generatedAt);
  const records = Object.fromEntries(Object.entries(data.collections).flatMap(([collection, documents]) =>
    Object.entries(documents).map(([id, fields]) => [`${collection}/${id}`, timestampValues(fields)])));
  const db = new MemoryStore(records);
  // These service scenarios start after customers have registered their original photo.
  // Initial import data itself must never contain fabricated identity verification.
  for (const profile of Object.values(db.records)) {
    if (profile.role === "customer") {
      profile.ekycStatus = "verified";
      profile.ekycReferencePhotoPath = `ekyc/${profile.uid}/00000000-0000-4000-8000-000000000000/face.jpg`;
    }
  }
  const config = { users: Object.values(data.collections.users).map((user) => ({ ...user,
    accounts: Object.values(data.collections.accounts).filter((account) => account.ownerId === user.uid) })) };
  const FieldValue = { serverTimestamp: () => new TestTimestamp(time) };
  const options = { db, config, now: () => time };
  const result = { scenarios: data.scenarios };
  const catalog = require("../../src/demo/catalog")({ db, FieldValue });
  const services = require("../../src/demo/services")({ db, FieldValue, Timestamp: TestTimestamp, catalog, now: () => time });
  const payments = require("../../src/demo/payments")({ db, FieldValue, catalog, services });
  const request = (data, uid = config.users[1].uid) => ({ auth: { uid, auth_time: Math.floor(time / 1000) }, data });
  const dateValue = String(Date.parse(`${result.scenarios.dates.showDate}T00:00:00+07:00`));
  const quote = (service, extra = {}, values = {}) => services.actions.quoteServiceOrder(request({ service, catalogVersion: 1,
    requestId: crypto.randomUUID(), values: { name: "Demo Contact", email: config.users[1].email, contact_phone: config.users[1].phone, ...values }, ...extra }));
  return { ...options, result, config, request, dateValue, quote, payments, services };
}

test("manual cloud invoices are used by bill lookup and prior-paid bills cannot be paid again", async () => {
  const f = await fixture(), invoices = f.result.scenarios.invoices.filter((row) => row.email === f.config.users[1].email);
  for (const invoice of invoices) {
    const lookup = () => f.quote(invoice.service, {}, { provider: "0", code: invoice.customerCode });
    if (invoice.status === "unpaid") assert.equal((await lookup()).amount, invoice.amount);
    else await assert.rejects(lookup(), { code: "failed-precondition" });
  }
  assert.equal(Object.keys(f.db.records).filter((key) => key.startsWith("transactions/")).length, 0);
  assert.equal(f.db.records["accounts/8100000001"].balance, 30000000);
});

test("manual cloud inventory constrains movie seats, flight capacity, room nights and stock", async () => {
  const f = await fixture();
  const movie = { movie: "0", provider: "0", show_date: f.dateValue, seats: "A1" };
  const seats = await f.services.actions.getServiceAvailability(f.request({ service: "movie", option: 1, values: movie }));
  assert.deepEqual(seats.unavailableSeats, ["A1", "A2"]);
  await assert.rejects(f.quote("movie", { option: 1 }, movie), { code: "failed-precondition" });
  assert.equal((await f.quote("movie", { option: 1 }, { ...movie, seats: "A3" })).amount, 95000);
  const flight = { departure: f.dateValue, from: "0", to: "1", cabin: "0", count: "0" };
  assert.equal((await f.quote("flight", { option: 0 }, flight)).amount, 1250000);
  await assert.rejects(f.quote("flight", { option: 0 }, { ...flight, count: "1" }), { code: "failed-precondition" });
  await assert.rejects(f.quote("flight", { option: 1 }, flight), { code: "failed-precondition" });
  const hotel = { checkin: f.dateValue, checkout: String(Date.parse(`${f.result.scenarios.dates.checkout}T00:00:00+07:00`)), city: "0", room: "0", guests: "1" };
  assert.equal((await f.quote("hotel", { option: 0 }, hotel)).amount, 1300000);
  await assert.rejects(f.quote("hotel", { option: 1 }, hotel), { code: "failed-precondition" });
  const shopping = { address: "Demo address", category: "0", quantity: "1" };
  assert.equal((await f.quote("ecommerce", { option: 1 }, shopping)).amount, 298000);
  await assert.rejects(f.quote("ecommerce", { option: 1 }, { ...shopping, quantity: "2" }), { code: "failed-precondition" });
  await assert.rejects(f.quote("ecommerce", { option: 2 }, shopping), { code: "failed-precondition" });
});

test("manual cloud phone and account recipients match the app receiving QR", async () => {
  const f = await fixture();
  for (let index = 1; index < f.config.users.length; index++) {
    const user = f.config.users[index], reference = f.result.scenarios.recipients[index - 1];
    const qr = await f.payments.actions.createTransferQr(f.request({ accountId: reference.accountNumber }, user.uid));
    assert.equal(qr.qrPayload, reference.qrPayload);
    for (const identifier of [reference.phone, reference.accountNumber]) {
      const recipient = await f.payments.actions.lookupRecipient(f.request({ identifier }));
      assert.equal(recipient.accountId, reference.accountNumber); assert.equal(recipient.recipientName, user.fullName);
    }
  }
});

