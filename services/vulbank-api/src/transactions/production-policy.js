const ApiError = require("../shared/api-error");

function requireIntegratedOperation(operation, { vnpaySandboxEnabled = false } = {}) {
  if (["deposit", "withdraw"].includes(operation.type) && operation.fundingMethod === "cash" && operation.cashRequestId) return;
  if (operation.type === "transfer" && operation.destinationAccountId) return;
  if (operation.type === "transfer" && operation.demoRecipientId) return;
  if (["bill_payment", "topup", "purchase"].includes(operation.type) && operation.serviceOrderId) return;
  if (operation.type === "loan_repayment" && operation.loanAccountId) return;
  if (vnpaySandboxEnabled && operation.type === "deposit" && operation.fundingMethod === "vnpay") return;
  throw new ApiError("failed-precondition", "This service is not configured. Deposits require the VNPay sandbox integration.");
}

function requireFundedOpeningBalance(data) {
  if (data.initialDeposit !== undefined && data.initialDeposit !== 0) {
    throw new ApiError("failed-precondition", "Open accounts with zero balance, then use a separate recorded deposit.");
  }
}

module.exports = { requireIntegratedOperation, requireFundedOpeningBalance };
