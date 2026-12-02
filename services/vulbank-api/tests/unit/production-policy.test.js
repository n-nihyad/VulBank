const { test } = require("node:test");
const assert = require("node:assert/strict");
const ApiError = require("../../src/shared/api-error");
const { requireIntegratedOperation, requireFundedOpeningBalance } = require("../../src/transactions/production-policy");
const createTransactions = require("../../src/transactions/transaction-service");
const { cloudProject } = require("../../src/shared/runtime-config");
const sandboxConfig = require("../../src/transactions/vnpay-config");

test("cloud: unsupported operations fail before any database or OTP side effect", async () => {
  const handlers = createTransactions({ HttpsError: ApiError, validateExecution: requireIntegratedOperation });
  for (const operation of [
    { type: "deposit", sourceAccountId: "source", amount: 1000 },
    { type: "transfer", sourceAccountId: "source", amount: 1000, destinationBankName: "Other", destinationAccountNumber: "123" },
    { type: "topup", sourceAccountId: "source", amount: 1000, billerType: "phone_topup", billerCustomerCode: "+84901234567" },
  ]) await assert.rejects(handlers.begin({ auth: { uid: "customer" }, data: { operation } }), { code: "failed-precondition" });
});
test("cloud: initial balances require funding, while zero-balance accounts remain available", () => {
  assert.throws(() => requireFundedOpeningBalance({ initialDeposit: 1000 }), { code: "failed-precondition" });
  requireFundedOpeningBalance({ initialDeposit: 0 }); requireFundedOpeningBalance({});
});

test("cloud: sandbox opt-in permits only VNPay-funded deposits and keeps ledger deposits blocked", () => {
  const deposit = { type: "deposit", fundingMethod: "vnpay" };
  assert.throws(() => requireIntegratedOperation(deposit), { code: "failed-precondition" });
  requireIntegratedOperation(deposit, { vnpaySandboxEnabled: true });
  for (const operation of [{ type: "deposit", fundingMethod: "ledger" },
    { type: "topup", fundingMethod: "vnpay" }]) {
    assert.throws(() => requireIntegratedOperation(operation, { vnpaySandboxEnabled: true }), { code: "failed-precondition" });
  }
});

test("VNPay: sandbox configuration requires issued credentials and a valid HTTPS return URL", () => {
  const env = { VNPAY_ENABLED: "true", VNPAY_ENV: "sandbox", VNPAY_TMN_CODE: "TESTV210",
    VNPAY_HASH_SECRET: "test-key-not-a-real-merchant", VNPAY_RETURN_URL: "https://example.test/api/payments/vnpay/return" };
  assert.equal(sandboxConfig(env).merchant, "TESTV210");
  assert.deepEqual(sandboxConfig({}), {});
  for (const change of [{ VNPAY_HASH_SECRET: "" }, { VNPAY_TMN_CODE: "" }, { VNPAY_ENV: "production" },
    { VNPAY_RETURN_URL: "http://example.test/return" }, { VNPAY_RETURN_URL: "https://user:password@example.test/return" }]) {
    assert.throws(() => sandboxConfig({ ...env, ...change }), { code: "failed-precondition" });
  }
});
test("cloud: local routing and test project configuration are rejected", () => {
  for (const variable of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST", "BANK_TEST_EMULATORS"]) {
    assert.throws(() => cloudProject({ FIREBASE_PROJECT_ID: "vulbank", [variable]: "enabled" }, {}), /Cloud Firebase configuration/);
  }
  assert.throws(() => cloudProject({ FIREBASE_PROJECT_ID: "demo-vulbank" }, {}), /Cloud Firebase configuration/);
});
