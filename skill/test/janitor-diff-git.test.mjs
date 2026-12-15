import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSetting } from "../bin/janitor-diff-git.mjs";
import { readFileSync } from "node:fs";
import { prepareDiff } from "../bin/janitor-diff.mjs";
import { runJanitor } from "../bin/janitor-engine.mjs";

// Unpublished objects in an isolated fixture. No checkout, user identities,
// hooks, external drivers, index refresh or source execution.
function fixture(files) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "janitor-setting-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  Object.assign(env, { HOME: root, USERPROFILE: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" });
  const git = (args, input = "") => execFileSync("git", [
    "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", root, ...args,
  ], { env, input, windowsHide: true, timeout: 5000, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  git(["init", "-q", "--template=", "--object-format=sha1", "--initial-branch=fixture"]);
  const object = (type, input) => git(["hash-object", "-w", "-t", type, "--stdin"], input);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  function revision(files, parent, publish = false) {
    const records = [];
    for (const [path, text] of Object.entries(files)) {
      const blob = object("blob", text);
      records.push("100644 blob " + blob + "\t" + path);
      if (publish) {
        git(["update-index", "--add", "--cacheinfo", "100644," + blob + "," + path]);
        writeFileSync(join(root, path), text);
      }
    }
    const tree = git(["mktree"], records.join("\n") + "\n");
    const body = ["tree " + tree, ...(parent ? ["parent " + parent] : []),
      "author " + author, "committer " + author, "", "fixture", ""].join("\n");
    const sha = object("commit", body);
    if (publish) writeFileSync(join(root, ".git", "refs", "heads", "fixture"), sha + "\n");
    return sha;
  }
  const head = revision(files, null, true);
  return { root, head, git, revision };
}

const source = "limit.mjs";
const symbol = "perHour";
test("actual Git change, filtered selection, BOM/CRLF preservation and conflict before write", async () => {
  const { root, head, revision } = fixture({ [source]: moduleText(15) });
  const target = "guide.md";
  const rule = { target, source, symbol, topic: "Hourly upload limit per project", anchor: "project" };
  const file = join(root, target);
  const excerpts = ["The daily upload limit is 15 files per project.", "Each project can upload 15 files every hour.",
    "The hourly download limit is 15 files per project."];
  const original = "\uFEFF# Guide\r\n" + excerpts.join("\r\n") + "\r\n# History\r\n" + excerpts[1];
  writeFileSync(file, original);
  let calls = 0, sent;
  const opts = { enabled: true, guard() {}, clock: () => "2026-12-15T00",
    read: () => readFileSync(file, "utf8").slice(1), reserve: () => ++calls <= 2,
    select: payload => { sent = payload; return { choice: 2, inputTokens: 371, outputTokens: 200 }; } };
  const initial = await prepareDiff(root, rule, { ...opts, enrolling: true });
  const next = revision({ [source]: moduleText(20) }, head, true);
  const preview = await prepareDiff(root, rule, { ...opts, previous: initial.state, preview: true });
  assert.equal(preview.report.status, "pending");
  assert.equal(calls, 0);
  const diff = await prepareDiff(root, rule, { ...opts, previous: initial.state });
  assert.deepEqual(sent, { topic: rule.topic, symbol, before: 15, after: 20, excerpts });
  assert.equal(diff.state.base, next);
  assert.equal(diff.state.updated, 1);
  assert.equal(JSON.stringify(diff.state).includes("upload"), false);
  const cfg = { version: 1, diffReview: rule };
  assert.throws(() => runJanitor(root, cfg, { apply: true, diff, beforeWrite() { writeFileSync(file, original + "!"); } }));
  assert.equal(readFileSync(file, "utf8"), original + "!");
  writeFileSync(file, original);
  assert.deepEqual(runJanitor(root, cfg, { apply: true, diff }).changed, [target]);
  assert.equal(readFileSync(file, "utf8"), original.replace("upload 15", "upload 20"));
  const last = await prepareDiff(root, rule, { ...opts, previous: diff.state });
  assert.equal(last.report.status, "current");
  assert.equal(last.report.last.after, 20);
  assert.equal(calls, 1);
});
const moduleText = value => "import { createHash } from 'node:crypto';\nconst perHour = " + value + ";\nthrow Error('must not execute');\n";

test("uses a full ancestor SHA, normalizes CRLF and reads the working tree only at HEAD", () => {
  const { root, head: base, revision } = fixture({ [source]: moduleText(0) });
  const head = revision({ [source]: moduleText(999999) }, base, true);
  writeFileSync(join(root, source), moduleText(999999).replace(/\n/g, "\r\n"));
  assert.deepEqual(readSetting(root, source, symbol, base), { head, before: 0, after: 999999 });
  assert.deepEqual(readSetting(root, source, symbol), { head, before: 999999, after: 999999 });
  const unrelated = revision({ [source]: moduleText(4) });
  assert.throws(() => readSetting(root, source, symbol, unrelated));
  for (const bad of [base.slice(0, 7), "--all", "HEAD", "", "a".repeat(64)]) {
    assert.throws(() => readSetting(root, source, symbol, bad), /base SHA/);
  }
});

test("bounded export const, typed TS, Python and flat JSON settings", () => {
  const { root, head } = fixture({
    "found.mjs": "import {\n  helper,\n} from './unused.mjs';\n// A comment.\nexport const FOUND_MISSION_CAP = 5;\n",
    "setting.ts": "export const perHour: number = 2;\n",
    "conf.py": "# Comment\nperHour: int = 7\n",
    "mutable.py": "perHour = 7\nperHour += 1\n",
    "limits.json": '{"perHour":3,"other":5}',
    "duplicate.json": '{"perHour":3,"perHour":5}',
  });
  assert.deepEqual(readSetting(root, "found.mjs", "FOUND_MISSION_CAP"), { head, before: 5, after: 5 });
  for (const [path, expected] of [["setting.ts", 2], ["conf.py", 7], ["limits.json", 3]]) {
    assert.equal(readSetting(root, path, symbol).after, expected);
  }
  assert.throws(() => readSetting(root, "duplicate.json", symbol), /dictionary/);
  assert.throws(() => readSetting(root, "mutable.py", symbol), /settings module/);
});

test("dirty worktree, staged edits, missing files and unrelated root are rejected", () => {
  const { root, git, revision, head } = fixture({ [source]: moduleText(1) });
  revision({ [source]: moduleText(2) }, head, true);
  writeFileSync(join(root, source), moduleText(2) + "// local change\n");
  assert.throws(() => readSetting(root, source, symbol), /dirty/);
  writeFileSync(join(root, source), moduleText(2));
  const staged = git(["hash-object", "-w", "--stdin"], moduleText(3));
  git(["update-index", "--cacheinfo", "100644," + staged + "," + source]);
  assert.throws(() => readSetting(root, source, symbol), /dirty/);
  assert.throws(() => readSetting(root, "missing.js", symbol), /Missing/);
  const nested = join(root, "nested");
  mkdirSync(nested);
  assert.throws(() => readSetting(nested, source, symbol), /worktree/);
});

test("no commented, embedded, duplicate, computed, secret or oversized expressions", () => {
  const valid = "const perHour = 4;\n";
  const bodies = ["// " + valid, "/*\n" + valid + "*/\n", "const s = `\n" + valid + "`;\n",
    "function nested() {\n" + valid + "}\n", valid + "const perHour = 7;\n", valid + "// " + valid,
    moduleText("1 + 1"), moduleText("1e2"), moduleText("1.5"), moduleText("-1"), moduleText("1000000"),
    moduleText("'5'"), valid + "const apiKey = 'synthetic';", valid + " ".repeat(262144)];
  const files = Object.fromEntries(bodies.map((text, i) => ["file" + i + ".mjs", text]));
  const { root } = fixture(files);
  for (const name of Object.keys(files)) assert.throws(() => readSetting(root, name, symbol), name);
});

test("reject sensitive paths, inferred shell arguments and linked files without trusting Git env", t => {
  const { root } = fixture({ [source]: moduleText(1) });
  const old = process.env.GIT_DIR;
  process.env.GIT_DIR = join(root, "wrong");
  t.after(() => {
    if (old === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = old;
  });
  assert.equal(readSetting(root, source, symbol).after, 1);
  for (const name of ["../limit.js", "credentials/file.ts", "env/test.py", "private-key.json", ".git/config", "--help.js"]) {
    assert.throws(() => readSetting(root, name, symbol), /Unsafe setting source/);
  }
  for (const key of ["API_KEY", "password", "secretCode", "token", "a.*", "--all"]) {
    assert.throws(() => readSetting(root, source, key), /Unsafe setting name/);
  }
  const alias = join(mkdtempSync(join(realpathSync(tmpdir()), "janitor-alias-")), "alias");
  symlinkSync(root, alias, "junction");
  assert.throws(() => readSetting(alias, source, symbol), /Unsafe/);
  linkSync(join(root, source), join(root, "hard.mjs"));
  assert.throws(() => readSetting(root, source, symbol), /Unsafe/);
});
