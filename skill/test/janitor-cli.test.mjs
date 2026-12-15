import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const cli = new URL("../bin/janitor.mjs", import.meta.url).href;
const doc = value => "Intro\r\n<!-- janitor:demo -->\r\n" + value + "\r\n<!-- /janitor:demo -->\r\nFinal.";

function fixture() {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "pathos-janitor-cli-"));
  const root = join(base, "project");
  const home = join(base, "private");
  const config = join(root, ".pathos", "janitor.json");
  const block = { id: "demo", kind: "copy", source: "docs/example.md", target: "README.md" };
  mkdirSync(join(root, ".pathos"), { recursive: true });
  mkdirSync(join(root, "docs"));
  const manifest = blocks => writeFileSync(config, JSON.stringify({ version: 1, blocks }));
  const read = (target = "README.md") => readFileSync(join(root, target), "utf8");
  const write = (file, bytes) => writeFileSync(join(root, file), bytes);
  const change = value => write(block.source, value + "\n");
  const run = (action, expected = 0, cwd = root) => {
    const hook = action === "hook";
    const script = hook ? "console.log(JSON.stringify(await m.autoJanitor(process.cwd())))"
      : "process.exitCode = await m.handleJanitor(process.argv.slice(1))";
    const child = spawnSync(process.execPath, ["--input-type=module", "-e",
      "import * as m from " + JSON.stringify(cli) + "; " + script, "--", action, "--json"], {
      cwd, windowsHide: true, env: { ...process.env, PATHOS_JANITOR_HOME: home }, timeout: 10000, encoding: "utf8",
    });
    assert.equal(child.status, expected, child.stdout + child.stderr);
    return JSON.parse(child.stdout);
  };
  manifest([block]);
  write("README.md", doc("old"));
  change("novo conteúdo");
  return { base, root, home, block, change, write, read, run, manifest };
}

test("prose and blocks share a backup and manual conflicts stop automatic updates", () => {
  const { manifest, block, write, read, run, change } = fixture();
  manifest([block, { ...block, id: "release", source: "package.json", kind: "inline-version", prefix: "Release: " },
    { ...block, id: "policy", source: "policy.txt", kind: "sentence", prefix: "Policy: " }]);
  write("README.md", "Release: 1.0.0 here.\r\nPolicy: old\r\n" + read());
  write("package.json", JSON.stringify({ version: "2.0.0" }));
  write("policy.txt", "Keep notes.");
  run("enable");
  const base = read();
  assert.equal(base, "Release: 2.0.0 here.\r\nPolicy: Keep notes.\r\n" + doc("novo conteúdo"));
  write("README.md", base.replace("here.", "in use."));
  change("changed");
  write("policy.txt", "Keep backups.");
  assert.deepEqual(run("hook").changed, ["README.md"]);
  assert.equal(read(), "Release: 2.0.0 in use.\r\nPolicy: Keep backups.\r\n" + doc("changed"));
  assert.deepEqual(run("auto").changed, []);
  run("restore");
  assert.equal(read(), base.replace("here.", "in use."));
  run("enable");
  write("README.md", read().replace("Keep backups.", "Manual."));
  change("blocked");
  assert.match(run("hook").error, /Manual change/);
  assert.equal(read(), "Release: 2.0.0 in use.\r\nPolicy: Manual.\r\n" + doc("changed"));
});

test("an extension-filtered count follows additions, rejects manual changes and restores", () => {
  const { manifest, block, write, read, run } = fixture();
  manifest([{ ...block, kind: "inline-count", source: "docs", extension: ".svg", prefix: "Banner count: " }]);
  write("README.md", "Banner count: 13 files.\n");
  write("docs/one.svg", "");
  run("enable");
  assert.equal(read(), "Banner count: 1 files.\n");
  write("docs/two.svg", "");
  assert.deepEqual(run("hook").changed, ["README.md"]);
  assert.equal(read(), "Banner count: 2 files.\n");
  assert.deepEqual(run("auto").changed, []);
  run("restore");
  assert.equal(read(), "Banner count: 1 files.\n");
  run("enable");
  write("README.md", "Banner count: 15 files.\n");
  assert.match(run("hook").error, /Manual change/);
  assert.equal(read(), "Banner count: 15 files.\n");
});

test("check is read-only and an unapproved manifest cannot write through a hook", () => {
  const { read, home, run } = fixture();
  assert.deepEqual(run("check", 1).changed, ["README.md"]);
  assert.equal(run("auto").enabled, false);
  assert.equal(run("hook").enabled, false);
  assert.match(run("apply", 2).error, /enable/);
  assert.equal(read(), doc("old"));
  assert.equal(existsSync(home), false);
});

