// Every test only classifies text; the file system is touched only inside temp folders created here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addProtectedPath, classifyCommand, GUARD_PROMPT_BLOCK, loadProtectedPaths, removeProtectedPath } from "../bin/guard.mjs";
import { injectGuardBlock } from "../bin/pool.mjs";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const PROTECTED = [".toolchain", "tc-*", "backups"];

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-guard-"));
  const worktree = join(base, "wt");
  const outside = join(base, "shared-toolchain");
  mkdirSync(join(worktree, "build"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "keep.txt"), "must survive\n");
  t.after(() => {
    // Remove links first, without following, so cleanup can never reach through them.
    for (const link of [join(worktree, "link"), join(worktree, "build", "inner-link")]) {
      if (process.platform === "win32") spawnSync("cmd", ["/d", "/c", "rmdir", link], { windowsHide: true });
      else rmSync(link, { force: true });
    }
    rmSync(base, { recursive: true, force: true });
  });
  return { base, worktree, outside };
}

function makeJunction(target, link) {
  if (process.platform === "win32") {
    const r = spawnSync("cmd", ["/d", "/c", "mklink", "/J", link, target], { encoding: "utf8", windowsHide: true });
    return r.status === 0;
  }
  try { symlinkSync(target, link, "dir"); return true; } catch { return false; }
}

const opts = (sb, extra = {}) => ({ cwd: sb.worktree, worktreeRoot: sb.worktree, protectedPaths: PROTECTED, ...extra });

test("rm -rf through a junction inside the worktree warns, and nothing is deleted", (t) => {
  const sb = sandbox(t);
  const link = join(sb.worktree, "link");
  if (!makeJunction(sb.outside, link)) return t.skip("cannot create junction/symlink here");
  const r = classifyCommand(`rm -rf "${join(link, "sub")}"`, opts(sb));
  assert.equal(r.verdict, "warn");
  assert.equal(r.rule, "link");
  assert.ok(r.findings.some((f) => f.rule === "outside-worktree"), JSON.stringify(r.findings));
  assert.match(r.advice, /sem seguir/);
  assert.ok(existsSync(join(sb.outside, "keep.txt")));
});

test("deleting a folder that contains a junction warns (the ci_local rmtree case)", (t) => {
  const sb = sandbox(t);
  if (!makeJunction(sb.outside, join(sb.worktree, "build", "inner-link"))) return t.skip("cannot create junction/symlink here");
  const r = classifyCommand(`python -c "import shutil; shutil.rmtree(r'${join(sb.worktree, "build")}')"`, { ...opts(sb), platform: process.platform });
  assert.equal(r.verdict, "warn");
  assert.equal(r.rule, "contains-link");
  const ps = classifyCommand(`Remove-Item -Recurse -Force build`, opts(sb));
  assert.equal(ps.rule, "contains-link");
});

test("rm -rf inside the worktree without links is ok", (t) => {
  const sb = sandbox(t);
  for (const cmd of ["rm -rf build", "rm -rf ./build/x", "Remove-Item -Recurse build", "rmdir /s /q build", "rm build/a.txt"]) {
    assert.equal(classifyCommand(cmd, opts(sb)).verdict, "ok", cmd);
  }
});

test("recursive delete outside the worktree warns", (t) => {
  const sb = sandbox(t);
  const r = classifyCommand(`rm -rf ../shared-toolchain`, opts(sb));
  assert.equal(r.verdict, "warn");
  assert.equal(r.rule, "outside-worktree");
  assert.equal(classifyCommand(`cmd /c rmdir /s /q "${sb.outside}"`, opts(sb)).rule, "outside-worktree");
  assert.equal(classifyCommand(`git worktree remove --force "${sb.outside}"`, opts(sb)).rule, "outside-worktree");
});

