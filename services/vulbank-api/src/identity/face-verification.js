const { Blob } = require("node:buffer");
const ApiError = require("../shared/api-error");
const { MAX_IMAGE_BYTES, imageType } = require("./storage");

function decodeImage(value) {
  if (typeof value !== "string" || value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4
    || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new ApiError("invalid-argument", "Vui lòng tải ảnh JPEG hoặc PNG không quá 5 MiB.");
  }
  const bytes = Buffer.from(value, "base64");
  const type = imageType(bytes);
  if (!type || bytes.length > MAX_IMAGE_BYTES) {
    throw new ApiError("invalid-argument", "Vui lòng tải ảnh JPEG hoặc PNG không quá 5 MiB.");
  }
  return { bytes, type };
}

function requireReference(profile) {
  const path = require("./identity-reference")(profile);
  if (!path) throw new ApiError("failed-precondition", "Chưa có ảnh eKYC tại quầy. Vui lòng liên hệ nhân viên để bổ sung ảnh đăng ký.");
  return path;
}

module.exports = function createFaceVerification({ url, key, storage, fetcher = fetch }) {
  async function compare(reference, candidate) {
    let endpoint;
    try {
      endpoint = new URL(url);
      if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash
        || (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:"
          && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname))) || !key || key.length < 32) throw new Error();
      endpoint.pathname = endpoint.pathname.replace(/\/$/, "") + "/v1/verify";
    } catch {
      throw new ApiError("failed-precondition", "Face Verification Service is not configured.");
    }
    const body = new globalThis.FormData();
    body.set("reference_image", new Blob([reference.bytes], { type: reference.type }), "reference");
    body.set("candidate_image", new Blob([candidate.bytes], { type: candidate.type }), "candidate");
    let response, result;
    try {
      response = await fetcher(endpoint, { method: "POST", headers: { "X-Service-API-Key": key },
        body, signal: AbortSignal.timeout(25000), redirect: "error" });
      if (response.ok) result = await response.json();
    } catch {
      throw new ApiError("unavailable", "Dịch vụ xác minh khuôn mặt tạm thời không khả dụng.");
    }
    if ([413, 422].includes(response.status)) throw new ApiError("invalid-argument", "Ảnh không hợp lệ. Vui lòng chụp lại.");
    if (!response.ok || !["MATCH", "NO_MATCH", "REVIEW_REQUIRED"].includes(result?.decision)) {
      throw new ApiError("unavailable", "Dịch vụ xác minh khuôn mặt tạm thời không khả dụng.");
    }
    if (result.decision !== "MATCH" || result.reference_face_count !== 1 || result.candidate_face_count !== 1) {
      throw new ApiError("failed-precondition", result.decision === "NO_MATCH"
        ? "Khuôn mặt không khớp với ảnh tham chiếu. Vui lòng kiểm tra và chụp lại."
        : "Chưa đủ điều kiện xác minh. Vui lòng chụp ảnh rõ, đủ sáng và chỉ có một người.");
    }
  }
  return {
    compare,
    async verifyRegistered(path, candidate) { await compare(await storage.readImage(path), candidate); },
  };
};
module.exports.decodeImage = decodeImage;
module.exports.requireReference = requireReference;
