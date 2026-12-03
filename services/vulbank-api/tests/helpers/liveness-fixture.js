const { randomBytes } = require("node:crypto");

function frames(marker = 2) {
  const capture = randomBytes(8);
  return Array.from({ length: 43 }, (_, index) => ({ at: index * 250,
    jpeg: Buffer.concat([Buffer.from([255, 216, 255, marker, index]), capture]).toString("base64") }));
}

module.exports = { frames };
