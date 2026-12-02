const { test } = require("node:test");
const assert = require("node:assert/strict");
const { canonicalQuery, sign, verify, vietnamDate } = require("../../src/transactions/vnpay");
test("VNPay canonicalization sorts keys, form-encodes values, and excludes signature", () => {
  assert.equal(canonicalQuery({ vnp_Z: "a b+c", vnp_A: "x", vnp_SecureHash: "ignored" }), "vnp_A=x&vnp_Z=a+b%2Bc");
});
test("VNPay signature rejects tampered, malformed and duplicate parameters", () => {
  const parameters = { vnp_Amount: "10000", vnp_TxnRef: "abc" };
  parameters.vnp_SecureHash = sign(parameters, "test-only-key");
  assert.equal(verify(parameters, "test-only-key"), true);
  assert.equal(verify({ ...parameters, vnp_Amount: "20000" }, "test-only-key"), false);
  assert.equal(verify({ ...parameters, vnp_Amount: ["10000", "20000"] }, "test-only-key"), false);
  assert.equal(verify({ ...parameters, vnp_SecureHash: "x" }, "test-only-key"), false);
});
test("VNPay time uses GMT+7 across the date boundary", () => {
  assert.equal(vietnamDate(Date.UTC(2026, 0, 1, 18)), "20260102010000");
});
