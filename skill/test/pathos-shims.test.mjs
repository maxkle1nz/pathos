import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agyPathWarning, agyShimBodies, writeAgyShims } from "../bin/pathos-shims.mjs";

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), "pathos-shims-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("agyShimBodies builds cmd and posix launchers that forward all arguments", () => {
  const bodies = agyShimBodies(String.raw`C:\tools\agy dir\agy.py`);
  assert.deepEqual(Object.keys(bodies).sort(), ["agy", "agy.cmd"]);
  assert.ok(bodies["agy.cmd"].includes(String.raw`py -3 "C:\tools\agy dir\agy.py" %*`));
  assert.match(bodies["agy.cmd"], /exit \/b 127/);
  assert.match(bodies.agy, /^#!\/bin\/sh\n/);
  assert.match(bodies.agy, /'C:\/tools\/agy dir\/agy\.py' "\$@"/);
  assert.match(bodies.agy, /exit 127/);
});

test("agyShimBodies escapes single quotes and rejects unsafe characters", () => {
  assert.ok(agyShimBodies("/a/it's/agy.py").agy.includes("'/a/it'"+"\\"+"''s/agy.py'"));
  for (const bad of ['/a/"b/agy.py', "/a/%b/agy.py", "/a/!b/agy.py", "/a/b\n/agy.py"]) {
    assert.throws(() => agyShimBodies(bad), /Unsupported shell character/);
  }
});

test("writeAgyShims writes both files into a new directory", (t) => {
  const dir = join(tmp(t), "nested", "bin");
  const written = writeAgyShims(dir, "/opt/agy/agy.py");
  assert.deepEqual(written, [join(dir, "agy.cmd"), join(dir, "agy")]);
  assert.match(readFileSync(join(dir, "agy"), "utf8"), /agy\.py/);
  assert.match(readFileSync(join(dir, "agy.cmd"), "utf8"), /agy\.py/);
  if (process.platform !== "win32") assert.ok(statSync(join(dir, "agy")).mode & 0o111);
});

test("agyPathWarning is null when agy resolves on PATH and explains the fix otherwise", () => {
  const hasAgy = (f) => f.split(String.fromCharCode(92)).join("/") === "/bin2/agy";
  assert.equal(agyPathWarning({ env: { PATH: "/nope:/bin2" }, platform: "linux", exists: hasAgy }), null);

  const found = agyPathWarning({ env: { PATH: "/nope" }, platform: "linux", exists: hasAgy });
  assert.match(found, /agy is not on PATH/);
  assert.match(found, /memory-install\.mjs claude --apply --shim-dir/);

  // Windows: PATH key is case-insensitive, ';' separates, .cmd/.exe/.bat count.
  const onlyC = (f) => f.endsWith("agy.cmd") && f.startsWith("C:");
  assert.equal(agyPathWarning({ env: { Path: String.raw`D:\x;C:\bin` }, platform: "win32", exists: onlyC }), null);
  assert.match(agyPathWarning({ env: { Path: String.raw`D:\x` }, platform: "win32", exists: onlyC }), /not on PATH/);
  assert.match(agyPathWarning({ env: {}, platform: "win32", exists: () => true }), /not on PATH/);
});
