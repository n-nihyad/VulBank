const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { EventEmitter, once } = require("node:events");
const startServer = require("../../src/shared/server-lifecycle");
const { proxyHops, serverPort } = require("../../src/shared/runtime-config");

test("server drains an in-flight request on SIGTERM and removes its signal handlers", async () => {
  const control = new EventEmitter(), events = [];
  control.exit = () => assert.fail("Graceful shutdown must not force exit");
  let finish, received;
  const started = new Promise((resolve) => { received = resolve; });
  const gate = new Promise((resolve) => { finish = resolve; });
  const app = http.createServer(async (_request, response) => { received(); await gate; response.end("ok"); });
  const server = startServer(app, { port: 0, processControl: control, log: (event) => events.push(event) });
  await once(server, "listening");
  assert.equal(server.requestTimeout, 60000);
  const response = fetch(`http://127.0.0.1:${server.address().port}`);
  await started;
  const closed = once(server, "close");
  control.emit("SIGTERM");
  assert.equal(server.listening, false);
  finish();
  assert.equal(await (await response).text(), "ok");
  await closed;
  assert.equal(control.listenerCount("SIGTERM"), 0);
  assert.deepEqual(events.map((event) => event.event), ["server_started", "server_stopping", "server_stopped"]);
});

test("runtime config rejects invalid ports and unsafe proxy hop counts", () => {
  assert.equal(serverPort(), 3000); assert.equal(serverPort("8080"), 8080);
  assert.equal(proxyHops(), 0); assert.equal(proxyHops("1"), 1);
  for (const value of ["0", "-1", "65536", "abc", "3000.5"]) assert.throws(() => serverPort(value));
  for (const value of ["true", "-1", "6", "1.5"]) assert.throws(() => proxyHops(value));
});
