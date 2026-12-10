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

// ---------- 1.1: the five false positives measured in real transcripts, rebuilt synthetically ----------

function repoSandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-guard-cd-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const session = join(base, "game");
  const other = join(base, "mb-sempre");
  for (const d of [join(session, ".git"), join(other, ".git"), join(other, "cap", "out"), join(other, "stage", "client")]) mkdirSync(d, { recursive: true });
  return { base, session, other };
}

test("1.1: cd into another repo before rm -rf resolves targets from there (3 measured FPs)", (t) => {
  const sb = repoSandbox(t);
  const o = { cwd: sb.session, worktreeRoot: sb.session, protectedPaths: PROTECTED };
  const cap = join(sb.other, "cap");
  for (const cd of [`cd "${cap}"`, `Set-Location -Path "${cap}"`, `pushd "${cap}"`]) {
    const r = classifyCommand(`${cd} && make && rm -rf out ../stage/client/demo.qwd`, o);
    assert.equal(r.verdict, "ok", `${cd}: ${JSON.stringify(r.findings)}`);
  }
  // With an explicit mission worktree the cd does not move the worktree: leaving it still warns.
  assert.equal(classifyCommand(`cd "${cap}" && rm -rf out`, { ...o, fixedWorktree: true }).rule, "outside-worktree");
  // cd to a folder that is not a repo keeps the old worktree, so sibling deletes still warn.
  assert.equal(classifyCommand(`cd "${sb.base}" && rm -rf mb-sempre`, o).rule, "outside-worktree");
  // cd does not hide a protected target.
  assert.equal(classifyCommand(`cd "${sb.other}" && rm -rf .toolchain`, o).rule, "protected");
});

test("1.1: Git Bash /d/... paths are translated on Windows", { skip: process.platform !== "win32" }, (t) => {
  const sb = repoSandbox(t);
  const gitBash = (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/");
  const o = { cwd: sb.session, worktreeRoot: sb.session, protectedPaths: PROTECTED };
  assert.equal(classifyCommand(`cd ${gitBash(join(sb.other, "cap"))} && rm -rf out`, o).verdict, "ok");
  const r = classifyCommand(`rm -rf ${gitBash(join(sb.other, "cap"))}`, o);
  assert.equal(r.rule, "outside-worktree");
  assert.match(r.findings[0].reason, /mb-sempre/i);
});

test("1.1: a variable set in the same command that points to temp does not warn (measured FP)", (t) => {
  const sb = repoSandbox(t);
  const scratch = join(sb.base, "scratch");
  mkdirSync(scratch);
  const env = { ...process.env, TEMP: scratch, TMP: scratch, TMPDIR: scratch };
  const o = { cwd: sb.session, worktreeRoot: sb.session, protectedPaths: PROTECTED, env };
  for (const cmd of ["T=$TEMP/pb && mkdir -p $T && rm -rf $T/chk", "T=$(mktemp -d); rm -rf $T/x", 'rm -rf "$TEMP"/mb-lock-*', "rm -rf /tmp/pchk/ez"]) {
    const r = classifyCommand(cmd, o);
    assert.equal(r.verdict, "ok", `${cmd}: ${JSON.stringify(r.findings)}`);
  }
  // The temp root itself and unknown variables still warn.
  assert.equal(classifyCommand("rm -rf $TEMP", o).verdict, "warn");
  assert.equal(classifyCommand("rm -rf $UNKNOWN/x", o).rule, "unresolved");
  // A variable pointing outside the worktree still warns.
  assert.equal(classifyCommand(`B="${sb.base}/other"; rm -rf "$B"`, o).rule, "outside-worktree");
});

test("1.1: pkill -f with a narrow pattern is a note, broad patterns still warn (measured FP)", () => {
  const o = { cwd: tmpdir(), protectedPaths: [] };
  for (const cmd of ['pkill -f "http.server 8791"', 'pkill -f "node scripts/dev.mjs"', 'pkill -f "vite --port 5173"']) {
    const r = classifyCommand(cmd, o);
    assert.equal(r.verdict, "ok", cmd);
    assert.equal(r.findings[0].rule, "kill-narrow");
    assert.equal(r.findings[0].level, "note");
  }
  for (const cmd of ["pkill -f vite", 'pkill -f "python.*"', "pkill -f 8791", "killall node", 'pkill -f "http server"']) {
    assert.equal(classifyCommand(cmd, o).rule, "kill-broad", cmd);
  }
});

test("1.1: heredoc bodies are data, not commands; cd into a non-repo folder still checks the old worktree", (t) => {
  const sb = repoSandbox(t);
  const o = { cwd: sb.session, worktreeRoot: sb.session, protectedPaths: PROTECTED };
  const writing = `cat > build.sh <<'EOF'\nrm -rf "$B"\ntaskkill /IM node.exe\nEOF\necho done`;
  assert.equal(classifyCommand(writing, o).verdict, "ok");
  assert.equal(classifyCommand(`cat > a.txt <<EOF\nx\nEOF\nrm -rf ../mb-sempre`, o).rule, "outside-worktree");
  // Measured shape with a scratch folder that is not a repository: the target really is outside every worktree.
  const scratch = join(sb.base, "scratch-tc", "cap");
  mkdirSync(scratch, { recursive: true });
  const both = classifyCommand(`cd "${scratch}" && rm -rf out ../stage/x.qwd`, o);
  assert.equal(both.rule, "outside-worktree");
  assert.equal(both.findings.find((f) => f.target === "out").level, "note", "inside the cd scratch folder is only a note");
  assert.equal(both.findings.find((f) => f.target === "../stage/x.qwd").level, "warn", "leaving the scratch folder still warns");
  assert.equal(classifyCommand(`cd "${scratch}" && rm -rf out`, o).verdict, "ok");
});
