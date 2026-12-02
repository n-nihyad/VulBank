const ApiError = require("./api-error");

function requireAuth(request) {
  if (!request.auth) throw new ApiError("unauthenticated", "Sign in to continue.");
  return request.auth.uid;
}

function requireText(value, field, maximumLength = 120) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximumLength) {
    throw new ApiError("invalid-argument", `Invalid ${field}.`);
  }
  return value.trim();
}

async function requireRole(db, uid, role) {
  const snapshot = await db.collection("users").doc(uid).get();
  if (!snapshot.exists || snapshot.get("role") !== role || snapshot.get("disabled") === true) {
    throw new ApiError("permission-denied", "Your account is not authorized for this action.");
  }
  return snapshot.data();
}

function requireRecentPassword(request, now = Date.now(), message = "Confirm your password again to continue.") {
  requireAuth(request);
  const age = now - request.auth.auth_time * 1000;
  if (!Number.isFinite(age) || age < -60000 || age > 300000
    || request.auth.firebase?.sign_in_provider !== "password") {
    throw new ApiError("unauthenticated", message);
  }
}

async function requireBankingSession(db, claims) {
  if (!claims?.uid) throw new ApiError("unauthenticated", "Sign in again to continue.");
  const profile = await db.collection("users").doc(claims.uid).get();
  if (!profile.exists || !["customer", "officer"].includes(profile.get("role")) || profile.get("disabled") === true) {
    throw new ApiError("permission-denied", "A banking profile is required.");
  }
  const cutoff = profile.get("sessionRevokedAtSeconds");
  if (cutoff !== undefined && (!Number.isFinite(cutoff) || !Number.isFinite(claims.auth_time) || claims.auth_time <= cutoff)) {
    throw new ApiError("unauthenticated", "Sign in again to continue.");
  }
  return claims;
}

module.exports = { requireAuth, requireText, requireRole, requireRecentPassword, requireBankingSession };
