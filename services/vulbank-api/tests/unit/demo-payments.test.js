const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fixture = require("../helpers/demo-fixture");

test("bill quotes are server-priced, recorded once, and paying the same bill through another order fails", async () => {
  const f = fixture(); const order = await f.quote("electricity");
  const second = await f.quote("electricity");
  const before = f.db.records["accounts/1000000001"].balance;
  const result = await f.pay(order);
  assert.equal(f.db.records["accounts/1000000001"].balance, before - order.amount);
  assert.equal(f.db.records[`serviceOrders/${order.orderId}`].status, "paid");
  assert.equal(f.db.records[`bills/${result.transactionId}`].status, "paid");
  f.advance(10000);
  await assert.rejects(f.pay(second), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000001"].balance, before - order.amount);
});
test("the client cannot override a bill quote total or use another customer's order", async () => {
  const f = fixture(); const order = await f.quote("water");
  const operation = { type: "bill_payment", sourceAccountId: "1000000001", amount: 1,
    billerType: "water", billerCustomerCode: "CUSTOMER01", serviceOrderId: order.orderId };
  await assert.rejects(f.transactions.begin(f.request({ operation })), { code: "failed-precondition" });
  await assert.rejects(f.services.actions.getServiceOrder(f.request({ orderId: order.orderId }, "other")), { code: "permission-denied" });
});
test("a provider invoice is shared across customers and case variations cannot pay it twice", async () => {
  const f = fixture(), first = await f.quote("water", { values: { provider: "0", code: "customer01" } });
  const second = await f.services.actions.quoteServiceOrder(f.request({ service: "water", catalogVersion: 1,
    requestId: crypto.randomUUID(), values: { provider: "0", code: "CUSTOMER01" } }, "other"));
  assert.equal(first.amount, second.amount);
  await f.pay(first);
  await assert.rejects(f.services.actions.quoteServiceOrder(f.request({ service: "water", catalogVersion: 1,
    requestId: crypto.randomUUID(), values: { provider: "0", code: "CUSTOMER01" } }, "other")), { code: "failed-precondition" });
});
test("phone top-up is stored in the database and rejects unsupported denominations", async () => {
  const f = fixture(); const order = await f.quote("phone_topup", { amount: 50000 });
  const result = await f.pay(order);
  assert.equal(f.db.records[`topups/${result.transactionId}`].phone, "+84333123456");
  await assert.rejects(f.quote("phone_topup", { amount: 12345 }), { code: "invalid-argument" });
});
const contacts = { name: "Demo Customer", contact_phone: "0333123456", email: "demo@example.test", address: "Demo delivery address" };
test("flight, hotel and ecommerce bookings are fulfilled and stored after System OTP", async () => {
  for (const [service, values] of [
    ["flight", { ...contacts, from: "0", to: "1", count: "0", cabin: "0", departure: String(Date.UTC(2026, 10, 27)) }],
    ["hotel", { ...contacts, city: "0", room: "0", checkin: String(Date.UTC(2026, 10, 27)), checkout: String(Date.UTC(2026, 10, 29)) }],
    ["ecommerce", { ...contacts, category: "0", quantity: "0" }],
  ]) {
    const f = fixture(), order = await f.quote(service, { values, option: 0 });
    const result = await f.pay(order);
    assert.equal(f.db.records[`bookings/${result.transactionId}`].status, "confirmed");
    assert.equal(f.db.records[`serviceOrders/${order.orderId}`].transactionId, result.transactionId);
  }
});
test("two movie orders cannot sell the same seat twice", async () => {
  const f = fixture(); const values = { ...contacts, movie: "0", provider: "0", seats: "A1", show_date: String(Date.UTC(2026, 10, 27)) };
  const first = await f.quote("movie", { values }), second = await f.quote("movie", { values });
  await f.pay(first); f.advance(10000);
  await assert.rejects(f.pay(second), { code: "failed-precondition" });
  assert.equal(Object.keys(f.db.records).filter((key) => key.startsWith("bookings/")).length, 1);
});
test("external demo transfers resolve only configured recipients and settle once", async () => {
  const f = fixture();
  const target = await f.operations.actions.lookupRecipient(f.request({ identifier: "9704220001", bank: "MB" }));
  assert.equal(target.environment, "demo");
  const challenge = await f.transactions.begin(f.request({ operation: { type: "transfer", sourceAccountId: "1000000001",
    destinationAccountNumber: "9704220001", destinationBankName: "MB", amount: 100000 } }));
  const proof = await f.proof(challenge.challengeId);
  await f.transactions.complete(proof);
  await assert.rejects(f.transactions.complete(proof), { code: "failed-precondition" });
  assert.equal(f.db.records["demoBankRecipients/MB_9704220001"].balance, 100000);
  assert.equal(f.db.records["accounts/1000000001"].balance, 19900000);
  assert.equal(Object.keys(f.db.records).filter((key) => key.startsWith("notifications/")).length, 1);
});
test("cash deposits credit once and record a traceable paper receipt and audit atomically", async () => {
  const f = fixture();
  const data = { accountId: "1000000001", customerUid: "customer", amount: 1000000,
    cashReceived: true, receiptNumber: "NT-2026-000001", note: "Cash received with a paper receipt" };
  const [first, retry] = await Promise.all([
    f.cashDeposits.postCashDeposit(f.request(data, "officer")), f.cashDeposits.postCashDeposit(f.request(data, "officer")),
  ]);
  assert.equal(first.cashRequestId, retry.cashRequestId);
  assert.equal(f.db.records["accounts/1000000001"].balance, 20000000);
  const challenge = await f.transactions.begin(f.request({ operation: { type: "deposit", fundingMethod: "cash",
    sourceAccountId: data.accountId, amount: data.amount, cashRequestId: first.cashRequestId } }));
  const proof = await f.proof(challenge.challengeId);
  await f.transactions.complete(proof);
  await assert.rejects(f.transactions.complete(proof), { code: "failed-precondition" });
  assert.equal(f.db.records["accounts/1000000001"].balance, 21000000);
  const audit = f.db.records[`accountAudits/${challenge.challengeId}`];
  assert.equal(audit.officerId, "officer"); assert.equal(audit.receiptNumber, data.receiptNumber);
  assert.equal(audit.balanceBefore, 20000000); assert.equal(audit.balanceAfter, 21000000);
  assert.equal(f.db.records[`transactions/${challenge.challengeId}`].fundingMethod, "cash");
  await assert.rejects(f.cashDeposits.postCashDeposit(f.request({ ...data, amount: 2000000 }, "officer")), { code: "already-exists" });
});
