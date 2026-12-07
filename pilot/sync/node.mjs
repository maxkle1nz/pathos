#!/usr/bin/env node
// PATHOS sync pilot device. Reads one JSON operation on stdin, prints one JSON result.
// Every operation runs against a pilot-only PATHOS_MEMORY_HOME inside op.root; the default store is refused.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { arch, homedir, hostname, platform, release } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { CHUNK, WIRE, WireError, call, digestOf, durableWrite, envelope, sha256 } from "./common.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, "../../bin/pathos.mjs");
const MARKER = ".pathos-sync-pilot";
const PILOT_SCHEMA = 1;
const expand = (p) => (p?.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

function fail(message) { throw new Error(message); }

function paths(root) {
  const base = resolve(expand(root));
  return { base, home: join(base, "home"), project: join(base, "project"), blobs: join(base, "blobs"), config: join(base, "device.json") };
}

function guard(p) {
  const real = resolve(process.env.LOCALAPPDATA || homedir(), ".pathos", "memory");
  const rel = relative(p.base, p.home);
  if (resolve(p.home).toLowerCase() === real.toLowerCase() || rel.startsWith("..")) fail("Refusing a non-pilot memory home.");
  process.env.PATHOS_MEMORY_HOME = p.home;
}

function openState(p) {
  const db = new DatabaseSync(join(p.home, "state.sqlite"));
  db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version > PILOT_SCHEMA) fail("Store schema is newer than this pilot understands.");
  db.exec(
    "CREATE TABLE IF NOT EXISTS pilot_receipts (revision TEXT PRIMARY KEY, digest TEXT NOT NULL, seq INTEGER NOT NULL," +
    " principal TEXT NOT NULL, role TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS pilot_proofs (revision TEXT PRIMARY KEY, sha256 TEXT NOT NULL, size INTEGER NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS pilot_links (revision TEXT PRIMARY KEY, inputs TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS pilot_markers (seq INTEGER PRIMARY KEY, body TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS pilot_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);" +
    "PRAGMA user_version=" + PILOT_SCHEMA + ";",
  );
  return db;
}

function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try { const out = fn(); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; }
}

