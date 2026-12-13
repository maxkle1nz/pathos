import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPool } from "../bin/pool.mjs";
import { dispatchJobs, jobsFile, n1ndNotice } from "../bin/n1nd.mjs";

const cli = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
const install = fileURLToPath(new URL("../../bin/install.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const job = (value = "Alpha", id = "one") => ({ id, request: "export const name", fields: { name: value } });
const file = "task list.jobs.json";
const marker = "@jobs:" + file;
const output = "export const Alpha;";

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pathos n1nd ")));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, "codex"),
    CLAUDE_CONFIG_DIR: join(home, "claude"), PATHOS_MEMORY_HOME: join(home, "memory"),
    PATHOS_HEADLIGHT_SWEEP: "0", PATHOS_USAGE_LINE: "0", PATHOS_AGY_SCRIPT: join(home, "fake.py") };
  writeFileSync(env.PATHOS_AGY_SCRIPT, "import json,sys\nprint(json.dumps(dict(argv=sys.argv[1:])))\n");
  return function workspace(name = "work") {
    const cwd = join(home, name);
    mkdirSync(cwd);
    function run(script, args, input = "") {
      return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", script, ...args],
        { env, cwd, input, windowsHide: true, encoding: "utf8", timeout: 20000 });
    }
    function json(script, args, input) {
      const r = run(script, args, input);
      assert.equal(r.status, 0, String(r.error || r.stderr || r.stdout));
      return JSON.parse(r.stdout);
    }
    const ok = (...args) => json(cli, args);
    const write = (path, data) => writeFileSync(join(cwd, path), JSON.stringify(data));
    const batch = (...jobs) => write(file, { schema: "pathos-jobs-v1", jobs });
    const route = () => ok("agent", "route", file);
    const proof = (answers, hash = route().batch) => write("proof.json", { batch: hash, answers });
    const learn = (answers = { one: output }) => {
      proof(answers);
      return ok("n1nd", "accept", file, "proof.json");
    };
    batch(job());
    return { cwd, env, run, json, ok, batch, route, proof, learn };
  };
}

test("cold, accepted, hot and retired through separate CLI invocations", () => {
  const w = fixture()();
  const before = w.route();
  assert.equal(before.pending[0].reason, "unseen");
  assert.equal(n1ndNotice(w.cwd, w.env), "");
  const result = w.learn().learned.one;
  assert.ok(result.created);
  assert.equal(w.learn().learned.one.created, false);
  w.batch(job("Beta"));
  const hot = w.route();
  assert.notEqual(hot.batch, before.batch);
  assert.equal(hot.prompt, null);
  assert.equal(hot.local[0].text, "export const Beta;");
  assert.match(n1ndNotice(w.cwd, w.env), /agent route/);
  const context = w.json(hook, ["codex"], JSON.stringify({ hook_event_name: "SessionStart", cwd: w.cwd }));
  assert.match(JSON.stringify(context), /N1ND/);
  assert.equal(w.ok("n1nd", "retire", result.operation).revoked, result.operation);
  assert.equal(w.route().pending[0].reason, "unseen");
});

test("accepted operations are shared only by workspaces attached to the same PATHOS project", () => {
  const workspace = fixture();
  const a = workspace("editor"), b = workspace("review"), c = workspace("other");
  a.ok("memory", "init", "shared");
  b.ok("memory", "init", "shared", "--attach");
  c.ok("memory", "init", "isolated");
  a.learn();
  b.batch(job("Bravo"));
  assert.equal(b.route().local[0].text, "export const Bravo;");
  assert.equal(c.route().local.length, 0);
  assert.equal(workspace("outside").route().local.length, 0);
});

test("conflicts and case guards fall back, duplicate IDs and stale acceptance fail closed", () => {
  const w = fixture()();
  w.proof({ one: output });
  w.batch(job("alpha"));
  assert.notEqual(w.run(cli, ["n1nd", "accept", file, "proof.json"]).status, 0);
  assert.equal(w.route().local.length, 0);
  assert.deepEqual(w.learn({ one: "alpha" }).skipped, ["one"]);
  w.learn({ one: "export const alpha;" });
  w.batch(job("Gamma"));
  assert.equal(w.route().pending[0].reason, "guard");
  w.batch(job("alpha"));
  const conflict = w.learn({ one: "export const alpha!" }).learned.one;
  assert.ok(conflict.conflict);
  assert.equal(w.route().pending[0].reason, "conflict");
  w.ok("n1nd", "retire", conflict.operation);
  assert.equal(w.route().local[0].text, "export const alpha;");
  w.batch(job(), job());
  assert.notEqual(w.run(cli, ["agent", "route", file]).status, 0);
  writeFileSync(join(w.cwd, file), '{"schema":"pathos-jobs-v1","jobs":[],"jobs":[]}');
  assert.notEqual(w.run(cli, ["agent", "route", file]).status, 0);
});

