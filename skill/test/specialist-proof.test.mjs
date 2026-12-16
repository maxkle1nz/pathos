import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, linkSync, realpathSync, unlinkSync, writeFileSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { snapshotProof, verifyProof } from "../bin/specialist-proof.mjs";

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "pathos-proof-")));
  const file = join(root, "docs", "case.md");
  mkdirSync(join(root, "docs"));
  writeFileSync(file, "ação\r\n");
  const proof = snapshotProof(root, "docs/case.md");
  t.after(() => {
    unlinkSync(file);
    rmdirSync(join(root, "docs"));
    rmdirSync(root);
  });
  return { root, file, proof };
}

test("hashes original UTF-8 bytes and rejects stale or malformed references", t => {
  const { root, file, proof } = fixture(t);
  assert.deepEqual(proof, { path: "docs/case.md", sha256: createHash("sha256").update("ação\r\n").digest("hex"), bytes: 8 });
  assert.equal(verifyProof(root, JSON.parse(JSON.stringify(proof))), true);
  for (const bad of [null, [], {}, { ...proof, bytes: "8" }, { ...proof, hash: "extra" }, { ...proof, bytes: 0 }]) {
    assert.equal(verifyProof(root, bad), false);
  }
  writeFileSync(file, "abcdefgh");
  assert.equal(verifyProof(root, proof), false);
});

test("refuses escapes, device names, streams, sensitive names and sensitive contents", t => {
  const { root, file, proof } = fixture(t);
  for (const path of ["docs/../docs/case.md", "docs//case.md", "./docs/case.md", file, "C:case.md",
    "docs\\case.md", "docs/case.md:private", "docs/CON.md", "docs/com¹.log", "docs/case.md.", "docs/case.md ",
    ".git/config", ".env", "secrets.json", "docs/id_ed25519", "docs/service.pfx", "docs/apiKey.txt"]) {
    assert.throws(() => snapshotProof(root, path), /fora do escopo/);
    assert.equal(verifyProof(root, { ...proof, path }), false);
  }
  for (const name of ["credentials.json", ".env.local", "id_rsa", "client.pem", "access-token.log"]) {
    const named = join(root, name);
    writeFileSync(named, "ação\r\n");
    try { assert.throws(() => snapshotProof(root, name), /fora do escopo/); }
    finally { unlinkSync(named); }
  }
  for (const data of ["password=FAKE_EXAMPLE_ONLY", Buffer.from([0, 1]), Buffer.from([255])]) {
    writeFileSync(file, data);
    assert.throws(() => snapshotProof(root, proof.path), { message: "Prova local indisponível ou fora do escopo." });
  }
});

test("enforces the inclusive four MiB bound", t => {
  const { root, file, proof } = fixture(t);
  const data = Buffer.alloc(4 * 1024 * 1024 + 1, 65);
  writeFileSync(file, data.subarray(1));
  assert.equal(snapshotProof(root, proof.path).bytes, data.length - 1);
  writeFileSync(file, data);
  assert.throws(() => snapshotProof(root, proof.path), /fora do escopo/);
});

test("rejects files with multiple directory entries", t => {
  const { root, file, proof } = fixture(t);
  const twin = join(root, "twin.md");
  linkSync(file, twin);
  try { assert.equal(verifyProof(root, proof), false); }
  finally { unlinkSync(twin); }
});
