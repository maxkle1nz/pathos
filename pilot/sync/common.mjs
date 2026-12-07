// PATHOS sync pilot: shared wire helpers. Pilot-only; never imported by the CLI.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, writeSync } from "node:fs";
import { request } from "node:http";
import { dirname } from "node:path";

export const WIRE = "pathos-sync-pilot/1";
export const CHUNK = 64 * 1024;
export const SKEW_MS = 300_000;

// Canonical JSON (RFC 8785 subset: the pilot only carries strings, safe integers, booleans, null, arrays, objects).
export function canon(value) {
  if (Array.isArray(value)) return "[" + value.map(canon).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).filter((k) => value[k] !== undefined).sort()
      .map((k) => JSON.stringify(k) + ":" + canon(value[k])).join(",") + "}";
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Non-integer number in canonical form.");
  return JSON.stringify(value ?? null);
}

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// One revision on the wire: the portable CLI event plus the cross-bucket links the CLI cannot carry.
export function envelope(event, proof = null, inputs = []) {
  return { wire: WIRE, event, proof, inputs: [...inputs].sort() };
}
export const digestOf = (env) => sha256(canon({ wire: env.wire, event: env.event, proof: env.proof ?? null, inputs: env.inputs ?? [] }));

const signed = (key, parts) => createHmac("sha256", Buffer.from(key, "hex")).update(parts.join("\n")).digest("hex");
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
export function requestSignature(key, { method, path, device, ts, nonce, body }) {
  return signed(key, ["req", method, path, device, ts, nonce, sha256(body)]);
}
export function responseSignature(key, { status, nonce, body }) {
  return signed(key, ["res", String(status), nonce, sha256(body)]);
}

export function durableWrite(path, data) {
  const tmp = path + ".tmp-" + process.pid;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  syncDir(dirname(path));
}
export function syncDir(dir) {
  // Directory fsync is unsupported on Windows; the rename itself is atomic on NTFS and APFS.
  if (process.platform === "win32") return;
  try { const fd = openSync(dir, "r"); fsyncSync(fd); closeSync(fd); } catch { /* best effort */ }
}

export class WireError extends Error {
  constructor(message, { status = 0, code = "network", retryable = true, body } = {}) {
    super(message);
    Object.assign(this, { status, code, retryable, body });
  }
}

/**
 * Signed HTTP call. `fault` (pilot-only, seeded by the harness) can be:
 *  drop-request | drop-response | duplicate | truncate-body
 * Faults act only on this pilot connection; nothing else on the host is touched.
 */
export function call(cfg, method, path, payload, fault) {
  const body = payload === undefined ? Buffer.alloc(0)
    : Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const once = () => new Promise((resolve, reject) => {
    if (fault === "drop-request") return reject(new WireError("fault: request dropped before sending"));
    const url = new URL(cfg.hub);
    const ts = String(Date.now());
    const nonce = randomBytes(16).toString("hex");
    const sig = requestSignature(cfg.key, { method, path, device: cfg.device, ts, nonce, body });
    const req = request({
      host: url.hostname, port: url.port, path, method, agent: false, timeout: 20_000,
      headers: {
        "content-type": Buffer.isBuffer(payload) ? "application/octet-stream" : "application/json",
        "content-length": body.length, connection: "close",
        "x-ps-device": cfg.device, "x-ps-ts": ts, "x-ps-nonce": nonce, "x-ps-sig": sig,
      },
    }, (res) => {
      const parts = [];
      res.on("data", (c) => parts.push(c));
      res.on("error", (e) => reject(new WireError("response interrupted: " + e.message)));
      res.on("end", () => {
        const raw = Buffer.concat(parts);
        if (fault === "drop-response") return reject(new WireError("fault: response dropped after delivery"));
        const expected = responseSignature(cfg.key, { status: res.statusCode, nonce, body: raw });
        if (!safeEqual(res.headers["x-ps-sig"] ?? "", expected)) {
          return reject(new WireError("unauthenticated response", { status: res.statusCode, code: "bad-response-signature", retryable: false }));
        }
        const contentType = res.headers["content-type"] ?? "";
        const data = contentType.includes("json") ? JSON.parse(raw.toString("utf8") || "null") : raw;
        if (res.statusCode >= 400) {
          return reject(new WireError(data?.error ?? "hub error", {
            status: res.statusCode, code: data?.code ?? "hub", retryable: !!data?.retryable, body: data,
          }));
        }
        resolve(data);
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => reject(new WireError("transport: " + e.message)));
    if (fault === "truncate-body" && body.length > 1) {
      // Send headers plus half of the body, then cut this pilot connection.
      req.write(body.subarray(0, Math.floor(body.length / 2)), () => setTimeout(() => {
        req.destroy(new Error("fault: connection cut mid-body"));
      }, 50));
      return;
    }
    req.end(body);
  });
  if (fault === "duplicate") return once().catch(() => null).then(() => once());
  return once();
}
