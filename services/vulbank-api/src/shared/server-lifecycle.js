module.exports = function startServer(app, { port, shutdownTimeoutMs = 10000, processControl = process,
  log = (event) => console.log(JSON.stringify(event)) }) {
  const server = app.listen(port, "0.0.0.0", () => log({ event: "server_started", port: server.address().port }));
  server.requestTimeout = 60000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 5000;
  let stopping = false;
  function stop(signal) {
    if (stopping) return;
    stopping = true;
    log({ event: "server_stopping", signal });
    const timer = setTimeout(() => {
      log({ event: "server_shutdown_timeout" });
      server.closeAllConnections();
      processControl.exit(1);
    }, shutdownTimeoutMs);
    timer.unref();
    server.close((error) => {
      clearTimeout(timer);
      if (error) processControl.exitCode = 1;
      processControl.removeListener("SIGTERM", onTerm);
      processControl.removeListener("SIGINT", onInterrupt);
      log({ event: error ? "server_shutdown_failed" : "server_stopped" });
    });
  }
  const onTerm = () => stop("SIGTERM"), onInterrupt = () => stop("SIGINT");
  processControl.once("SIGTERM", onTerm);
  processControl.once("SIGINT", onInterrupt);
  server.on("error", (error) => {
    log({ event: "server_error", code: error.code });
    processControl.exitCode = 1;
    processControl.removeListener("SIGTERM", onTerm);
    processControl.removeListener("SIGINT", onInterrupt);
  });
  return server;
};
