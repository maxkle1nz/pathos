import { test } from "node:test";
import assert from "node:assert/strict";
import { checkExcerpt, validateProposals } from "../bin/memory-extract.mjs";

test("proposal contains an observed quote and always needs review", () => {
  const excerpt = checkExcerpt("Synthetic run, no production scope.\nThe visual check still needs to be run.");
  const result = validateProposals(excerpt, { proposals: [{
    kind: "pending", title: "Visual check", quote: "The visual check still needs to be run.",
  }] });
  assert.deepEqual(result[0], { kind: "pending", title: "Visual check",
    quote: "The visual check still needs to be run.", line: 2, review: "pending" });
  assert.throws(() => validateProposals(excerpt, {
    proposals: [{ kind: "test", title: "Test ran", quote: "The test passed successfully." }],
  }), /absent/);
  assert.throws(() => checkExcerpt("token=fixture-only-secret"), /private patterns/);
  assert.throws(() => checkExcerpt("Example at /Users/sample/project"), /private patterns/);
});
