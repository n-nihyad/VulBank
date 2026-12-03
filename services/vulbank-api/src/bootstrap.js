const { initializeApp, getApps, cert, applicationDefault } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getAppCheck } = require("firebase-admin/app-check");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { createClient } = require("@supabase/supabase-js");
const ApiError = require("./shared/api-error");
const createApp = require("./http");
const { cloudProject, proxyHops } = require("./shared/runtime-config");
const { requireBankingSession } = require("./shared/validation");

module.exports = function bootstrap(env = process.env) {
  const projectId = cloudProject(env);
  const trustProxy = proxyHops(env.TRUST_PROXY_HOPS);
  let credential = applicationDefault();
  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    let account;
    try { account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON); }
    catch { throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON must contain valid service-account JSON."); }
    if (account.project_id !== projectId) throw new Error("Firebase service account must belong to FIREBASE_PROJECT_ID.");
    credential = cert(account);
  }
  const firebase = getApps().find((app) => app.name === "vulbank-api")
    || initializeApp({ projectId, credential }, "vulbank-api");
  if (firebase.options.projectId !== projectId) throw new Error("The initialized Firebase app belongs to another project.");
  const auth = getAuth(firebase);
  const db = getFirestore(firebase);
  const storage = require("./identity/storage")({ url: env.SUPABASE_URL, key: env.SUPABASE_SECRET_KEY,
    bucket: env.SUPABASE_EKYC_BUCKET || "ekyc", makeClient: createClient });
  return createBankingApp({ env, db, auth, storage, trustProxy,
    verifyAppCheck: (token) => getAppCheck(firebase).verifyToken(token) });
};

function createBankingApp({ env, db, auth, storage, trustProxy, verifyAppCheck }) {
  const face = require("./identity/face-verification")({ url: env.FACE_VERIFICATION_URL, key: env.FACE_SERVICE_API_KEY, storage });
  const passwordRecovery = require("./identity/password-recovery")({ db, auth, face, FieldValue, Timestamp });
  const deviceLogin = require("./identity/device-login")({ db, FieldValue, Timestamp, auth });
  const systemOtp = require("./transactions/system-otp")({ db, FieldValue, secret: env.TRANSACTION_AUTH_SECRET });
  const notifications = require("./shared/notifications")({ db, FieldValue });
  const catalog = require("./demo/catalog")({ db, FieldValue });
  const services = require("./demo/services")({ db, FieldValue, Timestamp, catalog });
  const cash = require("./accounts/cash-deposits")({ db, FieldValue, Timestamp, notifications });
  const operations = require("./demo/payments")({ db, FieldValue, catalog, services, cash });
  const transactions = require("./transactions/transaction-service")({ db, FieldValue, Timestamp, HttpsError: ApiError,
    operations, notifications, systemOtp, face,
    validateExecution: (operation) => {
      require("./transactions/production-policy").requireIntegratedOperation(operation,
        { vnpaySandboxEnabled: env.VNPAY_ENABLED === "true" });
      if (operation.fundingMethod === "vnpay") require("./transactions/vnpay-config")(env);
    },
    gatewayConfig: () => require("./transactions/vnpay-config")(env),
  });
  const phoneChange = require("./accounts/change-phone")({ db, auth, face, FieldValue, Timestamp });
  const actions = {
    ...require("./accounts/customer-settings")({ db, auth, FieldValue, Timestamp }),
    ...require("./accounts/customer-access")({ db, auth, FieldValue }),
    ...require("./identity/security-audit")({ db, FieldValue }),
    ...require("./identity/avatar-actions")({ db, FieldValue, Timestamp, storage }),
    ...require("./identity/enrollment-photo")({ db, storage }),
    ...systemOtp.actions,
    registerBiometricLogin: deviceLogin.register,
    beginPhoneLiveness: phoneChange.begin,
    changeCustomerPhone: phoneChange.change,
    ...require("./accounts/phone-change-requests")({ db, storage, FieldValue, phoneChange, notifications }),
    ...require("./accounts/account-actions")({ db, auth, FieldValue, storage,
      onboardingEmail: require("./accounts/onboarding-email")({
        apiKey: env.RESEND_API_KEY, from: env.ONBOARDING_EMAIL_FROM,
      }),
      validateOpeningBalance: require("./transactions/production-policy").requireFundedOpeningBalance }),
    ...notifications.actions, ...services.actions, ...operations.actions,
    postCashDeposit: cash.postCashDeposit, getCashRequests: cash.getCashRequests, cancelCashRequest: cash.cancelCashRequest,
    beginTransaction: transactions.begin,
    completeTransaction: transactions.complete,
    beginTransactionLiveness: transactions.beginFace,
    completeTransactionWithFace: transactions.completeFace,
    getTransactionStatus: transactions.status,
    getTransactionActivity: transactions.activity,
    cancelTransaction: transactions.cancel,
    getPaymentStatus: transactions.paymentStatus,
    createChatSession: (request) => require("./chatbot/chatbot-handler").createChatSession({ db, FieldValue }, request),
    chatbotReply: require("./chatbot/chatbot-handler")({ db, FieldValue,
      key: env.CHATBOT_AI_ENABLED === "true" ? env.GEMINI_API_KEY : "", model: env.GEMINI_MODEL }),
    nearestBranchRoute: require("./branches/branch-routes")({ db, HttpsError: ApiError,
      key: () => env.ROUTES_ENABLED === "true" ? env.GEOAPIFY_API_KEY : "" }),
  };
  return createApp({ actions, ipn: transactions.ipn, trustProxy,
    enforceAppCheck: env.ENFORCE_APP_CHECK === "true",
    passwordRecovery, deviceLogin,
    verifyIdToken: async (token, revoked) => requireBankingSession(db, await auth.verifyIdToken(token, revoked)),
    verifyAppCheck,
  });
}

module.exports.createBankingApp = createBankingApp;
