const ApiError = require('../shared/api-error');
const { requireAuth, requireText } = require('../shared/validation');

async function createChatSession({ db, FieldValue }, request) {
  const uid = requireAuth(request);
  const session = db.collection("chatSessions").doc();
  const quotaRef = db.collection("chatSessionLimits").doc(uid);
  await db.runTransaction(async (tx) => {
    const quota = await tx.get(quotaRef);
    const now = Date.now();
    const count = now - quota.get("windowStartedAtMs") < 3600_000 ? quota.get("count") : 0;
    if (count >= 30) throw new ApiError("resource-exhausted", "Too many chat sessions. Please try again later.");
    tx.set(quotaRef, { count: count + 1, windowStartedAtMs: count ? quota.get("windowStartedAtMs") : now });
    tx.create(session, { userId: uid, createdAt: FieldValue.serverTimestamp() });
  });
  return { sessionId: session.id };
}
module.exports = function createChatbotHandler({ db, FieldValue, key = '', model = '' }) {
  return async (request) => {
    const uid = requireAuth(request);
    const bankingProfile = await db.collection("users").doc(uid).get();
    if (!bankingProfile.exists || !["customer", "officer"].includes(bankingProfile.get("role"))) {
      throw new ApiError("permission-denied", "A banking profile is required for this service.");
    }
    const message = requireText(request.data && request.data.message, "message", 500);
    const sessionId = requireText(request.data && request.data.sessionId, "chat session ID", 100);
    const sessionRef = db.collection("chatSessions").doc(sessionId);
    const session = await sessionRef.get();
    if (!session.exists || session.get("userId") !== uid) {
      throw new ApiError("permission-denied", "Chat session does not belong to this user.");
    }

    const requestId = requireText(request.data && request.data.requestId, "message ID", 80);
    if (!/^[a-zA-Z0-9-]{20,80}$/.test(requestId)) throw new ApiError("invalid-argument", "Invalid message ID.");
    const cached = await sessionRef.collection("messages").doc(`${requestId}_1`).get();
    if (cached.exists) return { intent: cached.get("intent"), response: cached.get("text"), deepLink: cached.get("deepLink") };
    const quotaRef = db.collection("chatRequests").doc(uid);
    await db.runTransaction(async (transaction) => {
      const quota = await transaction.get(quotaRef);
      const now = Date.now();
      const sameWindow = quota.exists && now - quota.get("windowStartedAtMs") < 3600_000;
      if (quota.exists && now - quota.get("lastRequestedAtMs") < 2000
        || sameWindow && quota.get("count") >= 100) throw new ApiError("resource-exhausted", "Please wait before sending another message.");
      transaction.set(quotaRef, { lastRequestedAtMs: now, windowStartedAtMs: sameWindow ? quota.get("windowStartedAtMs") : now,
        count: sameWindow ? quota.get("count") + 1 : 1 });
    });
    const { intent, response, deepLink: destination, provider } = await require("./chatbot-ai").classifyWithAi(message, {
      key, model, language: request.data.language, previousIntent: session.get("lastIntent"),
    });
    return db.runTransaction(async (transaction) => {
      const userMessage = sessionRef.collection("messages").doc(`${requestId}_0`);
      const botMessage = sessionRef.collection("messages").doc(`${requestId}_1`);
      const existing = await transaction.get(botMessage);
      if (existing.exists) return { intent: existing.get("intent"), response: existing.get("text"), deepLink: existing.get("deepLink") };
      transaction.create(userMessage, { sender: "user", text: message, createdAt: FieldValue.serverTimestamp() });
      transaction.create(botMessage, { sender: "bot", text: response, intent, deepLink: destination, provider, createdAt: FieldValue.serverTimestamp() });
      transaction.update(sessionRef, { lastIntent: intent, updatedAt: FieldValue.serverTimestamp() });
      return { intent, response, deepLink: destination };
    });
  };
};
module.exports.createChatSession = createChatSession;
