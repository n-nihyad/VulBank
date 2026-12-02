const { test } = require("node:test");
const assert = require("node:assert/strict");
const createNumbers = require("../../src/accounts/account-numbers");
const createActions = require("../../src/accounts/account-actions");
const { MemoryStore } = require("../helpers/memory-store");

function allocate(numbers, balance = 0) {
  return numbers.create(async (transaction, number, ref) => {
    transaction.create(ref, { accountId: number, accountNumber: number, balance });
  });
}

test("new account document IDs are 10-digit strings and match the public account number", async () => {
  const db = new MemoryStore();
  const numbers = createNumbers({ db });
  const issued = new Set();
  for (let i = 0; i < 100; i++) {
    const result = await allocate(numbers);
    assert.match(result.accountId, /^[1-9]\d{9}$/);
    assert.equal(result.accountNumber, result.accountId);
    assert.equal(db.records[`accounts/${result.accountId}`].accountId, result.accountId);
    issued.add(result.accountId);
  }
  assert.equal(issued.size, 100);
});

test("a collision retries without overwriting the existing account or running its creation callback", async () => {
  const db = new MemoryStore({ "accounts/1234567890": { balance: 7000 } });
  const candidates = ["1234567890", "2345678901"];
  const result = await allocate(createNumbers({ db, generate: () => candidates.shift() }), 500);
  assert.equal(result.accountId, "2345678901");
  assert.equal(db.records["accounts/1234567890"].balance, 7000);
  assert.equal(db.records["accounts/2345678901"].balance, 500);
});

test("concurrent openings proposing the same number end with different accounts", async () => {
  const db = new MemoryStore();
  const candidates = ["1234567890", "1234567890", "2345678901"];
  const numbers = createNumbers({ db, generate: () => candidates.shift() });
  const results = await Promise.all([allocate(numbers, 100), allocate(numbers, 200)]);
  assert.notEqual(results[0].accountId, results[1].accountId);
  assert.equal(Object.keys(db.records).length, 2);
  assert.equal(db.records[`accounts/${results[0].accountId}`].balance, 100);
  assert.equal(db.records[`accounts/${results[1].accountId}`].balance, 200);
});

test("allocation failure leaves no partial account or audit writes", async () => {
  const db = new MemoryStore({ "accounts/1234567890": { balance: 7000 } });
  await assert.rejects(allocate(createNumbers({ db, generate: () => "1234567890" })), { code: "resource-exhausted" });
  assert.deepEqual(db.records, { "accounts/1234567890": { balance: 7000 } });
  await assert.rejects(allocate(createNumbers({ db, generate: () => "letters" })), { code: "internal" });
  const fresh = createNumbers({ db, generate: () => "2345678901" });
  await assert.rejects(fresh.create(async (transaction, _number, ref) => {
    transaction.create(ref, { balance: 10 }); throw new Error("Opening failed");
  }));
  assert.equal(db.records["accounts/2345678901"], undefined);
});

const { evidence, faceStorage } = require("../helpers/identity-fixture");

function fixture() {
  const db = new MemoryStore({ "users/officer": { role: "officer" }, "users/customer": { role: "customer" } });
  const deleted = [];
  let sequence = 1234567890;
  const actions = createActions({ db, auth: {
    createUser: async () => ({ uid: "new-customer" }), deleteUser: async (uid) => deleted.push(uid),
  }, ...faceStorage, FieldValue: { serverTimestamp: () => "test-timestamp" }, generateAccountNumber: () => String(sequence++) });
  const officer = (data) => ({ auth: { uid: "officer" }, data });
  const customerData = { ...evidence, fullName: "Test customer", email: "customer@example.test", phone: "0333123456",
    temporaryPassword: "TestOnlyPassword#2026", accountType: "checking", initialDeposit: 0 };
  return { db, actions, deleted, officer, customerData };
}

test("customer creation atomically links Auth UID, numeric account ID, owner and audit", async () => {
  const f = fixture();
  const result = await f.actions.createCustomer(f.officer(f.customerData));
  assert.equal(result.uid, "new-customer");
  assert.equal(result.accountId, "1234567890");
  const account = f.db.records[`accounts/${result.accountId}`];
  assert.equal(account.ownerId, result.uid);
  assert.equal(account.accountNumber, result.accountId);
  assert.equal(account.balance, 0);
  assert.equal(f.db.records[`users/${result.uid}`].phone, "+84333123456");
  const audit = Object.entries(f.db.records).find(([key]) => key.startsWith("accountAudits/"))[1];
  assert.equal(audit.accountId, result.accountId);
  assert.deepEqual(f.deleted, []);
});

test("all three account types use the same numeric ID allocator", async () => {
  const f = fixture();
  for (const [accountType, extra] of [["checking", {}], ["saving", {}], ["mortgage", {
    principal: 1000000, remainingBalance: 1000000, installmentAmount: 100000, termMonths: 12, installmentFrequency: "monthly",
  }]]) {
    const result = await f.actions.createAccount(f.officer({ customerUid: "customer", accountType, ...extra }));
    assert.match(result.accountId, /^\d{10}$/);
    const account = f.db.records[`accounts/${result.accountId}`];
    assert.equal(account.accountId, result.accountId);
    assert.equal(account.accountNumber, result.accountId);
    assert.equal(account.type, accountType);
  }
  await assert.rejects(f.actions.createAccount({ auth: { uid: "customer" }, data: { customerUid: "customer" } }), { code: "permission-denied" });
});

test("failed database creation cleans up the new Auth user", async () => {
  const f = fixture();
  f.db.runTransaction = async () => { throw new Error("Database unavailable"); };
  await assert.rejects(f.actions.createCustomer(f.officer(f.customerData)), { code: "internal" });
  assert.deepEqual(f.deleted, ["new-customer"]);
  assert.equal(f.db.records["users/new-customer"], undefined);
});

test("recipient lookup requires a customer and returns no balance, email or phone", async () => {
  const f = fixture();
  const opened = await f.actions.createCustomer(f.officer(f.customerData));
  const request = { auth: { uid: "customer" }, data: { accountNumber: opened.accountId } };
  const result = await f.actions.lookupRecipient(request);
  assert.deepEqual(result, { accountId: opened.accountId, accountNumber: opened.accountId,
    recipientName: "Test customer", accountType: "checking" });
  await assert.rejects(f.actions.lookupRecipient({ data: request.data }), { code: "unauthenticated" });
  await assert.rejects(f.actions.lookupRecipient({ auth: { uid: "officer" }, data: request.data }), { code: "permission-denied" });
  await assert.rejects(f.actions.lookupRecipient({ ...request, data: { accountNumber: "letters" } }), { code: "invalid-argument" });
  f.db.records[`accounts/${opened.accountId}`].status = "closed";
  await assert.rejects(f.actions.lookupRecipient(request), { code: "not-found" });
});
