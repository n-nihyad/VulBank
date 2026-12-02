const { URL } = require("node:url");
const ApiError = require("../shared/api-error");

module.exports = function sandboxConfig(env) {
  if (env.VNPAY_ENABLED !== "true") return {};
  if ((env.VNPAY_ENV || "sandbox") !== "sandbox") {
    throw new ApiError("failed-precondition", "Only the official VNPay sandbox is supported.");
  }
  let url;
  try { url = new URL(env.VNPAY_RETURN_URL); } catch { /* Report a configuration error below. */ }
  if (!env.VNPAY_TMN_CODE || !/^[a-zA-Z0-9]{1,32}$/.test(env.VNPAY_TMN_CODE)
    || typeof env.VNPAY_HASH_SECRET !== "string" || !env.VNPAY_HASH_SECRET.trim()
    || !url || url.protocol !== "https:" || url.username || url.password || url.hash || url.search) {
    throw new ApiError("failed-precondition", "Configure VNPay sandbox merchant, hash secret and HTTPS return URL.");
  }
  return { merchant: env.VNPAY_TMN_CODE, secret: env.VNPAY_HASH_SECRET, returnUrl: url.toString() };
};
