// Accept Vietnamese mobile numbers as entered locally, but store provider-ready numbers.
function normalizePhoneNumber(value) {
  if (typeof value !== "string" || value.length > 24) return null;
  let phone = value.trim().replace(/[\s.-]/g, "");
  if (/^0[35789][0-9]{8}$/.test(phone)) phone = `+84${phone.slice(1)}`;
  return /^\+[1-9][0-9]{7,14}$/.test(phone) ? phone : null;
}

function normalizeVietnamesePhoneNumber(value) {
  const phone = normalizePhoneNumber(value);
  return phone && /^\+84[35789][0-9]{8}$/.test(phone) ? phone : null;
}

module.exports = { normalizePhoneNumber, normalizeVietnamesePhoneNumber };
