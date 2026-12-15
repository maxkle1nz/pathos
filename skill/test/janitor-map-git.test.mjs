import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { trackedUnits } from "../bin/janitor-map-git.mjs";

// Build synthetic stage records directly. No checkout, commit or content filter.
const empty = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const devNull = "/dev/null";
const entry = (path, mode = "100644", stage = 0) => mode + " " + empty + " " + stage + "\t" + path + "\0";
function sandbox() {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "janitor-git-"));
  const root = join(base, "repo");
  mkdirSync(root);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { HOME: base, USERPROFILE: base, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull });
  const git = (args, input = "") => execFileSync("git", [
    "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + devNull, "-C", root, ...args,
  ], { windowsHide: true, timeout: 5000, env, input, stdio: ["pipe", "pipe", "pipe"] });
  git(["init", "-q", "--template=", "--object-format=sha1"]);
  function file(name) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    return entry(name);
  }
  const stage = (...records) => git(["update-index", "-z", "--index-info"], records.join(""));
  return { base, root, file, stage, git, index: join(root, ".git", "index") };
}

test("only existing tracked files count, with exact subtrees and stable binary index", () => {
  const { root, file, stage, index } = sandbox();
  stage(file("README.md"), file("src/lib/file.rs"), file("src/lib/sub/é.txt"),
    file("src/library/other"), file("docs/spec.md"), file(".github/workflows/ci.yml"),
    file(".pathos/janitor.json"), entry("missing/no-file"));
  file("untracked/file");
  file("docs/local.txt");
  const before = readFileSync(index);
  const folders = [".github", ".pathos", "docs", "src"];
  assert.deepEqual(trackedUnits(root), folders);
  const expected = [".github", ".pathos", "docs", "docs/spec.md", "src", "src/lib/file.rs", "src/lib/sub/é.txt"];
  assert.deepEqual(trackedUnits(root, ["src/lib", "docs"]), expected);
  assert.deepEqual(trackedUnits(root, ["docs", "src/lib", "docs"]), expected);
  assert.deepEqual(readFileSync(index), before);
});

test("exclude credentials, unsafe YAML keys, submodules, links and directory junctions", () => {
  const { base, root, file, stage } = sandbox();
  file("submodule/ref");
  file("links/file");
  const external = join(base, "external");
  mkdirSync(external);
  writeFileSync(join(external, "data"), "");
  symlinkSync(external, join(root, "junction"), "junction");
  mkdirSync(join(root, "hard"));
  linkSync(join(external, "data"), join(root, "hard/data"));
  stage(file("src/main"), file("src/key.pem"), file("src/Credentials.json"),
    file("src/.env.dev"), file("src/api-key.txt"), file("secrets/list.md"),
    file("bad#name/item"), file("true/file"), file("src/bad[1].md"),
    entry("links/file", "120000"), entry("submodule", "160000"), entry("junction/data"), entry("hard/data"));
  assert.deepEqual(trackedUnits(root, ["src"]), ["src", "src/main"]);
  for (const name of [".", "..", "/src", ".git", "src/../test", "src\\lib", "secrets", "a:b", "#", "src/"]) {
    assert.throws(() => trackedUnits(root, [name]), /include/);
  }
});

test("no inherited worktree, config or index override and no lookup from a nested root", t => {
  const first = sandbox();
  const other = sandbox();
  first.stage(first.file("src/file"));
  other.stage(other.file("wrong/file"));
  first.git(["config", "alias.ls-files", "invalid-alias"]);
  for (const [k, value] of Object.entries({
    GIT_DIR: join(other.root, ".git"), GIT_WORK_TREE: other.root, GIT_INDEX_FILE: other.index,
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.bare", GIT_CONFIG_VALUE_0: "true",
  })) {
    const old = process.env[k];
    t.after(() => {
      if (old === undefined) delete process.env[k];
      else process.env[k] = old;
    });
    process.env[k] = value;
  }
  assert.deepEqual(trackedUnits(first.root), ["src"]);
  assert.throws(() => trackedUnits(join(first.root, "src")), /worktree root/);
  const alias = join(first.base, "alias");
  symlinkSync(first.root, alias, "junction");
  assert.throws(() => trackedUnits(alias), /Unsafe/);
  const unrelated = join(first.base, "unrelated");
  mkdirSync(unrelated);
  writeFileSync(join(unrelated, ".git"), "gitdir: " + join(other.root, ".git") + "\n");
  assert.throws(() => trackedUnits(unrelated), /worktree/);
});

test("a verified top-level file permits an empty list, absent files and index failures do not", () => {
  const { root, stage, file, index } = sandbox();
  assert.throws(() => trackedUnits(root), /index/);
  stage(entry("missing/file"));
  assert.throws(() => trackedUnits(root), /No eligible/);
  stage(file("README.md"));
  assert.deepEqual(trackedUnits(root), []);
  writeFileSync(index + ".lock", "busy");
  assert.throws(() => trackedUnits(root), /locked/);
  const broken = sandbox();
  broken.stage(broken.file("ok/file"));
  writeFileSync(broken.index, "invalid index");
  assert.throws(() => trackedUnits(broken.root), /inventory failed/);
});

test("unmerged index and excessive inventories fail closed rather than returning partial maps", () => {
  const { root, file, stage } = sandbox();
  stage(file("ok/file"), entry("conflict.txt", "100644", 2), entry("conflict.txt", "100644", 3));
  assert.throws(() => trackedUnits(root), /conflicted/);
  const many = sandbox();
  many.stage(...Array.from({ length: 1500 }, (_, n) => many.file("src/v" + n)));
  assert.throws(() => trackedUnits(many.root, ["src"]), /1500/);
});
