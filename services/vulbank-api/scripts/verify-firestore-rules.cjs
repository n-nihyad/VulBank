const assert = require("node:assert/strict");
const { generateKeyPairSync, randomUUID, sign } = require("node:crypto");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { initializeApp, deleteApp, cert } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { createBankingApp } = require("../src/bootstrap");
const deviceKey = require("../src/identity/device-key");
const vnpay = require("../src/transactions/vnpay");
const { evidence, photo } = require("../tests/helpers/identity-fixture");
const { frames } = require("../tests/helpers/liveness-fixture");

const projectId = "demo-vulbank";
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (![firestoreHost, authHost].every(host => /^(localhost|127\.0\.0\.1):[1-9]\d{0,4}$/.test(host || ""))) {
  throw new Error("Run this check using local Firestore and Auth emulators for demo-vulbank.");
}
const key = "local-face-service-integration-test-key";
const merchant = "TESTV210", merchantSecret = "emulator-signing-key";
const password = "LocalPassword#2026", newPassword = "NewLocalPassword#2026";
const json = data => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });

async function identity(action, data, expected = 200) {
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:${action}?key=emulator`,
    json({ ...data, returnSecureToken: true }));
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result.error));
  return result;
}

async function document(path, user, fields) {
  const response = await fetch(`http://${firestoreHost}/v1/projects/${projectId}/databases/(default)/documents/${path}`, {
    method: fields ? "PATCH" : "GET",
    headers: { Authorization: `Bearer ${user.idToken}`, "Content-Type": "application/json" },
    body: fields ? JSON.stringify({ fields }) : undefined,
  });
  await response.text();
  return response.status;
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

