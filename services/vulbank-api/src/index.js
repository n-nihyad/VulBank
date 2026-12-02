if (require.main === module) {
  try {
    const { serverPort } = require("./shared/runtime-config");
    const port = serverPort(process.env.PORT);
    require("./shared/server-lifecycle")(require("./bootstrap")(), { port });
  } catch {
    // Startup errors may originate from credential parsing. Do not print their payloads.
    console.error(JSON.stringify({ event: "server_start_failed", message: "Check runtime dependencies, cloud credentials and environment configuration." }));
    process.exitCode = 1;
  }
} else {
  module.exports = require("./bootstrap")();
}