test("a hot plan needs no provider and dispatch bypasses both pool clients and agy", () => {
  const w = fixture()();
  w.learn();
  const plan = w.ok("mission", "plan", file, "--json");
  assert.deepEqual(plan.routing, { local: 1, pending: 0 });
  assert.deepEqual(plan.options, []);
  for (const args of [
    ["agent", "new", "--yes", "--here", "--model", "offline"],
    ["pool", "run", "codex", "--", "exec", "-m", "offline"],
    ["pool", "run", "claude", "--", "-p", "--model", "offline"],
  ]) {
    const receipt = w.ok(...args, marker);
    assert.equal(receipt.local[0].text, output);
    assert.deepEqual(receipt.pending, []);
  }
});

test("mixed dispatch forwards only pending data and preserves the platform gate", async () => {
  const w = fixture()();
  w.learn();
  w.batch(job("PrivateValue"), { ...job("Unknown", "two"), request: "let name" });
  const r = w.route();
  assert.equal(r.pending.length, 1);
  assert.doesNotMatch(r.prompt, /PrivateValue/);
  const capture = { log: "", write(text) { this.log += text; } };
  assert.equal(dispatchJobs(file, w.cwd, w.env, capture, capture), r.prompt);
  assert.doesNotMatch(capture.log, /PrivateValue/);
  assert.match(capture.log, /"pending":\["two"\]/);
  const mixed = w.ok("agent", "new", "--yes", "--here", "--model", "offline", "--json", marker);
  assert.equal(mixed.argv.at(-1), r.prompt);
  await assert.rejects(runPool("codex", ["exec", "-m", "offline", marker],
    { cwd: w.cwd, env: w.env, platform: "win32", stderr: capture }), /Windows/);
});

test("never drop extra instructions or required reports", () => {
  const w = fixture()();
  w.learn();
  assert.equal(jobsFile("a plain prompt"), null);
  for (const args of [
    ["agent", "new", "--yes", "--here", "--model", "offline", "extra", marker],
    ["agent", "new", "--yes", "--here", "--model", "offline", marker, "extra"],
    ["agent", "new", "--yes", "--here", "--model", "offline", "--mission", "other", marker],
    ["pool", "run", "codex", "--", "exec", "-m", "offline", "-o", "file", marker],
    ["pool", "run", "codex", "--", "exec", "extra", marker],
    ["pool", "run", "codex", "--", "exec", "-m", "offline", "@jobs:wrong"],
  ]) assert.notEqual(w.run(cli, args).status, 0, args.join(" "));
});

test("both offline installers ship the Python engine and the installed CLI can plan and apply", () => {
  for (const client of ["codex", "claude"]) {
    const w = fixture()();
    const config = w.json(install, [client, "--json", "--apply"]);
    const pathos = join(config.target, "bin", "pathos.mjs");
    assert.equal(w.json(pathos, ["agent", "route", file]).pending[0].id, "one");
    writeFileSync(join(w.cwd, "src.txt"), "old\n");
    const plan = w.json(pathos, ["n1nd", "--root", ".", "plan"], JSON.stringify({ out: "new.txt", use: [["src.txt"], "new\n"] }));
    const receipt = w.json(pathos, ["n1nd", "--root", ".", "--write", "apply"], JSON.stringify({ preview: plan.preview, key: "abc" }));
    assert.ok(receipt.receipt);
    assert.equal(readFileSync(join(w.cwd, "new.txt"), "utf8"), "old\nnew\n");
  }
});

test("stitch uses accepted project operations, refuses a revoked preview and never invents a fill", () => {
  const workspace = fixture();
  const teacher = workspace("teacher"), builder = workspace("builder");
  teacher.ok("memory", "init", "example");
  builder.ok("memory", "init", "example", "--attach");
  const token = teacher.learn().learned.one.operation;
  const { id, ...input } = job("Delta");
  writeFileSync(join(builder.cwd, "value.json"), JSON.stringify(input));
  writeFileSync(join(builder.cwd, "source.md"), "## Intro\nStart\n");
  const args = ["n1nd", "--root", ".", "stitch"];
  const spec = JSON.stringify({ out: "first.md", use: [["source.md", "Intro"], { slot: "line" }, "\n"],
    auto: { line: "value.json" } });
  const preview = builder.json(cli, args, spec);
  assert.equal(preview.automatic.line, token);
  assert.equal(preview.new, "Start\nexport const Delta;\n");
  const apply = ["n1nd", "--root", ".", "--write", "apply"];
  const receipt = builder.json(cli, apply, JSON.stringify({ preview: preview.preview, key: "first" }));
  assert.equal(readFileSync(join(builder.cwd, "first.md"), "utf8"), preview.new);
  const again = JSON.stringify({ out: "second.md", again: receipt.receipt, auto: { line: "value.json" } });
  const second = builder.json(cli, args, again);
  assert.equal(second.new, preview.new);
  teacher.ok("n1nd", "retire", token);
  const refused = builder.run(cli, apply, JSON.stringify({ preview: second.preview, key: "second" }));
  assert.notEqual(refused.status, 0);
  assert.equal(builder.json(cli, args, spec).status, "review");
  assert.throws(() => readFileSync(join(builder.cwd, "second.md")), { code: "ENOENT" });
});
