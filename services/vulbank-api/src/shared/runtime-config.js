function cloudProject(env, inherited = process.env) {
  const projectId = env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error("Set FIREBASE_PROJECT_ID before starting the API.");
  const localRouting = ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST", "FIREBASE_STORAGE_EMULATOR_HOST",
    "STORAGE_EMULATOR_HOST", "FUNCTIONS_EMULATOR", "BANK_TEST_EMULATORS"];
  if (projectId.startsWith("demo-") || localRouting.some((key) => env[key] || inherited[key])) {
    throw new Error("Cloud Firebase configuration is required. Remove local routing environment variables.");
  }
  return projectId;
}

function proxyHops(value = "0") {
  if (!/^[0-5]$/.test(String(value))) throw new Error("TRUST_PROXY_HOPS must be an integer from 0 to 5.");
  return Number(value);
}

function serverPort(value = "3000") {
  if (!/^\d{1,5}$/.test(String(value)) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535.");
  }
  return Number(value);
}

module.exports = { cloudProject, proxyHops, serverPort };
