import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { worktreeFamily } from "../bin/janitor-worktree.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const head = "ref: refs/heads/demo\n";
const manifest = JSON.stringify({ version: 1, blocks: [
  { target: "guide.md", id: "usage", source: "usage.txt", kind: "copy" },
] });
const guide = text => "Manual\n<!-- janitor:usage -->\n" + text + "\n<!-- /janitor:usage -->\n";
const read = root => readFileSync(join(root, "guide.md"), "utf8");
const write = (root, file, value) => writeFileSync(join(root, file), value);

// Minimal Git metadata fixture. No Git process, network, user home or real repository.
function fixture() {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "janitor-linked-"));
  const main = join(home, "main"), common = join(main, ".git");
  for (const sub of ["objects", "refs", "worktrees"]) mkdirSync(join(common, sub), { recursive: true });
  write(common, "HEAD", head);
  write(common, "config", "[core]\n bare = false\n");
  function checkout(name) {
    const root = join(home, name);
    mkdirSync(join(root, ".pathos"), { recursive: true });
    write(root, ".pathos/janitor.json", manifest);
    write(root, "usage.txt", "first\n");
    write(root, "guide.md", guide("first"));
    if (root !== main) {
      const admin = join(common, "worktrees", name);
      mkdirSync(admin);
      write(root, ".git", "gitdir: " + admin + "\n");
      write(admin, "commondir", "../..\n");
      write(admin, "gitdir", join(root, ".git") + "\n");
      write(admin, "HEAD", head);
    }
    return root;
  }
  checkout("main");
  const child = checkout("child");
  const env = { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    PATH: process.env.PATH, PATHOS_JANITOR_HOME: join(home, "state"), PATHOS_MEMORY_HOME: join(home, "memory"),
    PATHOS_N1ND_ORIGIN: "lab", PATHOS_USAGE_LINE: "0", PATHOS_HEADLIGHT_SWEEP: "0" };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  function run(cwd, command, expected = 0) {
    const out = spawnSync(process.execPath, [cli, "janitor", command, "--json"], {
      cwd, env, input: "", timeout: 15000, encoding: "utf8", windowsHide: true,
    });
    assert.equal(out.status, expected, out.stderr || out.stdout);
    return JSON.parse(out.stdout);
  }
  return { home, main, child, checkout, run, env };
}

test("inherit explicit Git grant, write only locally, preserve manual edits and restore local backup", () => {
  const { main, child, run } = fixture();
  run(main, "enable");
  assert.equal(run(child, "status").inheritedFrom, main);
  write(child, "usage.txt", "next\n");
  assert.deepEqual(run(child, "auto").changed, ["guide.md"]);
  assert.equal(read(child), guide("next"));
  assert.equal(read(main), guide("first"));
  assert.deepEqual(run(child, "auto").changed, []);
  write(child, "guide.md", guide("manual"));
  assert.match(run(child, "auto", 2).error, /Manual change/);
  assert.equal(read(child), guide("manual"));
  write(child, "guide.md", guide("next"));
  run(child, "restore");
  assert.equal(read(child), guide("first"));
  assert.equal(run(child, "status").enabled, false);
  assert.equal(run(main, "status").enabled, true);
});

test("sibling authorization is pinned, revocable and never transitive", () => {
  const { main, child, checkout, run } = fixture();
  const sibling = checkout("sibling");
  run(sibling, "enable");
  assert.equal(run(main, "status").enabled, false);
  run(child, "auto");
  assert.equal(run(child, "status").inheritedFrom, sibling);
  write(sibling, ".pathos/janitor.json", manifest + "\n");
  assert.equal(run(child, "status").enabled, false);
  write(sibling, ".pathos/janitor.json", manifest);
  run(sibling, "disable");
  write(child, "usage.txt", "revoked\n");
  assert.equal(run(child, "auto").enabled, false);
  assert.equal(run(checkout("other"), "status").enabled, false);
  assert.equal(read(child), guide("first"));
  run(main, "enable");
  assert.equal(run(child, "status").enabled, false);
});

