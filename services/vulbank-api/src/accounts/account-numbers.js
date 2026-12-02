const crypto = require("node:crypto");
const ApiError = require("../shared/api-error");

const validNumber = (value) => typeof value === "string" && /^\d{10}$/.test(value);

module.exports = function accountNumbers({ db, generate = () => String(crypto.randomInt(1_000_000_000, 10_000_000_000)) }) {
  async function create(write) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const number = generate();
      if (!validNumber(number)) throw new ApiError("internal", "Account number generation failed.");
      const accountRef = db.collection("accounts").doc(number);
      const allocated = await db.runTransaction(async (transaction) => {
        if ((await transaction.get(accountRef)).exists) return null;
        await write(transaction, number, accountRef);
        return { accountId: number, accountNumber: number };
      });
      if (allocated) return allocated;
    }
    throw new ApiError("resource-exhausted", "Could not allocate an account number. Try again.");
  }

  async function resolve(number, transaction = null) {
    if (!validNumber(number)) throw new ApiError("invalid-argument", "Enter the 10-digit VulBank account number.");
    const read = (ref) => transaction ? transaction.get(ref) : ref.get();
    const account = await read(db.collection("accounts").doc(number));
    if (!account.exists || account.get("status") !== "active"
      || !["checking", "saving"].includes(account.get("type"))
      || account.get("accountNumber") != null && account.get("accountNumber") !== number) {
      throw new ApiError("not-found", "Recipient account is unavailable.");
    }
    const owner = account.get("ownerId");
    if (typeof owner !== "string" || !/^[\w-]{1,128}$/.test(owner)) throw new ApiError("not-found", "Recipient account is unavailable.");
    const profile = await read(db.collection("users").doc(owner));
    if (!profile.exists || profile.get("role") !== "customer") throw new ApiError("not-found", "Recipient account is unavailable.");
    return { accountId: number, accountNumber: number, recipientName: profile.get("fullName") || "VulBank", accountType: account.get("type") };
  }

  return { create, resolve };
};
module.exports.validNumber = validNumber;
