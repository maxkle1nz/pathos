import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const hook = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-tell-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ...process.env, PATHOS_MEMORY_HOME: join(base, "memory"), LOCALAPPDATA: join(base, "appdata") };
  const dirs = { alfa: join(base, "alfa"), beta: join(base, "beta") };
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  const run = (script, args, cwd, input) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", script, ...args], {
    cwd, env, input, encoding: "utf8",
  });
  for (const [slug, dir] of Object.entries(dirs)) assert.equal(run(cli, ["memory", "init", slug], dir).status, 0);
  return { dirs, run: (cwd, ...args) => run(cli, args, cwd), hook: (cwd) => run(hook, ["claude"], cwd,
    JSON.stringify({ hook_event_name: "SessionStart", cwd, source: "startup" })) };
}

test("a tell reaches the other project's SessionStart and closes with done", (t) => {
  const box = sandbox(t);
  const sent = box.run(box.dirs.alfa, "tell", "beta", "o cliente vigente e o 0.16", "--from", "delegador-alfa");
  assert.equal(sent.status, 0, sent.stderr);
  assert.equal(JSON.parse(sent.stdout).id, "tell-1");

  const listed = box.run(box.dirs.beta, "tell", "list");
  assert.match(listed.stdout, /\[tell-1\] beta ← delegador-alfa: o cliente vigente e o 0\.16/);
  assert.equal(box.run(box.dirs.alfa, "tell", "list").stdout.trim(), "", "the sender's own project is untouched");

  const started = JSON.parse(box.hook(box.dirs.beta).stdout).hookSpecificOutput.additionalContext;
  assert.match(started, /Recados de outros delegadores \(1 abertos/);
  assert.match(started, /\[tell-1\] de delegador-alfa/);
  assert.doesNotMatch(box.hook(box.dirs.alfa).stdout, /Recados/);

  assert.equal(box.run(box.dirs.beta, "tell", "done", "tell-1").status, 0);
  assert.equal(box.run(box.dirs.beta, "tell", "list").stdout.trim(), "");
  assert.doesNotMatch(box.hook(box.dirs.beta).stdout, /Recados/);
  assert.notEqual(box.run(box.dirs.beta, "tell", "done", "tell-1").status, 0, "closing twice fails");
});

test("tell rejects unknown projects, empty text and secrets", (t) => {
  const box = sandbox(t);
  assert.match(box.run(box.dirs.alfa, "tell", "nada", "oi").stderr, /Unknown project: nada/);
  assert.notEqual(box.run(box.dirs.alfa, "tell", "beta").status, 0);
  assert.match(box.run(box.dirs.alfa, "tell", "beta", "password=hunter2hunter2").stderr, /sensitive/);
  assert.equal(box.run(box.dirs.beta, "tell", "list").stdout.trim(), "");
});
