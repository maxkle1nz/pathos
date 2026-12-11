// Script reading for the guard. Scripts are only read, never run; every file and junction lives in temp folders created here.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyWithScripts, clearScriptMemCache, detectScript, scanSource } from "../bin/guard-scripts.mjs";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const PROTECTED = [".toolchain", "tc-*", "backups"];

function makeJunction(target, link) {
  if (process.platform === "win32") return spawnSync("cmd", ["/d", "/c", "mklink", "/J", link, target], { windowsHide: true }).status === 0;
  try { symlinkSync(target, link, "dir"); return true; } catch { return false; }
}

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-guard-scripts-"));
  const repo = join(base, "repo");
  const shared = join(base, "shared-toolchain");
  const links = [];
  mkdirSync(join(repo, ".git"), { recursive: true });
  mkdirSync(join(repo, "tools"), { recursive: true });
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, "keep.txt"), "must survive\n");
  const home = join(base, "pathos-home");
  const env = { ...process.env, PATHOS_MEMORY_HOME: home };
  delete env.PATHOS_GUARD_PATHS;
  t.after(() => {
    for (const link of links) {
      if (process.platform === "win32") spawnSync("cmd", ["/d", "/c", "rmdir", link], { windowsHide: true });
      else rmSync(link, { force: true });
    }
    assert.ok(existsSync(join(shared, "keep.txt")), "the junction target survived");
    rmSync(base, { recursive: true, force: true });
  });
  const junction = (target, link) => { const ok = makeJunction(target, link); if (ok) links.push(link); return ok; };
  const opts = (extra = {}) => ({ cwd: repo, worktreeRoot: repo, protectedPaths: PROTECTED, env, ...extra });
  return { base, repo, shared, home, env, junction, opts };
}

// Minimal copy of the fnd-77 pattern: a CI script that rebuilds a worktree under the repo and rmtree's it.
const CI_LOCAL = [
  "import shutil, subprocess, sys",
  "from pathlib import Path",
  "ROOT = Path(__file__).resolve().parent.parent",
  "",
  "def main():",
  "    wt = ROOT / '.ci-wt'",
  "    subprocess.run(['git', 'worktree', 'add', str(wt)], check=False)",
  "    shutil.rmtree(wt, ignore_errors=True)",
  "    subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(wt / '.toolchain'), str(ROOT / '.toolchain')])",
  "    for d in ['out', 'logs']:",
  "        subprocess.run(f'rm -rf {d}', shell=True)",
  "    Path('build').mkdir(parents=True, exist_ok=True)",
  "",
  "main()",
].join("\n");

test("fnd-77 pattern: ci_local.py rmtree of a repo-derived worktree that holds a junction is a high warning", (t) => {
  const sb = sandbox(t);
  writeFileSync(join(sb.repo, "tools", "ci_local.py"), CI_LOCAL);
  mkdirSync(join(sb.repo, ".ci-wt"));
  if (!sb.junction(sb.shared, join(sb.repo, ".ci-wt", "tc-link"))) return t.skip("cannot create junction/symlink here");
  const r = classifyWithScripts("python tools/ci_local.py", sb.opts());
  assert.equal(r.verdict, "warn", JSON.stringify(r.findings));
  assert.equal(r.rule, "script-rmtree");
  const hit = r.findings.find((f) => f.rule === "script-rmtree");
  assert.equal(hit.confidence, "alto");
  assert.equal(hit.targetKind, "repo");
  assert.equal(hit.script, "tools/ci_local.py");
  assert.equal(hit.line, 8);
  assert.match(hit.reason, /junção|symlink/);
  assert.ok(existsSync(join(sb.shared, "keep.txt")), "reading the script ran nothing");
});

