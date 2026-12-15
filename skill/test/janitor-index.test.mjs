import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  symlinkSync, truncateSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { indexRoot } from "../bin/janitor-index.mjs";

const apply = { apply: true };
const read = path => readFileSync(path, "utf8");

function sandbox(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "janitor-index-"));
  const root = join(dir, "project");
  mkdirSync(root);
  const prior = process.env.PATHOS_JANITOR_HOME;
  t.after(() => {
    if (prior === undefined) delete process.env.PATHOS_JANITOR_HOME;
    else process.env.PATHOS_JANITOR_HOME = prior;
  });
  const home = process.env.PATHOS_JANITOR_HOME = join(dir, "private");
  const write = (name, data = "private body") => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    utimesSync(path, 1704067200, 1704067200);
    return path;
  };
  return { root, home, dir, write };
}

test("preview is read-only and publication lists only sorted metadata in the private home", t => {
  const { root, home, write } = sandbox(t);
  write("docs/área 2.rst");
  write("README.md");
  write("a.TXT");
  for (const name of [
    ".hidden.md", ".git/notes.txt", "docs/.skip.md", "docs/sub/deep.md", "other/name.md", "script.js",
    "API-key.txt", "tokens.md", "SENHAS.txt", "private.pem.md", "credenciais.txt", "id_rsa.txt",
    "README.backup.md", "notes.bak.txt", "a[link].md", "b`code`.rst", "old.txt", "bad\u202e.txt",
  ]) write(name);
  truncateSync(write("large.txt"), 1024 * 1024 + 1);
  const before = readdirSync(root);
  const id = createHash("sha256").update(realpathSync(root)).digest("hex");
  const path = join(home, "indexes", id, "INDEX.md");
  const preview = indexRoot(root);
  assert.deepEqual(preview, { root: realpathSync(root), path, count: 3, changed: true });
  assert.equal(existsSync(home), false);
  assert.deepEqual(indexRoot(root, apply), preview);
  assert.deepEqual(readdirSync(root), before);
  assert.equal(read(join(root, "README.md")), "private body");
  const content = read(path);
  assert.equal(content.includes(root), false);
  assert.doesNotMatch(content, /private body/);
  assert.deepEqual(content.split("\n").filter(line => line.startsWith("| `")), [
    "| `README.md` | 12 | 2024-01-01T00:00:00.000Z |",
    "| `a.TXT` | 12 | 2024-01-01T00:00:00.000Z |",
    "| `docs/área 2.rst` | 12 | 2024-01-01T00:00:00.000Z |",
  ]);
  write("README.md", "changed body"); // Same size and mtime. Content is outside the index contract.
  assert.equal(indexRoot(root, apply).changed, false);
  assert.deepEqual(readdirSync(dirname(path)).sort(), ["INDEX.md", "state.json"]);
});

test("empty index is explicit, backup tracks one previous revision and manual edits block updates", t => {
  const { root, write } = sandbox(t);
  const { path, count } = indexRoot(root, apply);
  assert.equal(count, 0);
  const first = read(path);
  assert.match(first, /Nenhum documento/);
  const backup = join(dirname(path), "INDEX.previous.md");
  write("notes.md");
  assert.equal(indexRoot(root).changed, true);
  assert.equal(read(path), first);
  assert.equal(indexRoot(root, apply).count, 1);
  assert.equal(read(backup), first);
  const second = read(path);
  write("docs/input.md");
  assert.equal(indexRoot(root, apply).count, 2);
  assert.equal(read(backup), second);
  writeFileSync(path, "manual");
  assert.throws(() => indexRoot(root, apply), /conflict/);
  assert.equal(read(path), "manual");
  assert.equal(read(backup), second);
});

test("never adopt a pre-existing unmanaged index or overwrite a modified backup", t => {
  const { root, write } = sandbox(t);
  const { path } = indexRoot(root);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "unmanaged");
  assert.throws(() => indexRoot(root, apply), /conflict/);
  assert.equal(read(path), "unmanaged");
  const other = dirname(write("other/a.txt"));
  const { path: managed } = indexRoot(other, apply);
  const backup = join(dirname(managed), "INDEX.previous.md");
  writeFileSync(backup, "manual");
  write("other/b.txt");
  assert.throws(() => indexRoot(other, apply), /conflict/);
  assert.equal(read(backup), "manual");
});

test("skip hardlinked sources and docs junctions and refuse linked roots and destinations", t => {
  const { dir, root, home, write } = sandbox(t);
  const outside = dirname(write("outside/external.md"));
  const linked = join(root, "docs");
  symlinkSync(outside, linked, "junction");
  linkSync(join(outside, "external.md"), join(root, "linked.md"));
  assert.equal(indexRoot(root).count, 0);
  assert.throws(() => indexRoot(linked, apply), /Unsafe/);
  symlinkSync(outside, home, "junction");
  assert.throws(() => indexRoot(root, apply), /Unsafe/);
  assert.deepEqual(readdirSync(outside), ["external.md"]);
  process.env.PATHOS_JANITOR_HOME = join(dir, "safe");
  const { path } = indexRoot(root);
  mkdirSync(dirname(path), { recursive: true });
  linkSync(join(outside, "external.md"), path);
  assert.throws(() => indexRoot(root, apply), /Unsafe/);
  assert.equal(read(path), "private body");
});

test("reject a Janitor home inside the project even when it does not exist", t => {
  const { root } = sandbox(t);
  process.env.PATHOS_JANITOR_HOME = join(root, ".private");
  assert.throws(() => indexRoot(root, apply), /outside/);
  assert.deepEqual(readdirSync(root), []);
});

test("bounded inventory reports truncation", t => {
  const { root, write } = sandbox(t);
  for (let i = 0; i <= 500; i++) write("note-" + i + ".md", "");
  const { count, path } = indexRoot(root, apply);
  assert.equal(count, 500);
  assert.match(read(path), /Índice parcial/);
  assert.equal(indexRoot(root).changed, false);
});
