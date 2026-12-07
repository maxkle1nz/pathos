#!/usr/bin/env node
// PATHOS sync pilot hub. Single writer, SQLite + hash-named proof files, loopback only.
// Usage: node hub.mjs <init|grant|revoke|serve|backup|inspect> --dir <hubDir> [...]
import { randomBytes, randomUUID } from "node:crypto";
import {
  appendFileSync, closeSync, cpSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync,
} from "node:fs";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { add, normalize, portable } from "../../skill/bin/memory.mjs";
import {
  CHUNK, SKEW_MS, WIRE, digestOf, requestSignature, responseSignature, safeEqual, sha256, syncDir,
} from "./common.mjs";

const HEX64 = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? true : argv[++i];
    else out._.push(argv[i]);
  }
  return out;
}

export function openHub(dir) {
  mkdirSync(join(dir, "blobs"), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, "hub.sqlite"));
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;");
  db.exec(
    "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, slug TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0);" +
    "CREATE TABLE IF NOT EXISTS grants (device TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id)," +
    " role TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL);" +
    // Same shape as the CLI events table so the CLI's add() validates parents and proof links here.
    "CREATE TABLE IF NOT EXISTS events (project TEXT NOT NULL, revision TEXT NOT NULL, payload TEXT NOT NULL," +
    " PRIMARY KEY(project, revision));" +
    "CREATE TABLE IF NOT EXISTS log (project TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, revision TEXT," +
    " digest TEXT, principal TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project, seq));" +
    "CREATE UNIQUE INDEX IF NOT EXISTS log_revision ON log(project, revision) WHERE revision IS NOT NULL;" +
    "CREATE TABLE IF NOT EXISTS blobs (sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL, received INTEGER NOT NULL," +
    " status TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS nonces (device TEXT NOT NULL, nonce TEXT NOT NULL, at INTEGER NOT NULL," +
    " PRIMARY KEY(device, nonce));",
  );
  return db;
}

function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

class HubError extends Error {
  constructor(status, code, message, retryable = false, extra = {}) {
    super(message);
    Object.assign(this, { status, code, retryable, extra });
  }
}

function appendLog(db, project, kind, principal, body, revision = null, digest = null) {
  db.prepare("UPDATE projects SET counter = counter + 1 WHERE id=?").run(project);
  const { counter } = db.prepare("SELECT counter FROM projects WHERE id=?").get(project);
  db.prepare("INSERT INTO log VALUES (?, ?, ?, ?, ?, ?, ?)").run(project, counter, kind, revision, digest, principal, JSON.stringify(body));
  return counter;
}

const blobPath = (dir, hash, part = false) => join(dir, "blobs", hash + (part ? ".part" : ""));

