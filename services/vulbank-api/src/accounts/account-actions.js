const ApiError = require('../shared/api-error');
const { randomBytes, randomUUID } = require("node:crypto");
const { requireAuth, requireText, requireRole: checkRole } = require('../shared/validation');
const { decodeImage } = require("../identity/face-verification");
const { normalizeVietnamesePhoneNumber } = require('../shared/phone-number');
const { searchName } = require('../shared/customer-search');
module.exports = function createAccountActions({ db, auth, FieldValue, storage, onboardingEmail, validateOpeningBalance = () => {}, generateAccountNumber }) {

  const requireRole = (uid, role) => checkRole(db, uid, role);
  const actions = {};
  const numbers = require("./account-numbers")({ db, generate: generateAccountNumber });
  const phones = require("./phone-registry")({ db });
  actions.createCustomer = async (request) => {
    const officerUid = requireAuth(request);
    await requireRole(officerUid, "officer");
    const data = request.data || {};
    const email = requireText(data.email, "email", 254).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError("invalid-argument", "Enter a valid email address.");
    const fullName = requireText(data.fullName, "customer name", 100);
    const phone = normalizeVietnamesePhoneNumber(data.phone);
    if (!phone) {
      throw new ApiError("invalid-argument", "Enter a valid phone number, for example 0333123456 or +84333123456.");
    }
    const address = typeof data.address === "string" ? data.address.trim().slice(0, 200) : "";
    const terms = require("./account-terms").accountTerms(data,
      (message) => new ApiError("invalid-argument", message));
    validateOpeningBalance(data);
    if (data.documentChecked !== true) throw new ApiError("failed-precondition", "Nhân viên phải đối chiếu thông tin với CCCD gốc.");
    decodeImage(data.documentImage);
    const enrollment = decodeImage(data.faceImage);
    onboardingEmail?.ensureReady();
    const password = `Aa1!${randomBytes(24).toString("base64url")}`;
    const photoPath = `ekyc/enrollments/${randomUUID()}.${enrollment.type === "image/png" ? "png" : "jpg"}`;
    await storage.saveImage(photoPath, enrollment);
    const cleanPhoto = () => storage.removeImage(photoPath).catch(() => {
      console.error("Could not remove unsuccessful eKYC enrollment image");
    });

    let userRecord;
    try {
      userRecord = await auth.createUser({ email, password, displayName: fullName, phoneNumber: phone });
    } catch (error) {
      await cleanPhoto();
      if (error.code === "auth/email-already-exists") {
        throw new ApiError("already-exists", "A customer with this email already exists.");
      }
      if (error.code === "auth/phone-number-already-exists") {
        throw new ApiError("already-exists", "This phone number belongs to another customer.");
      }
      console.error("Customer Auth profile creation failed", { code: error.code });
      throw new ApiError("internal", "Customer authentication profile could not be created.");
    }
    const userRef = db.collection("users").doc(userRecord.uid);
    const created = async (account) => {
      const emailSent = onboardingEmail ? await onboardingEmail.send({ uid: userRecord.uid, email, password }) : false;
      return { uid: userRecord.uid, ...account, ekycStatus: "verified", emailSent };
    };
    let allocated;
    try {
      allocated = await numbers.create(async (batch, number, accountRef) => {
        const claimPhone = await phones.claim(batch, userRecord.uid, phone, { id: accountRef.id, type: terms.type });
        claimPhone();
        batch.create(userRef, {
          uid: userRecord.uid,
          role: "customer",
          fullName,
          searchName: searchName(fullName),
          disabled: false,
          email,
          phone,
          address,
          openingAccountId: accountRef.id,
          ekycStatus: "verified",
          ekycReferencePhotoPath: photoPath,
          ekycStorage: "supabase",
          ekycReferenceLockedAt: FieldValue.serverTimestamp(),
          createdAt: FieldValue.serverTimestamp(),
          createdByOfficerId: officerUid,
        });
        batch.create(accountRef, {
          accountId: accountRef.id,
          accountNumber: number,
          ownerId: userRecord.uid,
          ...terms,
          createdAt: FieldValue.serverTimestamp(),
          createdByOfficerId: officerUid,
        });
        batch.create(db.collection("accountAudits").doc(), {
          accountId: accountRef.id, customerId: userRecord.uid, action: "account_opened",
          initialBalance: terms.balance, officerId: officerUid, createdAt: FieldValue.serverTimestamp(),
        });
      });
    } catch (error) {
      // The Firestore response can be lost after a successful commit.
      let profile;
      try { profile = await userRef.get(); }
      catch { throw new ApiError("unavailable", "Customer creation could not be confirmed. Check the customer list before retrying."); }
      if (profile.exists) {
        return created({ accountId: profile.get("openingAccountId"), accountNumber: profile.get("openingAccountId") });
      }
      try { await auth.deleteUser(userRecord.uid); }
      catch (cleanupError) {
        console.error("Customer Auth cleanup failed", { code: cleanupError.code, uid: userRecord.uid });
        throw new ApiError("unavailable", "Incomplete customer creation requires staff review before retrying.");
      }
      await cleanPhoto();
      if (error instanceof ApiError) throw error;
      throw new ApiError("internal", "Customer profile could not be created.");
    }
    return created(allocated);
  };

  actions.createAccount = async (request) => {
    const officerUid = requireAuth(request);
    await requireRole(officerUid, "officer");
    const data = request.data || {};
    const customerUid = requireText(data.customerUid, "customer ID", 128);
    const terms = require("./account-terms").accountTerms(data,
      (message) => new ApiError("invalid-argument", message));
    validateOpeningBalance(data);
    const auditRef = db.collection("accountAudits").doc();
    const allocated = await numbers.create(async (transaction, accountNumber, accountRef) => {
      const customer = await transaction.get(db.collection("users").doc(customerUid));
      if (!customer.exists || customer.get("role") !== "customer") {
        throw new ApiError("not-found", "Customer was not found.");
      }
      const claimPhone = normalizeVietnamesePhoneNumber(customer.get("phone"))
        ? await phones.claim(transaction, customerUid, customer.get("phone"), { id: accountRef.id, type: terms.type }) : null;
      if (claimPhone) claimPhone();
      transaction.create(accountRef, {
        accountId: accountRef.id, accountNumber, ownerId: customerUid, ...terms,
        createdAt: FieldValue.serverTimestamp(), createdByOfficerId: officerUid,
      });
      transaction.create(auditRef, {
        accountId: accountRef.id, customerId: customerUid, action: "account_opened",
        initialBalance: terms.balance, officerId: officerUid, createdAt: FieldValue.serverTimestamp(),
      });
    });
    return { ...allocated, customerUid };
  };

  actions.lookupRecipient = async (request) => {
    const uid = requireAuth(request);
    await requireRole(uid, "customer");
    return numbers.resolve(request.data && request.data.accountNumber);
  };

  actions.updateSavingRate = async (request) => {
    const uid = requireAuth(request);
    await requireRole(uid, "officer");
    const accountId = requireText(request.data && request.data.accountId, "account ID", 100);
    const rate = request.data && request.data.interestRate;
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 100) {
      throw new ApiError("invalid-argument", "Annual interest rate must be between 0 and 100 percent.");
    }
    const accountRef = db.collection("accounts").doc(accountId);
    const auditRef = db.collection("accountAudits").doc();
    await db.runTransaction(async (transaction) => {
      const account = await transaction.get(accountRef);
      if (!account.exists || account.get("type") !== "saving") {
        throw new ApiError("not-found", "Saving account was not found.");
      }
      transaction.update(accountRef, { interestRate: rate });
      transaction.create(auditRef, {
        accountId,
        action: "interest_rate_changed",
        oldValue: account.get("interestRate") || 0,
        newValue: rate,
        officerId: uid,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    return { accountId, interestRate: rate };
  };

  return actions;
};
