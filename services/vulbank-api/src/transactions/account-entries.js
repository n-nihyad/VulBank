const historyFields = [
  "type", "status", "amount", "createdAt", "fundingMethod", "sourceAccountId", "destinationAccountId",
  "sourceOwnerId", "destinationOwnerId", "destinationBankName", "destinationAccountNumber",
  "destinationDisplayName", "billerType", "billerCustomerCode", "note",
];

module.exports = function accountEntries(transactionId, row) {
  const history = Object.fromEntries(historyFields.filter((field) => row[field] !== undefined)
    .map((field) => [field, row[field]]));
  const entries = [];
  if (row.sourceOwnerId && row.sourceAccountId) {
    const receipt = Object.fromEntries(["receiptNumber", "officerId", "officerName", "balanceBefore", "balanceAfter"]
      .filter((field) => row[field] !== undefined).map((field) => [field, row[field]]));
    entries.push([`${transactionId}_source`, { ...history, ...receipt, transactionId,
      ownerId: row.sourceOwnerId, accountId: row.sourceAccountId, direction: row.type === "deposit" ? "credit" : "debit" }]);
  }
  if (row.destinationOwnerId && row.destinationAccountId
      && (row.destinationOwnerId !== row.sourceOwnerId || row.destinationAccountId !== row.sourceAccountId)) {
    entries.push([`${transactionId}_destination`, { ...history, transactionId,
      ownerId: row.destinationOwnerId, accountId: row.destinationAccountId, direction: "credit" }]);
  }
  return entries;
};