// ---------- push: validate and commit a batch of envelopes under the project lock ----------
function push(db, dir, grant, body) {
  if (!Array.isArray(body?.items) || !body.items.length || body.items.length > 200) throw new HubError(400, "batch", "Send 1 to 200 items.");
  return tx(db, () => {
    // Re-check the grant inside the same lock as revocation: a push authenticated earlier cannot commit after it.
    const current = db.prepare("SELECT status, version FROM grants WHERE device=?").get(grant.device);
    if (current?.status !== "active") throw new HubError(403, "revoked", "Device grant was revoked.");
    if (current.version !== grant.version) throw new HubError(403, "grant-changed", "Device grant changed; re-authenticate.", true);
    if (body.project !== grant.project) throw new HubError(403, "project", "Device is not granted this project.");
    const project = grant.project;
    const existing = db.prepare("SELECT payload FROM events WHERE project=? ORDER BY rowid").all(project).map((r) => JSON.parse(r.payload));
    const receipts = [];
    for (const item of body.items) {
      if (item?.wire !== WIRE) throw new HubError(400, "wire", "Unknown wire version; refuse rather than drop fields.");
      let event;
      try {
        event = normalize(item.event, true);
      } catch (error) {
        throw new HubError(422, "invalid-event", error.message);
      }
      const env = { wire: WIRE, event: portable(event), proof: item.proof ?? null, inputs: [...(item.inputs ?? [])].sort() };
      const digest = digestOf(env);
      if (item.digest !== digest) throw new HubError(422, "digest-mismatch", "Canonical digest differs for " + event.revision);
      const prior = db.prepare("SELECT l.seq, l.digest, l.principal, g.role FROM log l LEFT JOIN grants g ON g.device=l.principal" +
        " WHERE l.project=? AND l.revision=?").get(project, event.revision);
      if (prior) {
        if (prior.digest !== digest) {
          throw new HubError(409, "revision-digest-conflict", "Revision " + event.revision + " already has different content.", false, { revision: event.revision });
        }
        receipts.push({ revision: event.revision, digest, seq: prior.seq, sha256: env.proof?.sha256 ?? null, principal: prior.principal, role: prior.role, duplicate: true });
        continue;
      }
      // Hard rule: approved decisions need the coordinator grant. Multi-parent resolutions by workers are kept
      // (history is never dropped) but attributed; resume treats them as not actionable until a coordinator resolves.
      if (grant.role !== "coordinator" && event.kind === "decision" && event.state === "approved") {
        throw new HubError(403, "role", "Approved decisions need the coordinator grant.", false, { revision: event.revision });
      }
      if (env.proof) {
        const { sha256: hash, size } = env.proof;
        if (event.kind !== "test" || event.state === "pending" || !HEX64.test(hash ?? "") || !Number.isSafeInteger(size)) {
          throw new HubError(422, "proof-link", "Proof bytes attach only to a completed test.");
        }
        const blob = db.prepare("SELECT size, status FROM blobs WHERE sha256=?").get(hash);
        if (blob?.status !== "complete" || blob.size !== size || !existsSync(blobPath(dir, hash))) {
          throw new HubError(409, "proof-not-durable", "Proof bytes for " + event.revision + " are not durable yet.", true);
        }
      }
      for (const input of env.inputs) {
        const target = existing.find((e) => e.revision === input);
        if (!UUID.test(input) || !target?.checkpoint || target.scope !== event.scope || !event.checkpoint) {
          throw new HubError(422, "input-link", "Inputs must be checkpoints of the same mission, already recorded.");
        }
      }
      try {
        add(db, project, event, existing, true);
      } catch (error) {
        throw new HubError(422, "invalid-link", error.message);
      }
      const seq = appendLog(db, project, "event", grant.device, env, event.revision, digest);
      receipts.push({ revision: event.revision, digest, seq, sha256: env.proof?.sha256 ?? null, principal: grant.device, role: grant.role, duplicate: false });
    }
    const { counter } = db.prepare("SELECT counter FROM projects WHERE id=?").get(project);
    return { receipts, highWater: counter };
  });
}

function pull(db, grant, query) {
  if (query.get("project") !== grant.project) throw new HubError(403, "project", "Device is not granted this project.");
  const after = Number(query.get("after") ?? 0), limit = Math.min(Math.max(Number(query.get("limit") ?? 100), 1), 500);
  const rows = db.prepare("SELECT l.seq, l.kind, l.revision, l.digest, l.principal, coalesce(g.role, l.principal) role, l.body" +
    " FROM log l LEFT JOIN grants g ON g.device=l.principal WHERE l.project=? AND l.seq>? ORDER BY l.seq LIMIT ?")
    .all(grant.project, after, limit);
  const { counter } = db.prepare("SELECT counter FROM projects WHERE id=?").get(grant.project);
  return { entries: rows.map((r) => ({ ...r, body: JSON.parse(r.body) })), highWater: counter };
}

// ---------- proof bytes: chunked, offset-checked, finalized only after hash verification ----------
function blobStatus(db, hash) {
  const row = db.prepare("SELECT size, received, status FROM blobs WHERE sha256=?").get(hash);
  return row ? { sha256: hash, ...row } : { sha256: hash, size: null, received: 0, status: "missing" };
}

function putChunk(db, dir, grant, hash, query, chunk) {
  const offset = Number(query.get("offset")), size = Number(query.get("size"));
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || size < 0 || chunk.length > CHUNK) throw new HubError(400, "chunk", "Bad chunk.");
  return tx(db, () => {
    if (db.prepare("SELECT status FROM grants WHERE device=?").get(grant.device)?.status !== "active") throw new HubError(403, "revoked", "Device grant was revoked.");
    const row = blobStatus(db, hash);
    if (row.status === "complete") return row;
    if (row.status !== "missing" && row.size !== size) throw new HubError(409, "size", "Declared size changed.");
    if (offset !== row.received) throw new HubError(409, "offset", "Resume from the recorded offset.", true, { received: row.received });
    if (offset + chunk.length > size) throw new HubError(400, "overflow", "Chunk exceeds declared size.");
    const fd = openSync(blobPath(dir, hash, true), offset === 0 ? "w" : "a", 0o600);
    try { appendFileSync(fd, chunk); fsyncSync(fd); } finally { closeSync(fd); }
    db.prepare("INSERT INTO blobs VALUES (?, ?, ?, 'incomplete') ON CONFLICT(sha256) DO UPDATE SET received=excluded.received, status='incomplete'")
      .run(hash, size, offset + chunk.length);
    return blobStatus(db, hash);
  });
}

