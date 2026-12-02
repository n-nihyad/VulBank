const transactionTypes = new Set([
  "transfer",
  "deposit",
  "withdraw",
  "bill_payment",
  "topup",
  "purchase",
  "loan_repayment",
]);
const billerTypes = new Set([
  "electricity", "water", "phone_topup", "flight", "movie", "hotel", "ecommerce",
]);

class OperationValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "OperationValidationError";
  }
}

function requiredText(value, label, maxLength = 120) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new OperationValidationError(`Invalid ${label}.`);
  }
  return value.trim();
}

function positiveInteger(value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new OperationValidationError("Amount must be a positive whole VND value.");
  }
  return value;
}

function normalizeOperation(operation) {
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
    throw new OperationValidationError("Transaction details are required.");
  }
  const type = requiredText(operation.type, "transaction type", 32);
  if (!transactionTypes.has(type)) {
    throw new OperationValidationError("Unsupported transaction type.");
  }
  const normalized = {
    type,
    sourceAccountId: requiredText(operation.sourceAccountId, "source account", 80),
    amount: positiveInteger(operation.amount),
    note: typeof operation.note === "string" ? operation.note.trim().slice(0, 160) : "",
    destinationAccountId: null,
    destinationBankName: null,
    destinationAccountNumber: null,
    billerType: null,
    billerCustomerCode: null,
    fundingMethod: "ledger",
    serviceOrderId: null,
    loanAccountId: null,
    recipientIdentifier: null,
  };

  if (operation.fundingMethod !== undefined && operation.fundingMethod !== "ledger") {
    if (!(type === "deposit" && operation.fundingMethod === "vnpay")
      && !(["deposit", "withdraw"].includes(type) && operation.fundingMethod === "cash")) {
      throw new OperationValidationError("Invalid transaction funding method.");
    }
    normalized.fundingMethod = operation.fundingMethod;
  }
  if (normalized.fundingMethod === "cash") {
    normalized.cashRequestId = requiredText(operation.cashRequestId, "counter request", 64);
    if (!/^[a-f0-9]{64}$/.test(normalized.cashRequestId)) throw new OperationValidationError("Invalid counter request.");
  }
  if (type === "withdraw" && normalized.fundingMethod !== "cash") throw new OperationValidationError("Withdrawals require a counter receipt.");

  if (type === "transfer") {
    if (operation.recipientIdentifier) normalized.recipientIdentifier = requiredText(operation.recipientIdentifier, "recipient", 40);
    if (operation.destinationAccountId && operation.destinationBankName) {
      throw new OperationValidationError("Choose either a VulBank account or an external bank recipient.");
    }
    if (operation.destinationAccountNumber && !operation.destinationBankName) {
      const number = requiredText(operation.destinationAccountNumber, "recipient account number", 10);
      if (!/^\d{10}$/.test(number)) throw new OperationValidationError("Enter the 10-digit VulBank account number.");
      normalized.destinationAccountNumber = number;
    }
    if (operation.destinationAccountId) {
      normalized.destinationAccountId =
        requiredText(operation.destinationAccountId, "recipient account", 80);
    } else if (!normalized.destinationAccountNumber && !normalized.recipientIdentifier) {
      normalized.destinationBankName = requiredText(operation.destinationBankName, "recipient bank");
      normalized.destinationAccountNumber =
        requiredText(operation.destinationAccountNumber, "recipient account number", 40);
    }
  }

  if (["bill_payment", "topup", "purchase"].includes(type)) {
    if (operation.serviceOrderId) normalized.serviceOrderId = requiredText(operation.serviceOrderId, "service order", 64);
    normalized.billerType = requiredText(operation.billerType, "service type", 40);
    if (!billerTypes.has(normalized.billerType)) {
      throw new OperationValidationError("Unsupported service type.");
    }
    const expectedType = ["electricity", "water"].includes(normalized.billerType)
      ? "bill_payment" : normalized.billerType === "phone_topup" ? "topup" : "purchase";
    if (type !== expectedType) throw new OperationValidationError("Service and transaction type do not match.");
    normalized.billerCustomerCode =
      requiredText(operation.billerCustomerCode, "customer or order code", 80);
    if (normalized.billerType === "phone_topup") {
      let phone = normalized.billerCustomerCode.replace(/[\s.-]/g, "");
      if (/^0[35789]\d{8}$/.test(phone)) phone = `+84${phone.slice(1)}`;
      if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
        throw new OperationValidationError("Enter a valid mobile phone number, for example +84901234567.");
      }
      normalized.billerCustomerCode = phone;
    }
  }
  if (type === "loan_repayment") normalized.loanAccountId = requiredText(operation.loanAccountId, "loan account", 100);
  for (const field of ["serviceOrderId", "loanAccountId"]) {
    if (normalized[field] && !/^[\w-]{1,100}$/.test(normalized[field])) throw new OperationValidationError(`Invalid ${field}.`);
  }
  return normalized;
}

module.exports = { normalizeOperation, OperationValidationError };
