const { initializeApp, applicationDefault, cert, deleteApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldPath, FieldValue } = require("firebase-admin/firestore");
const accountEntries = require("../src/transactions/account-entries");
const { normalizeVietnamesePhoneNumber } = require("../src/shared/phone-number");

async function* pages(collection) {
  const query = collection.orderBy(FieldPath.documentId()).limit(100);
  let cursor;
  while (true) {
    const page = await (cursor ? query.startAfter(cursor) : query).get();
    yield* page.docs;
    if (page.size < 100) return;
    cursor = page.docs.at(-1);
  }
}

async function ledgerChanges(db, row, read) {
  const data = row.data();
  for (const side of ["source", "destination"]) {
    const accountId = data[`${side}AccountId`];
    const ownerKey = `${side}OwnerId`;
    if (!data[ownerKey] && accountId && typeof accountId === "string" && !accountId.includes("/")) {
      const account = await read(db.collection("accounts").doc(accountId));
      data[ownerKey] = account.get("ownerId");
    }
  }
  data.createdAt ||= data.completedAt;
  return {
    entries: data.createdAt ? accountEntries(row.id, data) : [],
    incomplete: !data.createdAt || !data.sourceAccountId || !data.sourceOwnerId
      || Boolean(data.destinationAccountId && !data.destinationBankName && !data.destinationOwnerId),
    hasReview: Object.hasOwn(data, "faceReview"),
    faceReview: data.faceReview,
  };
}

async function migrateLedger(db, apply, report) {
  for await (const row of pages(db.collection("transactions"))) {
    const changes = !apply ? await ledgerChanges(db, row, (ref) => ref.get()) : await db.runTransaction(async (tx) => {
      const current = await tx.get(row.ref);
      if (!current.exists) return null;
      const work = await ledgerChanges(db, current, (ref) => tx.get(ref));
      if (work.hasReview) {
        const privateRef = db.collection("transactionPrivate").doc(row.id);
        if (work.faceReview != null && !(await tx.get(privateRef)).exists) {
          tx.create(privateRef, { faceReview: work.faceReview });
        }
        tx.update(row.ref, { faceReview: FieldValue.delete() });
      }
      for (const [id, entry] of work.entries) tx.set(db.collection("accountEntries").doc(id), entry);
      return work;
    });
    if (!changes) continue;
    report.transactions++;
    report.entries += changes.entries.length;
    report.legacyReviews += Number(changes.hasReview);
    if (changes.incomplete) report.issues.push({ transactionId: row.id, code: "incomplete-history" });
  }
}