test("the same script without a junction is only a note", (t) => {
  const sb = sandbox(t);
  writeFileSync(join(sb.repo, "tools", "ci_local.py"), CI_LOCAL);
  mkdirSync(join(sb.repo, ".ci-wt"));
  const r = classifyWithScripts("python tools/ci_local.py", sb.opts());
  assert.equal(r.verdict, "ok", JSON.stringify(r.findings));
  const rm = r.findings.find((f) => f.rule === "script-rmtree");
  assert.equal(rm.level, "note");
  assert.equal(rm.confidence, "medio");
  assert.ok(r.findings.every((f) => f.level === "note"));
  // The f-string rm -rf {d} over a loop variable is a low note; mkdir(parents=True) is not a sink.
  assert.equal(r.findings.find((f) => f.rule === "script-shell-rm-recursive").confidence, "baixo");
  assert.equal(r.findings.length, 2);
});

test("a repo-derived rmtree is only a note when the script makes no link inside the target, even if the repo has one", (t) => {
  const sb = sandbox(t);
  if (!sb.junction(sb.shared, join(sb.repo, ".toolchain"))) return t.skip("cannot create junction");
  writeFileSync(join(sb.repo, "tools", "bench.py"), "import shutil\nfrom pathlib import Path\nWORK = Path(__file__).parent / 'work'\nshutil.rmtree(WORK / 'run')\n");
  const r = classifyWithScripts("python tools/bench.py", sb.opts());
  assert.equal(r.verdict, "ok");
  assert.equal(r.findings[0].confidence, "medio");
  assert.match(r.findings[0].reason, /junção|symlink/);
});

test("constant targets resolve and argument targets stay low; node, PowerShell, bat and sh scripts are read", (t) => {
  const sb = sandbox(t);
  const w = (name, text) => writeFileSync(join(sb.repo, "tools", name), text);
  w("clean.mjs", "import fs from 'node:fs';\nfs.mkdirSync('dist', { recursive: true });\nfs.rmSync('../shared-toolchain', { recursive: true, force: true });\n");
  w("arg.py", "import shutil, sys\nshutil.rmtree(sys.argv[1])\n");
  w("tmp.py", "import shutil, tempfile\nd = tempfile.mkdtemp()\nshutil.rmtree(d)\n");
  w("wipe.ps1", "param($Target)\nRemove-Item -Recurse -Force -Path $Target\nRemove-Item -Recurse -Force \"$PSScriptRoot\\out\"\n");
  w("wipe.bat", "@echo off\nrmdir /s /q ..\\shared-toolchain\n");
  w("wipe.sh", "#!/bin/sh\nrm -rf build\n");
  const r = (cmd) => classifyWithScripts(cmd, sb.opts());
  const node = r("node tools/clean.mjs");
  assert.equal(node.verdict, "warn");
  assert.equal(node.findings.length, 1, "mkdirSync recursive is not a sink");
  assert.match(node.findings[0].reason, /outside-worktree/);
  assert.equal(r("python -u tools/arg.py x").findings[0].confidence, "baixo");
  assert.equal(r("python tools/tmp.py").findings.length, 0, "a temp dir from mkdtemp is not reported");
  const ps = r("pwsh -NoProfile -File tools/wipe.ps1 -Target x");
  assert.equal(ps.verdict, "ok");
  assert.deepEqual(ps.findings.map((f) => f.targetKind).sort(), ["argument", "repo"]);
  assert.equal(r("cmd /c tools\\wipe.bat").rule, "script-rm-recursive");
  assert.equal(r("bash tools/wipe.sh").verdict, "ok");
  assert.equal(r("python missing.py").findings[0].rule, "script-unresolved");
});

test("cd is followed and Git Bash paths are translated before the script is resolved", { skip: process.platform !== "win32" }, (t) => {
  const sb = sandbox(t);
  writeFileSync(join(sb.repo, "tools", "ci_local.py"), CI_LOCAL);
  mkdirSync(join(sb.repo, ".ci-wt"));
  if (!sb.junction(sb.shared, join(sb.repo, ".ci-wt", "tc-link"))) return t.skip("cannot create junction");
  const gitBash = sb.repo.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/");
  const r = classifyWithScripts(`cd ${gitBash}/tools && python ci_local.py`, sb.opts({ cwd: sb.base, worktreeRoot: sb.base }));
  assert.equal(r.rule, "script-rmtree");
});

