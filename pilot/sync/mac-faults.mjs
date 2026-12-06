#!/usr/bin/env node
// PATHOS sync pilot: three network faults with the Mac as the writer. Reuses hub.mjs, node.mjs and link.mjs unchanged.
//   F1 real SSH reverse-tunnel drop (exact ssh PID killed), offline siblings on both hosts, new forward, conflict, resolution.
//   F2 lost ACK on a push that originates on the Mac: hub commits, the relay withholds the answer, the Mac retries.
//   F3 proof upload started on the Mac, cut mid-chunk after whole chunks were confirmed, then resumed from the hub offset.
// Usage (GENESIS, pinned runtime):
//   node pilot/sync/mac-faults.mjs --out <dir> --remote <host> --remote-node <mac node> --tunnel-port 49361 \
//        [--ssh <ssh.exe>] [--ssh-args "-i <key> -o IdentitiesOnly=yes ..."]
// Rehearsal on one host: --ssh pilot/sync/loopback-ssh.mjs (labeled single-host; never a two-machine result).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { arch, hostname, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256 } from "./common.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const NODE_ARGS = ["--disable-warning=ExperimentalWarning"];
const MISSION = "pilot/sync";
const BUILD = "pilot-build-1";
const SLUG = "sync-pilot-mac-faults";

