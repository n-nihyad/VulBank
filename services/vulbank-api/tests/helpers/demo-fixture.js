const crypto = require("node:crypto");
const { MemoryStore, TestTimestamp } = require("./memory-store");
const ApiError = require("../../src/shared/api-error");
const { frames } = require("./liveness-fixture");
module.exports = function fixture() {
  let time = Date.UTC(2026, 10, 26, 2);
  const db = new MemoryStore({
    "users/customer": { role: "customer", fullName: "Demo Customer", phone: "+84333123456", ekycStatus: "verified", ekycReferencePhotoPath: "ekyc/customer/reference/face.jpg" },
    "users/other": { role: "customer", fullName: "Other Customer", phone: "+84901234567", ekycStatus: "verified", ekycReferencePhotoPath: "ekyc/other/reference/face.jpg" },
    "users/officer": { role: "officer" },
    "accounts/1000000001": { accountNumber: "1000000001", ownerId: "customer", status: "active", type: "checking", balance: 20000000 },
    "accounts/1000000002": { accountNumber: "1000000002", ownerId: "other", status: "active", type: "checking", balance: 0 },
    "biometricLoginDevices/customer": { status: "active", registrationId: "registration-1" },
  });
  const options = { db, FieldValue: { serverTimestamp: () => new TestTimestamp(time) }, Timestamp: TestTimestamp, now: () => time };
  const notifications = require("../../src/shared/notifications")(options);
  const catalog = require("../../src/demo/catalog")(options);
  const services = require("../../src/demo/services")({ ...options, catalog });
  const cashDeposits = require("../../src/accounts/cash-deposits")({ ...options, notifications });
  const operations = require("../../src/demo/payments")({ ...options, catalog, services, cash: cashDeposits });
  const systemOtp = require("../../src/transactions/system-otp")({ ...options, secret: "fixture-transaction-secret-at-least-32" });
  const face = { verifyRegistered: async () => {} };
  const transactions = require("../../src/transactions/transaction-service")({ ...options, HttpsError: ApiError,
    operations, notifications, systemOtp, face, gatewayConfig: () => ({}),
    validateExecution: (op) => require("../../src/transactions/production-policy").requireIntegratedOperation(op) });
  const request = (data = {}, uid = "customer") => ({ auth: { uid, auth_time: Math.floor(time / 1000), firebase: { sign_in_provider: "password" } },
    data: data.operation ? { pin: "481253", ...data } : data });
  const pinReady = systemOtp.actions.setTransactionPin(request({ pin: "481253" }));
  const begin = transactions.begin, codes = new Map();
  transactions.begin = async (req) => {
    await pinReady;
    const result = await begin(req);
    codes.set(result.challengeId, result.otp);
    return result;
  };
  const proof = (challengeId) => request({ challengeId, otp: codes.get(challengeId) });
  async function faceProof(challengeId, handlers = transactions) {
    const { attemptId } = await handlers.beginFace(request({ challengeId }));
    time += 11_000;
    return request({ challengeId, attemptId, frames: frames() });
  }
  async function quote(service, extra = {}) {
    return services.actions.quoteServiceOrder(request({ service, catalogVersion: 1, requestId: crypto.randomUUID(),
      values: { provider: "0", code: "CUSTOMER01", phone: "0333123456", ...extra.values }, ...extra }));
  }
  async function pay(order) {
    const type = ["electricity", "water"].includes(order.service) ? "bill_payment" : order.service === "phone_topup" ? "topup" : "purchase";
    const challenge = await transactions.begin(request({ operation: { type, sourceAccountId: "1000000001", amount: order.amount,
      billerType: order.service, billerCustomerCode: order.customerCode || order.reference, serviceOrderId: order.orderId } }));
    const result = await transactions.complete(proof(challenge.challengeId));
    return challenge.requiresPhoto ? transactions.completeFace(await faceProof(challenge.challengeId)) : result;
  }
  return { ...options, request, proof, faceProof, face, pay, quote, notifications, catalog, services, operations, cashDeposits, transactions,
    advance: (ms) => { time += ms; } };
};
