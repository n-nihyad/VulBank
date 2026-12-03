const ApiError = require("../shared/api-error");
const transactionalEmail = require("../shared/email/template");

module.exports = function onboardingEmail({ apiKey, from }) {
  return {
    ensureReady() {
      if (!apiKey?.trim() || !from?.trim()) {
        throw new ApiError("failed-precondition", "Customer onboarding email is not configured.");
      }
    },
    async send({ uid, email, password }) {
      const request = {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": `customer-onboarding/${uid}`,
        },
        body: JSON.stringify({
          from,
          to: [email],
          subject: "VulBank · Tài khoản của bạn đã sẵn sàng",
          ...transactionalEmail({
            preview: "Thông tin đăng nhập VulBank.",
            category: "Mở tài khoản",
            heading: "Tài khoản của bạn đã sẵn sàng",
            introduction: "Tài khoản VulBank của bạn đã được xác minh và tạo thành công.",
            fields: [{ label: "Email đăng nhập", value: email }, { label: "Mật khẩu ban đầu", value: password }],
            nextStep: {
              title: "Đăng nhập lần đầu",
              description: "Mở ứng dụng VulBank, đăng nhập và đổi mật khẩu.",
            },
          }),
        }),
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await fetch("https://api.resend.com/emails", { ...request, signal: AbortSignal.timeout(5000) });
          if (response.ok) return true;
          if (response.status < 500 && ![409, 429].includes(response.status)) break;
        } catch {
          // A timeout can occur after acceptance. Retry with the same idempotency key.
        }
      }
      return false;
    },
  };
};
