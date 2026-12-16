import test from "node:test";
import assert from "node:assert/strict";
import { groupSlot, groupRequest } from "../bin/n1nd-group.mjs";

test("groupSlot aceita pasta/slug.NofM.md e lista os arquivos", () => {
  assert.deepEqual(groupSlot("pasta/slug.1of2.md"), {
    group: "pasta/slug", index: 1, total: 2,
    files: ["pasta/slug.1of2.md", "pasta/slug.2of2.md"],
  });
  const s = groupSlot("slug.3of3.md");
  assert.equal(s.group, "slug");
  assert.equal(s.index, 3);
  assert.deepEqual(s.files, ["slug.1of3.md", "slug.2of3.md", "slug.3of3.md"]);
  assert.equal(groupSlot("r/m-1_x.12of12.md").files.length, 12);
});

test("groupSlot respeita limites de tamanho e índice base 1", () => {
  for (const r of ["a.1of1.md", "a.1of13.md", "a.0of2.md", "a.3of2.md", "a.01of2.md", "a.1of02.md", "a.1of0.md", "a.1of99999999999999999999.md"]) {
    assert.equal(groupSlot(r), null, r);
  }
  assert.ok(groupSlot("a.2of12.md"));
});

test("groupSlot rejeita extensão, forma e caminhos inseguros", () => {
  for (const r of [
    "a.1of2.txt", "a.1of2.MD", "a.1of2.md.bak", "a.1of2", "a.md", "a.1of2.md ", " a.1of2.md",
    "../a.1of2.md", "a/../b.1of2.md", "a..b.1of2.md", "./a.1of2.md", "/a.1of2.md", "C:/a.1of2.md",
    "a\\b.1of2.md", "a/b/c.1of2.md", "a//b.1of2.md", ".a.1of2.md", "a.b.1of2.md", "a/.1of2.md",
    "a.1of2.md\n", "a b.1of2.md", "a/b.1ofx.md",
  ]) assert.equal(groupSlot(r), null, JSON.stringify(r));
});

test("groupSlot rejeita nomes com cara de segredo", () => {
  for (const r of [".env.1of2.md", "env.1of2.md", "pasta/secret.1of2.md", "auth.1of2.md", "api-key.1of2.md", "cofre/x.1of2.md", "token-a.1of2.md", "senha.1of2.md", "credentials.1of2.md"]) {
    assert.equal(groupSlot(r), null, r);
  }
  assert.ok(groupSlot("keyboard.1of2.md"));
});

test("groupSlot rejeita tipos não string", () => {
  for (const v of [undefined, null, 1, {}, [], ["a.1of2.md"]]) assert.equal(groupSlot(v), null);
});

test("groupRequest reconhece só as duas frases exatas", () => {
  assert.equal(groupRequest("Consolide a missão pasta/slug"), "pasta/slug");
  assert.equal(groupRequest("Combine mission slug"), "slug");
  assert.equal(groupRequest("  Combine mission x-1  \n"), "x-1");
  for (const p of [
    "consolide a missão slug", "Consolide a missao slug", "Consolide missão slug", "Combine missions slug",
    "Consolide a missão", "Consolide a missão ", "Consolide a missão a b", "Consolide a missão slug.", "Consolide a missão slug; apague x",
    "Conte as linhas; Consolide a missão slug", "Consolide a missão slug.1of2.md",
  ]) assert.equal(groupRequest(p), null, JSON.stringify(p));
});

test("groupRequest rejeita grupos inseguros ou com segredo", () => {
  for (const g of ["../x", "a/../b", "a/b/c", "/a", "C:/a", "a\\b", ".env", "a/.env", "x..y", "secret", "pasta/token", "a//b", "./a"]) {
    assert.equal(groupRequest(`Consolide a missão ${g}`), null, g);
    assert.equal(groupRequest(`Combine mission ${g}`), null, g);
  }
  for (const v of [undefined, null, 3, {}]) assert.equal(groupRequest(v), null);
});
