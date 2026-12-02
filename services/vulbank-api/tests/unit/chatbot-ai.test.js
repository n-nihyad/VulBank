const { test } = require("node:test");
const assert = require("node:assert/strict");
const { classifyWithAi } = require("../../src/chatbot/chatbot-ai");
test("AI intent classification cannot return an arbitrary external link or response", async () => {
  const reply = await classifyWithAi("take me to my recent spending", {
    key: "test-only-key", model: "configured-model", fetchAi: async () => ({ ok: true, json: async () => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ intent: "monthly_transactions", deepLink: "https://attacker.test", response: "Payment completed" }) }] } }],
    }) }),
  });
  assert.equal(reply.deepLink, "vulbank://accounts/history?currentMonth=true");
  assert.equal(reply.provider, "gemini");
  assert.doesNotMatch(reply.response, /Payment completed/);
});
test("AI network or schema failures fall back to the tested local classifier", async () => {
  const fallback = await classifyWithAi("pay water bill", { key: "test-only-key", model: "configured-model",
    fetchAi: async () => { throw new Error("Offline"); } });
  assert.equal(fallback.intent, "water"); assert.equal(fallback.provider, "rules");
});
test("safe conversational context follows only an allowlisted previous action", async () => {
  const reply = await classifyWithAi("mở ở đâu", { language: "vi", previousIntent: "cash_counter" });
  assert.equal(reply.deepLink, "vulbank://counter");
  const unknown = await classifyWithAi("mở ở đâu", { previousIntent: "https://attacker.test" });
  assert.equal(unknown.deepLink, null);
});
