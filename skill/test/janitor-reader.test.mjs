import test from "node:test";
import assert from "node:assert/strict";
import { readDocument } from "../bin/janitor-reader.mjs";

function texts(doc) { return doc.sentences.map((s) => s.text); }
function exact(src) {
  const d = readDocument(src);
  for (const s of d.sentences) assert.equal(src.slice(s.start, s.end), s.text);
  return d;
}

test("PT: sentences at start, middle and end keep final punctuation", () => {
  const src = "Primeira frase aqui. Segunda no meio! Terceira no fim?\n";
  const d = exact(src);
  assert.deepEqual(texts(d), ["Primeira frase aqui.", "Segunda no meio!", "Terceira no fim?"]);
  assert.equal(d.sentences[0].start, 0);
  assert.equal(d.lines, 1);
  assert.equal(d.skipped, 0);
});

test("EN: soft-wrapped paragraph joins lines and reports start line", () => {
  const src = "# Title\n\nThe first sentence wraps\nacross two lines. Another one\nends here.\n";
  const d = exact(src);
  assert.deepEqual(texts(d), ["The first sentence wraps\nacross two lines.", "Another one\nends here."]);
  assert.equal(d.sentences[0].line, 3);
  assert.equal(d.sentences[1].line, 4);
  assert.equal(d.sentences[0].heading, "Title");
  assert.equal(d.lines, 5);
});

test("decimals, versions, abbreviations and initials do not split", () => {
  const src = "A versão 1.2.3 custa 3.5 reais. O Dr. Silva chegou. Use e.g. isto aqui. J. Smith veio.\n";
  assert.deepEqual(texts(exact(src)), [
    "A versão 1.2.3 custa 3.5 reais.", "O Dr. Silva chegou.", "Use e.g. isto aqui.", "J. Smith veio.",
  ]);
});

test("protects front matter, comments, fences, indented code, quotes, html", () => {
  const src = [
    "---", "title: x. y.", "---", "# Doc", "",
    "Prosa um.", "", "```js", "const a = 1. 2.", "```", "",
    "<!-- nota. oculta. -->", "", "    codigo. indentado.", "", "> citação. aqui.", "",
    "<div>", "html. aqui.", "</div>", "", "Prosa dois.", "",
    "<!-- janitor:x -->", "Gerenciado. Aqui.", "<!-- /janitor:x -->", "", "Prosa três.",
  ].join("\n");
  const d = exact(src);
  assert.deepEqual(texts(d), ["Prosa um.", "Prosa dois.", "Prosa três."]);
  assert.ok(d.skipped > 8);
});

test("history and example sections are protected until a same-level heading", () => {
  const src = "# A\n\nViva.\n\n## Changelog\n\nAntiga. Coisa.\n\n### Detalhe\n\nAinda antiga.\n\n## Outro\n\nVolta.\n";
  assert.deepEqual(texts(exact(src)), ["Viva.", "Volta."]);
  assert.deepEqual(texts(exact("Exemplo: isto. aquilo.\n\nReal aqui.\n")), ["Real aqui."]);
});

test("setext headings, lists, tables and markup sentences", () => {
  const src = "Título\n======\n\n- Item um. Item dois.\n- Terceiro sem ponto\n\n| a | b |\n|---|---|\n\nVeja `code` aqui. Limpa.\nVeja [link](http://x.y) agora. Ok.\n";
  const d = exact(src);
  assert.deepEqual(texts(d), ["Item um.", "Item dois.", "Terceiro sem ponto", "Limpa.", "Ok."]);
  assert.equal(d.sentences[0].heading, "Título");
});

test("unclosed constructs are refused and limits hold", () => {
  assert.deepEqual(texts(readDocument("Antes.\n\n```\nsem fim. aqui.\n")), ["Antes."]);
  assert.deepEqual(texts(readDocument("Antes.\n\n<!-- aberto. sempre.\n")), ["Antes."]);
  assert.deepEqual(texts(readDocument("---\na: b\nSem fecho. Aqui.\n")), []);
  assert.deepEqual(readDocument("x".repeat(401) + ".\n").sentences, []);
  assert.deepEqual(readDocument(""), { sentences: [], lines: 0, skipped: 0 });
});

test("CRLF, BOM and linear time on 1 MiB", () => {
  const d = exact("﻿Olá mundo. Tchau.\r\nOutra linha.\r\n");
  assert.deepEqual(texts(d), ["Olá mundo.", "Tchau.", "Outra linha."]);
  const big = "Uma frase curta aqui. ".repeat(50000).replace(/(.{70}) /g, "$1\n");
  const t0 = Date.now();
  const r = readDocument(big);
  assert.ok(r.sentences.length > 40000);
  assert.ok(Date.now() - t0 < 3000);
});
