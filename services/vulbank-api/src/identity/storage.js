const ApiError = require("../shared/api-error");
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
function imageType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  return null;
}

module.exports = function createIdentityStorage({ url, key, bucket, makeClient }) {
  let client;
  async function store() {
    if (!url || !/^https:\/\/[^/]+\/?$/.test(url) || !key || !bucket || !/^[a-zA-Z0-9_-]+$/.test(bucket)) {
      throw new ApiError("failed-precondition", "Private identity storage is not configured.");
    }
    client ||= makeClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.storage.getBucket(bucket);
    const limit = Number(data && data.file_size_limit);
    if (error || !data || data.public !== false || !limit || limit > MAX_IMAGE_BYTES
      || !Array.isArray(data.allowed_mime_types) || !data.allowed_mime_types.length
      || data.allowed_mime_types.some((type) => !["image/jpeg", "image/png"].includes(type))) {
      throw new ApiError("failed-precondition", "Configure private identity storage limited to JPEG/PNG and 5 MiB.");
    }
    return client.storage.from(bucket);
  }
  async function readImage(path) {
    const storage = await store();
    const { data: blob, error } = await storage.download(path);
    if (error || !blob) throw new ApiError("not-found", "Không tìm thấy ảnh đăng ký eKYC. Vui lòng liên hệ ngân hàng.");
    if (!blob.size || blob.size > MAX_IMAGE_BYTES) throw new ApiError("invalid-argument", "Identity image must be at most 5 MiB.");
    const bytes = Buffer.from(await blob.arrayBuffer());
    const type = imageType(bytes);
    if (!type || type !== blob.type) throw new ApiError("invalid-argument", "Upload a valid JPEG or PNG identity image.");
    return { bytes, type };
  }
  return {
    async createUpload(path) {
      const storage = await store();
      const { data, error } = await storage.createSignedUploadUrl(path, { upsert: false });
      if (error || !data) throw new ApiError("unavailable", "Unable to authorize identity upload.");
      return { uploadUrl: data.signedUrl, expiresInSeconds: 7200 };
    },
    async validate(path) {
      await readImage(path);
    },
    readImage,
    async saveImage(path, { bytes, type }) {
      const storage = await store();
      const { error } = await storage.upload(path, bytes, { contentType: type, upsert: false });
      if (error) throw new ApiError("unavailable", "Không thể lưu ảnh đăng ký eKYC.");
    },
    async removeImage(path) {
      const storage = await store();
      const { error } = await storage.remove([path]);
      if (error) throw new ApiError("unavailable", "Không thể xóa ảnh đăng ký eKYC.");
    },
    async createRead(path) {
      const storage = await store();
      const { data, error } = await storage.createSignedUrl(path, 60);
      if (error || !data) throw new ApiError("unavailable", "Unable to load identity photo.");
      return { imageUrl: data.signedUrl, expiresInSeconds: 60 };
    },
  };
};
module.exports.MAX_IMAGE_BYTES = MAX_IMAGE_BYTES;
module.exports.imageType = imageType;
