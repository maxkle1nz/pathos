import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-cli-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: join(base, "memory"),
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  };
  delete env.CLAUDE_SESSION_ID;
  delete env.CODEX_THREAD_ID;
  const raw = (command, options = {}) => spawnSync(node, ["--disable-warning=ExperimentalWarning", cli, ...command], {
    env, cwd, encoding: "utf8", ...options,
  });
  return { base, cwd, env, raw };
}

test("subcommand --help and -h print that subcommand's usage and an example", (t) => {
  const { raw } = sandbox(t);
  for (const [command, needle] of [
    [["memory", "decide", "--help"], "pathos memory decide '<texto>'"],
    [["memory", "checkpoint", "-h"], "pathos memory checkpoint --file"],
    [["memory", "rotate", "watch", "--help"], "pathos memory rotate watch --client"],
    [["usage", "sample", "--help"], "pathos usage sample <milestone>"],
    [["memory", "headlight", "--help"], "pathos memory headlight --transcript"],
    [["agent", "tail", "--help"], "pathos agent tail <id>"],
  ]) {
    const result = raw(command);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Usage:\n/);
    assert.ok(result.stdout.includes(needle), command.join(" ") + "\n" + result.stdout);
    assert.match(result.stdout, /\nExample:\n {2}pathos /);
    assert.ok(!result.stdout.includes("pathos handoff --write"), "root help leaked");
  }
  const group = raw(["memory", "--help"]);
  assert.equal(group.status, 0);
  assert.match(group.stdout, /pathos memory init <project>/);
});
