const assert = require("node:assert/strict");
const { test } = require("node:test");
const { normalizeOperation, OperationValidationError } = require("../../src/transactions/operation-validation");

test("normalizes a VulBank transfer and drops unrecognized client fields", () => {
  const operation = normalizeOperation({
    type: "transfer",
    sourceAccountId: "checking-1",
    destinationAccountId: "checking-2",
    amount: 125000,
    note: "  Rent  ",
    status: "completed",
    initiatedByUserId: "attacker",
  });

  assert.equal(operation.note, "Rent");
  assert.equal(operation.destinationAccountId, "checking-2");
  assert.equal(Object.hasOwn(operation, "status"), false);
  assert.equal(Object.hasOwn(operation, "initiatedByUserId"), false);
});

test("validates external transfer fields and utility types", () => {
  const external = normalizeOperation({
    type: "transfer",
    sourceAccountId: "checking-1",
    destinationBankName: "Other Bank",
    destinationAccountNumber: "123456",
    amount: 5000,
  });
  assert.equal(external.destinationBankName, "Other Bank");

  const topup = normalizeOperation({
    type: "topup",
    sourceAccountId: "checking-1",
    billerType: "phone_topup",
    billerCustomerCode: "+84901234567",
    amount: 10000,
  });
  assert.equal(topup.billerType, "phone_topup");
});

test("supports a 10-digit internal account number without treating it as an external transfer", () => {
  const result = normalizeOperation({ type: "transfer", sourceAccountId: "1234567890",
    destinationAccountNumber: "2345678901", amount: 1000 });
  assert.equal(result.destinationAccountNumber, "2345678901");
  assert.equal(result.destinationBankName, null);
  for (const number of ["123456789", "12345678901", "abcdefghij"]) {
    assert.throws(() => normalizeOperation({ type: "transfer", sourceAccountId: "1234567890",
      destinationAccountNumber: number, amount: 1000 }), OperationValidationError);
  }
  assert.throws(() => normalizeOperation({ type: "transfer", sourceAccountId: "1234567890",
    destinationAccountId: "2345678901", destinationAccountNumber: "3456789012",
    destinationBankName: "External bank", amount: 1000 }), OperationValidationError);
});

test("rejects invalid amounts, transaction types, and incomplete operation data", () => {
  for (const operation of [
    null,
    { type: "transfer", sourceAccountId: "a", destinationAccountId: "b", amount: 0 },
    { type: "transfer", sourceAccountId: "a", destinationAccountId: "b", amount: 1.5 },
    { type: "arbitrary", sourceAccountId: "a", amount: 1 },
    { type: "transfer", sourceAccountId: "a", amount: 100 },
    { type: "topup", sourceAccountId: "a", amount: 10000, billerType: "phone_topup", billerCustomerCode: "not-a-phone" },
    {
      type: "purchase",
      sourceAccountId: "a",
      amount: 100,
      billerType: "unapproved_service",
      billerCustomerCode: "item-1",
    },
  ]) {
    assert.throws(() => normalizeOperation(operation), OperationValidationError);
  }
});

test("rejects mismatched utility categories and gateway funding on a debit", () => {
  assert.throws(() => normalizeOperation({ type: "bill_payment", sourceAccountId: "a", amount: 1000,
    billerType: "phone_topup", billerCustomerCode: "phone" }), OperationValidationError);
  assert.throws(() => normalizeOperation({ type: "transfer", sourceAccountId: "a", amount: 1000,
    destinationAccountId: "b", fundingMethod: "vnpay" }), OperationValidationError);
});
