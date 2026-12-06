#!/usr/bin/env node
// Loopback TCP relay for one pilot device. Killing this process partitions only that device's pilot link.
// Usage: node link.mjs <listenPort> <targetPort>
import { createServer, connect } from "node:net";

const [listen, target] = process.argv.slice(2).map(Number);
const server = createServer((client) => {
  const upstream = connect(target, "127.0.0.1");
  client.pipe(upstream).pipe(client);
  const close = () => { client.destroy(); upstream.destroy(); };
  client.on("error", close);
  upstream.on("error", close);
});
server.listen(listen, "127.0.0.1", () => console.log(JSON.stringify({ ready: true, port: server.address().port, pid: process.pid })));
