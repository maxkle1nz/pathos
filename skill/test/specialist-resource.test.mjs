import test from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resource } from "../bin/specialist-resource.mjs";

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "pathos-resource-")));
  const docs = join(root, "docs");
  mkdirSync(docs);
  const file = join(docs, "Case.md");
  writeFileSync(file, "ação");
  t.after(() => {
    unlinkSync(file);
    rmdirSync(docs);
    rmdirSync(root);
  });
  return { root, file };
}

test("keeps the original path and folds prospective reservations even before parent creation", t => {
  const { root } = fixture(t);
  assert.deepEqual(resource(root, "docs"), { key: "docs", path: "docs", base: "directory" });
  const pending = resource(root, "docs/ÁREA/Novo.md");
  assert.deepEqual(pending, { key: "docs/área/novo.md", path: "docs/ÁREA/Novo.md", base: "missing" });
  assert.equal(resource(root, "docs/área/novo.md").key, pending.key);
  assert.equal(resource(root, "aΣ").key, resource(root, "aς").key);
});

test("captures identity and content, detecting replacement even with identical bytes", t => {
  const { root, file } = fixture(t);
  const read = () => resource(root, "docs/Case.md");
  const first = read();
  assert.deepEqual(read(), first);
  assert.equal(first.key, "docs/case.md");
  assert.equal(first.path, "docs/Case.md");
  assert.match(first.base, /^[0-9a-f]{64}$/);
  writeFileSync(file, "ação!");
  const edited = read();
  assert.notEqual(edited.base, first.base);
  const old = join(root, "previous");
  renameSync(file, old);
  try {
    assert.equal(read().base, "missing");
    writeFileSync(file, "ação!");
    assert.notEqual(read().base, edited.base);
  } finally { unlinkSync(old); }
});

test("rejects unsafe paths including nonexistent aliases and sensitive descendants", t => {
  const { root, file } = fixture(t);
  for (const path of [null, 3, "", ".", "..", file, "/a", "a//b", "a\\b", "a/../b", "a:stream", "a\nb",
    ".git/config", ".env", "AUX.txt", "com¹", "NUL", "FOOBAR~1", "alias.", "alias ", "docs/Case.md/sub",
    "credentials/new", "api-key.txt", "new/client.pfx", "secret", "docs/private_key", "a".repeat(241)]) {
    assert.throws(() => resource(root, path), /fora do escopo/);
  }
  assert.throws(() => resource(".", "file"));
  assert.throws(() => resource(join(root, "missing-root"), "file"));
  for (const bytes of ["password=FAKE_EXAMPLE_ONLY", Buffer.from([255]), Buffer.from([0, 1])]) {
    writeFileSync(file, bytes);
    assert.throws(() => resource(root, "docs/Case.md"), /fora do escopo/);
  }
});

test("rejects both names of a hardlinked file", t => {
  const { root, file } = fixture(t);
  const alias = join(root, "copy.md");
  linkSync(file, alias);
  try {
    assert.throws(() => resource(root, "copy.md"));
    assert.throws(() => resource(root, "docs/Case.md"));
  } finally { unlinkSync(alias); }
});
