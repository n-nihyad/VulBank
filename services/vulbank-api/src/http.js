const express = require("express");
const { randomUUID } = require("node:crypto");
const ApiError = require("./shared/api-error");

const statuses = {
  "invalid-argument": 400, "unauthenticated": 401, "permission-denied": 403,
  "not-found": 404, "already-exists": 409, "failed-precondition": 412,
  "out-of-range": 400, "resource-exhausted": 429, "deadline-exceeded": 408,
  "unavailable": 503, "internal": 500,
};

module.exports = function createApp({ actions, verifyIdToken, verifyAppCheck, ipn, deviceLogin, passwordRecovery, trustProxy = 0, enforceAppCheck = true }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("query parser", "simple");
  app.set("trust proxy", trustProxy);
  app.use((request, response, next) => {
    request.requestId = randomUUID();
    response.set("X-Request-Id", request.requestId);
    response.set("Cache-Control", "no-store");
    response.set("X-Content-Type-Options", "nosniff");
    response.set("X-Frame-Options", "DENY");
    response.set("Referrer-Policy", "no-referrer");
    next();
  });
  async function appCheck(request) {
    if (!enforceAppCheck) return;
    const token = request.headers["x-firebase-appcheck"];
    if (typeof token !== "string" || !token || token.length > 16384) throw new ApiError("unauthenticated", "App verification is required.");
    try { await verifyAppCheck(token); } catch { throw new ApiError("unauthenticated", "App verification failed."); }
  }
  const jsonLimit = Object.fromEntries(Object.entries({ standard: "64kb", liveness: "3mb", onboarding: "14mb" })
    .map(([size, limit]) => [size, express.json({ limit, strict: true })]));
  app.get("/health", (_request, response) => response.json({ status: "ok", service: "vulbank-api" }));
  if (passwordRecovery) {
    app.post("/api/password-recovery/:action", async (request, response, next) => {
      try {
        await appCheck(request);
        if (!Object.hasOwn(passwordRecovery, request.params.action)) throw new ApiError("not-found", "API action not found.");
        next();
      } catch (error) { next(error); }
    }, (request, response, next) => {
      jsonLimit[request.params.action === "verify" ? "liveness" : "standard"](request, response, next);
    }, async (request, response, next) => {
      try {
        if (!request.is("application/json") || !request.body || Array.isArray(request.body)) throw new ApiError("invalid-argument", "A JSON object is required.");
        response.json({ data: await passwordRecovery[request.params.action]({ data: request.body, rawRequest: request }) });
      } catch (error) { next(error); }
    });
  }
  app.get("/api/payments/vnpay/ipn", ipn);
  app.get("/api/payments/vnpay/return", (_request, response) => {
    response.type("html").send("<!doctype html><html lang='vi'><meta charset='utf-8'>"
      + "<meta name='viewport' content='width=device-width, initial-scale=1'><title>VulBank</title>"
      + "<h1>Quay lại VulBank</h1><p>Mở ứng dụng để kiểm tra trạng thái thanh toán.</p></html>");
  });
  if (deviceLogin) app.post("/api/device-login/:action", express.json({ limit: "8kb", strict: true }), async (request, response, next) => {
    try {
      await appCheck(request);
      if (!request.is("application/json") || !request.body || Array.isArray(request.body)) throw new ApiError("invalid-argument", "A JSON object is required.");
      if (!["begin", "complete"].includes(request.params.action)) throw new ApiError("not-found", "API action not found.");
      response.json({ data: await deviceLogin[request.params.action]({ data: request.body, rawRequest: request }) });
    } catch (error) { next(error); }
  });
  app.use("/api/banking", async (request, _response, next) => {
    try {
      const header = request.headers.authorization;
      const match = typeof header === "string" && header.length <= 16384 && /^Bearer ([^\s]+)$/i.exec(header);
      if (!match) throw new ApiError("unauthenticated", "Sign in to continue.");
      try { request.auth = await verifyIdToken(match[1], true); }
      catch { throw new ApiError("unauthenticated", "Sign in again to continue."); }
      if (!request.auth || !request.auth.uid) throw new ApiError("unauthenticated", "Sign in again to continue.");
      await appCheck(request);
      next();
    } catch (error) { next(error); }
  });
  app.post("/api/banking/:action", (request, response, next) => {
    const action = request.params.action;
    const size = ["createCustomer", "submitPhoneChangeRequest"].includes(action) ? "onboarding"
      : ["changeCustomerPhone", "completeTransactionWithFace"].includes(action) ? "liveness" : "standard";
    jsonLimit[size](request, response, next);
  }, async (request, response, next) => {
    try {
      if (!Object.hasOwn(actions, request.params.action)) throw new ApiError("not-found", "API action not found.");
      if (!request.is("application/json") || !request.body || Array.isArray(request.body)) {
        throw new ApiError("invalid-argument", "A JSON object is required.");
      }
      const data = await actions[request.params.action]({ auth: request.auth, data: request.body, rawRequest: request });
      response.json({ data });
    } catch (error) { next(error); }
  });
  app.use((_request, _response, next) => next(new ApiError("not-found", "API route not found.")));
  app.use((error, request, response, _next) => {
    let code = error instanceof ApiError ? error.code : "internal";
    let message = error instanceof ApiError ? error.message : "The service could not complete this request.";
    if (error.type === "entity.parse.failed") { code = "invalid-argument"; message = "Invalid JSON request."; }
    if (error.type === "entity.too.large") { code = "invalid-argument"; message = "Request is too large."; }
    if (code === "internal") console.error(JSON.stringify({ event: "api_request_failed", requestId: request.requestId,
      code: typeof error.code === "string" && /^[\w/-]{1,80}$/.test(error.code) ? error.code : "internal" }));
    response.status(statuses[code] || 500).json({ error: { code, message } });
  });
  return app;
};