test("opt-out before first use, different manifest and copied gitdir cannot write", () => {
  const { main, child, checkout, run } = fixture();
  run(main, "enable");
  run(child, "disable");
  assert.equal(run(child, "auto").enabled, false);
  const other = checkout("other");
  write(other, ".pathos/janitor.json", manifest + " ");
  assert.equal(run(other, "auto").enabled, false);
  write(other, ".pathos/janitor.json", manifest);
  write(other, ".git", readFileSync(join(child, ".git")));
  assert.equal(worktreeFamily(other), null);
  assert.equal(run(other, "status").enabled, false);
});

test("formal delivery from a separate coordinator uses the inherited workspace and records one receipt", () => {
  const { main, child, run, home, env } = fixture();
  run(main, "enable");
  const mission = (...args) => {
    const result = spawnSync(process.execPath, [cli, "mission", ...args, "--json"], {
      cwd: home, env, input: "", timeout: 15000, windowsHide: true, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  mission("start", "--id", "linked", "--workspace", join(child, ".pathos"),
    "--agent", "codex:" + join(home, "log.txt"), "--report", join(home, "result.md"));
  write(child, "usage.txt", "delivered\n");
  write(home, "result.md", "complete\n");
  assert.equal(mission("done", "linked").mission.finalState, "DONE");
  const status = run(child, "status");
  assert.equal(status.inheritedFrom, main);
  assert.equal(status.hooks.length, 1);
  assert.equal(status.hooks[0].event, "MissionDone");
  assert.equal(status.hooks[0].changed, 1);
  const receipts = join(env.PATHOS_JANITOR_HOME, "deliveries");
  const list = readdirSync(receipts).flatMap(f => readFileSync(join(receipts, f), "utf8").trim().split("\n").map(JSON.parse));
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "updated");
  assert.equal(list[0].inherited, true);
  assert.equal(list[0].lab, true);
  assert.equal(read(child), guide("delivered"));
  assert.equal(read(main), guide("first"));
});

test("N1ND direct successes run once with or without an automatic report mission", () => {
  for (const formal of [false, true]) {
    const { main, child, run, home, env } = fixture();
    run(main, "enable");
    write(child, "usage.txt", "from pool\n");
    // A local read must never fall through to a live model during this test.
    env.PATHOS_POOL_CLAUDE_BIN = join(home, "no-model");
    const out = spawnSync(process.execPath, [cli, "pool", "run", "claude", "--leitura",
      ...(formal ? ["--report", join(home, "result.json")] : []),
      "--", "-p", "--model", "test-model", "Conte as linhas de usage.txt"], {
      cwd: child, env, input: "", timeout: 15000, windowsHide: true, encoding: "utf8"
    });
    assert.equal(out.status, 0, out.stderr || out.stdout);
    assert.equal(read(child), guide("from pool"));
    const receipts = join(env.PATHOS_JANITOR_HOME, "deliveries");
    const rows = readdirSync(receipts).flatMap(f => readFileSync(join(receipts, f), "utf8").trim().split("\n").map(JSON.parse));
    assert.deepEqual(rows.map(r => [r.event, r.changed]), [[formal ? "MissionDone" : "PoolDone", 1]]);
  }
});

test("a new worktree can start with newer already-generated docs but refuses a dirty edit", () => {
  const { main, child, checkout, run } = fixture();
  run(main, "enable");
  write(child, "usage.txt", "newer\n");
  write(child, "guide.md", guide("newer"));
  assert.deepEqual(run(child, "auto").changed, []);
  write(child, "usage.txt", "next\n");
  assert.deepEqual(run(child, "auto").changed, ["guide.md"]);
  const dirty = checkout("dirty");
  write(dirty, "guide.md", guide("manual"));
  assert.match(run(dirty, "auto", 2).error, /Manual change/);
  assert.equal(read(dirty), guide("manual"));
});
