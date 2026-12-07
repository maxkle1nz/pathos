#!/usr/bin/env node
// Bench-only probes for the network-fault runs. Read-only: never writes a store, never touches sockets it did not open.
//   tcp <port>                          one connect attempt to 127.0.0.1:<port>
//   watch <port> <intervalMs> <maxSec>  supervision loop: one JSON line per attempt until killed or maxSec
//   listeners <port>                    who listens on 127.0.0.1:<port> (lsof on macOS; netstat elsewhere)
//   store <deviceRoot> [revision...]    pilot receipts / outbox of one device store, opened read-only
//   hub <hubDir> [revision...]          hub log rows and event rows of the given revisions, opened read-only
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { connect } from "node:net";
import { homedir, hostname, platform } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [mode, ...rest] = process.argv.slice(2);
const base = () => ({ t: new Date().toISOString(), host: hostname(), platform: platform(), pid: process.pid, ppid: process.ppid });
const expand = (p) => resolve(p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

function attempt(port, timeout = 2500) {
  return new Promise((ok) => {
    const started = Date.now();
    const s = connect({ host: "127.0.0.1", port, timeout });
    const end = (reachable, error) => { s.destroy(); ok({ port, reachable, error, ms: Date.now() - started }); };
    s.once("connect", () => end(true, null));
    s.once("timeout", () => end(false, "ETIMEDOUT"));
    s.once("error", (e) => end(false, e.code ?? e.message));
  });
}

function openRO(file) {
  if (!existsSync(file)) throw new Error("missing " + file);
  return new DatabaseSync(file, { readOnly: true });
}

async function main() {
  if (mode === "tcp") return { ...base(), ...(await attempt(Number(rest[0]))) };
  if (mode === "watch") {
    const [port, every, max] = rest.map(Number);
    const stop = Date.now() + max * 1000;
    process.stdout.write(JSON.stringify({ ...base(), watch: "start", port, every }) + "\n");
    while (Date.now() < stop) {
      process.stdout.write(JSON.stringify({ ...base(), ...(await attempt(port, Math.min(every, 2000))) }) + "\n");
      await new Promise((r) => setTimeout(r, every));
    }
    return { ...base(), watch: "end" };
  }
  if (mode === "listeners") {
    const port = rest[0];
    if (platform() === "darwin" || platform() === "linux") {
      const r = spawnSync("lsof", ["-nP", "-iTCP@127.0.0.1:" + port, "-sTCP:LISTEN", "-Fpc"], { encoding: "utf8" });
      const procs = [];
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("p")) procs.push({ pid: Number(line.slice(1)) });
        else if (line.startsWith("c") && procs.length) procs.at(-1).command = line.slice(1);
      }
      return { ...base(), port: Number(port), tool: "lsof", listeners: procs, exit: r.status };
    }
    const r = spawnSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8" });
    const listeners = r.stdout.split("\n").filter((l) => l.includes("127.0.0.1:" + port + " ") && /LISTEN/.test(l))
      .map((l) => ({ pid: Number(l.trim().split(/\s+/).at(-1)) }));
    return { ...base(), port: Number(port), tool: "netstat", listeners };
  }
  if (mode === "store") {
    const [root, ...revs] = rest;
    const db = openRO(join(expand(root), "home", "state.sqlite"));
    const slug = db.prepare("SELECT slug FROM projects WHERE slug != '_user'").get()?.slug;
    const outbox = db.prepare("SELECT e.revision FROM events e LEFT JOIN pilot_receipts r ON r.revision=e.revision WHERE e.project=? AND r.revision IS NULL ORDER BY e.rowid").all(slug).map((r) => r.revision);
    const receipts = Object.fromEntries(revs.map((rev) => [rev, db.prepare("SELECT revision, digest, seq, principal, role FROM pilot_receipts WHERE revision=?").get(rev) ?? null]));
    const present = Object.fromEntries(revs.map((rev) => [rev, db.prepare("SELECT count(*) n FROM events WHERE revision=?").get(rev).n]));
    const meta = Object.fromEntries(db.prepare("SELECT key, value FROM pilot_meta WHERE key IN ('cursor','highWater','lastSyncComplete')").all().map((r) => [r.key, r.value]));
    db.close();
    return { ...base(), store: root, outbox, receipts, eventRows: present, meta };
  }
  if (mode === "hub") {
    const [dir, ...revs] = rest;
    const db = openRO(join(expand(dir), "hub.sqlite"));
    const rows = Object.fromEntries(revs.map((rev) => [rev, {
      log: db.prepare("SELECT seq, kind, revision, digest, principal FROM log WHERE revision=?").all(rev),
      events: db.prepare("SELECT count(*) n FROM events WHERE revision=?").get(rev).n,
    }]));
    const blobs = db.prepare("SELECT sha256, size, received, status FROM blobs").all().map((b) => {
      const part = join(expand(dir), "blobs", b.sha256 + ".part"), full = join(expand(dir), "blobs", b.sha256);
      return { ...b, partFileBytes: existsSync(part) ? statSync(part).size : null, fileBytes: existsSync(full) ? statSync(full).size : null };
    });
    const counter = db.prepare("SELECT counter FROM projects").get()?.counter;
    db.close();
    return { ...base(), hub: "read-only", counter, rows, blobs };
  }
  throw new Error("unknown mode " + mode);
}

main().then((out) => process.stdout.write(JSON.stringify(out) + "\n"))
  .catch((e) => { process.stdout.write(JSON.stringify({ ...base(), error: e.message }) + "\n"); process.exitCode = 1; });
