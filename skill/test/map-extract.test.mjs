import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { extractC, extractMarkdown, inspectTracked, coverage } from "../bin/map-extract.mjs";

test("C: functions, types and includes ignore comments and strings", () => {
  const result = extractC('#include "a.h"\n/* int fake() {} */\nstruct Thing { int n; };\nint real(int x) { char *s = "nope() {"; return x; }\n');
  assert.deepEqual(result.includes, ["a.h"]);
  assert.deepEqual(result.structs, ["Thing"]);
  assert.deepEqual(result.functions, ["real"]);
});
test("Markdown headings and links omit fenced code", () => {
  assert.deepEqual(extractMarkdown('# Hello\n[x](a.md)\n```\n# nope\n[y](b)\n```\n'), { headings: [{ level: 1, text: 'Hello' }], links: [{ text: 'x', target: 'a.md' }] });
});
test("coverage counts text, binary and parse failures independently", () => {
  const dir = mkdtempSync(join(tmpdir(), 'map-extract-'));
  try {
    writeFileSync(join(dir, 'x.c'), 'int x() { return 0; }\n');
    writeFileSync(join(dir, 'bad.c'), '/* unfinished');
    writeFileSync(join(dir, 'x.cfg'), 'a\nb');
    writeFileSync(join(dir, 'x.bin'), Buffer.from([0, 1]));
    const rows = inspectTracked(dir, ['x.c', 'bad.c', 'x.cfg', 'x.bin', 'missing.md']);
    const counts = coverage(rows);
    assert.equal(counts['.c'].files, 2); assert.equal(counts['.c'].extracted, 1); assert.equal(counts['.c'].unreadable, 1);
    assert.equal(counts['.cfg'].lines, 2); assert.equal(counts['.bin'].binary, 1); assert.equal(counts['.md'].unreadable, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("C: brace drift from macros and #if branches does not hide later definitions", () => {
  const src = '#define CLOSE }\nint a(void)\n{\n  return 1;\n}\n#define OPEN(x) { \\n  x; \\n}\nvoid b(void)\n{\n}\n}\nvoid c(void)\n{\n}\n';
  assert.deepEqual(extractC(src).functions, ["a", "b", "c"]);
  const control = extractC('void f(void)\n{\n  if (x) {\n    y();\n  }\n  while (z) { w(); }\n}\n');
  assert.deepEqual(control.functions, ["f"]);
});
