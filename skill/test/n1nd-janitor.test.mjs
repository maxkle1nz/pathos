import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { janitorReceipt } from "../bin/n1nd-janitor.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const at = "2026-12-15T02:10:00.000Z";

function fixture(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "janitor-receipt-"));
  const root = join(home, "project");
  const previous = process.env.PATHOS_JANITOR_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_JANITOR_HOME;
    else process.env.PATHOS_JANITOR_HOME = previous;
  });
  process.env.PATHOS_JANITOR_HOME = home;
  mkdirSync(join(root, ".pathos"), { recursive: true });
  mkdirSync(join(home, sha(root)));
  const manifest = join(root, ".pathos", "janitor.json");
  const file = join(home, sha(root), "state.json");
  const config = JSON.stringify({ version: 1, blocks: [] });
  writeFileSync(manifest, config);
  function save(extra = {}) {
    const bytes = JSON.stringify({ version: 1, root, enabled: true, digest: sha(config), at, ...extra });
    writeFileSync(file, bytes);
    return bytes;
  }
  return { root, manifest, file, save };
}

test("JANITOR publishes only historical counts, known hooks and hashes", t => {
  const { root, save } = fixture(t);
  const hook = { client: "codex", event: "Stop", at, changed: 1, lab: true, token: "private" };
  const bytes = save({
    review: { private: { report: { pending: 1, updated: 0, findings: ["private"] } },
      other: { report: { pending: 2, updated: 1 } } },
    hooks: [hook, { ...hook, client: "claude", lab: false }, { ...hook, client: "private" },
      { ...hook, client: "hermes", event: "pre_llm_call", at: "private" }],
    systemMap: { units: 4, builtAt: at, head: "private" },
    diffReview: { files: 3, target: "private" },
  });
  const { answer, receipt } = janitorReceipt(root);
  assert.deepEqual(answer, {
    scope: "last-recorded-run", currentCheck: false, at, documents: { count: 2, pending: 3, updated: 1 },
    hooks: { lab: [{ client: "codex", event: "Stop", at, changed: 1 }],
      work: [{ client: "claude", event: "Stop", at, changed: 1 }] },
    systemMap: { units: 4, builtAt: at }, diffReview: { files: 3 },
  });
  assert.deepEqual(receipt, { operation: "janitor-status/v1", route: "local",
    sourceSha256: sha(bytes), answerSha256: sha(JSON.stringify(answer)) });
});

test("JANITOR requires matching state, root, manifest and valid counts", t => {
  const { root, file, manifest, save } = fixture(t);
  assert.equal(janitorReceipt(root), undefined);
  writeFileSync(file, "{");
  assert.equal(janitorReceipt(root), undefined);
  for (const extra of [{ version: 2 }, { root: "other" }, { enabled: false }, { at: "private" },
    { review: { x: { report: { pending: -1, updated: 0 } } } }]) {
    save(extra);
    assert.equal(janitorReceipt(root), undefined);
  }
  save();
  assert.ok(janitorReceipt(root));
  writeFileSync(manifest, "{}");
  assert.equal(janitorReceipt(root), undefined);
});

test("JANITOR refuses a linked state file", t => {
  const { root, file, save } = fixture(t);
  save();
  linkSync(file, join(root, "linked"));
  assert.equal(janitorReceipt(root), undefined);
});

test('JANITOR rejects oversized manifests even with matching digest', t => {
  const other = fixture(t);
  const bytes = " ".repeat(256 * 1024 + 1);
  other.save({ digest: sha(bytes) });
  writeFileSync(other.manifest, bytes);
  assert.equal(janitorReceipt(other.root), undefined);
});
