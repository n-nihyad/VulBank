const ApiError = require("../shared/api-error");
const { normalizeVietnamesePhoneNumber } = require("../shared/phone-number");

module.exports = function phoneRegistry({ db }) {
  const ref = (phone) => db.collection("customerPhones").doc(phone);
  const reservationRef = (phone) => db.collection("phoneChangeReservations").doc(phone);
  async function claim(tx, uid, value, account = null, { operationId, lookupOnly = false } = {}) {
    const phone = normalizeVietnamesePhoneNumber(value);
    if (!phone) throw new ApiError("invalid-argument", "Enter a valid phone number.");
    const [index, legacy, reserved] = await Promise.all([
      tx.get(ref(phone)),
      tx.get(db.collection("users").where("phone", "in", [phone, `0${phone.slice(3)}`]).limit(2)),
      tx.get(reservationRef(phone)),
    ]);
    if (reserved.exists && (reserved.get("uid") !== uid || reserved.get("operationId") !== operationId)) {
      throw new ApiError("already-exists", "This phone number is reserved by a pending change.");
    }
    if (index.exists && index.get("uid") !== uid || legacy.docs.some((doc) => doc.id !== uid)) {
      throw new ApiError("already-exists", "This phone number belongs to another customer.");
    }
    if (lookupOnly) return;
    const previous = index.exists ? index.data() : {};
    const eligible = account && ["checking", "saving"].includes(account.type);
    const preferred = eligible && (!previous.accountId || previous.accountType !== "checking" && account.type === "checking");
    return () => tx.set(ref(phone), { uid, phone,
      accountId: preferred ? account.id : previous.accountId || null,
      accountType: preferred ? account.type : previous.accountType || null });
  }
  async function move(tx, uid, oldValue, newValue, operationId) {
    const oldPhone = normalizeVietnamesePhoneNumber(oldValue), newPhone = normalizeVietnamesePhoneNumber(newValue);
    const old = oldPhone ? await tx.get(ref(oldPhone)) : null;
    const apply = await claim(tx, uid, newPhone, old && old.exists && old.get("uid") === uid
      && old.get("accountId") ? { id: old.get("accountId"), type: old.get("accountType") } : null, { operationId });
    return () => {
      apply();
      if (oldPhone && oldPhone !== newPhone && old.exists && old.get("uid") === uid) tx.delete(ref(oldPhone));
    };
  }
  return { claim, move, ref, reservationRef };
};
