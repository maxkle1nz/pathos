import test from "node:test";
import assert from "node:assert/strict";
import { reviewPaths } from "../bin/n1nd-brief-file.mjs";

test("reviewPaths extrai referências com e sem crases, em ordem", () => {
  assert.deepEqual(reviewPaths("Revise `src/app.js` e lib/util.py hoje."), ["src/app.js", "lib/util.py"]);
  assert.deepEqual(reviewPaths("Review src/main.rs and `pkg/server.go`."), ["src/main.rs", "pkg/server.go"]);
  assert.deepEqual(reviewPaths("Leia a.c, b.h"), ["a.c", "b.h"]);
});

test("reviewPaths cobre todas as extensões aceitas", () => {
  const body = "Arquivos: a.py, b.c, c.h, d.js, e.mjs, f.ts, g.rs, h.go.";
  assert.deepEqual(reviewPaths(body), ["a.py", "b.c", "c.h", "d.js", "e.mjs", "f.ts", "g.rs", "h.go"]);
});

test("reviewPaths aceita listas com vírgula e ponto final", () => {
  assert.deepEqual(reviewPaths("Verifique src/a.js, src/b.ts, src/c.mjs."), ["src/a.js", "src/b.ts", "src/c.mjs"]);
  assert.deepEqual(reviewPaths("Veja `x/a.py`, `x/b.py`."), ["x/a.py", "x/b.py"]);
  assert.deepEqual(reviewPaths("Check lib/one.go."), ["lib/one.go"]);
});

test("reviewPaths remove duplicatas mantendo a primeira ocorrência", () => {
  assert.deepEqual(reviewPaths("a.js e b.js e a.js e `b.js` e c.js"), ["a.js", "b.js", "c.js"]);
});

test("reviewPaths ignora texto sem referência de código", () => {
  assert.deepEqual(reviewPaths(""), []);
  assert.deepEqual(reviewPaths("Explique o README.md e notas.txt"), []);
  assert.deepEqual(reviewPaths("Apenas prosa, sem arquivos."), []);
});

test("reviewPaths recusa caminhos absolutos", () => {
  assert.deepEqual(reviewPaths("Revise /etc/app.py"), []);
  assert.deepEqual(reviewPaths("Revise `/srv/x/app.js`"), []);
  assert.deepEqual(reviewPaths("Revise C:/proj/app.js"), []);
  assert.deepEqual(reviewPaths("Revise ok.js e /abs/no.js"), ["ok.js"]);
});

test("reviewPaths recusa URL", () => {
  assert.deepEqual(reviewPaths("Veja https://example.com/a/app.js"), []);
  assert.deepEqual(reviewPaths("Veja http://example.com/app.py agora"), []);
  assert.deepEqual(reviewPaths("Veja file:///tmp/app.js"), []);
  assert.deepEqual(reviewPaths("Veja https://example.com/x.js e local/y.js"), ["local/y.js"]);
});

test("reviewPaths recusa travessia com ../", () => {
  assert.deepEqual(reviewPaths("Revise ../outro/app.js"), []);
  assert.deepEqual(reviewPaths("Revise src/../app.js"), []);
  assert.deepEqual(reviewPaths("Revise `../app.ts`"), []);
});

test("reviewPaths recusa barras invertidas", () => {
  assert.deepEqual(reviewPaths("Revise src\\app.js"), []);
  assert.deepEqual(reviewPaths("Revise `src\\lib\\app.py`"), []);
});

test("reviewPaths recusa pastas e arquivos ocultos", () => {
  assert.deepEqual(reviewPaths("Revise .hidden/app.js"), []);
  assert.deepEqual(reviewPaths("Revise src/.cache/app.py"), []);
  assert.deepEqual(reviewPaths("Revise .agent/tool.mjs"), []);
  assert.deepEqual(reviewPaths("Revise .env.js"), []);
  assert.deepEqual(reviewPaths("Revise visible/a.js e .git/hook.js"), ["visible/a.js"]);
});

test("reviewPaths recusa nomes com secret ou token", () => {
  assert.deepEqual(reviewPaths("Revise src/secret.js"), []);
  assert.deepEqual(reviewPaths("Revise src/my-token.py"), []);
  assert.deepEqual(reviewPaths("Revise `config/Secrets/a.go`"), []);
  assert.deepEqual(reviewPaths("Revise tokens/a.rs"), []);
  assert.deepEqual(reviewPaths("Revise TOKEN_store.ts"), []);
  assert.deepEqual(reviewPaths("Revise ok.js, secret_x.js, fine.py"), ["ok.js", "fine.py"]);
});

test("reviewPaths recusa referências com espaços", () => {
  assert.deepEqual(reviewPaths("Revise `my dir/app.js`"), []);
  assert.deepEqual(reviewPaths("Revise `pasta com espaco/a.py`"), []);
});

test("reviewPaths aceita exatamente 12 distintos e recusa 13", () => {
  const nomes = n => Array.from({ length: n }, (_, i) => `m${i + 1}.js`);
  assert.deepEqual(reviewPaths("Revise " + nomes(12).join(", ") + "."), nomes(12));
  assert.deepEqual(reviewPaths("Revise " + nomes(13).join(", ") + "."), []);
});

test("reviewPaths conta só distintos para o limite de 12", () => {
  const nomes = Array.from({ length: 12 }, (_, i) => `m${i + 1}.js`);
  const body = "Revise " + [...nomes, ...nomes].join(" ") + ".";
  assert.deepEqual(reviewPaths(body), nomes);
});

test("reviewPaths retorna [] para corpo acima de 65536 e aceita o limite", () => {
  const base = "Revise a.js. ";
  const limite = base + "x".repeat(65536 - base.length);
  assert.equal(limite.length, 65536);
  assert.deepEqual(reviewPaths(limite), ["a.js"]);
  assert.deepEqual(reviewPaths(limite + "x"), []);
});

test("reviewPaths retorna [] se o corpo tem NUL", () => {
  assert.deepEqual(reviewPaths("Revise a.js\u0000 e b.js"), []);
  assert.deepEqual(reviewPaths("\u0000"), []);
});

test("reviewPaths tolera entrada não textual", () => {
  assert.deepEqual(reviewPaths(undefined), []);
  assert.deepEqual(reviewPaths(null), []);
  assert.deepEqual(reviewPaths(42), []);
});

test("reviewPaths devolve um array novo a cada chamada", () => {
  const a = reviewPaths("Revise a.js");
  a.push("x.js");
  assert.deepEqual(reviewPaths("Revise a.js"), ["a.js"]);
});