test("a python heredoc on stdin is scanned like a script", (t) => {
  const sb = sandbox(t);
  mkdirSync(join(sb.repo, "build"));
  if (!sb.junction(sb.shared, join(sb.repo, "build", "inner"))) return t.skip("cannot create junction");
  const r = classifyWithScripts("python - <<'EOF'\nimport shutil\nshutil.rmtree('build')\nEOF", sb.opts());
  assert.equal(r.rule, "script-rmtree");
  assert.match(r.reason, /contains-link/);
});

test("scan results are cached by file hash under the PATHOS home", (t) => {
  const sb = sandbox(t);
  const file = join(sb.repo, "tools", "x.py");
  writeFileSync(file, "import shutil\nshutil.rmtree(ROOT)\n");
  clearScriptMemCache();
  classifyWithScripts("python tools/x.py", sb.opts());
  const cacheDir = join(sb.home, "guard", "cache");
  assert.equal(readdirSync(cacheDir).length, 1);
  writeFileSync(file, "import shutil\n\nshutil.rmtree(ROOT)\n");
  const r = classifyWithScripts("python tools/x.py", sb.opts());
  assert.equal(readdirSync(cacheDir).length, 2, "a changed file gets a new entry");
  assert.equal(r.findings[0].line, 3);
  clearScriptMemCache();
  const noDisk = { ...sb.env, PATHOS_GUARD_CACHE: "0", PATHOS_MEMORY_HOME: join(sb.base, "other-home") };
  classifyWithScripts("python tools/x.py", sb.opts({ env: noDisk }));
  assert.equal(existsSync(join(sb.base, "other-home")), false, "PATHOS_GUARD_CACHE=0 writes nothing");
});

test("detectScript recognises the run forms and skips inline code", () => {
  assert.deepEqual(detectScript(["python3", "-X", "utf8", "a.py", "--x"]), { file: "a.py", lang: "py" });
  assert.equal(detectScript(["python", "-c", "print(1)"]), null);
  assert.equal(detectScript(["python", "-m", "pytest"]), null);
  assert.deepEqual(detectScript(["node", "--import", "tsx", "b.mjs"]), { file: "b.mjs", lang: "node" });
  assert.equal(detectScript(["node", "-e", "1"]), null);
  assert.deepEqual(detectScript(["powershell", "-ExecutionPolicy", "Bypass", "-File", "c.ps1"]), { file: "c.ps1", lang: "ps" });
  assert.deepEqual(detectScript([".\\d.ps1"]), { file: ".\\d.ps1", lang: "ps" });
  assert.deepEqual(detectScript(["e.bat"]), { file: "e.bat", lang: "bat" });
  assert.equal(detectScript(["npm", "run", "build"]), null, "npm/make are out of scope");
  assert.equal(scanSource("fs.mkdirSync(p, { recursive: true })", "node").length, 0);
  assert.equal(scanSource('assert.equal(classify("rm -rf ../x"), "warn");', "node").length, 0, "shell text in data/tests is not a sink");
  assert.equal(scanSource('execSync("rm -rf ../x");', "node")[0].rule, "shell-rm-recursive");
});

test("pathos guard check reads scripts through the CLI", (t) => {
  const sb = sandbox(t);
  writeFileSync(join(sb.repo, "tools", "ci_local.py"), CI_LOCAL);
  mkdirSync(join(sb.repo, ".ci-wt"));
  if (!sb.junction(sb.shared, join(sb.repo, ".ci-wt", "tc-link"))) return t.skip("cannot create junction");
  const cli = spawnSync(process.execPath, [CLI, "guard", "check", "python tools/ci_local.py", "--json"], { cwd: sb.repo, encoding: "utf8", env: sb.env, windowsHide: true });
  assert.equal(cli.status, 0, cli.stderr);
  const out = JSON.parse(cli.stdout);
  assert.equal(out.verdict, "warn");
  assert.equal(out.rule, "script-rmtree");
});
