function accountTerms(data, fail) {
  const type = data.accountType;
  if (!["checking", "saving", "mortgage"].includes(type)) throw fail("Unsupported account type.");
  const balance = data.initialDeposit === undefined ? 0 : data.initialDeposit;
  if (!Number.isSafeInteger(balance) || balance < 0 || balance > 100_000_000) throw fail("Invalid opening balance.");
  const terms = { type, balance, currency: "VND", status: "active" };
  if (type === "saving") terms.interestRate = 0;
  if (type === "mortgage") {
    if (balance !== 0 || ![data.principal, data.remainingBalance, data.installmentAmount]
      .every((v) => Number.isSafeInteger(v) && v > 0)
      || data.remainingBalance > data.principal || !Number.isInteger(data.termMonths)
      || data.termMonths < 1 || data.termMonths > 600
      || !["monthly", "biweekly"].includes(data.installmentFrequency)) throw fail("Invalid mortgage terms.");
    Object.assign(terms, {
      principal: data.principal, remainingBalance: data.remainingBalance,
      installmentAmount: data.installmentAmount, termMonths: data.termMonths,
      installmentFrequency: data.installmentFrequency,
      nextDueDate: new Date(Date.now() + (data.installmentFrequency === "biweekly" ? 14 : 30) * 86400_000),
    });
  }
  return terms;
}
module.exports = { accountTerms };
