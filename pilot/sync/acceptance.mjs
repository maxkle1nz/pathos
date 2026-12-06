#!/usr/bin/env node
// PATHOS sync pilot acceptance harness.
//   Local (one host, separate processes and stores):  node pilot/sync/acceptance.mjs --out <dir>
//   GENESIS + real Mac (devices B, C, D on the Mac):    add --remote <ssh-alias> --remote-node <node path on Mac>
// Nothing here touches the default PATHOS store, global config, firewall or interfaces. The hub binds 127.0.0.1;
// the Mac reaches it only through an SSH reverse tunnel bound to the Mac's 127.0.0.1.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { arch, homedir, hostname, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WIRE, call, digestOf, requestSignature, sha256 } from "./common.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const NODE_ARGS = ["--disable-warning=ExperimentalWarning"];
const MISSION = "pilot/sync";
const BUILD = "pilot-build-1";
const SLUG = "sync-pilot-demo";
const CANARIES = ["canary-user", "canary-host-7f3", "sk-canaryTOKEN1234567890abcd", "C:/Users/canary-user"];

const opt = { _: [] };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) opt[a.slice(2)] = process.argv[i + 1]?.startsWith("--") || process.argv[i + 1] === undefined ? true : process.argv[++i];
}
const RUN_ID = "run-" + new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "") + "-" + randomBytes(2).toString("hex");
const RUN = resolve(opt.out ?? join(REPO, ".pathos", "sync-pilot"), RUN_ID);
const REMOTE = typeof opt.remote === "string" ? opt.remote : null;
const REMOTE_NODE = opt["remote-node"] ?? "node";
const REMOTE_DIR = (opt["remote-dir"] ?? "~/pathos-sync-pilot-20261206") + "/" + RUN_ID;
const TUNNEL_PORT = Number(opt["tunnel-port"] ?? 49361);
const SSH = opt.ssh ?? "ssh";
const SSH_ARGS = (opt["ssh-args"] ?? "").split(" ").filter(Boolean);
// A .mjs "ssh" is the loopback rehearsal stand-in (single host); it is labeled as such in the summary.
const SSH_CMD = SSH.endsWith(".mjs") ? process.execPath : SSH;
const SSH_PRE = SSH.endsWith(".mjs") ? [resolve(SSH)] : [];
const REHEARSAL = SSH.endsWith(".mjs");
const LEGACY_REV = opt["legacy-rev"] ?? "c7f53fe7a9c8bbb8a4195c272959b2531256271d";
const TOPOLOGY = REMOTE && REHEARSAL
  ? { kind: "single-host-remote-path-rehearsal", note: "Remote code path exercised through loopback-ssh.mjs on ONE host. Not a two-machine result." }
  : REMOTE ? { kind: "two-physical-hosts", note: "Devices A and O on this host; B, C, D on the remote host via SSH reverse tunnel (loopback on both ends)." }
  : { kind: "single-host-processes", note: "All devices are separate processes and stores on ONE host. This is not a two-machine result." };

mkdirSync(join(RUN, "cases"), { recursive: true });
const children = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- process helpers ----------------
function runJson(cmd, args, input, env = process.env) {
  return new Promise((ok) => {
    const child = spawn(cmd, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (c) => { out += c; });
    child.stderr.on("data", (c) => { err += c; });
    child.on("close", (code, signal) => {
      const line = out.trim().split("\n").filter(Boolean).at(-1);
      let json = null;
      try { json = JSON.parse(line); } catch { /* none */ }
      ok({ code, signal, json, stderr: err.trim().split("\n").slice(-3).join(" | ") });
    });
    child.stdin.end(input === undefined ? "" : JSON.stringify(input));
  });
}

function startChild(args, label) {
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, [...NODE_ARGS, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    child.on("exit", () => children.delete(child));
    let buf = "";
    child.stdout.on("data", (c) => {
      buf += c;
      const line = buf.split("\n").find((l) => l.includes('"ready"'));
      if (line) ok({ child, ...JSON.parse(line) });
    });
    child.stderr.on("data", (c) => { if (!String(c).includes("ExperimentalWarning")) process.stderr.write("[" + label + "] " + c); });
    child.on("exit", (code) => fail(new Error(label + " exited " + code)));
  });
}
const hardKill = async (proc) => { if (!proc) return; proc.child.kill("SIGKILL"); await sleep(300); };

