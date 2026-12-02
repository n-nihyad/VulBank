const { cloudProject, proxyHops } = require("../src/shared/runtime-config");
const checks = [];
function check(name, validate) {
  try { validate(); checks.push({ name, ready: true }); }
  catch { checks.push({ name, ready: false }); }
}
const env = process.env;
const required = (name) => { if (typeof env[name] !== "string" || !env[name].trim()) throw new Error(name); return env[name]; };
const https = (name) => { const value = new URL(required(name)); if (value.protocol !== "https:" || value.username || value.password) throw new Error(name); };
check("Runtime dependencies installed", () => { for (const name of ["express", "firebase-admin/app", "@supabase/supabase-js"]) require.resolve(name); });
check("Firebase project and proxy settings", () => { cloudProject(env); proxyHops(env.TRUST_PROXY_HOPS); });
check("Firebase server credentials", () => {
  const account = JSON.parse(required("FIREBASE_SERVICE_ACCOUNT_JSON"));
  if (account.project_id !== env.FIREBASE_PROJECT_ID || !account.private_key || !account.client_email) throw new Error();
});
check("Private photo storage configuration", () => { https("SUPABASE_URL"); required("SUPABASE_SECRET_KEY"); });
check("Face Verification Service configuration", () => { https("FACE_VERIFICATION_URL"); if (required("FACE_SERVICE_API_KEY").length < 32) throw new Error(); });
check("Transaction authorization secret", () => { if (required("TRANSACTION_AUTH_SECRET").length < 32) throw new Error(); });
check("VNPay sandbox configuration", () => { if (env.VNPAY_ENABLED !== "true") throw new Error(); require("../src/transactions/vnpay-config")(env); });
check("Walking directions configuration", () => { if (env.ROUTES_ENABLED !== "true") throw new Error(); required("GEOAPIFY_API_KEY"); });
check("AI configuration or local intent fallback", () => {
  if (env.CHATBOT_AI_ENABLED === "true") { required("GEMINI_API_KEY"); if (!/^[\w.-]+$/.test(required("GEMINI_MODEL"))) throw new Error(); }
});
for (const item of checks) console.log(`${item.ready ? "READY" : "MISSING"}: ${item.name}`);
console.log("Configuration checks do not verify provider connectivity, deployed rules, device features or completed payments.");
process.exitCode = checks.every((item) => item.ready) ? 0 : 1;