test("protected names and user paths warn even inside the worktree", (t) => {
  const sb = sandbox(t);
  assert.equal(classifyCommand("rm -rf .toolchain/bin", opts(sb)).rule, "protected");
  assert.equal(classifyCommand("rm -rf tc-llvm", opts(sb)).rule, "protected");
  const custom = { ...opts(sb), protectedPaths: [join(sb.worktree, "build")] };
  assert.equal(classifyCommand("rm -rf build/cache", custom).rule, "protected");
  const home = classifyCommand(`rm -rf "${sb.base}"`, { ...opts(sb), protectedPaths: [{ pattern: join(sb.base, "home"), kind: "root" }] });
  assert.ok(home.findings.some((f) => f.rule === "protected"));
});

test("always-warn rules: git clean -x, taskkill by name, pkill -f, killall", () => {
  const o = { cwd: tmpdir(), protectedPaths: [] };
  for (const cmd of ["git clean -fdx", "git clean -xdf", "git clean -f -d -x"]) assert.equal(classifyCommand(cmd, o).rule, "git-clean-x", cmd);
  assert.equal(classifyCommand("git clean -fdn", o).verdict, "ok");
  assert.equal(classifyCommand("git clean -fd", o).verdict, "ok");
  for (const cmd of ["taskkill /F /IM node.exe", 'taskkill /FI "IMAGENAME eq python*"', "pkill -f vite", "killall node", "Stop-Process -Name node"]) {
    assert.equal(classifyCommand(cmd, o).rule, "kill-broad", cmd);
  }
  assert.equal(classifyCommand("taskkill /PID 1234 /T /F", o).verdict, "ok");
  assert.equal(classifyCommand("kill 1234", o).verdict, "ok");
  assert.match(classifyCommand("killall node", o).advice, /PID/);
});

test("wrapped and chained commands are inspected", (t) => {
  const sb = sandbox(t);
  assert.equal(classifyCommand('echo hi && bash -c "pkill -f server"', opts(sb)).rule, "kill-broad");
  assert.equal(classifyCommand('pwsh -Command "Remove-Item -Recurse -Path ../shared-toolchain"', opts(sb)).rule, "outside-worktree");
  assert.equal(classifyCommand("rm -rf $TARGET", opts(sb)).rule, "unresolved");
});

test("pathos guard paths add/list/remove keeps a JSON under the PATHOS home", (t) => {
  const base = mkdtempSync(join(tmpdir(), "pathos-guard-home-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const env = { ...process.env, PATHOS_MEMORY_HOME: base };
  delete env.PATHOS_GUARD_PATHS;
  const added = addProtectedPath("my-cache-*", env);
  assert.ok(added.file.startsWith(base));
  assert.deepEqual(JSON.parse(readFileSync(added.file, "utf8")).paths, ["my-cache-*"]);
  assert.ok(loadProtectedPaths(env).some((e) => e.pattern === "my-cache-*" && e.kind === "name"));
  removeProtectedPath("my-cache-*", env);
  assert.equal(loadProtectedPaths(env).some((e) => e.pattern === "my-cache-*"), false);

  const cli = spawnSync(process.execPath, [CLI, "guard", "check", "taskkill /IM node.exe", "--json"], { encoding: "utf8", env, windowsHide: true });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).rule, "kill-broad");
  const list = spawnSync(process.execPath, [CLI, "guard", "paths", "list"], { encoding: "utf8", env, windowsHide: true });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /\.toolchain/);
});

test("pool run prompt carries the delete/kill block for claude and codex", () => {
  const claude = injectGuardBlock("claude", ["--strict-mcp-config", "-p", "faça X", "--model", "opus"]);
  assert.ok(claude.injected);
  assert.ok(claude.args[2].startsWith("faça X") && claude.args[2].includes(GUARD_PROMPT_BLOCK));
  assert.equal(claude.args[4], "opus");
  const codex = injectGuardBlock("codex", ["exec", "-m", "gpt", "-s", "workspace-write", "-C", "wt", "faça Y"]);
  assert.ok(codex.args.at(-1).includes("O que o agente pode apagar ou matar"));
  assert.equal(injectGuardBlock("codex", codex.args).args.at(-1), codex.args.at(-1), "idempotent");
  assert.equal(injectGuardBlock("codex", ["exec", "-"]).injected, false);
  assert.match(GUARD_PROMPT_BLOCK, /taskkill \/PID/);
});