function admin(dir, ...args) {
  const r = spawnSync(process.execPath, [...NODE_ARGS, join(HERE, "hub.mjs"), ...args, "--dir", dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("hub " + args[0] + ": " + r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").at(-1));
}

// ---------------- devices ----------------
const remoteRoot = (name) => REMOTE_DIR + "/devices/" + name;
function device(name, where, hub, key) {
  const root = where === "remote" ? remoteRoot(name) : join(RUN, "devices", name);
  const dev = {
    name, where, root, hub, key,
    async op(o, quiet = false) {
      const input = { root, ...o };
      const r = where === "remote"
        ? await runJson(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, REMOTE, REMOTE_NODE + " " + NODE_ARGS.join(" ") + " " + REMOTE_DIR + "/pilot/sync/node.mjs"], input)
        : await runJson(process.execPath, [...NODE_ARGS, join(HERE, "node.mjs")], input,
          { ...process.env, PATHOS_MEMORY_HOME: join(root, "home") });
      if (!quiet) trace(name, o, r);
      return r.json ?? { error: "no-json", code: r.code, signal: r.signal, stderr: r.stderr };
    },
    cli: (args, input) => dev.op({ op: "cli", args, input }),
    checkpoint: async (c) => (await dev.cli(["memory", "checkpoint", "--file", "-"], c)).stdout,
    sync: (extra = {}) => dev.op({ op: "sync", ...extra }),
    resume: (stage, extra = {}) => dev.op({ op: "resume", mission: MISSION, stage, ...extra }),
  };
  return dev;
}

// ---------------- evidence ----------------
let current = null;
const cases = [];
function trace(dev, o, r) {
  if (!current) return;
  const j = r.json ?? {};
  const brief = o.op === "sync" ? { ok: j.ok, complete: j.complete, pushed: j.pushed, duplicates: j.duplicates, pulled: j.pulled, state: j.state, error: j.error,
    uploaded: j.uploaded, fetched: j.fetched?.filter((f) => f.status !== "verified") }
    : o.op === "resume" ? { status: j.status, actionable: j.actionable, knowledge: j.knowledge, reasons: j.reasons, next: j.next ? "present" : "absent", proof: j.proof?.bytes }
      : o.op === "cli" ? { status: j.status, revision: j.stdout?.revision, err: j.stderr || undefined }
        : { keys: Object.keys(j).slice(0, 6), error: j.error };
  current.trace.push({ dev, op: o.op + (o.args ? " " + o.args.slice(0, 2).join(" ") : "") + (o.stage ? " " + o.stage : ""), exit: r.code ?? r.signal, ...brief });
}
function check(name, ok, observed) {
  current.checks.push({ name, ok: !!ok, observed });
  console.log((ok ? "  ok   " : "  FAIL ") + name);
}
async function scenario(id, title, refs, fn) {
  current = { id, title, refs, topology: TOPOLOGY.kind, checks: [], trace: [], startedAt: new Date().toISOString() };
  console.log("\n[" + id + "] " + title);
  try { await fn(); } catch (error) {
    check("scenario completed without harness exception", false, String(error.stack).split("\n").slice(0, 3).join(" | "));
  }
  current.status = current.checks.length && current.checks.every((c) => c.ok) ? "pass" : "fail";
  writeFileSync(join(RUN, "cases", id + ".json"), JSON.stringify(current, null, 1));
  cases.push({ id, title, refs, status: current.status, checks: current.checks.length, failed: current.checks.filter((c) => !c.ok).map((c) => c.name) });
  current = null;
}

function proofBytes(seed, size) {
  const b = Buffer.alloc(size);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    b[i] = i < 256 ? i : x & 0xff;
  }
  b.write("\r\n\n\r\u00e9\u0000", 300, "latin1");
  return b;
}
const ckpt = (id, extra = {}) => ({ id, scope: MISSION, run: "run-" + id, origin: "pilot", title: "Stage " + id, next: "Continue " + id + " from its checkpoint.", ...extra });
const testEvent = (id, environment, extra = {}) => ({ id, kind: "test", state: "pass", scope: MISSION, environment, build: BUILD, origin: "pilot",
  title: "Render proof " + id, detail: "Synthetic render matched the reference.", evidence: { label: id + ".bin" }, ...extra });

function rawSigned(hubUrl, device, key, method, path, nonce) {
  const url = new URL(hubUrl);
  const ts = String(Date.now());
  const sig = requestSignature(key, { method, path, device, ts, nonce, body: Buffer.alloc(0) });
  const send = () => new Promise((ok) => {
    const req = request({ host: url.hostname, port: url.port, path, method, agent: false,
      headers: { "content-length": 0, "x-ps-device": device, "x-ps-ts": ts, "x-ps-nonce": nonce, "x-ps-sig": sig } }, (res) => {
      let body = ""; res.on("data", (c) => { body += c; }); res.on("end", () => ok({ status: res.statusCode, body: JSON.parse(body || "null") }));
    });
    req.on("error", (e) => ok({ status: 0, body: e.message }));
    req.end();
  });
  return send;
}

function scanFor(dir, needles) {
  const hits = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const file = join(d, name);
      if (statSync(file).isDirectory()) { walk(file); continue; }
      const data = readFileSync(file);
      for (const n of needles) {
        if (data.includes(Buffer.from(n, "utf8")) || data.includes(Buffer.from(n, "utf16le"))) hits.push({ file: file.slice(RUN.length + 1), needle: n });
      }
    }
  };
  walk(dir);
  return hits;
}

function buildLegacy() {
  const target = join(RUN, "legacy");
  const files = execFileSync("git", ["-C", REPO, "ls-tree", "-r", "--name-only", LEGACY_REV, "bin", "skill/bin", "skill/references"], { encoding: "utf8" }).trim().split("\n");
  for (const file of files) {
    mkdirSync(dirname(join(target, file)), { recursive: true });
    writeFileSync(join(target, file), execFileSync("git", ["-C", REPO, "show", LEGACY_REV + ":" + file]));
  }
  mkdirSync(join(target, "skill", "test"), { recursive: true });
  cpSync(join(REPO, "skill", "test", "memory.test.mjs"), join(target, "skill", "test", "memory.test.mjs"));
  return target;
}

