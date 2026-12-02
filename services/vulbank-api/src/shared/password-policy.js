const ApiError = require("./api-error");

module.exports = function requireStrongPassword(password) {
  if (typeof password !== "string" || password.length < 10 || password.length > 128
    || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^a-zA-Z0-9\s]/.test(password)) {
    throw new ApiError("invalid-argument", "Use 10–128 characters with upper/lowercase letters, a number and a symbol.");
  }
  return password;
};