const meta = (db, key, fallback = null) => db.prepare("SELECT value FROM pilot_meta WHERE key=?").get(key)?.value ?? fallback;
const setMeta = (db, key, value) => db.prepare("INSERT INTO pilot_meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, String(value));
const slugOf = (db) => db.prepare("SELECT slug FROM projects WHERE slug != '_user'").get()?.slug ?? fail("Device store is not enrolled.");
const allEvents = (db, slug) => db.prepare("SELECT payload FROM events WHERE project=? ORDER BY rowid").all(slug).map((r) => JSON.parse(r.payload));

// Outbox = every local event without a hub receipt, in local commit order. Writes by any CLI copy are included.
const outbox = (db, slug) => db.prepare(
  "SELECT e.payload FROM events e LEFT JOIN pilot_receipts r ON r.revision=e.revision WHERE e.project=? AND r.revision IS NULL ORDER BY e.rowid",
).all(slug).map((r) => JSON.parse(r.payload));

async function memory() { return import("../../skill/bin/memory.mjs"); }

function localEnvelope(db, portable, event) {
  const proof = db.prepare("SELECT sha256, size FROM pilot_proofs WHERE revision=?").get(event.revision);
  const links = db.prepare("SELECT inputs FROM pilot_links WHERE revision=?").get(event.revision);
  const env = envelope(portable(event), proof ? { sha256: proof.sha256, size: proof.size } : null, links ? JSON.parse(links.inputs) : []);
  return { ...env, digest: digestOf(env) };
}

function verifyBlob(p, hash, size) {
  const file = join(p.blobs, hash);
  if (!existsSync(file)) return { status: "missing" };
  const bytes = readFileSync(file);
  const actual = sha256(bytes);
  return actual === hash && bytes.length === size ? { status: "verified", path: file } : { status: "corrupt", actual, size: bytes.length };
}

// ---------------- operations ----------------
const ops = {
  async info() {
    return { host: hostname(), platform: platform(), arch: arch(), release: release(), node: process.versions.node, pid: process.pid };
  },

  async init(op, p) {
    if (op.consent !== true) fail("Sync needs explicit per-project consent; it replaces the per-export review step.");
    for (const dir of [p.base, p.home, p.project, p.blobs]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(p.base, MARKER), "synthetic pilot store\n");
    guard(p);
    const config = { hub: op.hub, device: op.device, key: op.key, projectId: op.projectId, slug: op.slug, consent: true };
    // Device secret lives in a 0600 file inside the pilot root (no environment variable, no global store).
    writeFileSync(p.config, JSON.stringify(config, null, 2), { mode: 0o600 });
    const { runMemory } = await memory();
    const enrolled = runMemory({ _: ["memory", "init", op.slug] }, p.project);
    const db = openState(p);
    const bound = meta(db, "projectId");
    if (bound && bound !== op.projectId) fail("This store is bound to another hub project.");
    setMeta(db, "projectId", op.projectId);
    db.close();
    return { enrolled, projectId: op.projectId, device: op.device };
  },

  async cli(op, p) {
    const cli = op.cliPath ? resolve(expand(op.cliPath)) : CLI;
    const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cli, ...op.args], {
      cwd: p.project, env: { ...process.env, PATHOS_MEMORY_HOME: p.home }, input: op.input === undefined ? undefined : JSON.stringify(op.input), encoding: "utf8",
    });
    let stdout = run.stdout.trim();
    try { stdout = JSON.parse(stdout); } catch { /* text */ }
    return { status: run.status, stdout, stderr: run.stderr.trim().split("\n").slice(-2).join(" "), cli: cli === CLI ? "current" : "custom" };
  },

  // A completed test plus its proof bytes, saved in one SQLite transaction (bytes first, durably, by hash).
  async "record-test"(op, p) {
    const { normalize, add } = await memory();
    const file = resolve(p.project, op.file);
    const bytes = readFileSync(file);
    const hash = sha256(bytes);
    if (!existsSync(join(p.blobs, hash))) durableWrite(join(p.blobs, hash), bytes);
    const db = openState(p);
    try {
      return tx(db, () => {
        const slug = slugOf(db);
        const event = normalize({ ...op.event, evidence: { label: op.event.evidence?.label ?? op.file, path: file } });
        if (event.kind !== "test" || event.state === "pending") fail("Proof bytes attach only to a completed test.");
        const saved = add(db, slug, event, allEvents(db, slug));
        const prior = db.prepare("SELECT sha256 FROM pilot_proofs WHERE revision=?").get(saved.revision);
        if (prior && prior.sha256 !== hash) fail("This revision already has different proof bytes.");
        if (!prior) db.prepare("INSERT INTO pilot_proofs VALUES (?, ?, ?)").run(saved.revision, hash, bytes.length);
        return { revision: saved.revision, sha256: hash, size: bytes.length };
      });
    } finally { db.close(); }
  },

  // Checkpoint with optional cross-bucket `inputs` (integration). Same normalization as `pathos memory checkpoint`.
  async checkpoint(op, p) {
    const { normalize, add } = await memory();
    const c = op.checkpoint;
    const db = openState(p);
    try {
      return tx(db, () => {
        const slug = slugOf(db);
        const all = allEvents(db, slug);
        const event = normalize({ ...c, kind: "next", state: "open",
          checkpoint: { version: 1, run: c.run, next: c.next, proof: c.proof, ifUnavailable: c.ifUnavailable } });
        for (const input of op.inputs ?? []) {
          const target = all.find((e) => e.revision === input);
          if (!target?.checkpoint || target.scope !== event.scope) fail("Inputs must be recorded checkpoints of the same mission.");
        }
        const saved = add(db, slug, event, all);
        if (op.inputs?.length) db.prepare("INSERT OR IGNORE INTO pilot_links VALUES (?, ?)").run(saved.revision, JSON.stringify([...op.inputs].sort()));
        return { revision: saved.revision, parents: saved.parents };
      });
    } finally { db.close(); }
  },

  // Review step for sync: the exact portable envelopes that would leave this device.
  async preview(op, p) {
    const { portable } = await memory();
    const db = openState(p);
    try {
      const slug = slugOf(db);
      return { project: JSON.parse(readFileSync(p.config, "utf8")).projectId, items: outbox(db, slug).map((e) => localEnvelope(db, portable, e)) };
    } finally { db.close(); }
  },

  async sync(op, p) {
    const { normalize, add, portable } = await memory();
    const cfg = JSON.parse(readFileSync(p.config, "utf8"));
    if (cfg.consent !== true) fail("No sync consent for this project.");
    // Seeded fault plan from the harness: [{on, nth (1-based call count, default 1), action}]. Pilot link only.
    const faults = [...(op.faults ?? [])];
    const calls = {};
    const faultFor = (kind) => {
      calls[kind] = (calls[kind] ?? 0) + 1;
      const i = faults.findIndex((f) => f.on === kind && (f.nth ?? 1) === calls[kind]);
      return i < 0 ? undefined : faults.splice(i, 1)[0].action;
    };
    const db = openState(p);
    const report = { device: cfg.device, pushed: 0, duplicates: 0, pulled: 0, uploaded: [], fetched: [], steps: [] };
    const step = (name, data) => report.steps.push({ name, ...data });
    try {
      const slug = slugOf(db);
      const project = cfg.projectId;
      if (meta(db, "revoked") === "1") {
        const pending = outbox(db, slug).length;
        return { ...report, ok: false, state: "rejected-revoked", unsyncable: pending };
      }
      // 1. Proof bytes first: chunked, resumable from the hub's recorded offset, finalized only after hash check.
      const pendingEvents = outbox(db, slug);
      for (const event of pendingEvents) {
        const proof = db.prepare("SELECT sha256, size FROM pilot_proofs WHERE revision=?").get(event.revision);
        if (!proof) continue;
        let status = await call(cfg, "GET", "/v1/blob/" + proof.sha256 + "/status", undefined, faultFor("blob-status"));
        if (status.status === "complete") continue;
        const bytes = readFileSync(join(p.blobs, proof.sha256));
        const resumedFrom = status.received;
        let offset = status.received;
        while (offset < bytes.length) {
          const chunk = bytes.subarray(offset, offset + CHUNK);
          try {
            status = await call(cfg, "PUT", "/v1/blob/" + proof.sha256 + "?offset=" + offset + "&size=" + bytes.length, chunk, faultFor("blob-put"));
          } catch (error) {
            step("upload-interrupted", { sha256: proof.sha256, atOffset: offset, error: error.message });
            throw error;
          }
          offset = status.received;
        }
        status = await call(cfg, "POST", "/v1/blob/" + proof.sha256 + "/commit", undefined, faultFor("blob-commit"));
        report.uploaded.push({ sha256: proof.sha256, size: bytes.length, resumedFrom, status: status.status });
      }
      // 2. Push in local commit order; receipts are stored only after the hub committed.
      for (let i = 0; i < pendingEvents.length; i += 100) {
        const items = pendingEvents.slice(i, i + 100).map((e) => localEnvelope(db, portable, e));
        let answer;
        try {
          answer = await call(cfg, "POST", "/v1/push", { project, items }, faultFor("push"));
        } catch (error) {
          if (error.code === "revoked") {
            setMeta(db, "revoked", "1");
            return { ...report, ok: false, state: "rejected-revoked", unsyncable: outbox(db, slug).length, error: error.message };
          }
          throw error;
        }
        if (op.crash === "after-push-ack") process.kill(process.pid, "SIGKILL");
        tx(db, () => {
          for (const r of answer.receipts) {
            db.prepare("INSERT OR IGNORE INTO pilot_receipts VALUES (?, ?, ?, ?, ?)").run(r.revision, r.digest, r.seq, r.principal, r.role);
            if (r.duplicate) report.duplicates++; else report.pushed++;
          }
        });
      }
      // 3. Pull pages; each page and its cursor are applied in one transaction.
      let cursor = Number(meta(db, "cursor", "0"));
      let highWater = cursor;
      let pages = 0;
      const cutAfter = faultFor("pull-cut");
      for (;;) {
        if (cutAfter !== undefined && pages >= Number(cutAfter)) throw new WireError("fault: pull connection cut after page " + pages);
        const page = await call(cfg, "GET", "/v1/pull?project=" + project + "&after=" + cursor + "&limit=" + (op.pageSize ?? 100), undefined,
          faultFor("pull"));
        pages++;
        highWater = page.highWater;
        tx(db, () => {
          const all = allEvents(db, slug);
          for (const entry of page.entries) {
            if (entry.kind === "event") {
              const env = entry.body;
              if (env.wire !== WIRE || digestOf(env) !== entry.digest) fail("Pulled revision fails its digest: " + entry.revision);
              const prior = db.prepare("SELECT digest FROM pilot_receipts WHERE revision=?").get(entry.revision);
              if (prior && prior.digest !== entry.digest) fail("Hub content differs from the receipted revision " + entry.revision);
              const local = all.find((e) => e.revision === entry.revision);
              if (local && localEnvelope(db, portable, local).digest !== entry.digest) fail("Local revision differs from the hub: " + entry.revision);
              add(db, slug, normalize(env.event, true), all, true);
              db.prepare("INSERT OR IGNORE INTO pilot_receipts VALUES (?, ?, ?, ?, ?)").run(entry.revision, entry.digest, entry.seq, entry.principal, entry.role);
              if (env.proof) db.prepare("INSERT OR IGNORE INTO pilot_proofs VALUES (?, ?, ?)").run(entry.revision, env.proof.sha256, env.proof.size);
              if (env.inputs?.length) db.prepare("INSERT OR IGNORE INTO pilot_links VALUES (?, ?)").run(entry.revision, JSON.stringify(env.inputs));
              report.pulled++;
            } else if (entry.kind === "revocation") {
              db.prepare("INSERT OR IGNORE INTO pilot_markers VALUES (?, ?)").run(entry.seq, JSON.stringify(entry.body));
              if (entry.body.device === cfg.device) setMeta(db, "revoked", "1");
            }
            cursor = entry.seq;
          }
          setMeta(db, "cursor", cursor);
          setMeta(db, "highWater", highWater);
        });
        if (!page.entries.length || cursor >= page.highWater) break;
      }
      step("pull", { pages, cursor, highWater });
      // 4. Fetch proof bytes named by pulled revisions; keep them only if the hash matches.
      for (const proof of db.prepare("SELECT revision, sha256, size FROM pilot_proofs").all()) {
        if (verifyBlob(p, proof.sha256, proof.size).status === "verified") continue;
        try {
          const bytes = await call(cfg, "GET", "/v1/blob/" + proof.sha256, undefined, faultFor("blob-get"));
          if (sha256(bytes) !== proof.sha256 || bytes.length !== proof.size) fail("Fetched bytes fail their hash.");
          durableWrite(join(p.blobs, proof.sha256), bytes);
          report.fetched.push({ revision: proof.revision, sha256: proof.sha256, status: "verified" });
        } catch (error) {
          report.fetched.push({ revision: proof.revision, sha256: proof.sha256, status: error.code === "not-durable" ? "remote-incomplete" : "failed", error: error.message });
        }
      }
      const complete = outbox(db, slug).length === 0 && cursor >= highWater;
      tx(db, () => { setMeta(db, "lastSync", new Date().toISOString()); setMeta(db, "lastSyncComplete", complete ? "1" : "0"); });
      return { ...report, ok: true, complete, cursor, highWater };
    } catch (error) {
      try { tx(db, () => setMeta(db, "lastSyncComplete", "0")); } catch { /* keep the original error */ }
      return { ...report, ok: false, error: error.message, code: error.code ?? "local", retryable: error.retryable ?? false };
    } finally { db.close(); }
  },

  // Exact scoped resume: one mission/stage, with "as of" data. `next` appears only when nothing is stale or incomplete.
  async resume(op, p) {
    const { runMemory, heads, bucket } = await memory();
    const cli = runMemory({ _: ["memory", "resume"], mission: op.mission, stage: op.stage }, p.project);
    const db = openState(p);
    try {
      const slug = slugOf(db);
      const all = allEvents(db, slug);
      const groups = heads(all);
      const unpushed = outbox(db, slug).length;
      const asOf = {
        cursor: Number(meta(db, "cursor", "0")), highWater: Number(meta(db, "highWater", "0")), unpushed,
        lastSync: meta(db, "lastSync"), lastSyncComplete: meta(db, "lastSyncComplete") === "1",
      };
      const revoked = meta(db, "revoked") === "1";
      const reasons = [];
      if (revoked) reasons.push("device-revoked");
      if (!asOf.lastSyncComplete) reasons.push("last-sync-incomplete-or-failed");
      if (asOf.cursor < asOf.highWater) reasons.push("pull-incomplete");
      if (unpushed) reasons.push("unpushed-local-events");
      const age = asOf.lastSync ? Date.now() - Date.parse(asOf.lastSync) : Infinity;
      if (age > (op.maxAgeMs ?? 120_000)) reasons.push("hub-view-stale");
      const knowledge = reasons.length ? "local" : "hub-as-of-lastSync";
      const out = { scope: { project: slug, projectId: meta(db, "projectId"), mission: op.mission, stage: op.stage }, knowledge, asOf,
        cli: { status: cli.status, revision: cli.revision, revisions: cli.revisions } };
      if (cli.status === "conflict" || cli.status === "missing") reasons.push("stage-" + cli.status);
      if (op.assignedRevision && cli.revision && cli.revision !== op.assignedRevision) reasons.push("head-moved-from-assignment");
      const head = all.find((e) => e.revision === cli.revision);
      if (cli.proof) {
        const manifest = db.prepare("SELECT sha256, size FROM pilot_proofs WHERE revision=?").get(cli.proof.revision);
        const bytes = manifest ? verifyBlob(p, manifest.sha256, manifest.size) : { status: "no-manifest" };
        out.proof = { revision: cli.proof.revision, result: cli.proof.result, cliStatus: cli.proof.status, bytes: bytes.status,
          sha256: manifest?.sha256, ...(bytes.path ? { path: bytes.path } : {}) };
        if (["conflict", "superseded"].includes(cli.proof.status)) reasons.push("proof-" + cli.proof.status);
        else if (bytes.status !== "verified") reasons.push("proof-bytes-" + bytes.status);
      }
      if (head?.parents.length > 1) {
        // A multi-parent resolution is actionable only when the hub attributes it to a coordinator grant.
        const receipt = db.prepare("SELECT principal, role FROM pilot_receipts WHERE revision=?").get(head.revision);
        out.resolvedBy = receipt ? { principal: receipt.principal, role: receipt.role } : null;
        if (receipt?.role !== "coordinator") reasons.push(receipt ? "resolution-needs-coordinator" : "resolution-unreceipted");
      }
      if (head) {
        const links = db.prepare("SELECT inputs FROM pilot_links WHERE revision=?").get(head.revision);
        out.inputs = (links ? JSON.parse(links.inputs) : []).map((input) => {
          const target = all.find((e) => e.revision === input);
          const group = target ? groups.find(([e]) => bucket(e) === bucket(target)) : null;
          const state = !target ? "missing" : group?.length > 1 ? "conflict" : group?.[0]?.revision === input ? "current" : "superseded";
          if (state !== "current") reasons.push("input-" + state);
          return { revision: input, stage: target?.id, state };
        });
      }
      out.reasons = [...new Set(reasons)];
      out.actionable = out.reasons.length === 0 && cli.status !== "conflict" && cli.status !== "missing";
      out.status = out.actionable ? "ready" : cli.status === "conflict" ? "conflict" : cli.status === "missing" ? "missing" : "not-actionable";
      if (out.actionable) out.next = head.checkpoint.next;
      else if (cli.status !== "conflict") out.recovery = head?.checkpoint?.ifUnavailable ?? "Sync with the hub, then resume again before acting.";
      return out;
    } finally { db.close(); }
  },

  async "proof-bytes"(op, p) {
    const file = op.file ? resolve(p.project, op.file) : join(p.blobs, op.sha256);
    const bytes = readFileSync(file);
    return { sha256: sha256(bytes), size: bytes.length, b64: op.withBytes ? bytes.toString("base64") : undefined };
  },

  async "write-file"(op, p) {
    const file = resolve(p.project, op.file);
    if (relative(p.project, file).startsWith("..")) fail("File must stay inside the device project.");
    writeFileSync(file, Buffer.from(op.b64, "base64"));
    return { file: op.file, sha256: sha256(readFileSync(file)) };
  },

  async "corrupt-blob"(op, p) {
    const file = join(p.blobs, op.sha256);
    const bytes = readFileSync(file);
    bytes[op.offset ?? 0] ^= 0xff;
    writeFileSync(file, bytes);
    return { flipped: op.offset ?? 0 };
  },

  // Crash test: hard-kill this process in the middle of one SQLite transaction holding a 200-event batch.
  async "crash-batch"(op, p) {
    const { normalize, add } = await memory();
    const db = openState(p);
    const slug = slugOf(db);
    const all = allEvents(db, slug);
    db.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < op.events.length; i++) {
      if (i === op.killAt) process.kill(process.pid, "SIGKILL");
      add(db, slug, normalize(op.events[i]), all);
    }
    db.exec("COMMIT");
    return { unexpected: "completed" };
  },

  // Push a hand-made envelope (S5 replay with a different proof hash). Never used by normal sync.
  async "raw-push"(op, p) {
    const cfg = JSON.parse(readFileSync(p.config, "utf8"));
    try {
      return { ok: true, answer: await call(cfg, "POST", "/v1/push", { project: cfg.projectId, items: op.items }) };
    } catch (error) {
      return { ok: false, status: error.status, code: error.code, error: error.message };
    }
  },

  async state(op, p) {
    const db = openState(p);
    try {
      const slug = slugOf(db);
      return { events: allEvents(db, slug).length, unpushed: outbox(db, slug).length, receipts: db.prepare("SELECT count(*) n FROM pilot_receipts").get().n,
        cursor: Number(meta(db, "cursor", "0")), highWater: Number(meta(db, "highWater", "0")), revoked: meta(db, "revoked") === "1",
        markers: db.prepare("SELECT body FROM pilot_markers").all().map((r) => JSON.parse(r.body)), userVersion: db.prepare("PRAGMA user_version").get().user_version };
    } finally { db.close(); }
  },
};

async function main() {
  const op = JSON.parse(readFileSync(0, "utf8"));
  const p = paths(op.root);
  if (op.op !== "info") {
    if (op.op !== "init" && !existsSync(join(p.base, MARKER))) fail("Not a pilot device root.");
    if (op.op !== "init") guard(p);
  }
  const handler = ops[op.op] ?? fail("Unknown op " + op.op);
  return handler(op, p);
}

main().then((out) => process.stdout.write(JSON.stringify(out ?? null) + "\n"))
  .catch((error) => { process.stdout.write(JSON.stringify({ error: error.message }) + "\n"); process.exitCode = 1; });