function deployRemote() {
  const pipe = (cwd, paths, dest) => {
    const tar = spawnSync("tar", ["-cf", "-", ...paths], { cwd, maxBuffer: 64 * 1024 * 1024 });
    if (tar.status !== 0) throw new Error("tar failed: " + tar.stderr);
    const r = spawnSync(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, REMOTE, "mkdir -p " + dest + " && tar -xf - -C " + dest], { input: tar.stdout, encoding: "utf8" });
    if (r.status !== 0) throw new Error("remote deploy failed: " + r.stderr);
  };
  pipe(REPO, ["bin/pathos.mjs", "skill/bin", "skill/test", "skill/references", "pilot/sync"], REMOTE_DIR);
  pipe(RUN, ["legacy"], REMOTE_DIR);
}

function realStoreStat() {
  // Informational only: stat (never open) the default store. Other sessions' hooks may legitimately touch it.
  const file = resolve(process.env.LOCALAPPDATA || homedir(), ".pathos", "memory", "state.sqlite");
  try { const s = statSync(file); return { exists: true, size: s.size, mtime: s.mtime.toISOString() }; } catch { return { exists: false }; }
}

// =====================================================================================
async function main() {
  const realBefore = realStoreStat();
  const legacy = buildLegacy();
  let hubDir = join(RUN, "hub");
  const { projectId } = admin(hubDir, "init", "--slug", SLUG);
  const keys = {};
  for (const [name, role] of [["A", "worker"], ["B", "worker"], ["O", "coordinator"], ["C", "worker"], ["D", "worker"]]) {
    keys[name] = admin(hubDir, "grant", "--device", name, "--project", projectId, "--role", role).key;
  }
  let hub = await startChild([join(HERE, "hub.mjs"), "serve", "--dir", hubDir, "--port", "0"], "hub");
  const hubPort = hub.port;
  const startLink = (port) => startChild([join(HERE, "link.mjs"), String(port), String(hubPort)], "link");
  let linkA = await startLink(0);
  let linkB = await startLink(0);
  const linkAPort = linkA.port, linkBPort = linkB.port;
  let tunnel = null;
  if (REMOTE) {
    deployRemote();
    tunnel = spawn(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, "-N", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15",
      "-R", "127.0.0.1:" + TUNNEL_PORT + ":127.0.0.1:" + linkBPort, REMOTE], { stdio: "ignore" });
    children.add({ kill: () => tunnel.kill() });
    await sleep(2500);
  }
  const far = REMOTE ? "remote" : "local";
  const farHub = REMOTE ? "http://127.0.0.1:" + TUNNEL_PORT : "http://127.0.0.1:" + linkBPort;
  const A = device("A", "local", "http://127.0.0.1:" + linkAPort, keys.A);
  const O = device("O", "local", "http://127.0.0.1:" + hubPort, keys.O);
  const B = device("B", far, farHub, keys.B);
  const C = device("C", far, farHub, keys.C);
  const D = device("D", far, farHub, keys.D);
  const init = (d) => d.op({ op: "init", hub: d.hub, device: d.name, key: d.key, projectId, slug: SLUG, consent: true }, true);
  for (const d of [A, O, B]) {
    const r = await init(d);
    if (r.error) throw new Error("init " + d.name + ": " + r.error);
  }
  const hosts = { A: await A.op({ op: "info" }, true), O: await O.op({ op: "info" }, true), B: await B.op({ op: "info" }, true) };
  const partition = { A: async () => hardKill(linkA), B: async () => hardKill(linkB) };
  const reconnect = { A: async () => { linkA = await startLink(linkAPort); }, B: async () => { linkB = await startLink(linkBPort); } };
  const inspect = () => admin(hubDir, "inspect");
  const ids = {};

  // ---------------------------------------------------------------- S0
  await scenario("S0", "rev1/rev2/rev1 counterexample and CLI suite", ["verdict S0", "REQUIRED_CHANGES 1"], async () => {
    const pattern = ["--test-name-pattern", "repeated write of superseded content"];
    const cur = spawnSync(process.execPath, ["--test", ...pattern, join(REPO, "skill/test/memory.test.mjs")], { encoding: "utf8" });
    check("current code: identical result on origin and imported copy (test passes)", cur.status === 0, cur.stdout.match(/ℹ (pass|fail) \d+/g));
    const old = spawnSync(process.execPath, ["--test", ...pattern, join(legacy, "skill/test/memory.test.mjs")], { encoding: "utf8" });
    check("base " + LEGACY_REV.slice(0, 7) + ": same test fails (counterexample reproduced)", old.status !== 0, old.stdout.match(/ℹ (pass|fail) \d+/g));
    const suite = spawnSync(process.execPath, ["--test", join(REPO, "skill/test/memory.test.mjs")], { encoding: "utf8" });
    check("current memory.test.mjs passes on this host", suite.status === 0, suite.stdout.match(/ℹ (tests|pass|fail) \d+/g));
    if (REMOTE) {
      const r = spawnSync(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, REMOTE, "cd " + REMOTE_DIR + " && " + REMOTE_NODE + " --test skill/test/memory.test.mjs"], { encoding: "utf8" });
      check("current memory.test.mjs passes on the remote host", r.status === 0, r.stdout.match(/ℹ (tests|pass|fail) \d+/g));
    }
  });

  // ---------------------------------------------------------------- S1
  await scenario("S1", "remote resume with proof bytes verified byte by byte (both directions) and a flipped byte", ["minimum: prova remota byte a byte", "verdict S1", "REQUIRED_CHANGES 6"], async () => {
    const bytesA = proofBytes(11, 200_003);
    await A.op({ op: "write-file", file: "proof-a.bin", b64: bytesA.toString("base64") });
    const t = await A.op({ op: "record-test", event: testEvent("render-a", "env-a"), file: "proof-a.bin" });
    ids.proofA = t;
    const s1 = await A.checkpoint(ckpt("s1", { build: BUILD, environment: "env-a", proof: t.revision, ifUnavailable: "Re-run render-a and re-attach its bytes." }));
    ids.s1 = s1.revision;
    const sa = await A.sync();
    check("A pushed test, checkpoint and proof bytes", sa.ok && sa.uploaded?.[0]?.status === "complete", { pushed: sa.pushed, uploaded: sa.uploaded });
    const sb = await B.sync();
    check("B pulled and fetched the bytes", sb.ok && sb.fetched?.some((f) => f.sha256 === t.sha256 && f.status === "verified"), { pulled: sb.pulled });
    const rb = await B.resume("s1");
    check("B resume s1: actionable only after local hash check, next present", rb.actionable && rb.proof?.bytes === "verified" && rb.next, { status: rb.status, proof: rb.proof?.bytes, cliProof: rb.proof?.cliStatus });
    const got = await B.op({ op: "proof-bytes", sha256: t.sha256, withBytes: true });
    const same = Buffer.from(got.b64 ?? "", "base64").equals(bytesA);
    check("bytes on B equal the original bytes written on A (Buffer.equals)", same && got.sha256 === sha256(bytesA), { size: got.size, sha256: got.sha256 });
    // reverse direction
    const bytesB = proofBytes(29, 150_001);
    await B.op({ op: "write-file", file: "proof-b.bin", b64: bytesB.toString("base64") });
    const tb = await B.op({ op: "record-test", event: testEvent("render-b", "env-b"), file: "proof-b.bin" });
    const s1b = await B.checkpoint(ckpt("s1b", { build: BUILD, environment: "env-b", proof: tb.revision, ifUnavailable: "Re-run render-b." }));
    ids.s1b = s1b.revision;
    await B.sync();
    await A.sync();
    const back = await A.op({ op: "proof-bytes", sha256: tb.sha256, withBytes: true });
    const origB = await B.op({ op: "proof-bytes", file: "proof-b.bin", withBytes: true });
    check("bytes on A equal B's original file read on B", Buffer.from(back.b64 ?? "", "base64").equals(Buffer.from(origB.b64 ?? "", "base64")) && back.sha256 === origB.sha256,
      { sha256: back.sha256, size: back.size });
    check("A resume s1b actionable", (await A.resume("s1b")).actionable, null);
    await B.op({ op: "corrupt-blob", sha256: t.sha256, offset: 4097 });
    const bad = await B.resume("s1");
    check("flipped byte on B: proof reported corrupt, not actionable, no next", !bad.actionable && bad.proof?.bytes === "corrupt" && !bad.next, { reasons: bad.reasons });
    const heal = await B.sync();
    check("next sync refetches verified bytes", (await B.resume("s1")).proof?.bytes === "verified", { fetched: heal.fetched });
  });

  // ---------------------------------------------------------------- S2
  await scenario("S2", "offline save, hard kill mid-batch, restart, legacy-CLI write still synced", ["minimum: reinício do processo que gravou offline", "verdict S2", "REQUIRED_CHANGES 3"], async () => {
    await partition.B();
    const before = await B.op({ op: "state" });
    const batch = Array.from({ length: 200 }, (_, i) => ({ id: "bulk-" + String(i).padStart(3, "0"), kind: "pending", state: "open", origin: "pilot", title: "Bulk item " + i }));
    const killed = await B.op({ op: "crash-batch", events: batch, killAt: 100 });
    const after = await B.op({ op: "state" });
    check("process killed mid-transaction (no result line)", !!killed.error, killed);
    check("no partial batch persisted", after.events === before.events && after.unpushed === before.unpushed, { before: before.events, after: after.events });
    const saved = await B.cli(["memory", "record", "--file", "-"], batch);
    check("restarted process (current CLI) saves the full batch atomically", saved.status === 0 && saved.stdout.length === 200, { status: saved.status });
    const legacyCli = (REMOTE ? REMOTE_DIR : RUN) + "/legacy/bin/pathos.mjs";
    const old = await B.op({ op: "cli", cliPath: legacyCli, args: ["memory", "record", "--file", "-"],
      input: { id: "legacy-write", kind: "pending", state: "open", origin: "legacy-cli", title: "Written by the unmodified base CLI" } });
    ids.legacy = old.stdout?.revision;
    check("unmodified base CLI wrote into the same store", old.status === 0 && ids.legacy, { status: old.status, err: old.stderr });
    const offline = await B.sync();
    check("sync while partitioned fails without losing the outbox", !offline.ok, { error: offline.error });
    const st = await B.op({ op: "state" });
    check("outbox = every unreceipted event, including the legacy write", st.unpushed >= 201, { unpushed: st.unpushed });
    const local = await B.resume("s1");
    check("resume while partitioned is labeled local and not actionable", local.knowledge === "local" && !local.actionable && !local.next, { reasons: local.reasons });
    await reconnect.B();
    const on = await B.sync();
    check("after reconnect a new process pushes the outbox", on.ok && on.complete && on.pushed >= 201, { pushed: on.pushed });
    const hubLog = inspect().log;
    check("legacy-CLI event is on the hub", hubLog.some((l) => l.revision === ids.legacy), { revision: ids.legacy });
  });

  // ---------------------------------------------------------------- S3
  await scenario("S3", "two independent stages offline, integration with inputs, late offline input write", ["minimum: duas etapas independentes", "verdict S3", "REQUIRED_CHANGES 4"], async () => {
    await partition.A(); await partition.B();
    const a = await A.checkpoint(ckpt("stage-a"));
    const b = await B.checkpoint(ckpt("stage-b"));
    await reconnect.A(); await reconnect.B();
    await A.sync(); await B.sync(); await A.sync();
    const ra = await A.resume("stage-a"), rb = await B.resume("stage-b"), rab = await A.resume("stage-b");
    check("neither stage blocks the other", ra.actionable && rb.actionable && rab.actionable, { a: ra.status, b: rb.status, bOnA: rab.status });
    await O.sync();
    const integ = await O.op({ op: "checkpoint", checkpoint: ckpt("integration"), inputs: [a.revision, b.revision] });
    ids.integration = integ.revision;
    await O.sync();
    const ri = await O.resume("integration");
    check("integration ready while both inputs are current", ri.actionable && ri.inputs?.every((i) => i.state === "current"), ri.inputs);
    await partition.A();
    await A.checkpoint(ckpt("stage-a", { parents: [a.revision], title: "Stage a revised offline" }));
    await reconnect.A();
    await A.sync();
    await O.sync();
    const stale = await O.resume("integration");
    check("integration stops being actionable after a late input revision", !stale.actionable && stale.inputs?.some((i) => i.state === "superseded") && !stale.next,
      { reasons: stale.reasons, inputs: stale.inputs });
  });

  // ---------------------------------------------------------------- S4
  await scenario("S4", "same-parent siblings offline, concurrent different resolutions, coordinator resolution keeps history", ["minimum: revisões irmãs / resolução explícita", "verdict S4", "counterexample 12"], async () => {
    const r0 = await A.checkpoint(ckpt("stage-c"));
    await A.sync(); await B.sync();
    await partition.A(); await partition.B();
    const r1 = await A.checkpoint(ckpt("stage-c", { parents: [r0.revision], title: "Writer A", next: "Ship variant A." }));
    const r2 = await B.checkpoint(ckpt("stage-c", { parents: [r0.revision], title: "Writer B", next: "Ship variant B." }));
    const offline = await A.resume("stage-c");
    check("offline A sees only its own head (cli ready) but is labeled local and not actionable", offline.cli?.status === "ready" && offline.knowledge === "local" && !offline.actionable && !offline.next,
      { cli: offline.cli?.status, reasons: offline.reasons });
    await reconnect.A(); await reconnect.B();
    await A.sync(); await B.sync(); await A.sync();
    const ca = await A.resume("stage-c"), cb = await B.resume("stage-c");
    check("both hosts report conflict with both revisions and no next", ca.status === "conflict" && cb.status === "conflict" && !ca.next && !cb.next &&
      new Set(ca.cli.revisions).size === 2, { a: ca.cli?.revisions, b: cb.cli?.revisions });
    const x = await A.cli(["memory", "resolve", "stage-c", "--keep", r1.revision, "--origin", "writer-a"]);
    const y = await B.cli(["memory", "resolve", "stage-c", "--keep", r2.revision, "--origin", "writer-b"]);
    await Promise.all([A.sync(), B.sync()]);
    await A.sync(); await B.sync();
    const both = await A.resume("stage-c");
    check("two concurrent different resolutions stay a conflict (no silent winner)", both.status === "conflict" && !both.next, { revisions: both.cli?.revisions, x: x.status, y: y.status });
    await O.sync();
    const fin = await O.cli(["memory", "resolve", "stage-c", "--keep", x.stdout.revision, "--origin", "coordinator"]);
    await O.sync(); await A.sync(); await B.sync();
    const ra = await A.resume("stage-c"), rb = await B.resume("stage-c");
    check("after coordinator resolution both hosts are actionable on the same head", ra.actionable && rb.actionable && ra.cli.revision === fin.stdout.revision && rb.cli.revision === fin.stdout.revision,
      { resolvedBy: ra.resolvedBy });
    const hist = (await B.cli(["memory", "show", "stage-c"])).stdout;
    check("history kept: r0, two siblings, two worker resolutions, coordinator resolution", Array.isArray(hist) && hist.length === 6, { revisions: hist?.length });
  });

  // ---------------------------------------------------------------- S5
  await scenario("S5", "lost request/response, duplicate, crash after ACK, interrupted proof upload, digest replay", ["minimum: perda de ACK / reenvio idempotente / bytes incompletos", "verdict S5", "REQUIRED_CHANGES 2, 11"], async () => {
    const count = (rev) => inspect().log.filter((l) => l.revision === rev).length;
    const f1 = await A.checkpoint(ckpt("stage-f"));
    const s1 = await A.sync({ faults: [{ on: "push", action: "drop-request" }] });
    check("dropped request: sync fails, hub has nothing", !s1.ok && count(f1.revision) === 0, { error: s1.error });
    const s1r = await A.sync();
    check("retry pushes once", s1r.ok && count(f1.revision) === 1, null);
    const f2 = await A.checkpoint(ckpt("stage-f", { parents: [f1.revision], title: "f2" }));
    const s2 = await A.sync({ faults: [{ on: "push", action: "drop-response" }] });
    check("lost ACK after commit: client failed but hub committed", !s2.ok && count(f2.revision) === 1, { error: s2.error });
    const s2r = await A.sync();
    check("retry returns the original receipt (duplicate), no second row", s2r.ok && s2r.duplicates >= 1 && count(f2.revision) === 1, { duplicates: s2r.duplicates });
    const f3 = await A.checkpoint(ckpt("stage-f", { parents: [f2.revision], title: "f3" }));
    const s3 = await A.sync({ faults: [{ on: "push", action: "duplicate" }] });
    check("duplicated request: one row, second answer is a duplicate receipt", s3.ok && count(f3.revision) === 1 && s3.duplicates >= 1, { pushed: s3.pushed, duplicates: s3.duplicates });
    const f4 = await A.checkpoint(ckpt("stage-f", { parents: [f3.revision], title: "f4" }));
    const crash = await A.sync({ crash: "after-push-ack" });
    const afterCrash = await A.op({ op: "state" });
    check("process killed after ACK, before saving the receipt", !!crash.error && afterCrash.unpushed >= 1 && count(f4.revision) === 1, { unpushed: afterCrash.unpushed });
    const s4r = await A.sync();
    check("restart re-sends idempotently", s4r.ok && s4r.duplicates >= 1 && count(f4.revision) === 1, { duplicates: s4r.duplicates });
    // interrupted proof upload
    const big = proofBytes(53, 300_007);
    await A.op({ op: "write-file", file: "proof-f.bin", b64: big.toString("base64") });
    const tf = await A.op({ op: "record-test", event: testEvent("render-f", "env-f"), file: "proof-f.bin" });
    const sf = await A.checkpoint(ckpt("stage-g", { build: BUILD, environment: "env-f", proof: tf.revision, ifUnavailable: "Re-run render-f." }));
    const cut = await A.sync({ faults: [{ on: "blob-put", nth: 3, action: "truncate-body" }] });
    const blob = inspect().blobs.find((b) => b.sha256 === tf.sha256);
    check("cut mid-chunk: hub records only whole verified chunks as incomplete", !cut.ok && blob?.status === "incomplete" && blob.received === 2 * 65536, blob);
    check("no receipt or visibility before the bytes are durable", count(tf.revision) === 0 && count(sf.revision) === 0, null);
    await B.sync();
    check("other host cannot see the stage yet", (await B.resume("stage-g")).status === "missing", null);
    const resumed = await A.sync();
    check("upload resumes from the recorded offset and completes", resumed.ok && resumed.uploaded?.[0]?.resumedFrom === 131072 && resumed.uploaded[0].status === "complete", resumed.uploaded);
    await B.sync();
    const rg = await B.resume("stage-g");
    check("other host now resumes with verified bytes", rg.actionable && rg.proof?.bytes === "verified", { status: rg.status });
    // pull faults
    const cntBefore = (await B.op({ op: "state" })).events;
    const pf = await B.sync({ faults: [{ on: "pull", action: "drop-response" }] });
    const pr = await B.sync({ faults: [{ on: "pull", action: "duplicate" }] });
    const cntAfter = (await B.op({ op: "state" })).events;
    check("lost and duplicated pull responses change nothing and lose nothing", !pf.ok && pr.ok && cntAfter === cntBefore, { before: cntBefore, after: cntAfter });
    // same UUID, different proof hash
    const bundle = (await A.cli(["memory", "export"])).stdout;
    const ev = bundle.events.find((e) => e.revision === ids.proofA.revision);
    const env = { wire: WIRE, event: ev, proof: { sha256: tf.sha256, size: big.length }, inputs: [] };
    const replay = await A.op({ op: "raw-push", items: [{ ...env, digest: digestOf(env) }] });
    check("replay of the same UUID with a different proof hash is rejected (409)", !replay.ok && replay.status === 409 && replay.code === "revision-digest-conflict", replay);
  });

  // ---------------------------------------------------------------- S8
  await scenario("S8", "partial pull with siblings at distant sequence numbers", ["verdict S8", "counterexample 11", "REQUIRED_CHANGES 10"], async () => {
    await init(D);
    await D.sync();
    const p0 = await A.checkpoint(ckpt("stage-p"));
    await A.sync(); await B.sync();
    const p1 = await A.checkpoint(ckpt("stage-p", { parents: [p0.revision], title: "p1" }));
    for (let i = 0; i < 9; i++) await A.cli(["memory", "record", "--file", "-"], { id: "filler-" + i, kind: "pending", state: "open", origin: "pilot", title: "Filler " + i });
    await A.sync();
    await B.checkpoint(ckpt("stage-p", { parents: [p0.revision], title: "p2" }));
    await B.sync();
    const log = inspect().log;
    const seqs = log.filter((l) => l.revision && [p1.revision].includes(l.revision)).map((l) => l.seq);
    const before = (await D.op({ op: "state" })).cursor;
    const cut = await D.sync({ pageSize: 1, faults: [{ on: "pull-cut", action: 2 }] });
    const rd = await D.resume("stage-p");
    check("pull cut after page 1 of the siblings: not actionable, no next", !cut.ok && !rd.actionable && !rd.next && rd.reasons.includes("pull-incomplete"),
      { cursor: rd.asOf?.cursor, highWater: rd.asOf?.highWater, cliStatus: rd.cli?.status, p1Seq: seqs, cursorBefore: before });
    await D.sync();
    const full = await D.resume("stage-p");
    check("full pull reveals the conflict", full.status === "conflict" && !full.next, full.cli?.revisions);
  });

  // ---------------------------------------------------------------- S9
  await scenario("S9", "authenticated pilot boundary, roles and privacy canaries", ["verdict S9", "REQUIRED_CHANGES 5, 8, 9", "authenticated pilot boundaries"], async () => {
    const hubUrl = "http://127.0.0.1:" + hubPort;
    const err = async (p) => p.then(() => ({ status: 200 }), (e) => ({ status: e.status, code: e.code }));
    check("wrong key rejected (401)", (await err(call({ hub: hubUrl, device: "A", key: randomBytes(32).toString("hex") }, "GET", "/v1/hello"))).status === 401, null);
    check("unknown device rejected (401)", (await err(call({ hub: hubUrl, device: "Z", key: keys.A }, "GET", "/v1/hello"))).status === 401, null);
    const nonce = randomBytes(16).toString("hex");
    const send = rawSigned(hubUrl, "A", keys.A, "GET", "/v1/hello", nonce);
    const first = await send(), second = await send();
    check("replayed signed request rejected (401 replay)", first.status === 200 && second.status === 401 && second.body?.code === "replay", { first: first.status, second: second.body?.code });
    const other = await err(call({ hub: hubUrl, device: "A", key: keys.A }, "GET", "/v1/pull?project=" + randomUUID() + "&after=0"));
    check("another project id is outside this device grant (403)", other.status === 403, other);
    const hello = await call({ hub: hubUrl, device: "A", key: keys.A }, "GET", "/v1/hello");
    check("project identity is hub-issued UUID; slug is display only", hello.project?.id === projectId && hello.project.slug === SLUG, hello.project);
    const bind = spawnSync(process.execPath, [...NODE_ARGS, join(HERE, "hub.mjs"), "serve", "--dir", join(RUN, "bind-probe"), "--bind", "0.0.0.0"], { encoding: "utf8", timeout: 10000 });
    check("hub refuses a non-loopback bind", bind.status !== 0 && /127\.0\.0\.1/.test(bind.stderr), bind.stderr.trim());
    const at = new Date().toISOString();
    const approved = { id: "release-go", kind: "decision", state: "approved", scope: "project", origin: "worker", title: "Approve release", detail: "", build: "", environment: "",
      evidence: { label: "", path: "" }, parents: [], revision: randomUUID(), at };
    const envA = { wire: WIRE, event: approved, proof: null, inputs: [] };
    const role = await A.op({ op: "raw-push", items: [{ ...envA, digest: digestOf(envA) }] });
    check("worker cannot push an approved decision (403 role)", role.status === 403 && role.code === "role", role);
    const tokenCli = await A.cli(["memory", "record", "--file", "-"], { id: "leak", kind: "pending", state: "open", origin: "pilot", title: "key=" + CANARIES[2] });
    check("fake token rejected at write time by the CLI", tokenCli.status !== 0, tokenCli.stderr);
    const tokenEv = { ...approved, kind: "pending", state: "open", title: "token " + CANARIES[2], revision: randomUUID() };
    const envT = { wire: WIRE, event: tokenEv, proof: null, inputs: [] };
    const tokenHub = await A.op({ op: "raw-push", items: [{ ...envT, digest: digestOf(envT) }] });
    check("fake token rejected by hub re-validation (422)", tokenHub.status === 422, tokenHub);
    const canary = await A.cli(["memory", "record", "--file", "-"], { id: "canary-check", kind: "test", state: "pass", scope: MISSION, environment: "env-canary", build: BUILD,
      origin: "pilot", title: "Canary path probe", detail: "Log at C:/Users/canary-user/AppData/canary-host-7f3/run.log",
      evidence: { label: "canary log", path: "\\\\canary-host-7f3\\share\\canary-user\\proof.bin" } });
    const preview = await A.op({ op: "preview" });
    check("sync --preview shows exactly the outbound envelopes before sending", preview.items?.some((i) => i.event.revision === canary.stdout?.revision), { items: preview.items?.length });
    await A.sync();
    const hits = scanFor(hubDir, CANARIES);
    check("no canary (path, host, user, token) in hub database or proof files", hits.length === 0, hits);
  });

  // ---------------------------------------------------------------- S6
  await scenario("S6", "backup, fresh hub from backup, fresh store on the other host recovers catalog and proof", ["minimum: nova instalação com catálogo e prova", "verdict S6"], async () => {
    for (const d of [A, B, O]) await d.sync();
    const stages = ["s1", "s1b", "stage-a", "stage-b", "integration", "stage-c", "stage-g"];
    const pick = (r) => ({ status: r.status, actionable: r.actionable, next: r.next ?? null, revision: r.cli?.revision ?? null, proof: r.proof?.bytes ?? null, sha: r.proof?.sha256 ?? null });
    const before = {};
    for (const s of stages) before[s] = pick(await A.resume(s));
    const backupDir = join(RUN, "hub-backup");
    const bk = admin(hubDir, "backup", "--out", backupDir);
    const receiptsBefore = inspect().log.filter((l) => l.kind === "event").map((l) => l.revision);
    await hardKill(hub);
    hub = await startChild([join(HERE, "hub.mjs"), "serve", "--dir", backupDir, "--port", String(hubPort)], "hub-restored");
    hubDir = backupDir;
    const restoredLog = inspect().log.filter((l) => l.kind === "event").map((l) => l.revision);
    check("every receipted record is present after restore", receiptsBefore.every((r) => restoredLog.includes(r)), { receipted: receiptsBefore.length, restored: restoredLog.length, blobs: bk.blobs });
    await init(C);
    const sc = await C.sync();
    check("fresh store on the other host pulls the full catalog", sc.ok && sc.complete, { pulled: sc.pulled, fetched: sc.fetched?.length });
    const after = {};
    for (const s of stages) after[s] = pick(await C.resume(s));
    const diffs = stages.filter((s) => JSON.stringify(before[s]) !== JSON.stringify(after[s]));
    check("stage resume output identical to before the backup", diffs.length === 0, { diffs: diffs.map((s) => ({ s, before: before[s], after: after[s] })), sample: after.s1 });
    const ea = (await A.cli(["memory", "export"])).stdout.events.map((e) => e.revision).sort();
    const ec = (await C.cli(["memory", "export"])).stdout.events.map((e) => e.revision).sort();
    check("restored store has the same revision set as the origin store", JSON.stringify(ea) === JSON.stringify(ec), { origin: ea.length, restored: ec.length });
    check("no canary in the backup", scanFor(backupDir, CANARIES).length === 0, null);
    // negative: a backup missing one proof file
    const negDir = join(RUN, "hub-backup-missing-proof");
    cpSync(backupDir, negDir, { recursive: true });
    rmSync(join(negDir, "blobs", ids.proofA.sha256));
    const neg = await startChild([join(HERE, "hub.mjs"), "serve", "--dir", negDir, "--port", "0"], "hub-neg");
    // Same device identity, separate fresh local root, pointed at the defective restore.
    const negRoot = join(RUN, "devices", "C-negative");
    const negOp = (o) => runJson(process.execPath, [...NODE_ARGS, join(HERE, "node.mjs")], { root: negRoot, ...o });
    await negOp({ op: "init", hub: "http://127.0.0.1:" + neg.port, device: "C", key: keys.C, projectId, slug: SLUG, consent: true });
    const ns = await negOp({ op: "sync" });
    const nr = await negOp({ op: "resume", mission: MISSION, stage: "s1" });
    check("restore missing a proof file: stage not actionable, bytes missing", !nr.json?.actionable && nr.json?.proof?.bytes === "missing" && !nr.json?.next,
      { fetched: ns.json?.fetched?.filter((f) => f.status !== "verified"), reasons: nr.json?.reasons });
    await hardKill(neg);
  });

  // ---------------------------------------------------------------- S7
  await scenario("S7", "revocation commits between authentication and commit of a delayed push", ["verdict S7", "revocation order"], async () => {
    const r = await B.checkpoint(ckpt("stage-r"));
    writeFileSync(join(hubDir, "faults.json"), JSON.stringify({ pauseBeforeCommit: { device: "B", ms: 3000 } }));
    const pending = B.sync();
    await sleep(1200);
    const rev = admin(hubDir, "revoke", "--device", "B");
    const res = await pending;
    rmSync(join(hubDir, "faults.json"));
    check("delayed push authenticated before revocation is refused at commit", res.state === "rejected-revoked" && !inspect().log.some((l) => l.revision === r.revision), { state: res.state, error: res.error, revokedAtSeq: rev.revokedAtSeq });
    const again = await B.sync();
    check("revoked device stops retrying and reports unsyncable writes", again.state === "rejected-revoked" && again.unsyncable >= 1 && again.steps.length === 0, { unsyncable: again.unsyncable });
    const rr = await B.resume("stage-r");
    check("revoked device resume is not actionable", !rr.actionable && rr.reasons.includes("device-revoked"), rr.reasons);
    await A.sync();
    const st = await A.op({ op: "state" });
    check("other device sees the revocation marker through its cursor", st.markers.some((m) => m.device === "B"), st.markers);
  });

  // ---------------------------------------------------------------- wrap up
  const realAfter = realStoreStat();
  for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ }
  const summary = {
    run: RUN_ID, topology: TOPOLOGY, base: LEGACY_REV,
    runner: { host: hostname(), platform: platform(), arch: arch(), release: release(), node: process.versions.node },
    devices: hosts,
    remote: REMOTE ? { alias: REMOTE, dir: REMOTE_DIR, tunnel: "Mac 127.0.0.1:" + TUNNEL_PORT + " -> GENESIS 127.0.0.1:" + linkBPort } : null,
    realStoreInformational: { before: realBefore, after: realAfter, note: "stat only; the pilot never opens it" },
    cases, passed: cases.filter((c) => c.status === "pass").length, total: cases.length,
  };
  writeFileSync(join(RUN, "summary.json"), JSON.stringify(summary, null, 1));
  console.log("\n" + JSON.stringify({ run: RUN, passed: summary.passed, total: summary.total }));
  process.exitCode = summary.passed === summary.total ? 0 : 1;
}

main().catch((error) => { console.error(error); process.exitCode = 2; })
  .finally(() => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } setTimeout(() => process.exit(), 500); });
