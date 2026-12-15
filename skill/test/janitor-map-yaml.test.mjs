import assert from "node:assert/strict";
import test from "node:test";
import { renderUnits } from "../bin/janitor-map-yaml.mjs";

const BASE = "versao: 1\nprojeto: demo\n# manual\nunidades:\n  manual: { papel: Feito à mão }\nprodutos:\n  - nome: x\n    de: [manual]\n";

test("cria bloco, preserva manual e é idempotente", () => {
  const r = renderUnits(BASE, ["skill", "src/mod", "manual"]);
  assert.deepEqual(r.added, ["skill", "src/mod"]);
  assert.match(r.text, /  # janitor:units\n  skill: \{ papel: Pasta de topo \}\n  src\/mod: \{ papel: Módulo \}\n  # \/janitor:units\nprodutos:/);
  assert.ok(r.text.includes("# manual\n") && r.text.includes("manual: { papel: Feito à mão }"));
  const again = renderUnits(r.text, ["src/mod", "skill"]);
  assert.equal(again.text, r.text);
  assert.deepEqual([again.added, again.removed], [[], []]);
});

test("sem entradas e sem bloco não altera", () => {
  assert.equal(renderUnits(BASE, []).text, BASE);
});

test("cria seção unidades quando falta", () => {
  const r = renderUnits("versao: 1\nprojeto: demo", ["docs"]);
  assert.equal(r.text, "versao: 1\nprojeto: demo\nunidades:\n  # janitor:units\n  docs: { papel: Pasta de topo }\n  # /janitor:units");
});

test("remove só o gerado e preserva CRLF", () => {
  const first = renderUnits(BASE.replace(/\n/g, "\r\n"), ["a", "b"]);
  assert.ok(!/[^\r]\n/.test(first.text));
  const r = renderUnits(first.text, ["b"]);
  assert.deepEqual(r.removed, ["a"]);
  assert.ok(r.text.includes("manual: { papel"));
  const empty = renderUnits(r.text, []);
  assert.ok(!empty.text.includes("janitor:units"));
  assert.ok(empty.text.includes("manual: { papel"));
});

test("recusa bloco adulterado, desbalanceado e unidades em forma ambígua", () => {
  const ok = renderUnits(BASE, ["a"]).text;
  assert.throws(() => renderUnits(ok.replace("Pasta de topo", "Outra"), ["a"]), /adulterado/);
  assert.throws(() => renderUnits(ok.replace("  # /janitor:units\n", ""), ["a"]), /adulterado/);
  assert.throws(() => renderUnits("versao: 1\nunidades: {}\n", ["a"]), /ambígua/);
});

test("recusa injeção de nomes e segredos", () => {
  for (const bad of ["a: b", "a\nb", "../x", "/abs", ".env", "cfg/secrets", "chave.pem", "a b", "", 3]) {
    assert.throws(() => renderUnits(BASE, [bad]), /insegura/, String(bad));
  }
});

test("recusa manifesto inválido", () => {
  assert.throws(() => renderUnits("versao: 2\n", ["a"]), /inválido/);
});
