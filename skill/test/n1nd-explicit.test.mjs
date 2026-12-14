import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { policyHint } from "../bin/n1nd.mjs";

test("manual advise validates only the requested source and leaves the prompt hook alone", () => {
  const cwd = mkdtempSync(join(tmpdir(), "n1nd-explicit-"));
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, PATHOS_MEMORY_HOME: join(cwd, "mem") };
  const src = "def soma(a,b):\n" + "    # explicit source\n".repeat(120) + "    return a+b\n";
  writeFileSync(join(cwd, "src.py"), src);
  writeFileSync(join(cwd, "other.py"), "def soma(a,b):\n    return 0\n");
  function advise(request) {
    const p = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url)),
      "n1nd", "advise", request], { cwd, env, windowsHide: true, encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  }
  for (const prompt of ["Copy function soma from src.py to result.py", "Copie a função soma de src.py para result.py"]) {
    assert.doesNotMatch(policyHint(cwd, env, prompt), /"preview"/);
    const result = advise(prompt);
    assert.equal(result.choice, "plan");
    assert.ok(result.proposal.preview);
    assert.deepEqual(result.plan, { out: "result.py", use: [["src.py", 1, 122]] });
    assert.equal(result.validation.sha256, createHash("sha256").update(src).digest("hex"));
    assert.equal(existsSync(join(cwd, "result.py")), false);
  }
  for (const file of ["missing.py", "../src.py", "src.js"]) {
    assert.equal(advise("Copy function soma from " + file + " to result.py").proposal, undefined);
  }
});