function commitBlob(db, dir, grant, hash) {
  return tx(db, () => {
    if (db.prepare("SELECT status FROM grants WHERE device=?").get(grant.device)?.status !== "active") throw new HubError(403, "revoked", "Device grant was revoked.");
    const row = blobStatus(db, hash);
    if (row.status === "complete") return row;
    if (row.status !== "incomplete" || row.received !== row.size) throw new HubError(409, "incomplete", "Bytes are incomplete.", true, row);
    const part = blobPath(dir, hash, true);
    if (sha256(readFileSync(part)) !== hash) {
      rmSync(part, { force: true });
      db.prepare("DELETE FROM blobs WHERE sha256=?").run(hash);
      throw new HubError(422, "hash-mismatch", "Uploaded bytes do not match their SHA-256; discarded.");
    }
    renameSync(part, blobPath(dir, hash));
    syncDir(join(dir, "blobs"));
    db.prepare("UPDATE blobs SET status='complete' WHERE sha256=?").run(hash);
    return blobStatus(db, hash);
  });
}

// ---------- authentication ----------
function authenticate(db, req, body) {
  const device = req.headers["x-ps-device"], ts = req.headers["x-ps-ts"], nonce = req.headers["x-ps-nonce"], sig = req.headers["x-ps-sig"];
  if (!device || !ts || !nonce || !sig) throw new HubError(401, "auth", "Missing pilot signature.");
  const grant = db.prepare("SELECT * FROM grants WHERE device=?").get(device);
  if (!grant) throw new HubError(401, "auth", "Unknown device.");
  if (!safeEqual(sig, requestSignature(grant.key, { method: req.method, path: req.url, device, ts, nonce, body }))) {
    throw new HubError(401, "auth", "Bad signature.");
  }
  if (Math.abs(Date.now() - Number(ts)) > SKEW_MS) throw new HubError(401, "clock", "Timestamp outside the allowed window.");
  try {
    db.prepare("INSERT INTO nonces VALUES (?, ?, ?)").run(device, nonce, Date.now());
  } catch {
    throw new HubError(401, "replay", "Nonce already used.");
  }
  db.prepare("DELETE FROM nonces WHERE at < ?").run(Date.now() - 2 * SKEW_MS);
  if (grant.status !== "active") throw new HubError(403, "revoked", "Device grant was revoked.");
  return { ...grant, nonce };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function faults(dir) {
  try { return JSON.parse(readFileSync(join(dir, "faults.json"), "utf8")); } catch { return {}; }
}

export function serve(dir, port, bind = "127.0.0.1") {
  // Loopback only. A private tunnel (SSH -R) forwards to this address; the hub never binds a routable interface.
  if (!["127.0.0.1", "::1"].includes(bind) || !isIP(bind)) throw new Error("The pilot hub binds only to 127.0.0.1 or ::1.");
  const db = openHub(dir);
  const server = createServer((req, res) => {
    const parts = [];
    let size = 0;
    req.on("data", (c) => { size += c.length; if (size <= CHUNK + 4 * 1024 * 1024) parts.push(c); });
    req.on("aborted", () => { parts.length = 0; });
    req.on("error", () => { parts.length = 0; });
    req.on("end", async () => {
      const body = Buffer.concat(parts);
      let grant = null;
      const reply = (status, data, binary = false) => {
        const raw = binary ? data : Buffer.from(JSON.stringify(data));
        const headers = { "content-type": binary ? "application/octet-stream" : "application/json", "content-length": raw.length };
        if (grant) headers["x-ps-sig"] = responseSignature(grant.key, { status, nonce: grant.nonce, body: raw });
        res.writeHead(status, headers).end(raw);
      };
      try {
        if (body.length !== Number(req.headers["content-length"] ?? 0)) throw new HubError(400, "short-body", "Body shorter than declared.");
        grant = authenticate(db, req, body);
        const url = new URL(req.url, "http://pilot");
        const route = req.method + " " + url.pathname;
        const blob = url.pathname.match(/^\/v1\/blob\/([a-f0-9]{64})(\/commit|\/status)?$/);
        if (route === "POST /v1/push") {
          const pause = faults(dir).pauseBeforeCommit;
          if (pause?.device === grant.device) await sleep(pause.ms);
          return reply(200, push(db, dir, grant, JSON.parse(body.toString("utf8"))));
        }
        if (route === "GET /v1/pull") return reply(200, pull(db, grant, url.searchParams));
        if (route === "GET /v1/hello") {
          const project = db.prepare("SELECT id, slug FROM projects WHERE id=?").get(grant.project);
          return reply(200, { wire: WIRE, project, device: grant.device, role: grant.role, now: Date.now() });
        }
        if (blob && req.method === "GET" && blob[2] === "/status") return reply(200, blobStatus(db, blob[1]));
        if (blob && req.method === "PUT" && !blob[2]) return reply(200, putChunk(db, dir, grant, blob[1], url.searchParams, body));
        if (blob && req.method === "POST" && blob[2] === "/commit") return reply(200, commitBlob(db, dir, grant, blob[1]));
        if (blob && req.method === "GET" && !blob[2]) {
          const row = blobStatus(db, blob[1]);
          if (row.status !== "complete" || !existsSync(blobPath(dir, blob[1]))) throw new HubError(409, "not-durable", "Proof bytes are not complete.", true, row);
          return reply(200, readFileSync(blobPath(dir, blob[1])), true);
        }
        throw new HubError(404, "route", "Unknown route.");
      } catch (error) {
        const known = error instanceof HubError;
        if (!known) console.error(JSON.stringify({ hubError: error.message }));
        reply(known ? error.status : 500, { error: error.message, code: known ? error.code : "internal", retryable: known ? error.retryable : true, ...(known ? error.extra : {}) });
      }
    });
  });
  return new Promise((ok) => server.listen(port, bind, () => ok({ server, db, port: server.address().port })));
}

// ---------- owner/admin commands (run locally on the hub host) ----------
function main() {
  const a = args(process.argv.slice(2));
  const dir = resolve(a.dir ?? "");
  if (!a.dir) throw new Error("--dir is required");
  const [command] = a._;
  if (command === "serve") {
    return serve(dir, Number(a.port ?? 0), a.bind ?? "127.0.0.1").then(({ port }) => {
      console.log(JSON.stringify({ ready: true, port, pid: process.pid }));
    });
  }
  const db = openHub(dir);
  let out;
  if (command === "init") {
    // The hub issues the project identity; the slug is display only.
    const id = randomUUID();
    db.prepare("INSERT INTO projects VALUES (?, ?, 0)").run(id, a.slug);
    out = { projectId: id, slug: a.slug };
  } else if (command === "grant") {
    const key = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO grants VALUES (?, ?, ?, ?, 'active', 1)").run(a.device, a.project, a.role ?? "worker", key);
    out = { device: a.device, project: a.project, role: a.role ?? "worker", key, version: 1 };
  } else if (command === "revoke") {
    out = tx(db, () => {
      const grant = db.prepare("SELECT * FROM grants WHERE device=?").get(a.device);
      db.prepare("UPDATE grants SET status='revoked', version=version+1 WHERE device=?").run(a.device);
      const seq = appendLog(db, grant.project, "revocation", "owner", { device: a.device, version: grant.version + 1 });
      return { device: a.device, revokedAtSeq: seq };
    });
  } else if (command === "backup") {
    // Database snapshot first, then the proof files it references.
    const target = resolve(a.out);
    mkdirSync(join(target, "blobs"), { recursive: true });
    db.exec("VACUUM INTO '" + join(target, "hub.sqlite").replace(/'/g, "''") + "'");
    for (const name of readdirSync(join(dir, "blobs")).filter((n) => HEX64.test(n))) cpSync(join(dir, "blobs", name), join(target, "blobs", name));
    out = { backup: target, blobs: readdirSync(join(target, "blobs")).length };
  } else if (command === "inspect") {
    const project = db.prepare("SELECT * FROM projects").get();
    out = {
      project, events: db.prepare("SELECT count(*) n FROM events").get().n,
      log: db.prepare("SELECT seq, kind, revision, principal FROM log ORDER BY seq").all(),
      blobs: db.prepare("SELECT * FROM blobs").all().map((b) => ({ ...b, file: existsSync(blobPath(dir, b.sha256)) ? statSync(blobPath(dir, b.sha256)).size : null })),
      grants: db.prepare("SELECT device, role, status, version FROM grants").all(),
    };
  } else throw new Error("Unknown hub command.");
  db.close();
  console.log(JSON.stringify(out));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  Promise.resolve().then(main).catch((error) => { console.error(JSON.stringify({ error: error.message })); process.exitCode = 1; });
}
