#!/usr/bin/env node
// Bench-only TCP relay with transport faults, placed between the SSH reverse tunnel and the pilot hub (GENESIS side).
// It never touches the hub, the device or the payload; it only decides whether bytes are forwarded.
// Usage: node fault-relay.mjs <listenPort> <targetPort> <controlDir>
//   <controlDir>/relay-faults.json  {"arm": "<id>", "rules": [{"method","pathPrefix","nth","action","afterBodyBytes"}]}
//     action "cut-response": forward the whole request, read the hub's complete answer (so the hub has committed),
//                            then reset the client side without delivering a single response byte.
//     action "cut-request":  forward the headers plus `afterBodyBytes` body bytes, then cut both sides.
//   <controlDir>/relay-log.jsonl  one line per connection (method, path, bytes, status, action, push receipts).
import { appendFileSync, readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";

const [listen, target] = process.argv.slice(2, 4).map(Number);
const control = process.argv[4];
const FAULTS = join(control, "relay-faults.json");
const LOG = join(control, "relay-log.jsonl");
const counters = new Map(); // `${arm}#${rule}` -> matching connections seen
const fired = new Set();
let connSeq = 0;

function pickRule(method, path) {
  let plan;
  try { plan = JSON.parse(readFileSync(FAULTS, "utf8")); } catch { return null; }
  for (const [i, rule] of (plan.rules ?? []).entries()) {
    const key = plan.arm + "#" + i;
    if (fired.has(key) || rule.method !== method || !path.startsWith(rule.pathPrefix)) continue;
    const n = (counters.get(key) ?? 0) + 1;
    counters.set(key, n);
    if (n === (rule.nth ?? 1)) { fired.add(key); return { ...rule, arm: plan.arm, index: i }; }
  }
  return null;
}

function parseResponse(buf) {
  const end = buf.indexOf("\r\n\r\n");
  if (end < 0) return { status: null };
  const head = buf.subarray(0, end).toString("latin1");
  const status = Number(head.split(" ")[1]);
  const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? -1);
  const body = buf.subarray(end + 4);
  const out = { status, length, complete: length >= 0 && body.length >= length };
  if (/content-type:\s*application\/json/i.test(head) && out.complete) {
    try {
      const data = JSON.parse(body.subarray(0, length).toString("utf8"));
      // Only non-secret fields: receipts carry revision UUID, digest, seq, principal and role.
      if (data?.receipts) out.receipts = data.receipts;
      if (data?.highWater !== undefined) out.highWater = data.highWater;
      if (data?.received !== undefined) Object.assign(out, { blobStatus: data.status, received: data.received, size: data.size });
      if (data?.code) out.code = data.code;
    } catch { /* not json */ }
  }
  return out;
}

const log = (entry) => appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), relayPid: process.pid, ...entry }) + "\n");

const server = createServer((client) => {
  const id = ++connSeq;
  let head = Buffer.alloc(0);
  let upstream = null, rule = null, method = "", path = "", bodyStart = 0, up = 0, down = 0, done = false;
  let resp = Buffer.alloc(0);
  const finish = (extra) => { if (done) return; done = true; log({ conn: id, method, path, bytesUp: up, bytesDown: down, action: rule?.action ?? "forward", arm: rule?.arm, ...extra }); };

  const onClientData = (chunk) => {
    if (!upstream) {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      [method, path] = head.subarray(0, head.indexOf("\r\n")).toString("latin1").split(" ");
      bodyStart = end + 4;
      rule = pickRule(method, path);
      upstream = connect(target, "127.0.0.1");
      upstream.on("data", onUpstreamData);
      upstream.on("end", onUpstreamEnd);
      upstream.on("error", (e) => { finish({ upstreamError: e.code ?? e.message }); client.destroy(); });
      chunk = head;
    }
    if (rule?.action === "cut-request") {
      const allowed = bodyStart + rule.afterBodyBytes - up;
      if (allowed <= 0) return;
      const part = chunk.subarray(0, allowed);
      upstream.write(part);
      up += part.length;
      if (up >= bodyStart + rule.afterBodyBytes) {
        client.pause();
        // Let the hub read the partial body, then cut both legs of this one connection.
        setTimeout(() => {
          finish({ bodyBytesForwarded: up - bodyStart, cut: "request-mid-body" });
          upstream.destroy();
          client.resetAndDestroy();
        }, 400);
      }
      return;
    }
    upstream.write(chunk);
    up += chunk.length;
  };

  const onUpstreamData = (chunk) => {
    resp = resp.length < 256 * 1024 ? Buffer.concat([resp, chunk]) : resp;
    down += chunk.length;
    if (rule?.action === "cut-response") return; // hold every byte back from the client
    client.write(chunk);
  };

  const onUpstreamEnd = () => {
    const answer = parseResponse(resp);
    if (rule?.action === "cut-response") {
      // The hub has answered (so it committed); the client gets a reset and zero response bytes.
      finish({ ...answer, deliveredToClient: 0, cut: "response-after-hub-answer" });
      client.resetAndDestroy();
      return;
    }
    finish(answer);
    client.end();
  };

  client.on("data", onClientData);
  client.on("error", (e) => { finish({ clientError: e.code ?? e.message }); upstream?.destroy(); });
  client.on("close", () => { if (!done && rule?.action !== "cut-response") finish(upstream ? { clientClosed: true } : { clientClosed: true, note: "no request bytes (tcp reachability probe)" }); });
});

server.listen(listen, "127.0.0.1", () => {
  appendFileSync(LOG, "");
  console.log(JSON.stringify({ ready: true, port: server.address().port, pid: process.pid }));
});