async function migratePhones(db, auth, apply, report) {
  const phones = require("../src/accounts/phone-registry")({ db });
  const profiles = [];
  const counts = new Map();
  for await (const row of pages(db.collection("users"))) {
    if (!["customer", "officer"].includes(row.get("role"))) continue;
    const stored = row.get("phone");
    try {
      const authUser = await auth.getUser(row.id);
      if (!stored && !authUser.phoneNumber) continue;
      const phone = normalizeVietnamesePhoneNumber(stored || authUser.phoneNumber);
      if (!phone) throw Object.assign(new Error(), { code: "invalid-profile-phone" });
      profiles.push({ row, stored, phone, authUser });
      counts.set(phone, (counts.get(phone) || 0) + 1);
    } catch (error) {
      report.issues.push({ uid: row.id, code: error.code || "phone-sync-failed" });
    }
  }
  for (const { row, stored, phone, authUser } of profiles) {
    try {
      if (counts.get(phone) > 1) throw Object.assign(new Error(), { code: "duplicate-firestore-phone" });
      if ((await db.collection("customerPhoneChanges").doc(row.id).get()).exists) {
        throw Object.assign(new Error(), { code: "phone-approval-pending" });
      }
      let owner;
      try { owner = await auth.getUserByPhoneNumber(phone); }
      catch (error) { if (error.code !== "auth/user-not-found") throw error; }
      if (owner && owner.uid !== row.id) throw Object.assign(new Error(), { code: "duplicate-auth-phone" });
      const customer = row.get("role") === "customer";
      const check = async (tx) => {
        const current = await tx.get(row.ref);
        if (current.get("phone") !== stored || current.get("role") !== row.get("role")
            || (await tx.get(db.collection("customerPhoneChanges").doc(row.id))).exists) {
          throw Object.assign(new Error(), { code: "profile-changed" });
        }
        await phones.claim(tx, row.id, phone, null, { lookupOnly: true });
      };
      const index = customer && await phones.ref(phone).get();
      const indexMissing = customer && (!index.exists || index.get("uid") !== row.id);
      const needsSync = authUser.phoneNumber !== phone || stored !== phone || indexMissing;
      if (!needsSync) continue;
      await db.runTransaction(check);
      if (apply) {
        if (authUser.phoneNumber !== phone) await auth.updateUser(row.id, { phoneNumber: phone });
        await db.runTransaction(async (tx) => {
          await check(tx);
          if (customer) {
            const accounts = await tx.get(db.collection("accounts").where("ownerId", "==", row.id));
            const preferred = accounts.docs.filter((account) => account.get("status") === "active"
              && ["checking", "saving"].includes(account.get("type")))
              .sort((a, b) => Number(b.get("type") === "checking") - Number(a.get("type") === "checking")
                || a.id.localeCompare(b.id))[0];
            const persist = await phones.claim(tx, row.id, phone, preferred && { id: preferred.id, type: preferred.get("type") });
            persist();
          }
          if (stored !== phone) tx.update(row.ref, { phone });
        });
      }
      report.phones += 1;
    } catch (error) {
      report.issues.push({ uid: row.id, code: error.code || "phone-sync-failed" });
    }
  }
}

async function migrate({ db, auth, apply }) {
  const report = { apply, transactions: 0, entries: 0, legacyReviews: 0, phones: 0, issues: [] };
  await migrateLedger(db, apply, report);
  await migratePhones(db, auth, apply, report);
  return report;
}

async function main() {
  const [option, projectId, mode, ...extra] = process.argv.slice(2);
  if (option !== "--project" || !projectId || extra.length || mode !== undefined && mode !== "--apply") {
    throw new Error("Usage: node scripts/migrate-account-data.cjs --project <projectId> [--apply]");
  }
  const env = process.env;
  const emulator = projectId.startsWith("demo-");
  const local = (host) => /^(127\.0\.0\.1|localhost):\d+$/.test(host || "");
  if (emulator ? !local(env.FIRESTORE_EMULATOR_HOST) || !local(env.FIREBASE_AUTH_EMULATOR_HOST)
    : env.FIRESTORE_EMULATOR_HOST || env.FIREBASE_AUTH_EMULATOR_HOST || env.FIREBASE_PROJECT_ID !== projectId) {
    throw new Error("Both emulator hosts must be local for demo projects. Set FIREBASE_PROJECT_ID for cloud runs.");
  }
  let credential;
  if (!emulator) {
    const serviceAccount = env.FIREBASE_SERVICE_ACCOUNT_JSON && JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (serviceAccount && serviceAccount.project_id !== projectId) throw new Error("Firebase service account project mismatch.");
    credential = serviceAccount ? cert(serviceAccount) : applicationDefault();
  }
  const app = initializeApp({ projectId, ...(credential && { credential }) });
  const db = getFirestore(app);
  try {
    const report = await migrate({ db, auth: getAuth(app), apply: mode === "--apply" });
    console.log(JSON.stringify(report, null, 2));
    if (report.issues.length) process.exitCode = 1;
  } finally {
    await db.terminate();
    await deleteApp(app);
  }
}

if (require.main === module) main().catch((error) => {
  console.error("Account data migration failed", { code: error.code || "migration-error", message: error.code ? undefined : error.message });
  process.exitCode = 1;
});
module.exports = migrate;
