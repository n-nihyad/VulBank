const assert = require("node:assert/strict");
const { test } = require("node:test");
const { normalizePhoneNumber, normalizeVietnamesePhoneNumber } = require("../../src/shared/phone-number");
const createAccountActions = require("../../src/accounts/account-actions");
const { evidence, faceStorage } = require("../helpers/identity-fixture");
const { MemoryStore } = require("../helpers/memory-store");

test("phone input accepts Vietnamese local numbers and preserves international numbers", () => {
  for (const input of ["0333123456", " 0333 123 456 ", "0333.123.456", "0333-123-456", "+84333123456"]) {
    assert.equal(normalizePhoneNumber(input), "+84333123456", input);
  }
  assert.equal(normalizePhoneNumber("+14155552671"), "+14155552671");
  assert.equal(normalizeVietnamesePhoneNumber("+14155552671"), null);
  assert.equal(normalizeVietnamesePhoneNumber("0333 123 456"), "+84333123456");
});

test("phone input rejects missing, malformed, and incomplete numbers", () => {
  for (const input of [null, undefined, 333123456, "", "033312345", "03331234567", "0133123456",
    "0333xxxxxx", "++84333123456", "0333/123/456", "+", " ".repeat(25) + "0333123456"]) {
    assert.equal(normalizePhoneNumber(input), null, String(input));
  }
});

function fixture() {
  const db = new MemoryStore({
    "users/officer": { role: "officer" },
    "users/customer": { role: "customer", phone: "+84901234567" },
  });
  db.batch = () => {
    const writes = [];
    return {
      create: (ref, data) => writes.push({ ref, data }),
      commit: () => db.runTransaction(async (transaction) => {
        for (const { ref, data } of writes) transaction.create(ref, data);
      }),
    };
  };
  let createdAuthUsers = 0;
  const authPhones = { customer: "+84901234567" };
  const auth = {
    createUser: async ({ phoneNumber }) => { createdAuthUsers++; authPhones["new-customer"] = phoneNumber; return { uid: "new-customer" }; },
    deleteUser: async (uid) => { delete authPhones[uid]; },
    getUser: async (uid) => ({ uid, phoneNumber: authPhones[uid] }),
    updateUser: async (uid, { phoneNumber }) => { authPhones[uid] = phoneNumber; },
  };
  return { db, auth, authPhones, createdAuthUsers: () => createdAuthUsers,
    actions: createAccountActions({ db, auth, ...faceStorage, FieldValue: { serverTimestamp: () => 123 } }) };
}

test("customer creation stores the local phone in the canonical format", async () => {
  for (const phone of ["0333123456", "+84333123456"]) {
    const f = fixture();
    const created = await f.actions.createCustomer({ auth: { uid: "officer" }, data: { ...evidence,
      fullName: "Customer", email: "customer@example.test", temporaryPassword: "TemporaryPassword#2026",
      phone, accountType: "checking",
    } });
    assert.equal(f.db.records[`users/${created.uid}`].phone, "+84333123456");
    assert.equal(f.authPhones[created.uid], "+84333123456");
    assert.equal(f.db.records[`accounts/${created.accountId}`].balance, 0);
    assert.equal(f.createdAuthUsers(), 1);
  }
});

test("invalid phone input is rejected before creating an Auth account", async () => {
  const f = fixture();
  await assert.rejects(f.actions.createCustomer({ auth: { uid: "officer" }, data: {
    fullName: "Customer", email: "customer@example.test", temporaryPassword: "TemporaryPassword#2026",
    phone: "0333xxxxxx", accountType: "checking",
  } }), { code: "invalid-argument" });
  assert.equal(f.createdAuthUsers(), 0);
});