test("approve once, refresh from subfolders, preserve CRLF and text outside the markers, then restore", () => {
  const { root, change, read, write, run } = fixture();
  const first = run("enable");
  assert.ok(first.backup);
  assert.equal(read(), doc("novo conteúdo"));
  assert.deepEqual(run("check").changed, []);
  write("README.md", "manual\r\n" + read());
  change("novo");
  assert.deepEqual(run("hook", 0, join(root, "docs")).changed, ["README.md"]);
  assert.equal(read(), "manual\r\n" + doc("novo"));
  const { backup } = run("status");
  assert.notEqual(backup, first.backup);
  assert.equal(run("hook").enabled, true);
  assert.deepEqual(run("apply").changed, []);
  assert.equal(run("restore").restored, backup);
  assert.equal(read(), "manual\r\n" + doc("novo conteúdo"));
  assert.equal(run("hook").enabled, false);
});

test("a manual edit within a block stops the whole batch", () => {
  const { change, read, block, write, run, manifest } = fixture();
  manifest([block, { ...block, target: "manual.md" }]);
  write("manual.md", doc("old"));
  run("enable");
  write("manual.md", doc("manual"));
  change("new");
  assert.match(run("hook").error, /Manual change/);
  assert.match(run("apply", 2).error, /Manual change/);
  assert.equal(read(), doc("novo conteúdo"));
  assert.equal(read("manual.md"), doc("manual"));
  assert.match(run("restore", 2).error, /conflict/);
  assert.equal(read(), doc("novo conteúdo"));
});

test("even a no-change enable records the protected block", () => {
  const { write, run } = fixture();
  write("README.md", doc("novo conteúdo"));
  assert.deepEqual(run("enable").changed, []);
  write("README.md", doc("manual"));
  assert.match(run("hook").error, /Manual change/);
  run("disable");
  assert.equal(run("hook").enabled, false);
});

test("a changed manifest or another root needs separate approval", () => {
  const { base, run, read, write, block, manifest } = fixture();
  run("enable");
  assert.equal(run("hook", 0, base).enabled, false);
  manifest([{ ...block, source: "new.md" }]);
  write("new.md", "new\n");
  assert.equal(run("status").enabled, false);
  assert.match(run("hook").error, /Manifest changed/);
  assert.match(run("restore", 2).error, /Manifest changed/);
  assert.equal(read(), doc("novo conteúdo"));
  run("enable");
  assert.equal(read(), doc("new"));
});

test("nested repositories and independent manifests stop auto from climbing to a parent", () => {
  const { root, write, read, run, change } = fixture();
  run("enable");
  change("edited");
  write("docs/.git", "gitdir: elsewhere");
  assert.equal(run("hook", 0, join(root, "docs")).enabled, false);
  mkdirSync(join(root, "nested", ".pathos"), { recursive: true });
  write("nested/.pathos/janitor.json", "{}");
  assert.equal(run("hook", 0, join(root, "nested")).enabled, false);
  assert.equal(read(), doc("novo conteúdo"));
});

test("examples in Markdown fences cannot shadow protected content", () => {
  const { write, read, run, change } = fixture();
  const example = "~~~md\r\n" + doc("example") + "\r\n~~~\r\n";
  write("README.md", example + doc("old"));
  run("enable");
  write("README.md", example + doc("manual"));
  change("edited");
  assert.match(run("hook").error, /Manual change/);
  assert.equal(read(), example + doc("manual"));
});

test("a link cannot redirect an authorized update or restore outside its root", () => {
  const { root, base, block, run, write, manifest, change } = fixture();
  const outside = join(base, "unmanaged");
  const nested = join(root, "target");
  mkdirSync(outside);
  mkdirSync(nested);
  write("target/doc.md", doc("old"));
  manifest([{ ...block, target: "target/doc.md" }]);
  run("enable");
  change("edited");
  writeFileSync(join(outside, "doc.md"), doc("novo conteúdo"));
  renameSync(nested, join(base, "prior"));
  symlinkSync(outside, nested, process.platform === "win32" ? "junction" : "dir");
  assert.ok(run("hook").error);
  assert.ok(run("restore", 2).error);
  assert.equal(readFileSync(join(outside, "doc.md"), "utf8"), doc("novo conteúdo"));
});
