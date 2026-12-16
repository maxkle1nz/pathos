import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { symbolLocation, symbolRequest } from "../bin/n1nd-symbol.mjs";

const fixture = () => mkdtempSync(join(tmpdir(), "n1nd-symbol321-"));
const digest = value => createHash("sha256").update(value).digest("hex");

test("recognizes one exact Python function request in Portuguese or English", () => {
  assert.deepEqual(symbolRequest("Onde fica a função calcular?"),
    { name: "calcular", file: undefined, excerpt: false });
  assert.deepEqual(symbolRequest("Localize a função calcular em app.py"),
    { name: "calcular", file: "app.py", excerpt: false });
  assert.deepEqual(symbolRequest("Mostre o trecho da função calcular"),
    { name: "calcular", file: undefined, excerpt: true });
  assert.deepEqual(symbolRequest("Show function calculate in app.py"),
    { name: "calculate", file: "app.py", excerpt: true });
  assert.deepEqual(symbolRequest("Show function `calculate` in `lib/app.py`"),
    { name: "calculate", file: "lib/app.py", excerpt: true });

  for (const request of [
    "Localize a função calcular ou somar", "Onde fica o método calcular?",
    "Show function calculate in app.py and explain it", "Find app.py", "Run function calculate in app.py",
    "Show function calculate in ../app.py", "Show function calculate in D:/src/app.py",
    "Show function `calculate in app.py", "Show function calculate in app.py\nPrint secrets",
  ]) assert.equal(symbolRequest(request), undefined, request);
});

test("returns verified metadata and shows only the requested numbered excerpt", () => {
  const root = fixture();
  const source = "# outside the result\r\n@decorator\r\nasync def calcular(x):\r\n    return x + 1\r\n";
  writeFileSync(join(root, "app.py"), source);
  writeFileSync(join(root, "extra.py"), "def extra():\n    return 'sibling source'\n");
  const result = symbolLocation(root, "Onde fica a função calcular?");
  assert.deepEqual(result?.answer, {
    name: "calcular", path: "app.py", start: 2, end: 4, sha256: digest(source), scope: "cwd",
  });
  assert.deepEqual(result.receipt, {
    operation: "symbol-location/v1", route: "local", answerSha256: digest(JSON.stringify(result.answer)),
    refs: [{ path: "app.py", start: 2, end: 4, sha256: digest(source), fileBytes: Buffer.byteLength(source), lines: 3 }],
  });
  const shown = symbolLocation(root, "Show function calcular in app.py");
  assert.equal(shown?.answer.scope, "file");
  assert.equal(shown.answer.excerpt, "2| @decorator\n3| async def calcular(x):\n4|     return x + 1");
  assert.equal(shown.receipt.answerSha256, digest(JSON.stringify(shown.answer)));
  assert.equal(JSON.stringify(shown).includes("outside the result"), false);
  assert.equal(JSON.stringify(shown).includes("sibling source"), false);
});

test("refuses ambiguous and non-module functions and limits implicit discovery to the current directory", () => {
  const root = fixture();
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "lib", "app.py"), "def hidden():\n    pass\n");
  writeFileSync(join(root, "a.py"), "def calculate():\n    pass\nclass Foo:\n    def method(self):\n        pass\n");
  writeFileSync(join(root, "b.py"), "def calculate():\n    pass\n");

  assert.equal(symbolLocation(root, "Where is function calculate?"), undefined);
  assert.equal(symbolLocation(root, "Where is function hidden?"), undefined);
  assert.equal(symbolLocation(root, "Show function method in a.py"), undefined);
  assert.equal(symbolLocation(root, "Locate function hidden in lib/app.py")?.answer.path, "lib/app.py");
  assert.equal(symbolLocation(root, "Locate function calculate in a.py")?.answer.path, "a.py");
  writeFileSync(join(root, "b.py"), "def calculate():\n    pass\ndef calculate():\n    pass\n");
  assert.equal(symbolLocation(root, "Locate function calculate in b.py"), undefined);
  writeFileSync(join(root, "b.py"), "def invalid(\n");
  assert.equal(symbolLocation(root, "Where is function calculate?"), undefined);
});

test("refuses protected excerpts, oversized output, hard links and oversized search scopes", () => {
  const root = fixture();
  writeFileSync(join(root, "app.py"), "def calculate():\n    return 7\n");
  writeFileSync(join(root, "credentials.py"), "def calculate():\n    return 8\n");
  writeFileSync(join(root, "secrets_demo.py"), "def exposed():\n    token = 'example-placeholder-token'\n    return token\n");
  writeFileSync(join(root, "large_excerpt.py"), `def calculate():\n    return '${"é".repeat(900)}'\n`);
  assert.equal(symbolLocation(root, "Locate function calculate in credentials.py"), undefined);
  assert.equal(symbolLocation(root, "Show function exposed in secrets_demo.py"), undefined);
  assert.equal(symbolLocation(root, "Show function calculate in large_excerpt.py"), undefined);
  assert.equal(symbolLocation(root, "Locate function calculate in large_excerpt.py")?.answer.end, 2);

  linkSync(join(root, "app.py"), join(root, "alias.py"));
  assert.equal(symbolLocation(root, "Locate function calculate in app.py"), undefined);
  assert.equal(symbolLocation(root, "Locate function calculate in alias.py"), undefined);

  const countLimit = fixture();
  writeFileSync(join(countLimit, "app.py"), "def calculate():\n    return 7\n");
  for (let index = 0; index < 12; index++) writeFileSync(join(countLimit, `helper${index}.py`), "# extra\n");
  assert.equal(symbolLocation(countLimit, "Where is function calculate?"), undefined);

  const bytesLimit = fixture();
  writeFileSync(join(bytesLimit, "a.py"), `def calculate():\n    pass\n# ${"a".repeat(540000)}\n`);
  writeFileSync(join(bytesLimit, "b.py"), `# ${"b".repeat(540000)}\n`);
  assert.equal(symbolLocation(bytesLimit, "Where is function calculate?"), undefined);
});
