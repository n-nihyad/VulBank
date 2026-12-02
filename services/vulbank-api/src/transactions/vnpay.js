const crypto = require("node:crypto");

// VNPay 2.1.0 signs the sorted, form-url-encoded parameter string.
function encode(value) {
  return encodeURIComponent(String(value)).replace(/%20/g, "+")
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function canonicalQuery(parameters) {
  return Object.keys(parameters)
    .filter((key) => key.startsWith("vnp_") && !["vnp_SecureHash", "vnp_SecureHashType"].includes(key))
    .sort().map((key) => `${encode(key)}=${encode(parameters[key])}`).join("&");
}

function sign(parameters, secret) {
  return crypto.createHmac("sha512", secret).update(canonicalQuery(parameters)).digest("hex");
}

function verify(parameters, secret) {
  if (!secret || typeof parameters.vnp_SecureHash !== "string"
    || !/^[a-fA-F0-9]{128}$/.test(parameters.vnp_SecureHash)
    || Object.values(parameters).some((value) => typeof value !== "string")) return false;
  return crypto.timingSafeEqual(Buffer.from(sign(parameters, secret), "hex"),
    Buffer.from(parameters.vnp_SecureHash, "hex"));
}

function vietnamDate(milliseconds) {
  return new Date(milliseconds + 7 * 60 * 60 * 1000).toISOString()
    .replace(/[-:T]/g, "").slice(0, 14);
}

function paymentUrl({ orderId, amount, merchant, secret, returnUrl, now = Date.now() }) {
  if (!merchant || !secret || !/^https:\/\//.test(returnUrl)) {
    throw new Error("VNPay sandbox is not configured.");
  }
  const parameters = {
    vnp_Version: "2.1.0", vnp_Command: "pay", vnp_TmnCode: merchant,
    vnp_Amount: String(amount * 100), vnp_CreateDate: vietnamDate(now),
    vnp_ExpireDate: vietnamDate(now + 15 * 60 * 1000), vnp_CurrCode: "VND",
    vnp_IpAddr: "127.0.0.1", vnp_Locale: "vn", vnp_OrderInfo: `VulBank deposit ${orderId}`,
    vnp_OrderType: "other", vnp_ReturnUrl: returnUrl, vnp_TxnRef: orderId,
  };
  return `https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?${canonicalQuery(parameters)}`
    + `&vnp_SecureHash=${sign(parameters, secret)}`;
}

module.exports = { canonicalQuery, sign, verify, paymentUrl, vietnamDate };
