#!/usr/bin/env node
// Rehearsal stand-in for `ssh` used ONLY to exercise acceptance.mjs --remote on one host (bash -c locally, -R as a
// loopback relay). Results produced with it are single-host results, never a two-machine result.
// Use: node acceptance.mjs --remote rehearsal --ssh "<node> loopback-ssh.mjs" is not supported; pass --ssh <wrapper>.
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";

const argv = process.argv.slice(2);
let tunnel = null, i = 0;
for (; i < argv.length; i++) {
  if (["-o", "-i"].includes(argv[i])) i++;
  else if (argv[i] === "-R") tunnel = argv[++i];
  else if (argv[i] !== "-N") break;
}
const command = argv.slice(i + 1).join(" ");
if (tunnel) {
  const [, listen, , target] = tunnel.split(":");
  createServer((c) => { const u = connect(Number(target), "127.0.0.1"); c.pipe(u).pipe(c); c.on("error", () => u.destroy()); u.on("error", () => c.destroy()); })
    .listen(Number(listen), "127.0.0.1");
} else {
  const child = spawn("bash", ["-c", command], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
}
