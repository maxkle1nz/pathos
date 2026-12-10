import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "../../scripts/ci-scope.mjs";

test("pushes and the full-ci label always run the whole matrix", () => {
  assert.equal(decide({ event: "push" }).full, true);
  assert.equal(decide({ event: "pull_request", labels: "bug,full-ci", files: ["README.md"] }).full, true);
});

test("docs-only and test-only pull requests stay on the fast path", () => {
  assert.equal(decide({ event: "pull_request", files: ["README.md", "docs/system-map.yml", "skill/test/tell.test.mjs"] }).full, false);
  assert.equal(decide({ event: "pull_request", files: ["skill/bin/memory.mjs"] }).full, false);
});

test("OS-sensitive paths and CI changes run the whole matrix", () => {
  for (const file of ["skill/bin/pool.mjs", "skill/bin/pool-doctor.mjs", "windows/install.ps1", ".github/workflows/ci.yml",
    "package.json", "skill/bin/memory-hook.mjs", "scripts/ci-scope.mjs"]) {
    assert.equal(decide({ event: "pull_request", files: [file] }).full, true, file);
  }
});
