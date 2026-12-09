import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const cli = join(root, "bin/pathos.mjs");
mkdirSync(join(root, ".pathos"), { recursive: true });
const temp = mkdtempSync(join(root, ".pathos/test-"));

function run(args) {
  return execFileSync("node", [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const status = JSON.parse(run(["status", "--json"]));
if (status.schema !== "pathos-session-status-v0") throw new Error("status schema mismatch");
if (!status.project) throw new Error("status missing project");

const handoffPath = join(temp, "PATHOS.md");
const handoff = JSON.parse(run(["handoff", "--write", handoffPath, "--json"]));
if (handoff.schema !== "pathos-handoff-write-v0") throw new Error("handoff schema mismatch");
if (!existsSync(handoffPath)) throw new Error("handoff file was not written");
if (!readFileSync(handoffPath, "utf8").includes("PATHOS Handoff")) throw new Error("handoff missing title");

let refusedOutsideWrite = false;
try {
  run(["handoff", "--write", "../pathos-outside.md", "--json"]);
} catch {
  refusedOutsideWrite = true;
}
if (!refusedOutsideWrite) throw new Error("handoff must refuse writes outside repo");

const scan = JSON.parse(run(["custodian", "scan", "--dry-run", "--json"]));
if (scan.schema !== "pathos-custodian-scan-v0") throw new Error("scan schema mismatch");
if (scan.dry_run !== true) throw new Error("scan must be dry-run");

const backupDir = join(temp, "backup");
const backup = JSON.parse(run(["custodian", "backup", "--out", backupDir, "--json"]));
if (backup.schema !== "pathos-custodian-backup-v0") throw new Error("backup schema mismatch");
if (!existsSync(join(backupDir, "manifest.json"))) throw new Error("backup manifest missing");

// fnd-14: a log that only quotes quota text must not mark a live mission DEAD.
const { detectQuotaErrorInLog, evaluateMission, startMission } = await import("../skill/bin/mission.mjs");
const quotaWs = join(temp, "quota-ws");
mkdirSync(quotaWs, { recursive: true });
const quoteLog = join(quotaWs, "quote.log");
writeFileSync(quoteLog, "Reading README: quota exceeded errors are retried\nerror handling for quota is documented\n");
const errorLog = join(quotaWs, "error.log");
writeFileSync(errorLog, JSON.stringify({ type: "error", message: "You've hit your usage limit" }) + "\n");
const quietAt = new Date(Date.now() - 10 * 60_000);
utimesSync(quoteLog, quietAt, quietAt);
utimesSync(errorLog, quietAt, quietAt);
if (detectQuotaErrorInLog(quoteLog) !== null) throw new Error("quoted quota text was read as an error");
if (!/usage limit/.test(detectQuotaErrorInLog(errorLog) ?? "")) throw new Error("structured quota error was missed");
const quotaEnv = { ...process.env, PATHOS_MEMORY_HOME: join(temp, "state") };
const quoteMission = startMission({ id: "quote-live", workspace: quotaWs, agent: "codex:" + process.pid, log: quoteLog, report: "REPORT.md" }, { cwd: quotaWs, env: quotaEnv });
const liveEval = await evaluateMission(quoteMission, { isPidAliveFn: () => true });
if (liveEval.state === "DEAD") throw new Error("live mission with quoted quota text was marked DEAD");
const errorMission = startMission({ id: "error-live", workspace: quotaWs, agent: "codex:" + process.pid, log: errorLog, report: "REPORT.md" }, { cwd: quotaWs, env: quotaEnv });
const errorLive = await evaluateMission(errorMission, { isPidAliveFn: () => true });
if (errorLive.state === "DEAD") throw new Error("live mission was marked DEAD by a quota error");

// agy shims and the PATH warning.
const { agyPathWarning, agyShimBodies, writeAgyShims } = await import("../skill/bin/pathos-shims.mjs");
const shimDir = join(temp, "shims");
const agyPy = join(root, "skill/agy/agy.py");
writeAgyShims(shimDir, agyPy);
for (const name of ["agy", "agy.cmd"]) if (!existsSync(join(shimDir, name))) throw new Error("missing shim " + name);
const bodies = agyShimBodies(agyPy);
if (!bodies["agy.cmd"].includes("py -3") || !bodies.agy.includes("python3")) throw new Error("agy shim does not look for python");
const sep = process.platform === "win32" ? ";" : ":";
if (!agyPathWarning({ env: { PATH: "" } })?.includes("--shim-dir")) throw new Error("doctor did not warn about agy off PATH");
if (agyPathWarning({ env: { PATH: shimDir + sep } }) !== null) throw new Error("doctor warned although agy is on PATH");

rmSync(temp, { recursive: true, force: true });
console.log("PATHOS CLI ok");
