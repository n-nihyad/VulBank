const { test } = require("node:test");
const assert = require("node:assert/strict");
const onboardingEmail = require("../../src/accounts/onboarding-email");

test("onboarding sends matching HTML and text, embeds the registered brand and escapes credentials", async (t) => {
  let submitted;
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(request.headers["Idempotency-Key"], "customer-onboarding/test-user");
    submitted = JSON.parse(request.body);
    return { ok: true };
  });
  const sender = onboardingEmail({ apiKey: "local", from: "VulBank <bank@example.test>" });
  assert.equal(await sender.send({ uid: "test-user", email: "customer@example.test", password: 'A<&"1' }), true);
  assert.deepEqual(submitted.to, ["customer@example.test"]);
  assert.match(submitted.text, /Mật khẩu ban đầu: A<&"1/);
  assert.match(submitted.html, /A&lt;&amp;&quot;1/);
  assert.doesNotMatch(submitted.html, /href=/);
  assert.match(submitted.html, /Đăng nhập lần đầu/);
  assert.match(submitted.html, /cid:vulbank-logo/);
  assert.equal(submitted.attachments[0].content_id, "vulbank-logo");
  assert.equal(Buffer.from(submitted.attachments[0].content, "base64").subarray(1, 4).toString(), "PNG");
});