async function verify() {
  const signer = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const firebase = initializeApp({ projectId, credential: cert({ projectId,
    clientEmail: `emulator@${projectId}.iam.gserviceaccount.com`,
    privateKey: signer.privateKey.export({ type: "pkcs8", format: "pem" }),
  }) });
  const db = getFirestore(firebase), auth = getAuth(firebase);
  const passwords = new Map(), originalFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => {
    if (url !== "https://api.resend.com/emails") return originalFetch(url, options);
    const { to, text } = JSON.parse(options.body);
    passwords.set(to[0], /Mật khẩu ban đầu: ([^\n]+)/.exec(text)[1]);
    return Promise.resolve(new globalThis.Response(null, { status: 200 }));
  };
  let apiServer;
  const faceServer = createServer(async (request, response) => {
    try {
      assert.equal(request.url, "/v1/verify-live");
      assert.equal(request.headers["x-service-api-key"], key);
      assert.ok(Number(request.headers["content-length"]) > 0);
      const body = await new globalThis.Response(request, { headers: { "content-type": request.headers["content-type"] } }).formData();
      const reference = Buffer.from(await body.get("reference_image").arrayBuffer());
      const { actions, times } = JSON.parse(body.get("challenge"));
      const samples = body.getAll("frames");
      assert.equal(new Set(actions).size, 3);
      assert.equal(samples.length, times.length);
      assert.equal(body.has("candidate_image"), false);
      const candidate = Buffer.from(await samples[0].arrayBuffer());
      assert.ok([1, 2].includes(reference[3]));
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ verified: candidate[3] === 2 }));
    } catch (error) {
      console.error(error);
      response.writeHead(500).end();
    }
  });
  try {
    const images = new Map();
    const storage = { saveImage: async (path, image) => images.set(path, image),
      readImage: async path => { assert.ok(images.has(path)); return images.get(path); },
      createRead: async path => { assert.ok(images.has(path)); return { imageUrl: `https://example.test/${path}` }; },
      removeImage: async path => images.delete(path) };
    const env = { TRANSACTION_AUTH_SECRET: "emulator-transaction-authorization-key", FACE_SERVICE_API_KEY: key,
      FACE_VERIFICATION_URL: await listen(faceServer),
      VNPAY_ENABLED: "true", VNPAY_ENV: "sandbox", VNPAY_TMN_CODE: merchant, VNPAY_HASH_SECRET: merchantSecret,
      VNPAY_RETURN_URL: "https://example.test/api/payments/vnpay/return",
      RESEND_API_KEY: "fake-resend-key", ONBOARDING_EMAIL_FROM: "VulBank <demo@example.test>" };
    const app = createBankingApp({ env, db, auth, storage, trustProxy: 0 });
    apiServer = createServer(app);
    const apiUrl = await listen(apiServer);
    async function post(namespace, action, data, user, expected = 200) {
      const options = json(data);
      if (user) options.headers.Authorization = `Bearer ${user.idToken}`;
      const response = await fetch(`${apiUrl}/api/${namespace}/${action}`, options);
      const result = await response.json();
      assert.equal(response.status, expected, `${action}: ${JSON.stringify(result.error)}`);
      return result.data;
    }
    const bank = (action, data, user, expected) => post("banking", action, data, user, expected);
    async function capture(namespace, action, data, actor, marker) {
      const { attemptId } = await post(namespace, action, data, actor);
      await delay(10_850);
      return { ...data, attemptId, frames: frames(marker) };
    }
    const officerEmail = `${randomUUID()}@example.test`;
    const officer = await identity("signUp", { email: officerEmail, password });
    await db.doc(`users/${officer.localId}`).set({ role: "officer" });
    const details = { ...evidence, fullName: "Fresh Customer", email: `${randomUUID()}@example.test`,
      temporaryPassword: password, accountType: "checking", phone: "0333123456" };
    await bank("createCustomer", { ...details, documentChecked: false }, officer, 412);
    await bank("createCustomer", { ...details, faceImage: "aW52YWxpZA==" }, officer, 400);
    await assert.rejects(auth.getUserByEmail(details.email), { code: "auth/user-not-found" });
    assert.equal(images.size, 0);
    const first = await bank("createCustomer", details, officer);
    const secondEmail = `${randomUUID()}@example.test`;
    const second = await bank("createCustomer", { ...details, phone: "0901234567", email: secondEmail }, officer);
    const firstPassword = passwords.get(details.email);
    assert.ok(firstPassword);
    let owner = await identity("signInWithPassword", { email: details.email, password: firstPassword });
    const outsider = await identity("signInWithPassword", { email: secondEmail, password: passwords.get(secondEmail) });
    const ownerRef = db.doc(`users/${first.uid}`), account = `accounts/${first.accountId}`;
    assert.equal((await ownerRef.get()).get("ekycStatus"), "verified");
    const image = images.get((await ownerRef.get()).get("ekycReferencePhotoPath"));
    assert.equal(image.bytes.toString("base64"), evidence.faceImage);
    assert.equal(await document(account, owner), 200);
    assert.equal(await document(account, officer), 200);
    assert.equal(await document(account, outsider), 403);
    for (const actor of [owner, officer]) {
      assert.equal(await document(account, actor, { balance: { integerValue: "90000000" } }), 403);
    }

    const pin = "761594";
    await bank("setTransactionPin", { pin }, owner);
    const start = operation => bank("beginTransaction", { operation, pin }, owner);
    const confirm = (challenge, expected) => bank("completeTransaction", {
      challengeId: challenge.challengeId, otp: challenge.otp,
    }, owner, expected);
    const transactionCapture = (challenge, marker) => capture("banking", "beginTransactionLiveness",
      { challengeId: challenge.challengeId }, owner, marker);
    const deposit = await start({ type: "deposit", sourceAccountId: first.accountId, amount: 10_000_000, fundingMethod: "vnpay" });
    assert.equal((await confirm(deposit)).status, "awaiting_face");
    const depositOrder = await bank("completeTransactionWithFace", await transactionCapture(deposit), owner);
    assert.equal((await db.doc(account).get()).get("balance"), 0);
    const order = await db.doc(`paymentOrders/${depositOrder.orderId}`).get();
    const query = { vnp_TmnCode: merchant, vnp_TxnRef: order.id, vnp_Amount: "1000000000",
      vnp_ResponseCode: "00", vnp_TransactionStatus: "00", vnp_TransactionNo: "1234",
      vnp_PayDate: vnpay.vietnamDate(order.get("createdAt").toMillis()) };
    const callback = async () => {
      const params = new URLSearchParams({ ...query, vnp_SecureHash: vnpay.sign(query, merchantSecret) });
      return (await fetch(`${apiUrl}/api/payments/vnpay/ipn?${params}`)).json();
    };
    assert.equal((await callback()).RspCode, "00");
    assert.equal((await callback()).RspCode, "02");
    assert.equal((await db.doc(account).get()).get("balance"), 10_000_000);
    assert.equal(await document(`transactionPrivate/${order.id}`, officer), 403);

    const transfer = amount => ({ type: "transfer", sourceAccountId: first.accountId, destinationAccountId: second.accountId, amount });
    await delay(10_000);
    const small = await start(transfer(4_999_999));
    assert.equal(await document(`pendingTransactions/${small.challengeId}`, owner), 403);
    assert.equal(await document(`transactionPins/${first.uid}`, owner), 403);
    assert.equal((await confirm(small)).status, "completed");
    await confirm(small, 412);
    assert.equal(await document(`accountEntries/${small.challengeId}_destination`, outsider), 200);
    assert.equal(await document(`accountEntries/${small.challengeId}_source`, outsider), 403);
    await delay(10_000);
    const large = await start(transfer(5_000_000));
    await bank("beginTransactionLiveness", { challengeId: large.challengeId }, owner, 412);
    assert.equal((await confirm(large)).status, "awaiting_face");
    await bank("completeTransactionWithFace", { challengeId: large.challengeId, faceImage: photo(0) }, owner, 412);
    await bank("completeTransactionWithFace", await transactionCapture(large, 0), owner, 412);
    assert.equal((await bank("completeTransactionWithFace", await transactionCapture(large), owner)).status, "completed");
    assert.equal((await db.doc(account).get()).get("balance"), 1);
    assert.equal((await db.doc(`accounts/${second.accountId}`).get()).get("balance"), 9_999_999);

    await bank("changeCustomerPhone", await capture("banking", "beginPhoneLiveness", { phone: "0888123456" }, owner), owner);
    assert.equal((await auth.getUser(first.uid)).phoneNumber, "+84888123456");
    assert.equal((await db.doc("customerPhones/+84888123456").get()).get("accountId"), first.accountId);
    assert.equal((await db.doc("customerPhones/+84333123456").get()).exists, false);

    const device = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const publicKey = device.publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const deviceId = deviceKey.deviceId(publicKey);
    const proof = text => sign("sha256", Buffer.from(text), device.privateKey).toString("base64");
    await bank("registerBiometricLogin", { publicKey, signature: proof(deviceKey.enrollmentPayload(first.uid, deviceId)) }, owner);
    assert.equal(await document(`biometricLoginDevices/${first.uid}`, owner), 403);
    const login = await post("device-login", "begin", { uid: first.uid, deviceId });
    const loginProof = { challengeId: login.challengeId, signature: proof(login.payload) };
    const { customToken } = await post("device-login", "complete", loginProof);
    await post("device-login", "complete", loginProof, null, 403);
    owner = await identity("signInWithCustomToken", { token: customToken });
    assert.equal((await auth.verifyIdToken(owner.idToken)).uid, first.uid);
    assert.equal(await document(account, owner), 200);

    const { recoveryId } = await post("password-recovery", "begin", { email: details.email });
    const recoveryProof = await capture("password-recovery", "beginLiveness", { recoveryId });
    const { resetToken } = await post("password-recovery", "verify", recoveryProof);
    await post("password-recovery", "verify", recoveryProof, null, 403);
    await post("password-recovery", "complete", { resetToken, password: newPassword });
    await post("password-recovery", "complete", { resetToken, password: newPassword }, null, 403);
    await identity("signInWithPassword", { email: details.email, password: firstPassword }, 400);
    await identity("signInWithPassword", { email: details.email, password: newPassword });
    assert.equal(await document(account, owner), 403, "Reset revokes existing Firestore access");
    assert.equal((await fetch(`${apiUrl}/password-reset`)).status, 404);
    await bank("getSmartOtpStatus", {}, officer, 404);
    await bank("submitEditRequest", {}, officer, 404);
    await delay(1_100);
    owner = await identity("signInWithPassword", { email: details.email, password: newPassword });
    const reviewer = await identity("signInWithPassword", { email: officerEmail, password });
    const requestPhone = "0911234567", form = { phone: requestPhone, reason: "Không thể xác minh bằng camera." };
    const pending = await bank("submitPhoneChangeRequest", { ...form, documentImage: evidence.documentImage }, owner);
    const reviewParams = { customerUid: first.uid, requestId: pending.requestId };
    assert.equal((await bank("getMyPhoneChangeRequest", {}, owner)).request.status, "pending");
    assert.equal((await auth.getUser(first.uid)).phoneNumber, "+84888123456");
    assert.equal(await document(`phoneChangeRequests/${first.uid}`, owner), 403);
    assert.equal(await document(`phoneChangeRequests/${first.uid}`, reviewer), 403);
    await bank("getPhoneChangeEvidence", reviewParams, outsider, 403);
    await bank("rejectPhoneChangeRequest", { ...reviewParams, reason: "" }, reviewer, 400);
    const comparison = await bank("getPhoneChangeEvidence", reviewParams, reviewer);
    assert.match(comparison.referenceUrl, /^https:/);
    assert.match(comparison.documentUrl, /phone-change-requests/);
    await bank("approvePhoneChangeRequest", reviewParams, reviewer, 412);
    await bank("rejectPhoneChangeRequest", { ...reviewParams, reason: "Vui lòng mang CCCD gốc đến quầy." }, reviewer);
    assert.equal((await bank("getMyPhoneChangeRequest", {}, owner)).request.status, "rejected");
    assert.ok((await bank("getNotifications", {}, owner)).items.some(row => row.kind === "phone_change_rejected"));
    await delay(2_100);
    const retry = await bank("submitPhoneChangeRequest", form, owner);
    const approval = { ...reviewParams, requestId: retry.requestId, identityCheckedAtBranch: true };
    await bank("approvePhoneChangeRequest", approval, reviewer);
    assert.equal((await auth.getUser(first.uid)).phoneNumber, "+84911234567");
    assert.equal((await db.doc("customerPhones/+84911234567").get()).get("accountId"), first.accountId);
    assert.equal((await db.doc("customerPhones/+84888123456").get()).exists, false);
    await bank("getMyPhoneChangeRequest", {}, owner, 401);
    await delay(1_100);
    owner = await identity("signInWithPassword", { email: details.email, password: newPassword });
    assert.equal((await bank("getMyPhoneChangeRequest", {}, owner)).request.status, "approved");
    assert.ok((await bank("getNotifications", {}, owner)).items.some(row => row.kind === "phone_change_approved"));
    assert.equal((await db.collection("securityAudits").where("requestId", "==", retry.requestId).get()).size, 3);
    console.log("Firebase emulator + Express: onboarding, financial rules, both OTP tiers, VNPay IPN replay, phone change and review, biometric token and password reset passed.");
  } finally {
    globalThis.fetch = originalFetch;
    if (apiServer) await new Promise(resolve => apiServer.close(resolve));
    await new Promise(resolve => faceServer.close(resolve));
    await db.terminate();
    await deleteApp(firebase);
  }
}

verify().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
