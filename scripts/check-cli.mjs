import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const excerptPath = join(temp, "excerpt.txt");
const responsePath = join(temp, "proposals.json");
const quote = "Idea: add a local preview.";
writeFileSync(excerptPath, "Synthetic notes.\n" + quote);

function propose(fixture, ...flags) {
  writeFileSync(responsePath, JSON.stringify(fixture));
  return spawnSync(process.execPath, [
    cli, "memory", "propose", "--file", excerptPath, "--response", responsePath, ...flags,
  ], { cwd: root, encoding: "utf8" });
}

for (const message of [{}, { content: null }, { content: "" }, { content: "  " }]) {
  const empty = propose({ choices: [{ finish_reason: "length", message }] }, "--max-output", "16000");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /empty content.*finish_reason="length".*Try:.*--max-output/);
}

const incomplete = propose({ choices: [{ finish_reason: "length", message: { content: '{"proposals":[' } }] });
assert.equal(incomplete.status, 1);
assert.match(incomplete.stderr, /invalid JSON.*finish_reason="length".*Try:.*--max-output/);

const idea = { kind: "idea", title: "Local preview", quote };
const mixed = propose({ proposals: [
  { kind: "test", title: "Invented result", quote: "The test passed." },
  null,
  idea,
  { ...idea, kind: "other" },
] });
assert.equal(mixed.status, 0, mixed.stderr);
assert.match(mixed.stderr, /Discarded 3 invalid proposal/);
const mixedResult = JSON.parse(mixed.stdout);
assert.deepEqual(mixedResult.proposals, [{ ...idea, line: 2, review: "pending" }]);
assert.equal(mixedResult.discarded, 3);
assert.equal(mixedResult.truncated, 0);

const many = Array.from({ length: 35 }, (_, index) => ({ ...idea, title: "Candidate " + (index + 1) }));
const bounded = propose({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ proposals: many }) } }] });
assert.equal(bounded.status, 0, bounded.stderr);
assert.match(bounded.stderr, /first 32 candidates and omitted 3 extra/);
const boundedResult = JSON.parse(bounded.stdout);
assert.deepEqual(boundedResult.proposals.map(({ title }) => title), many.slice(0, 32).map(({ title }) => title));
assert.equal(boundedResult.truncated, 3);
assert.equal(boundedResult.discarded, 0);

assert.match(run(["memory", "propose", "--help"]), /--max-output <tokens>/);
const invalidLimit = propose({ proposals: [idea] }, "--max-output");
assert.equal(invalidLimit.status, 1);
assert.match(invalidLimit.stderr, /--max-output must be a positive integer.*Try:/);

rmSync(temp, { recursive: true, force: true });
console.log("PATHOS CLI ok");