const opt = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith("--")) opt[a.slice(2)] = process.argv[i + 1]?.startsWith("--") || process.argv[i + 1] === undefined ? true : process.argv[++i];
}
const RUN_ID = "run-" + new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "") + "-" + randomBytes(2).toString("hex");
const RUN = resolve(opt.out ?? join(REPO, ".pathos", "sync-pilot-faults"), RUN_ID);
const REMOTE = opt.remote;
if (typeof REMOTE !== "string") throw new Error("--remote <host> is required (use --ssh loopback-ssh.mjs for a rehearsal).");
const REMOTE_NODE = opt["remote-node"] ?? "node";
const REMOTE_DIR = (opt["remote-dir"] ?? "~/pathos-sync-pilot-20261206/mac-faults") + "/" + RUN_ID;
const TP = Number(opt["tunnel-port"] ?? 49361);
const SSH = opt.ssh ?? "ssh";
const REHEARSAL = SSH.endsWith(".mjs");
const SSH_CMD = REHEARSAL ? process.execPath : SSH;
const SSH_PRE = REHEARSAL ? [resolve(SSH)] : [];
// Every session is its own TCP connection: no multiplexing, so killing the tunnel cannot take a supervision session down.
const SSH_ARGS = [...(opt["ssh-args"] ?? "").split(" ").filter(Boolean), "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "BatchMode=yes"];
const redact = (args) => args.map((a, i) => (args[i - 1] === "-i" ? "<scoped-key>" : a));
const TOPOLOGY = REHEARSAL
  ? { kind: "single-host-remote-path-rehearsal", note: "loopback-ssh.mjs stand-in on ONE host. Not a two-machine result." }
  : { kind: "two-physical-hosts", note: "Hub, A and O on GENESIS; B on the Mac through ssh -R bound to the Mac's 127.0.0.1." };

mkdirSync(join(RUN, "cases"), { recursive: true });
const CONTROL = join(RUN, "relay");
mkdirSync(CONTROL, { recursive: true });
const children = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const timeline = [];
const mark = (what, data = {}) => { const e = { t: now(), what, ...data }; timeline.push(e); appendFileSync(join(RUN, "timeline.jsonl"), JSON.stringify(e) + "\n"); return e; };

// ---------------- processes ----------------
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
      const macPid = Number(/macpid=(\d+)/.exec(err)?.[1]) || undefined;
      ok({ code, signal, json, macPid, stderr: err.replace(/macpid=\d+\s*/g, "").trim().split("\n").slice(-3).join(" | ") });
    });
    child.stdin.end(input === undefined ? "" : JSON.stringify(input));
  });
}
const ssh = (command, input) => runJson(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, REMOTE, command], input);
const sshText = (command) => {
  const r = spawnSync(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, REMOTE, command], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim().split("\n").slice(-2).join(" | ") };
};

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
function admin(dir, ...args) {
  const r = spawnSync(process.execPath, [...NODE_ARGS, join(HERE, "hub.mjs"), ...args, "--dir", dir], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("hub " + args[0] + ": " + r.stderr);
  return JSON.parse(r.stdout.trim().split("\n").at(-1));
}
const localProbe = (...args) => JSON.parse(spawnSync(process.execPath, [...NODE_ARGS, join(HERE, "mac-probe.mjs"), ...args], { encoding: "utf8" }).stdout.trim());
const macProbe = async (...args) => (await ssh(REMOTE_NODE + " " + NODE_ARGS.join(" ") + " " + REMOTE_DIR + "/pilot/sync/mac-probe.mjs " + args.join(" "))).json;
function winProcess(pid) {
  if (platform() !== "win32") return { pid, note: "not windows" };
  const r = spawnSync("tasklist", ["/FI", "PID eq " + pid, "/FO", "CSV", "/NH"], { encoding: "utf8" });
  const line = r.stdout.trim();
  return { pid, alive: line.startsWith('"'), image: line.startsWith('"') ? line.split('","')[0].slice(1) : null, tasklist: line.slice(0, 120) };
}

// ---------------- devices ----------------
function device(name, where, hub, key) {
  const root = where === "remote" ? REMOTE_DIR + "/devices/" + name : join(RUN, "devices", name);
  const dev = {
    name, where, root, hub, key,
    async op(o, quiet = false) {
      const input = { root, ...o };
      const r = where === "remote"
        ? await ssh("echo macpid=$$ 1>&2; exec " + REMOTE_NODE + " " + NODE_ARGS.join(" ") + " " + REMOTE_DIR + "/pilot/sync/node.mjs", input)
        : await runJson(process.execPath, [...NODE_ARGS, join(HERE, "node.mjs")], input, { ...process.env, PATHOS_MEMORY_HOME: join(root, "home") });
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
  const brief = o.op === "sync" ? { ok: j.ok, complete: j.complete, pushed: j.pushed, duplicates: j.duplicates, pulled: j.pulled, error: j.error, code: j.code,
    uploaded: j.uploaded, steps: j.steps?.filter((s) => s.name !== "pull") }
    : o.op === "resume" ? { status: j.status, actionable: j.actionable, knowledge: j.knowledge, reasons: j.reasons, head: j.cli?.revision, next: j.next ?? null, proof: j.proof?.bytes }
      : o.op === "cli" ? { status: j.status, revision: j.stdout?.revision, err: j.stderr || undefined }
        : { keys: Object.keys(j).slice(0, 6), error: j.error };
  current.trace.push({ t: now(), dev, host: dev === "B" ? "mac" : "genesis", macPid: r.macPid, op: o.op + (o.args ? " " + o.args.slice(0, 2).join(" ") : "") + (o.stage ? " " + o.stage : ""), exit: r.code ?? r.signal, ...brief });
}
function check(name, ok, observed) {
  current.checks.push({ name, ok: !!ok, observed });
  console.log((ok ? "  ok   " : "  FAIL ") + name);
}
const evidence = (key, value) => { current.evidence[key] = value; return value; };
async function scenario(id, title, fn) {
  current = { id, title, topology: TOPOLOGY.kind, checks: [], trace: [], evidence: {}, startedAt: now() };
  console.log("\n[" + id + "] " + title);
  try { await fn(); } catch (error) {
    check("scenario completed without harness exception", false, String(error.stack).split("\n").slice(0, 3).join(" | "));
  }
  current.finishedAt = now();
  current.status = current.checks.length && current.checks.every((c) => c.ok) ? "pass" : "fail";
  writeFileSync(join(RUN, "cases", id + ".json"), JSON.stringify(current, null, 1));
  cases.push({ id, title, status: current.status, checks: current.checks.length, failed: current.checks.filter((c) => !c.ok).map((c) => c.name) });
  current = null;
}

function proofBytes(seed, size) {
  const b = Buffer.alloc(size);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < size; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; b[i] = i < 256 ? i : x & 0xff; }
  return b;
}
const ckpt = (id, extra = {}) => ({ id, scope: MISSION, run: "run-" + id, origin: "pilot", title: "Stage " + id, next: "Continue " + id + " from its checkpoint.", ...extra });

// relay control
let armSeq = 0;
function arm(rules) {
  const id = "arm-" + (++armSeq);
  writeFileSync(join(CONTROL, "relay-faults.json"), JSON.stringify({ arm: id, rules }));
  mark("relay-armed", { arm: id, rules });
  return id;
}
const disarm = () => { rmSync(join(CONTROL, "relay-faults.json"), { force: true }); mark("relay-disarmed"); };
const relayLog = () => readFileSync(join(CONTROL, "relay-log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

function deployRemote() {
  const files = ["bin/pathos.mjs", "skill/bin", "skill/test", "skill/references", "pilot/sync"];
  const tar = spawnSync("tar", ["-cf", "-", ...files], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 });
  if (tar.status !== 0) throw new Error("tar failed: " + tar.stderr);
  const r = spawnSync(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, REMOTE, "mkdir -p " + REMOTE_DIR + " && tar -xf - -C " + REMOTE_DIR], { input: tar.stdout, encoding: "utf8" });
  if (r.status !== 0) throw new Error("remote deploy failed: " + r.stderr);
}
const CODE = ["bin/pathos.mjs", "skill/bin/memory.mjs", "skill/test/memory.test.mjs", ...["acceptance", "common", "hub", "link", "node", "loopback-ssh", "fault-relay", "mac-probe", "mac-faults"].map((n) => "pilot/sync/" + n + ".mjs")];

// =====================================================================================
async function main() {
  mark("run-start", { run: RUN_ID, topology: TOPOLOGY.kind });
  const codeLocal = Object.fromEntries(CODE.map((f) => [f, sha256(readFileSync(join(REPO, f)))]));
  const hubDir = join(RUN, "hub");
  const { projectId } = admin(hubDir, "init", "--slug", SLUG);
  const keys = {};
  for (const [name, role] of [["A", "worker"], ["B", "worker"], ["O", "coordinator"]]) keys[name] = admin(hubDir, "grant", "--device", name, "--project", projectId, "--role", role).key;
  const hub = await startChild([join(HERE, "hub.mjs"), "serve", "--dir", hubDir, "--port", "0"], "hub");
  const relay = await startChild([join(HERE, "fault-relay.mjs"), "0", String(hub.port), CONTROL], "relay");
  const startLinkA = (port) => startChild([join(HERE, "link.mjs"), String(port), String(hub.port)], "linkA");
  let linkA = await startLinkA(0);
  const linkAPort = linkA.port;
  mark("genesis-processes", { hubPid: hub.pid, hubPort: hub.port, relayPid: relay.pid, relayPort: relay.port, linkAPid: linkA.pid });

  deployRemote();
  const codeRemoteRaw = sshText("cd " + REMOTE_DIR + " && shasum -a 256 " + CODE.join(" "));
  const codeRemote = Object.fromEntries(codeRemoteRaw.stdout.split("\n").filter(Boolean).map((l) => { const [h, f] = l.trim().split(/\s+\*?/); return [f, h]; }));

  // ---- tunnel management: one exact ssh process per forward ----
  const tunnels = [];
  async function waitMac(reachable, limitMs) {
    const until = Date.now() + limitMs;
    const seen = [];
    for (;;) {
      const p = await macProbe("tcp", TP);
      seen.push(p);
      if (p?.reachable === reachable || Date.now() > until) return { last: p, attempts: seen.length };
      await sleep(500);
    }
  }
  async function openTunnel(label) {
    const args = [...SSH_ARGS, "-N", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2",
      "-R", "127.0.0.1:" + TP + ":127.0.0.1:" + relay.port, REMOTE];
    const child = spawn(SSH_CMD, [...SSH_PRE, ...args], { stdio: ["ignore", "ignore", "pipe"] });
    const t = { label, pid: child.pid, startedAt: now(), command: [REHEARSAL ? "node loopback-ssh.mjs" : SSH, ...redact(args)].join(" "), child, stderr: "" };
    child.stderr.on("data", (c) => { t.stderr += c; });
    t.exited = new Promise((ok) => child.on("exit", (code, signal) => { t.exit = { code, signal, at: now() }; ok(t.exit); }));
    children.add(child);
    tunnels.push(t);
    mark("tunnel-spawned", { label, pid: t.pid });
    const ready = await waitMac(true, 20_000);
    t.reachableAt = ready.last?.t;
    t.macListener = await macProbe("listeners", TP);
    t.process = winProcess(t.pid);
    mark("tunnel-ready", { label, pid: t.pid, macReachable: ready.last?.reachable, macListener: t.macListener?.listeners });
    if (!ready.last?.reachable) throw new Error("tunnel " + label + " never became reachable from the Mac: " + t.stderr.slice(-300));
    return t;
  }
  let tunnel = await openTunnel("forward-1");

  const farHub = "http://127.0.0.1:" + TP;
  const A = device("A", "local", "http://127.0.0.1:" + linkAPort, keys.A);
  const O = device("O", "local", "http://127.0.0.1:" + hub.port, keys.O);
  const B = device("B", "remote", farHub, keys.B);
  for (const d of [A, O, B]) {
    const r = await d.op({ op: "init", hub: d.hub, device: d.name, key: d.key, projectId, slug: SLUG, consent: true }, true);
    if (r.error) throw new Error("init " + d.name + ": " + r.error);
  }
  const hosts = { A: await A.op({ op: "info" }, true), O: await O.op({ op: "info" }, true), B: await B.op({ op: "info" }, true) };
  const osInfo = {
    genesis: platform() === "win32" ? spawnSync("cmd", ["/c", "ver"], { encoding: "utf8" }).stdout.trim() : release(),
    mac: sshText("sw_vers 2>/dev/null; uname -srm").stdout,
    macNode: sshText(REMOTE_NODE + " --version").stdout,
  };
  const hubRows = (...revs) => localProbe("hub", hubDir, ...revs);

  // ---------------------------------------------------------------- F1
  await scenario("F1", "real ssh -R drop: exact PID killed, Mac port refused while supervision works, offline siblings, new forward, conflict, coordinator resolution", async () => {
    // Supervision process on the Mac, on its own SSH session, separate from the tunnel process.
    const watchLines = [];
    const watcher = spawn(SSH_CMD, [...SSH_PRE, ...SSH_ARGS, REMOTE, REMOTE_NODE + " " + NODE_ARGS.join(" ") + " " + REMOTE_DIR + "/pilot/sync/mac-probe.mjs watch " + TP + " 500 900"], { stdio: ["ignore", "pipe", "pipe"] });
    children.add(watcher);
    let wbuf = "";
    watcher.stdout.on("data", (c) => {
      wbuf += c;
      const lines = wbuf.split("\n"); wbuf = lines.pop();
      for (const l of lines.filter(Boolean)) { watchLines.push(l); appendFileSync(join(RUN, "mac-watch.jsonl"), l + "\n"); }
    });
    mark("watcher-spawned", { localSshPid: watcher.pid });
    await sleep(2500);

    const r0 = await A.checkpoint(ckpt("tunnel-drop", { next: "Continue tunnel-drop from r0." }));
    await A.sync(); await B.sync();
    const ready0 = await B.resume("tunnel-drop");
    check("before the drop the Mac resumes r0 with next (tunnel 1 carries traffic)", ready0.actionable && ready0.cli?.revision === r0.revision, { head: ready0.cli?.revision });

    // ---- drop ----
    const before = { tunnel: winProcess(tunnel.pid), macProbe: await macProbe("tcp", TP), macListener: await macProbe("listeners", TP), at: now() };
    evidence("beforeDrop", { ...before, tunnelPid: tunnel.pid, tunnelStartedAt: tunnel.startedAt, tunnelCommand: tunnel.command, watcherLocalPid: watcher.pid });
    check("tunnel 1 is the exact live ssh process and the Mac port answers", before.tunnel.alive !== false && before.macProbe?.reachable, before);
    const killAt = mark("kill-tunnel", { pid: tunnel.pid });
    tunnel.child.kill();
    const exit = await Promise.race([tunnel.exited, sleep(10_000).then(() => null)]);
    const gone = winProcess(tunnel.pid);
    mark("tunnel-exited", { pid: tunnel.pid, exit, stillListed: gone.alive });
    const refused = await waitMac(false, 15_000);
    const listenerAfter = await macProbe("listeners", TP);
    mark("mac-port-refused", { probe: refused.last });
    evidence("drop", { killAt: killAt.t, exit, processAfter: gone, macProbe: refused.last, macProbeAttempts: refused.attempts, macListenerAfter: listenerAfter });
    check("exact ssh -R process exited (exit observed, PID no longer listed)", exit && gone.alive !== true, { pid: tunnel.pid, exit, gone });
    check("Mac loopback port refused after the drop (observed on the Mac)", refused.last?.reachable === false && /ECONNREFUSED/.test(refused.last.error), refused.last);
    check("no Mac listener on the forwarded port after the drop", (listenerAfter?.listeners?.length ?? 0) === 0, listenerAfter);
    const sup = await B.op({ op: "info" });
    check("supervision session still works on the Mac while the tunnel is down", sup.platform && watcher.exitCode === null, { macHost: sup.host, macPid: sup.pid, watcherRunning: watcher.exitCode === null });

    // ---- offline on both hosts, from the common parent r0 ----
    await linkA.child.kill("SIGKILL"); await sleep(300);
    mark("genesis-link-A-killed", { pid: linkA.pid });
    const offB = await B.sync();
    const offA = await A.sync();
    check("both hosts fail to sync while partitioned (Mac sees the refused tunnel port)", !offB.ok && !offA.ok, { mac: offB.error, genesis: offA.error });
    const rA = await A.checkpoint(ckpt("tunnel-drop", { parents: [r0.revision], title: "Writer GENESIS offline", next: "Ship the GENESIS variant." }));
    const rB = await B.checkpoint(ckpt("tunnel-drop", { parents: [r0.revision], title: "Writer Mac offline", next: "Ship the Mac variant." }));
    mark("offline-writes", { rA: rA.revision, rB: rB.revision, parent: r0.revision });
    const offRA = await A.resume("tunnel-drop"), offRB = await B.resume("tunnel-drop");
    check("offline, each host sees only its own head, labeled local, no next", !offRA.actionable && !offRB.actionable && !offRA.next && !offRB.next &&
      offRA.knowledge === "local" && offRB.knowledge === "local", { genesis: offRA.reasons, mac: offRB.reasons });
    const restarted = await B.op({ op: "state" });
    const storeB = await macProbe("store", B.root, rB.revision);
    check("Mac offline write persisted across a fresh client process (new PID), still unpushed", restarted.unpushed >= 1 && storeB?.eventRows?.[rB.revision] === 1 && storeB.outbox.includes(rB.revision),
      { unpushed: restarted.unpushed, probePid: storeB?.pid, macPids: current.trace.filter((t) => t.host === "mac").map((t) => t.macPid) });

    // ---- new forward only after exit and refusal were observed ----
    const stillRefused = await macProbe("tcp", TP);
    check("port still refused right before the new forward", stillRefused?.reachable === false, stillRefused);
    tunnel = await openTunnel("forward-2");
    linkA = await startLinkA(linkAPort);
    mark("genesis-link-A-restarted", { pid: linkA.pid });
    evidence("reopen", { tunnelPid: tunnel.pid, startedAt: tunnel.startedAt, reachableAt: tunnel.reachableAt, macListener: tunnel.macListener, process: tunnel.process,
      order: { exitAt: exit?.at, refusedAt: refused.last?.t, newSpawnAt: tunnel.startedAt } });
    check("new forward is a different ssh process, opened after exit and refusal", tunnel.pid !== tunnels[0].pid && exit?.at < tunnel.startedAt && refused.last?.t < tunnel.startedAt,
      { old: tunnels[0].pid, new: tunnel.pid });

    await A.sync(); await B.sync(); await A.sync();
    const rows = hubRows(rA.revision, rB.revision);
    check("hub persisted both offline revisions once each (GENESIS and Mac principals)", rows.rows[rA.revision].log.length === 1 && rows.rows[rB.revision].log.length === 1 &&
      rows.rows[rA.revision].log[0].principal === "A" && rows.rows[rB.revision].log[0].principal === "B", rows.rows);
    const ca = await A.resume("tunnel-drop"), cb = await B.resume("tunnel-drop");
    check("both hosts report conflict with both siblings and no next", ca.status === "conflict" && cb.status === "conflict" && !ca.next && !cb.next &&
      [rA.revision, rB.revision].every((r) => ca.cli.revisions?.includes(r) && cb.cli.revisions?.includes(r)), { genesis: ca.cli?.revisions, mac: cb.cli?.revisions });
    await O.sync();
    const fin = await O.cli(["memory", "resolve", "tunnel-drop", "--keep", rB.revision, "--origin", "coordinator"]);
    await O.sync(); await A.sync(); await B.sync();
    const ra = await A.resume("tunnel-drop"), rb = await B.resume("tunnel-drop");
    check("after coordinator resolution both hosts are actionable on the same head with next", ra.actionable && rb.actionable && ra.cli.revision === fin.stdout?.revision &&
      rb.cli.revision === fin.stdout?.revision && rb.next === "Ship the Mac variant.", { head: rb.cli?.revision, next: rb.next, resolvedBy: rb.resolvedBy });
    const hist = (await B.cli(["memory", "show", "tunnel-drop"])).stdout;
    check("Mac history keeps r0, both siblings and the resolution", Array.isArray(hist) && hist.length === 4 &&
      [r0.revision, rA.revision, rB.revision, fin.stdout?.revision].every((r) => hist.some((h) => h.revision === r)), { revisions: hist?.map?.((h) => h.revision) });
    evidence("revisions", { r0: r0.revision, genesisOffline: rA.revision, macOffline: rB.revision, resolution: fin.stdout?.revision });

    watcher.kill();
    await sleep(500);
    const parsed = watchLines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((l) => l && "reachable" in l);
    const states = parsed.map((l) => (l.reachable ? "up" : "down")).filter((s, i, a) => i === 0 || a[i - 1] !== s);
    const wPids = [...new Set(parsed.map((l) => l.pid))];
    evidence("watcher", { macPids: wPids, samples: parsed.length, transitions: states, firstDown: parsed.find((l) => !l.reachable)?.t, lastDown: parsed.findLast((l) => !l.reachable)?.t,
      file: "mac-watch.jsonl" });
    check("one continuous Mac supervision process observed up -> down -> up", wPids.length === 1 && states.join(",").includes("up,down,up"), { pids: wPids, transitions: states });
  });

  // ---------------------------------------------------------------- F2
  await scenario("F2", "lost ACK on a push from the Mac: hub commits, relay withholds the answer, Mac retries the same revision", async () => {
    const k1 = await B.checkpoint(ckpt("ack-lost", { next: "Continue ack-lost after the retried push." }));
    const preview = await B.op({ op: "preview" });
    const env = preview.items?.find((i) => i.event.revision === k1.revision);
    check("the Mac outbox holds exactly the new revision", preview.items?.length === 1 && env, { items: preview.items?.length, digest: env?.digest });
    const logStart = relayLog().length;
    const armId = arm([{ method: "POST", pathPrefix: "/v1/push", nth: 1, action: "cut-response" }]);
    const lost = await B.sync();
    disarm();
    const cutEntry = relayLog().slice(logStart).find((e) => e.arm === armId);
    // ---- separate snapshots before the retry ----
    const genesisBefore = evidence("genesisBeforeRetry", { at: now(), relay: cutEntry, hub: hubRows(k1.revision) });
    const macBefore = evidence("macBeforeRetry", { at: now(), sync: { ok: lost.ok, error: lost.error, code: lost.code, pushed: lost.pushed }, store: await macProbe("store", B.root, k1.revision) });
    const hubRow = genesisBefore.hub.rows[k1.revision].log[0];
    check("hub committed and answered 200 with a receipt, relay delivered 0 response bytes", cutEntry?.status === 200 && cutEntry.deliveredToClient === 0 &&
      cutEntry.receipts?.[0]?.revision === k1.revision && cutEntry.receipts[0].duplicate === false, cutEntry);
    check("GENESIS before retry: exactly one durable row with the receipt's seq and digest", genesisBefore.hub.rows[k1.revision].log.length === 1 &&
      genesisBefore.hub.rows[k1.revision].events === 1 && hubRow.seq === cutEntry?.receipts?.[0]?.seq && hubRow.digest === env?.digest, genesisBefore.hub.rows[k1.revision]);
    check("Mac before retry: no response observed, no receipt applied, revision still in the outbox", !lost.ok && macBefore.store?.receipts?.[k1.revision] === null &&
      macBefore.store.outbox.includes(k1.revision), { error: lost.error, receipt: macBefore.store?.receipts?.[k1.revision], outbox: macBefore.store?.outbox });
    const nr = await B.resume("ack-lost");
    check("Mac resume before retry is not actionable (unpushed), no next", !nr.actionable && !nr.next && nr.reasons.includes("unpushed-local-events"), nr.reasons);
    const logRetry = relayLog().length;
    const retry = await B.sync();
    const retryEntry = relayLog().slice(logRetry).find((e) => e.method === "POST" && e.path.startsWith("/v1/push"));
    const macAfter = await macProbe("store", B.root, k1.revision);
    const hubAfter = hubRows(k1.revision);
    evidence("afterRetry", { relay: retryEntry, macStore: macAfter, hub: hubAfter.rows[k1.revision] });
    const rec = macAfter?.receipts?.[k1.revision];
    check("retry answered with a duplicate receipt: same UUID, digest and seq", retry.ok && retry.duplicates === 1 && retry.pushed === 0 && retryEntry?.receipts?.[0]?.duplicate === true &&
      retryEntry.receipts[0].revision === k1.revision && retryEntry.receipts[0].seq === hubRow.seq && retryEntry.receipts[0].digest === hubRow.digest, retryEntry?.receipts);
    check("Mac stored receipt equals the hub row (revision, digest, seq, principal)", rec && rec.revision === k1.revision && rec.digest === hubRow.digest && rec.seq === hubRow.seq && rec.principal === "B", rec);
    check("still exactly one durable row on the hub", hubAfter.rows[k1.revision].log.length === 1 && hubAfter.rows[k1.revision].events === 1, hubAfter.rows[k1.revision]);
    const ok = await B.resume("ack-lost");
    check("Mac resume after retry is actionable with next", ok.actionable && ok.next === "Continue ack-lost after the retried push.", { next: ok.next });
  });

  // ---------------------------------------------------------------- F3
  await scenario("F3", "proof upload started on the Mac, cut mid-chunk after confirmed chunks, resumed from the hub offset", async () => {
    const size = 300_007;
    const bytes = proofBytes(71, size);
    const expected = sha256(bytes);
    await B.op({ op: "write-file", file: "proof-mac.bin", b64: bytes.toString("base64") });
    const t = await B.op({ op: "record-test", event: { id: "render-mac", kind: "test", state: "pass", scope: MISSION, environment: "env-mac", build: BUILD, origin: "pilot",
      title: "Render proof on the Mac", detail: "Synthetic render matched the reference.", evidence: { label: "proof-mac.bin" } }, file: "proof-mac.bin" });
    const NEXT = "Ship the Mac render after checking its proof bytes.";
    const c = await B.checkpoint(ckpt("mac-upload", { build: BUILD, environment: "env-mac", proof: t.revision, next: NEXT, ifUnavailable: "Re-run render-mac on the Mac." }));
    check("Mac recorded the test with the expected hash", t.sha256 === expected && t.size === size, t);
    const logStart = relayLog().length;
    const armId = arm([{ method: "PUT", pathPrefix: "/v1/blob/" + expected, nth: 3, action: "cut-request", afterBodyBytes: 20_000 }]);
    const cut = await B.sync();
    disarm();
    const puts = relayLog().slice(logStart).filter((e) => e.method === "PUT");
    const hubMid = hubRows(t.revision, c.revision);
    const blobMid = hubMid.blobs.find((b) => b.sha256 === expected);
    const macMid = await macProbe("store", B.root, t.revision, c.revision);
    evidence("intermediate", { at: now(), relayPuts: puts, hubBlob: blobMid, hubRows: hubMid.rows, macSync: { ok: cut.ok, error: cut.error, steps: cut.steps }, macStore: macMid });
    check("two whole chunks confirmed by the hub, third cut mid-body by the transport", puts.length === 3 && puts[0].status === 200 && puts[1].status === 200 && puts[1].received === 131072 &&
      puts[2].arm === armId && puts[2].bodyBytesForwarded === 20_000, puts.map((p) => ({ path: p.path.split("?")[1], status: p.status, received: p.received, cut: p.cut, body: p.bodyBytesForwarded })));
    check("hub shows intermediate offset/total: incomplete 131072/300007, .part file 131072 bytes", blobMid?.status === "incomplete" && blobMid.received === 131072 && blobMid.size === size &&
      blobMid.partFileBytes === 131072 && blobMid.fileBytes === null, blobMid);
    check("Mac client saw the cut at offset 131072", !cut.ok && cut.steps?.some((s) => s.name === "upload-interrupted" && s.atOffset === 131072), { error: cut.error, steps: cut.steps });
    check("no hub row and no Mac receipt for the test or its checkpoint", hubMid.rows[t.revision].log.length === 0 && hubMid.rows[c.revision].log.length === 0 &&
      macMid?.receipts?.[t.revision] === null && macMid?.receipts?.[c.revision] === null, { hub: hubMid.rows, mac: macMid?.receipts });
    await A.sync();
    const ga = await A.resume("mac-upload"), mb = await B.resume("mac-upload");
    check("stage not actionable anywhere while the blob is incomplete (GENESIS missing, Mac unpushed)", !ga.actionable && !ga.next && ga.status === "missing" &&
      !mb.actionable && !mb.next && mb.reasons.includes("unpushed-local-events"), { genesis: ga.status, mac: mb.reasons });
    const logResume = relayLog().length;
    const resumed = await B.sync();
    const putsAfter = relayLog().slice(logResume).filter((e) => e.method === "PUT");
    evidence("resume", { macSync: { ok: resumed.ok, uploaded: resumed.uploaded, pushed: resumed.pushed }, relayPuts: putsAfter.map((p) => ({ path: p.path.split("?")[1], status: p.status, received: p.received })) });
    check("Mac resumed from the hub offset and completed", resumed.ok && resumed.uploaded?.[0]?.resumedFrom === 131072 && resumed.uploaded[0].status === "complete" &&
      putsAfter[0]?.path.includes("offset=131072") && resumed.pushed === 2, resumed.uploaded);
    const hubEnd = hubRows(t.revision, c.revision);
    const blobEnd = hubEnd.blobs.find((b) => b.sha256 === expected);
    check("hub blob complete 300007/300007 and both revisions receipted once", blobEnd?.status === "complete" && blobEnd.received === size && blobEnd.fileBytes === size &&
      hubEnd.rows[t.revision].log.length === 1 && hubEnd.rows[c.revision].log.length === 1, blobEnd);
    await A.sync();
    // external hashes
    const hubFile = join(hubDir, "blobs", expected), aFile = join(RUN, "devices", "A", "blobs", expected);
    // Windows PowerShell 5.1 cannot load Get-FileHash with an inherited pwsh PSModulePath; drop it for this call only.
    const psEnv = { ...process.env };
    delete psEnv.PSModulePath;
    const win = platform() === "win32" ? {
      getFileHash: spawnSync("powershell", ["-NoProfile", "-Command", "(Get-FileHash -Algorithm SHA256 -LiteralPath '" + hubFile + "').Hash; (Get-FileHash -Algorithm SHA256 -LiteralPath '" + aFile + "').Hash"], { encoding: "utf8", env: psEnv }).stdout.trim().split(/\r?\n/).map((h) => h.toLowerCase()),
      certutil: [hubFile, aFile].map((f) => spawnSync("certutil", ["-hashfile", f, "SHA256"], { encoding: "utf8" }).stdout.split(/\r?\n/)[1]?.replace(/\s/g, "").toLowerCase()),
    } : null;
    const mac = sshText("cd " + B.root + " && shasum -a 256 project/proof-mac.bin blobs/" + expected);
    const macHashes = mac.stdout.split("\n").map((l) => l.trim().split(/\s+/)[0]);
    evidence("hashes", { expected, genesis: { files: ["hub/blobs/" + expected, "devices/A/blobs/" + expected], ...win }, mac: { cmd: "shasum -a 256 project/proof-mac.bin blobs/<sha>", out: mac.stdout } });
    check("SHA-256 matches: shasum on the Mac (original + blob), Get-FileHash and certutil on GENESIS (hub + A)", macHashes.length === 2 && macHashes.every((h) => h === expected) &&
      (!win || [...win.getFileHash, ...win.certutil].every((h) => h === expected)), { expected, mac: macHashes, win });
    const fa = await A.resume("mac-upload"), fb = await B.resume("mac-upload");
    evidence("final", { genesis: { head: fa.cli?.revision, next: fa.next, proof: fa.proof }, mac: { head: fb.cli?.revision, next: fb.next, proof: fb.proof } });
    check("final: both hosts actionable on the Mac checkpoint, proof verified, expected next", [fa, fb].every((r) => r.actionable && r.cli?.revision === c.revision &&
      r.proof?.revision === t.revision && r.proof?.bytes === "verified" && r.next === NEXT), { genesis: fa.status, mac: fb.status, head: c.revision });
  });

  // ---------------------------------------------------------------- wrap up
  for (const ch of children) try { ch.kill(); } catch { /* gone */ }
  const summary = {
    run: RUN_ID, topology: TOPOLOGY, startedAt: timeline[0].t, finishedAt: now(),
    runner: { host: hostname(), platform: platform(), arch: arch(), release: release(), node: process.versions.node, execPath: process.execPath },
    devices: hosts, os: osInfo,
    remote: { host: REMOTE, dir: REMOTE_DIR, node: REMOTE_NODE, forward: "Mac 127.0.0.1:" + TP + " -> GENESIS 127.0.0.1:" + relay.port + " (fault-relay) -> hub 127.0.0.1:" + hub.port },
    tunnels: tunnels.map(({ label, pid, startedAt, reachableAt, exit, command, macListener, process: p }) => ({ label, pid, startedAt, reachableAt, exit: exit ?? "killed at wrap-up", command, macListener: macListener?.listeners, image: p?.image })),
    code: { genesis: codeLocal, mac: codeRemote, identical: CODE.every((f) => codeLocal[f] === codeRemote[f]) },
    cases, passed: cases.filter((c) => c.status === "pass").length, total: cases.length,
  };
  writeFileSync(join(RUN, "summary.json"), JSON.stringify(summary, null, 1));
  console.log("\n" + JSON.stringify({ run: RUN, passed: summary.passed, total: summary.total, codeIdentical: summary.code.identical }));
  process.exitCode = summary.passed === summary.total ? 0 : 1;
}

main().catch((error) => { console.error(error); process.exitCode = 2; })
  .finally(() => { for (const c of children) try { c.kill("SIGKILL"); } catch { /* gone */ } setTimeout(() => process.exit(), 500); });
